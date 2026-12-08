use std::{io::Write, path::Path};

use cap_std::fs::{Dir, File, OpenOptions, OpenOptionsExt, Permissions};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{
    ActiveWorkspace, LineEnding, NotePath, Revision, Snapshot, WorkspaceError, WorkspaceHandle,
    normalize_line_endings, open_markdown,
};

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RangeEdit {
    pub(super) from_utf16: u32,
    pub(super) to_utf16: u32,
    pub(super) insert_lf: String,
    pub(super) line_endings: Vec<LineEnding>,
}

impl RangeEdit {
    fn validate_insertion(&self) -> Result<(), WorkspaceError> {
        let line_breaks = self.insert_lf.bytes().filter(|byte| *byte == b'\n').count();
        if self.insert_lf.contains('\r') || line_breaks != self.line_endings.len() {
            return Err(WorkspaceError::invalid_request());
        }
        Ok(())
    }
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

#[derive(Clone, Deserialize, PartialEq, Eq, Serialize)]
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

    pub(super) fn to_bytes(&self) -> Vec<u8> {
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

    pub(super) fn into_snapshot(self, path: NotePath, revision: Revision) -> Snapshot {
        Snapshot {
            path,
            revision,
            markdown_lf: self.markdown_lf,
            line_endings: self.line_endings,
        }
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

pub(super) fn range_text<'a>(source: &'a str, edit: &RangeEdit) -> Result<&'a str, WorkspaceError> {
    let mut cursor = Offset::default();
    advance(&mut cursor, source, edit.from_utf16)?;
    let start = cursor.byte;
    advance(&mut cursor, source, edit.to_utf16)?;
    Ok(&source[start..cursor.byte])
}

pub(super) fn materialize_draft(
    mut source: Source,
    steps: &[EditStep],
) -> Result<Source, WorkspaceError> {
    for step in steps {
        apply_edit_step(&mut source, step)?;
    }
    Ok(source)
}

pub(super) fn rewrite_source(
    source: Source,
    changes: &[RangeEdit],
) -> Result<(Source, Vec<RangeEdit>), WorkspaceError> {
    let rewritten = materialize_draft(
        source.clone(),
        &[EditStep {
            changes: changes.to_vec(),
        }],
    )?;
    let mut inverse: Vec<RangeEdit> = Vec::with_capacity(changes.len());
    let mut cursor = Offset::default();
    let mut rewritten_end = 0u32;

    for change in changes {
        let unchanged = change.from_utf16 - cursor.utf16 as u32;
        rewritten_end = rewritten_end
            .checked_add(unchanged)
            .ok_or_else(WorkspaceError::invalid_request)?;
        advance(&mut cursor, &source.markdown_lf, change.from_utf16)?;
        let start = cursor;
        advance(&mut cursor, &source.markdown_lf, change.to_utf16)?;

        let insert_len = u32::try_from(change.insert_lf.encode_utf16().count())
            .map_err(|_| WorkspaceError::invalid_request())?;
        let from_utf16 = rewritten_end;
        rewritten_end = rewritten_end
            .checked_add(insert_len)
            .ok_or_else(WorkspaceError::invalid_request)?;
        let original = &source.markdown_lf[start.byte..cursor.byte];
        let endings = &source.line_endings[start.ending..cursor.ending];

        if let Some(previous) = inverse
            .last_mut()
            .filter(|previous| previous.to_utf16 == from_utf16)
        {
            previous.to_utf16 = rewritten_end;
            previous.insert_lf.push_str(original);
            previous.line_endings.extend_from_slice(endings);
        } else {
            inverse.push(RangeEdit {
                from_utf16,
                to_utf16: rewritten_end,
                insert_lf: original.into(),
                line_endings: endings.to_vec(),
            });
        }
    }

    canonicalize_rewrite(rewritten, inverse)
}

fn canonicalize_rewrite(
    rewritten: Source,
    mut inverse: Vec<RangeEdit>,
) -> Result<(Source, Vec<RangeEdit>), WorkspaceError> {
    if !rewritten.bom && rewritten.markdown_lf.starts_with('\u{feff}') {
        return Err(WorkspaceError::invalid_request());
    }
    let joins = joined_newlines(&rewritten);
    if joins.is_empty() {
        return Ok((rewritten, inverse));
    }

    for change in &mut inverse {
        // A CR followed immediately by an LF becomes one physical line ending.
        // Include that ending in any inverse patch whose boundary it straddles.
        if joins.binary_search(&change.from_utf16).is_ok() {
            change.from_utf16 -= 1;
            change.insert_lf.insert(0, '\n');
            change.line_endings.insert(0, LineEnding::Cr);
        }
        if joins.binary_search(&change.to_utf16).is_ok() {
            change.to_utf16 = change
                .to_utf16
                .checked_add(1)
                .ok_or_else(WorkspaceError::invalid_request)?;
            change.insert_lf.push('\n');
            change.line_endings.push(LineEnding::Lf);
        }

        change.from_utf16 -= joins.partition_point(|&join| join < change.from_utf16) as u32;
        change.to_utf16 -= joins.partition_point(|&join| join < change.to_utf16) as u32;
    }

    Ok((Source::from_bytes(&rewritten.to_bytes())?, inverse))
}

fn joined_newlines(source: &Source) -> Vec<u32> {
    let mut previous = None;
    let mut offset = 0usize;
    let mut joins = Vec::new();

    for (line, &ending) in source.markdown_lf.split('\n').zip(&source.line_endings) {
        if let ("", Some(LineEnding::Cr), LineEnding::Lf, Ok(position)) =
            (line, previous, ending, u32::try_from(offset))
        {
            joins.push(position);
        }
        previous = Some(ending);
        offset += line.encode_utf16().count() + 1;
    }

    joins
}

fn apply_edit_step(source: &mut Source, step: &EditStep) -> Result<(), WorkspaceError> {
    if step.changes.is_empty() {
        return Err(WorkspaceError::invalid_request());
    }
    let mut markdown_lf = String::with_capacity(source.markdown_lf.len());
    let mut line_endings = Vec::with_capacity(source.line_endings.len());
    let mut cursor = Offset::default();
    for change in &step.changes {
        change.validate_insertion()?;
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
    Ok(())
}

pub(super) fn write_failed() -> WorkspaceError {
    WorkspaceError::WriteFailed {
        message: "Prep Vibe couldn’t save this note. Your edits are still open.",
    }
}

pub(super) fn sync_directory(directory: &Dir) -> Result<(), WorkspaceError> {
    directory
        .open(".")
        .and_then(|file| file.sync_all())
        .map_err(|_| write_failed())
}

pub(super) fn current_note(
    directory: &Dir,
    name: &Path,
) -> Result<(Permissions, Vec<u8>), WorkspaceError> {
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

pub(super) fn replace_note(
    directory: &Dir,
    name: &Path,
    expected: Option<(&[u8], Permissions)>,
    bytes: &[u8],
) -> Result<ReplaceNote, WorkspaceError> {
    let temporary = format!(".prep-vibe-{}.tmp", Uuid::new_v4());
    let mut options = OpenOptions::new();
    options.write(true).create_new(true).mode(0o600);
    let file = directory
        .open_with(&temporary, &options)
        .map_err(|_| write_failed())?;

    let (base, permissions) = expected.unzip();
    let result = write_replacement(&file, bytes, permissions)
        .and_then(|()| publish_replacement(directory, Path::new(&temporary), name, base));
    let _ = directory.remove_file(&temporary);
    result
}

pub(super) fn write_replacement(
    mut file: &File,
    bytes: &[u8],
    permissions: Option<Permissions>,
) -> Result<(), WorkspaceError> {
    file.write_all(bytes).map_err(|_| write_failed())?;
    if let Some(permissions) = permissions {
        file.set_permissions(permissions)
            .map_err(|_| write_failed())?;
    }
    file.sync_all().map_err(|_| write_failed())
}

fn publish_replacement(
    directory: &Dir,
    temporary: &Path,
    name: &Path,
    base: Option<&[u8]>,
) -> Result<ReplaceNote, WorkspaceError> {
    let Some(base) = base else {
        return match directory.hard_link(temporary, directory, name) {
            Ok(()) => Ok(ReplaceNote::Written),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                Ok(ReplaceNote::Changed(current_note(directory, name)?.1))
            }
            Err(_) => Err(write_failed()),
        };
    };

    // Check again after preparing the replacement, before overwriting the note.
    let (_, current) = current_note(directory, name)?;
    if current != base {
        return Ok(ReplaceNote::Changed(current));
    }
    directory
        .rename(temporary, directory, name)
        .map_err(|_| write_failed())?;
    Ok(ReplaceNote::Written)
}

pub(super) enum ReplaceNote {
    Written,
    Changed(Vec<u8>),
}

pub(super) fn note_directory(
    root: &Dir,
    path: &NotePath,
) -> Result<(Dir, std::path::PathBuf), WorkspaceError> {
    let path = Path::new(&path.0);
    let name = path
        .file_name()
        .ok_or_else(WorkspaceError::invalid_request)?;
    let parent = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let directory = root
        .open_dir(parent)
        .map_err(|_| WorkspaceError::note_unavailable())?;
    Ok((directory, name.into()))
}

impl DraftChanges {
    pub(super) fn materialize(
        &self,
        active: &ActiveWorkspace,
        disk: Option<&[u8]>,
    ) -> Result<Source, WorkspaceError> {
        if self.steps.is_empty() {
            return Err(WorkspaceError::invalid_request());
        }
        self.materialize_for_create(active, disk)
    }

    pub(super) fn materialize_for_create(
        &self,
        active: &ActiveWorkspace,
        disk: Option<&[u8]>,
    ) -> Result<Source, WorkspaceError> {
        if !self.path.is_valid() || !self.base.is_valid() {
            return Err(WorkspaceError::invalid_request());
        }
        let source = match active.source_at(&self.path, &self.base) {
            Some(known) => known.clone(),
            None => {
                let base = disk
                    .filter(|bytes| Revision::of(bytes) == self.base)
                    .ok_or_else(WorkspaceError::invalid_request)?;
                Source::from_bytes(base)?
            }
        };
        materialize_draft(source, &self.steps)
    }
}
