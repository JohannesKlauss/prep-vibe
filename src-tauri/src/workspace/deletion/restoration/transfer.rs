use std::{
    fs, io,
    path::{Path, PathBuf},
};

use cap_std::{ambient_authority, fs::Dir};
use uuid::Uuid;

use super::super::trash::FileIdentity;
use super::{
    ActiveWorkspace, DeleteRestoreError, NotePath, TrashTarget, WorkspaceError, blocked,
    folder_unavailable, incomplete, occupied, unavailable,
};
use crate::workspace::draft::{note_directory, sync_directory};

pub(super) struct TrashTransfer<'a> {
    item: TrashTarget<'a>,
    staging_directory: PathBuf,
}

impl<'a> TrashTransfer<'a> {
    pub(super) fn new(item: TrashTarget<'a>, deletion_id: Uuid) -> Self {
        let staging_directory = item
            .path
            .with_file_name(format!(".prep-vibe-restore-{deletion_id}"));
        Self {
            item,
            staging_directory,
        }
    }

    fn staged_item(&self) -> PathBuf {
        self.staging_directory.join("item")
    }

    pub(super) fn staged_item_exists(&self) -> io::Result<bool> {
        match fs::symlink_metadata(self.staged_item()) {
            Ok(_) => Ok(true),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
            Err(error) => Err(error),
        }
    }

    pub(super) fn verify_available(&self, path: &NotePath) -> Result<(), DeleteRestoreError> {
        if self.staged_item_exists().map_err(|_| incomplete(path))? {
            let staging = self.open_staging().map_err(|_| incomplete(path))?;
            return self.verify_staged(&staging).map_err(|_| incomplete(path));
        }
        self.item.verified_bytes().map_err(|_| unavailable(path))?;
        Ok(())
    }

    pub(super) fn publish(
        &self,
        active: &ActiveWorkspace,
        path: &NotePath,
        staged_checkpoint: impl FnOnce() -> Result<(), WorkspaceError>,
    ) -> Result<(), DeleteRestoreError> {
        let parent = destination_parent(active, path).ok_or_else(|| folder_unavailable(path))?;
        let source = self.trash_directory().map_err(|_| unavailable(path))?;
        let staging = self.stage(&source, path)?;
        staged_checkpoint().map_err(|_| incomplete(path))?;
        // The Trash filename is shared with Finder. Verify the file again under
        // the private staging name before publishing it into the campaign.
        self.verify_staged(&staging).map_err(|_| incomplete(path))?;
        let result = publish_staged(&staging, active, path, parent);
        if result.is_err() {
            self.roll_back().map_err(|_| incomplete(path))?;
        }
        result
    }

    #[cfg(target_os = "macos")]
    fn stage(&self, source: &Dir, path: &NotePath) -> Result<Dir, DeleteRestoreError> {
        use std::os::unix::fs::DirBuilderExt;

        let mut builder = fs::DirBuilder::new();
        builder.mode(0o700);
        match builder.create(&self.staging_directory) {
            Ok(()) => (),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => (),
            Err(_) => return Err(unavailable(path)),
        };
        let staging = self.open_staging().map_err(|_| incomplete(path))?;
        if !self.staged_item_exists().map_err(|_| incomplete(path))? {
            self.item.verified_bytes().map_err(|_| unavailable(path))?;
            rename_exclusive(source, self.trash_name(), &staging, Path::new("item"))
                .map_err(|_| unavailable(path))?;
        }
        sync_directory(&staging).map_err(|_| incomplete(path))?;
        sync_directory(source).map_err(|_| incomplete(path))?;
        Ok(staging)
    }

    #[cfg(not(target_os = "macos"))]
    fn stage(&self, _source: &Dir, path: &NotePath) -> Result<Dir, DeleteRestoreError> {
        Err(unavailable(path))
    }

