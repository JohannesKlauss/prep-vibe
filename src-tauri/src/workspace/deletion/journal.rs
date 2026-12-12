use std::{
    collections::{HashMap, HashSet},
    fs, io,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::workspace::record;

use super::{
    ActiveWorkspace, DeleteCheckpoint, DeleteEffects, DeleteNoteRequest, DeleteReceipt,
    DeleteRestoreError, NotePath, Revision, WorkspaceError, WorkspaceHandle, WorkspaceStore,
    incomplete,
    sidecar::{self, Sidecar},
    stale,
    trash::{self, FileIdentity, TrashContent, TrashError, TrashTarget},
    unavailable, verify_catalog,
};

#[derive(Deserialize, Serialize)]
pub(super) struct Intent {
    pub(super) workspace: WorkspaceHandle,
    pub(super) operation_id: Uuid,
    pub(super) deletion_id: Uuid,
    pub(super) target: NotePath,
    pub(super) observed: HashMap<NotePath, Revision>,
    pub(super) identity: FileIdentity,
    pub(super) trash_item: Option<PathBuf>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) sidecar: Option<Sidecar>,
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
        sidecar: Option<Sidecar>,
    ) -> Self {
        Self {
            workspace: request.workspace.clone(),
            operation_id: request.operation_id,
            deletion_id: Uuid::new_v4(),
            target: request.target.clone(),
            observed,
            identity,
            trash_item: None,
            sidecar,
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
            && self
                .sidecar
                .as_ref()
                .is_none_or(|asset| asset.trash_item.is_some())
    }

    pub(super) fn is_restored(&self) -> bool {
        self.restore.is_some_and(|restore| restore.finished)
    }

    pub(super) fn finished(&self) -> bool {
        self.completed() && self.restore.is_none_or(|restore| restore.finished)
    }

    pub(super) fn pending_image_target(&self) -> Option<&NotePath> {
        let unfinished = self
            .restore
            .map_or_else(|| !self.completed(), |restore| !restore.finished);
        (unfinished && self.sidecar.is_some()).then_some(&self.target)
    }

    pub(super) fn recovery_resolved(&self, active: &ActiveWorkspace) -> bool {
        if self.restore.is_some() {
            super::restoration::resolved_on_open(active, self)
        } else {
            self.completed() || self.rollback_unfinished_delete(active)
        }
    }

    fn unmoved(&self, active: &ActiveWorkspace) -> bool {
        trash::original_at_origin(active, self)
            && self.sidecar.as_ref().is_none_or(|asset| {
                asset.trash_item.is_none() && asset.original_at_origin(active, &self.target)
            })
    }

    fn rollback_unfinished_delete(&self, active: &ActiveWorkspace) -> bool {
        self.unmoved(active)
            || (self.trash_item.is_none()
                && trash::original_at_origin(active, self)
                && self
                    .sidecar
                    .as_ref()
                    .is_some_and(|asset| asset.trash_item.is_some())
                && super::restoration::return_sidecar(active, self).is_ok())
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
        for id in self.file_ids(&[".assets.json", ".restore.json", ".json"])? {
            let journal = self.record(id);
            if let Some(intent) = journal.read()? {
                intents.push((journal, intent));
            }
        }
        Ok(intents)
    }

    pub(super) fn clear_unmoved_target(
        &self,
        active: &mut ActiveWorkspace,
        target: &NotePath,
        operation: Uuid,
    ) -> Result<bool, WorkspaceError> {
        for (journal, intent) in self.records()? {
            if intent.operation_id == operation || !intent.pending_target(target) {
                continue;
            }

            if !intent.rollback_unfinished_delete(active) {
                return Ok(false);
            }
            journal.retire()?;
            active.set_image_reservation(intent.operation_id, None);
        }
        Ok(true)
    }
}

pub(super) struct DeleteJournal(PathBuf, Uuid);

impl DeleteJournal {
    fn assets_path(&self) -> PathBuf {
        self.0.with_extension("assets.json")
    }

    fn restore_path(&self) -> PathBuf {
        // Earlier builds only retire the original deletion journal filename.
        self.0.with_extension("restore.json")
    }

    fn current_record(&self) -> Result<Option<Vec<u8>>, WorkspaceError> {
        for path in [self.assets_path(), self.restore_path(), self.0.clone()] {
            if let Some(bytes) = read_record(&path)? {
                return Ok(Some(bytes));
            }
        }
        Ok(None)
    }

