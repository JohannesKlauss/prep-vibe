use std::{
    fs,
    io::{self, Write},
    path::PathBuf,
};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{
    ActiveWorkspace, DraftChanges, ErrorKind, NotePath, Revision, Snapshot, WorkspaceError,
    WorkspaceHandle, WorkspaceStore, digest,
    draft::{ReplaceNote, Source, current_note, note_directory, replace_note},
};

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(transparent)]
pub struct ConflictId(Uuid);

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ConflictChoice {
    External,
    PrepVibe,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Conflict {
    id: ConflictId,
    path: NotePath,
    external_markdown: String,
    draft_markdown: String,
}

pub(super) struct PendingConflict {
    review: Conflict,
    external_revision: Revision,
    draft: Source,
    bytes: Vec<u8>,
}

impl ActiveWorkspace {
    pub(super) fn review(&mut self, path: NotePath, external: &[u8], draft: Source) -> Conflict {
        let id = ConflictId(Uuid::new_v4());
        let bytes = draft.to_bytes();
        let conflict = Conflict {
            id,
            path: path.clone(),
            external_markdown: String::from_utf8_lossy(external).into_owned(),
            draft_markdown: String::from_utf8_lossy(&bytes).into_owned(),
        };
        self.conflicts.insert(
            path,
            PendingConflict {
                review: conflict.clone(),
                external_revision: Revision::of(external),
                draft,
                bytes,
            },
        );
        conflict
    }
}

fn recovery_path(
    store: &WorkspaceStore,
    active: &ActiveWorkspace,
    path: &NotePath,
) -> Result<PathBuf, WorkspaceError> {
    let state_dir = store
        .last_file
        .parent()
        .ok_or_else(WorkspaceError::recovery_needed)?;
    let note_key = digest(path.0.as_bytes());
    Ok(state_dir
        .join("recovery")
        .join(&active.recovery_key)
        .join(format!("{note_key}.md")))
}

fn recovery_failed() -> WorkspaceError {
    WorkspaceError::message(
        ErrorKind::WriteFailed,
        "Prep Vibe couldn’t make a local recovery copy.",
    )
}

fn persist_recovery(
    store: &WorkspaceStore,
    active: &ActiveWorkspace,
    path: &NotePath,
    bytes: &[u8],
) -> Result<(), WorkspaceError> {
    let target = recovery_path(store, active, path)?;
    let directory = target
        .parent()
        .ok_or_else(WorkspaceError::recovery_needed)?;
    fs::create_dir_all(directory).map_err(|_| recovery_failed())?;
    let mut temporary =
        tempfile::NamedTempFile::new_in(directory).map_err(|_| recovery_failed())?;
    temporary.write_all(bytes).map_err(|_| recovery_failed())?;
    temporary
        .as_file()
        .sync_all()
        .map_err(|_| recovery_failed())?;
    temporary.persist(target).map_err(|_| recovery_failed())?;
    Ok(())
}

fn clear_recovery(
    store: &WorkspaceStore,
    active: &ActiveWorkspace,
    path: &NotePath,
) -> Result<(), WorkspaceError> {
    match fs::remove_file(recovery_path(store, active, path)?) {
        Ok(()) => Ok(()),
        Err(error) if recovery_missing(&error) => Ok(()),
        Err(_) => Err(WorkspaceError::recovery_needed()),
    }
}

pub(super) fn update_existing_recovery(
    store: &WorkspaceStore,
    active: &ActiveWorkspace,
    path: &NotePath,
    bytes: &[u8],
) -> Result<(), WorkspaceError> {
    // If cleanup fails after a commit, reopening can ignore a copy that matches the saved note.
    match read_recovery(store, active, path)? {
        Some(existing) if existing != bytes => persist_recovery(store, active, path, bytes),
        _ => Ok(()),
    }
}

pub(super) fn remove_saved_recovery(
    store: &WorkspaceStore,
    active: &ActiveWorkspace,
    path: &NotePath,
) {
    // The note write has already committed. A cleanup error must not cause edit replay.
    let _ = clear_recovery(store, active, path);
}

pub(super) fn review_recovery(
    store: &WorkspaceStore,
    active: &mut ActiveWorkspace,
    path: &NotePath,
    disk: &[u8],
) -> Result<Option<Conflict>, WorkspaceError> {
    if let Some(pending) = active.conflicts.get(path) {
        return Ok(Some(pending.review.clone()));
    }
    match read_recovery(store, active, path)? {
        Some(bytes) if bytes != disk => Ok(Some(active.review(
            path.clone(),
            disk,
            Source::from_bytes(&bytes)?,
        ))),
        Some(_) => {
            remove_saved_recovery(store, active, path);
            Ok(None)
        }
        None => Ok(None),
    }
}

fn read_recovery(
    store: &WorkspaceStore,
    active: &ActiveWorkspace,
    path: &NotePath,
) -> Result<Option<Vec<u8>>, WorkspaceError> {
    match fs::read(recovery_path(store, active, path)?) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if recovery_missing(&error) => Ok(None),
        Err(_) => Err(WorkspaceError::recovery_needed()),
    }
}

