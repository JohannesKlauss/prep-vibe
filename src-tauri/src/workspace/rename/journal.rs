use std::{fs, io, path::PathBuf};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{ActiveWorkspace, Intent, RenameReceipt, WorkspaceError, WorkspaceStore};
use crate::workspace::record;

#[derive(Deserialize, Serialize)]
pub(super) struct Record {
    pub(super) fingerprint: String,
    pub(super) state: State,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "phase", content = "value", rename_all = "kebab-case")]
pub(super) enum State {
    Pending(Intent),
    PendingWithImages(Intent),
    Complete(RenameReceipt),
}

pub(super) struct Journal {
    directory: PathBuf,
    prefix: String,
}

impl Journal {
    pub(super) fn new(
        store: &WorkspaceStore,
        active: &ActiveWorkspace,
    ) -> Result<Self, WorkspaceError> {
        let failed = WorkspaceError::recovery_needed;
        let directory = store
            .last_file
            .parent()
            .ok_or_else(failed)?
            .join("rename-intents");
        Ok(Self {
            directory,
            prefix: format!("{}-", active.recovery_key),
        })
    }

    pub(super) fn operation(&self, id: Uuid) -> OperationJournal {
        OperationJournal {
            id,
            path: self.directory.join(format!("{}{id}.json", self.prefix)),
        }
    }

    pub(super) fn operations(&self) -> Result<Vec<OperationJournal>, WorkspaceError> {
        let failed = WorkspaceError::recovery_needed;
        let entries = match fs::read_dir(&self.directory) {
            Ok(entries) => entries,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(_) => return Err(failed()),
        };
        let mut operations = Vec::new();
        for entry in entries {
            let name = entry.map_err(|_| failed())?.file_name();
            if let Some(id) = name
                .to_str()
                .and_then(|name| name.strip_prefix(&self.prefix))
                .and_then(|name| name.strip_suffix(".json"))
            {
                operations.push(self.operation(Uuid::parse_str(id).map_err(|_| failed())?));
            }
        }
        Ok(operations)
    }
}

pub(super) fn lock_campaign(
    store: &WorkspaceStore,
    active: &ActiveWorkspace,
) -> Result<fs::File, WorkspaceError> {
    let lock = store.campaign_lock(active)?;
    lock.try_lock()
        .map_err(|_| WorkspaceError::recovery_needed())?;
    Ok(lock)
}

pub(super) struct OperationJournal {
    pub(super) id: Uuid,
    path: PathBuf,
}

impl OperationJournal {
    pub(super) fn read(&self) -> Result<Option<Record>, WorkspaceError> {
        let failed = WorkspaceError::recovery_needed;
        match fs::read(&self.path) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .map(Some)
                .map_err(|_| failed()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(_) => Err(failed()),
        }
    }

    pub(super) fn persist(&self, record: &Record, replace: bool) -> Result<(), WorkspaceError> {
        record::persist(&self.path, record, replace)
    }

    pub(super) fn ensure_durable(&self) -> Result<(), WorkspaceError> {
        record::sync_publication(&self.path)
    }

    pub(super) fn remove(&self) -> Result<(), WorkspaceError> {
        fs::remove_file(&self.path).map_err(|_| WorkspaceError::recovery_needed())?;
        self.ensure_durable()
    }
}
