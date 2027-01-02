use std::{
    ffi::OsStr,
    fs::File,
    io::{self, Write},
    path::Path,
};

use cap_std::fs::{Dir, OpenOptions, OpenOptionsExt};
use unicode_normalization::UnicodeNormalization;
use uuid::Uuid;

use super::{PdfEntry, PdfError, PdfFilename};
use crate::workspace::{draft::sync_directory, file_move::rename_exclusive, fold_filename};

#[cfg(target_os = "macos")]
pub(super) fn open_export_directory(path: &Path) -> io::Result<Dir> {
    use rustix::fs::{Mode, OFlags, open};

    let flags = OFlags::from_bits_retain(libc::O_SEARCH as u32) | OFlags::CLOEXEC;
    open(path, flags, Mode::empty())
        .map(|fd| Dir::from_std_file(fd.into()))
        .map_err(io::Error::from)
}

#[cfg(not(target_os = "macos"))]
pub(super) fn open_export_directory(path: &Path) -> io::Result<Dir> {
    Dir::open_ambient_dir(path, cap_std::ambient_authority())
}

pub(super) fn export_failure(error: io::Error) -> PdfError {
    use io::ErrorKind::*;

    PdfError::ExportFailed(match error.kind() {
        PermissionDenied => {
            "Prep Vibe needs write permission for this folder. Check System Settings → Privacy & Security → Files and Folders, or choose another folder."
        }
        NotFound | NotADirectory => {
            "The destination folder is unavailable. Choose another folder and try again."
        }
        ReadOnlyFilesystem => "The destination is read-only. Choose a writable folder.",
        StorageFull => {
            "There isn’t enough space to save the PDF. Free up space or choose another disk."
        }
        IsADirectory => "A folder already has that name. Choose a different filename for the PDF.",
        _ => "Prep Vibe couldn’t save the PDF. Check the destination and try again.",
    })
}

pub(super) fn publish_export(parent: &Dir, name: &OsStr, bytes: &[u8]) -> Result<(), PdfError> {
    stage_pdf(parent, bytes, export_failure, |source| {
        parent
            .rename(source, parent, Path::new(name))
            .map_err(export_failure)
    })?;
    #[cfg(target_os = "macos")]
    let synced = rustix::fs::fsync(parent);
    #[cfg(not(target_os = "macos"))]
    let synced = sync_directory(parent);
    synced.map_err(|_| PdfError::ExportUnconfirmed)
}

pub(in crate::workspace) fn catalog(root: &Dir) -> io::Result<Vec<PdfEntry>> {
    let mut pdfs = Vec::new();
    for entry in root.entries()? {
        let entry = entry?;
        let name = entry.file_name();
        let Some(name) = name
            .to_str()
            .and_then(|name| PdfFilename::try_from(name.to_owned()).ok())
        else {
            continue;
        };
        if entry.file_type()?.is_file() {
            pdfs.push(PdfEntry { name });
        }
    }
    pdfs.sort_by(|left, right| left.name.cmp(&right.name));
    Ok(pdfs)
}

pub(super) fn require_regular(root: &Dir, name: &PdfFilename) -> Result<(), PdfError> {
    let read_failed = |_| PdfError::ReadFailed;
    for entry in root.entries().map_err(read_failed)? {
        let entry = entry.map_err(read_failed)?;
        if entry.file_name() == OsStr::new(&name.0) {
            return entry
                .file_type()
                .map_err(read_failed)?
                .is_file()
                .then_some(())
                .ok_or(PdfError::Unavailable);
        }
    }
    Err(PdfError::Unavailable)
}

#[cfg(target_os = "macos")]
fn open_regular(root: &Dir, name: &str) -> io::Result<File> {
    use rustix::fs::{Mode, OFlags, openat};

    openat(
        root,
        name,
        OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NOFOLLOW | OFlags::NONBLOCK,
        Mode::empty(),
    )
    .map(File::from)
    .map_err(io::Error::from)
}

#[cfg(not(target_os = "macos"))]
fn open_regular(root: &Dir, name: &str) -> io::Result<File> {
    root.open(name).map(cap_std::fs::File::into_std)
}

pub(super) fn open_pdf(root: &Dir, name: &PdfFilename) -> Result<File, PdfError> {
    require_regular(root, name)?;
    let file = open_regular(root, &name.0).map_err(|_| PdfError::ReadFailed)?;
    file.metadata()
        .map_err(|_| PdfError::ReadFailed)?
        .is_file()
        .then_some(file)
        .ok_or(PdfError::Unavailable)
}

pub(super) fn require_available(
    root: &Dir,
    target: &PdfFilename,
    source: Option<&PdfFilename>,
) -> Result<(), PdfError> {
    let key = fold_filename(&target.0);
    let failed = |_| PdfError::WriteFailed;
    for entry in root.entries().map_err(failed)? {
        let name = entry.map_err(failed)?.file_name();
        if name.to_str().is_some_and(|name| {
            !source.is_some_and(|source| source.0 == name) && fold_filename(name) == key
        }) {
            return Err(PdfError::NameTaken(target.clone()));
        }
    }
    Ok(())
}

pub(super) fn publish(root: &Dir, name: &PdfFilename, bytes: &[u8]) -> Result<(), PdfError> {
    stage_pdf(
        root,
        bytes,
        |_| PdfError::WriteFailed,
        |source| move_file(root, source, name),
    )
}

fn stage_pdf(
    root: &Dir,
    bytes: &[u8],
    failed: fn(io::Error) -> PdfError,
    publish_staged: impl FnOnce(&str) -> Result<(), PdfError>,
) -> Result<(), PdfError> {
    let temporary = format!(".prep-vibe-pdf-{}.tmp", Uuid::new_v4());
    let mut options = OpenOptions::new();
    options.write(true).create_new(true).mode(0o600);
    let mut file = root.open_with(&temporary, &options).map_err(failed)?;
    let result = file
        .write_all(bytes)
        .and_then(|()| file.sync_all())
        .map_err(failed)
        .and_then(|()| publish_staged(&temporary));
    if result.is_err() {
        let _ = root.remove_file(&temporary);
    }
    result
}

pub(super) fn rename(root: &Dir, from: &PdfFilename, to: &PdfFilename) -> Result<(), PdfError> {
    move_file(root, &from.0, to)
}

fn move_file(root: &Dir, source: &str, target: &PdfFilename) -> Result<(), PdfError> {
    rename_exclusive(root, Path::new(source), root, Path::new(&target.0)).map_err(|error| {
        if error.kind() == io::ErrorKind::AlreadyExists {
            PdfError::NameTaken(target.clone())
        } else {
            PdfError::WriteFailed
        }
    })
}

pub(super) fn confirmed_destination(
    root: &Dir,
    target: &PdfFilename,
) -> Result<PdfFilename, PdfError> {
    sync_directory(root).map_err(|_| PdfError::Unconfirmed)?;
    let mut matches = catalog(root)
        .map_err(|_| PdfError::Unconfirmed)?
        .into_iter()
        .map(|entry| entry.name)
        .filter(|name| name.0.nfc().eq(target.0.nfc()));
    match (matches.next(), matches.next()) {
        (Some(name), None) => Ok(name),
        _ => Err(PdfError::Unconfirmed),
    }
}
