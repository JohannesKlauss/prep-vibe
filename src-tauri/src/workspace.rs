use std::{
    collections::HashMap,
    fmt::Write as _,
    fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard},
};

use cap_std::{
    ambient_authority,
    fs::{Dir, File},
};
use pulldown_cmark::{Event, Parser, Tag, TagEnd};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

mod commit;
mod create;
mod deletion;
mod draft;
pub use deletion::{
    DeleteNoteRequest, DeleteReceipt, NoteMutationOutcome, RestoreNoteRequest, RestoreReceipt,
    delete_note, deletion_catalog, restore_note,
};
mod recovery;
pub use commit::{SaveReceipt, save_draft};
#[cfg(feature = "native-test")]
pub use create::{CreateCheckpoint, create_with_checkpoint};
pub use create::{CreateReceipt, CreateRequest, NewNoteRequest, create_and_link, create_note};
#[cfg(feature = "native-test")]
pub use deletion::{
    delete_with_trash_failure, delete_with_unconfirmed_move, restore_with_unconfirmed_move,
};
pub use draft::DraftChanges;
use recovery::{Conflict, PendingConflict};
pub use recovery::{
    ConflictChoice, ConflictId, ConflictResolution, apply_conflict_choice, discard_recovery,
    recover_draft,
};

#[cfg(test)]
mod tests;

#[derive(Clone, Debug, Deserialize, Eq, Hash, PartialEq, Serialize)]
#[serde(transparent)]
pub struct NotePath(String);

impl NotePath {
    fn is_valid(&self) -> bool {
        !self.0.contains('\\')
            && !self.0.chars().any(char::is_control)
            && self
                .0
                .split('/')
                .all(|part| !matches!(part, "" | "." | ".."))
            && is_markdown(Path::new(&self.0))
    }
}

fn is_markdown(path: &Path) -> bool {
    path.extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(transparent)]
pub struct WorkspaceHandle(String);

impl WorkspaceHandle {
    fn new() -> Self {
        Self(Uuid::new_v4().to_string())
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(transparent)]
struct Revision(String);

impl Revision {
    fn of(bytes: &[u8]) -> Self {
        Self(digest(bytes))
    }

    fn is_valid(&self) -> bool {
        self.0.len() == 64
            && self
                .0
                .bytes()
                .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
    }
}

fn digest(bytes: &[u8]) -> String {
    let mut digest = String::with_capacity(64);
    for byte in Sha256::digest(bytes) {
        write!(&mut digest, "{byte:02x}").expect("writing to a string cannot fail");
    }
    digest
}

#[derive(Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteEntry {
    path: NotePath,
    title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    yaml_frontmatter_lf: Option<String>,
}

