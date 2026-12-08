use std::{io, path::Path};

use super::{ActiveWorkspace, NotePath, Revision, Rewrite, Stage, WorkspaceError, trash};
use crate::workspace::draft::{note_directory, sync_directory};

#[derive(Clone, Copy, PartialEq, Eq)]
enum Entry {
    Missing,
    Before,
    After,
    Foreign,
}

pub(super) struct Transfer<'a> {
    active: &'a ActiveWorkspace,
    rewrite: &'a Rewrite,
    stage: &'a Stage,
    staged_path: NotePath,
    after: Revision,
}

impl<'a> Transfer<'a> {
    pub(super) fn open(
        active: &'a ActiveWorkspace,
        rewrite: &'a Rewrite,
        stage: &'a Stage,
    ) -> Result<Self, WorkspaceError> {
        let staged = Path::new(&rewrite.path().0).with_file_name(&stage.name);
        let staged_path = NotePath(staged.to_string_lossy().into_owned());
        Ok(Self {
            active,
            rewrite,
            stage,
            staged_path,
            after: rewrite.updated_revision()?,
        })
    }

    fn identify(&self, path: &NotePath) -> Result<Entry, WorkspaceError> {
        let unavailable = WorkspaceError::recovery_needed;
        match self.active.root.symlink_metadata(&path.0) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Entry::Missing),
            Err(_) => return Err(unavailable()),
            Ok(metadata) if !metadata.is_file() => return Ok(Entry::Foreign),
            Ok(_) => {}
        }
        let file = trash::read_origin(self.active, path).ok_or_else(unavailable)?;
        let revision = Revision::of(&file.bytes);
        if file.identity == self.rewrite.original && revision == self.rewrite.request.base.revision
        {
            return Ok(Entry::Before);
        }
        if file.identity == self.stage.identity && revision == self.after {
            return Ok(Entry::After);
        }
        Ok(Entry::Foreign)
    }

    pub(super) fn publish(&self) -> Result<bool, WorkspaceError> {
        self.publish_with(|| {})
    }

    fn publish_with(&self, before_exchange: impl FnOnce()) -> Result<bool, WorkspaceError> {
        if self.identify(self.rewrite.path())? != Entry::Before {
            return Ok(false);
        }
        before_exchange();
        self.exchange()?;
        // The atomic exchange preserves the actual displaced file in the stage.
        // If another writer won since preflight, recovery moves their file back.
        Ok(self.identify(&self.staged_path)? == Entry::Before)
    }

    pub(super) fn rollback(&self) -> Result<(), WorkspaceError> {
        self.rollback_with(|| {})
    }

    fn rollback_with(&self, before_exchange: impl FnOnce()) -> Result<(), WorkspaceError> {
        use Entry::{After, Before, Foreign, Missing};
        let source = self.identify(self.rewrite.path())?;
        match (self.identify(&self.staged_path)?, source) {
            (Missing, Before) => Ok(()),
            (After, _) => self.discard(After),
            (Before, After) => {
                before_exchange();
                self.roll_back_published()
            }
            (Foreign, Before | After) => self.restore_displaced(source),
            _ => Err(WorkspaceError::recovery_needed()),
        }
    }

    fn roll_back_published(&self) -> Result<(), WorkspaceError> {
        self.exchange()?;
        if self.identify(&self.staged_path)? == Entry::After {
            return self.discard(Entry::After);
        }
        if self.identify(self.rewrite.path())? == Entry::Before {
            // Return the racing write if the source still holds our restoration.
            // If another update wins this exchange, its displaced bytes remain in the stage.
            self.restore_displaced(Entry::Before)?;
        }
        Err(WorkspaceError::recovery_needed())
    }

    fn restore_displaced(&self, displaced: Entry) -> Result<(), WorkspaceError> {
        self.exchange()?;
        self.discard(displaced)
    }

    pub(super) fn finish(&self) -> Result<(), WorkspaceError> {
        self.discard(Entry::Before)
    }

    fn discard(&self, owned: Entry) -> Result<(), WorkspaceError> {
        let failed = WorkspaceError::recovery_needed;
        match self.identify(&self.staged_path)? {
            Entry::Missing => Ok(()),
            entry if entry == owned => {
                self.active
                    .root
                    .remove_file(&self.staged_path.0)
                    .map_err(|_| failed())?;
                self.sync()
            }
            _ => Err(failed()),
        }
    }

    fn exchange(&self) -> Result<(), WorkspaceError> {
        exchange(
            &self.active.root,
            Path::new(&self.rewrite.path().0),
            Path::new(&self.staged_path.0),
        )
        .map_err(|_| WorkspaceError::recovery_needed())?;
        self.sync()
    }

    fn sync(&self) -> Result<(), WorkspaceError> {
        let (parent, _) = note_directory(&self.active.root, self.rewrite.path())?;
        sync_directory(&parent)
    }
}

