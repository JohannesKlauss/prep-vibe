use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{
    ActiveWorkspace, NotePath, Revision, Snapshot, WorkspaceError, WorkspaceHandle, WorkspaceStore,
    draft::RangeEdit, read_markdown, recovery, reference_source_paths,
};

mod journal;
mod restoration;
mod sidecar;
mod trash;

pub(super) use journal::DeletionSession;
use journal::{CampaignJournal, DeleteJournal, Intent};
pub use restoration::{RestoreNoteRequest, RestoreReceipt, restore_note};
use trash::TrashTarget;
pub(super) use trash::{TrashError, trash_regular_file};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct NoteVersion {
    path: NotePath,
    revision: Revision,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct NoteRewrite {
    #[serde(rename = "base")]
    _base: NoteVersion,
    #[serde(rename = "changes")]
    _changes: Vec<RangeEdit>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DeleteNoteRequest {
    workspace: WorkspaceHandle,
    operation_id: Uuid,
    target: NotePath,
    observed: Vec<NoteVersion>,
    rewrites: Vec<NoteRewrite>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CommittedRewrite {
    snapshot: Snapshot,
    inverse: Vec<RangeEdit>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteReceipt {
    deletion_id: Uuid,
    target: NotePath,
    rewrites: Vec<CommittedRewrite>,
}

#[derive(Debug, Serialize)]
#[serde(tag = "status", rename_all = "lowercase")]
pub enum NoteMutationOutcome<T> {
    Ok { value: T },
    Error { error: DeleteRestoreError },
}

impl<T> From<Result<T, DeleteRestoreError>> for NoteMutationOutcome<T> {
    fn from(result: Result<T, DeleteRestoreError>) -> Self {
        match result {
            Ok(value) => Self::Ok { value },
            Err(error) => Self::Error { error },
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(untagged)]
pub enum DeleteRestoreError {
    Workspace(WorkspaceError),
    Operation(DeleteFailure),
}

impl From<WorkspaceError> for DeleteRestoreError {
    fn from(error: WorkspaceError) -> Self {
        Self::Workspace(error)
    }
}

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum DeleteFailure {
    UnreadableNotes {
        paths: Vec<NotePath>,
        message: &'static str,
    },
    StalePreview {
        paths: Vec<NotePath>,
        message: &'static str,
    },
    RestoreBlocked {
        paths: Vec<NotePath>,
        message: &'static str,
    },
    TrashUnavailable {
        path: NotePath,
        message: &'static str,
    },
    RecoveryIncomplete {
        paths: Vec<NotePath>,
        message: &'static str,
    },
}

fn unreadable(paths: Vec<NotePath>) -> DeleteRestoreError {
    DeleteRestoreError::Operation(DeleteFailure::UnreadableNotes {
        paths,
        message: "Prep Vibe couldn’t check these notes for references.",
    })
}

fn stale(mut paths: Vec<NotePath>) -> DeleteRestoreError {
    paths.sort_by(|left, right| left.0.cmp(&right.0));
    DeleteRestoreError::Operation(DeleteFailure::StalePreview {
        paths,
        message: "The campaign’s notes changed. Open Delete again to check the latest notes.",
    })
}

fn incomplete(path: &NotePath) -> DeleteRestoreError {
    DeleteRestoreError::Operation(DeleteFailure::RecoveryIncomplete {
        paths: vec![path.clone()],
        message: "Prep Vibe couldn’t verify the Trash move. Check this note in Finder or Trash.",
    })
}

fn unavailable(path: &NotePath) -> DeleteRestoreError {
    DeleteRestoreError::Operation(DeleteFailure::TrashUnavailable {
        path: path.clone(),
        message: "Prep Vibe couldn’t move this note to Trash.",
    })
}

impl NoteVersion {
    fn is_valid(&self) -> bool {
        self.path.is_valid() && self.revision.is_valid()
    }
}

impl DeleteNoteRequest {
    fn versions(&self) -> Result<HashMap<NotePath, Revision>, WorkspaceError> {
        if self.operation_id.is_nil() || !self.rewrites.is_empty() {
            return Err(WorkspaceError::invalid_request());
        }
        if !self.observed.iter().all(NoteVersion::is_valid) {
            return Err(WorkspaceError::invalid_request());
        }

        let versions: HashMap<_, _> = self
            .observed
            .iter()
            .map(|version| (version.path.clone(), version.revision.clone()))
            .collect();

        if versions.len() != self.observed.len() || !versions.contains_key(&self.target) {
            return Err(WorkspaceError::invalid_request());
        }

        Ok(versions)
    }
}

fn strict_catalog(active: &ActiveWorkspace) -> Result<HashSet<NotePath>, DeleteRestoreError> {
    reference_source_paths(&active.root).map_err(Into::into)
}

pub fn deletion_catalog(
    store: &WorkspaceStore,
    workspace: WorkspaceHandle,
    target: NotePath,
) -> Result<Vec<NotePath>, DeleteRestoreError> {
    if !target.is_valid() {
        return Err(WorkspaceError::invalid_request().into());
    }
    let active = store.active()?;
    let active = active
        .as_ref()
        .filter(|active| active.handle == workspace)
        .ok_or_else(WorkspaceError::invalid_request)?;
    CampaignJournal::for_deletion(store, active)?.records()?;
    let mut paths: Vec<_> = strict_catalog(active)?.into_iter().collect();
    paths.sort_by(|left, right| left.0.cmp(&right.0));
    Ok(paths)
}

fn verify_catalog(
    active: &ActiveWorkspace,
    observed: &HashMap<NotePath, Revision>,
) -> Result<(), DeleteRestoreError> {
    let paths = strict_catalog(active)?;
    let mut unreadable_paths = Vec::new();
    let mut changed_paths = Vec::new();
    let observed_paths = observed.keys().cloned().collect::<HashSet<_>>();
    changed_paths.extend(paths.symmetric_difference(&observed_paths).cloned());

    for path in paths.intersection(&observed_paths) {
        match read_markdown(&active.root, path)
            .ok()
            .filter(|bytes| std::str::from_utf8(bytes).is_ok())
        {
            Some(bytes) if Revision::of(&bytes) == observed[path] => {}
            Some(_) => changed_paths.push(path.clone()),
            None => unreadable_paths.push(path.clone()),
        }
    }

    if !unreadable_paths.is_empty() {
        unreadable_paths.sort_by(|left, right| left.0.cmp(&right.0));
        return Err(unreadable(unreadable_paths));
    }
    if !changed_paths.is_empty() {
        return Err(stale(changed_paths));
    }
    Ok(())
}

#[derive(Clone, Copy)]
pub enum DeleteCheckpoint {
    BeforeTrash,
    AfterTrash,
}

struct DeleteEffects<Move, Checkpoint> {
    trash: Move,
    checkpoint: Checkpoint,
}

pub fn delete_note(
    store: &WorkspaceStore,
    request: DeleteNoteRequest,
) -> Result<DeleteReceipt, DeleteRestoreError> {
    delete_with(store, request, trash::move_to_trash, |_| Ok(()))
}

#[cfg(feature = "native-test")]
pub fn delete_with_trash_failure(
    store: &WorkspaceStore,
    request: DeleteNoteRequest,
) -> Result<DeleteReceipt, DeleteRestoreError> {
    delete_with(store, request, |_| Err(TrashError::Unconfirmed), |_| Ok(()))
}

fn delete_with(
    store: &WorkspaceStore,
    request: DeleteNoteRequest,
    move_to_trash: impl FnMut(TrashTarget<'_>) -> Result<PathBuf, TrashError>,
    checkpoint: impl FnMut(DeleteCheckpoint) -> Result<(), WorkspaceError>,
) -> Result<DeleteReceipt, DeleteRestoreError> {
    let versions = request.versions()?;
    let mut active = store.active()?;
    let active = active
        .as_mut()
        .filter(|active| active.handle == request.workspace)
        .ok_or_else(WorkspaceError::invalid_request)?;
    let target = &request.target;
    let revision = &versions[target];
    let campaign_journal = CampaignJournal::for_deletion(store, active)?;
    if active.deletion_session.is_none() {
        active.deletion_session = Some(campaign_journal.hold_session(&active.handle)?);
    }
    let journal = campaign_journal.record(request.operation_id);

    let existing = journal.read()?;
    if let Some(intent) = &existing
        && let Some(receipt) = retry_intent(active, &journal, &request, (intent, &versions))?
    {
        return Ok(receipt);
    }

    if !campaign_journal.clear_unmoved_target(active, target, request.operation_id)? {
        return Err(incomplete(target));
    }
    let source =
        trash::origin(active, target, revision).ok_or_else(|| stale(vec![target.clone()]))?;
    active.check_other_image_mutations(target, Some(request.operation_id))?;
    recovery::check_draft_recovery(store, active, target, Some(&source.bytes))?;
    let intent = match existing {
        Some(intent) => {
            journal.sync_publication()?;
            intent
        }
        None => {
            let sidecar = sidecar::Sidecar::at_origin(active, target)?;
            let intent = Intent::new(&request, versions, source.identity, sidecar);
            journal.persist(&intent)?;
            intent
        }
    };
    let effects = DeleteEffects {
        trash: move_to_trash,
        checkpoint,
    };
    let has_sidecar = intent.sidecar.is_some();
    let receipt = journal.move_to_trash(active, intent, effects);
    if has_sidecar {
        if receipt.is_ok() {
            active.set_image_reservation(request.operation_id, None);
        } else {
            journal.update_image_reservation(active);
        }
    }
    let receipt = receipt?;

    active.sources.remove(target);
    Ok(receipt)
}

fn retry_intent(
    active: &ActiveWorkspace,
    journal: &DeleteJournal,
    request: &DeleteNoteRequest,
    approval: (&Intent, &HashMap<NotePath, Revision>),
) -> Result<Option<DeleteReceipt>, DeleteRestoreError> {
    let (intent, versions) = approval;
    if !intent.matches(request, versions) || intent.is_restored() {
        return Err(WorkspaceError::invalid_request().into());
    }

    let target = &request.target;
    if intent.completed() {
        let absent = active
            .root
            .symlink_metadata(&target.0)
            .is_err_and(|error| error.kind() == std::io::ErrorKind::NotFound);
        return if absent {
            journal.sync_publication().map_err(|_| incomplete(target))?;
            Ok(Some(intent.receipt()))
        } else {
            Err(stale(vec![target.clone()]))
        };
    }

    if !trash::original_at_origin(active, intent) {
        return Err(incomplete(target));
    }
    Ok(None)
}

#[derive(Default)]
pub(super) struct RecoveryReport {
    pub(super) paths: Vec<NotePath>,
    pub(super) warning: Option<&'static str>,
    pub(super) can_replay_pending_creates: bool,
    recover_when_opened: Vec<(DeleteJournal, Intent)>,
}

impl RecoveryReport {
    fn unavailable() -> Self {
        Self {
            warning: Some(Self::JOURNAL_WARNING),
            ..Self::default()
        }
    }

    const JOURNAL_WARNING: &'static str =
        "Prep Vibe couldn’t read or update its note mutation journal.";

    pub(super) fn recover_after_open(
        &mut self,
        store: &WorkspaceStore,
        active: &mut ActiveWorkspace,
    ) -> Vec<(Uuid, NotePath)> {
        if self.recover_when_opened.is_empty() {
            return Vec::new();
        }
        let Ok(Some(_journal)) = CampaignJournal::try_open(store, active) else {
            self.warning = Some(Self::JOURNAL_WARNING);
            return Vec::new();
        };
        let released = std::mem::take(&mut self.recover_when_opened)
            .into_iter()
            .filter_map(|record| self.recover_record(active, record))
            .collect();
        self.sort_paths();
        released
    }

    fn recover_record(
        &mut self,
        active: &mut ActiveWorkspace,
        (record, intent): (DeleteJournal, Intent),
    ) -> Option<(Uuid, NotePath)> {
        if !intent.recovery_resolved(active) {
            active.set_image_reservation(intent.operation_id, intent.pending_image_target());
            self.paths.push(intent.target);
        } else if record.retire().is_err() {
            active.set_image_reservation(intent.operation_id, intent.pending_image_target());
            self.warning = Some(Self::JOURNAL_WARNING);
        } else {
            return active
                .pending_image_mutations
                .remove(&intent.operation_id)
                .map(|path| (intent.operation_id, path));
        }
        None
    }

    fn sort_paths(&mut self) {
        self.paths.sort_by(|left, right| left.0.cmp(&right.0));
        self.paths.dedup();
    }
}

pub(super) fn recover_on_open(
    store: &WorkspaceStore,
    active: &mut ActiveWorkspace,
    closing: Option<&WorkspaceHandle>,
) -> RecoveryReport {
    let recovery = match CampaignJournal::try_open(store, active) {
        Ok(Some(journal)) => recover_records(journal, active, closing),
        Ok(None) => Ok(RecoveryReport::default()),
        Err(error) => Err(error),
    };
    recovery.unwrap_or_else(|_| {
        active.deletion_journal_unavailable = true;
        RecoveryReport::unavailable()
    })
}

fn recover_records(
    journal: CampaignJournal,
    active: &mut ActiveWorkspace,
    closing: Option<&WorkspaceHandle>,
) -> Result<RecoveryReport, WorkspaceError> {
    journal.prune_stale_sessions()?;
    let mut report = RecoveryReport {
        can_replay_pending_creates: true,
        ..RecoveryReport::default()
    };
    for (record, intent) in journal.records()? {
        let keep_completed_record = intent.completed() && closing != Some(&intent.workspace);
        if keep_completed_record && journal.session_is_live(&intent.workspace)? {
            active.set_image_reservation(intent.operation_id, intent.pending_image_target());
        } else if closing.is_some() {
            active.set_image_reservation(intent.operation_id, intent.pending_image_target());
            report.recover_when_opened.push((record, intent));
        } else {
            report.recover_record(active, (record, intent));
        }
    }
    report.sort_paths();
    Ok(report)
}

#[cfg(test)]
mod tests;
