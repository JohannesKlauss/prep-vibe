use std::{
    borrow::Cow,
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{
    ActiveWorkspace, NotePath, Revision, Snapshot, WorkspaceError, WorkspaceHandle, WorkspaceStore,
    draft::RangeEdit, is_markdown, read_markdown, recovery, visit_notes,
};

mod journal;
mod restoration;
mod rewrites;
mod trash;

pub(super) use journal::DeletionSession;
use journal::{CampaignJournal, DeleteJournal, Intent};
#[cfg(feature = "native-test")]
pub use restoration::restore_with_unconfirmed_move;
pub use restoration::{RestoreNoteRequest, RestoreReceipt, restore_note};
use trash::{TrashError, TrashTarget};

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct NoteVersion {
    path: NotePath,
    revision: Revision,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct NoteRewrite {
    base: NoteVersion,
    changes: Vec<RangeEdit>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DeleteNoteRequest {
    workspace: WorkspaceHandle,
    operation_id: Uuid,
    target: NotePath,
    observed: Vec<NoteVersion>,
    rewrites: Vec<NoteRewrite>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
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
    RewriteFailed {
        paths: Vec<NotePath>,
        message: &'static str,
    },
    RecoveryIncomplete {
        paths: Vec<NotePath>,
        message: Cow<'static, str>,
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
        message: "Prep Vibe couldn’t verify the Trash move. Check this note in Finder or Trash."
            .into(),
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
        if self.operation_id.is_nil() || !rewrites::valid_requests(&self.rewrites) {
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
        if self.rewrites.iter().any(|rewrite| {
            rewrite.base.path == self.target
                || versions.get(&rewrite.base.path) != Some(&rewrite.base.revision)
        }) {
            return Err(WorkspaceError::invalid_request());
        }

        Ok(versions)
    }
}

fn catalog_paths(active: &ActiveWorkspace) -> std::io::Result<HashSet<NotePath>> {
    let mut paths = HashSet::new();
    visit_notes(&active.root, Path::new("."), true, &mut |path| {
        if !is_markdown(path) {
            return Ok(());
        }
        let note = path
            .to_str()
            .map(|name| NotePath(name.to_owned()))
            .filter(NotePath::is_valid)
            .ok_or_else(|| {
                std::io::Error::other(format!("{path:?}: the Markdown path cannot be represented"))
            })?;
        paths.insert(note);
        Ok(())
    })?;
    Ok(paths)
}

fn strict_catalog(active: &ActiveWorkspace) -> Result<HashSet<NotePath>, DeleteRestoreError> {
    catalog_paths(active).map_err(|error| {
        WorkspaceError::FolderUnavailable {
            message: format!("Prep Vibe couldn’t verify the campaign catalog at {error}"),
        }
        .into()
    })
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
pub(super) enum MutationCheckpoint {
    StageWritten,
    BeforeSourceCleanup,
    BeforeSource,
    BeforeSourceExchange,
    AfterSource,
    BeforeMove,
    AfterStaging,
    AfterMove,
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

#[cfg(feature = "native-test")]
pub fn delete_with_unconfirmed_move(
    store: &WorkspaceStore,
    request: DeleteNoteRequest,
) -> Result<DeleteReceipt, DeleteRestoreError> {
    delete_with(
        store,
        request,
        trash::move_to_trash,
        |checkpoint| match checkpoint {
            MutationCheckpoint::BeforeSourceCleanup => Err(WorkspaceError::recovery_needed()),
            _ => Ok(()),
        },
    )
}

fn delete_with(
    store: &WorkspaceStore,
    request: DeleteNoteRequest,
    move_to_trash: impl FnOnce(TrashTarget<'_>) -> Result<PathBuf, TrashError>,
    mut checkpoint: impl FnMut(MutationCheckpoint) -> Result<(), WorkspaceError>,
) -> Result<DeleteReceipt, DeleteRestoreError> {
    let versions = request.versions()?;
    let mut active = store.active()?;
    let active = active
        .as_mut()
        .filter(|active| active.handle == request.workspace)
        .ok_or_else(WorkspaceError::invalid_request)?;
    let target = &request.target;
    let campaign_journal = CampaignJournal::for_deletion(store, active)?;
    if active.deletion_session.is_none() {
        active.deletion_session = Some(campaign_journal.hold_session(&active.handle)?);
    }
    let journal = campaign_journal.record(request.operation_id);

    if let Some(mut intent) = journal.read()? {
        if let Some(receipt) = retry_intent(active, &journal, (&request, &versions), &mut intent)? {
            active.sources.remove(&receipt.target);
            active.conflicts.remove(&receipt.target);
            return Ok(receipt);
        }

        let unresolved = rewrites::rollback(active, &intent.rewrites);
        if !unresolved.is_empty() {
            return Err(rewrites::incomplete(unresolved));
        }
        journal.retire()?;
    }

    if !campaign_journal.clear_unmoved_target(active, target, request.operation_id)? {
        return Err(incomplete(target));
    }
    verify_catalog(active, &versions)?;
    let source = trash::origin(active, target, &versions[target])
        .ok_or_else(|| stale(vec![target.clone()]))?;
    if recovery::review_recovery(store, active, target, Some(&source.bytes))?.is_some() {
        return Err(WorkspaceError::RecoveryNeeded {
            message: "Review the note’s recovered edits before deleting it.",
        }
        .into());
    }
    let mut intent = Intent::new(&request, versions, source.identity);
    campaign_journal.check_pending_sources(target, &request.rewrites, &intent)?;
    intent.rewrites = rewrites::prepare(active, request.rewrites)?;
    rewrites::apply(active, &journal, &mut intent, &mut checkpoint)?;
    let receipt =
        move_to_trash_and_finish(active, (&journal, intent), move_to_trash, &mut checkpoint)?;

    acknowledge_deletion(active, &receipt);
    Ok(receipt)
}

fn move_to_trash_and_finish(
    active: &ActiveWorkspace,
    (journal, mut intent): (&DeleteJournal, Intent),
    move_to_trash: impl FnOnce(TrashTarget<'_>) -> Result<PathBuf, TrashError>,
    checkpoint: &mut impl FnMut(MutationCheckpoint) -> Result<(), WorkspaceError>,
) -> Result<DeleteReceipt, DeleteRestoreError> {
    let move_result = move_approved_target(active, &intent, move_to_trash, checkpoint);
    let item = move_result.map_err(|error| rewrites::abort(active, journal, &intent, error))?;
    checkpoint(MutationCheckpoint::AfterMove).map_err(|_| intent.unresolved())?;
    if !trash::verifies_move(active, &intent, &item) {
        return Err(intent.unresolved());
    }

    intent.trash_item = Some(item);
    intent.source_recovery_required = !intent.rewrites.is_empty();
    journal.persist(&intent).map_err(|_| intent.unresolved())?;
    if intent.needs_source_recovery() {
        checkpoint(MutationCheckpoint::BeforeSourceCleanup).map_err(|_| intent.unresolved())?;
        finish_deletion(active, journal, &mut intent)?;
    }
    Ok(intent.receipt())
}

fn move_approved_target(
    active: &ActiveWorkspace,
    intent: &Intent,
    move_to_trash: impl FnOnce(TrashTarget<'_>) -> Result<PathBuf, TrashError>,
    checkpoint: &mut impl FnMut(MutationCheckpoint) -> Result<(), WorkspaceError>,
) -> Result<PathBuf, DeleteRestoreError> {
    let target = &intent.target;
    checkpoint(MutationCheckpoint::BeforeMove)?;
    let mut versions = intent.observed.clone();
    for change in &intent.rewrites {
        versions.insert(
            change.path().clone(),
            change.committed().snapshot.revision.clone(),
        );
    }
    verify_catalog(active, &versions)?;
    rewrites::verify(active, &intent.rewrites)?;
    if !trash::original_at_origin(active, intent) {
        return Err(stale(vec![target.clone()]));
    }

    let path = active.root_path.join(&target.0);
    let approval = TrashTarget {
        path: &path,
        identity: intent.identity,
        revision: &intent.observed[target],
    };
    match move_to_trash(approval) {
        Ok(item) => Ok(item),
        Err(TrashError::TargetChanged) => Err(stale(vec![target.clone()])),
        Err(_) if trash::original_at_origin(active, intent) => Err(unavailable(target)),
        Err(_) => Err(intent.unresolved()),
    }
}

fn finish_deletion(
    active: &ActiveWorkspace,
    record: &DeleteJournal,
    intent: &mut Intent,
) -> Result<(), DeleteRestoreError> {
    if !intent
        .trash_item
        .as_ref()
        .is_some_and(|item| trash::verifies_move(active, intent, item))
    {
        return Err(intent.unresolved());
    }
    record.sync_publication().map_err(|_| intent.unresolved())?;
    rewrites::finish(active, &intent.rewrites)?;
    intent.source_recovery_required = false;
    record.persist(intent).map_err(|_| intent.unresolved())
}

fn roll_back_deletion(active: &ActiveWorkspace, intent: &Intent) -> Vec<NotePath> {
    if trash::original_at_origin(active, intent) {
        rewrites::rollback(active, &intent.rewrites)
    } else {
        intent.unresolved_paths()
    }
}

fn acknowledge_deletion(active: &mut ActiveWorkspace, receipt: &DeleteReceipt) {
    for rewrite in &receipt.rewrites {
        active.forget_source(&rewrite.snapshot);
    }
    active.sources.remove(&receipt.target);
    active.conflicts.remove(&receipt.target);
}

fn retry_intent(
    active: &ActiveWorkspace,
    journal: &DeleteJournal,
    approval: (&DeleteNoteRequest, &HashMap<NotePath, Revision>),
    intent: &mut Intent,
) -> Result<Option<DeleteReceipt>, DeleteRestoreError> {
    let (request, versions) = approval;
    if !intent.matches(request, versions) || intent.is_restored() {
        return Err(WorkspaceError::invalid_request().into());
    }

    if intent.needs_source_recovery() {
        finish_deletion(active, journal, intent)?;
        return Ok(Some(intent.receipt()));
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
        return Err(intent.unresolved());
    }
    Ok(None)
}

#[derive(Default)]
pub(super) struct RecoveryReport {
    pub(super) paths: Vec<NotePath>,
    pub(super) warning: Option<&'static str>,
}

impl RecoveryReport {
    fn unavailable() -> Self {
        Self {
            paths: Vec::new(),
            warning: Some("Prep Vibe couldn’t read or update its note mutation journal."),
        }
    }
}

pub(super) fn recover_on_open(store: &WorkspaceStore, active: &ActiveWorkspace) -> RecoveryReport {
    match CampaignJournal::try_open(store, active) {
        Ok(Some(journal)) => {
            recover_records(journal, active).unwrap_or_else(|_| RecoveryReport::unavailable())
        }
        Ok(None) => RecoveryReport::default(),
        Err(_) => RecoveryReport::unavailable(),
    }
}

fn recover_records(
    journal: CampaignJournal,
    active: &ActiveWorkspace,
) -> Result<RecoveryReport, WorkspaceError> {
    journal.prune_stale_sessions()?;
    let mut report = RecoveryReport::default();
    for record in journal.records()? {
        let unresolved = recover_record(&journal, active, record, &mut report)?;
        report.paths.extend(unresolved);
    }
    report.paths.sort_by(|left, right| left.0.cmp(&right.0));
    report.paths.dedup();
    Ok(report)
}

fn recover_record(
    journal: &CampaignJournal,
    active: &ActiveWorkspace,
    (record, mut intent): (DeleteJournal, Intent),
    report: &mut RecoveryReport,
) -> Result<Vec<NotePath>, WorkspaceError> {
    let owner_is_live = journal.session_is_live(&intent.workspace)?;
    if intent.settled() && owner_is_live {
        return Ok(vec![]);
    }

    if let Err(error) = restore_or_roll_back(active, &record, &mut intent) {
        return Ok(match error {
            DeleteRestoreError::Operation(DeleteFailure::RecoveryIncomplete { paths, .. }) => paths,
            _ => intent.unresolved_paths(),
        });
    }
    if intent.completed() && owner_is_live {
        return Ok(vec![]);
    }

    if record.retire().is_err() {
        report.warning = RecoveryReport::unavailable().warning;
    }

    Ok(vec![])
}

fn restore_or_roll_back(
    active: &ActiveWorkspace,
    record: &DeleteJournal,
    intent: &mut Intent,
) -> Result<(), DeleteRestoreError> {
    if intent.restore.is_some() {
        return restoration::recover_on_open(active, record, intent);
    }
    if intent.needs_source_recovery() {
        return finish_deletion(active, record, intent);
    }
    if !intent.completed() {
        let paths = roll_back_deletion(active, intent);
        if !paths.is_empty() {
            return Err(rewrites::incomplete(paths));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests;
