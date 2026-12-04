use std::{io::Write, path::Path};

use cap_std::fs::{Dir, OpenOptions, OpenOptionsExt, Permissions};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{
    ActiveWorkspace, LineEnding, NotePath, Revision, Snapshot, WorkspaceError, WorkspaceHandle,
    WorkspaceStore, normalize_line_endings, open_markdown, recovery,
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
    #[serde(skip_serializing_if = "Option::is_none", rename = "recoveryWarning")]
    recovery_warning: Option<&'static str>,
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
    let mut file = directory
        .open_with(&temporary, &options)
        .map_err(|_| write_failed())?;

    let result = (|| {
        file.write_all(bytes).map_err(|_| write_failed())?;
        if let Some((_, permissions)) = &expected {
            file.set_permissions(permissions.clone())
                .map_err(|_| write_failed())?;
        }
        file.sync_all().map_err(|_| write_failed())?;

        if let Some((base, _)) = expected {
            // Check again after preparing the replacement, before overwriting the note.
            let (_, current) = current_note(directory, name)?;
            if current != base {
                return Ok(ReplaceNote::Changed(current));
            }
            directory
                .rename(&temporary, directory, name)
                .map_err(|_| write_failed())?;
        } else {
            match directory.hard_link(&temporary, directory, name) {
                Ok(()) => (),
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                    return Ok(ReplaceNote::Changed(current_note(directory, name)?.1));
                }
                Err(_) => return Err(write_failed()),
            }
        }
        Ok(ReplaceNote::Written)
    })();

    let _ = directory.remove_file(&temporary);
    result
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
        if !self.path.is_valid() || !self.base.is_valid() || self.steps.is_empty() {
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

pub fn save_draft(
    store: &WorkspaceStore,
    draft: DraftChanges,
) -> Result<SaveReceipt, WorkspaceError> {
    if !draft.path.is_valid() {
        return Err(WorkspaceError::invalid_request());
    }
    let mut active = store.active()?;
    let active = active
        .as_mut()
        .filter(|active| active.handle == draft.workspace)
        .ok_or_else(WorkspaceError::invalid_request)?;
    let (directory, name) = note_directory(&active.root, &draft.path)?;
    let (permissions, disk) = current_note(&directory, &name)?;
    let source = draft.materialize(active, Some(&disk))?;
    let bytes = source.to_bytes();
    if Revision::of(&disk) != draft.base || active.conflicts.contains_key(&draft.path) {
        return Err(WorkspaceError::conflict(
            active.review(draft.path, &disk, source),
        ));
    }

    let recovery = recovery::RecoveryCommit::prepare(store, active, &draft.path, &bytes)?;
    if bytes != disk
        && let ReplaceNote::Changed(external) =
            replace_note(&directory, &name, Some((&disk, permissions)), &bytes)?
    {
        return Err(WorkspaceError::conflict(
            active.review(draft.path, &external, source),
        ));
    }

    let revision = Revision::of(&bytes);
    active.acknowledge(&draft.path, source, revision.clone());
    let recovery_warning = recovery.and_then(recovery::RecoveryCommit::finish);
    Ok(SaveReceipt {
        revision,
        recovery_warning,
    })
}
