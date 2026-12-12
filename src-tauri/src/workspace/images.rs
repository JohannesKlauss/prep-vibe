use std::{
    ffi::OsStr,
    io::{self, Cursor, Read, Write},
    path::{Path, PathBuf},
};

use cap_std::fs::{Dir, OpenOptions};
use image::{ImageFormat, ImageReader, Limits};
use serde::{Deserialize, Serialize};
use unicode_normalization::UnicodeNormalization;
use uuid::Uuid;

use super::{
    ActiveWorkspace, NotePath, WorkspaceHandle, WorkspaceStore, digest,
    draft::{note_directory, sync_directory},
    file_move::rename_exclusive,
    fold_filename, is_markdown,
};

pub const MAX_IMAGE_BYTES: usize = 10 * 1024 * 1024;
const MAX_IMAGE_DIMENSION: u32 = 8192;
const MAX_DECODED_BYTES: u64 = 128 * 1024 * 1024;

const FORMATS: [(ImageFormat, &str); 4] = [
    (ImageFormat::Png, "png"),
    (ImageFormat::Jpeg, "jpg"),
    (ImageFormat::Gif, "gif"),
    (ImageFormat::WebP, "webp"),
];

#[derive(Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct NoteImageRef {
    note: NotePath,
    file: String,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(into = "ImageFailure")]
pub enum ImageError {
    InvalidRequest,
    NoteUnavailable,
    AssetCollision,
    InvalidImage,
    ImageTooLarge,
    WriteFailed,
    ReadFailed,
}

#[derive(Serialize)]
struct ImageFailure {
    kind: &'static str,
    message: &'static str,
}

impl From<ImageError> for ImageFailure {
    fn from(error: ImageError) -> Self {
        use ImageError::*;
        let (kind, message) = match error {
            InvalidRequest => ("invalid-request", "That image request is invalid."),
            NoteUnavailable => ("note-unavailable", "The image's note is unavailable."),
            AssetCollision => (
                "asset-collision",
                "The note’s image location is already occupied.",
            ),
            InvalidImage => (
                "invalid-image",
                "Choose a valid PNG, JPEG, GIF, or WebP image.",
            ),
            ImageTooLarge => (
                "image-too-large",
                "That image exceeds the file size or dimensions limit.",
            ),
            WriteFailed => (
                "write-failed",
                "Prep Vibe couldn’t store the image. Try dropping it again.",
            ),
            ReadFailed => ("read-failed", "Prep Vibe couldn’t read the note image."),
        };
        Self { kind, message }
    }
}

pub fn image_import_target(
    workspace: &str,
    note: &str,
) -> Result<(WorkspaceHandle, NotePath), ImageError> {
    let note = percent_encoding::percent_decode_str(note)
        .decode_utf8()
        .map_err(|_| ImageError::InvalidRequest)?
        .into_owned();
    Ok((WorkspaceHandle(workspace.to_owned()), NotePath(note)))
}

pub fn import_note_image(
    store: &WorkspaceStore,
    workspace: WorkspaceHandle,
    note: NotePath,
    bytes: &[u8],
) -> Result<NoteImageRef, ImageError> {
    let file = image_basename(bytes)?;
    let active = store.active().map_err(|_| ImageError::WriteFailed)?;
    let active = active_workspace(&active, workspace)?;
    let _writer = store
        .lock_note_writes(active)
        .map_err(|_| ImageError::WriteFailed)?;
    let (parent, owner) = image_location(active, &note)?;
    active
        .check_image_mutation(&note)
        .map_err(|_| ImageError::WriteFailed)?;
    if has_other_sidecar_owner(&parent, &owner).map_err(|_| ImageError::WriteFailed)? {
        return Err(ImageError::AssetCollision);
    }
    let sidecar = sidecar_name(&owner);
    let sidecar = sidecar.as_path();
    let name = Path::new(&file);

    match inspect_sidecar(&parent, sidecar).map_err(|_| ImageError::WriteFailed)? {
        Sidecar::Missing => publish_first(&parent, sidecar, name, bytes)?,
        Sidecar::Managed(directory) => publish_asset(&parent, &directory, name, bytes)?,
        Sidecar::Unrecognized => return Err(ImageError::AssetCollision),
    }

    sync_directory(&parent).map_err(|_| ImageError::WriteFailed)?;
    Ok(NoteImageRef { note, file })
}

