use std::{fs, io, path::Path};

use cap_std::{ambient_authority, fs::Dir};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{
    ActiveWorkspace, CampaignJournal, DeleteFailure, DeleteJournal, DeleteRestoreError, Intent,
    NotePath, NoteRewrite, Snapshot, WorkspaceError, WorkspaceHandle, WorkspaceStore,
    journal::Restoration,
    trash::{self, TrashTarget},
};
use crate::workspace::draft::{Source, note_directory, sync_directory};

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
    mut checkpoint: impl FnMut(Checkpoint) -> Result<(), WorkspaceError>,
) -> Result<RestoreReceipt, DeleteRestoreError> {
    let invalid = WorkspaceError::invalid_request;
    if request.operation_id.is_nil() || request.deletion_id.is_nil() || !request.rewrites.is_empty()
    {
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
    let (record, mut intent) = journal
        .records()?
        .into_iter()
        .find(|(_, intent)| {
            intent.workspace == request.workspace && intent.deletion_id == request.deletion_id
        })
        .ok_or_else(invalid)?;
    if intent
        .restore
        .is_some_and(|restore| restore.operation_id != request.operation_id)
    {
        return Err(invalid().into());
    }
    let item = trash_target(&intent).ok_or_else(invalid)?;

    if intent.restore.is_some()
        && let Some(bytes) = moved_bytes(active, &intent, &item)
    {
        return finish(active, &record, &mut intent, bytes);
    }
    if intent.is_restored() {
        return Err(incomplete(&intent.target));
    }

    let target = &intent.target;
    destination_available(active, target)?;
    item.verified_bytes().map_err(|_| unavailable(target))?;
    if intent.restore.is_none() {
        intent.restore = Some(Restoration {
            operation_id: request.operation_id,
            finished: false,
        });
        record.persist(&intent)?;
    }

    checkpoint(Checkpoint::BeforeMove)?;
    let item = trash_target(&intent).ok_or_else(invalid)?;
    move_back(active, &intent.target, &item)?;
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
    (origin.identity == item.identity
        && fs::symlink_metadata(item.path)
            .is_err_and(|error| error.kind() == io::ErrorKind::NotFound))
    .then_some(origin.bytes)
}

pub(super) fn resolved_on_open(active: &ActiveWorkspace, intent: &Intent) -> bool {
    intent.is_restored()
        || trash_target(intent).is_some_and(|item| {
            item.verified_bytes().is_ok() || moved_bytes(active, intent, &item).is_some()
        })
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

fn trash_directory(path: &Path) -> io::Result<Dir> {
    let parent = path
        .parent()
        .ok_or_else(|| io::Error::from(io::ErrorKind::NotFound))?;
    Dir::open_ambient_dir(parent, ambient_authority())
}

#[cfg(target_os = "macos")]
fn move_back(
    active: &ActiveWorkspace,
    path: &NotePath,
    item: &TrashTarget<'_>,
) -> Result<(), DeleteRestoreError> {
    use rustix::fs::{RenameFlags, renameat_with};

    let original = active.root_path.join(&path.0);
    let parent = original.parent().ok_or_else(|| folder_unavailable(path))?;
    if fs::canonicalize(parent).as_deref().ok() != Some(parent) {
        return Err(folder_unavailable(path));
    }
    let (destination, name) =
        note_directory(&active.root, path).map_err(|_| folder_unavailable(path))?;
    let source = trash_directory(item.path).map_err(|_| unavailable(path))?;
    let trashed_name = item.path.file_name().ok_or_else(|| unavailable(path))?;
    item.verified_bytes().map_err(|_| unavailable(path))?;
    renameat_with(
        &source,
        trashed_name,
        &destination,
        &name,
        RenameFlags::NOREPLACE,
    )
    .map_err(|error| match io::Error::from(error).kind() {
        io::ErrorKind::AlreadyExists => occupied(path),
        io::ErrorKind::NotFound => unavailable(path),
        _ => blocked(path, "Prep Vibe couldn’t move this note back from Trash."),
    })
}

#[cfg(not(target_os = "macos"))]
fn move_back(
    _active: &ActiveWorkspace,
    path: &NotePath,
    _item: &TrashTarget<'_>,
) -> Result<(), DeleteRestoreError> {
    Err(unavailable(path))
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
    if let Some(restore) = intent.restore.as_mut().filter(|restore| !restore.finished) {
        let (directory, _) = note_directory(&active.root, path).map_err(|_| failure())?;
        sync_directory(&directory).map_err(|_| failure())?;
        let item = intent.trash_item.as_deref().ok_or_else(failure)?;
        let directory = trash_directory(item).map_err(|_| failure())?;
        sync_directory(&directory).map_err(|_| failure())?;
        restore.finished = true;
        record
            .persist(intent)
            .map_err(|_| incomplete(&target.path))?;
    } else {
        record.sync_publication().map_err(|_| failure())?;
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
