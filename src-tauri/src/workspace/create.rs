use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
};

use cap_std::fs::{Dir, Metadata, MetadataExt, OpenOptions, OpenOptionsExt};
use serde::{Deserialize, Serialize};
use uuid::{Uuid, Version};

use super::{
    ActiveWorkspace, DraftChanges, NotePath, Revision, Snapshot, WorkspaceError, WorkspaceHandle,
    WorkspaceStore,
    draft::{self, EditStep, Source, sync_directory},
    images::{has_other_sidecar_owner, is_managed_sidecar, sidecar_name},
    recovery,
};

mod directories;
mod journal;
mod plan;
mod title;

pub(super) use directories::{CreateDirectories, NoteType, create_directories};
use journal::Journal;
use plan::CreatePlan;
use title::NoteTitle;
pub(super) use title::query_title;

#[derive(Deserialize)]
#[serde(transparent)]
struct OperationId(Uuid);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateRequest {
    operation_id: OperationId,
    draft: DraftChanges,
    plan: CreatePlan,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NewNoteRequest {
    operation_id: OperationId,
    workspace: WorkspaceHandle,
    target: NotePath,
    title: NoteTitle,
    note_type: NoteType,
    initial_markdown_lf: String,
}

#[derive(Debug, Serialize)]
pub struct CreateReceipt {
    pub(super) path: NotePath,
    pub(super) revision: Revision,
}

#[derive(Clone, Copy, Eq, PartialEq)]
pub enum CreateCheckpoint {
    IntentRecorded,
    TargetPublished,
    SourceWritten,
}

#[derive(Clone, Copy, Deserialize, Eq, PartialEq, Serialize)]
enum Phase {
    Prepared,
    Published,
    Complete,
}

#[derive(Deserialize, Serialize)]
struct CreateIntent {
    id: String,
    phase: Phase,
    source: NotePath,
    expected: Revision,
    pending: Source,
    linked: Source,
    target: NotePath,
    target_markdown: String,
    #[serde(default)]
    note_type: Option<NoteType>,
}

pub fn create_note(
    store: &WorkspaceStore,
    request: NewNoteRequest,
) -> Result<Snapshot, WorkspaceError> {
    create_note_with_sync(store, request, sync_directory)
}

pub(super) fn create_note_with_sync(
    store: &WorkspaceStore,
    request: NewNoteRequest,
    sync: impl FnOnce(&Dir) -> Result<(), WorkspaceError>,
) -> Result<Snapshot, WorkspaceError> {
    let NewNoteRequest {
        operation_id,
        workspace,
        target,
        title,
        note_type,
        initial_markdown_lf,
    } = request;
    let mut active = store.active()?;
    let active = active
        .as_mut()
        .filter(|active| active.handle == workspace)
        .ok_or_else(WorkspaceError::invalid_request)?;
    if operation_id.0.get_version() != Some(Version::Random) {
        return Err(WorkspaceError::invalid_request());
    }
    let folder = &active.create_directories[&note_type];
    title.validate_target(&target, folder)?;
    NoteTitle::validate_starter(note_type, &initial_markdown_lf)?;
    active.check_image_mutation(&target)?;

    let _lock = store.lock_note_writes(active)?;
    let directory = notes_directory(active, &target, Some(note_type), true)
        .map_err(|_| new_note_write_failed())?;
    let name = target_name(&target)?;
    if metadata(&directory, name)?.is_none() {
        recovery::check_recovery(store, active, &target, None)?;
    }

    let stage = PathBuf::from(format!(".prep-vibe-new-{}.tmp", operation_id.0));
    let bytes = initial_markdown_lf.as_bytes();
    let source = Source::from_bytes(bytes)?;
    if let Err(error) = publish_target(&directory, &stage, &target, bytes) {
        let _ = directory.remove_file(&stage);
        return Err(match error {
            WorkspaceError::PathTaken { .. } => error,
            _ => new_note_write_failed(),
        });
    }
    if sync(&directory).is_err() {
        rollback_new_note(&directory, name, &stage, bytes)?;
        return Err(new_note_write_failed());
    }
    let _ = directory.remove_file(&stage);
    let revision = Revision::of(bytes);
    active.remember_source(&target, source.clone(), revision.clone());
    Ok(source.into_snapshot(target, revision))
}

fn rollback_new_note(
    directory: &Dir,
    name: &Path,
    stage: &Path,
    bytes: &[u8],
) -> Result<(), WorkspaceError> {
    let incomplete = || WorkspaceError::RecoveryNeeded {
        message: "Prep Vibe couldn’t confirm the new note was removed. Reopen the campaign to check the file.",
    };
    // Keep the ownership marker if the target cannot be removed, so a retry can identify it.
    let owned = owns_target(directory, name, stage, bytes).map_err(|_| incomplete())?;
    if owned {
        directory.remove_file(name).map_err(|_| incomplete())?;
    }
    directory.remove_file(stage).map_err(|_| incomplete())?;
    sync_directory(directory).map_err(|_| incomplete())?;
    owned.then_some(()).ok_or_else(incomplete)
}

fn new_note_write_failed() -> WorkspaceError {
    WorkspaceError::WriteFailed {
        message: "Prep Vibe couldn’t create the note. Check that the destination folder is writable and try again.".into(),
    }
}

pub fn create_and_link(
    store: &WorkspaceStore,
    request: CreateRequest,
) -> Result<CreateReceipt, WorkspaceError> {
    create_with_checkpoint(store, request, |_| Ok(()))
}

pub fn create_with_checkpoint(
    store: &WorkspaceStore,
    request: CreateRequest,
    checkpoint: impl Fn(CreateCheckpoint) -> Result<(), WorkspaceError>,
) -> Result<CreateReceipt, WorkspaceError> {
    let mut active = store.active()?;
    let active = active
        .as_mut()
        .filter(|active| active.handle == request.draft.workspace)
        .ok_or_else(WorkspaceError::invalid_request)?;
    let _lock = store.lock_note_writes(active)?;
    let (mut intent, journal) = record_intent(store, active, request)?;
    checkpoint(CreateCheckpoint::IntentRecorded)?;

    match resume_intent(active, &journal, &mut intent, checkpoint) {
        Ok(receipt) => {
            active.acknowledge(&intent.source, intent.linked, receipt.revision.clone());
            Ok(receipt)
        }
        Err(error @ WorkspaceError::PathTaken { .. }) if intent.phase == Phase::Prepared => {
            journal.finish(active, &mut intent)?;
            Err(error)
        }
        Err(error) => Err(error),
    }
}

fn record_intent(
    store: &WorkspaceStore,
    active: &mut ActiveWorkspace,
    request: CreateRequest,
) -> Result<(CreateIntent, Journal), WorkspaceError> {
    let CreateRequest {
        operation_id,
        draft,
        plan,
    } = request;
    if operation_id.0.get_version() != Some(Version::Random) || !draft.path.is_valid() {
        return Err(WorkspaceError::invalid_request());
    }
    active.check_image_mutation(&draft.path)?;

    let (directory, name) = draft::note_directory(&active.root, &draft.path)?;
    let (_, disk) = draft::current_note(&directory, &name)?;
    if Revision::of(&disk) != draft.base {
        return Err(WorkspaceError::conflict(draft.path));
    }
    let pending = draft.materialize_for_create(active, Some(&disk))?;
    plan.validate(
        &draft.path,
        &pending,
        &active.create_directories[&plan.note_type],
    )?;
    active.check_image_mutation(&plan.target)?;
    let linked = draft::materialize_draft(
        pending.clone(),
        &[EditStep {
            changes: vec![plan.link_edit],
        }],
    )?;
    let intent = CreateIntent {
        id: operation_id.0.to_string(),
        phase: Phase::Prepared,
        source: draft.path,
        expected: draft.base,
        pending,
        linked,
        target: plan.target,
        target_markdown: plan.initial_markdown_lf,
        note_type: Some(plan.note_type),
    };
    let journal = Journal::new(store, active, &intent.id)?;
    journal.persist(&intent, false)?;
    Ok((intent, journal))
}

fn resume_intent(
    active: &ActiveWorkspace,
    journal: &Journal,
    intent: &mut CreateIntent,
    checkpoint: impl Fn(CreateCheckpoint) -> Result<(), WorkspaceError>,
) -> Result<CreateReceipt, WorkspaceError> {
    let (directory, name) = draft::note_directory(&active.root, &intent.source)?;
    let (permissions, disk) = draft::current_note(&directory, &name)?;
    let linked = intent.linked.to_bytes();
    let already_linked = intent.phase == Phase::Published && disk == linked;
    if !already_linked && Revision::of(&disk) != intent.expected {
        return Err(interrupted());
    }

    let target_dir = notes_directory(
        active,
        &intent.target,
        intent.note_type,
        intent.phase == Phase::Prepared,
    )?;
    let target = target_name(&intent.target)?;
    let stage = intent.stage_name();
    let bytes = intent.target_markdown.as_bytes();
    if intent.phase == Phase::Prepared {
        publish_target(&target_dir, &stage, &intent.target, bytes)?;
        sync_directory(&target_dir)?;
        intent.phase = Phase::Published;
        journal.persist(intent, true)?;
        checkpoint(CreateCheckpoint::TargetPublished)?;
    }
    if !owns_target(&target_dir, target, &stage, bytes)? {
        return Err(interrupted());
    }

    if !already_linked {
        draft::replace_note(&directory, &name, permissions, &linked)?;
    }
    sync_directory(&directory)?;
    checkpoint(CreateCheckpoint::SourceWritten)?;
    if !owns_target(&target_dir, target, &stage, bytes)? {
        return Err(interrupted());
    }

    journal.finish(active, intent)?;

    Ok(CreateReceipt {
        path: intent.target.clone(),
        revision: Revision::of(&linked),
    })
}

fn interrupted() -> WorkspaceError {
    WorkspaceError::RecoveryNeeded {
        message: "Prep Vibe couldn’t finish creating the link. Your query is still open.",
    }
}

fn notes_directory(
    active: &ActiveWorkspace,
    target: &NotePath,
    note_type: Option<NoteType>,
    create: bool,
) -> Result<Dir, WorkspaceError> {
    let kind = note_type.unwrap_or(NoteType::General);
    let name = Path::new(&target.0)
        .parent()
        .and_then(Path::to_str)
        .filter(|name| name.eq_ignore_ascii_case(kind.default_directory()))
        .ok_or_else(WorkspaceError::invalid_request)?;
    let root = &active.root;
    // Older intents can create only in the currently selected General directory.
    let may_create = create && (note_type.is_some() || name == active.create_directories[&kind]);
    if may_create && make_notes_directory(root, name)? {
        sync_directory(root)?;
    }
    if !root
        .symlink_metadata(name)
        .is_ok_and(|metadata| metadata.is_dir())
    {
        return Err(interrupted());
    }
    root.open_dir(name).map_err(|_| interrupted())
}

fn make_notes_directory(root: &Dir, name: &str) -> Result<bool, WorkspaceError> {
    match root.create_dir(name) {
        Ok(()) => Ok(true),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Ok(false),
        Err(_) => Err(draft::write_failed()),
    }
}

fn metadata(directory: &Dir, name: &Path) -> Result<Option<Metadata>, WorkspaceError> {
    match directory.symlink_metadata(name) {
        Ok(metadata) => Ok(Some(metadata)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err(draft::write_failed()),
    }
}

fn target_name(target: &NotePath) -> Result<&Path, WorkspaceError> {
    Path::new(&target.0)
        .file_name()
        .map(Path::new)
        .ok_or_else(WorkspaceError::invalid_request)
}

fn owns_target(
    directory: &Dir,
    target: &Path,
    stage: &Path,
    bytes: &[u8],
) -> Result<bool, WorkspaceError> {
    let (Some(target_meta), Some(stage_meta)) =
        (metadata(directory, target)?, metadata(directory, stage)?)
    else {
        return Ok(false);
    };
    Ok(target_meta.is_file()
        && stage_meta.is_file()
        && target_meta.dev() == stage_meta.dev()
        && target_meta.ino() == stage_meta.ino()
        && directory.read(target).is_ok_and(|current| current == bytes))
}

fn publish_target(
    directory: &Dir,
    stage: &Path,
    path: &NotePath,
    bytes: &[u8],
) -> Result<(), WorkspaceError> {
    let target = target_name(path)?;
    let taken = || WorkspaceError::PathTaken { path: path.clone() };
    if metadata(directory, target)?.is_some() {
        // A crash between publishing the hard link and recording its phase still leaves proof of ownership.
        return if owns_target(directory, target, stage, bytes)? {
            Ok(())
        } else {
            Err(taken())
        };
    }

    let unavailable = |_| draft::write_failed();
    if is_managed_sidecar(directory, &sidecar_name(target)).map_err(unavailable)?
        && has_other_sidecar_owner(directory, target).map_err(unavailable)?
    {
        return Err(taken());
    }

    stage_target(directory, stage, bytes)?;
    match directory.hard_link(stage, directory, target) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Err(taken()),
        Err(_) => Err(draft::write_failed()),
    }
}

fn stage_target(directory: &Dir, stage: &Path, expected: &[u8]) -> Result<(), WorkspaceError> {
    let failed = draft::write_failed;
    if let Some(info) = metadata(directory, stage)? {
        if !info.is_file() {
            return Err(interrupted());
        }
        let bytes = directory.read(stage).map_err(|_| failed())?;
        if bytes == expected {
            return directory
                .open(stage)
                .and_then(|file| file.sync_all())
                .map_err(|_| failed());
        }
        // Only the operation's own partial stage can be restarted.
        if !expected.starts_with(&bytes) {
            return Err(interrupted());
        }
        directory.remove_file(stage).map_err(|_| failed())?;
    }

    let mut options = OpenOptions::new();
    options.write(true).create_new(true).mode(0o644);
    let mut file = directory.open_with(stage, &options).map_err(|_| failed())?;
    file.write_all(expected).map_err(|_| failed())?;
    file.sync_all().map_err(|_| failed())
}

impl CreateIntent {
    fn stage_name(&self) -> PathBuf {
        PathBuf::from(format!(".prep-vibe-create-{}.tmp", self.id))
    }
}

pub(super) fn resume_on_open(
    store: &WorkspaceStore,
    active: &ActiveWorkspace,
    replay_pending: bool,
) -> Result<(), WorkspaceError> {
    let failed = WorkspaceError::recovery_needed;
    let entries = match fs::read_dir(Journal::directory(store)?) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(_) => return Err(failed()),
    };
    let prefix = format!("{}-", active.recovery_key);
    for entry in entries {
        let Some((journal, mut intent)) = Journal::read(entry.map_err(|_| failed())?, &prefix)?
        else {
            continue;
        };
        let paths = [&intent.source, &intent.target];
        let can_replay = replay_pending
            && paths
                .iter()
                .all(|path| active.check_image_mutation(path).is_ok());
        if intent.phase == Phase::Complete || can_replay {
            resume_create_record(store, active, &journal, &mut intent)?;
        }
    }
    Ok(())
}

fn resume_create_record(
    store: &WorkspaceStore,
    active: &ActiveWorkspace,
    journal: &Journal,
    intent: &mut CreateIntent,
) -> Result<(), WorkspaceError> {
    let _lock = store.lock_note_writes(active)?;
    if intent.phase == Phase::Complete {
        let _ = journal.retire(active, intent);
    } else if resume_intent(active, journal, intent, |_| Ok(())).is_err() {
        recovery::retain_interrupted_create(store, active, &intent.source, &intent.pending)?;
        journal.finish(active, intent)?;
    }
    Ok(())
}
