use std::{
    fs::{self, File},
    io::{self, Write},
    path::PathBuf,
};

use super::{
    ActiveWorkspace, DraftChanges, NoteEntry, NotePath, WorkspaceError, WorkspaceHandle,
    WorkspaceStore, digest, draft::Source,
};

const PENDING: u8 = b'P';
const RETIRED: u8 = b'R';
const CREATE_INTERRUPTED: u8 = b'C';

struct RecoveryFiles {
    record: PathBuf,
    legacy_copy: PathBuf,
}

enum RecoveryRecord {
    Missing,
    Pending(Vec<u8>),
    Legacy(Vec<u8>),
    CreateInterrupted { path: NotePath, bytes: Vec<u8> },
    Retired,
}

impl RecoveryFiles {
    fn for_note(
        store: &WorkspaceStore,
        active: &ActiveWorkspace,
        path: &NotePath,
    ) -> Result<Self, WorkspaceError> {
        let directory = recovery_directory(store, active)?;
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
                Some(CREATE_INTERRUPTED) => {
                    let end = data
                        .iter()
                        .position(|byte| *byte == b'\n')
                        .ok_or_else(WorkspaceError::recovery_needed)?;
                    let path = std::str::from_utf8(&data[1..end])
                        .map_err(|_| WorkspaceError::recovery_needed())?;
                    let path = NotePath(path.to_owned());
                    if !path.is_valid() {
                        return Err(WorkspaceError::recovery_needed());
                    }
                    Ok(RecoveryRecord::CreateInterrupted {
                        path,
                        bytes: data.split_off(end + 1),
                    })
                }
                Some(RETIRED) => Ok(RecoveryRecord::Retired),
                _ => Err(WorkspaceError::recovery_needed()),
            },
            None => Ok(read_if_present(&self.legacy_copy)?
                .map_or(RecoveryRecord::Missing, RecoveryRecord::Legacy)),
        }
    }

    fn persist(&self, bytes: &[u8]) -> Result<(), WorkspaceError> {
        self.persist_record(PENDING, bytes)
    }

    fn persist_record(&self, kind: u8, bytes: &[u8]) -> Result<(), WorkspaceError> {
        let directory = self
            .record
            .parent()
            .ok_or_else(WorkspaceError::recovery_needed)?;
        fs::create_dir_all(directory).map_err(|_| recovery_failed())?;
        let mut temporary =
            tempfile::NamedTempFile::new_in(directory).map_err(|_| recovery_failed())?;
        temporary
            .write_all(&[kind])
            .map_err(|_| recovery_failed())?;
        temporary.write_all(bytes).map_err(|_| recovery_failed())?;
        temporary
            .as_file()
            .sync_all()
            .map_err(|_| recovery_failed())?;
        temporary
            .persist(&self.record)
            .map_err(|_| recovery_failed())?;
        File::open(directory)
            .and_then(|directory| directory.sync_all())
            .map_err(|_| recovery_failed())?;
        if kind == CREATE_INTERRUPTED {
            for parent in directory.ancestors().skip(1).take(2) {
                File::open(parent)
                    .and_then(|directory| directory.sync_all())
                    .map_err(|_| recovery_failed())?;
            }
        }
        Ok(())
    }

    fn clear(&self) -> Result<(), WorkspaceError> {
        // A retired record continues to cover its legacy copy until both can be removed.
        remove_if_present(&self.legacy_copy)?;
        remove_if_present(&self.record)
    }
}

fn recovery_directory(
    store: &WorkspaceStore,
    active: &ActiveWorkspace,
) -> Result<PathBuf, WorkspaceError> {
    let state_dir = store
        .last_file
        .parent()
        .ok_or_else(WorkspaceError::recovery_needed)?;
    Ok(state_dir.join("recovery").join(&active.recovery_key))
}