    pub(super) fn roll_back(&self) -> io::Result<()> {
        if self.staged_item_exists()? {
            let staging = self.open_staging()?;
            self.verify_staged(&staging)?;
            let trash = self.trash_directory()?;
            rename_exclusive(&staging, Path::new("item"), &trash, self.trash_name())?;
        }
        self.finish()
    }

    pub(super) fn finish(&self) -> io::Result<()> {
        match fs::remove_dir(&self.staging_directory) {
            Ok(()) => (),
            Err(error) if error.kind() == io::ErrorKind::NotFound => (),
            Err(error) => return Err(error),
        }
        self.trash_directory()?.open(".")?.sync_all()
    }

    fn open_staging(&self) -> io::Result<Dir> {
        if !fs::symlink_metadata(&self.staging_directory)?.is_dir() {
            return Err(io::Error::other(
                "The restore staging path is not a directory.",
            ));
        }
        Dir::open_ambient_dir(&self.staging_directory, ambient_authority())
    }

    fn verify_staged(&self, staging: &Dir) -> io::Result<()> {
        let name = Path::new("item");
        let mismatch = || io::Error::other("The staged item does not match the deleted note.");
        if !staging.symlink_metadata(name)?.is_file() {
            return Err(mismatch());
        }
        let file = staging.open(name)?.into_std();
        self.item.read_verified(file).map_err(|_| mismatch())?;
        Ok(())
    }

    fn trash_directory(&self) -> io::Result<Dir> {
        let parent = self.item.path.parent().ok_or(io::ErrorKind::NotFound)?;
        Dir::open_ambient_dir(parent, ambient_authority())
    }

    fn trash_name(&self) -> &Path {
        Path::new(self.item.path.file_name().expect("verified Trash path"))
    }
}

pub(super) fn destination_parent(
    active: &ActiveWorkspace,
    path: &NotePath,
) -> Option<FileIdentity> {
    let original = active.root_path.join(&path.0);
    let parent = original.parent()?;
    if fs::canonicalize(parent).as_deref().ok() != Some(parent) {
        return None;
    }

    let visible = FileIdentity::of(&fs::symlink_metadata(parent).ok()?)?;
    let (directory, _) = note_directory(&active.root, path).ok()?;
    let scoped = FileIdentity::of(&directory.into_std_file().metadata().ok()?)?;
    (visible == scoped).then_some(scoped)
}

fn publish_staged(
    staging: &Dir,
    active: &ActiveWorkspace,
    path: &NotePath,
    approved_parent: FileIdentity,
) -> Result<(), DeleteRestoreError> {
    if destination_parent(active, path) != Some(approved_parent) {
        return Err(folder_unavailable(path));
    }
    // Resolve the full destination relative to the campaign at the native move.
    rename_exclusive(staging, Path::new("item"), &active.root, Path::new(&path.0)).map_err(
        |error| match error.kind() {
            io::ErrorKind::AlreadyExists => occupied(path),
            io::ErrorKind::NotFound => folder_unavailable(path),
            _ => blocked(path, "Prep Vibe couldn’t move this note back from Trash."),
        },
    )
}

#[cfg(target_os = "macos")]
fn rename_exclusive(source: &Dir, from: &Path, destination: &Dir, to: &Path) -> io::Result<()> {
    use rustix::fs::{RenameFlags, renameat_with};

    // Darwin sys/stdio.h defines RENAME_NOFOLLOW_ANY and RENAME_RESOLVE_BENEATH.
    const NOFOLLOW_ANY: RenameFlags = RenameFlags::from_bits_retain(0x10);
    const RESOLVE_BENEATH: RenameFlags = RenameFlags::from_bits_retain(0x20);
    renameat_with(
        source,
        from,
        destination,
        to,
        RenameFlags::NOREPLACE | NOFOLLOW_ANY | RESOLVE_BENEATH,
    )
    .map_err(io::Error::from)
}

#[cfg(not(target_os = "macos"))]
fn rename_exclusive(_source: &Dir, _from: &Path, _destination: &Dir, _to: &Path) -> io::Result<()> {
    Err(io::ErrorKind::Unsupported.into())
}
