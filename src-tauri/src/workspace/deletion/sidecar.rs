use std::{
    fs, io,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};

use super::{
    ActiveWorkspace, NotePath, WorkspaceError,
    trash::{FileIdentity, TrashContent, TrashTarget},
};
use crate::workspace::{
    draft::note_directory,
    images::{has_other_sidecar_owner, is_managed_sidecar, sidecar_name},
};

#[derive(Deserialize, Serialize)]
pub(super) struct Sidecar {
    identity: FileIdentity,
    pub(super) trash_item: Option<PathBuf>,
}

pub(super) fn path(note: &NotePath) -> PathBuf {
    let path = Path::new(&note.0);
    path.with_file_name(sidecar_name(Path::new(
        path.file_name().expect("validated note path"),
    )))
}

impl Sidecar {
    pub(super) fn at_origin(
        active: &ActiveWorkspace,
        note: &NotePath,
    ) -> Result<Option<Self>, WorkspaceError> {
        let (parent, owner) = note_directory(&active.root, note)?;
        let name = sidecar_name(&owner);
        match parent.symlink_metadata(&name) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(unavailable(note)),
            Ok(_) => (),
        }
        if !is_managed_sidecar(&parent, &name).map_err(|_| unavailable(note))?
            || has_other_sidecar_owner(&parent, &owner).map_err(|_| unavailable(note))?
        {
            return Err(WorkspaceError::PathTaken { path: note.clone() });
        }
        let visible = active.root_path.join(path(note));
        if visible.canonicalize().ok().as_ref() != Some(&visible) {
            return Err(unavailable(note));
        }
        let metadata = parent
            .open_dir(&name)
            .and_then(|dir| dir.into_std_file().metadata())
            .map_err(|_| unavailable(note))?;
        let identity = FileIdentity::of(&metadata).ok_or_else(|| unavailable(note))?;
        let sidecar = Self {
            identity,
            trash_item: None,
        };
        sidecar
            .target(&visible)
            .verify()
            .map_err(|_| unavailable(note))?;
        Ok(Some(sidecar))
    }

    pub(super) fn target<'a>(&self, path: &'a Path) -> TrashTarget<'a> {
        TrashTarget {
            path,
            identity: self.identity,
            content: TrashContent::Sidecar,
        }
    }

    pub(super) fn trashed_target(&self) -> Option<TrashTarget<'_>> {
        let path = self.trash_item.as_deref()?;
        (path.is_absolute() && path.file_name().is_some()).then(|| self.target(path))
    }

    pub(super) fn original_at_origin(&self, active: &ActiveWorkspace, note: &NotePath) -> bool {
        let original = active.root_path.join(path(note));
        fs::symlink_metadata(original).is_ok_and(|metadata| {
            metadata.is_dir() && FileIdentity::of(&metadata) == Some(self.identity)
        })
    }
}

fn unavailable(path: &NotePath) -> WorkspaceError {
    WorkspaceError::NoteUnavailable {
        message: format!("Prep Vibe couldn’t access the images for “{}”.", path.0),
    }
}
