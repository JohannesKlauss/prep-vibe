use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{
    ActiveWorkspace, CommittedRewrite, DeleteRestoreError, NotePath, NoteRewrite, Revision,
    WorkspaceError, WorkspaceStore, incomplete_cleanup, recovery, stale,
    trash::{self, FileIdentity},
};
use crate::workspace::draft::{
    Source, StagedNote, apply_range_edits, current_note, note_directory, sync_directory,
};

mod transfer;
use transfer::Transfer;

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

    fn stage(&self, active: &ActiveWorkspace) -> Result<Stage, WorkspaceError> {
        let (parent, name) = note_directory(&active.root, self.path())?;
        let (permissions, _) = current_note(&parent, &name)?;
        let staged = StagedNote::new(&parent, &self.after()?.to_bytes(), Some(permissions))?;
        let record = Stage::from_note(&staged)?;
        sync_directory(&parent)?;
        staged.retain();
        Ok(record)
    }

    fn transfer<'a>(
        &'a self,
        active: &'a ActiveWorkspace,
    ) -> Result<Option<Transfer<'a>>, WorkspaceError> {
        self.stage
            .as_ref()
            .map(|stage| Transfer::open(active, self, stage))
            .transpose()
    }
}

pub(super) fn publish_one(
    active: &ActiveWorkspace,
    index: usize,
    intent: &mut super::Intent,
    record: &super::DeleteJournal,
) -> Result<(), DeleteRestoreError> {
    intent.cleanup[index].stage = Some(intent.cleanup[index].stage(active)?);
    record.persist_progress(intent)?;

    let rewrite = &intent.cleanup[index];
    let transfer = rewrite
        .transfer(active)?
        .ok_or_else(WorkspaceError::recovery_needed)?;
    if !transfer.publish()? {
        return Err(incomplete_cleanup(vec![rewrite.path().clone()]));
    }
    Ok(())
}

fn resolve(
    active: &ActiveWorkspace,
    cleanup: &[Rewrite],
    apply: impl Fn(&Transfer<'_>) -> Result<(), WorkspaceError>,
) -> Vec<NotePath> {
    cleanup
        .iter()
        .rev()
        .filter(|rewrite| {
            rewrite
                .transfer(active)
                .and_then(|transfer| match transfer {
                    Some(transfer) => apply(&transfer),
                    None => Ok(()),
                })
                .is_err()
        })
        .map(|rewrite| rewrite.path().clone())
        .collect()
}

pub(super) fn rollback(active: &ActiveWorkspace, cleanup: &[Rewrite]) -> Vec<NotePath> {
    resolve(active, cleanup, |transfer| transfer.rollback())
}

pub(super) fn finish(active: &ActiveWorkspace, cleanup: &[Rewrite]) -> Vec<NotePath> {
    resolve(active, cleanup, |transfer| transfer.finish())
}