#[cfg(target_os = "macos")]
fn exchange(directory: &cap_std::fs::Dir, source: &Path, staged: &Path) -> io::Result<()> {
    use rustix::fs::{RenameFlags, renameat_with};

    // Darwin sys/stdio.h uses these flags to reject symlinks and path escapes.
    const NOFOLLOW_ANY: RenameFlags = RenameFlags::from_bits_retain(0x10);
    const RESOLVE_BENEATH: RenameFlags = RenameFlags::from_bits_retain(0x20);

    renameat_with(
        directory,
        source,
        directory,
        staged,
        RenameFlags::EXCHANGE | NOFOLLOW_ANY | RESOLVE_BENEATH,
    )
    .map_err(io::Error::from)
}

#[cfg(not(target_os = "macos"))]
fn exchange(_directory: &cap_std::fs::Dir, _source: &Path, _staged: &Path) -> io::Result<()> {
    Err(io::ErrorKind::Unsupported.into())
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use std::{fs, path::Path};

    use tempfile::TempDir;

    use super::*;
    use crate::workspace::{
        WorkspaceStore,
        deletion::{NoteRewrite, NoteVersion},
        draft::RangeEdit,
        open_campaign,
    };

    fn with_transfer(run: impl FnOnce(&Transfer<'_>, &Path)) {
        let temporary = TempDir::new().unwrap();
        let root = temporary.path().join("Campaign");
        fs::create_dir(&root).unwrap();
        let path = NotePath("Source.md".into());
        let note = root.join(&path.0);
        fs::write(&note, "[source]").unwrap();
        let store = WorkspaceStore::new(temporary.path().join("private/last.json"));
        open_campaign(&store, root).unwrap();
        let mut active = store.active().unwrap();
        let active = active.as_mut().unwrap();
        let request = NoteRewrite {
            base: NoteVersion {
                path,
                revision: Revision::of(b"[source]"),
            },
            changes: vec![RangeEdit {
                from_utf16: 0,
                to_utf16: 1,
                insert_lf: String::new(),
                line_endings: vec![],
            }],
        };
        let mut rewrite = Rewrite::plan(&store, active, request).unwrap();
        rewrite.stage = Some(rewrite.stage(active).unwrap());
        let transfer = rewrite.transfer(active).unwrap().unwrap();
        run(&transfer, &note);
    }

    fn save_external(note: &Path) {
        let temporary = note.with_file_name(".external-save");
        fs::write(&temporary, b"External editor").unwrap();
        fs::rename(temporary, note).unwrap();
    }

    #[test]
    fn preserves_bytes_written_after_the_publication_precheck() {
        with_transfer(|transfer, note| {
            assert!(!transfer.publish_with(|| save_external(note)).unwrap());
            transfer.rollback().unwrap();
            assert_eq!(fs::read(note).unwrap(), b"External editor");
        });
    }

    #[test]
    fn preserves_bytes_written_after_the_rollback_precheck() {
        with_transfer(|transfer, note| {
            assert!(transfer.publish().unwrap());
            let result = transfer.rollback_with(|| save_external(note));
            assert!(result.is_err());
            assert_eq!(fs::read(note).unwrap(), b"External editor");
        });
    }
}
