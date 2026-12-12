use std::{collections::HashSet, path::Path};

use serde::{Deserialize, Serialize};
use uuid::{Uuid, Version};

use super::{
    ActiveWorkspace, NotePath, Revision, Snapshot, WorkspaceError, WorkspaceHandle, WorkspaceStore,
    create::query_title, digest, reference_source_paths,
};

mod files;
mod intent;
mod journal;
mod sidecar;

use files::ResumeError;
use intent::Intent;
use journal::{Journal, OperationJournal, Record, State, lock_campaign};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct NoteMove {
    from: NotePath,
    to: NotePath,
}

impl NoteMove {
    fn is_valid(&self) -> bool {
        let from = Path::new(&self.from.0);
        let to = Path::new(&self.to.0);
        self.from.is_valid()
            && self.to.is_valid()
            && from.parent() == to.parent()
            && from.extension() == to.extension()
            && (from == to
                || to
                    .file_stem()
                    .and_then(|stem| stem.to_str())
                    .is_some_and(|stem| query_title(stem) == Some(stem)))
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ReferenceRewrite {
    source: NotePath,
    base: Revision,
    edit: super::draft::EditStep,
}

impl ReferenceRewrite {
    fn is_valid(&self) -> bool {
        self.source.is_valid() && self.base.is_valid()
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RenameRequest {
    workspace: WorkspaceHandle,
    operation_id: Uuid,
    #[serde(rename = "move")]
    note_move: NoteMove,
    base: Revision,
    rewrites: Vec<ReferenceRewrite>,
}

impl RenameRequest {
    fn fingerprint(&self) -> Result<String, WorkspaceError> {
        let valid_move = self.note_move.is_valid() && self.base.is_valid();
        let valid_id = self.operation_id.get_version() == Some(Version::Random);
        let valid = valid_id && valid_move && self.valid_rewrites();
        if !valid {
            return Err(WorkspaceError::invalid_request());
        }
        let data = (&self.note_move, &self.base, &self.rewrites);
        let bytes = serde_json::to_vec(&data).map_err(|_| WorkspaceError::invalid_request())?;
        Ok(digest(&bytes))
    }

    fn valid_rewrites(&self) -> bool {
        if self.note_move.from == self.note_move.to {
            return self.rewrites.is_empty();
        }
        let mut sources = HashSet::new();
        self.rewrites
            .iter()
            .all(|rewrite| rewrite.is_valid() && sources.insert(&rewrite.source))
    }
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct CommittedRewrite {
    source: NotePath,
    snapshot: Snapshot,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameReceipt {
    operation_id: Uuid,
    #[serde(rename = "move")]
    note_move: NoteMove,
    revision: Revision,
    rewritten: Vec<CommittedRewrite>,
}

#[derive(Debug, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum RenameError {
    Rejected { cause: WorkspaceError },
    ResumeRequired { operation_id: Uuid, message: String },
}

impl From<WorkspaceError> for RenameError {
    fn from(cause: WorkspaceError) -> Self {
        Self::Rejected { cause }
    }
}

fn unconfirmed(id: Uuid, error: WorkspaceError) -> RenameError {
    let message = match error {
        WorkspaceError::Conflict { message, .. }
        | WorkspaceError::NoteUnavailable { message }
        | WorkspaceError::FolderUnavailable { message }
        | WorkspaceError::WriteFailed { message } => message,
        _ => "Prep Vibe couldn’t confirm the note rename. Retry to finish it.".into(),
    };
    RenameError::ResumeRequired {
        operation_id: id,
        message,
    }
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "lowercase")]
pub enum RenameOutcome {
    Ok { value: RenameReceipt },
    Error { error: RenameError },
}

impl From<Result<RenameReceipt, RenameError>> for RenameOutcome {
    fn from(result: Result<RenameReceipt, RenameError>) -> Self {
        match result {
            Ok(value) => Self::Ok { value },
            Err(error) => Self::Error { error },
        }
    }
}

pub fn list_reference_sources(
    store: &WorkspaceStore,
    workspace: WorkspaceHandle,
) -> Result<Vec<NotePath>, WorkspaceError> {
    let active = store.active()?;
    let active = active
        .as_ref()
        .filter(|active| active.handle == workspace)
        .ok_or_else(WorkspaceError::invalid_request)?;
    let mut paths: Vec<_> = reference_source_paths(&active.root)?.into_iter().collect();
    paths.sort_by(|left, right| left.0.cmp(&right.0));
    Ok(paths)
}

pub fn rename_note(
    store: &WorkspaceStore,
    request: RenameRequest,
) -> Result<RenameReceipt, RenameError> {
    rename_at_checkpoints(store, request, |_| Ok(()))
}

pub(crate) enum Checkpoint {
    AfterNoteMove,
    AfterRewrite,
}

#[cfg(test)]
fn rename_with_checkpoint(
    store: &WorkspaceStore,
    request: RenameRequest,
    mut checkpoint: impl FnMut() -> Result<(), WorkspaceError>,
) -> Result<RenameReceipt, RenameError> {
    rename_at_checkpoints(store, request, |stage| match stage {
        Checkpoint::AfterNoteMove => Ok(()),
        Checkpoint::AfterRewrite => checkpoint(),
    })
}

pub(crate) fn rename_at_checkpoints(
    store: &WorkspaceStore,
    request: RenameRequest,
    checkpoint: impl FnMut(Checkpoint) -> Result<(), WorkspaceError>,
) -> Result<RenameReceipt, RenameError> {
    let recording = request.fingerprint()?;
    let id = request.operation_id;
    let uncertain = |error| unconfirmed(id, error);
    let mut active = store.active().map_err(uncertain)?;
    let active = active
        .as_mut()
        .filter(|active| active.handle == request.workspace)
        .ok_or_else(WorkspaceError::invalid_request)?;
    let _lock = lock_campaign(store, active).map_err(uncertain)?;
    let journal = Journal::new(store, active)
        .map_err(uncertain)?
        .operation(id);
    let record = match journal.read().map_err(uncertain)? {
        Some(record) if record.fingerprint == recording => record,
        Some(_) => return Err(WorkspaceError::invalid_request().into()),
        None => {
            let intent = Intent::prepare(store, active, request)?;
            let record = Record {
                fingerprint: recording,
                state: if intent.has_sidecar() {
                    State::PendingWithImages(intent)
                } else {
                    State::Pending(intent)
                },
            };
            journal.persist(&record, false).map_err(uncertain)?;
            record
        }
    };
    finish_record(active, &journal, record, checkpoint)
}

fn finish_record(
    active: &mut ActiveWorkspace,
    journal: &OperationJournal,
    record: Record,
    checkpoint: impl FnMut(Checkpoint) -> Result<(), WorkspaceError>,
) -> Result<RenameReceipt, RenameError> {
    let uncertain = |error| unconfirmed(journal.id, error);
    journal.ensure_durable().map_err(uncertain)?;
    let intent = match record.state {
        State::Pending(intent) | State::PendingWithImages(intent) => intent,
        State::Complete(receipt) => return Ok(receipt),
    };
    let receipt = match intent.apply(active, journal.id, checkpoint) {
        Ok(receipt) => receipt,
        Err(ResumeError::MoveRejected(error)) => {
            journal.remove().map_err(uncertain)?;
            return Err(error.into());
        }
        Err(ResumeError::Unconfirmed(error)) => return Err(uncertain(error)),
    };
    intent.update_sources(active, &receipt);
    let record = Record {
        fingerprint: record.fingerprint,
        state: State::Complete(receipt),
    };
    journal.persist(&record, true).map_err(uncertain)?;
    let State::Complete(receipt) = record.state else {
        unreachable!();
    };
    Ok(receipt)
}

pub(super) fn resume_on_open(
    store: &WorkspaceStore,
    active: &mut ActiveWorkspace,
) -> Result<(), WorkspaceError> {
    let journal = Journal::new(store, active)?;
    for operation in journal.operations()? {
        let Some(Record {
            state: State::Pending(_) | State::PendingWithImages(_),
            ..
        }) = operation.read()?
        else {
            continue;
        };
        let _lock = lock_campaign(store, active)?;
        let Some(record) = operation.read()? else {
            continue;
        };
        if let Err(RenameError::ResumeRequired { message, .. }) =
            finish_record(active, &operation, record, |_| Ok(()))
        {
            return Err(WorkspaceError::FolderUnavailable { message });
        }
    }
    Ok(())
}

#[cfg(all(test, target_os = "macos"))]
mod tests;
