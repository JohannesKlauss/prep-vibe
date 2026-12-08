use std::io;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{
    ActiveWorkspace, CampaignJournal, DeleteFailure, DeleteJournal, DeleteRestoreError, Intent,
    MutationCheckpoint, NotePath, NoteRewrite, Snapshot, WorkspaceError, WorkspaceHandle,
    WorkspaceStore,
    journal::Restoration,
    rewrites::{self, Rewrite},
    trash::{self, TrashTarget},
};
use crate::workspace::draft::{note_directory, sync_directory};

mod transfer;
use transfer::TrashTransfer;

#[cfg_attr(test, derive(Clone))]
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RestoreNoteRequest {
    pub(super) workspace: WorkspaceHandle,
    pub(super) operation_id: Uuid,
    pub(super) deletion_id: Uuid,
    pub(super) rewrites: Vec<NoteRewrite>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreReceipt {
    pub(super) target: Snapshot,
    pub(super) sources: Vec<Snapshot>,
}

pub fn restore_note(
    store: &WorkspaceStore,
    request: RestoreNoteRequest,
) -> Result<RestoreReceipt, DeleteRestoreError> {
    restore_with(store, request, |_| Ok(()))
}

#[cfg(feature = "native-test")]
pub fn restore_with_unconfirmed_move(
    store: &WorkspaceStore,
    request: RestoreNoteRequest,
) -> Result<RestoreReceipt, DeleteRestoreError> {
    restore_with(store, request, |checkpoint| match checkpoint {
        MutationCheckpoint::AfterMove => Err(WorkspaceError::recovery_needed()),
        _ => Ok(()),
    })
}

pub(super) fn restore_with(
    store: &WorkspaceStore,
    request: RestoreNoteRequest,
    checkpoint: impl FnMut(MutationCheckpoint) -> Result<(), WorkspaceError>,
) -> Result<RestoreReceipt, DeleteRestoreError> {
    let invalid = WorkspaceError::invalid_request;
    if [request.operation_id, request.deletion_id]
        .iter()
        .any(Uuid::is_nil)
    {
        return Err(invalid().into());
    }
    if !rewrites::valid_requests(&request.rewrites) {
        return Err(invalid().into());
    }

    let mut active = store.active()?;
    let active = active
        .as_mut()
        .filter(|active| active.handle == request.workspace)
        .ok_or_else(invalid)?;
    let journal =
        CampaignJournal::try_open(store, active)?.ok_or(WorkspaceError::RecoveryNeeded {
            message: "Prep Vibe is updating this campaign. Try Restore again.",
        })?;
    let deletion = journal
        .records()?
        .into_iter()
        .find(|(_, intent)| {
            intent.workspace == request.workspace
                && intent.deletion_id == request.deletion_id
                && intent.completed()
        })
        .ok_or_else(invalid)?;
    verify_request(&deletion.1, &request)?;
    journal.check_pending_sources(&deletion.1.target, &request.rewrites, &deletion.1)?;
    restore_intent((store, active), deletion, request, checkpoint)
}

fn restore_intent(
    (store, active): (&WorkspaceStore, &mut ActiveWorkspace),
    (record, mut intent): (DeleteJournal, Intent),
    request: RestoreNoteRequest,
    mut checkpoint: impl FnMut(MutationCheckpoint) -> Result<(), WorkspaceError>,
) -> Result<RestoreReceipt, DeleteRestoreError> {
    if let Some(restore) = &intent.restore {
        record.sync_publication()?;
        if restore.finished || target_was_moved(active, &intent) {
            finish(active, &record, &mut intent)?;
            return current_receipt(active, &intent);
        }
        roll_back_unmoved(active, &record, &mut intent)?;
    }

    let transfer = transfer(&intent)?;
    destination_available(active, &intent.target)?;
    transfer.verify_available(&intent.target)?;
    intent.restore = Some(Restoration {
        operation_id: request.operation_id,
        finished: false,
        rewrites: rewrites::prepare(store, active, request.rewrites)
            .map_err(restore_source_error)?,
    });
    rewrites::apply(
        active,
        &record,
        &mut intent,
        (&mut checkpoint, restore_source_error),
    )?;
    let move_result = move_restored_target(active, &intent, &mut checkpoint);
    move_result.map_err(|error| rewrites::abort(active, &record, &mut intent, error))?;
    checkpoint(MutationCheckpoint::AfterMove).map_err(|_| intent.unresolved())?;
    if !target_was_moved(active, &intent) {
        return Err(intent.unresolved());
    }
    finish(active, &record, &mut intent)?;

    let sources = intent
        .operation_rewrites()
        .iter()
        .map(|rewrite| rewrite.committed().snapshot.clone())
        .collect::<Vec<_>>();
    for source in &sources {
        active.forget_source(source);
    }
    Ok(RestoreReceipt {
        target: current_target(active, &intent)?,
        sources,
    })
}

fn current_receipt(
    active: &ActiveWorkspace,
    intent: &Intent,
) -> Result<RestoreReceipt, DeleteRestoreError> {
    let mut missing = vec![];
    let sources = intent
        .operation_rewrites()
        .iter()
        .map(Rewrite::path)
        .filter_map(|path| {
            active
                .read_snapshot(path.clone())
                .inspect_err(|_| missing.push(path.clone()))
                .ok()
        })
        .collect();
    if !missing.is_empty() {
        return Err(rewrites::incomplete(missing));
    }
    Ok(RestoreReceipt {
        target: current_target(active, intent)?,
        sources,
    })
}

fn current_target(
    active: &ActiveWorkspace,
    intent: &Intent,
) -> Result<Snapshot, DeleteRestoreError> {
    active
        .read_snapshot(intent.target.clone())
        .map_err(|_| incomplete(&intent.target))
}

fn verify_request(intent: &Intent, request: &RestoreNoteRequest) -> Result<(), WorkspaceError> {
    if let Some(restore) = &intent.restore {
        return (restore.operation_id == request.operation_id
            && restore
                .rewrites
                .iter()
                .map(Rewrite::request)
                .eq(&request.rewrites))
        .then_some(())
        .ok_or_else(WorkspaceError::invalid_request);
    }

    let source_set: std::collections::HashSet<_> =
        intent.rewrites.iter().map(Rewrite::path).collect();
    if request.rewrites.len() != source_set.len() {
        return Err(WorkspaceError::invalid_request());
    }
    if request
        .rewrites
        .iter()
        .any(|rewrite| !source_set.contains(&rewrite.base.path))
    {
        return Err(WorkspaceError::invalid_request());
    }
    Ok(())
}

fn move_restored_target(
    active: &ActiveWorkspace,
    intent: &Intent,
    checkpoint: &mut impl FnMut(MutationCheckpoint) -> Result<(), WorkspaceError>,
) -> Result<(), DeleteRestoreError> {
    checkpoint(MutationCheckpoint::BeforeMove)?;
    rewrites::verify(active, intent.operation_rewrites()).map_err(restore_source_error)?;
    let transfer = transfer(intent)?;
    transfer
        .publish(active, &intent.target, || {
            checkpoint(MutationCheckpoint::AfterStaging)
        })
        .map_err(|error| match error {
            DeleteRestoreError::Operation(DeleteFailure::RecoveryIncomplete { .. }) => {
                intent.unresolved()
            }
            other => other,
        })
}

fn trash_target(intent: &Intent) -> Option<TrashTarget<'_>> {
    let path = intent.trash_item.as_deref()?;
    (path.is_absolute() && path.file_name().is_some()).then(|| TrashTarget {
        path,
        identity: intent.identity,
        revision: &intent.observed[&intent.target],
    })
}

