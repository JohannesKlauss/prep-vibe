use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{
    ActiveWorkspace, Checkpoint, CommittedRewrite, NoteMove, NotePath, ReferenceRewrite,
    RenameReceipt, RenameRequest, Revision, WorkspaceError, WorkspaceStore,
    files::{MoveDirectory, ResumeError, unreadable},
    sidecar::SidecarMove,
};
use crate::workspace::{
    draft::{
        Source, current_note, materialize_draft, note_directory, replace_note, sync_directory,
    },
    recovery::check_recovery,
};

#[derive(Deserialize, Serialize)]
pub(super) struct Intent {
    note_move: NoteMove,
    base: Revision,
    rewrites: Vec<PreparedRewrite>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sidecar: Option<SidecarMove>,
}

#[derive(Deserialize, Serialize)]
struct PreparedRewrite {
    source: NotePath,
    base: Revision,
    replacement: Source,
}

impl Intent {
    pub(super) fn prepare(
        store: &WorkspaceStore,
        active: &ActiveWorkspace,
        request: RenameRequest,
    ) -> Result<Self, WorkspaceError> {
        let RenameRequest {
            note_move,
            base,
            rewrites,
            ..
        } = request;
        let directory = MoveDirectory::open(active, &note_move)?;
        directory.check_available()?;
        let sidecar = directory.sidecar().plan()?;
        checked_source(store, active, &note_move.from, &base)?;
        if note_move.from != note_move.to {
            check_recovery(store, active, &note_move.to, None)?;
        }
        let rewrites = rewrites
            .into_iter()
            .map(|rewrite| PreparedRewrite::prepare(store, active, rewrite))
            .collect::<Result<_, _>>()?;
        Ok(Self {
            note_move,
            base,
            rewrites,
            sidecar,
        })
    }

    pub(super) fn apply(
        &self,
        active: &ActiveWorkspace,
        id: Uuid,
        mut checkpoint: impl FnMut(Checkpoint) -> Result<(), WorkspaceError>,
    ) -> Result<RenameReceipt, ResumeError> {
        self.validate()?;
        let directory = MoveDirectory::open(active, &self.note_move)?;
        let revision = self.final_revision();
        let to = directory.resume(&self.base, &revision)?;
        checkpoint(Checkpoint::AfterNoteMove)?;
        if let Some(sidecar) = &self.sidecar {
            directory.sidecar().resume(sidecar)?;
        }
        let note_move = NoteMove {
            from: self.note_move.from.clone(),
            to,
        };
        let mut rewritten = Vec::with_capacity(self.rewrites.len());
        for rewrite in &self.rewrites {
            rewritten.push(rewrite.apply(active, &note_move)?);
            checkpoint(Checkpoint::AfterRewrite)?;
        }
        Ok(RenameReceipt {
            operation_id: id,
            note_move,
            revision,
            rewritten,
        })
    }

    pub(super) fn has_sidecar(&self) -> bool {
        self.sidecar.is_some()
    }

    fn validate(&self) -> Result<(), WorkspaceError> {
        let valid_move = self.note_move.is_valid() && self.base.is_valid();
        let valid_rewrites = self.rewrites.iter().all(PreparedRewrite::is_valid);
        (valid_move && valid_rewrites)
            .then_some(())
            .ok_or_else(WorkspaceError::recovery_needed)
    }

    fn final_revision(&self) -> Revision {
        self.rewrites
            .iter()
            .find(|rewrite| rewrite.source == self.note_move.from)
            .map_or_else(
                || self.base.clone(),
                |rewrite| Revision::of(&rewrite.replacement.to_bytes()),
            )
    }

    pub(super) fn update_sources(&self, active: &mut ActiveWorkspace, receipt: &RenameReceipt) {
        let NoteMove { from, to } = &receipt.note_move;
        if from != to
            && let Some(sources) = active.sources.remove(from)
        {
            active.sources.insert(to.clone(), sources);
        }
        for (prepared, committed) in self.rewrites.iter().zip(&receipt.rewritten) {
            active.acknowledge(
                &committed.snapshot.path,
                prepared.replacement.clone(),
                committed.snapshot.revision.clone(),
            );
        }
    }
}

impl PreparedRewrite {
    fn prepare(
        store: &WorkspaceStore,
        active: &ActiveWorkspace,
        rewrite: ReferenceRewrite,
    ) -> Result<Self, WorkspaceError> {
        let ReferenceRewrite { source, base, edit } = rewrite;
        let saved = checked_source(store, active, &source, &base)?;
        let replacement =
            materialize_draft(saved, &[edit]).map_err(|_| WorkspaceError::Conflict {
                path: source.clone(),
                message: format!("Prep Vibe couldn’t update references in “{}”.", source.0),
            })?;
        Ok(Self {
            source,
            base,
            replacement,
        })
    }

    fn is_valid(&self) -> bool {
        self.source.is_valid() && self.base.is_valid() && self.replacement.is_well_formed()
    }

    fn apply(
        &self,
        active: &ActiveWorkspace,
        note_move: &NoteMove,
    ) -> Result<CommittedRewrite, WorkspaceError> {
        let path = if self.source == note_move.from {
            &note_move.to
        } else {
            &self.source
        };
        let (directory, name) = note_directory(&active.root, path).map_err(|_| unreadable(path))?;
        let (permissions, disk) = current_note(&directory, &name).map_err(|_| unreadable(path))?;
        let bytes = self.replacement.to_bytes();
        let write_failed = |_| WorkspaceError::WriteFailed {
            message: format!(
                "Prep Vibe couldn’t finish updating references in “{}”.",
                path.0
            ),
        };
        if disk != bytes {
            if Revision::of(&disk) != self.base {
                return Err(WorkspaceError::conflict(path.clone()));
            }
            replace_note(&directory, &name, permissions, &bytes).map_err(write_failed)?;
        }
        sync_directory(&directory).map_err(write_failed)?;
        let snapshot = self
            .replacement
            .clone()
            .into_snapshot(path.clone(), Revision::of(&bytes));
        Ok(CommittedRewrite {
            source: self.source.clone(),
            snapshot,
        })
    }
}

fn checked_source(
    store: &WorkspaceStore,
    active: &ActiveWorkspace,
    path: &NotePath,
    base: &Revision,
) -> Result<Source, WorkspaceError> {
    let (directory, name) = note_directory(&active.root, path).map_err(|_| unreadable(path))?;
    let (_, bytes) = current_note(&directory, &name).map_err(|_| unreadable(path))?;
    let (saved, revision) = active
        .saved_source(path, &bytes)
        .map_err(|_| unreadable(path))?;
    if revision != *base {
        return Err(WorkspaceError::conflict(path.clone()));
    }
    check_recovery(store, active, path, Some(&bytes))?;
    Ok(saved)
}
