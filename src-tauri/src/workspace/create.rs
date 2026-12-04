use std::{
    fmt::Write as _,
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
};

use cap_std::fs::{Dir, Metadata, MetadataExt, OpenOptions, OpenOptionsExt};
use serde::{Deserialize, Serialize};
use uuid::{Uuid, Version};

use super::{
    ActiveWorkspace, DraftChanges, NotePath, Revision, WorkspaceError, WorkspaceStore,
    draft::{self, EditStep, RangeEdit, ReplaceNote, Source, sync_directory},
    recovery,
};

#[derive(Deserialize)]
#[serde(transparent)]
struct OperationId(Uuid);

#[derive(Deserialize)]
#[serde(transparent)]
struct NoteTitle(String);

#[derive(Deserialize)]
#[serde(transparent)]
struct MarkdownDestination(String);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CreatePlan {
    target: NotePath,
    title: NoteTitle,
    destination: MarkdownDestination,
    link_edit: RangeEdit,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateRequest {
    operation_id: OperationId,
    draft: DraftChanges,
    plan: CreatePlan,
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

    let (directory, name) = draft::note_directory(&active.root, &draft.path)?;
    let (_, disk) = draft::current_note(&directory, &name)?;
    let pending = draft.materialize_for_create(active, Some(&disk))?;
    validate_plan(
        &draft.path,
        &pending,
        &plan,
        &active.general_notes_directory,
    )?;
    if Revision::of(&disk) != draft.base || active.conflicts.contains_key(&draft.path) {
        recovery::retain_interrupted_create(store, active, &draft.path, &pending)?;
        return Err(WorkspaceError::conflict(
            active.review(draft.path, &disk, pending),
        ));
    }

    let linked = draft::materialize_draft(
        pending.clone(),
        &[EditStep {
            changes: vec![plan.link_edit],
        }],
    )?;
    let heading = escape_pfm(&plan.title.0).replace('#', "\\#");
    let intent = CreateIntent {
        id: operation_id.0.to_string(),
        phase: Phase::Prepared,
        source: draft.path,
        expected: draft.base,
        pending,
        linked,
        target: plan.target,
        target_markdown: format!("<!-- prep-vibe: pfm-v1 -->\n\n# {heading}\n\n"),
    };
    let journal = Journal::new(store, active, &intent.id)?;
    journal.persist(&intent, false)?;
    Ok((intent, journal))
}

fn trim_title(title: &str) -> &str {
    title.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
}

fn validate_plan(
    path: &NotePath,
    pending: &Source,
    plan: &CreatePlan,
    general_directory: &str,
) -> Result<(), WorkspaceError> {
    let invalid = WorkspaceError::invalid_request;
    let query = draft::range_text(&pending.markdown_lf, &plan.link_edit)?
        .strip_prefix('@')
        .ok_or_else(invalid)?;
    let title = trim_title(query);
    if title.is_empty()
        || title.starts_with('.')
        || query
            .chars()
            .any(|c| matches!(c, '/' | '\\') || c.is_control())
        || title != plan.title.0
        || plan.target.0 != format!("{general_directory}/{title}.md")
        || plan.target == *path
    {
        return Err(invalid());
    }

    let destination = relative_destination(path, &plan.target);
    let link = format!("[{}](<{destination}>)", escape_pfm(title));
    if destination != plan.destination.0
        || plan.link_edit.insert_lf != link
        || !plan.link_edit.line_endings.is_empty()
    {
        return Err(invalid());
    }
    Ok(())
}

fn relative_destination(source: &NotePath, target: &NotePath) -> String {
    let mut from = source.0.split('/').peekable();
    let mut to = target.0.split('/').peekable();
    let mut levels = source.0.bytes().filter(|byte| *byte == b'/').count();
    while levels != 0 && from.peek() == to.peek() {
        from.next();
        to.next();
        levels -= 1;
    }

    let mut destination = "../".repeat(levels);
    for (index, segment) in to.enumerate() {
        if index != 0 {
            destination.push('/');
        }
        for byte in segment.bytes() {
            if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~') {
                destination.push(char::from(byte));
            } else {
                write!(destination, "%{byte:02X}").expect("writing to a string cannot fail");
            }
        }
    }
    destination
}