fn transfer(intent: &Intent) -> Result<TrashTransfer<'_>, WorkspaceError> {
    let item = trash_target(intent).ok_or_else(WorkspaceError::invalid_request)?;
    Ok(TrashTransfer::new(item, intent.deletion_id))
}

fn target_was_moved(active: &ActiveWorkspace, intent: &Intent) -> bool {
    trash_target(intent).is_some_and(|item| {
        trash::origin(active, &intent.target, item.revision)
            .is_some_and(|origin| origin.identity == item.identity && item.item_is_elsewhere())
    })
}

pub(super) fn recover_on_open(
    active: &ActiveWorkspace,
    record: &DeleteJournal,
    intent: &mut Intent,
) -> Result<(), DeleteRestoreError> {
    record.sync_publication().map_err(|_| intent.unresolved())?;
    if intent.is_restored() || target_was_moved(active, intent) {
        finish(active, record, intent)
    } else {
        roll_back_unmoved(active, record, intent)
    }
}

fn roll_back_unmoved(
    active: &ActiveWorkspace,
    record: &DeleteJournal,
    intent: &mut Intent,
) -> Result<(), DeleteRestoreError> {
    if transfer(intent)?.roll_back().is_err()
        || !trash_target(intent).is_some_and(|item| item.verified_bytes().is_ok())
    {
        return Err(intent.unresolved());
    }
    rewrites::rollback(active, record, intent)?;
    record.abandon_restore()?;
    intent.restore = None;
    intent.sources_rolled_back = false;
    Ok(())
}

