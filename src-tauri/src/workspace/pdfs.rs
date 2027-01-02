use std::{
    io::Read,
    path::{Path, PathBuf},
};

use cap_std::fs::MetadataExt as _;
#[cfg(test)]
use cap_std::{ambient_authority, fs::Dir};
use serde::{Deserialize, Serialize};

use super::{ActiveWorkspace, WorkspaceHandle, WorkspaceStore, deletion, draft::sync_directory};

mod files;

pub const MAX_PDF_BYTES: usize = 128 * 1024 * 1024;

#[derive(Clone, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(try_from = "String")]
pub struct PdfFilename(String);

fn is_visible_basename(name: &str) -> bool {
    !name.starts_with('.')
        && !name
            .chars()
            .any(|c| matches!(c, '/' | '\\' | ':') || c.is_control())
}

impl TryFrom<String> for PdfFilename {
    type Error = &'static str;

    fn try_from(name: String) -> Result<Self, Self::Error> {
        let is_pdf = name.rsplit_once('.').is_some_and(|(stem, suffix)| {
            !stem
                .trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
                .is_empty()
                && suffix.eq_ignore_ascii_case("pdf")
        });
        if !is_pdf || !is_visible_basename(&name) {
            return Err("Choose one visible PDF filename.");
        }
        Ok(Self(name))
    }
}

impl AsRef<str> for PdfFilename {
    fn as_ref(&self) -> &str {
        &self.0
    }
}

#[derive(Debug, Eq, PartialEq, Serialize)]
pub struct PdfEntry {
    name: PdfFilename,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PdfTarget {
    workspace: WorkspaceHandle,
    name: PdfFilename,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct PdfMove {
    from: PdfFilename,
    to: PdfFilename,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PdfRename {
    workspace: WorkspaceHandle,
    r#move: PdfMove,
}

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename = "imported")]
pub struct PdfImported {
    workspace: WorkspaceHandle,
    name: PdfFilename,
}

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename = "renamed")]
pub struct PdfRenamed {
    workspace: WorkspaceHandle,
    r#move: PdfMove,
}

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename = "deleted")]
pub struct PdfDeleted {
    workspace: WorkspaceHandle,
    name: PdfFilename,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(into = "PdfFailure")]
pub enum PdfError {
    InvalidRequest,
    StaleWorkspace,
    Unavailable,
    NameTaken(PdfFilename),
    InvalidPdf,
    TooLarge,
    CampaignDestination,
    ExportFailed(&'static str),
    ExportUnconfirmed,
    ReadFailed,
    WriteFailed,
    Unconfirmed,
}

#[derive(Serialize)]
struct PdfFailure {
    kind: &'static str,
    message: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<PdfFilename>,
}

impl From<PdfError> for PdfFailure {
    fn from(error: PdfError) -> Self {
        use PdfError::*;

        let (kind, message) = match &error {
            InvalidRequest => ("invalid-request", "That PDF request is invalid."),
            StaleWorkspace => (
                "stale-workspace",
                "The campaign changed before Prep Vibe could reach that PDF.",
            ),
            Unavailable => ("pdf-unavailable", "That PDF is no longer available."),
            NameTaken(_) => (
                "name-taken",
                "The campaign already has a file or folder with that name.",
            ),
            InvalidPdf => ("invalid-pdf", "Choose a readable PDF."),
            TooLarge => ("too-large", "That PDF is larger than 128 MiB."),
            CampaignDestination => (
                "campaign-destination",
                "Choose a different folder to save the PDF. The campaign folder is managed by the PDF library.",
            ),
            ExportFailed(message) => ("write-failed", *message),
            ExportUnconfirmed => (
                "unconfirmed",
                "The PDF may have been saved. Check the destination before trying again.",
            ),
            ReadFailed => ("read-failed", "Prep Vibe couldn’t read that PDF."),
            WriteFailed => ("write-failed", "Prep Vibe couldn’t change that PDF."),
            Unconfirmed => ("unconfirmed", "Prep Vibe couldn’t confirm the PDF change."),
        };
        let name = match error {
            NameTaken(name) => Some(name),
            _ => None,
        };
        Self {
            kind,
            message,
            name,
        }
    }
}

pub(super) use files::catalog;

fn active_workspace<'a>(
    active: &'a Option<ActiveWorkspace>,
    workspace: &WorkspaceHandle,
) -> Result<&'a ActiveWorkspace, PdfError> {
    active
        .as_ref()
        .filter(|active| active.handle == *workspace)
        .ok_or(PdfError::StaleWorkspace)
}

pub fn list_pdfs(
    store: &WorkspaceStore,
    workspace: WorkspaceHandle,
) -> Result<Vec<PdfEntry>, PdfError> {
    let active = store.active().map_err(|_| PdfError::ReadFailed)?;
    let workspace = active_workspace(&active, &workspace)?;
    catalog(&workspace.root).map_err(|_| PdfError::ReadFailed)
}

