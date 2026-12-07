use std::{
    collections::{HashMap, HashSet},
    fs, io,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{
    ActiveWorkspace, DeleteCheckpoint, DeleteEffects, DeleteNoteRequest, DeleteReceipt,
    DeleteRestoreError, NotePath, Revision, WorkspaceError, WorkspaceHandle, WorkspaceStore,
    incomplete, stale,
    trash::{self, FileIdentity, TrashError, TrashTarget},
    unavailable, verify_catalog,
};

#[derive(Deserialize, Serialize)]
pub(super) struct Intent {
    pub(super) workspace: WorkspaceHandle,
    operation_id: Uuid,
    pub(super) deletion_id: Uuid,
    pub(super) target: NotePath,
    pub(super) observed: HashMap<NotePath, Revision>,
    pub(super) identity: FileIdentity,
    pub(super) trash_item: Option<PathBuf>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) restore: Option<Restoration>,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
pub(super) struct Restoration {
    pub(super) operation_id: Uuid,
    pub(super) finished: bool,
}

impl Intent {
    pub(super) fn new(
        request: &DeleteNoteRequest,
        observed: HashMap<NotePath, Revision>,
        identity: FileIdentity,
    ) -> Self {
        Self {
            workspace: request.workspace.clone(),
            operation_id: request.operation_id,
            deletion_id: Uuid::new_v4(),
            target: request.target.clone(),
            observed,
            identity,
            trash_item: None,
            restore: None,
        }
    }

    pub(super) fn matches(
        &self,
        request: &DeleteNoteRequest,
        observed: &HashMap<NotePath, Revision>,
    ) -> bool {
        self.workspace == request.workspace
            && self.target == request.target
            && &self.observed == observed
    }

    fn pending_target(&self, target: &NotePath) -> bool {
        self.target == *target && !self.completed()
    }

    pub(super) fn completed(&self) -> bool {
        self.trash_item.is_some()
    }

    pub(super) fn is_restored(&self) -> bool {
        self.restore.is_some_and(|restore| restore.finished)
    }

    pub(super) fn recovery_resolved(&self, active: &ActiveWorkspace) -> bool {
        if self.restore.is_some() {
            super::restoration::resolved_on_open(active, self)
        } else {
            self.completed() || trash::original_at_origin(active, self)
        }
    }

    pub(super) fn receipt(&self) -> DeleteReceipt {
        DeleteReceipt {
            deletion_id: self.deletion_id,
            target: self.target.clone(),
            rewrites: vec![],
        }
    }
}

pub(super) struct CampaignJournal {
    directory: PathBuf,
    key: String,
    _lock: fs::File,
}

pub(in crate::workspace) struct DeletionSession {
    path: PathBuf,
    lock: fs::File,
}

impl Drop for DeletionSession {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

impl CampaignJournal {
    pub(super) fn try_open(
        store: &WorkspaceStore,
        active: &ActiveWorkspace,
    ) -> Result<Option<Self>, WorkspaceError> {
        let failed = WorkspaceError::recovery_needed;
        let profile = store.last_file.parent().ok_or_else(failed)?;
        let lock = store.campaign_lock(active)?;
        match lock.try_lock() {
            Ok(()) => Ok(Some(Self {
                directory: profile.join("delete-intents"),
                key: active.recovery_key.clone(),
                _lock: lock,
            })),
            Err(fs::TryLockError::WouldBlock) => Ok(None),
            Err(fs::TryLockError::Error(_)) => Err(failed()),
        }
    }

    pub(super) fn for_deletion(
        store: &WorkspaceStore,
        active: &ActiveWorkspace,
    ) -> Result<Self, WorkspaceError> {
        Self::try_open(store, active)?.ok_or(WorkspaceError::RecoveryNeeded {
            message: "Prep Vibe is updating this campaign. Try Delete again.",
        })
    }

    pub(super) fn record(&self, operation: Uuid) -> DeleteJournal {
        let filename = format!("{}-{operation}.json", self.key);
        DeleteJournal(self.directory.join(filename), operation)
    }

    fn session_path(&self, workspace: &WorkspaceHandle) -> Result<PathBuf, WorkspaceError> {
        let id = Uuid::parse_str(&workspace.0).map_err(|_| WorkspaceError::recovery_needed())?;
        Ok(self.directory.join(format!("{}-{id}.lock", self.key)))
    }

    pub(super) fn hold_session(
        &self,
        workspace: &WorkspaceHandle,
    ) -> Result<DeletionSession, WorkspaceError> {
        let failed = WorkspaceError::recovery_needed;
        let path = self.session_path(workspace)?;
        fs::create_dir_all(&self.directory).map_err(|_| failed())?;
        let lock = fs::File::create_new(&path).map_err(|_| failed())?;
        let session = DeletionSession { path, lock };
        session.lock.try_lock().map_err(|_| failed())?;
        Ok(session)
    }

    pub(super) fn session_is_live(
        &self,
        workspace: &WorkspaceHandle,
    ) -> Result<bool, WorkspaceError> {
        let failed = WorkspaceError::recovery_needed;
        let path = self.session_path(workspace)?;
        let file = match fs::File::open(&path) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
            Err(_) => return Err(failed()),
        };
        match file.try_lock() {
            Ok(()) => {
                let _ = fs::remove_file(&path);
                Ok(false)
            }
            Err(fs::TryLockError::WouldBlock) => Ok(true),
            Err(fs::TryLockError::Error(_)) => Err(failed()),
        }
    }

    pub(super) fn prune_stale_sessions(&self) -> Result<(), WorkspaceError> {
        for id in self.file_ids(&[".lock"])? {
            self.session_is_live(&WorkspaceHandle(id.to_string()))?;
        }
        Ok(())
    }

    fn file_ids(&self, suffixes: &[&str]) -> Result<HashSet<Uuid>, WorkspaceError> {
        let entries = match fs::read_dir(&self.directory) {
            Ok(entries) => entries,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(HashSet::new()),
            Err(_) => return Err(WorkspaceError::recovery_needed()),
        };
        let prefix = format!("{}-", self.key);
        let mut ids = HashSet::new();
        for entry in entries {
            let entry = entry.map_err(|_| WorkspaceError::recovery_needed())?;
            let name = entry.file_name();
            let id = name
                .to_str()
                .and_then(|name| name.strip_prefix(&prefix))
                .and_then(|name| suffixes.iter().find_map(|suffix| name.strip_suffix(suffix)))
                .and_then(|id| Uuid::parse_str(id).ok());
            if let Some(id) = id {
                ids.insert(id);
            }
        }
        Ok(ids)
    }

    pub(super) fn records(&self) -> Result<Vec<(DeleteJournal, Intent)>, WorkspaceError> {
        let mut intents = Vec::new();
        for id in self.file_ids(&[".restore.json", ".json"])? {
            let journal = self.record(id);
            if let Some(intent) = journal.read()? {
                intents.push((journal, intent));
            }
        }
        Ok(intents)
    }

    pub(super) fn clear_unmoved_target(
        &self,
        active: &ActiveWorkspace,
        target: &NotePath,
        operation: Uuid,
    ) -> Result<bool, WorkspaceError> {
        for (journal, intent) in self.records()? {
            if intent.operation_id == operation || !intent.pending_target(target) {
                continue;
            }

            if !trash::original_at_origin(active, &intent) {
                return Ok(false);
            }
            journal.retire()?;
        }
        Ok(true)
    }
}

pub(super) struct DeleteJournal(PathBuf, Uuid);

impl DeleteJournal {
    fn restore_path(&self) -> PathBuf {
        // Earlier builds only retire the original deletion journal filename.
        self.0.with_extension("restore.json")
    }

    pub(super) fn read(&self) -> Result<Option<Intent>, WorkspaceError> {
        let bytes = match read_record(&self.restore_path())? {
            Some(bytes) => Some(bytes),
            None => read_record(&self.0)?,
        };
        let Some(bytes) = bytes else {
            return Ok(None);
        };
        let intent: Intent =
            serde_json::from_slice(&bytes).map_err(|_| WorkspaceError::recovery_needed())?;
        if intent.operation_id != self.1 {
            return Err(WorkspaceError::recovery_needed());
        }
        if !intent.target.is_valid() || !intent.observed.contains_key(&intent.target) {
            return Err(WorkspaceError::recovery_needed());
        }
        Ok(Some(intent))
    }

    pub(super) fn persist(&self, intent: &Intent) -> Result<(), WorkspaceError> {
        let failed = WorkspaceError::recovery_needed;
        let directory = self.0.parent().ok_or_else(failed)?;
        let path = if intent.restore.is_some() {
            self.restore_path()
        } else {
            self.0.clone()
        };
        fs::create_dir_all(directory).map_err(|_| failed())?;
        let mut file = tempfile::NamedTempFile::new_in(directory).map_err(|_| failed())?;
        serde_json::to_writer(&mut file, intent).map_err(|_| failed())?;
        file.as_file().sync_all().map_err(|_| failed())?;
        if intent.completed() {
            file.persist(path).map_err(|_| failed())?;
        } else {
            file.persist_noclobber(path).map_err(|_| failed())?;
        }
        self.sync_publication()
    }

    pub(super) fn sync_publication(&self) -> Result<(), WorkspaceError> {
        let failed = WorkspaceError::recovery_needed;
        let directory = self.0.parent().ok_or_else(failed)?;
        fs::File::open(directory)
            .and_then(|dir| dir.sync_all())
            .map_err(|_| failed())?;
        let parent = directory.parent().ok_or_else(failed)?;
        fs::File::open(parent)
            .and_then(|dir| dir.sync_all())
            .map_err(|_| failed())
    }

    pub(super) fn move_to_trash(
        &self,
        active: &ActiveWorkspace,
        mut intent: Intent,
        effects: DeleteEffects<
            impl FnOnce(TrashTarget<'_>) -> Result<PathBuf, TrashError>,
            impl FnMut(DeleteCheckpoint) -> Result<(), WorkspaceError>,
        >,
    ) -> Result<DeleteReceipt, DeleteRestoreError> {
        let DeleteEffects {
            trash: move_to_trash,
            mut checkpoint,
        } = effects;
        let target = &intent.target;
        checkpoint(DeleteCheckpoint::BeforeTrash)?;
        // The campaign lock excludes Prep Vibe writers that share this profile.
        // Recheck after syncing the intent because external editors don't take that lock.
        if let Err(error) = verify_catalog(active, &intent.observed) {
            self.retire()?;
            return Err(error);
        }
        if !trash::original_at_origin(active, &intent) {
            self.retire()?;
            return Err(stale(vec![target.clone()]));
        }

        let path = active.root_path.join(&target.0);
        let approval = TrashTarget {
            path: &path,
            identity: intent.identity,
            revision: &intent.observed[target],
        };
        let item = match move_to_trash(approval) {
            Ok(item) => item,
            Err(TrashError::TargetChanged) => {
                self.retire()?;
                return Err(stale(vec![target.clone()]));
            }
            Err(_) if trash::original_at_origin(active, &intent) => {
                self.retire()?;
                return Err(unavailable(target));
            }
            Err(_) => return Err(incomplete(target)),
        };
        checkpoint(DeleteCheckpoint::AfterTrash).map_err(|_| incomplete(target))?;
        if !trash::verifies_move(active, &intent, &item) {
            return Err(incomplete(target));
        }
        intent.trash_item = Some(item);
        self.persist(&intent).map_err(|_| incomplete(target))?;
        Ok(intent.receipt())
    }

    pub(super) fn retire(&self) -> Result<(), WorkspaceError> {
        remove_record(&self.0)?;
        remove_record(&self.restore_path())
    }
}

fn read_record(path: &Path) -> Result<Option<Vec<u8>>, WorkspaceError> {
    match fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err(WorkspaceError::recovery_needed()),
    }
}

fn remove_record(path: &Path) -> Result<(), WorkspaceError> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err(WorkspaceError::recovery_needed()),
    }
}
