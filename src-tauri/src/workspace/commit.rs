use serde::Serialize;

use super::{
    DraftChanges, Revision, WorkspaceError, WorkspaceStore,
    draft::{current_note, note_directory, replace_note},
    recovery::RecoveryCommit,
};

#[derive(Debug, Serialize)]
pub struct SaveReceipt {
    pub(super) revision: Revision,
    #[serde(skip_serializing_if = "Option::is_none", rename = "recoveryWarning")]
    recovery_warning: Option<&'static str>,
}

pub fn save_draft(
    store: &WorkspaceStore,
    draft: DraftChanges,
) -> Result<SaveReceipt, WorkspaceError> {
    if !draft.path.is_valid() {
        return Err(WorkspaceError::invalid_request());
    }
    let mut active = store.active()?;
    let active = active
        .as_mut()
        .filter(|active| active.handle == draft.workspace)
        .ok_or_else(WorkspaceError::invalid_request)?;
    active.check_image_mutation(&draft.path)?;
    let _lock = store.lock_note_writes(active)?;
    let (directory, name) = note_directory(&active.root, &draft.path)?;
    let (permissions, disk) = current_note(&directory, &name)?;
    if Revision::of(&disk) != draft.base {
        return Err(WorkspaceError::conflict(draft.path));
    }

    let source = draft.materialize(active, Some(&disk))?;
    let bytes = source.to_bytes();
    let recovery = RecoveryCommit::prepare(store, active, &draft.path, &bytes)?;
    if bytes != disk {
        replace_note(&directory, &name, permissions, &bytes)?;
    }

    let revision = Revision::of(&bytes);
    active.acknowledge(&draft.path, source, revision.clone());
    Ok(SaveReceipt {
        revision,
        recovery_warning: recovery.and_then(RecoveryCommit::finish),
    })
}
