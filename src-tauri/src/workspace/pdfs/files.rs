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

const STAGE_PREFIX: &str = ".prep-vibe-pdf-";
const STAGE_SUFFIX: &str = ".tmp";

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
    let temporary = format!("{STAGE_PREFIX}{}{STAGE_SUFFIX}", Uuid::new_v4());
    let mut options = OpenOptions::new();
    options.write(true).create_new(true).mode(0o600);
    let mut file = root
        .open_with(&temporary, &options)
        .map_err(|_| PdfError::WriteFailed)?;
    let result = file
        .write_all(bytes)
        .and_then(|()| file.sync_all())
        .map_err(|_| PdfError::WriteFailed)
        .and_then(|()| move_file(root, &temporary, name));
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

fn is_stage_name(name: &str) -> bool {
    name.strip_prefix(STAGE_PREFIX)
        .and_then(|name| name.strip_suffix(STAGE_SUFFIX))
        .filter(|id| id.len() == 36)
        .and_then(|id| Uuid::parse_str(id).ok())
        .is_some_and(|id| id.get_version_num() == 4)
}

pub(in crate::workspace) fn reclaim_stages(root: &Dir) {
    for entry in root
        .entries()
        .ok()
        .into_iter()
        .flatten()
        .filter_map(Result::ok)
    {
        let name = entry.file_name();
        if name.to_str().is_some_and(is_stage_name)
            && entry.file_type().is_ok_and(|kind| kind.is_file())
        {
            let _ = root.remove_file(name);
        }
    }
}
