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
    incomplete, incomplete_cleanup,
    rewrite::{self, Rewrite},
    stale,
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
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(super) cleanup: Vec<Rewrite>,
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
            cleanup: Vec::new(),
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
            && self
                .cleanup
                .iter()
                .map(|rewrite| &rewrite.request)
                .eq(&request.rewrites)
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

    fn has_valid_catalog(&self) -> bool {
        self.target.is_valid()
            && self.observed.contains_key(&self.target)
            && self.has_valid_rewrites()
    }

    fn has_valid_rewrites(&self) -> bool {
        let mut paths = HashSet::new();
        self.cleanup.iter().all(|rewrite| {
            rewrite.path() != &self.target
                && rewrite.is_valid(&self.observed)
                && paths.insert(rewrite.path())
        })
    }

    pub(super) fn recovery_paths(&self, active: &ActiveWorkspace) -> Vec<NotePath> {
        if self.restore.is_some() {
            if super::restoration::resolved_on_open(active, self) {
                Vec::new()
            } else {
                vec![self.target.clone()]
            }
        } else if self.completed() {
            rewrite::finish(active, &self.cleanup)
        } else {
            let mut paths = rewrite::rollback(active, &self.cleanup);
            if !trash::original_at_origin(active, self) {
                paths.push(self.target.clone());
            }
            paths
        }
    }

    pub(super) fn receipt(
        &self,
        active: &mut ActiveWorkspace,
        fresh: bool,
    ) -> Result<DeleteReceipt, WorkspaceError> {
        Ok(DeleteReceipt {
            deletion_id: self.deletion_id,
            target: self.target.clone(),
            rewrites: self
                .cleanup
                .iter()
                .map(|rewrite| rewrite.committed(active, fresh))
                .collect::<Result<_, _>>()?,
        })
    }

    fn rewritten_versions(&self) -> Result<HashMap<NotePath, Revision>, WorkspaceError> {
        let mut versions = self.observed.clone();
        for rewrite in &self.cleanup {
            versions.insert(rewrite.path().clone(), rewrite.updated_revision()?);
        }
        Ok(versions)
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
    ) -> Result<(), DeleteRestoreError> {
        for (journal, intent) in self.records()? {
            if intent.operation_id == operation || !intent.pending_target(target) {
                continue;
            }

            journal.recover_unmoved(active, &intent)?;
        }
        Ok(())
    }
}

pub(super) struct DeleteJournal(PathBuf, Uuid);

struct FailedDeletion {
    error: DeleteRestoreError,
    preserve_intent: bool,
}

impl FailedDeletion {
    fn rejected(error: DeleteRestoreError) -> Self {
        Self {
            error,
            preserve_intent: false,
        }
    }

    fn unconfirmed(target: &NotePath) -> Self {
        Self {
            error: incomplete(target),
            preserve_intent: true,
        }
    }
}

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
        if intent.operation_id != self.1 || !intent.has_valid_catalog() {
            return Err(WorkspaceError::recovery_needed());
        }
        Ok(Some(intent))
    }

    pub(super) fn persist(&self, intent: &Intent) -> Result<(), WorkspaceError> {
        self.write(intent, intent.completed())
    }

    pub(super) fn persist_progress(&self, intent: &Intent) -> Result<(), WorkspaceError> {
        self.write(intent, true)
    }

    fn write(&self, intent: &Intent, replace: bool) -> Result<(), WorkspaceError> {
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
        if replace {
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

    pub(super) fn commit_deletion(
        &self,
        active: &mut ActiveWorkspace,
        mut intent: Intent,
        mut effects: DeleteEffects<
            impl FnOnce(TrashTarget<'_>) -> Result<PathBuf, TrashError>,
            impl FnMut(DeleteCheckpoint) -> Result<(), WorkspaceError>,
        >,
    ) -> Result<DeleteReceipt, DeleteRestoreError> {
        for index in 0..intent.cleanup.len() {
            #[cfg(feature = "native-test")]
            if let Err(error) = (effects.checkpoint)(DeleteCheckpoint::BeforeRewrite(index)) {
                return Err(self.fail(active, &intent, FailedDeletion::rejected(error.into())));
            }
            if let Err(error) = rewrite::publish_one(active, index, &mut intent, self) {
                return Err(self.fail(active, &intent, FailedDeletion::rejected(error)));
            }
            #[cfg(feature = "native-test")]
            (effects.checkpoint)(DeleteCheckpoint::AfterRewrite(index))?;
        }
        (effects.checkpoint)(DeleteCheckpoint::BeforeTrash)?;
        self.move_to_trash(active, intent, effects)
    }

    fn move_to_trash(
        &self,
        active: &mut ActiveWorkspace,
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
        // The campaign lock excludes Prep Vibe writers that share this profile.
        // Recheck after syncing the intent because external editors don't take that lock.
        if let Err(error) = verify_catalog(active, &intent.rewritten_versions()?) {
            return Err(self.fail(active, &intent, FailedDeletion::rejected(error)));
        }
        if !trash::original_at_origin(active, &intent) {
            return Err(self.fail(
                active,
                &intent,
                FailedDeletion::rejected(stale(vec![target.clone()])),
            ));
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
                return Err(self.fail(
                    active,
                    &intent,
                    FailedDeletion::rejected(stale(vec![target.clone()])),
                ));
            }
            Err(_) if trash::original_at_origin(active, &intent) => {
                return Err(self.fail(
                    active,
                    &intent,
                    FailedDeletion::rejected(unavailable(target)),
                ));
            }
            Err(_) => return Err(self.fail(active, &intent, FailedDeletion::unconfirmed(target))),
        };
        checkpoint(DeleteCheckpoint::AfterTrash).map_err(|_| incomplete(target))?;
        if !trash::verifies_move(active, &intent, &item) {
            return Err(self.fail(active, &intent, FailedDeletion::unconfirmed(target)));
        }
        intent.trash_item = Some(item);
        self.persist(&intent).map_err(|_| incomplete(target))?;
        let paths = rewrite::finish(active, &intent.cleanup);
        if !paths.is_empty() {
            return Err(incomplete_cleanup(paths));
        }
        Ok(intent.receipt(active, true)?)
    }

    pub(super) fn recover_unmoved(
        &self,
        active: &ActiveWorkspace,
        intent: &Intent,
    ) -> Result<(), DeleteRestoreError> {
        let paths = rewrite::rollback(active, &intent.cleanup);
        if !paths.is_empty() {
            return Err(incomplete_cleanup(paths));
        }
        if !trash::original_at_origin(active, intent) {
            return Err(incomplete(&intent.target));
        }
        self.retire()?;
        Ok(())
    }

    fn fail(
        &self,
        active: &ActiveWorkspace,
        intent: &Intent,
        failure: FailedDeletion,
    ) -> DeleteRestoreError {
        let mut paths = rewrite::rollback(active, &intent.cleanup);
        if !paths.is_empty() {
            if failure.preserve_intent {
                paths.push(intent.target.clone());
            }
            return incomplete_cleanup(paths);
        }
        if !failure.preserve_intent
            && let Err(failure) = self.retire()
        {
            return failure.into();
        }
        failure.error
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
