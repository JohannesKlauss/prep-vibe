use std::{
    fs::{self, File},
    io::{self, Write},
    path::PathBuf,
};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{
    ActiveWorkspace, DraftChanges, NotePath, Revision, Snapshot, WorkspaceError, WorkspaceHandle,
    WorkspaceStore, digest,
    draft::{ReplaceNote, Source, current_note, note_directory, replace_note},
};

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(transparent)]
pub struct ConflictId(Uuid);

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum ConflictChoice {
    External,
    PrepVibe,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictResolution {
    choice: ConflictChoice,
    snapshot: Snapshot,
    #[serde(skip_serializing_if = "Option::is_none")]
    recovery_warning: Option<&'static str>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Conflict {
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

const PENDING: u8 = b'P';
const RETIRED: u8 = b'R';

struct RecoveryFiles {
    record: PathBuf,
    legacy_copy: PathBuf,
}

enum RecoveryRecord {
    Missing,
    Pending(Vec<u8>),
    Legacy(Vec<u8>),
    Retired,
}

impl RecoveryFiles {
    fn for_note(
        store: &WorkspaceStore,
        active: &ActiveWorkspace,
        path: &NotePath,
    ) -> Result<Self, WorkspaceError> {
        let state_dir = store
            .last_file
            .parent()
            .ok_or_else(WorkspaceError::recovery_needed)?;
        let directory = state_dir.join("recovery").join(&active.recovery_key);
        let note_key = digest(path.0.as_bytes());
        Ok(Self {
            record: directory.join(format!("{note_key}.draft")),
            legacy_copy: directory.join(format!("{note_key}.md")),
        })
    }

    fn read(&self) -> Result<RecoveryRecord, WorkspaceError> {
        match read_if_present(&self.record)? {
            Some(mut data) => match data.first().copied() {
                Some(PENDING) => Ok(RecoveryRecord::Pending(data.split_off(1))),
                Some(RETIRED) => Ok(RecoveryRecord::Retired),
                _ => Err(WorkspaceError::recovery_needed()),
            },
            None => Ok(read_if_present(&self.legacy_copy)?
                .map_or(RecoveryRecord::Missing, RecoveryRecord::Legacy)),
        }
    }

    fn persist(&self, bytes: &[u8]) -> Result<(), WorkspaceError> {
        let directory = self
            .record
            .parent()
            .ok_or_else(WorkspaceError::recovery_needed)?;
        fs::create_dir_all(directory).map_err(|_| recovery_failed())?;
        let mut temporary =
            tempfile::NamedTempFile::new_in(directory).map_err(|_| recovery_failed())?;
        temporary
            .write_all(&[PENDING])
            .map_err(|_| recovery_failed())?;
        temporary.write_all(bytes).map_err(|_| recovery_failed())?;
        temporary
            .as_file()
            .sync_all()
            .map_err(|_| recovery_failed())?;
        temporary
            .persist(&self.record)
            .map_err(|_| recovery_failed())?;
        Ok(())
    }

    fn clear(&self) -> Result<(), WorkspaceError> {
        // A retired record continues to cover its legacy copy until both can be removed.
        remove_if_present(&self.legacy_copy)?;
        remove_if_present(&self.record)
    }
}

fn recovery_failed() -> WorkspaceError {
    WorkspaceError::WriteFailed {
        message: "Prep Vibe couldn’t make a local recovery copy.",
    }
}

fn read_if_present(path: &std::path::Path) -> Result<Option<Vec<u8>>, WorkspaceError> {
    match fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if recovery_missing(&error) => Ok(None),
        Err(_) => Err(WorkspaceError::recovery_needed()),
    }
}

fn remove_if_present(path: &std::path::Path) -> Result<(), WorkspaceError> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if recovery_missing(&error) => Ok(()),
        Err(_) => Err(WorkspaceError::recovery_needed()),
    }
}

fn recovery_missing(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
    )
}

pub(super) struct RecoveryCommit {
    files: RecoveryFiles,
    file: File,
}

