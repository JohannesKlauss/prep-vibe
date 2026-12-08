use std::io;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{
    ActiveWorkspace, CampaignJournal, DeleteFailure, DeleteJournal, DeleteRestoreError, Intent,
    NotePath, NoteRewrite, Snapshot, WorkspaceError, WorkspaceHandle, WorkspaceStore,
    journal::Restoration,
    rewrites::{self, Rewrite},
    trash::{self, TrashTarget},
};
use crate::workspace::draft::{Source, note_directory, sync_directory};

mod transfer;
use transfer::TrashTransfer;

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

pub(super) enum Checkpoint {
    BeforeSource,
    AfterSource,
    BeforeMove,
    AfterStaging,
    AfterMove,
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
        Checkpoint::AfterMove => Err(WorkspaceError::recovery_needed()),
        _ => Ok(()),
    })
}

pub(super) fn restore_with(
    store: &WorkspaceStore,
    request: RestoreNoteRequest,
    checkpoint: impl FnMut(Checkpoint) -> Result<(), WorkspaceError>,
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
    journal.check_pending_sources(&deletion.1.target, &request.rewrites, &deletion.1)?;
    let receipt = restore_intent(active, deletion, request, checkpoint)?;
    rewrites::remember_sources(active, &receipt.sources);
    Ok(receipt)
}

fn restore_intent(
    active: &ActiveWorkspace,
    (record, mut intent): (DeleteJournal, Intent),
    request: RestoreNoteRequest,
    mut checkpoint: impl FnMut(Checkpoint) -> Result<(), WorkspaceError>,
) -> Result<RestoreReceipt, DeleteRestoreError> {
    verify_request(&intent, &request)?;
    if let Some(receipt) = resume_restore(active, &record, &mut intent, &request)? {
        return Ok(receipt);
    }

    let item = trash_target(&intent).ok_or_else(WorkspaceError::invalid_request)?;
    let transfer = TrashTransfer::new(item, intent.deletion_id);
    destination_available(active, &intent.target)?;
    transfer.verify_available(&intent.target)?;
    let staged = rewrites::prepare(active, request.rewrites).map_err(restore_source_error)?;
    intent.restore = Some(Restoration {
        operation_id: request.operation_id,
        finished: false,
        rewrites: staged,
    });
    record.begin(active, &mut intent, || Ok(()))?;

    publish_restore(active, &intent, &mut checkpoint)
        .map_err(|error| abort_restore(active, &record, &intent, error))?;

    let item = trash_target(&intent).ok_or_else(WorkspaceError::invalid_request)?;
    let bytes = moved_bytes(active, &intent, &item).ok_or_else(|| intent.unresolved())?;
    finish(active, &record, &mut intent, bytes)
}

fn verify_request(intent: &Intent, request: &RestoreNoteRequest) -> Result<(), WorkspaceError> {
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
    if intent
        .restore
        .as_ref()
        .is_some_and(|restore| restore.operation_id != request.operation_id)
    {
        return Err(WorkspaceError::invalid_request());
    }

    Ok(())
}

fn resume_restore(
    active: &ActiveWorkspace,
    record: &DeleteJournal,
    intent: &mut Intent,
    request: &RestoreNoteRequest,
) -> Result<Option<RestoreReceipt>, DeleteRestoreError> {
    let Some(restore) = &intent.restore else {
        return Ok(None);
    };
    record.sync_publication()?;
    let item = trash_target(intent).ok_or_else(WorkspaceError::invalid_request)?;
    if let Some(bytes) = moved_bytes(active, intent, &item) {
        if !restore
            .rewrites
            .iter()
            .map(Rewrite::request)
            .eq(&request.rewrites)
        {
            return Err(WorkspaceError::invalid_request().into());
        }

        return finish(active, record, intent, bytes).map(Some);
    }
    if restore.finished {
        return Err(incomplete(&intent.target));
    }

    let transfer = TrashTransfer::new(item, intent.deletion_id);
    let paths = roll_back_unmoved(active, intent, &transfer);
    if !paths.is_empty() {
        return Err(rewrites::incomplete(paths));
    }
    record.abandon_restore()?;
    intent.restore = None;
    Ok(None)
}

fn abort_restore(
    active: &ActiveWorkspace,
    record: &DeleteJournal,
    intent: &Intent,
    error: DeleteRestoreError,
) -> DeleteRestoreError {
    if matches!(
        error,
        DeleteRestoreError::Operation(DeleteFailure::RecoveryIncomplete { .. })
    ) {
        return error;
    }
    let paths = rewrites::rollback(active, intent.operation_rewrites());
    if !paths.is_empty() {
        return rewrites::incomplete(paths);
    }

    if record.abandon_restore().is_ok() {
        return error;
    }

    DeleteRestoreError::Operation(DeleteFailure::RecoveryIncomplete {
        paths: intent.unresolved_paths(),
        message: format!(
            "{} Prep Vibe couldn’t clear the Restore journal.",
            restore_failure_message(&error),
        )
        .into(),
    })
}

fn restore_failure_message(error: &DeleteRestoreError) -> &str {
    match error {
        DeleteRestoreError::Operation(
            DeleteFailure::RestoreBlocked { message, .. }
            | DeleteFailure::TrashUnavailable { message, .. }
            | DeleteFailure::RewriteFailed { message, .. },
        ) => message,
        _ => "Prep Vibe couldn’t finish the restoration.",
    }
}