fn escape_pfm(text: &str) -> String {
    let mut escaped = String::new();
    for (offset, c) in text.char_indices() {
        let entity = c == '&' && {
            let tail = &text[offset + 1..];
            tail.strip_prefix('#')
                .unwrap_or(tail)
                .split_once(';')
                .is_some_and(|(name, _)| {
                    !name.is_empty() && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
                })
        };
        if entity || "\\_`*~$[]{}<>^|:".contains(c) {
            escaped.push('\\');
        }
        escaped.push(c);
    }
    escaped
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

    let target_dir = notes_directory(active, &intent.target, intent.phase == Phase::Prepared)?;
    let target = Path::new(&intent.target.0)
        .file_name()
        .map(Path::new)
        .ok_or_else(WorkspaceError::invalid_request)?;
    let stage = intent.stage_name();
    if intent.phase == Phase::Prepared {
        publish_target(&target_dir, target, &stage, intent)?;
        sync_directory(&target_dir)?;
        intent.phase = Phase::Published;
        journal.persist(intent, true)?;
        checkpoint(CreateCheckpoint::TargetPublished)?;
    }
    if !owns_target(&target_dir, target, &stage, intent)? {
        return Err(interrupted());
    }

    if !already_linked
        && matches!(
            draft::replace_note(&directory, &name, Some((&disk, permissions)), &linked)?,
            ReplaceNote::Changed(_)
        )
    {
        return Err(interrupted());
    }
    sync_directory(&directory)?;
    checkpoint(CreateCheckpoint::SourceWritten)?;
    if !owns_target(&target_dir, target, &stage, intent)? {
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
    create: bool,
) -> Result<Dir, WorkspaceError> {
    let name = Path::new(&target.0)
        .parent()
        .and_then(Path::to_str)
        .filter(|name| name.eq_ignore_ascii_case("Notes"))
        .ok_or_else(WorkspaceError::invalid_request)?;
    let root = &active.root;
    if create && name == active.general_notes_directory && make_notes_directory(root, name)? {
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

pub(super) fn general_notes_directory(root: &Dir) -> String {
    root.entries()
        .ok()
        .into_iter()
        .flatten()
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            (name.eq_ignore_ascii_case("Notes")
                && entry.file_type().is_ok_and(|kind| kind.is_dir()))
            .then_some(name)
        })
        .min_by(|left, right| (left != "Notes", left).cmp(&(right != "Notes", right)))
        .unwrap_or_else(|| "Notes".to_owned())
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

fn owns_target(
    directory: &Dir,
    target: &Path,
    stage: &Path,
    intent: &CreateIntent,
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
        && directory
            .read(target)
            .is_ok_and(|bytes| bytes == intent.target_markdown.as_bytes()))
}

fn publish_target(
    directory: &Dir,
    target: &Path,
    stage: &Path,
    intent: &CreateIntent,
) -> Result<(), WorkspaceError> {
    let taken = || WorkspaceError::PathTaken {
        path: intent.target.clone(),
    };
    if metadata(directory, target)?.is_some() {
        // A crash between publishing the hard link and recording its phase still leaves proof of ownership.
        return if owns_target(directory, target, stage, intent)? {
            Ok(())
        } else {
            Err(taken())
        };
    }

    stage_target(directory, stage, intent.target_markdown.as_bytes())?;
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

struct Journal(PathBuf);

impl Journal {
    fn finish(
        &self,
        active: &ActiveWorkspace,
        intent: &mut CreateIntent,
    ) -> Result<(), WorkspaceError> {
        intent.phase = Phase::Complete;
        self.persist(intent, true)?;
        let _ = self.retire(active, intent);
        Ok(())
    }

    fn directory(store: &WorkspaceStore) -> Result<PathBuf, WorkspaceError> {
        store
            .last_file
            .parent()
            .map(|directory| directory.join("create-intents"))
            .ok_or_else(WorkspaceError::recovery_needed)
    }

    fn new(
        store: &WorkspaceStore,
        active: &ActiveWorkspace,
        id: &str,
    ) -> Result<Self, WorkspaceError> {
        let directory = Self::directory(store)?;
        Ok(Self(
            directory.join(format!("{}-{id}.json", active.recovery_key)),
        ))
    }

    fn persist(&self, intent: &CreateIntent, replace: bool) -> Result<(), WorkspaceError> {
        let failed = WorkspaceError::recovery_needed;
        let directory = self.0.parent().ok_or_else(failed)?;
        fs::create_dir_all(directory).map_err(|_| failed())?;
        let mut file = tempfile::NamedTempFile::new_in(directory).map_err(|_| failed())?;
        serde_json::to_writer(&mut file, intent).map_err(|_| failed())?;
        file.as_file().sync_all().map_err(|_| failed())?;
        if replace {
            file.persist(&self.0).map_err(|_| failed())?;
        } else {
            file.persist_noclobber(&self.0).map_err(|_| failed())?;
        }
        fs::File::open(directory)
            .and_then(|directory| directory.sync_all())
            .map_err(|_| failed())?;
        let parent = directory.parent().ok_or_else(failed)?;
        fs::File::open(parent)
            .and_then(|directory| directory.sync_all())
            .map_err(|_| failed())
    }

    fn retire(
        &self,
        active: &ActiveWorkspace,
        intent: &CreateIntent,
    ) -> Result<(), WorkspaceError> {
        if let Ok(directory) = notes_directory(active, &intent.target, false) {
            let stage = intent.stage_name();
            if metadata(&directory, &stage)?.is_some_and(|info| info.is_file())
                && directory
                    .read(&stage)
                    .is_ok_and(|bytes| bytes == intent.target_markdown.as_bytes())
            {
                directory
                    .remove_file(&stage)
                    .map_err(|_| draft::write_failed())?;
                sync_directory(&directory)?;
            }
        }
        fs::remove_file(&self.0).map_err(|_| WorkspaceError::recovery_needed())?;
        Ok(())
    }
}

pub(super) fn resume_on_open(
    store: &WorkspaceStore,
    active: &ActiveWorkspace,
) -> Result<(), WorkspaceError> {
    let failed = WorkspaceError::recovery_needed;
    let entries = match fs::read_dir(Journal::directory(store)?) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(_) => return Err(failed()),
    };
    let prefix = format!("{}-", active.recovery_key);
    for entry in entries {
        let entry = entry.map_err(|_| failed())?;
        let name = entry.file_name();
        let Some(id) = name
            .to_str()
            .and_then(|name| name.strip_prefix(&prefix))
            .and_then(|name| name.strip_suffix(".json"))
        else {
            continue;
        };
        let journal = Journal(entry.path());
        let bytes = fs::read(&journal.0).map_err(|_| failed())?;
        let mut intent: CreateIntent = serde_json::from_slice(&bytes).map_err(|_| failed())?;
        if intent.id != id
            || Uuid::parse_str(id).is_err()
            || !intent.source.is_valid()
            || !intent.target.is_valid()
        {
            return Err(failed());
        }
        if intent.phase == Phase::Complete {
            let _ = journal.retire(active, &intent);
        } else if resume_intent(active, &journal, &mut intent, |_| Ok(())).is_err() {
            recovery::retain_interrupted_create(store, active, &intent.source, &intent.pending)?;
            journal.finish(active, &mut intent)?;
        }
    }
    Ok(())
}