pub fn read_note_image(
    store: &WorkspaceStore,
    workspace: WorkspaceHandle,
    image: NoteImageRef,
) -> Result<Vec<u8>, ImageError> {
    if !is_asset_name(&image.file) {
        return Err(ImageError::InvalidRequest);
    }

    let bytes = read_owned_asset(store, workspace, &image)?;
    let basename = image_basename(&bytes).map_err(|_| ImageError::ReadFailed)?;
    if basename != image.file {
        return Err(ImageError::ReadFailed);
    }
    Ok(bytes)
}

fn read_owned_asset(
    store: &WorkspaceStore,
    workspace: WorkspaceHandle,
    image: &NoteImageRef,
) -> Result<Vec<u8>, ImageError> {
    let active = store.active().map_err(|_| ImageError::ReadFailed)?;
    let active = active_workspace(&active, workspace)?;
    let (parent, owner) = image_location(active, &image.note)?;
    match inspect_sidecar(&parent, &sidecar_name(&owner)).map_err(|_| ImageError::ReadFailed)? {
        Sidecar::Managed(directory) => {
            read_asset(&directory, Path::new(&image.file)).map_err(|_| ImageError::ReadFailed)
        }
        Sidecar::Missing => Err(ImageError::ReadFailed),
        Sidecar::Unrecognized => Err(ImageError::AssetCollision),
    }
}

fn active_workspace(
    active: &Option<ActiveWorkspace>,
    handle: WorkspaceHandle,
) -> Result<&ActiveWorkspace, ImageError> {
    active
        .as_ref()
        .filter(|workspace| workspace.handle == handle)
        .ok_or(ImageError::InvalidRequest)
}

fn image_location(active: &ActiveWorkspace, note: &NotePath) -> Result<(Dir, PathBuf), ImageError> {
    if !note.is_valid() {
        return Err(ImageError::InvalidRequest);
    }
    let (parent, name) =
        note_directory(&active.root, note).map_err(|_| ImageError::NoteUnavailable)?;
    let visible = active.root_path.join(&note.0);
    if !parent
        .symlink_metadata(&name)
        .is_ok_and(|metadata| metadata.is_file())
        || !visible.canonicalize().is_ok_and(|path| path == visible)
    {
        return Err(ImageError::NoteUnavailable);
    }
    Ok((parent, name))
}

pub(super) fn sidecar_name(note_filename: &Path) -> PathBuf {
    note_filename.with_extension("assets")
}

pub(super) fn restore_key(note: &NotePath) -> PathBuf {
    let path = sidecar_name(Path::new(&note.0));
    let filename = path.file_name().expect("validated note path");
    path.with_file_name(fold_filename(&filename.to_string_lossy()))
}

pub(super) fn has_other_sidecar_owner(parent: &Dir, owner: &Path) -> io::Result<bool> {
    let stem = owner
        .file_stem()
        .and_then(OsStr::to_str)
        .ok_or(io::ErrorKind::InvalidInput)?;
    for entry in parent.entries()? {
        let entry = entry?;
        let name = entry.file_name();
        let sibling = Path::new(&name);
        if sibling == owner || !is_markdown(sibling) {
            continue;
        }
        let same_stem = sibling
            .file_stem()
            .and_then(OsStr::to_str)
            .is_some_and(|other| other.nfc().eq(stem.nfc()));
        if same_stem && entry.file_type()?.is_file() {
            return Ok(true);
        }
    }
    Ok(false)
}

pub(super) fn is_managed_sidecar(parent: &Dir, name: &Path) -> io::Result<bool> {
    Ok(matches!(
        inspect_sidecar(parent, name)?,
        Sidecar::Managed(_)
    ))
}

enum Sidecar {
    Missing,
    Managed(Dir),
    Unrecognized,
}

fn inspect_sidecar(parent: &Dir, sidecar: &Path) -> io::Result<Sidecar> {
    match parent.symlink_metadata(sidecar) {
        Ok(metadata) if metadata.is_dir() => {}
        Ok(_) => return Ok(Sidecar::Unrecognized),
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Sidecar::Missing),
        Err(error) => return Err(error),
    }

    let directory = parent.open_dir(sidecar)?;
    Ok(if contains_managed_assets(&directory)? {
        Sidecar::Managed(directory)
    } else {
        Sidecar::Unrecognized
    })
}

fn contains_managed_assets(directory: &Dir) -> io::Result<bool> {
    let mut has_asset = false;
    for entry in directory.entries()? {
        let entry = entry?;
        let name = entry.file_name();
        if !entry.file_type()?.is_file() {
            return Ok(false);
        }
        if name == ".DS_Store" {
            continue;
        }
        if !name.to_str().is_some_and(is_asset_name) {
            return Ok(false);
        }
        has_asset = true;
    }
    Ok(has_asset)
}

