use std::{
    collections::HashSet,
    io,
    path::{Path, PathBuf},
};

use cap_std::fs::{Dir, OpenOptions, OpenOptionsExt};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{
    ActiveWorkspace, CommittedRewrite, DeleteFailure, DeleteRestoreError, NotePath, NoteRewrite,
    Revision, Snapshot, WorkspaceError, stale,
    trash::{self, FileIdentity},
};
use crate::workspace::draft::{
    Source, current_note, note_directory, rewrite_source, sync_directory, write_replacement,
};

#[derive(Deserialize, Serialize)]
struct RewritePlan {
    request: NoteRewrite,
    before: Vec<u8>,
    original: FileIdentity,
    committed: CommittedRewrite,
}

#[derive(Deserialize, Serialize)]
pub(super) struct Rewrite {
    #[serde(flatten)]
    plan: RewritePlan,
    staged: Option<FileIdentity>,
    temporary: Uuid,
    #[serde(default = "previous_exchange_policy")]
    exchange_allowed: bool,
}

fn previous_exchange_policy() -> bool {
    // Older intents populated and published a stage in one step.
    true
}

impl RewritePlan {
    fn new(active: &ActiveWorkspace, request: NoteRewrite) -> Result<Self, DeleteRestoreError> {
        let path = &request.base.path;
        let origin = trash::origin(active, path, &request.base.revision)
            .ok_or_else(|| stale(vec![path.clone()]))?;
        let source = Source::from_bytes(&origin.bytes)?;
        let (after, inverse) = rewrite_source(source, &request.changes)?;
        let revision = Revision::of(&after.to_bytes());
        let snapshot = after.into_snapshot(path.clone(), revision);

        Ok(Self {
            request,
            before: origin.bytes,
            original: origin.identity,
            committed: CommittedRewrite { snapshot, inverse },
        })
    }

    fn bytes_after(&self) -> Result<Vec<u8>, WorkspaceError> {
        let mut source = Source::from_bytes(&self.before)?;
        source
            .markdown_lf
            .clone_from(&self.committed.snapshot.markdown_lf);
        source
            .line_endings
            .clone_from(&self.committed.snapshot.line_endings);

        Ok(source.to_bytes())
    }
}

fn temporary_name(id: Uuid) -> String {
    format!(".prep-vibe-{id}.tmp")
}

fn file_identity(directory: &Dir, name: &Path) -> Option<FileIdentity> {
    if !directory.symlink_metadata(name).ok()?.is_file() {
        return None;
    }

    FileIdentity::of(&directory.open(name).ok()?.into_std().metadata().ok()?)
}

pub(super) fn prepare(
    active: &ActiveWorkspace,
    requests: Vec<NoteRewrite>,
) -> Result<Vec<Rewrite>, DeleteRestoreError> {
    requests
        .into_iter()
        .map(|request| {
            let plan = RewritePlan::new(active, request)?;
            Ok(Rewrite {
                plan,
                staged: None,
                temporary: Uuid::new_v4(),
                exchange_allowed: false,
            })
        })
        .collect()
}

impl Rewrite {
    pub(super) fn path(&self) -> &NotePath {
        &self.plan.request.base.path
    }

    pub(super) fn request(&self) -> &NoteRewrite {
        &self.plan.request
    }

    pub(super) fn committed(&self) -> &CommittedRewrite {
        &self.plan.committed
    }

    pub(super) fn reserve(&mut self, active: &ActiveWorkspace) -> Result<(), DeleteRestoreError> {
        let (directory, _) = note_directory(&active.root, self.path())?;
        let temp = self.temporary_path();
        let staged = reserve_stage(&directory, &temp).map_err(|_| write_error(self.path()))?;
        self.staged = Some(staged);

        Ok(())
    }

    fn temporary_path(&self) -> PathBuf {
        temporary_name(self.temporary).into()
    }

    fn staged_at(&self, directory: &Dir, path: &Path) -> bool {
        self.staged
            .is_some_and(|identity| file_identity(directory, path) == Some(identity))
    }

    fn published_at(&self, directory: &Dir, path: &Path) -> bool {
        self.staged_at(directory, path)
            && bytes_at(directory, path)
                .is_some_and(|bytes| Revision::of(&bytes) == self.committed().snapshot.revision)
    }

    fn original_at(&self, directory: &Dir, path: &Path) -> bool {
        file_identity(directory, path) == Some(self.plan.original)
            && bytes_at(directory, path).is_some_and(|bytes| bytes == self.plan.before)
    }

    pub(super) fn stage(&self, active: &ActiveWorkspace) -> Result<(), DeleteRestoreError> {
        let path = self.path();
        let (directory, name) =
            note_directory(&active.root, path).map_err(|_| write_error(path))?;
        let (permissions, _) = current_note(&directory, &name).map_err(|_| write_error(path))?;
        if !self.original_at(&directory, &name) {
            return Err(stale(vec![path.clone()]));
        }

        self.write_stage(&directory, &self.temporary_path(), permissions)
            .map_err(|_| write_error(path))
    }

