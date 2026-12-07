use std::path::{Path, PathBuf};

use cap_std::fs::{Dir, Permissions};
use serde::Serialize;

use super::{
    ActiveWorkspace, DraftChanges, NotePath, Revision, Snapshot, WorkspaceError, WorkspaceStore,
    draft::{ReplaceNote, Source, current_note, note_directory, replace_note, sync_directory},
    recovery::RecoveryCommit,
};

#[derive(Debug, Serialize)]
pub struct SaveReceipt {
    pub(super) revision: Revision,
    #[serde(skip_serializing_if = "Option::is_none", rename = "recoveryWarning")]
    recovery_warning: Option<&'static str>,
}

pub(super) struct NoteOnDisk {
    pub(super) path: NotePath,
    pub(super) file: Option<(Permissions, Vec<u8>)>,
}

impl NoteOnDisk {
    pub(super) fn bytes(&self) -> Option<&[u8]> {
        self.file.as_ref().map(|(_, disk)| disk.as_slice())
    }
}

pub fn save_draft(
    store: &WorkspaceStore,
    draft: DraftChanges,
) -> Result<SaveReceipt, WorkspaceError> {
    if !draft.path.is_valid() {
        return Err(WorkspaceError::invalid_request());
    }
    let mut active = store.active()?;
    let active = active
        .as_mut()
        .filter(|active| active.handle == draft.workspace)
        .ok_or_else(WorkspaceError::invalid_request)?;
    let _lock = store.lock_note_writes(active)?;
    let location = note_directory(&active.root, &draft.path)?;
    let expected = current_note(&location.0, &location.1)?;
    let disk = &expected.1;
    let source = draft.materialize(active, Some(disk))?;
    if Revision::of(disk) != draft.base || active.conflicts.contains_key(&draft.path) {
        return Err(WorkspaceError::conflict(
            active.review(draft.path, disk, source),
        ));
    }

    let write = DraftWrite {
        location,
        previous: NoteOnDisk {
            path: draft.path,
            file: Some(expected),
        },
    };
    Ok(write.publish(store, active, source)?.finish_save(active))
}

pub(super) fn keep_conflict_draft(
    store: &WorkspaceStore,
    active: &mut ActiveWorkspace,
    previous: NoteOnDisk,
    source: Source,
) -> Result<(Snapshot, Option<&'static str>), WorkspaceError> {
    if previous.file.is_none() {
        create_note_parent(&active.root, Path::new(&previous.path.0))?;
    }
    let write = DraftWrite {
        location: note_directory(&active.root, &previous.path)?,
        previous,
    };
    Ok(write
        .publish(store, active, source)?
        .finish_conflict(active))
}

struct DraftWrite {
    location: (Dir, PathBuf),
    previous: NoteOnDisk,
}

impl DraftWrite {
    fn publish(
        self,
        store: &WorkspaceStore,
        active: &mut ActiveWorkspace,
        source: Source,
    ) -> Result<PublishedDraft, WorkspaceError> {
        let (directory, name) = self.location;
        let NoteOnDisk { path, file } = self.previous;
        let (permissions, disk) = file.unzip();
        let disk = disk.as_deref();
        let bytes = source.to_bytes();
        let recovery = RecoveryCommit::prepare(store, active, &path, &bytes)?;

        if Some(bytes.as_slice()) != disk
            && let ReplaceNote::Changed(external) =
                replace_note(&directory, &name, disk.zip(permissions), &bytes)?
        {
            return Err(WorkspaceError::conflict(
                active.review(path, &external, source),
            ));
        }
        if disk.is_none() {
            sync_directory(&directory)?;
            sync_note_ancestors(&active.root, Path::new(&path.0))?;
        }

        Ok(PublishedDraft {
            path,
            source,
            revision: Revision::of(&bytes),
            recovery,
        })
    }
}

struct PublishedDraft {
    path: NotePath,
    source: Source,
    revision: Revision,
    recovery: Option<RecoveryCommit>,
}

impl PublishedDraft {
    fn finish_save(self, active: &mut ActiveWorkspace) -> SaveReceipt {
        active.acknowledge(&self.path, self.source, self.revision.clone());
        SaveReceipt {
            revision: self.revision,
            recovery_warning: self.recovery.and_then(RecoveryCommit::finish),
        }
    }

    fn finish_conflict(self, active: &mut ActiveWorkspace) -> (Snapshot, Option<&'static str>) {
        let recovery_warning = self.recovery.and_then(RecoveryCommit::finish);
        active.conflicts.remove(&self.path);
        let snapshot = active.acknowledge_snapshot(self.path, self.source, self.revision);
        (snapshot, recovery_warning)
    }
}

fn create_note_parent(root: &Dir, path: &Path) -> Result<(), WorkspaceError> {
    if let Some(parent) = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
    {
        root.create_dir_all(parent)
            .map_err(|_| WorkspaceError::recovery_needed())?;
    }
    Ok(())
}

fn sync_note_ancestors(root: &Dir, path: &Path) -> Result<(), WorkspaceError> {
    for ancestor in path.ancestors().skip(2) {
        let ancestor = if ancestor.as_os_str().is_empty() {
            Path::new(".")
        } else {
            ancestor
        };
        let dir = root
            .open_dir(ancestor)
            .map_err(|_| WorkspaceError::recovery_needed())?;
        sync_directory(&dir)?;
    }
    Ok(())
}
