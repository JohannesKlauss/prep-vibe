use std::{collections::HashSet, path::Path};

use cap_std::fs::{Dir, OpenOptions, OpenOptionsExt};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{
    ActiveWorkspace, CommittedRewrite, DeleteFailure, DeleteRestoreError, NotePath, NoteRewrite,
    Revision, Snapshot, WorkspaceError, stale,
    trash::{self, FileIdentity},
};
use crate::workspace::draft::{
    ReplaceNote, Source, current_note, note_directory, publish_replacement, replace_note,
    rewrite_source, sync_directory, write_replacement,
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
    staged: FileIdentity,
    temporary: Uuid,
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

pub(super) struct StagedRewrites<'a> {
    active: &'a ActiveWorkspace,
    pub(super) records: Vec<Rewrite>,
    journaled: bool,
}

impl<'a> StagedRewrites<'a> {
    pub(super) fn prepare(
        active: &'a ActiveWorkspace,
        requests: Vec<NoteRewrite>,
    ) -> Result<Self, DeleteRestoreError> {
        let mut batch = Self {
            active,
            records: vec![],
            journaled: false,
        };

        let plans = requests
            .into_iter()
            .map(|request| RewritePlan::new(active, request))
            .collect::<Result<Vec<_>, _>>()?;
        for plan in plans {
            batch.records.push(Rewrite::reserve(active, plan)?);
        }

        Ok(batch)
    }

    pub(super) fn into_journal(mut self) -> Vec<Rewrite> {
        self.journaled = true;
        std::mem::take(&mut self.records)
    }
}

impl Drop for StagedRewrites<'_> {
    fn drop(&mut self) {
        if self.journaled {
            return;
        }

        for rewrite in &self.records {
            let _ = rewrite.remove_stage(self.active);
        }
    }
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

    fn reserve(active: &ActiveWorkspace, plan: RewritePlan) -> Result<Self, DeleteRestoreError> {
        let path = &plan.request.base.path;
        let (directory, _) = note_directory(&active.root, path)?;
        let temporary = Uuid::new_v4();
        let staged =
            reserve_stage(&directory, &temporary_name(temporary)).map_err(|_| write_error(path))?;

        Ok(Self {
            plan,
            staged,
            temporary,
        })
    }

    fn owns_stage(&self, directory: &Dir) -> bool {
        file_identity(directory, Path::new(&temporary_name(self.temporary))) == Some(self.staged)
    }

    fn remove_stage(&self, active: &ActiveWorkspace) -> Result<(), WorkspaceError> {
        let (directory, _) = note_directory(&active.root, self.path())?;
        self.discard_stage(&directory)
    }

    fn discard_stage(&self, directory: &Dir) -> Result<(), WorkspaceError> {
        if self.owns_stage(directory) {
            directory
                .remove_file(temporary_name(self.temporary))
                .map_err(|_| WorkspaceError::recovery_needed())?;
            sync_directory(directory)?;
        }

        Ok(())
    }

    pub(super) fn publish(&self, active: &ActiveWorkspace) -> Result<(), DeleteRestoreError> {
        let path = self.path();
        let (directory, name) =
            note_directory(&active.root, path).map_err(|_| write_error(path))?;
        let (permissions, current) =
            current_note(&directory, &name).map_err(|_| write_error(path))?;
        if current != self.plan.before
            || file_identity(&directory, &name) != Some(self.plan.original)
        {
            return Err(stale(vec![path.clone()]));
        }

        let temp = temporary_name(self.temporary);
        self.write_stage(&directory, Path::new(&temp), permissions)
            .map_err(|_| write_error(path))?;
        if file_identity(&directory, &name) != Some(self.plan.original) {
            return Err(stale(vec![path.clone()]));
        }
        match publish_replacement(&directory, Path::new(&temp), &name, Some(&self.plan.before)) {
            Ok(ReplaceNote::Written) => sync_directory(&directory).map_err(|_| write_error(path)),
            Ok(ReplaceNote::Changed(_)) => Err(stale(vec![path.clone()])),
            Err(_) => Err(write_error(path)),
        }
    }

    fn write_stage(
        &self,
        directory: &Dir,
        name: &Path,
        permissions: cap_std::fs::Permissions,
    ) -> Result<(), WorkspaceError> {
        let failed = WorkspaceError::recovery_needed;
        if !self.owns_stage(directory) {
            return Err(failed());
        }
        let mut options = OpenOptions::new();
        options.write(true);
        let file = directory.open_with(name, &options).map_err(|_| failed())?;
        let file = file.into_std();
        if FileIdentity::of(&file.metadata().map_err(|_| failed())?) != Some(self.staged) {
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
            || !self.owns_stage(directory)
        {
            return Err(failed());
        }

        Ok(())
    }

    fn roll_back(&self, active: &ActiveWorkspace) -> Result<(), WorkspaceError> {
        let (directory, name) = note_directory(&active.root, self.path())?;
        if self.owns_stage(&directory) {
            return self.discard_stage(&directory);
        }
        let (permissions, current) = current_note(&directory, &name)?;

        if current == self.plan.before {
            return sync_directory(&directory);
        }
        if file_identity(&directory, &name) != Some(self.staged)
            || Revision::of(&current) != self.plan.committed.snapshot.revision
        {
            return Err(WorkspaceError::recovery_needed());
        }

        match replace_note(
            &directory,
            &name,
            Some((&current, permissions)),
            &self.plan.before,
        )? {
            ReplaceNote::Written => sync_directory(&directory),
            ReplaceNote::Changed(_) => Err(WorkspaceError::recovery_needed()),
        }
    }

    pub(super) fn is_published(&self, active: &ActiveWorkspace) -> bool {
        trash::origin(active, self.path(), &self.plan.committed.snapshot.revision)
            .is_some_and(|origin| origin.identity == self.staged)
    }
}

fn reserve_stage(directory: &Dir, name: &str) -> Result<FileIdentity, WorkspaceError> {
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

pub(super) fn incomplete(paths: Vec<NotePath>) -> DeleteRestoreError {
    DeleteRestoreError::Operation(DeleteFailure::RecoveryIncomplete {
        paths,
        message: "Prep Vibe couldn’t verify the note changes. Check the listed files before trying again.",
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
            active.remember_source(&snapshot.path, source, snapshot.revision.clone());
        }
    }
}
