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
use pulldown_cmark::{Event, MetadataBlockKind, Options, Parser, Tag, TagEnd};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

mod draft;
pub use draft::{DraftChanges, SaveReceipt, save_draft};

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
            && Path::new(&self.0)
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
    }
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
        let mut digest = String::with_capacity(64);
        for byte in Sha256::digest(bytes) {
            write!(&mut digest, "{byte:02x}").expect("writing to a string cannot fail");
        }
        Self(digest)
    }

    fn is_valid(&self) -> bool {
        self.0.len() == 64
            && self
                .0
                .bytes()
                .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
    }
}

#[derive(Debug, Eq, PartialEq, Serialize)]
pub struct NoteEntry {
    path: NotePath,
    title: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Campaign {
    workspace: WorkspaceHandle,
    notes: Vec<NoteEntry>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum LineEnding {
    Lf,
    Crlf,
    Cr,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    path: NotePath,
    revision: Revision,
    markdown_lf: String,
    line_endings: Vec<LineEnding>,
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

#[derive(Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
enum ErrorKind {
    FolderUnavailable,
    NoteUnavailable,
    InvalidRequest,
    RecoveryNeeded,
    RevisionMismatch,
    WriteFailed,
}

#[derive(Debug, Serialize)]
pub struct WorkspaceError {
    kind: ErrorKind,
    message: &'static str,
}

impl WorkspaceError {
    pub fn folder_unavailable() -> Self {
        Self {
            kind: ErrorKind::FolderUnavailable,
            message: "Prep Vibe couldn’t open that campaign folder. Choose a folder you can access.",
        }
    }

    fn note_unavailable() -> Self {
        Self {
            kind: ErrorKind::NoteUnavailable,
            message: "Prep Vibe couldn’t read that note. It may have moved or become inaccessible.",
        }
    }

    fn invalid_request() -> Self {
        Self {
            kind: ErrorKind::InvalidRequest,
            message: "Prep Vibe received an invalid note request.",
        }
    }

    pub fn recovery_needed() -> Self {
        Self {
            kind: ErrorKind::RecoveryNeeded,
            message: "Prep Vibe couldn’t access its saved campaign state.",
        }
    }
}

struct ActiveWorkspace {
    handle: WorkspaceHandle,
    root: Dir,
    source_layouts: HashMap<NotePath, (Revision, draft::Source)>,
}

impl ActiveWorkspace {
    fn source_at(
        &self,
        path: &NotePath,
        revision: &Revision,
        bytes: &[u8],
    ) -> Result<draft::Source, WorkspaceError> {
        match self.source_layouts.get(path) {
            Some((saved, source)) if saved == revision => Ok(source.clone()),
            _ => draft::Source::from_bytes(bytes),
        }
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
    let (new_workspace, campaign) = load_campaign(&root)?;
    *active = Some(new_workspace);
    Ok(Some(campaign))
}

pub fn open_campaign(store: &WorkspaceStore, root: PathBuf) -> Result<Campaign, WorkspaceError> {
    let mut active = store.active()?;
    let (new_workspace, campaign) = load_campaign(&root)?;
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

    *active = Some(new_workspace);
    Ok(campaign)
}

fn load_campaign(root: &Path) -> Result<(ActiveWorkspace, Campaign), WorkspaceError> {
    if !root.is_absolute() {
        return Err(WorkspaceError::folder_unavailable());
    }

    let root = Dir::open_ambient_dir(root, ambient_authority())
        .map_err(|_| WorkspaceError::folder_unavailable())?;
    let mut notes = Vec::new();
    scan_notes(&root, Path::new("."), &mut notes)
        .map_err(|_| WorkspaceError::folder_unavailable())?;
    notes.sort_by(|left, right| left.path.0.cmp(&right.path.0));

    let handle = WorkspaceHandle::new();
    let campaign = Campaign {
        workspace: handle.clone(),
        notes,
    };

    Ok((
        ActiveWorkspace {
            handle,
            root,
            source_layouts: HashMap::new(),
        },
        campaign,
    ))
}

fn scan_notes(root: &Dir, directory: &Path, notes: &mut Vec<NoteEntry>) -> io::Result<()> {
    for entry in root.read_dir(directory)? {
        let entry = entry?;
        let name = entry.file_name();
        let Some(name) = name.to_str().filter(|name| !name.starts_with('.')) else {
            continue;
        };
        let path = if directory == Path::new(".") {
            PathBuf::from(name)
        } else {
            directory.join(name)
        };
        let file_type = entry.file_type()?;
        if file_type.is_dir() {
            match scan_notes(root, &path, notes) {
                Ok(()) => {}
                Err(error)
                    if matches!(
                        error.kind(),
                        io::ErrorKind::PermissionDenied | io::ErrorKind::NotFound
                    ) => {}
                Err(error) => return Err(error),
            }
        } else if file_type.is_file()
            && let Some(relative) = path.to_str()
        {
            let path = NotePath(relative.to_owned());
            if !path.is_valid() {
                continue;
            }

            let fallback = name.split_at(name.len() - 3).0;
            let title = read_markdown(root, &path)
                .ok()
                .and_then(|bytes| std::str::from_utf8(&bytes).ok().and_then(leading_heading))
                .unwrap_or_else(|| fallback.to_owned());
            notes.push(NoteEntry { path, title });
        }
    }

    Ok(())
}

fn leading_heading(source: &str) -> Option<String> {
    let source = source.strip_prefix('\u{feff}').unwrap_or(source);
    let source = source.replace("\r\n", "\n").replace('\r', "\n");
    let mut options = Options::ENABLE_YAML_STYLE_METADATA_BLOCKS;
    options.insert(Options::ENABLE_PLUSES_DELIMITED_METADATA_BLOCKS);
    let mut parser = Parser::new_ext(&source, options);
    let mut allows_metadata = true;
    while let Some(event) = parser.next() {
        match event {
            Event::Start(Tag::MetadataBlock(kind)) if allows_metadata => {
                let mut has_properties = None;
                for event in parser.by_ref() {
                    match event {
                        Event::End(TagEnd::MetadataBlock(_)) => break,
                        Event::Text(text) if has_properties.is_none() => {
                            has_properties = text
                                .lines()
                                .map(str::trim)
                                .find(|line| !line.is_empty() && !line.starts_with('#'))
                                .map(|line| starts_with_metadata_property(line, kind));
                        }
                        _ => {}
                    }
                }
                if has_properties != Some(true) {
                    return None;
                }
                allows_metadata = false;
            }
            Event::Start(Tag::HtmlBlock) => {
                allows_metadata = false;
                if !matches!(parser.next(), Some(Event::Html(html)) if html.trim_start().starts_with("<!--"))
                {
                    return None;
                }
                for event in parser.by_ref() {
                    if matches!(event, Event::End(TagEnd::HtmlBlock)) {
                        break;
                    }
                }
            }
            Event::Start(Tag::Heading { .. }) => {
                let mut title = String::new();
                for event in parser.by_ref() {
                    match event {
                        Event::End(TagEnd::Heading(_)) => break,
                        Event::Text(text) | Event::Code(text) | Event::InlineHtml(text) => {
                            title.push_str(&text);
                        }
                        Event::SoftBreak | Event::HardBreak => title.push(' '),
                        _ => {}
                    }
                }
                let title = title.trim();
                return (!title.is_empty()).then(|| title.to_owned());
            }
            _ => return None,
        }
    }

    None
}

// Keep this recognition rule in sync with frontmatterEnd in the Markdown document.
fn starts_with_metadata_property(line: &str, kind: MetadataBlockKind) -> bool {
    match kind {
        MetadataBlockKind::YamlStyle => line
            .match_indices(':')
            .find(|(index, _)| matches!(line.as_bytes().get(index + 1), None | Some(b' ' | b'\t')))
            .is_some_and(|(index, _)| index > 0),
        MetadataBlockKind::PlusesStyle => {
            line.find('=').is_some_and(|index| index > 0)
                || (line.starts_with('[') && line.ends_with(']'))
        }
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
    let bytes =
        read_markdown(&active.root, &path).map_err(|_| WorkspaceError::note_unavailable())?;
    let revision = Revision::of(&bytes);
    let source = active.source_at(&path, &revision, &bytes)?;

    Ok(Snapshot {
        path,
        revision,
        markdown_lf: source.markdown_lf,
        line_endings: source.line_endings,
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