    pub(super) fn allow_exchange(&mut self) {
        self.exchange_allowed = true;
    }

    pub(super) fn publish(
        &self,
        active: &ActiveWorkspace,
        before_exchange: impl FnOnce() -> Result<(), WorkspaceError>,
    ) -> Result<(), DeleteRestoreError> {
        let path = self.path();
        let (directory, name) =
            note_directory(&active.root, path).map_err(|_| write_error(path))?;
        let temp = self.temporary_path();
        if !self.exchange_allowed || !self.published_at(&directory, &temp) {
            return Err(write_error(path));
        }
        if !self.original_at(&directory, &name) {
            return Err(stale(vec![path.clone()]));
        }

        before_exchange()?;
        self.publish_stage(&directory, &temp, &name)
    }

    fn publish_stage(
        &self,
        directory: &Dir,
        temp: &Path,
        name: &Path,
    ) -> Result<(), DeleteRestoreError> {
        let path = self.path();
        exchange(directory, temp, name).map_err(|_| write_error(path))?;
        sync_directory(directory).map_err(|_| write_error(path))?;

        // The atomic exchange preserves the exact file that occupied the note path.
        if self.original_at(directory, temp) {
            return Ok(());
        }
        if self.published_at(directory, name) {
            exchange(directory, temp, name).map_err(|_| incomplete(vec![path.clone()]))?;
            sync_directory(directory).map_err(|_| incomplete(vec![path.clone()]))?;
            if self.published_at(directory, temp) {
                return Err(stale(vec![path.clone()]));
            }
        }

        Err(incomplete(vec![path.clone()]))
    }

    fn write_stage(
        &self,
        directory: &Dir,
        name: &Path,
        permissions: cap_std::fs::Permissions,
    ) -> Result<(), WorkspaceError> {
        let failed = WorkspaceError::recovery_needed;
        if !self.staged_at(directory, name) {
            return Err(failed());
        }
        let mut options = OpenOptions::new();
        options.write(true);
        let file = directory.open_with(name, &options).map_err(|_| failed())?;
        let file = file.into_std();
        if FileIdentity::of(&file.metadata().map_err(|_| failed())?) != self.staged {
            return Err(failed());
        }
        file.set_len(0).map_err(|_| failed())?;
        write_replacement(
            &cap_std::fs::File::from_std(file),
            &self.plan.bytes_after()?,
            Some(permissions),
        )?;
        let (_, staged) = current_note(directory, name)?;
        if Revision::of(&staged) != self.committed().snapshot.revision
            || !self.staged_at(directory, name)
        {
            return Err(failed());
        }

        Ok(())
    }

    fn roll_back(&self, active: &ActiveWorkspace) -> Result<(), WorkspaceError> {
        let (directory, name) = note_directory(&active.root, self.path())?;
        let temp = self.temporary_path();

        if !self.exchange_allowed {
            return self.discard_unpublished(&directory, &name, &temp);
        }
        if self.published_at(&directory, &name) && self.original_at(&directory, &temp) {
            exchange(&directory, &temp, &name).map_err(|_| WorkspaceError::recovery_needed())?;
            if !self.published_at(&directory, &temp) {
                return Err(WorkspaceError::recovery_needed());
            }
        }

        self.discard_unpublished(&directory, &name, &temp)
    }

    fn discard_unpublished(
        &self,
        directory: &Dir,
        name: &Path,
        temp: &Path,
    ) -> Result<(), WorkspaceError> {
        if stage_missing(directory, temp)? {
            return self.sync_after_stage_cleanup(directory, name);
        }
        // The journal permits exchange only after the stage has been fully saved.
        if !self.exchange_allowed && self.staged_at(directory, temp) {
            return discard_file(directory, temp);
        }

        let empty = bytes_at(directory, temp).is_some_and(|bytes| bytes.is_empty());
        let owns_empty = empty && (self.staged.is_none() || self.staged_at(directory, temp));
        if owns_empty || self.published_at(directory, temp) {
            return discard_file(directory, temp);
        }

        Err(WorkspaceError::recovery_needed())
    }

    fn sync_after_stage_cleanup(&self, directory: &Dir, name: &Path) -> Result<(), WorkspaceError> {
        let might_have_published = self.exchange_allowed && self.staged.is_some();
        if might_have_published && !self.original_at(directory, name) {
            return Err(WorkspaceError::recovery_needed());
        }

        sync_directory(directory)
    }

    fn finish(&self, active: &ActiveWorkspace) -> Result<(), WorkspaceError> {
        let (directory, _) = note_directory(&active.root, self.path())?;
        let temp = self.temporary_path();
        if !self.is_published(active) {
            return Err(WorkspaceError::recovery_needed());
        }
        if stage_missing(&directory, &temp)? {
            return sync_directory(&directory);
        }
        if !self.original_at(&directory, &temp) {
            return Err(WorkspaceError::recovery_needed());
        }

        discard_file(&directory, &temp)
    }

