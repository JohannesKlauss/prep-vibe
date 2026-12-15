#[cfg(unix)]
use std::os::unix::fs::MetadataExt;
use std::{
    fs,
    io::{self, Read},
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};

use super::{ActiveWorkspace, Intent, NotePath, Revision};
use crate::workspace::images::is_managed_sidecar;

#[derive(Clone, Copy, Deserialize, Eq, PartialEq, Serialize)]
pub(super) struct FileIdentity {
    device: u64,
    inode: u64,
}

impl FileIdentity {
    #[cfg(unix)]
    pub(super) fn of(metadata: &fs::Metadata) -> Option<Self> {
        Some(Self {
            device: metadata.dev(),
            inode: metadata.ino(),
        })
    }

    #[cfg(not(unix))]
    pub(super) fn of(_metadata: &fs::Metadata) -> Option<Self> {
        None
    }
}

pub(super) struct Origin {
    pub(super) bytes: Vec<u8>,
    pub(super) identity: FileIdentity,
}

fn open_origin(active: &ActiveWorkspace, target: &NotePath) -> Option<(fs::File, FileIdentity)> {
    let absolute = active.root_path.join(&target.0);
    if absolute.canonicalize().ok()? != absolute {
        return None;
    }
    let visible = fs::symlink_metadata(&absolute).ok()?;
    if !visible.is_file() {
        return None;
    }
    let file = active.root.open(&target.0).ok()?.into_std();
    let identity = FileIdentity::of(&file.metadata().ok()?)?;
    (FileIdentity::of(&visible)? == identity).then_some((file, identity))
}

pub(super) fn origin(
    active: &ActiveWorkspace,
    target: &NotePath,
    revision: &Revision,
) -> Option<Origin> {
    let (mut file, identity) = open_origin(active, target)?;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes).ok()?;
    (Revision::of(&bytes) == *revision).then_some(Origin { bytes, identity })
}

pub(super) fn original_at_origin(active: &ActiveWorkspace, intent: &Intent) -> bool {
    open_origin(active, &intent.target).is_some_and(|(_, identity)| identity == intent.identity)
}

#[derive(Clone, Copy)]
pub(super) struct TrashTarget<'a> {
    pub(super) path: &'a Path,
    pub(super) identity: FileIdentity,
    pub(super) content: TrashContent<'a>,
}

#[derive(Clone, Copy)]
pub(super) enum TrashContent<'a> {
    Note(&'a Revision),
    Sidecar,
}

#[derive(Debug)]
pub(in crate::workspace) enum TrashError {
    TargetChanged,
    Unconfirmed,
}

impl From<io::Error> for TrashError {
    fn from(_: io::Error) -> Self {
        Self::Unconfirmed
    }
}

impl TrashTarget<'_> {
    pub(super) fn verify(&self) -> Result<(), TrashError> {
        match self.content {
            TrashContent::Note(_) => self.verified_bytes().map(drop),
            TrashContent::Sidecar => self.verify_sidecar(self.path),
        }
    }

    pub(super) fn verify_sidecar(&self, path: &Path) -> Result<(), TrashError> {
        use cap_std::{ambient_authority, fs::Dir};

        let parent = path.parent().ok_or(TrashError::TargetChanged)?;
        let name = path.file_name().ok_or(TrashError::TargetChanged)?;
        let visible = fs::symlink_metadata(path).map_err(|_| TrashError::TargetChanged)?;
        if !visible.is_dir() || FileIdentity::of(&visible) != Some(self.identity) {
            return Err(TrashError::TargetChanged);
        }
        let parent = Dir::open_ambient_dir(parent, ambient_authority())?;
        if !is_managed_sidecar(&parent, Path::new(name))? {
            return Err(TrashError::TargetChanged);
        }
        Ok(())
    }

    pub(super) fn item_is_elsewhere(&self) -> bool {
        match fs::symlink_metadata(self.path) {
            Ok(metadata) => FileIdentity::of(&metadata) != Some(self.identity),
            Err(error) => error.kind() == io::ErrorKind::NotFound,
        }
    }

    pub(super) fn verified_bytes(&self) -> Result<Vec<u8>, TrashError> {
        let visible = fs::symlink_metadata(self.path).map_err(|_| TrashError::TargetChanged)?;
        if !visible.is_file() || FileIdentity::of(&visible) != Some(self.identity) {
            return Err(TrashError::TargetChanged);
        }

        self.read_verified(fs::File::open(self.path)?)
    }

    pub(super) fn read_verified(&self, mut file: fs::File) -> Result<Vec<u8>, TrashError> {
        let TrashContent::Note(revision) = self.content else {
            return Err(TrashError::TargetChanged);
        };
        let metadata = file.metadata()?;
        if !metadata.is_file() || FileIdentity::of(&metadata) != Some(self.identity) {
            return Err(TrashError::TargetChanged);
        }
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes)?;
        if Revision::of(&bytes) != *revision {
            return Err(TrashError::TargetChanged);
        }
        Ok(bytes)
    }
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
pub(super) fn move_to_trash(target: TrashTarget<'_>) -> Result<PathBuf, TrashError> {
    move_verified_item_to_trash(
        target.path,
        matches!(target.content, TrashContent::Sidecar),
        || target.verify(),
    )
}