fn recovery_failed() -> WorkspaceError {
    WorkspaceError::WriteFailed {
        message: "Prep Vibe couldn’t make a local recovery copy.".into(),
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
            RecoveryRecord::Pending(existing)
            | RecoveryRecord::CreateInterrupted {
                bytes: existing, ..
            } if existing == bytes => (),
            RecoveryRecord::Pending(_)
            | RecoveryRecord::Legacy(_)
            | RecoveryRecord::CreateInterrupted { .. } => files.persist(bytes)?,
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

pub(super) fn check_recovery(
    store: &WorkspaceStore,
    active: &ActiveWorkspace,
    path: &NotePath,
    disk: Option<&[u8]>,
) -> Result<(), WorkspaceError> {
    active.check_image_mutation(path)?;
    check_draft_recovery(store, active, path, disk)
}

pub(super) fn check_draft_recovery(
    store: &WorkspaceStore,
    active: &ActiveWorkspace,
    path: &NotePath,
    disk: Option<&[u8]>,
) -> Result<(), WorkspaceError> {
    let files = RecoveryFiles::for_note(store, active, path)?;
    let (bytes, copy) = match files.read()? {
        RecoveryRecord::Pending(bytes) | RecoveryRecord::CreateInterrupted { bytes, .. } => {
            (bytes, &files.record)
        }
        RecoveryRecord::Legacy(bytes) => (bytes, &files.legacy_copy),
        RecoveryRecord::Missing | RecoveryRecord::Retired => return Ok(()),
    };
    if Some(bytes.as_slice()) == disk {
        return match RecoveryCommit::prepare(store, active, path, &bytes)?
            .and_then(RecoveryCommit::finish)
        {
            Some(message) => Err(WorkspaceError::WriteFailed {
                message: message.into(),
            }),
            None => Ok(()),
        };
    }

    Err(WorkspaceError::Conflict {
        path: path.clone(),
        message: format!(
            "“{}” has a recovery copy that differs from the saved note. Prep Vibe stopped. Recovery copy: {}",
            path.0,
            copy.display(),
        ),
    })
}

pub(super) fn retain_interrupted_create(
    store: &WorkspaceStore,
    active: &ActiveWorkspace,
    path: &NotePath,
    draft: &Source,
) -> Result<(), WorkspaceError> {
    let files = RecoveryFiles::for_note(store, active, path)?;
    // A later failure may already have preserved more recent edits.
    let retained = match files.read()? {
        RecoveryRecord::Missing | RecoveryRecord::Retired => draft.to_bytes(),
        RecoveryRecord::Pending(bytes) | RecoveryRecord::Legacy(bytes)
            if is_missing(active, path) =>
        {
            bytes
        }
        _ => return Ok(()),
    };
    let mut bytes = path.0.as_bytes().to_vec();
    bytes.push(b'\n');
    bytes.extend(retained);
    files.persist_record(CREATE_INTERRUPTED, &bytes)
}

pub(super) fn include_unavailable_create_drafts(
    store: &WorkspaceStore,
    active: &ActiveWorkspace,
    notes: &mut Vec<NoteEntry>,
) -> Result<(), WorkspaceError> {
    let entries = match fs::read_dir(recovery_directory(store, active)?) {
        Ok(entries) => entries,
        Err(error) if recovery_missing(&error) => return Ok(()),
        Err(_) => return Err(WorkspaceError::recovery_needed()),
    };
    for entry in entries {
        let record = entry.map_err(|_| WorkspaceError::recovery_needed())?.path();
        if record.extension().is_none_or(|ext| ext != "draft") {
            continue;
        }
        let files = RecoveryFiles {
            legacy_copy: record.with_extension("md"),
            record,
        };
        if let Ok(RecoveryRecord::CreateInterrupted { path, bytes }) = files.read()
            && !notes.iter().any(|note| note.path == path)
        {
            let source = Source::from_bytes(&bytes)?;
            notes.push(NoteEntry::from_markdown(path, Some(&source.markdown_lf)));
        }
    }
    Ok(())
}

pub(super) fn is_missing(active: &ActiveWorkspace, path: &NotePath) -> bool {
    active
        .root
        .symlink_metadata(&path.0)
        .is_err_and(|error| error.kind() == io::ErrorKind::NotFound)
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