fn recovery_missing(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
    )
}

pub fn recover_draft(store: &WorkspaceStore, draft: DraftChanges) -> Result<(), WorkspaceError> {
    let active = store.active()?;
    let active = active
        .as_ref()
        .filter(|active| active.handle == draft.workspace)
        .ok_or_else(WorkspaceError::invalid_request)?;
    let source = draft.materialize(active, None)?;
    persist_recovery(store, active, &draft.path, &source.to_bytes())
}

pub fn discard_recovery(
    store: &WorkspaceStore,
    workspace: WorkspaceHandle,
    path: NotePath,
) -> Result<(), WorkspaceError> {
    if !path.is_valid() {
        return Err(WorkspaceError::invalid_request());
    }
    let active = store.active()?;
    let active = active
        .as_ref()
        .filter(|active| active.handle == workspace)
        .ok_or_else(WorkspaceError::invalid_request)?;
    clear_recovery(store, active, &path)
}

pub fn apply_conflict_choice(
    store: &WorkspaceStore,
    workspace: WorkspaceHandle,
    id: ConflictId,
    choice: ConflictChoice,
) -> Result<Snapshot, WorkspaceError> {
    let mut active = store.active()?;
    let active = active
        .as_mut()
        .filter(|active| active.handle == workspace)
        .ok_or_else(WorkspaceError::invalid_request)?;
    let (path, pending) = active
        .conflicts
        .iter()
        .find(|(_, pending)| pending.review.id == id)
        .ok_or_else(WorkspaceError::invalid_request)?;
    let path = path.clone();
    let (directory, name) =
        note_directory(&active.root, &path).map_err(|_| WorkspaceError::recovery_needed())?;
    let (permissions, disk) =
        current_note(&directory, &name).map_err(|_| WorkspaceError::recovery_needed())?;
    let external_revision = Revision::of(&disk);
    let draft = pending.draft.clone();
    if external_revision != pending.external_revision {
        return Err(WorkspaceError::conflict(active.review(path, &disk, draft)));
    }

    let (source, revision) = match choice {
        ConflictChoice::External => {
            let source =
                Source::from_bytes(&disk).map_err(|_| WorkspaceError::recovery_needed())?;
            clear_recovery(store, active, &path)?;
            (source, external_revision)
        }
        ConflictChoice::PrepVibe => {
            update_existing_recovery(store, active, &path, &pending.bytes)?;
            if pending.bytes != disk
                && let ReplaceNote::Changed(external) =
                    replace_note(&directory, &name, &disk, &pending.bytes, permissions).map_err(
                        |error| {
                            if error.kind == ErrorKind::NoteUnavailable {
                                WorkspaceError::recovery_needed()
                            } else {
                                error
                            }
                        },
                    )?
            {
                return Err(WorkspaceError::conflict(
                    active.review(path, &external, draft),
                ));
            }
            let revision = Revision::of(&pending.bytes);
            remove_saved_recovery(store, active, &path);
            (draft, revision)
        }
    };
    active.conflicts.remove(&path);
    active.acknowledge(&path, source.clone(), revision.clone());
    Ok(source.into_snapshot(path, revision, None))
}
