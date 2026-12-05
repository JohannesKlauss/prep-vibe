use std::{fs, path::PathBuf};

use uuid::Uuid;

use super::{
    ActiveWorkspace, CreateIntent, Phase, WorkspaceError, WorkspaceStore, draft, metadata,
    notes_directory, sync_directory,
};

pub(super) struct Journal(PathBuf);

impl Journal {
    pub(super) fn finish(
        &self,
        active: &ActiveWorkspace,
        intent: &mut CreateIntent,
    ) -> Result<(), WorkspaceError> {
        intent.phase = Phase::Complete;
        self.persist(intent, true)?;
        let _ = self.retire(active, intent);
        Ok(())
    }

    pub(super) fn directory(store: &WorkspaceStore) -> Result<PathBuf, WorkspaceError> {
        store
            .last_file
            .parent()
            .map(|directory| directory.join("create-intents"))
            .ok_or_else(WorkspaceError::recovery_needed)
    }

    pub(super) fn new(
        store: &WorkspaceStore,
        active: &ActiveWorkspace,
        id: &str,
    ) -> Result<Self, WorkspaceError> {
        let directory = Self::directory(store)?;
        Ok(Self(
            directory.join(format!("{}-{id}.json", active.recovery_key)),
        ))
    }

    pub(super) fn persist(
        &self,
        intent: &CreateIntent,
        replace: bool,
    ) -> Result<(), WorkspaceError> {
        let failed = WorkspaceError::recovery_needed;
        let directory = self.0.parent().ok_or_else(failed)?;
        fs::create_dir_all(directory).map_err(|_| failed())?;
        let mut file = tempfile::NamedTempFile::new_in(directory).map_err(|_| failed())?;
        serde_json::to_writer(&mut file, intent).map_err(|_| failed())?;
        file.as_file().sync_all().map_err(|_| failed())?;
        if replace {
            file.persist(&self.0).map_err(|_| failed())?;
        } else {
            file.persist_noclobber(&self.0).map_err(|_| failed())?;
        }
        fs::File::open(directory)
            .and_then(|directory| directory.sync_all())
            .map_err(|_| failed())?;
        let parent = directory.parent().ok_or_else(failed)?;
        fs::File::open(parent)
            .and_then(|directory| directory.sync_all())
            .map_err(|_| failed())
    }

    pub(super) fn retire(
        &self,
        active: &ActiveWorkspace,
        intent: &CreateIntent,
    ) -> Result<(), WorkspaceError> {
        if let Ok(directory) = notes_directory(active, &intent.target, intent.note_type, false) {
            let stage = intent.stage_name();
            if metadata(&directory, &stage)?.is_some_and(|info| info.is_file())
                && directory
                    .read(&stage)
                    .is_ok_and(|bytes| bytes == intent.target_markdown.as_bytes())
            {
                directory
                    .remove_file(&stage)
                    .map_err(|_| draft::write_failed())?;
                sync_directory(&directory)?;
            }
        }
        fs::remove_file(&self.0).map_err(|_| WorkspaceError::recovery_needed())?;
        Ok(())
    }

    pub(super) fn read(
        entry: fs::DirEntry,
        prefix: &str,
    ) -> Result<Option<(Self, CreateIntent)>, WorkspaceError> {
        let name = entry.file_name();
        let Some(id) = name
            .to_str()
            .and_then(|name| name.strip_prefix(prefix))
            .and_then(|name| name.strip_suffix(".json"))
        else {
            return Ok(None);
        };
        let failed = WorkspaceError::recovery_needed;
        let journal = Self(entry.path());
        let bytes = fs::read(&journal.0).map_err(|_| failed())?;
        let intent: CreateIntent = serde_json::from_slice(&bytes).map_err(|_| failed())?;
        let matches_file_name = intent.id == id && Uuid::parse_str(id).is_ok();
        let has_valid_paths = intent.source.is_valid() && intent.target.is_valid();
        if !matches_file_name || !has_valid_paths {
            return Err(failed());
        }
        Ok(Some((journal, intent)))
    }
}
