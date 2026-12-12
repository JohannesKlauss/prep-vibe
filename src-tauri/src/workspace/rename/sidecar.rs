use std::{
    io,
    path::{Path, PathBuf},
};

use cap_std::fs::{Dir, Metadata};
use serde::{Deserialize, Serialize};
use unicode_normalization::UnicodeNormalization;

use super::{NoteMove, WorkspaceError, files::fold_filename};
use crate::workspace::{
    draft::sync_directory,
    file_move::rename_exclusive,
    images::{has_other_sidecar_owner, is_managed_sidecar, sidecar_name},
};

#[derive(Deserialize, Serialize)]
pub(super) struct SidecarMove {
    device: u64,
    inode: u64,
}

impl SidecarMove {
    #[cfg(unix)]
    fn from_metadata(metadata: Metadata) -> io::Result<Self> {
        use cap_std::fs::MetadataExt;

        Ok(Self {
            device: metadata.dev(),
            inode: metadata.ino(),
        })
    }

    #[cfg(not(unix))]
    fn from_metadata(_: Metadata) -> io::Result<Self> {
        Err(io::ErrorKind::Unsupported.into())
    }

    fn matches(&self, metadata: Metadata) -> bool {
        Self::from_metadata(metadata)
            .is_ok_and(|other| self.device == other.device && self.inode == other.inode)
    }
}

pub(super) struct SidecarPaths<'a> {
    parent: &'a Dir,
    source_note: &'a Path,
    source: PathBuf,
    destination: PathBuf,
    note: &'a NoteMove,
}

impl<'a> SidecarPaths<'a> {
    pub(super) fn new(
        parent: &'a Dir,
        source: &'a Path,
        destination: &Path,
        note: &'a NoteMove,
    ) -> Self {
        Self {
            parent,
            source_note: source,
            source: sidecar_name(source),
            destination: sidecar_name(destination),
            note,
        }
    }

    pub(super) fn plan(&self) -> Result<Option<SidecarMove>, WorkspaceError> {
        if self.source == self.destination {
            return Ok(None);
        }

        let entries = self.entries()?;
        if entries.destination.is_some() {
            return Err(self.collision());
        }
        let Some(source) = entries.source else {
            return Ok(None);
        };

        if !is_managed_sidecar(self.parent, &source).map_err(|_| self.failed())?
            || has_other_sidecar_owner(self.parent, self.source_note).map_err(|_| self.failed())?
        {
            return Err(self.collision());
        }
        SidecarMove::from_metadata(self.metadata(&source)?)
            .map(Some)
            .map_err(|_| self.failed())
    }

    pub(super) fn resume(&self, sidecar: &SidecarMove) -> Result<(), WorkspaceError> {
        let entries = self.entries()?;
        let location = match (entries.source, entries.destination) {
            (Some(source), None) => self.move_source(sidecar, &source)?,
            (None, Some(destination)) if same_name(&destination, &self.destination) => destination,
            (Some(_), Some(_)) => return Err(self.collision()),
            _ => return Err(self.failed()),
        };
        if !sidecar.matches(self.metadata(&location)?) {
            return Err(self.failed());
        }
        sync_directory(self.parent).map_err(|_| self.failed())
    }

    fn move_source(&self, sidecar: &SidecarMove, source: &Path) -> Result<PathBuf, WorkspaceError> {
        if !sidecar.matches(self.metadata(source)?) {
            return Err(self.failed());
        }
        rename_exclusive(self.parent, source, self.parent, &self.destination).map_err(|error| {
            match error.kind() {
                io::ErrorKind::AlreadyExists => self.collision(),
                _ => self.failed(),
            }
        })?;
        Ok(self.destination.clone())
    }

    fn entries(&self) -> Result<Entries, WorkspaceError> {
        let source_key = fold_filename(&self.source.to_string_lossy());
        let destination_key = fold_filename(&self.destination.to_string_lossy());
        let mut entries = Entries::default();
        for entry in self.parent.entries().map_err(|_| self.failed())? {
            let name = PathBuf::from(entry.map_err(|_| self.failed())?.file_name());
            let key = fold_filename(&name.to_string_lossy());
            let slot = if same_name(&name, &self.source) {
                &mut entries.source
            } else if [&source_key, &destination_key].contains(&&key) {
                &mut entries.destination
            } else {
                continue;
            };
            if slot.replace(name).is_some() {
                return Err(self.collision());
            }
        }
        Ok(entries)
    }

    fn metadata(&self, path: &Path) -> Result<Metadata, WorkspaceError> {
        self.parent
            .symlink_metadata(path)
            .map_err(|_| self.failed())
    }

    fn collision(&self) -> WorkspaceError {
        WorkspaceError::PathTaken {
            path: self.note.to.clone(),
        }
    }

    fn failed(&self) -> WorkspaceError {
        WorkspaceError::WriteFailed {
            message: format!(
                "Prep Vibe couldn’t move the images for “{}” to “{}”.",
                self.note.from.0, self.note.to.0
            ),
        }
    }
}

#[derive(Default)]
struct Entries {
    source: Option<PathBuf>,
    destination: Option<PathBuf>,
}

fn same_name(left: &Path, right: &Path) -> bool {
    left.to_string_lossy()
        .nfc()
        .eq(right.to_string_lossy().nfc())
}