impl NoteEntry {
    fn from_markdown(path: NotePath, source: Option<&str>) -> Self {
        let source = source.unwrap_or("");
        let frontmatter = read_catalog_properties(source);
        let body = frontmatter
            .as_ref()
            .map_or(source, |metadata| metadata.body);
        let title = leading_heading(body).unwrap_or_else(|| {
            let name = path.0.rsplit('/').next().unwrap_or(&path.0);
            name[..name.len() - 3].to_owned()
        });
        let yaml_frontmatter_lf = frontmatter
            .and_then(|metadata| metadata.yaml_header)
            .map(str::to_owned);

        Self {
            path,
            title,
            yaml_frontmatter_lf,
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Campaign {
    workspace: WorkspaceHandle,
    key: String,
    notes: Vec<NoteEntry>,
    create_directories: create::CreateDirectories,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    deletion_recovery: Vec<NotePath>,
    #[serde(skip_serializing_if = "Option::is_none")]
    deletion_recovery_warning: Option<&'static str>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum LineEnding {
    Lf,
    Crlf,
    Cr,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    path: NotePath,
    revision: Revision,
    markdown_lf: String,
    line_endings: Vec<LineEnding>,
}

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum DraftOpen {
    Ready { snapshot: Snapshot },
    NeedsReview { conflict: Conflict },
}

#[derive(Debug, Serialize)]
#[serde(tag = "status", rename_all = "lowercase")]
pub enum Outcome<T> {
    Ok { value: T },
    Error { error: WorkspaceError },
}

impl<T> From<Result<T, WorkspaceError>> for Outcome<T> {
    fn from(result: Result<T, WorkspaceError>) -> Self {
        match result {
            Ok(value) => Self::Ok { value },
            Err(error) => Self::Error { error },
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum WorkspaceError {
    FolderUnavailable { message: String },
    NoteUnavailable { message: &'static str },
    InvalidRequest { message: &'static str },
    RecoveryNeeded { message: &'static str },
    Conflict { conflict: Conflict },
    PathTaken { path: NotePath },
    WriteFailed { message: &'static str },
}

impl WorkspaceError {
    pub fn folder_unavailable() -> Self {
        Self::FolderUnavailable {
            message:
                "Prep Vibe couldn’t open that campaign folder. Choose a folder you can access."
                    .into(),
        }
    }

    fn note_unavailable() -> Self {
        Self::NoteUnavailable {
            message: "Prep Vibe couldn’t read that note. It may have moved or become inaccessible.",
        }
    }

    fn invalid_request() -> Self {
        Self::InvalidRequest {
            message: "Prep Vibe received an invalid note request.",
        }
    }

    pub fn recovery_needed() -> Self {
        Self::RecoveryNeeded {
            message: "Prep Vibe couldn’t access its saved campaign state.",
        }
    }

    fn conflict(conflict: Conflict) -> Self {
        Self::Conflict { conflict }
    }
}

struct ActiveWorkspace {
    handle: WorkspaceHandle,
    root: Dir,
    root_path: PathBuf,
    recovery_key: String,
    create_directories: create::CreateDirectories,
    sources: HashMap<NotePath, Vec<(Revision, draft::Source)>>,
    conflicts: HashMap<NotePath, PendingConflict>,
    last_resolution: Option<(ConflictId, ConflictResolution)>,
    deletion_session: Option<deletion::DeletionSession>,
}

impl ActiveWorkspace {
    fn remember_source(&mut self, path: &NotePath, source: draft::Source, revision: Revision) {
        let versions = self.sources.entry(path.clone()).or_default();
        if !versions.iter().any(|(known, _)| *known == revision) {
            versions.push((revision, source));
        }
    }

    fn forget_source(&mut self, snapshot: &Snapshot) {
        if let Some(versions) = self.sources.get_mut(&snapshot.path) {
            versions.retain(|(known, _)| *known != snapshot.revision);
        }
    }

    fn source_at(&self, path: &NotePath, revision: &Revision) -> Option<&draft::Source> {
        self.sources
            .get(path)?
            .iter()
            .find_map(|(known, source)| (known == revision).then_some(source))
    }

    fn current_source(
        &self,
        path: &NotePath,
        revision: &Revision,
        bytes: &[u8],
    ) -> Result<draft::Source, WorkspaceError> {
        self.source_at(path, revision)
            .cloned()
            .map_or_else(|| draft::Source::from_bytes(bytes), Ok)
    }

    fn read_snapshot(&self, path: NotePath) -> Result<Snapshot, WorkspaceError> {
        let bytes =
            read_markdown(&self.root, &path).map_err(|_| WorkspaceError::note_unavailable())?;
        let revision = Revision::of(&bytes);
        Ok(self
            .current_source(&path, &revision, &bytes)?
            .into_snapshot(path, revision))
    }

    fn acknowledge(&mut self, path: &NotePath, source: draft::Source, revision: Revision) {
        // An adjacent CR and LF may have been separate boundaries in the live draft.
        self.sources.insert(path.clone(), vec![(revision, source)]);
    }

    fn acknowledge_snapshot(
        &mut self,
        path: NotePath,
        source: draft::Source,
        revision: Revision,
    ) -> Snapshot {
        self.acknowledge(&path, source.clone(), revision.clone());
        source.into_snapshot(path, revision)
    }
}

pub struct WorkspaceStore {
    last_file: PathBuf,
    active: Mutex<Option<ActiveWorkspace>>,
}

impl WorkspaceStore {
    pub fn new(last_file: PathBuf) -> Self {
        Self {
            last_file,
            active: Mutex::new(None),
        }
    }

    fn active(&self) -> Result<MutexGuard<'_, Option<ActiveWorkspace>>, WorkspaceError> {
        self.active
            .lock()
            .map_err(|_| WorkspaceError::recovery_needed())
    }

    fn campaign_lock(&self, active: &ActiveWorkspace) -> Result<fs::File, WorkspaceError> {
        let failed = WorkspaceError::recovery_needed;
        let profile = self.last_file.parent().ok_or_else(failed)?;
        let locks = profile.join("delete-locks");
        fs::create_dir_all(&locks).map_err(|_| failed())?;
        fs::File::options()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(locks.join(format!("{}.lock", active.recovery_key)))
            .map_err(|_| failed())
    }

    fn lock_note_writes(&self, active: &ActiveWorkspace) -> Result<fs::File, WorkspaceError> {
        let lock = self.campaign_lock(active)?;
        lock.lock_shared()
            .map_err(|_| WorkspaceError::recovery_needed())?;
        Ok(lock)
    }
}

pub fn restore_campaign(store: &WorkspaceStore) -> Result<Option<Campaign>, WorkspaceError> {
    let mut active = store.active()?;
    let bytes = match fs::read(&store.last_file) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(WorkspaceError::recovery_needed()),
    };
    let root =
        serde_json::from_slice::<PathBuf>(&bytes).map_err(|_| WorkspaceError::recovery_needed())?;
    let prepared = load_campaign(store, &root)?;
    Ok(Some(activate_campaign(store, &mut active, prepared)))
}

pub fn open_campaign(store: &WorkspaceStore, root: PathBuf) -> Result<Campaign, WorkspaceError> {
    let mut active = store.active()?;
    let prepared = load_campaign(store, &root)?;
    let dir = store
        .last_file
        .parent()
        .ok_or_else(WorkspaceError::recovery_needed)?;
    fs::create_dir_all(dir).map_err(|_| WorkspaceError::recovery_needed())?;
    let mut temporary =
        tempfile::NamedTempFile::new_in(dir).map_err(|_| WorkspaceError::recovery_needed())?;
    serde_json::to_writer(&mut temporary, &root).map_err(|_| WorkspaceError::recovery_needed())?;
    temporary
        .flush()
        .map_err(|_| WorkspaceError::recovery_needed())?;
    temporary
        .persist(&store.last_file)
        .map_err(|_| WorkspaceError::recovery_needed())?;

    Ok(activate_campaign(store, &mut active, prepared))
}

fn activate_campaign(
    store: &WorkspaceStore,
    current: &mut Option<ActiveWorkspace>,
    (workspace, mut campaign): (ActiveWorkspace, Campaign),
) -> Campaign {
    let active = current.insert(workspace);
    let recovery = deletion::recover_on_open(store, active);
    campaign.deletion_recovery = recovery.paths;
    campaign.deletion_recovery_warning = recovery.warning;
    campaign
}

fn load_campaign(
    store: &WorkspaceStore,
    root: &Path,
) -> Result<(ActiveWorkspace, Campaign), WorkspaceError> {
    if !root.is_absolute() {
        return Err(WorkspaceError::folder_unavailable());
    }

    let canonical = fs::canonicalize(root).map_err(|_| WorkspaceError::folder_unavailable())?;
    let recovery_key = digest(canonical.as_os_str().as_encoded_bytes());
    let root = Dir::open_ambient_dir(&canonical, ambient_authority())
        .map_err(|_| WorkspaceError::folder_unavailable())?;
    let handle = WorkspaceHandle::new();
    let mut active = ActiveWorkspace {
        handle: handle.clone(),
        create_directories: create::create_directories(&root),
        root,
        root_path: canonical,
        recovery_key,
        sources: HashMap::new(),
        conflicts: HashMap::new(),
        last_resolution: None,
        deletion_session: None,
    };
    create::resume_on_open(store, &active)?;
    active.create_directories = create::create_directories(&active.root);

    let mut notes = Vec::new();
    scan_notes(&active.root, Path::new("."), &mut notes)
        .map_err(|_| WorkspaceError::folder_unavailable())?;
    recovery::include_unavailable_create_drafts(store, &active, &mut notes)?;
    notes.sort_by(|left, right| left.path.0.cmp(&right.path.0));

    let campaign = Campaign {
        workspace: handle.clone(),
        key: active.recovery_key.clone(),
        notes,
        create_directories: active.create_directories.clone(),
        deletion_recovery: Vec::new(),
        deletion_recovery_warning: None,
    };

    Ok((active, campaign))
}

fn scan_notes(root: &Dir, directory: &Path, notes: &mut Vec<NoteEntry>) -> io::Result<()> {
    visit_notes(root, directory, false, &mut |path| {
        notes.extend(catalog_entry(root, path));
        Ok(())
    })
}

fn catalog_scan_error(path: &Path, error: io::Error) -> io::Error {
    io::Error::new(error.kind(), format!("{path:?}: {error}"))
}

fn visible_catalog_entry(name: &std::ffi::OsStr, strict: bool) -> bool {
    !name.as_encoded_bytes().starts_with(b".") && (strict || name.to_str().is_some())
}

fn visit_notes(
    root: &Dir,
    directory: &Path,
    strict: bool,
    visit: &mut impl FnMut(&Path) -> io::Result<()>,
) -> io::Result<()> {
    if directory.to_str().is_none() {
        return Err(catalog_scan_error(
            directory,
            io::Error::other("Unreadable folder name"),
        ));
    }
    let entries = root
        .read_dir(directory)
        .map_err(|error| catalog_scan_error(directory, error))?;

    for entry in entries {
        let entry = entry.map_err(|error| catalog_scan_error(directory, error))?;
        let name = entry.file_name();
        if !visible_catalog_entry(&name, strict) {
            continue;
        }
        let path = if directory == Path::new(".") {
            PathBuf::from(name)
        } else {
            directory.join(name)
        };
        let file_type = entry
            .file_type()
            .map_err(|error| catalog_scan_error(&path, error))?;
        if file_type.is_dir() {
            visit_note_subdirectory(root, &path, strict, visit)?;
        } else if file_type.is_file() {
            visit(&path)?;
        }
    }

    Ok(())
}

fn visit_note_subdirectory(
    root: &Dir,
    path: &Path,
    strict: bool,
    visit: &mut impl FnMut(&Path) -> io::Result<()>,
) -> io::Result<()> {
    match visit_notes(root, path, strict, visit) {
        Err(error)
            if !strict
                && matches!(
                    error.kind(),
                    io::ErrorKind::PermissionDenied | io::ErrorKind::NotFound
                ) =>
        {
            Ok(())
        }
        result => result,
    }
}

fn catalog_entry(root: &Dir, relative: &Path) -> Option<NoteEntry> {
    let path = NotePath(relative.to_str()?.to_owned());
    if !path.is_valid() {
        return None;
    }
    let source = read_markdown(root, &path)
        .ok()
        .and_then(|bytes| String::from_utf8(bytes).ok())
        .map(|source| {
            source
                .strip_prefix('\u{feff}')
                .unwrap_or(&source)
                .replace("\r\n", "\n")
                .replace('\r', "\n")
        });
    Some(NoteEntry::from_markdown(path, source.as_deref()))
}

fn leading_heading(body: &str) -> Option<String> {
    let mut parser = Parser::new(body);
    while let Some(event) = parser.next() {
        match event {
            Event::Start(Tag::HtmlBlock) => {
                skip_comment_block(&mut parser)?;
            }
            Event::Start(Tag::Heading { .. }) => return heading_text(parser),
            _ => return None,
        }
    }

    None
}

fn skip_comment_block(parser: &mut Parser<'_>) -> Option<()> {
    let Event::Html(html) = parser.next()? else {
        return None;
    };
    if !html.trim_start().starts_with("<!--") {
        return None;
    }
    // Keep consuming the block before looking for the heading.
    parser.find(|event| matches!(event, Event::End(TagEnd::HtmlBlock)));
    Some(())
}

fn heading_text(parser: Parser<'_>) -> Option<String> {
    let mut title = String::new();
    for event in parser {
        match event {
            Event::End(TagEnd::Heading(_)) => break,
            Event::Text(text) | Event::Code(text) | Event::InlineHtml(text) => {
                title.push_str(&text)
            }
            Event::SoftBreak | Event::HardBreak => title.push(' '),
            _ => {}
        }
    }
    let title = title.trim();
    (!title.is_empty()).then(|| title.to_owned())
}

struct CatalogFrontmatter<'a> {
    body: &'a str,
    yaml_header: Option<&'a str>,
}

// Match the editor's leading frontmatter rules, including blank lines after the opener.
fn read_catalog_properties(markdown: &str) -> Option<CatalogFrontmatter<'_>> {
    let (opening, content) = frontmatter_opening(markdown)?;
    let yaml = match opening {
        "---" => true,
        "+++" => false,
        _ => return None,
    };

    let (header, body) = frontmatter_parts(content, opening, yaml)?;
    Some(CatalogFrontmatter {
        body,
        yaml_header: yaml.then_some(header),
    })
}

fn frontmatter_parts<'a>(
    content: &'a str,
    opening: &str,
    yaml: bool,
) -> Option<(&'a str, &'a str)> {
    let mut offset = 0;
    for line in content.split_inclusive('\n') {
        let marker = line.trim_end_matches([' ', '\n']);
        let yaml_end = yaml && marker == "...";
        if marker == opening || yaml_end {
            let first_property = content[..offset]
                .lines()
                .map(str::trim)
                .find(|line| !line.is_empty() && !line.starts_with('#'));
            return first_property
                .filter(|property| starts_with_metadata_property(property, yaml))
                .map(|_| (&content[..offset], &content[offset + line.len()..]));
        }
        offset += line.len();
    }
    None
}

fn frontmatter_opening(mut remaining: &str) -> Option<(&str, &str)> {
    while let Some((line, next)) = remaining.split_once('\n') {
        let line = line.trim_end_matches([' ', '\t']);
        if !line.is_empty() {
            return Some((line, next));
        }
        remaining = next;
    }
    None
}

fn starts_with_metadata_property(line: &str, yaml: bool) -> bool {
    if yaml {
        line.match_indices(':')
            .find(|(index, _)| matches!(line.as_bytes().get(index + 1), None | Some(b' ' | b'\t')))
            .is_some_and(|(index, _)| index > 0)
    } else {
        line.find('=').is_some_and(|index| index > 0)
            || (line.starts_with('[') && line.ends_with(']'))
    }
}

fn read_markdown(root: &Dir, path: &NotePath) -> io::Result<Vec<u8>> {
    open_markdown(root, Path::new(&path.0)).map(|(_, bytes)| bytes)
}

fn open_markdown(root: &Dir, path: &Path) -> io::Result<(File, Vec<u8>)> {
    // All operations resolve relative to the open directory capability.
    if !root.metadata(path)?.is_file() {
        return Err(io::Error::other("Expected a regular Markdown file"));
    }

    let mut file = root.open(path)?;
    if !file.metadata()?.is_file() {
        return Err(io::Error::other("Expected a regular Markdown file"));
    }

    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)?;
    Ok((file, bytes))
}

pub fn read_note(
    store: &WorkspaceStore,
    workspace: WorkspaceHandle,
    path: NotePath,
) -> Result<Snapshot, WorkspaceError> {
    if !path.is_valid() {
        return Err(WorkspaceError::invalid_request());
    }

    let active = store.active()?;
    let active = active
        .as_ref()
        .filter(|active| active.handle == workspace)
        .ok_or_else(WorkspaceError::invalid_request)?;
    active.read_snapshot(path)
}

pub fn open_draft(
    store: &WorkspaceStore,
    workspace: WorkspaceHandle,
    path: NotePath,
) -> Result<DraftOpen, WorkspaceError> {
    if !path.is_valid() {
        return Err(WorkspaceError::invalid_request());
    }

    let mut active = store.active()?;
    let active = active
        .as_mut()
        .filter(|active| active.handle == workspace)
        .ok_or_else(WorkspaceError::invalid_request)?;
    let bytes = read_markdown(&active.root, &path).ok();
    if let Some(conflict) = recovery::review_recovery(store, active, &path, bytes.as_deref())? {
        return Ok(DraftOpen::NeedsReview { conflict });
    }

    let bytes = bytes.ok_or_else(WorkspaceError::note_unavailable)?;
    let revision = Revision::of(&bytes);
    let source = active.current_source(&path, &revision, &bytes)?;
    active.remember_source(&path, source.clone(), revision.clone());
    Ok(DraftOpen::Ready {
        snapshot: source.into_snapshot(path, revision),
    })
}

fn normalize_line_endings(source: &str) -> (String, Vec<LineEnding>) {
    let source = source.strip_prefix('\u{feff}').unwrap_or(source);
    let mut normalized = String::with_capacity(source.len());
    let mut line_endings = Vec::new();
    let mut chars = source.chars().peekable();
    while let Some(character) = chars.next() {
        match character {
            '\r' => {
                let ending = if chars.next_if_eq(&'\n').is_some() {
                    LineEnding::Crlf
                } else {
                    LineEnding::Cr
                };
                normalized.push('\n');
                line_endings.push(ending);
            }
            '\n' => {
                normalized.push('\n');
                line_endings.push(LineEnding::Lf);
            }
            other => normalized.push(other),
        }
    }

    (normalized, line_endings)
}