pub(crate) fn decode_pdf_filename(name: &str) -> Result<PdfFilename, PdfError> {
    let name = percent_encoding::percent_decode_str(name)
        .decode_utf8()
        .map_err(|_| PdfError::InvalidRequest)?;
    PdfFilename::try_from(name.into_owned()).map_err(|_| PdfError::InvalidRequest)
}

pub fn pdf_import_target(workspace: &str, name: &str) -> Result<PdfTarget, PdfError> {
    Ok(PdfTarget {
        workspace: WorkspaceHandle(workspace.to_owned()),
        name: decode_pdf_filename(name)?,
    })
}

pub(crate) fn validate_pdf_bytes(bytes: &[u8]) -> Result<(), PdfError> {
    if bytes.len() > MAX_PDF_BYTES {
        return Err(PdfError::TooLarge);
    }
    if !bytes[..bytes.len().min(1024)]
        .windows(5)
        .any(|part| part == b"%PDF-")
    {
        return Err(PdfError::InvalidPdf);
    }
    Ok(())
}

pub(crate) fn publish_export_pdf(
    store: &WorkspaceStore,
    destination: &Path,
    bytes: &[u8],
) -> Result<(), PdfError> {
    let (directory, name) =
        destination
            .parent()
            .zip(destination.file_name())
            .ok_or(PdfError::ExportFailed(
                "Choose a filename and folder for the PDF.",
            ))?;
    let parent = files::open_export_directory(directory).map_err(files::export_failure)?;
    let active = store.active().map_err(|_| {
        PdfError::ExportFailed(
            "Prep Vibe couldn’t check the campaign folder. Reopen the campaign and try again.",
        )
    })?;

    if let Some(workspace) = active.as_ref() {
        let root = workspace
            .root
            .dir_metadata()
            .map_err(files::export_failure)?;
        let selected = parent.dir_metadata().map_err(files::export_failure)?;

        if (root.dev(), root.ino()) == (selected.dev(), selected.ino()) {
            return Err(PdfError::CampaignDestination);
        }
    }

    files::publish_export(&parent, name, bytes)
}

pub fn import_pdf(
    store: &WorkspaceStore,
    target: PdfTarget,
    bytes: &[u8],
) -> Result<PdfImported, PdfError> {
    validate_pdf_bytes(bytes)?;
    let PdfTarget { workspace, name } = target;
    let active = store.active().map_err(|_| PdfError::WriteFailed)?;
    let root = &active_workspace(&active, &workspace)?.root;
    files::require_available(root, &name, None)?;
    files::publish(root, &name, bytes)?;
    let name = files::confirmed_destination(root, &name)?;
    Ok(PdfImported { workspace, name })
}

pub fn read_pdf(store: &WorkspaceStore, target: PdfTarget) -> Result<Vec<u8>, PdfError> {
    let file = {
        let active = store.active().map_err(|_| PdfError::ReadFailed)?;
        let root = &active_workspace(&active, &target.workspace)?.root;
        files::open_pdf(root, &target.name)?
    };
    let length = file.metadata().map_err(|_| PdfError::ReadFailed)?.len();
    if length > MAX_PDF_BYTES as u64 {
        return Err(PdfError::TooLarge);
    }
    let mut bytes = Vec::with_capacity(length as usize);
    file.take(MAX_PDF_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| PdfError::ReadFailed)?;
    if bytes.len() > MAX_PDF_BYTES {
        return Err(PdfError::TooLarge);
    }
    Ok(bytes)
}

pub fn rename_pdf(store: &WorkspaceStore, request: PdfRename) -> Result<PdfRenamed, PdfError> {
    let PdfRename {
        workspace,
        r#move: PdfMove { from, to },
    } = request;
    let active = store.active().map_err(|_| PdfError::WriteFailed)?;
    let root = &active_workspace(&active, &workspace)?.root;
    files::require_regular(root, &from)?;
    let to = if from == to {
        to
    } else {
        files::require_available(root, &to, Some(&from))?;
        files::rename(root, &from, &to)?;
        files::confirmed_destination(root, &to)?
    };
    Ok(PdfRenamed {
        workspace,
        r#move: PdfMove { from, to },
    })
}

pub fn delete_pdf(store: &WorkspaceStore, target: PdfTarget) -> Result<PdfDeleted, PdfError> {
    let PdfTarget { workspace, name } = target;
    let current = store.active().map_err(|_| PdfError::WriteFailed)?;
    let active = active_workspace(&current, &workspace)?;
    let file = files::open_pdf(&active.root, &name)?;
    let path: PathBuf = active.root_path.join(&name.0);
    deletion::trash_regular_file(&path, &file).map_err(|error| match error {
        deletion::TrashError::TargetChanged => PdfError::Unavailable,
        deletion::TrashError::Unconfirmed => PdfError::Unconfirmed,
    })?;
    sync_directory(&active.root).map_err(|_| PdfError::Unconfirmed)?;
    Ok(PdfDeleted { workspace, name })
}

#[cfg(test)]
mod tests;