fn destination_available(
    active: &ActiveWorkspace,
    path: &NotePath,
) -> Result<(), DeleteRestoreError> {
    match active.root.symlink_metadata(&path.0) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            transfer::destination_parent(active, path)
                .map(|_| ())
                .ok_or_else(|| folder_unavailable(path))
        }
        Ok(_) => Err(occupied(path)),
        Err(_) => Err(folder_unavailable(path)),
    }
}

fn finish(
    active: &ActiveWorkspace,
    record: &DeleteJournal,
    intent: &mut Intent,
) -> Result<(), DeleteRestoreError> {
    if intent.is_restored() {
        return Ok(());
    }

    let failure = || incomplete(&intent.target);
    let (directory, _) = note_directory(&active.root, &intent.target).map_err(|_| failure())?;
    sync_directory(&directory).map_err(|_| failure())?;
    transfer(intent)?.finish().map_err(|_| failure())?;
    rewrites::verify(active, intent.operation_rewrites()).map_err(rewrites::unverified_commit)?;
    rewrites::finish(active, intent.operation_rewrites())?;
    intent
        .restore
        .as_mut()
        .expect("restore intent was recorded")
        .finished = true;
    record
        .persist(intent)
        .map_err(|_| incomplete(&intent.target))
}

fn restore_source_error(error: DeleteRestoreError) -> DeleteRestoreError {
    match error {
        DeleteRestoreError::Operation(DeleteFailure::StalePreview { paths, .. }) => {
            DeleteRestoreError::Operation(DeleteFailure::RestoreBlocked {
                paths,
                message: "The notes changed while Prep Vibe was restoring their links. Try Restore again.",
            })
        }
        other => other,
    }
}

fn blocked(path: &NotePath, message: &'static str) -> DeleteRestoreError {
    DeleteRestoreError::Operation(DeleteFailure::RestoreBlocked {
        paths: vec![path.clone()],
        message,
    })
}

fn occupied(path: &NotePath) -> DeleteRestoreError {
    blocked(
        path,
        "A file already exists at the original path. Move or rename it before trying Restore again.",
    )
}

fn folder_unavailable(path: &NotePath) -> DeleteRestoreError {
    blocked(
        path,
        "Prep Vibe couldn’t access the note’s original folder.",
    )
}

fn unavailable(path: &NotePath) -> DeleteRestoreError {
    DeleteRestoreError::Operation(DeleteFailure::TrashUnavailable {
        path: path.clone(),
        message: "Prep Vibe couldn’t find the original note in Trash.",
    })
}

fn incomplete(path: &NotePath) -> DeleteRestoreError {
    DeleteRestoreError::Operation(DeleteFailure::RecoveryIncomplete {
        paths: vec![path.clone()],
        message: "Prep Vibe couldn’t verify the restoration. Check this note in Finder or Trash."
            .into(),
    })
}
