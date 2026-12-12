use std::{
    ffi::OsString,
    io,
    path::{Path, PathBuf},
};

use cap_std::fs::Dir;
use caseless::Caseless;
use unicode_normalization::UnicodeNormalization;

use super::sidecar::SidecarPaths;
use super::{ActiveWorkspace, NoteMove, NotePath, Revision, WorkspaceError};
use crate::workspace::{
    draft::{current_note, note_directory, sync_directory},
    file_move::rename_exclusive,
};

pub(super) enum ResumeError {
    MoveRejected(WorkspaceError),
    Unconfirmed(WorkspaceError),
}

impl From<WorkspaceError> for ResumeError {
    fn from(error: WorkspaceError) -> Self {
        Self::Unconfirmed(error)
    }
}

pub(super) struct MoveDirectory {
    directory: Dir,
    source: PathBuf,
    destination: PathBuf,
    note_move: NoteMove,
}

impl MoveDirectory {
    pub(super) fn open(
        active: &ActiveWorkspace,
        note_move: &NoteMove,
    ) -> Result<Self, WorkspaceError> {
        let (directory, source) = note_directory(&active.root, &note_move.from)
            .map_err(|_| unreadable(&note_move.from))?;
        let destination = Path::new(&note_move.to.0)
            .file_name()
            .ok_or_else(WorkspaceError::invalid_request)?
            .into();
        Ok(Self {
            directory,
            source,
            destination,
            note_move: note_move.clone(),
        })
    }

    pub(super) fn check_available(&self) -> Result<(), WorkspaceError> {
        let entries = self.entries()?;
        if !entries.original {
            return Err(unreadable(&self.note_move.from));
        }
        if self.source != self.destination && !entries.destinations.is_empty() {
            return Err(self.occupied());
        }
        Ok(())
    }

    pub(super) fn sidecar(&self) -> SidecarPaths<'_> {
        SidecarPaths::new(
            &self.directory,
            &self.source,
            &self.destination,
            &self.note_move,
        )
    }

    pub(super) fn resume(
        &self,
        base: &Revision,
        revised: &Revision,
    ) -> Result<NotePath, ResumeError> {
        if self.source == self.destination {
            self.verify_revision(&self.source, &self.note_move.from, &[base])?;
            return Ok(self.note_move.from.clone());
        }
        let entries = self.entries()?;
        if entries.original {
            self.move_source(base, entries.destinations)?;
        }
        let name = self.actual_destination()?;
        let path = self.destination_path(&name)?;
        self.verify_revision(Path::new(&name), &path, &[base, revised])?;
        sync_directory(&self.directory)?;
        Ok(path)
    }

    fn move_source(&self, base: &Revision, destinations: Vec<OsString>) -> Result<(), ResumeError> {
        if !destinations.is_empty() {
            let NoteMove { from, to } = &self.note_move;
            return Err(WorkspaceError::Conflict {
                path: to.clone(),
                message: format!(
                    "Prep Vibe couldn’t resume the rename from “{}” to “{}” because both filenames are occupied.",
                    from.0, to.0
                ),
            }
            .into());
        }
        self.verify_revision(&self.source, &self.note_move.from, &[base])?;
        rename_exclusive(
            &self.directory,
            &self.source,
            &self.directory,
            &self.destination,
        )
        .map_err(|error| {
            ResumeError::MoveRejected(match error.kind() {
                io::ErrorKind::AlreadyExists => self.occupied(),
                _ => WorkspaceError::WriteFailed {
                    message: "Prep Vibe couldn’t rename that note.".into(),
                },
            })
        })
    }

    fn verify_revision(
        &self,
        name: &Path,
        path: &NotePath,
        allowed: &[&Revision],
    ) -> Result<(), WorkspaceError> {
        let (_, bytes) = current_note(&self.directory, name).map_err(|_| unreadable(path))?;
        if !allowed.contains(&&Revision::of(&bytes)) {
            return Err(WorkspaceError::conflict(path.clone()));
        }
        Ok(())
    }

    fn entries(&self) -> Result<MoveEntries, WorkspaceError> {
        let wanted = self.destination.as_os_str().to_string_lossy();
        let wanted = fold_filename(&wanted);
        let failed = || unreadable(&self.note_move.from);
        let mut entries = MoveEntries::default();
        for entry in self.directory.entries().map_err(|_| failed())? {
            let name = entry.map_err(|_| failed())?.file_name();
            if name == self.source.as_os_str() {
                entries.original = true;
            } else if name
                .to_str()
                .is_some_and(|name| fold_filename(name) == wanted)
            {
                entries.destinations.push(name);
            }
        }
        Ok(entries)
    }

    fn actual_destination(&self) -> Result<OsString, WorkspaceError> {
        let names = self.entries()?.destinations;
        let wanted = self.destination.as_os_str().to_string_lossy();
        match <[OsString; 1]>::try_from(names) {
            Ok([name]) if name.to_string_lossy().nfc().eq(wanted.nfc()) => Ok(name),
            _ => Err(unreadable(&self.note_move.to)),
        }
    }

    fn destination_path(&self, name: &OsString) -> Result<NotePath, WorkspaceError> {
        let path = Path::new(&self.note_move.to.0).with_file_name(name);
        path.to_str()
            .map(|path| NotePath(path.into()))
            .ok_or_else(WorkspaceError::invalid_request)
    }

    fn occupied(&self) -> WorkspaceError {
        WorkspaceError::PathTaken {
            path: self.note_move.to.clone(),
        }
    }
}

#[derive(Default)]
struct MoveEntries {
    original: bool,
    destinations: Vec<OsString>,
}

pub(super) fn fold_filename(name: &str) -> String {
    name.nfc().default_case_fold().nfc().collect()
}

pub(super) fn unreadable(path: &NotePath) -> WorkspaceError {
    WorkspaceError::NoteUnavailable {
        message: format!("Prep Vibe couldn’t read “{}”.", path.0),
    }
}
