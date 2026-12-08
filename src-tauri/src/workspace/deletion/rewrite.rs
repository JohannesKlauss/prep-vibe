use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{
    ActiveWorkspace, CommittedRewrite, DeleteRestoreError, NotePath, NoteRewrite, Revision,
    WorkspaceError, WorkspaceStore, recovery, stale,
    trash::{self, FileIdentity},
};
use crate::workspace::draft::{
    ReplaceNote, Source, StagedNote, apply_range_edits, current_note, note_directory,
    sync_directory,
};

#[derive(Deserialize, Serialize)]
pub(super) struct Rewrite {
    pub(super) request: NoteRewrite,
    before: String,
    original: FileIdentity,
    stage: Option<Stage>,
}

#[derive(Deserialize, Serialize)]
struct Stage {
    name: String,
    identity: FileIdentity,
}

impl Stage {
    fn is_valid(&self) -> bool {
        self.name
            .strip_prefix(".prep-vibe-")
            .and_then(|name| name.strip_suffix(".tmp"))
            .is_some_and(|id| Uuid::parse_str(id).is_ok())
    }

    fn from_note(note: &StagedNote<'_>) -> Result<Self, WorkspaceError> {
        let identity = file_identity(&note.file).ok_or_else(WorkspaceError::recovery_needed)?;
        Ok(Self {
            name: note.name.clone(),
            identity,
        })
    }
}

fn file_identity(file: &cap_std::fs::File) -> Option<FileIdentity> {
    let file = file.try_clone().ok()?.into_std();
    FileIdentity::of(&file.metadata().ok()?)
}

impl Rewrite {
    pub(super) fn plan(
        store: &WorkspaceStore,
        active: &mut ActiveWorkspace,
        request: NoteRewrite,
    ) -> Result<Self, DeleteRestoreError> {
        let path = &request.base.path;
        let original = trash::origin(active, path, &request.base.revision)
            .ok_or_else(|| stale(vec![path.clone()]))?;
        if recovery::review_recovery(store, active, path, Some(&original.bytes))?.is_some() {
            return Err(WorkspaceError::RecoveryNeeded {
                message: "Review the source note’s recovered edits before deleting this note.",
            }
            .into());
        }
        let rewrite = Self {
            request,
            before: String::from_utf8(original.bytes)
                .map_err(|_| WorkspaceError::note_unavailable())?,
            original: original.identity,
            stage: None,
        };
        rewrite.after()?;
        Ok(rewrite)
    }

    pub(super) fn path(&self) -> &NotePath {
        &self.request.base.path
    }

    pub(super) fn is_valid(&self, observed: &HashMap<NotePath, Revision>) -> bool {
        self.path().is_valid()
            && observed.get(self.path()) == Some(&self.request.base.revision)
            && Revision::of(self.before.as_bytes()) == self.request.base.revision
            && self.stage.as_ref().is_none_or(Stage::is_valid)
    }

    fn after(&self) -> Result<Source, WorkspaceError> {
        let mut source = Source::from_bytes(self.before.as_bytes())?;
        apply_range_edits(&mut source, &self.request.changes)?;
        Ok(source)
    }

    pub(super) fn updated_revision(&self) -> Result<Revision, WorkspaceError> {
        Ok(Revision::of(&self.after()?.to_bytes()))
    }

    pub(super) fn committed(
        &self,
        active: &mut ActiveWorkspace,
        fresh: bool,
    ) -> Result<CommittedRewrite, WorkspaceError> {
        let source = self.after()?;
        let revision = Revision::of(&source.to_bytes());
        if fresh {
            active.acknowledge(self.path(), source.clone(), revision.clone());
        }
        let snapshot = source.into_snapshot(self.path().clone(), revision);
        Ok(CommittedRewrite {
            snapshot,
            changes: self.request.changes.clone(),
        })
    }
}

pub(super) fn publish_one(
    active: &ActiveWorkspace,
    index: usize,
    intent: &mut super::Intent,
    record: &super::DeleteJournal,
) -> Result<(), DeleteRestoreError> {
    let rewrite = &intent.cleanup[index];
    let path = rewrite.path().clone();
    let (parent, name) = note_directory(&active.root, &path)?;
    let (permissions, _) = current_note(&parent, &name)?;
    let staged = StagedNote::new(&parent, &rewrite.after()?.to_bytes(), Some(permissions))?;

    intent.cleanup[index].stage = Some(Stage::from_note(&staged)?);
    record.persist_progress(intent)?;

    // The stage inode was journaled before it could appear at the source path.
    let rewrite = &intent.cleanup[index];
    let approved = trash::origin(active, &path, &rewrite.request.base.revision)
        .filter(|origin| origin.identity == rewrite.original)
        .ok_or_else(|| stale(vec![path.clone()]))?;
    if matches!(
        staged.replace_if(&name, &approved.bytes, |file| file_identity(file)
            == Some(rewrite.original))?,
        ReplaceNote::Changed(_)
    ) {
        return Err(stale(vec![path]));
    }
    sync_directory(&parent)?;
    Ok(())
}

pub(super) fn rollback(active: &ActiveWorkspace, cleanup: &[Rewrite]) -> Vec<NotePath> {
    cleanup
        .iter()
        .rev()
        .filter(|rewrite| rollback_one(active, rewrite).is_err())
        .map(|rewrite| rewrite.path().clone())
        .collect()
}

fn rollback_one(active: &ActiveWorkspace, rewrite: &Rewrite) -> Result<(), WorkspaceError> {
    let Some(stage) = &rewrite.stage else {
        return Ok(());
    };
    let failed = WorkspaceError::recovery_needed;
    let path = rewrite.path();
    let (parent, name) = note_directory(&active.root, path)?;
    if remove_unpublished_stage(&parent, stage)? {
        return Ok(());
    }
    if trash::origin(active, path, &rewrite.request.base.revision).is_some() {
        return Ok(());
    }

    let (permissions, _) = current_note(&parent, &name)?;
    let original = StagedNote::new(&parent, rewrite.before.as_bytes(), Some(permissions))?;
    let owned = trash::origin(active, path, &rewrite.updated_revision()?)
        .filter(|origin| origin.identity == stage.identity)
        .ok_or_else(failed)?;
    match original.replace_if(&name, &owned.bytes, |file| {
        file_identity(file) == Some(stage.identity)
    })? {
        ReplaceNote::Written => sync_directory(&parent),
        ReplaceNote::Changed(_) => Err(failed()),
    }
}

fn remove_unpublished_stage(
    parent: &cap_std::fs::Dir,
    stage: &Stage,
) -> Result<bool, WorkspaceError> {
    let failed = WorkspaceError::recovery_needed;
    if !stage.is_valid() {
        return Err(failed());
    }
    let file = match parent.open(&stage.name) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(_) => return Err(failed()),
    };
    if file_identity(&file) != Some(stage.identity) {
        return Err(failed());
    }
    parent.remove_file(&stage.name).map_err(|_| failed())?;
    sync_directory(parent)?;
    Ok(true)
}
