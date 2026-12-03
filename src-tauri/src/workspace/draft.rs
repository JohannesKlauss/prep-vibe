use std::{io::Write, path::Path};

use cap_std::fs::{Dir, OpenOptions, OpenOptionsExt, Permissions};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{
    ErrorKind, LineEnding, NotePath, Revision, WorkspaceError, WorkspaceHandle, WorkspaceStore,
    normalize_line_endings, open_markdown,
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RangeEdit {
    pub(super) from_utf16: u32,
    pub(super) to_utf16: u32,
    pub(super) insert_lf: String,
    pub(super) line_endings: Vec<LineEnding>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EditStep {
    pub(super) changes: Vec<RangeEdit>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DraftChanges {
    pub(super) workspace: WorkspaceHandle,
    pub(super) path: NotePath,
    pub(super) base: Revision,
    pub(super) steps: Vec<EditStep>,
}

#[derive(Debug, Serialize)]
pub struct SaveReceipt {
    pub(super) revision: Revision,
}

#[derive(Clone, PartialEq, Eq)]
pub(super) struct Source {
    pub(super) markdown_lf: String,
    pub(super) line_endings: Vec<LineEnding>,
    bom: bool,
}

impl Source {
    pub(super) fn from_bytes(bytes: &[u8]) -> Result<Self, WorkspaceError> {
        let raw = std::str::from_utf8(bytes).map_err(|_| WorkspaceError::note_unavailable())?;
        let (markdown_lf, line_endings) = normalize_line_endings(raw);
        Ok(Self {
            markdown_lf,
            line_endings,
            bom: raw.starts_with('\u{feff}'),
        })
    }

    fn to_bytes(&self) -> Vec<u8> {
        let mut bytes = Vec::with_capacity(self.markdown_lf.len());
        if self.bom {
            bytes.extend_from_slice("\u{feff}".as_bytes());
        }
        let mut lines = self.markdown_lf.split('\n');
        for ending in &self.line_endings {
            bytes.extend_from_slice(lines.next().expect("line ending has a line").as_bytes());
            bytes.extend_from_slice(match ending {
                LineEnding::Lf => b"\n",
                LineEnding::Crlf => b"\r\n",
                LineEnding::Cr => b"\r",
            });
        }
        bytes.extend_from_slice(lines.next().expect("source has a final line").as_bytes());
        bytes
    }
}

#[derive(Default, Clone, Copy)]
struct Offset {
    utf16: usize,
    byte: usize,
    ending: usize,
}

fn advance(cursor: &mut Offset, source: &str, target: u32) -> Result<(), WorkspaceError> {
    let target = target as usize;
    while cursor.utf16 < target {
        let character = source[cursor.byte..]
            .chars()
            .next()
            .ok_or_else(WorkspaceError::invalid_request)?;
        cursor.utf16 += character.len_utf16();
        cursor.byte += character.len_utf8();
        cursor.ending += usize::from(character == '\n');
    }
    if cursor.utf16 != target {
        return Err(WorkspaceError::invalid_request());
    }
    Ok(())
}

fn materialize_draft(mut source: Source, steps: &[EditStep]) -> Result<Source, WorkspaceError> {
    for step in steps {
        if step.changes.is_empty() {
            return Err(WorkspaceError::invalid_request());
        }
        let mut markdown_lf = String::with_capacity(source.markdown_lf.len());
        let mut line_endings = Vec::with_capacity(source.line_endings.len());
        let mut cursor = Offset::default();
        for change in &step.changes {
            if change.insert_lf.contains('\r')
                || change
                    .insert_lf
                    .bytes()
                    .filter(|byte| *byte == b'\n')
                    .count()
                    != change.line_endings.len()
            {
                return Err(WorkspaceError::invalid_request());
            }
            let previous = cursor;
            advance(&mut cursor, &source.markdown_lf, change.from_utf16)?;
            markdown_lf.push_str(&source.markdown_lf[previous.byte..cursor.byte]);
            line_endings.extend_from_slice(&source.line_endings[previous.ending..cursor.ending]);
            markdown_lf.push_str(&change.insert_lf);
            line_endings.extend_from_slice(&change.line_endings);
            advance(&mut cursor, &source.markdown_lf, change.to_utf16)?;
        }
        markdown_lf.push_str(&source.markdown_lf[cursor.byte..]);
        line_endings.extend_from_slice(&source.line_endings[cursor.ending..]);
        source.markdown_lf = markdown_lf;
        source.line_endings = line_endings;
    }
    Ok(source)
}

fn write_failed() -> WorkspaceError {
    WorkspaceError {
        kind: ErrorKind::WriteFailed,
        message: "Prep Vibe couldn’t save this note. Your edits are still open.",
    }
}

fn revision_mismatch() -> WorkspaceError {
    WorkspaceError {
        kind: ErrorKind::RevisionMismatch,
        message: "This note changed on disk. Your edits are still open.",
    }
}

fn current_note(directory: &Dir, name: &Path) -> Result<(Permissions, Vec<u8>), WorkspaceError> {
    if !directory
        .symlink_metadata(name)
        .is_ok_and(|metadata| metadata.is_file())
    {
        return Err(WorkspaceError::note_unavailable());
    }
    let (note, bytes) =
        open_markdown(directory, name).map_err(|_| WorkspaceError::note_unavailable())?;
    let permissions = note.metadata().map_err(|_| write_failed())?.permissions();
    Ok((permissions, bytes))
}

fn replace_note(
    directory: &Dir,
    name: &Path,
    base: &[u8],
    bytes: &[u8],
    permissions: Permissions,
) -> Result<(), WorkspaceError> {
    let temporary = format!(".prep-vibe-{}.tmp", Uuid::new_v4());
    let mut options = OpenOptions::new();
    options.write(true).create_new(true).mode(0o600);
    let mut file = directory
        .open_with(&temporary, &options)
        .map_err(|_| write_failed())?;

    let result = (|| {
        file.write_all(bytes).map_err(|_| write_failed())?;
        file.set_permissions(permissions)
            .map_err(|_| write_failed())?;
        file.sync_all().map_err(|_| write_failed())?;

        // Check again after preparing the replacement, before overwriting the note.
        if current_note(directory, name)?.1 != base {
            return Err(revision_mismatch());
        }
        directory
            .rename(&temporary, directory, name)
            .map_err(|_| write_failed())
    })();

    if result.is_err() {
        let _ = directory.remove_file(&temporary);
    }
    result
}

pub fn save_draft(
    store: &WorkspaceStore,
    draft: DraftChanges,
) -> Result<SaveReceipt, WorkspaceError> {
    if !draft.path.is_valid() || !draft.base.is_valid() || draft.steps.is_empty() {
        return Err(WorkspaceError::invalid_request());
    }

    let mut active = store.active()?;
    let active = active
        .as_mut()
        .filter(|active| active.handle == draft.workspace)
        .ok_or_else(WorkspaceError::invalid_request)?;
    let path = Path::new(&draft.path.0);
    let name = Path::new(
        path.file_name()
            .ok_or_else(WorkspaceError::invalid_request)?,
    );
    let parent = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let directory = active
        .root
        .open_dir(parent)
        .map_err(|_| WorkspaceError::note_unavailable())?;
    let (permissions, base) = current_note(&directory, name)?;
    if Revision::of(&base) != draft.base {
        return Err(revision_mismatch());
    }

    let source = match active.source_layouts.get(&draft.path) {
        Some((revision, source)) if *revision == draft.base => source.clone(),
        _ => Source::from_bytes(&base)?,
    };
    let source = materialize_draft(source, &draft.steps)?;
    let bytes = source.to_bytes();
    if bytes != base {
        replace_note(&directory, name, &base, &bytes, permissions)?;
    }

    let revision = Revision::of(&bytes);
    // A standalone CR can become adjacent to an LF after an edit. The bytes
    // are identical to a CRLF, so remember this live editor's boundary for its next batch.
    if Source::from_bytes(&bytes)? == source {
        active.source_layouts.remove(&draft.path);
    } else {
        active
            .source_layouts
            .insert(draft.path, (revision.clone(), source));
    }
    Ok(SaveReceipt { revision })
}