impl RecoveryCommit {
    pub(super) fn prepare(
        store: &WorkspaceStore,
        active: &ActiveWorkspace,
        path: &NotePath,
        bytes: &[u8],
    ) -> Result<Option<Self>, WorkspaceError> {
        let files = RecoveryFiles::for_note(store, active, path)?;
        match files.read()? {
            RecoveryRecord::Missing => return Ok(None),
            RecoveryRecord::Retired => {
                let _ = files.clear();
                return Ok(None);
            }
            RecoveryRecord::Pending(existing) if existing == bytes => (),
            RecoveryRecord::Pending(_) | RecoveryRecord::Legacy(_) => files.persist(bytes)?,
        }
        // Open before replacing the note. Retiring this record needs permission to write its
        // status byte, even when permissions on the parent prevent removing its directory entry.
        let file = File::options()
            .write(true)
            .open(&files.record)
            .map_err(|_| recovery_failed())?;
        Ok(Some(Self { files, file }))
    }

    pub(super) fn finish(mut self) -> Option<&'static str> {
        if self
            .file
            .write_all(&[RETIRED])
            .and_then(|()| self.file.sync_all())
            .is_err()
        {
            return Some("The note was saved, but Prep Vibe couldn’t retire its recovery copy.");
        }
        let _ = self.files.clear();
        None
    }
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
    let files = RecoveryFiles::for_note(store, active, path)?;
    match files.read()? {
        RecoveryRecord::Pending(bytes) | RecoveryRecord::Legacy(bytes) if bytes != disk => Ok(
            Some(active.review(path.clone(), disk, Source::from_bytes(&bytes)?)),
        ),
        RecoveryRecord::Pending(_) | RecoveryRecord::Legacy(_) => {
            if let Ok(Some(commit)) = RecoveryCommit::prepare(store, active, path, disk) {
                commit.finish();
            }
            Ok(None)
        }
        RecoveryRecord::Retired => {
            let _ = files.clear();
            Ok(None)
        }
        RecoveryRecord::Missing => Ok(None),
    }
}

pub fn recover_draft(store: &WorkspaceStore, draft: DraftChanges) -> Result<(), WorkspaceError> {
    let active = store.active()?;
    let active = active
        .as_ref()
        .filter(|active| active.handle == draft.workspace)
        .ok_or_else(WorkspaceError::invalid_request)?;
    let source = draft.materialize(active, None)?;
    RecoveryFiles::for_note(store, active, &draft.path)?.persist(&source.to_bytes())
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
    RecoveryFiles::for_note(store, active, &path)?.clear()
}

pub fn apply_conflict_choice(
    store: &WorkspaceStore,
    workspace: WorkspaceHandle,
    id: ConflictId,
    choice: ConflictChoice,
) -> Result<ConflictResolution, WorkspaceError> {
    let mut active = store.active()?;
    let active = active
        .as_mut()
        .filter(|active| active.handle == workspace)
        .ok_or_else(WorkspaceError::invalid_request)?;
    if let Some((completed, receipt)) = &active.last_resolution
        && *completed == id
    {
        return Ok(receipt.clone());
    }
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

    let (source, revision, recovery_warning) = match choice {
        ConflictChoice::External => {
            let source =
                Source::from_bytes(&disk).map_err(|_| WorkspaceError::recovery_needed())?;
            RecoveryFiles::for_note(store, active, &path)?.clear()?;
            (source, external_revision, None)
        }
        ConflictChoice::PrepVibe => {
            let recovery = RecoveryCommit::prepare(store, active, &path, &pending.bytes)?;
            if pending.bytes != disk
                && let ReplaceNote::Changed(external) =
                    replace_note(&directory, &name, &disk, &pending.bytes, permissions).map_err(
                        |error| {
                            if matches!(error, WorkspaceError::NoteUnavailable { .. }) {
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
            (draft, revision, recovery.and_then(RecoveryCommit::finish))
        }
    };
    active.conflicts.remove(&path);
    active.acknowledge(&path, source.clone(), revision.clone());
    let receipt = ConflictResolution {
        choice,
        snapshot: source.into_snapshot(path, revision),
        recovery_warning,
    };
    // One writer can have one unacknowledged resolution. Replays return the original choice.
    active.last_resolution = Some((id, receipt.clone()));
    Ok(receipt)
}
