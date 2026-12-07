use std::{
    collections::HashMap,
    fs, io,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{
    ActiveWorkspace, DeleteCheckpoint, DeleteEffects, DeleteNoteRequest, DeleteReceipt,
    DeleteRestoreError, NotePath, Revision, WorkspaceError, WorkspaceHandle, WorkspaceStore,
    incomplete,
    trash::{self, FileIdentity},
    unavailable,
};

#[derive(Deserialize, Serialize)]
pub(super) struct Intent {
    workspace: WorkspaceHandle,
    operation_id: Uuid,
    deletion_id: Uuid,
    pub(super) target: NotePath,
    pub(super) observed: HashMap<NotePath, Revision>,
    pub(super) identity: FileIdentity,
    pub(super) trash_item: Option<PathBuf>,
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

    pub(super) fn receipt(&self) -> DeleteReceipt {
        DeleteReceipt {
            deletion_id: self.deletion_id,
            target: self.target.clone(),
            rewrites: vec![],
        }
    }
}

pub(super) struct DeleteJournal(PathBuf, Uuid);

impl DeleteJournal {
    fn directory(store: &WorkspaceStore) -> Result<PathBuf, WorkspaceError> {
        store
            .last_file
            .parent()
            .map(|path| path.join("delete-intents"))
            .ok_or_else(WorkspaceError::recovery_needed)
    }

    pub(super) fn new(
        store: &WorkspaceStore,
        active: &ActiveWorkspace,
        operation: Uuid,
    ) -> Result<Self, WorkspaceError> {
        let filename = format!("{}-{operation}.json", active.recovery_key);
        Ok(Self(Self::directory(store)?.join(filename), operation))
    }

    pub(super) fn read(&self) -> Result<Option<Intent>, WorkspaceError> {
        let bytes = match fs::read(&self.0) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(WorkspaceError::recovery_needed()),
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

    pub(super) fn read_campaign(
        store: &WorkspaceStore,
        active: &ActiveWorkspace,
    ) -> Result<Vec<(Self, Intent)>, WorkspaceError> {
        let entries = match fs::read_dir(Self::directory(store)?) {
            Ok(entries) => entries,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(vec![]),
            Err(_) => return Err(WorkspaceError::recovery_needed()),
        };
        let prefix = format!("{}-", active.recovery_key);
        let mut intents = Vec::new();
        for entry in entries {
            let entry = entry.map_err(|_| WorkspaceError::recovery_needed())?;
            let name = entry.file_name();
            let id = name
                .to_str()
                .and_then(|name| name.strip_prefix(&prefix))
                .and_then(|name| name.strip_suffix(".json"))
                .and_then(|id| Uuid::parse_str(id).ok());
            if let Some(id) = id {
                let journal = Self(entry.path(), id);
                if let Some(intent) = journal.read()? {
                    intents.push((journal, intent));
                }
            }
        }
        Ok(intents)
    }

    pub(super) fn clear_unmoved_target(
        store: &WorkspaceStore,
        active: &ActiveWorkspace,
        target: &NotePath,
        operation: Uuid,
    ) -> Result<bool, WorkspaceError> {
        for (journal, intent) in Self::read_campaign(store, active)? {
            if intent.operation_id == operation || !intent.pending_target(target) {
                continue;
            }

            if !trash::at_origin(active, &intent) {
                return Ok(false);
            }
            journal.retire()?;
        }
        Ok(true)
    }

    pub(super) fn persist(&self, intent: &Intent) -> Result<(), WorkspaceError> {
        let failed = WorkspaceError::recovery_needed;
        let directory = self.0.parent().ok_or_else(failed)?;
        fs::create_dir_all(directory).map_err(|_| failed())?;
        let mut file = tempfile::NamedTempFile::new_in(directory).map_err(|_| failed())?;
        serde_json::to_writer(&mut file, intent).map_err(|_| failed())?;
        file.as_file().sync_all().map_err(|_| failed())?;
        if intent.completed() {
            file.persist(&self.0).map_err(|_| failed())?;
        } else {
            file.persist_noclobber(&self.0).map_err(|_| failed())?;
        }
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
            impl FnOnce(&Path, FileIdentity) -> io::Result<PathBuf>,
            impl FnMut(DeleteCheckpoint) -> Result<(), WorkspaceError>,
        >,
    ) -> Result<DeleteReceipt, DeleteRestoreError> {
        let DeleteEffects {
            trash: move_to_trash,
            mut checkpoint,
        } = effects;
        let target = &intent.target;
        checkpoint(DeleteCheckpoint::BeforeTrash)?;
        if !trash::at_origin(active, &intent) {
            return Err(incomplete(target));
        }
        let item = match move_to_trash(&active.root_path.join(&target.0), intent.identity) {
            Ok(item) => item,
            Err(_) if trash::at_origin(active, &intent) => {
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
        fs::remove_file(&self.0).map_err(|_| WorkspaceError::recovery_needed())
    }
}
