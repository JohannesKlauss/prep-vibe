use std::io;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{
    ActiveWorkspace, CampaignJournal, DeleteFailure, DeleteJournal, DeleteRestoreError, Intent,
    NotePath, NoteRewrite, Snapshot, WorkspaceError, WorkspaceHandle, WorkspaceStore,
    journal::Restoration,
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
    sources: Vec<Snapshot>,
}

pub(super) enum Checkpoint {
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
    if !request.rewrites.is_empty() {
        return Err(invalid().into());
    }

    let active = store.active()?;
    let active = active
        .as_ref()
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
            intent.workspace == request.workspace && intent.deletion_id == request.deletion_id
        })
        .ok_or_else(invalid)?;
    restore_intent(active, deletion, request.operation_id, checkpoint)
}

fn restore_intent(
    active: &ActiveWorkspace,
    (record, mut intent): (DeleteJournal, Intent),
    operation_id: Uuid,
    mut checkpoint: impl FnMut(Checkpoint) -> Result<(), WorkspaceError>,
) -> Result<RestoreReceipt, DeleteRestoreError> {
    if intent
        .restore
        .is_some_and(|restore| restore.operation_id != operation_id)
    {
        return Err(WorkspaceError::invalid_request().into());
    }
    let item = trash_target(&intent).ok_or_else(WorkspaceError::invalid_request)?;
    let transfer = TrashTransfer::new(item, intent.deletion_id);

    if intent.restore.is_some()
        && let Some(bytes) = moved_bytes(active, &intent, &item)
    {
        return finish(active, &record, &mut intent, bytes);
    }
    if intent.is_restored() {
        return Err(incomplete(&intent.target));
    }

    destination_available(active, &intent.target)?;
    transfer.verify_available(&intent.target)?;
    if intent.restore.is_none() {
        intent.restore = Some(Restoration {
            operation_id,
            finished: false,
        });
        record.persist(&intent)?;
    } else {
        record.sync_publication()?;
    }

    checkpoint(Checkpoint::BeforeMove)?;
    let item = trash_target(&intent).ok_or_else(WorkspaceError::invalid_request)?;
    let transfer = TrashTransfer::new(item, intent.deletion_id);
    transfer.publish(active, &intent.target, || {
        checkpoint(Checkpoint::AfterStaging)
    })?;
    checkpoint(Checkpoint::AfterMove).map_err(|_| incomplete(&intent.target))?;
    let bytes = moved_bytes(active, &intent, &item).ok_or_else(|| incomplete(&intent.target))?;
    finish(active, &record, &mut intent, bytes)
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

pub(super) fn resolved_on_open(active: &ActiveWorkspace, intent: &Intent) -> bool {
    if intent.is_restored() {
        return true;
    }
    let Some(item) = trash_target(intent) else {
        return false;
    };
    let transfer = TrashTransfer::new(item, intent.deletion_id);
    if moved_bytes(active, intent, &item).is_some() {
        return sync_destination(active, &intent.target).is_ok() && transfer.finish().is_ok();
    }
    if transfer.staged_item_exists().is_ok_and(|exists| exists) {
        return transfer.roll_back().is_ok();
    }
    item.verified_bytes().is_ok() && transfer.finish().is_ok()
}

fn destination_available(
    active: &ActiveWorkspace,
    path: &NotePath,
) -> Result<(), DeleteRestoreError> {
    match active.root.symlink_metadata(&path.0) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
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
    let restore = intent.restore.ok_or_else(failure)?;
    if restore.finished {
        record.sync_publication().map_err(|_| failure())?;
    } else {
        sync_destination(active, path).map_err(|_| failure())?;
        let item = trash_target(intent).ok_or_else(failure)?;
        TrashTransfer::new(item, intent.deletion_id)
            .finish()
            .map_err(|_| failure())?;
        intent.restore = Some(Restoration {
            finished: true,
            ..restore
        });
        record
            .persist(intent)
            .map_err(|_| incomplete(&target.path))?;
    }
    Ok(RestoreReceipt {
        target,
        sources: vec![],
    })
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
        message: "Prep Vibe couldn’t verify the restoration. Check this note in Finder or Trash.",
    })
}
