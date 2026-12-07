#[cfg(unix)]
use std::os::unix::fs::MetadataExt;
use std::{
    fs, io,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};

use super::{ActiveWorkspace, Intent, NotePath, Revision};
use crate::workspace::open_markdown;

#[derive(Clone, Copy, Deserialize, Eq, PartialEq, Serialize)]
pub(super) struct FileIdentity {
    device: u64,
    inode: u64,
}

impl FileIdentity {
    #[cfg(unix)]
    fn of(metadata: &fs::Metadata) -> Option<Self> {
        Some(Self {
            device: metadata.dev(),
            inode: metadata.ino(),
        })
    }

    #[cfg(not(unix))]
    fn of(_metadata: &fs::Metadata) -> Option<Self> {
        None
    }
}

pub(super) struct Origin {
    pub(super) bytes: Vec<u8>,
    pub(super) identity: FileIdentity,
}

pub(super) fn origin(
    active: &ActiveWorkspace,
    target: &NotePath,
    revision: &Revision,
) -> Option<Origin> {
    let absolute = active.root_path.join(&target.0);
    let canonical = absolute.canonicalize().ok()?;
    if canonical != absolute {
        return None;
    }
    let (contained, bytes) = open_markdown(&active.root, Path::new(&target.0)).ok()?;
    let contained = contained.into_std();
    let identity = FileIdentity::of(&contained.metadata().ok()?)?;
    let visible = fs::symlink_metadata(&absolute).ok()?;
    (visible.is_file()
        && FileIdentity::of(&visible)? == identity
        && Revision::of(&bytes) == *revision)
        .then_some(Origin { bytes, identity })
}

pub(super) fn at_origin(active: &ActiveWorkspace, intent: &Intent) -> bool {
    origin(active, &intent.target, &intent.observed[&intent.target])
        .is_some_and(|source| source.identity == intent.identity)
}

pub(super) fn verifies_move(active: &ActiveWorkspace, intent: &Intent, item: &Path) -> bool {
    let absent = active
        .root
        .symlink_metadata(&intent.target.0)
        .is_err_and(|error| error.kind() == io::ErrorKind::NotFound);
    absent
        && fs::symlink_metadata(item).is_ok_and(|metadata| {
            metadata.is_file() && FileIdentity::of(&metadata) == Some(intent.identity)
        })
        && fs::read(item).is_ok_and(|bytes| Revision::of(&bytes) == intent.observed[&intent.target])
}

#[cfg(target_os = "macos")]
fn url_path(url: &objc2_foundation::NSURL) -> PathBuf {
    use std::{
        ffi::{CStr, OsStr},
        os::unix::ffi::OsStrExt,
    };

    let path = url.fileSystemRepresentation();
    // Foundation owns this NUL-terminated representation while the URL is live.
    let bytes = unsafe { CStr::from_ptr(path.as_ptr()) };
    PathBuf::from(OsStr::from_bytes(bytes.to_bytes()))
}

#[cfg(target_os = "macos")]
pub(super) fn move_to_trash(path: &Path, expected: FileIdentity) -> io::Result<PathBuf> {
    use objc2_foundation::{NSFileManager, NSURL};
    use std::{ffi::CString, os::unix::ffi::OsStrExt, ptr::NonNull};

    let mut bytes = CString::new(path.as_os_str().as_bytes())?.into_bytes_with_nul();
    let pointer = NonNull::new(bytes.as_mut_ptr().cast()).expect("non-empty C string");
    // The NUL-terminated path stays live for the duration of this call.
    let path_url = unsafe {
        NSURL::fileURLWithFileSystemRepresentation_isDirectory_relativeToURL(pointer, false, None)
    };

    // Reconstruct the native file reference so Foundation resolves the file ID
    // without reusing the original pathname cached on the path-derived URL.
    let encoded = path_url
        .fileReferenceURL()
        .and_then(|url| url.absoluteString())
        .ok_or_else(|| io::Error::other("macOS could not identify the note by file ID"))?;
    let candidate = NSURL::URLWithString(&encoded)
        .filter(|url| url.isFileReferenceURL())
        .ok_or_else(|| io::Error::other("macOS could not resolve the note’s file ID"))?;
    let resolved = candidate
        .filePathURL()
        .map(|url| url_path(&url))
        .ok_or_else(|| io::Error::other("macOS could not locate the referenced note"))?;
    let metadata = fs::symlink_metadata(&resolved)?;
    if resolved != path || FileIdentity::of(&metadata) != Some(expected) {
        return Err(io::Error::other(
            "The note was replaced before the Trash move",
        ));
    }

    let reference = NSURL::URLWithString(&encoded)
        .ok_or_else(|| io::Error::other("macOS could not open the note’s verified file ID"))?;
    let mut resulting_url = None;
    NSFileManager::defaultManager()
        .trashItemAtURL_resultingItemURL_error(&reference, Some(&mut resulting_url))
        .map_err(|_| io::Error::other("macOS Trash move failed"))?;
    let item =
        resulting_url.ok_or_else(|| io::Error::other("macOS Trash did not return an item"))?;
    Ok(url_path(&item))
}

#[cfg(not(target_os = "macos"))]
pub(super) fn move_to_trash(_path: &Path, _expected: FileIdentity) -> io::Result<PathBuf> {
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "macOS Trash is unavailable",
    ))
}