fn is_asset_name(file: &str) -> bool {
    file.split_once('.').is_some_and(|(hash, extension)| {
        hash.len() == 64
            && hash
                .bytes()
                .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
            && FORMATS.iter().any(|(_, candidate)| *candidate == extension)
    })
}

fn image_basename(bytes: &[u8]) -> Result<String, ImageError> {
    if bytes.len() > MAX_IMAGE_BYTES {
        return Err(ImageError::ImageTooLarge);
    }

    let format = image::guess_format(bytes).map_err(|_| ImageError::InvalidImage)?;
    let (_, extension) = FORMATS
        .iter()
        .find(|(candidate, _)| *candidate == format)
        .ok_or(ImageError::InvalidImage)?;

    let mut reader = ImageReader::with_format(Cursor::new(bytes), format);
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_IMAGE_DIMENSION);
    limits.max_image_height = Some(MAX_IMAGE_DIMENSION);
    limits.max_alloc = Some(MAX_DECODED_BYTES);
    reader.limits(limits);
    reader.decode().map_err(|error| match error {
        image::ImageError::Limits(_) => ImageError::ImageTooLarge,
        _ => ImageError::InvalidImage,
    })?;

    Ok(format!("{}.{extension}", digest(bytes)))
}

fn read_asset(directory: &Dir, name: &Path) -> io::Result<Vec<u8>> {
    let metadata = directory.symlink_metadata(name)?;
    if !metadata.is_file() || metadata.len() > MAX_IMAGE_BYTES as u64 {
        return Err(io::Error::from(io::ErrorKind::InvalidData));
    }
    let mut bytes = Vec::new();
    directory
        .open(name)?
        .take(MAX_IMAGE_BYTES as u64 + 1)
        .read_to_end(&mut bytes)?;
    Ok(bytes)
}

fn write_asset(directory: &Dir, name: &Path, bytes: &[u8]) -> Result<(), ImageError> {
    let failed = |_| ImageError::WriteFailed;
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    let mut file = directory.open_with(name, &options).map_err(failed)?;
    file.write_all(bytes).map_err(failed)?;
    file.sync_all().map_err(failed)
}

fn publish_error(error: io::Error) -> ImageError {
    if error.kind() == io::ErrorKind::AlreadyExists {
        ImageError::AssetCollision
    } else {
        ImageError::WriteFailed
    }
}

fn publish_first(
    parent: &Dir,
    sidecar: &Path,
    name: &Path,
    bytes: &[u8],
) -> Result<(), ImageError> {
    stage_asset(parent, name, bytes, |directory, temporary| {
        sync_directory(directory).map_err(|_| ImageError::WriteFailed)?;
        rename_exclusive(parent, temporary, parent, sidecar).map_err(publish_error)
    })
}

fn publish_asset(parent: &Dir, sidecar: &Dir, name: &Path, bytes: &[u8]) -> Result<(), ImageError> {
    match read_asset(sidecar, name) {
        Ok(existing) if existing == bytes => {}
        Ok(_) => return Err(ImageError::AssetCollision),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            stage_asset(parent, name, bytes, |directory, _| {
                rename_exclusive(directory, name, sidecar, name).map_err(publish_error)
            })?;
        }
        Err(error) if error.kind() == io::ErrorKind::InvalidData => {
            return Err(ImageError::AssetCollision);
        }
        Err(_) => return Err(ImageError::WriteFailed),
    }
    sync_directory(sidecar).map_err(|_| ImageError::WriteFailed)
}

fn stage_asset(
    parent: &Dir,
    name: &Path,
    bytes: &[u8],
    publish: impl FnOnce(&Dir, &Path) -> Result<(), ImageError>,
) -> Result<(), ImageError> {
    let temporary = PathBuf::from(format!(".prep-vibe-image-{}.tmp", Uuid::new_v4()));
    let failed = |_| ImageError::WriteFailed;
    parent.create_dir(&temporary).map_err(failed)?;
    let result = (|| {
        let directory = parent.open_dir(&temporary).map_err(failed)?;
        write_asset(&directory, name, bytes)?;
        publish(&directory, &temporary)
    })();
    let _ = parent.remove_dir_all(&temporary);
    result
}

#[cfg(test)]
mod tests;
