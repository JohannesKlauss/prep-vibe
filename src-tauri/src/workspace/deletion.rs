use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{
    ActiveWorkspace, NotePath, Revision, Snapshot, WorkspaceError, WorkspaceHandle, WorkspaceStore,
    draft::RangeEdit, read_markdown, recovery, visit_notes,
};

mod journal;
mod trash;

use journal::{DeleteJournal, Intent};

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

fn catalog_paths(active: &ActiveWorkspace) -> std::io::Result<HashSet<NotePath>> {
    let mut paths = HashSet::new();
    visit_notes(&active.root, Path::new("."), true, &mut |path| {
        if let Some(path) = path.to_str().map(|path| NotePath(path.to_owned()))
            && path.is_valid()
        {
            paths.insert(path);
        }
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
    delete_with(
        store,
        request,
        |_, _| Err(std::io::Error::other("Fixture Trash failure")),
        |_| Ok(()),
    )
}

fn delete_with(
    store: &WorkspaceStore,
    request: DeleteNoteRequest,
    move_to_trash: impl FnOnce(&Path, trash::FileIdentity) -> std::io::Result<PathBuf>,
    mut checkpoint: impl FnMut(DeleteCheckpoint) -> Result<(), WorkspaceError>,
) -> Result<DeleteReceipt, DeleteRestoreError> {
    let versions = request.versions()?;
    let mut active = store.active()?;
    let active = active
        .as_mut()
        .filter(|active| active.handle == request.workspace)
        .ok_or_else(WorkspaceError::invalid_request)?;
    let target = &request.target;
    let revision = &versions[target];
    let journal = DeleteJournal::new(store, active, request.operation_id)?;

    let existing = journal.read()?;
    if let Some(intent) = &existing
        && let Some(receipt) = retry_intent(active, intent, &request, &versions)?
    {
        return Ok(receipt);
    }

    if !DeleteJournal::clear_unmoved_target(store, active, target, request.operation_id)? {
        return Err(incomplete(target));
    }
    verify_catalog(active, &versions)?;

    let source =
        trash::origin(active, target, revision).ok_or_else(|| stale(vec![target.clone()]))?;
    if recovery::review_recovery(store, active, target, Some(&source.bytes))?.is_some() {
        return Err(WorkspaceError::RecoveryNeeded {
            message: "Review the note’s recovered edits before deleting it.",
        }
        .into());
    }
    let intent = match existing {
        Some(intent) => intent,
        None => {
            let intent = Intent::new(&request, versions, source.identity);
            journal.persist(&intent)?;
            intent
        }
    };
    let receipt = move_with_journal(active, &journal, intent, move_to_trash, &mut checkpoint)?;

    active.sources.remove(target);
    active.conflicts.remove(target);
    Ok(receipt)
}

fn retry_intent(
    active: &ActiveWorkspace,
    intent: &Intent,
    request: &DeleteNoteRequest,
    versions: &HashMap<NotePath, Revision>,
) -> Result<Option<DeleteReceipt>, DeleteRestoreError> {
    if !intent.matches(request, versions) {
        return Err(WorkspaceError::invalid_request().into());
    }

    let target = &request.target;
    if intent.completed() {
        let absent = active
            .root
            .symlink_metadata(&target.0)
            .is_err_and(|error| error.kind() == std::io::ErrorKind::NotFound);
        return if absent {
            Ok(Some(intent.receipt()))
        } else {
            Err(stale(vec![target.clone()]))
        };
    }

    if !trash::at_origin(active, intent) {
        return Err(incomplete(target));
    }
    Ok(None)
}

fn move_with_journal(
    active: &ActiveWorkspace,
    journal: &DeleteJournal,
    mut intent: Intent,
    move_to_trash: impl FnOnce(&Path, trash::FileIdentity) -> std::io::Result<PathBuf>,
    checkpoint: &mut impl FnMut(DeleteCheckpoint) -> Result<(), WorkspaceError>,
) -> Result<DeleteReceipt, DeleteRestoreError> {
    let target = &intent.target;
    checkpoint(DeleteCheckpoint::BeforeTrash)?;
    if !trash::at_origin(active, &intent) {
        return Err(incomplete(target));
    }
    let item = match move_to_trash(&active.root_path.join(&target.0), intent.identity) {
        Ok(item) => item,
        Err(_) if trash::at_origin(active, &intent) => {
            journal.retire()?;
            return Err(unavailable(target));
        }
        Err(_) => return Err(incomplete(target)),
    };
    checkpoint(DeleteCheckpoint::AfterTrash).map_err(|_| incomplete(target))?;
    if !trash::verifies_move(active, &intent, &item) {
        return Err(incomplete(target));
    }
    intent.trash_item = Some(item);
    journal.persist(&intent).map_err(|_| incomplete(target))?;
    Ok(intent.receipt())
}

pub(super) fn recover_on_open(
    store: &WorkspaceStore,
    active: &ActiveWorkspace,
) -> Result<Vec<NotePath>, WorkspaceError> {
    let mut unresolved = Vec::new();
    for (journal, intent) in DeleteJournal::read_campaign(store, active)? {
        if intent.completed() || trash::at_origin(active, &intent) {
            journal.retire()?;
        } else {
            unresolved.push(intent.target);
        }
    }
    unresolved.sort_by(|left, right| left.0.cmp(&right.0));
    unresolved.dedup();
    Ok(unresolved)
}

#[cfg(test)]
mod tests;