    pub(super) fn read(&self) -> Result<Option<Intent>, WorkspaceError> {
        let Some(bytes) = self.current_record()? else {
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
        let path = if intent.sidecar.is_some() {
            self.assets_path()
        } else if intent.restore.is_some() {
            self.restore_path()
        } else {
            self.0.clone()
        };
        let replace = intent.trash_item.is_some()
            || intent
                .sidecar
                .as_ref()
                .is_some_and(|asset| asset.trash_item.is_some());
        record::persist(&path, intent, replace)
    }

    pub(super) fn sync_publication(&self) -> Result<(), WorkspaceError> {
        record::sync_publication(&self.0)
    }

    pub(super) fn update_image_reservation(&self, active: &mut ActiveWorkspace) {
        match self.read() {
            Ok(intent) => active.set_image_reservation(
                self.1,
                intent.as_ref().and_then(Intent::pending_image_target),
            ),
            Err(_) => active.deletion_journal_unavailable = true,
        }
    }

    pub(super) fn move_to_trash(
        &self,
        active: &ActiveWorkspace,
        mut intent: Intent,
        effects: DeleteEffects<
            impl FnMut(TrashTarget<'_>) -> Result<PathBuf, TrashError>,
            impl FnMut(DeleteCheckpoint) -> Result<(), WorkspaceError>,
        >,
    ) -> Result<DeleteReceipt, DeleteRestoreError> {
        let DeleteEffects {
            trash: mut move_to_trash,
            mut checkpoint,
        } = effects;
        let target = &intent.target;
        checkpoint(DeleteCheckpoint::BeforeTrash)?;
        // The campaign lock excludes Prep Vibe writers that share this profile.
        // Recheck after syncing the intent because external editors don't take that lock.
        if let Err(error) = verify_catalog(active, &intent.observed) {
            self.retire_unmoved(active, &intent)?;
            return Err(error);
        }
        if !trash::original_at_origin(active, &intent) {
            self.retire_unmoved(active, &intent)?;
            return Err(stale(vec![target.clone()]));
        }

        self.trash_sidecar(active, &mut intent, &mut move_to_trash)?;
        let target = &intent.target;
        let path = active.root_path.join(&target.0);
        let approval = TrashTarget {
            path: &path,
            identity: intent.identity,
            content: TrashContent::Note(&intent.observed[target]),
        };
        let item = match move_to_trash(approval) {
            Ok(item) => item,
            Err(TrashError::TargetChanged) => {
                self.retire_unmoved(active, &intent)?;
                return Err(stale(vec![target.clone()]));
            }
            Err(_) if trash::original_at_origin(active, &intent) => {
                self.retire_unmoved(active, &intent)?;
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

    fn retire_unmoved(
        &self,
        active: &ActiveWorkspace,
        intent: &Intent,
    ) -> Result<(), DeleteRestoreError> {
        if intent.sidecar.is_some() && !intent.rollback_unfinished_delete(active) {
            return Err(incomplete(&intent.target));
        }
        self.retire()?;
        Ok(())
    }

    fn trash_sidecar(
        &self,
        active: &ActiveWorkspace,
        intent: &mut Intent,
        move_to_trash: &mut impl FnMut(TrashTarget<'_>) -> Result<PathBuf, TrashError>,
    ) -> Result<(), DeleteRestoreError> {
        let Some(sidecar) = &mut intent.sidecar else {
            return Ok(());
        };
        let note = &intent.target;
        if let Some(item) = sidecar.trashed_target() {
            return item.verify().map_err(|_| incomplete(note));
        }
        let origin = active.root_path.join(sidecar::path(note));
        let approval = sidecar.target(&origin);
        approval.verify().map_err(|_| incomplete(note))?;
        let item = move_to_trash(approval).map_err(|_| incomplete(note))?;
        if !approval.item_is_elsewhere() || sidecar.target(&item).verify().is_err() {
            return Err(incomplete(note));
        }
        sidecar.trash_item = Some(item);
        self.persist(intent).map_err(|_| incomplete(&intent.target))
    }

    pub(super) fn retire(&self) -> Result<(), WorkspaceError> {
        remove_record(&self.0)?;
        remove_record(&self.restore_path())?;
        remove_record(&self.assets_path())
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