fn publish_restore(
    active: &ActiveWorkspace,
    intent: &Intent,
    checkpoint: &mut impl FnMut(Checkpoint) -> Result<(), WorkspaceError>,
) -> Result<(), DeleteRestoreError> {
    let target = &intent.target;
    let restore = intent
        .restore
        .as_ref()
        .expect("restore intent was recorded");
    for rewrite in &restore.rewrites {
        checkpoint(Checkpoint::BeforeSource)?;
        rewrite
            .publish(active, || Ok(()))
            .map_err(restore_source_error)?;
        checkpoint(Checkpoint::AfterSource).map_err(|_| intent.unresolved())?;
    }

    checkpoint(Checkpoint::BeforeMove)?;
    let changed = rewrites::unverified(active, &restore.rewrites);
    if !changed.is_empty() {
        return Err(DeleteRestoreError::Operation(
            DeleteFailure::RestoreBlocked {
                paths: changed,
                message: "The notes changed while Prep Vibe was restoring their links.",
            },
        ));
    }
    let item = trash_target(intent).ok_or_else(WorkspaceError::invalid_request)?;
    let transfer = TrashTransfer::new(item, intent.deletion_id);
    transfer
        .publish(active, target, || checkpoint(Checkpoint::AfterStaging))
        .map_err(|error| {
            if matches!(
                error,
                DeleteRestoreError::Operation(DeleteFailure::RecoveryIncomplete { .. })
            ) {
                intent.unresolved()
            } else {
                error
            }
        })?;
    checkpoint(Checkpoint::AfterMove).map_err(|_| intent.unresolved())
}

fn trash_target(intent: &Intent) -> Option<TrashTarget<'_>> {
    let path = intent.trash_item.as_deref()?;
    (path.is_absolute() && path.file_name().is_some()).then(|| TrashTarget {
        path,
        identity: intent.identity,
        revision: &intent.observed[&intent.target],
    })
}

fn moved_bytes(
    active: &ActiveWorkspace,
    intent: &Intent,
    item: &TrashTarget<'_>,
) -> Option<Vec<u8>> {
    let origin = trash::origin(active, &intent.target, item.revision)?;
    (origin.identity == item.identity && item.item_is_elsewhere()).then_some(origin.bytes)
}

pub(super) fn resolve_on_open(active: &ActiveWorkspace, intent: &Intent) -> Vec<NotePath> {
    let Some(restore) = &intent.restore else {
        return vec![intent.target.clone()];
    };
    if restore.finished {
        return vec![];
    }
    let Some(item) = trash_target(intent) else {
        return vec![intent.target.clone()];
    };
    let transfer = TrashTransfer::new(item, intent.deletion_id);
    if moved_bytes(active, intent, &item).is_some() {
        let mut paths = rewrites::finish(active, &restore.rewrites);
        if sync_destination(active, &intent.target).is_err() || transfer.finish().is_err() {
            paths.push(intent.target.clone());
        }
        return paths;
    }

    roll_back_unmoved(active, intent, &transfer)
}

fn roll_back_unmoved(
    active: &ActiveWorkspace,
    intent: &Intent,
    transfer: &TrashTransfer<'_>,
) -> Vec<NotePath> {
    let restore = intent
        .restore
        .as_ref()
        .expect("restore intent was recorded");
    let settled = transfer.roll_back().is_ok()
        && trash_target(intent).is_some_and(|item| item.verified_bytes().is_ok());
    if settled {
        return rewrites::rollback(active, &restore.rewrites);
    }

    let mut paths = vec![intent.target.clone()];
    paths.extend(
        restore
            .rewrites
            .iter()
            .map(|rewrite| rewrite.path().clone()),
    );
    paths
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

fn sync_destination(active: &ActiveWorkspace, path: &NotePath) -> Result<(), WorkspaceError> {
    let (directory, _) = note_directory(&active.root, path)?;
    sync_directory(&directory)
}

fn finish(
    active: &ActiveWorkspace,
    record: &DeleteJournal,
    intent: &mut Intent,
    bytes: Vec<u8>,
) -> Result<RestoreReceipt, DeleteRestoreError> {
    let path = &intent.target;
    let revision = &intent.observed[path];
    let source = Source::from_bytes(&bytes)?;
    let target = source.into_snapshot(path.clone(), revision.clone());
    let failure = || incomplete(path);
    let restore = intent.restore.as_mut().ok_or_else(failure)?;
    let sources = rewrites::snapshots(&restore.rewrites);
    let unresolved = rewrites::finish(active, &restore.rewrites);
    if !unresolved.is_empty() {
        return Err(rewrites::incomplete(unresolved));
    }
    if restore.finished {
        record.sync_publication().map_err(|_| failure())?;
    } else {
        sync_destination(active, path).map_err(|_| failure())?;
        let item = trash_target(intent).ok_or_else(failure)?;
        TrashTransfer::new(item, intent.deletion_id)
            .finish()
            .map_err(|_| failure())?;
        intent
            .restore
            .as_mut()
            .expect("restore intent was recorded")
            .finished = true;
        record
            .persist(intent)
            .map_err(|_| incomplete(&target.path))?;
    }
    Ok(RestoreReceipt { target, sources })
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