    pub(super) fn is_published(&self, active: &ActiveWorkspace) -> bool {
        trash::origin(active, self.path(), &self.committed().snapshot.revision)
            .is_some_and(|origin| Some(origin.identity) == self.staged)
    }
}

fn bytes_at(directory: &Dir, path: &Path) -> Option<Vec<u8>> {
    current_note(directory, path).ok().map(|(_, bytes)| bytes)
}

fn stage_missing(directory: &Dir, path: &Path) -> Result<bool, WorkspaceError> {
    match directory.symlink_metadata(path) {
        Ok(_) => Ok(false),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(true),
        Err(_) => Err(WorkspaceError::recovery_needed()),
    }
}

fn discard_file(directory: &Dir, path: &Path) -> Result<(), WorkspaceError> {
    directory
        .remove_file(path)
        .map_err(|_| WorkspaceError::recovery_needed())?;
    sync_directory(directory)
}

#[cfg(target_os = "macos")]
fn exchange(directory: &Dir, left: &Path, right: &Path) -> io::Result<()> {
    use rustix::fs::{RenameFlags, renameat_with};
    const NOFOLLOW_ANY: RenameFlags = RenameFlags::from_bits_retain(0x10);
    renameat_with(
        directory,
        left,
        directory,
        right,
        RenameFlags::EXCHANGE | NOFOLLOW_ANY,
    )
    .map_err(io::Error::from)
}

#[cfg(not(target_os = "macos"))]
fn exchange(_directory: &Dir, _left: &Path, _right: &Path) -> io::Result<()> {
    Err(io::ErrorKind::Unsupported.into())
}

fn reserve_stage(directory: &Dir, name: &Path) -> Result<FileIdentity, WorkspaceError> {
    let failed = WorkspaceError::recovery_needed;
    let mut options = OpenOptions::new();
    options.write(true).create_new(true).mode(0o600);
    let file = directory.open_with(name, &options).map_err(|_| failed())?;
    let result = sync_directory(directory).and_then(|()| {
        FileIdentity::of(&file.into_std().metadata().map_err(|_| failed())?).ok_or_else(failed)
    });
    if result.is_err() {
        let _ = directory.remove_file(name);
    }

    result
}

pub(super) fn valid_requests(requests: &[NoteRewrite]) -> bool {
    let mut seen = HashSet::new();
    requests.iter().all(|request| {
        request.base.is_valid() && seen.insert(&request.base.path) && !request.changes.is_empty()
    })
}

pub(super) fn rollback(active: &ActiveWorkspace, rewrites: &[Rewrite]) -> Vec<NotePath> {
    rewrites
        .iter()
        .rev()
        .filter(|rewrite| rewrite.roll_back(active).is_err())
        .map(|rewrite| rewrite.path().clone())
        .collect()
}

pub(super) fn unverified(active: &ActiveWorkspace, rewrites: &[Rewrite]) -> Vec<NotePath> {
    rewrites
        .iter()
        .filter(|rewrite| !rewrite.is_published(active))
        .map(|rewrite| rewrite.path().clone())
        .collect()
}

pub(super) fn finish(active: &ActiveWorkspace, rewrites: &[Rewrite]) -> Vec<NotePath> {
    rewrites
        .iter()
        .filter(|rewrite| rewrite.finish(active).is_err())
        .map(|rewrite| rewrite.path().clone())
        .collect()
}

pub(super) fn incomplete(paths: Vec<NotePath>) -> DeleteRestoreError {
    DeleteRestoreError::Operation(DeleteFailure::RecoveryIncomplete {
        paths,
        message: "Prep Vibe couldn’t verify the note changes. Check the listed files before trying again.".into(),
    })
}

fn write_error(path: &NotePath) -> DeleteRestoreError {
    DeleteRestoreError::Operation(DeleteFailure::RewriteFailed {
        paths: vec![path.clone()],
        message: "Prep Vibe couldn’t save the link changes.",
    })
}

pub(super) fn snapshots(rewrites: &[Rewrite]) -> Vec<Snapshot> {
    rewrites
        .iter()
        .map(|rewrite| rewrite.committed().snapshot.clone())
        .collect()
}

pub(super) fn remember_sources<'a>(
    active: &mut ActiveWorkspace,
    snapshots: impl IntoIterator<Item = &'a Snapshot>,
) {
    for snapshot in snapshots {
        if let Some(origin) = trash::origin(active, &snapshot.path, &snapshot.revision)
            && let Ok(source) = Source::from_bytes(&origin.bytes)
        {
            active.remember_rewritten_source(&snapshot.path, source, snapshot.revision.clone());
        }
    }
}
