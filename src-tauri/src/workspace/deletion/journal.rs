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
    rewrites::{self, Rewrite},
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
    #[serde(default)]
    source_recovery_required: bool,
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

    fn operation_rewrites_mut(&mut self) -> &mut [Rewrite] {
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

    fn settled(&self) -> bool {
        self.restore
            .as_ref()
            .map_or(self.completed(), |restore| restore.finished)
    }

    pub(super) fn recovery_paths(&self, active: &ActiveWorkspace) -> Vec<NotePath> {
        if self.restore.is_some() {
            return super::restoration::resolve_on_open(active, self);
        }
        if self.completed() {
            return vec![];
        }
        if self.trash_item.is_none() && trash::original_at_origin(active, self) {
            return rewrites::rollback(active, &self.rewrites);
        }

        self.unresolved_paths()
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
    ) -> Result<bool, WorkspaceError> {
        for (journal, intent) in self.records()? {
            if intent.operation_id == operation || !intent.pending_target(target) {
                continue;
            }

            if !intent.recovery_paths(active).is_empty() {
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

    pub(super) fn begin(
        &self,
        active: &ActiveWorkspace,
        intent: &mut Intent,
        mut staged: impl FnMut() -> Result<(), WorkspaceError>,
    ) -> Result<(), DeleteRestoreError> {
        self.publish(intent, false)?;
        self.sync_publication()?;
        if intent.operation_rewrites().is_empty() {
            return Ok(());
        }
        for rewrite in intent.operation_rewrites_mut() {
            rewrite.reserve(active)?;
        }
        self.persist(intent)?;
        for rewrite in intent.operation_rewrites_mut() {
            rewrite.stage(active)?;
            staged()?;
            rewrite.allow_exchange();
        }

        Ok(self.persist(intent)?)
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
        serde_json::to_writer(&mut file, intent).map_err(|_| failed())?;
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
        let written_versions = self.publish_sources(active, &intent, &mut checkpoint)?;
        Self::verify_move_ready(active, &intent, &written_versions, &mut checkpoint)
            .map_err(|error| self.abort(active, &intent.rewrites, error))?;

        let item = self.trash_original(active, &intent, move_to_trash)?;
        checkpoint(DeleteCheckpoint::AfterTrash).map_err(|_| intent.unresolved())?;
        if !trash::verifies_move(active, &intent, &item) {
            return Err(intent.unresolved());
        }

        intent.trash_item = Some(item);
        self.finish_deletion(active, intent, &mut checkpoint)
    }

    fn publish_sources(
        &self,
        active: &ActiveWorkspace,
        intent: &Intent,
        checkpoint: &mut impl FnMut(DeleteCheckpoint) -> Result<(), WorkspaceError>,
    ) -> Result<HashMap<NotePath, Revision>, DeleteRestoreError> {
        let mut versions = intent.observed.clone();

        for rewrite in &intent.rewrites {
            checkpoint(DeleteCheckpoint::BeforeSource)
                .map_err(DeleteRestoreError::from)
                .and_then(|()| {
                    rewrite.publish(active, || {
                        checkpoint(DeleteCheckpoint::BeforeSourceExchange)
                    })
                })
                .map_err(|error| self.abort(active, &intent.rewrites, error))?;

            versions.insert(
                rewrite.path().clone(),
                rewrite.committed().snapshot.revision.clone(),
            );
            checkpoint(DeleteCheckpoint::AfterSource).map_err(|_| intent.unresolved())?;
        }

        Ok(versions)
    }

    fn verify_move_ready(
        active: &ActiveWorkspace,
        intent: &Intent,
        versions: &HashMap<NotePath, Revision>,
        checkpoint: &mut impl FnMut(DeleteCheckpoint) -> Result<(), WorkspaceError>,
    ) -> Result<(), DeleteRestoreError> {
        checkpoint(DeleteCheckpoint::BeforeTrash)?;
        // Other editors do not participate in the campaign lock.
        verify_catalog(active, versions)?;
        let changed = rewrites::unverified(active, &intent.rewrites);
        if !changed.is_empty() {
            return Err(stale(changed));
        }
        if !trash::original_at_origin(active, intent) {
            return Err(stale(vec![intent.target.clone()]));
        }

        Ok(())
    }

    fn trash_original(
        &self,
        active: &ActiveWorkspace,
        intent: &Intent,
        move_to_trash: impl FnOnce(TrashTarget<'_>) -> Result<PathBuf, TrashError>,
    ) -> Result<PathBuf, DeleteRestoreError> {
        let target = &intent.target;
        let path = active.root_path.join(&target.0);
        let approval = TrashTarget {
            path: &path,
            identity: intent.identity,
            revision: &intent.observed[target],
        };
        match move_to_trash(approval) {
            Ok(item) => Ok(item),
            Err(TrashError::TargetChanged) => {
                Err(self.abort(active, &intent.rewrites, stale(vec![target.clone()])))
            }
            Err(_) if trash::original_at_origin(active, intent) => {
                Err(self.abort(active, &intent.rewrites, unavailable(target)))
            }
            Err(_) => Err(intent.unresolved()),
        }
    }

    fn finish_deletion(
        &self,
        active: &ActiveWorkspace,
        mut intent: Intent,
        checkpoint: &mut impl FnMut(DeleteCheckpoint) -> Result<(), WorkspaceError>,
    ) -> Result<DeleteReceipt, DeleteRestoreError> {
        intent.source_recovery_required = !intent.rewrites.is_empty();
        self.persist(&intent).map_err(|_| intent.unresolved())?;
        if intent.needs_source_recovery() {
            checkpoint(DeleteCheckpoint::BeforeSourceCleanup).map_err(|_| intent.unresolved())?;
            self.resume_deletion(active, &mut intent)?;
        }

        Ok(intent.receipt())
    }

    pub(super) fn resume_deletion(
        &self,
        active: &ActiveWorkspace,
        intent: &mut Intent,
    ) -> Result<(), DeleteRestoreError> {
        let item = intent
            .trash_item
            .as_ref()
            .ok_or_else(|| intent.unresolved())?;
        if !trash::verifies_move(active, intent, item) {
            return Err(intent.unresolved());
        }
        self.sync_publication().map_err(|_| intent.unresolved())?;
        let paths = rewrites::finish(active, &intent.rewrites);
        if !paths.is_empty() {
            return Err(rewrites::incomplete(paths));
        }

        intent.source_recovery_required = false;
        self.persist(intent).map_err(|_| intent.unresolved())
    }

    pub(super) fn recover_on_open(
        &self,
        active: &ActiveWorkspace,
        intent: &mut Intent,
    ) -> Vec<NotePath> {
        if !intent.needs_source_recovery() {
            return intent.recovery_paths(active);
        }
        match self.resume_deletion(active, intent) {
            Ok(()) => vec![],
            Err(DeleteRestoreError::Operation(super::DeleteFailure::RecoveryIncomplete {
                paths,
                ..
            })) => paths,
            Err(_) => intent.unresolved_paths(),
        }
    }

    fn abort(
        &self,
        active: &ActiveWorkspace,
        changes: &[Rewrite],
        error: DeleteRestoreError,
    ) -> DeleteRestoreError {
        let unresolved = rewrites::rollback(active, changes);
        if !unresolved.is_empty() {
            return rewrites::incomplete(unresolved);
        }
        self.retire()
            .map_or_else(DeleteRestoreError::from, |()| error)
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