pub(in crate::workspace) fn trash_regular_file(
    path: &Path,
    file: &fs::File,
) -> Result<(), TrashError> {
    let identity = FileIdentity::of(&file.metadata()?).ok_or(TrashError::TargetChanged)?;
    let item = move_verified_item_to_trash(path, false, || {
        let visible = fs::symlink_metadata(path).map_err(|_| TrashError::TargetChanged)?;
        (visible.is_file() && FileIdentity::of(&visible) == Some(identity))
            .then_some(())
            .ok_or(TrashError::TargetChanged)
    })?;
    let absent =
        fs::symlink_metadata(path).is_err_and(|error| error.kind() == io::ErrorKind::NotFound);
    let trashed = fs::symlink_metadata(item)
        .is_ok_and(|metadata| metadata.is_file() && FileIdentity::of(&metadata) == Some(identity));
    (absent && trashed)
        .then_some(())
        .ok_or(TrashError::Unconfirmed)
}

#[cfg(target_os = "macos")]
fn move_verified_item_to_trash(
    path: &Path,
    is_directory: bool,
    verify: impl FnOnce() -> Result<(), TrashError>,
) -> Result<PathBuf, TrashError> {
    use objc2_foundation::{NSFileManager, NSURL};
    use std::{ffi::CString, os::unix::ffi::OsStrExt, ptr::NonNull};

    let mut bytes = CString::new(path.as_os_str().as_bytes())
        .map_err(|_| TrashError::Unconfirmed)?
        .into_bytes_with_nul();
    let pointer = NonNull::new(bytes.as_mut_ptr().cast()).expect("non-empty C string");
    // The NUL-terminated path stays live for the duration of this call.
    let path_url = unsafe {
        NSURL::fileURLWithFileSystemRepresentation_isDirectory_relativeToURL(
            pointer,
            is_directory,
            None,
        )
    };

    // Reconstruct the native file reference so Foundation resolves the file ID
    // without reusing the original pathname cached on the path-derived URL.
    let encoded = path_url
        .fileReferenceURL()
        .and_then(|url| url.absoluteString())
        .ok_or(TrashError::Unconfirmed)?;
    let candidate = NSURL::URLWithString(&encoded)
        .filter(|url| url.isFileReferenceURL())
        .ok_or(TrashError::Unconfirmed)?;
    let resolved = candidate
        .filePathURL()
        .map(|url| url_path(&url))
        .ok_or(TrashError::TargetChanged)?;
    if resolved != path {
        return Err(TrashError::TargetChanged);
    }
    let reference = NSURL::URLWithString(&encoded).ok_or(TrashError::Unconfirmed)?;
    verify()?;

    let mut resulting_url = None;
    NSFileManager::defaultManager()
        .trashItemAtURL_resultingItemURL_error(&reference, Some(&mut resulting_url))
        .map_err(|_| TrashError::Unconfirmed)?;
    let item = resulting_url.ok_or(TrashError::Unconfirmed)?;
    Ok(url_path(&item))
}

#[cfg(not(target_os = "macos"))]
pub(super) fn move_to_trash(_target: TrashTarget<'_>) -> Result<PathBuf, TrashError> {
    Err(TrashError::Unconfirmed)
}

#[cfg(not(target_os = "macos"))]
fn move_verified_item_to_trash(
    _path: &Path,
    _is_directory: bool,
    _verify: impl FnOnce() -> Result<(), TrashError>,
) -> Result<PathBuf, TrashError> {
    Err(TrashError::Unconfirmed)
}
