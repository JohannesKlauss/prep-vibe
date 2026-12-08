use std::{
    collections::{HashMap, HashSet},
    fs, io,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{
    ActiveWorkspace, DeleteNoteRequest, DeleteReceipt, DeleteRestoreError, NotePath, Revision,
    WorkspaceError, WorkspaceHandle, WorkspaceStore,
    rewrites::{self, Rewrite},
    trash::FileIdentity,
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
    #[serde(default)]
    pub(super) source_recovery_required: bool,
    #[serde(default)]
    pub(super) sources_rolled_back: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) restore: Option<Restoration>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(super) rewrites: Vec<Rewrite>,
}

#[derive(Deserialize, Serialize)]
pub(super) struct Restoration {
    pub(super) operation_id: Uuid,
    pub(super) finished: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(super) rewrites: Vec<Rewrite>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum StoredIntent {
    RewriteBatch { rewrite_batch: Intent },
    Legacy(Intent),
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
            source_recovery_required: false,
            sources_rolled_back: false,
            restore: None,
            rewrites: vec![],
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
            && self
                .rewrites
                .iter()
                .map(Rewrite::request)
                .eq(&request.rewrites)
    }

    fn pending_target(&self, target: &NotePath) -> bool {
        self.target == *target && self.trash_item.is_none()
    }

    pub(super) fn needs_source_recovery(&self) -> bool {
        self.source_recovery_required
    }

    pub(super) fn completed(&self) -> bool {
        self.trash_item.is_some() && !self.source_recovery_required
    }

    pub(super) fn is_restored(&self) -> bool {
        self.restore
            .as_ref()
            .is_some_and(|restore| restore.finished)
    }

    pub(super) fn operation_rewrites(&self) -> &[Rewrite] {
        self.restore
            .as_ref()
            .map_or(&self.rewrites, |restore| &restore.rewrites)
    }

    pub(super) fn operation_rewrites_mut(&mut self) -> &mut [Rewrite] {
        match &mut self.restore {
            Some(restore) => &mut restore.rewrites,
            None => &mut self.rewrites,
        }
    }

    fn operation_paths(&self) -> impl Iterator<Item = &NotePath> {
        std::iter::once(&self.target).chain(self.operation_rewrites().iter().map(Rewrite::path))
    }

    pub(super) fn unresolved_paths(&self) -> Vec<NotePath> {
        self.operation_paths().cloned().collect()
    }

    pub(super) fn unresolved(&self) -> DeleteRestoreError {
        rewrites::incomplete(self.unresolved_paths())
    }

    pub(super) fn settled(&self) -> bool {
        self.restore
            .as_ref()
            .map_or(self.completed(), |restore| restore.finished)
    }

    pub(super) fn receipt(&self) -> DeleteReceipt {
        DeleteReceipt {
            deletion_id: self.deletion_id,
            target: self.target.clone(),
            rewrites: self
                .rewrites
                .iter()
                .map(|rewrite| rewrite.committed().clone())
                .collect(),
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

    pub(super) fn check_pending_sources(
        &self,
        target: &NotePath,
        sources: &[super::NoteRewrite],
        except: &Intent,
    ) -> Result<(), DeleteRestoreError> {
        let paths: HashSet<_> = sources
            .iter()
            .map(|rewrite| &rewrite.base.path)
            .chain(std::iter::once(target))
            .collect();
        let records = self.records()?;
        let mut blocked: Vec<_> = records
            .iter()
            .map(|(_, intent)| intent)
            .filter(|intent| intent.operation_id != except.operation_id && !intent.settled())
            .flat_map(Intent::operation_paths)
            .filter(|path| paths.contains(path))
            .cloned()
            .collect();
        if blocked.is_empty() {
            return Ok(());
        }
        blocked.sort_by(|left, right| left.0.cmp(&right.0));
        blocked.dedup();

        Err(rewrites::incomplete(blocked))
    }

    pub(super) fn clear_unmoved_target(
        &self,
        active: &ActiveWorkspace,
        target: &NotePath,
        operation: Uuid,
    ) -> Result<(), DeleteRestoreError> {
        for (journal, mut intent) in self.records()? {
            if intent.operation_id == operation || !intent.pending_target(target) {
                continue;
            }

            super::roll_back_deletion(active, &journal, &mut intent)?;
            journal.retire().map_err(|_| intent.unresolved())?;
        }
        Ok(())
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
        let intent =
            match serde_json::from_slice(&bytes).map_err(|_| WorkspaceError::recovery_needed())? {
                StoredIntent::RewriteBatch { rewrite_batch } => rewrite_batch,
                StoredIntent::Legacy(intent) => intent,
            };
        if intent.operation_id != self.1 {
            return Err(WorkspaceError::recovery_needed());
        }
        if !intent.target.is_valid() || !intent.observed.contains_key(&intent.target) {
            return Err(WorkspaceError::recovery_needed());
        }
        Ok(Some(intent))
    }

    pub(super) fn create(&self, intent: &Intent) -> Result<(), WorkspaceError> {
        self.publish(intent, false)
    }

    pub(super) fn persist(&self, intent: &Intent) -> Result<(), WorkspaceError> {
        self.publish(intent, true)?;
        self.sync_publication()
    }

    fn publish(&self, intent: &Intent, replace: bool) -> Result<(), WorkspaceError> {
        let failed = WorkspaceError::recovery_needed;
        let directory = self.0.parent().ok_or_else(failed)?;
        let path = if intent.restore.is_some() {
            self.restore_path()
        } else {
            self.0.clone()
        };
        fs::create_dir_all(directory).map_err(|_| failed())?;
        let mut file = tempfile::NamedTempFile::new_in(directory).map_err(|_| failed())?;
        if intent.rewrites.is_empty() {
            serde_json::to_writer(&mut file, intent)
        } else {
            // Older versions must stop at a journal they cannot recover.
            serde_json::to_writer(&mut file, &HashMap::from([("rewrite_batch", intent)]))
        }
        .map_err(|_| failed())?;
        file.as_file().sync_all().map_err(|_| failed())?;
        if replace {
            file.persist(path).map_err(|_| failed())?;
        } else {
            file.persist_noclobber(path).map_err(|_| failed())?;
        }
        Ok(())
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

    pub(super) fn abandon_restore(&self) -> Result<(), WorkspaceError> {
        remove_record(&self.restore_path())?;
        self.sync_publication()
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
