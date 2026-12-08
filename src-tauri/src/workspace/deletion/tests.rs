#![cfg(unix)]

use std::{cell::Cell, fs, path::PathBuf};

use tempfile::TempDir;

use super::*;
use crate::workspace::{open_campaign, restore_campaign};

struct Fixture {
    directory: TempDir,
    root: PathBuf,
    store: WorkspaceStore,
    workspace: WorkspaceHandle,
    target: NotePath,
}

const TARGET: &str = "Target.md";
const SOURCE: &str = "Source.md";
const TARGET_BYTES: &[u8] = b"\xef\xbb\xbf# Target\r\n\rDraft edit\n";
const SOURCE_BYTES: &[u8] = b"# Source";

#[cfg(target_os = "macos")]
#[test]
fn restore_keeps_a_file_created_after_preflight_and_retries_the_same_operation() {
    let fixture = Fixture::new();
    let deleted = delete_with(
        &fixture.store,
        fixture.request(Uuid::new_v4()),
        |target| fixture.trash(target),
        |_| Ok(()),
    )
    .unwrap();
    let another_window = WorkspaceStore::new(fixture.store.last_file.clone());
    restore_campaign(&another_window).unwrap().unwrap();

    let operation_id = Uuid::new_v4();
    let request = || RestoreNoteRequest {
        workspace: fixture.workspace.clone(),
        operation_id,
        deletion_id: deleted.deletion_id,
        rewrites: vec![],
    };
    let target = fixture.root.join(TARGET);
    let error = restoration::restore_with(&fixture.store, request(), |checkpoint| {
        if matches!(checkpoint, restoration::Checkpoint::BeforeMove) {
            fs::write(&target, b"Replacement").unwrap();
        }
        Ok(())
    })
    .unwrap_err();
    assert!(matches!(
        error,
        DeleteRestoreError::Operation(DeleteFailure::RestoreBlocked { paths, .. })
        if paths == [NotePath(TARGET.into())]
    ));
    assert_eq!(fs::read(&target).unwrap(), b"Replacement");
    fs::remove_file(&target).unwrap();

    let error = restoration::restore_with(&fixture.store, request(), |checkpoint| {
        if matches!(checkpoint, restoration::Checkpoint::AfterMove) {
            return Err(WorkspaceError::recovery_needed());
        }
        Ok(())
    })
    .unwrap_err();
    assert!(matches!(
        error,
        DeleteRestoreError::Operation(DeleteFailure::RecoveryIncomplete { .. })
    ));
    let other_campaign = restore_campaign(&another_window).unwrap().unwrap();
    assert!(other_campaign.deletion_recovery.is_empty());
    let restored = restore_note(&fixture.store, request()).unwrap();
    assert_eq!(
        (&restored.target.path, &restored.target.revision),
        (&NotePath(TARGET.into()), &Revision::of(TARGET_BYTES))
    );
    assert_eq!(fs::read(target).unwrap(), TARGET_BYTES);
    assert!(!fixture.directory.path().join("Trash.md").exists());
    let retried = restore_note(&fixture.store, request()).unwrap();
    assert_eq!(retried.target.revision, restored.target.revision);
}

#[cfg(target_os = "macos")]
#[test]
fn reopening_returns_a_staged_restore_to_trash_and_expires_its_deletion() {
    let fixture = Fixture::new();
    let deleted = delete_with(
        &fixture.store,
        fixture.request(Uuid::new_v4()),
        |target| fixture.trash(target),
        |_| Ok(()),
    )
    .unwrap();
    let operation_id = Uuid::new_v4();
    let deletion_id = deleted.deletion_id;
    let request = |workspace| RestoreNoteRequest {
        workspace,
        operation_id,
        deletion_id,
        rewrites: vec![],
    };
    let error =
        restoration::restore_with(&fixture.store, request(fixture.workspace), |checkpoint| {
            match checkpoint {
                restoration::Checkpoint::AfterStaging => Err(WorkspaceError::recovery_needed()),
                _ => Ok(()),
            }
        })
        .unwrap_err();
    assert!(matches!(
        error,
        DeleteRestoreError::Operation(DeleteFailure::RecoveryIncomplete { .. })
    ));
    let item = fixture.directory.path().join("Trash.md");
    assert!(!item.exists());
    assert!(!fixture.root.join(TARGET).exists());

    let campaign = restore_campaign(&fixture.store).unwrap().unwrap();
    assert!(campaign.deletion_recovery.is_empty());
    assert_eq!(fs::read(item).unwrap(), TARGET_BYTES);
    assert!(!fixture.root.join(TARGET).exists());
    let expired = restore_note(&fixture.store, request(campaign.workspace));
    assert!(matches!(
        expired,
        Err(DeleteRestoreError::Workspace(
            WorkspaceError::InvalidRequest { .. }
        ))
    ));
}

#[cfg(target_os = "macos")]
#[test]
fn reopening_keeps_a_replaced_staged_item_and_reports_the_original_note() {
    let fixture = Fixture::new();
    let deleted = fixture.delete_target(Uuid::new_v4());
    let staged = fixture.staged_item(deleted.deletion_id);
    let moved_elsewhere = fixture.directory.path().join("Moved.md");
    let result = restoration::restore_with(
        &fixture.store,
        fixture.restore_request(deleted.deletion_id),
        |checkpoint| {
            if matches!(checkpoint, restoration::Checkpoint::AfterStaging) {
                fs::rename(&staged, &moved_elsewhere).unwrap();
                fs::write(&staged, TARGET_BYTES).unwrap();
                return Err(WorkspaceError::recovery_needed());
            }
            Ok(())
        },
    );
    assert!(matches!(
        result,
        Err(DeleteRestoreError::Operation(
            DeleteFailure::RecoveryIncomplete { .. }
        ))
    ));

    for _ in 0..2 {
        let reopened = restore_campaign(&fixture.store).unwrap().unwrap();
        assert_eq!(reopened.deletion_recovery, [NotePath(TARGET.into())]);
        for preserved in [&staged, &moved_elsewhere] {
            assert_eq!(fs::read(preserved).unwrap(), TARGET_BYTES);
        }
        for absent in [
            fixture.directory.path().join("Trash.md"),
            fixture.root.join(TARGET),
        ] {
            assert!(!absent.exists(), "{absent:?} should be absent");
        }
    }
}

#[cfg(target_os = "macos")]
#[test]
fn restore_returns_the_note_to_trash_when_its_parent_moves_during_staging() {
    let fixture = Fixture::with_target("Notes/Target.md");
    let deleted = fixture.delete_target(Uuid::new_v4());
    let request = fixture.restore_request(deleted.deletion_id);
    let operation = request.operation_id;
    let original = fixture.root.join("Notes");
    let relocated = fixture.root.join("Relocated");

    let result = restoration::restore_with(&fixture.store, request, |checkpoint| {
        if matches!(checkpoint, restoration::Checkpoint::AfterStaging) {
            fs::rename(&original, &relocated).unwrap();
            fs::create_dir(&original).unwrap();
        }
        Ok(())
    });

    assert!(matches!(
        result,
        Err(DeleteRestoreError::Operation(DeleteFailure::RestoreBlocked { paths, .. }))
        if paths == [fixture.target.clone()]
    ));
    for parent in [&original, &relocated] {
        assert!(
            fs::read_dir(parent).unwrap().next().is_none(),
            "{parent:?} should be empty"
        );
    }
    assert_eq!(
        fs::read(fixture.directory.path().join("Trash.md")).unwrap(),
        TARGET_BYTES
    );

    fs::remove_dir(&original).unwrap();
    fs::rename(&relocated, &original).unwrap();
    let retry = RestoreNoteRequest {
        operation_id: operation,
        ..fixture.restore_request(deleted.deletion_id)
    };
    restore_note(&fixture.store, retry).unwrap();
    assert_eq!(fs::read(original.join(TARGET)).unwrap(), TARGET_BYTES);
}

#[cfg(target_os = "macos")]
#[test]
fn retry_waits_for_a_durable_restore_intent_before_moving_the_note() {
    use std::os::unix::fs::PermissionsExt;

    let fixture = Fixture::new();
    let deleted = fixture.delete_target(Uuid::new_v4());
    let operation_id = Uuid::new_v4();
    let profile = fixture.store.last_file.parent().unwrap();
    let trash = fixture.directory.path().join("Trash.md");
    let restore = || {
        restore_note(
            &fixture.store,
            RestoreNoteRequest {
                operation_id,
                ..fixture.restore_request(deleted.deletion_id)
            },
        )
    };

    // Restore can publish a journal entry, but syncing the profile still fails.
    fs::set_permissions(profile, fs::Permissions::from_mode(0o300)).unwrap();
    let initial = restore();
    let retry = restore();
    fs::set_permissions(profile, fs::Permissions::from_mode(0o700)).unwrap();

    for result in [initial, retry] {
        assert!(matches!(
            result,
            Err(DeleteRestoreError::Workspace(
                WorkspaceError::RecoveryNeeded { .. }
            ))
        ));
    }
    assert!(!fixture.root.join(TARGET).exists());
    assert_eq!(fs::read(trash).unwrap(), TARGET_BYTES);
    restore().unwrap();
    assert_eq!(fs::read(fixture.root.join(TARGET)).unwrap(), TARGET_BYTES);
}

#[cfg(target_os = "macos")]
#[test]
fn interrupted_restore_survives_legacy_deletion_record_cleanup() {
    let fixture = Fixture::new();
    let delete_operation = Uuid::new_v4();
    let deleted = fixture.delete_target(delete_operation);
    let key = fixture
        .store
        .active()
        .unwrap()
        .as_ref()
        .unwrap()
        .recovery_key
        .clone();
    let journal = fixture.directory.path().join("private/delete-intents");
    let legacy_record = journal.join(format!("{key}-{delete_operation}.json"));
    let trash = fixture.directory.path().join("Trash.md");
    let result = restoration::restore_with(
        &fixture.store,
        fixture.restore_request(deleted.deletion_id),
        |checkpoint| match checkpoint {
            restoration::Checkpoint::AfterStaging => Err(WorkspaceError::recovery_needed()),
            _ => Ok(()),
        },
    );
    assert!(matches!(
        result,
        Err(DeleteRestoreError::Operation(
            DeleteFailure::RecoveryIncomplete { .. }
        ))
    ));
    assert!(!trash.exists());

    // Older builds retire completed records at the deletion journal filename.
    let reopened = WorkspaceStore::new(fixture.store.last_file.clone());
    drop(fixture.store);
    fs::remove_file(legacy_record).unwrap();
    let campaign = restore_campaign(&reopened).unwrap().unwrap();
    assert!(campaign.deletion_recovery.is_empty());
    assert!(campaign.deletion_recovery_warning.is_none());
    assert_eq!(fs::read(trash).unwrap(), TARGET_BYTES);
    let records = fs::read_dir(journal).unwrap();
    assert_eq!(records.count(), 0);
}

impl Fixture {
    fn new() -> Self {
        Self::with_target(TARGET)
    }

    fn with_target(path: &str) -> Self {
        let directory = TempDir::new().unwrap();
        let root = directory.path().join("Campaign");
        let target_path = root.join(path);
        fs::create_dir_all(target_path.parent().unwrap()).unwrap();
        fs::write(target_path, TARGET_BYTES).unwrap();
        fs::write(root.join(SOURCE), SOURCE_BYTES).unwrap();
        let store = WorkspaceStore::new(directory.path().join("private").join("last.json"));
        let workspace = open_campaign(&store, root.clone()).unwrap().workspace;
        Self {
            directory,
            root,
            store,
            workspace,
            target: NotePath(path.into()),
        }
    }

    fn request(&self, operation_id: Uuid) -> DeleteNoteRequest {
        DeleteNoteRequest {
            workspace: self.workspace.clone(),
            operation_id,
            target: self.target.clone(),
            observed: [
                (self.target.0.as_str(), TARGET_BYTES),
                (SOURCE, SOURCE_BYTES),
            ]
            .into_iter()
            .map(|(path, bytes)| NoteVersion {
                path: NotePath(path.into()),
                revision: Revision::of(bytes),
            })
            .collect(),
            rewrites: vec![],
        }
    }

    fn trash(&self, target: TrashTarget<'_>) -> Result<PathBuf, TrashError> {
        let item = self.directory.path().join("Trash.md");
        fs::rename(target.path, &item)?;
        Ok(item)
    }

    #[cfg(target_os = "macos")]
    fn delete_target(&self, operation: Uuid) -> DeleteReceipt {
        delete_with(
            &self.store,
            self.request(operation),
            |target| self.trash(target),
            |_| Ok(()),
        )
        .unwrap()
    }

    #[cfg(target_os = "macos")]
    fn restore_request(&self, deletion_id: Uuid) -> RestoreNoteRequest {
        RestoreNoteRequest {
            workspace: self.workspace.clone(),
            operation_id: Uuid::new_v4(),
            deletion_id,
            rewrites: vec![],
        }
    }

    #[cfg(target_os = "macos")]
    fn staged_item(&self, deletion_id: Uuid) -> PathBuf {
        self.directory
            .path()
            .join(format!(".prep-vibe-restore-{deletion_id}/item"))
    }

    fn assert_target_intact(&self) {
        assert_eq!(fs::read(self.root.join(TARGET)).unwrap(), TARGET_BYTES);
        assert!(!self.directory.path().join("Trash.md").exists());
    }
}

#[test]
fn opening_a_campaign_prunes_an_abandoned_session_marker_without_a_deletion() {
    let fixture = Fixture::new();
    let key = fixture
        .store
        .active()
        .unwrap()
        .as_ref()
        .unwrap()
        .recovery_key
        .clone();
    let journal = fixture.directory.path().join("private/delete-intents");
    fs::create_dir(&journal).unwrap();
    let marker = journal.join(format!("{key}-{}.lock", fixture.workspace.0));
    fs::File::create_new(&marker).unwrap();

    let reopened = restore_campaign(&fixture.store).unwrap().unwrap();
    assert!(reopened.deletion_recovery_warning.is_none());
    assert!(!marker.exists());
}

#[test]
fn rejects_stale_catalog_and_names_unreadable_notes_before_trash() {
    let fixture = Fixture::new();
    let request = || fixture.request(Uuid::new_v4());

    fs::write(fixture.root.join(SOURCE), b"new revision").unwrap();
    let error = delete_with(
        &fixture.store,
        request(),
        |_| panic!("Trash called"),
        |_| Ok(()),
    )
    .unwrap_err();
    assert!(
        matches!(error, DeleteRestoreError::Operation(DeleteFailure::StalePreview { paths, .. })
        if paths == [NotePath(SOURCE.into())])
    );
    fixture.assert_target_intact();

    fs::write(fixture.root.join(SOURCE), [0xff]).unwrap();
    let error = delete_with(
        &fixture.store,
        request(),
        |_| panic!("Trash called"),
        |_| Ok(()),
    )
    .unwrap_err();
    assert!(
        matches!(error, DeleteRestoreError::Operation(DeleteFailure::UnreadableNotes { paths, .. })
        if paths == [NotePath(SOURCE.into())])
    );
    fixture.assert_target_intact();
}

#[test]
fn fails_closed_on_new_notes_outside_the_preview_and_invalid_observations() {
    let fixture = Fixture::new();
    let operation = Uuid::new_v4();
    let mut request = fixture.request(operation);
    request.observed.pop();

    assert!(matches!(
        delete_with(&fixture.store, request, |_| panic!("Trash called"), |_| Ok(())),
        Err(DeleteRestoreError::Operation(DeleteFailure::StalePreview { paths, .. })) if paths == [NotePath(SOURCE.into())]
    ));

    let mut request = fixture.request(operation);
    request.observed.push(NoteVersion {
        path: NotePath(TARGET.into()),
        revision: Revision::of(TARGET_BYTES),
    });
    assert!(matches!(
        delete_with(
            &fixture.store,
            request,
            |_| panic!("Trash called"),
            |_| Ok(())
        ),
        Err(DeleteRestoreError::Workspace(
            WorkspaceError::InvalidRequest { .. }
        ))
    ));
    fixture.assert_target_intact();
}

#[test]
fn failed_trash_can_be_retried_and_successful_retry_returns_the_same_receipt() {
    let fixture = Fixture::new();
    let operation = Uuid::new_v4();
    let request = || fixture.request(operation);
    let moves = Cell::new(0);

    let error = delete_with(
        &fixture.store,
        request(),
        |_| Err(TrashError::Unconfirmed),
        |_| Ok(()),
    )
    .unwrap_err();
    assert!(
        matches!(error, DeleteRestoreError::Operation(DeleteFailure::TrashUnavailable { path, .. })
        if path == NotePath(TARGET.into()))
    );
    fixture.assert_target_intact();

    let receipt = delete_with(
        &fixture.store,
        request(),
        |target| {
            moves.set(moves.get() + 1);
            fixture.trash(target)
        },
        |_| Ok(()),
    )
    .unwrap();
    let repeated = delete_with(
        &fixture.store,
        request(),
        |_| panic!("duplicate Trash move"),
        |_| Ok(()),
    )
    .unwrap();
    assert_eq!(receipt.deletion_id, repeated.deletion_id);
    assert_eq!(moves.get(), 1);
    assert_eq!(
        fs::read(fixture.directory.path().join("Trash.md")).unwrap(),
        TARGET_BYTES
    );
}

#[test]
fn retains_an_interrupted_move_and_names_it_after_relaunch_without_repeating_it() {
    let fixture = Fixture::new();
    let operation = Uuid::new_v4();
    let request = || fixture.request(operation);

    let error = delete_with(
        &fixture.store,
        request(),
        |target| fixture.trash(target),
        |checkpoint| match checkpoint {
            DeleteCheckpoint::StageWritten
            | DeleteCheckpoint::BeforeSourceCleanup
            | DeleteCheckpoint::BeforeSource
            | DeleteCheckpoint::BeforeSourceExchange
            | DeleteCheckpoint::AfterSource
            | DeleteCheckpoint::BeforeTrash => Ok(()),
            DeleteCheckpoint::AfterTrash => Err(WorkspaceError::recovery_needed()),
        },
    )
    .unwrap_err();
    assert!(
        matches!(error, DeleteRestoreError::Operation(DeleteFailure::RecoveryIncomplete { paths, .. })
        if paths == [NotePath(TARGET.into())])
    );
    assert!(matches!(
        delete_with(
            &fixture.store,
            request(),
            |_| panic!("duplicate Trash move"),
            |_| Ok(())
        ),
        Err(DeleteRestoreError::Operation(
            DeleteFailure::RecoveryIncomplete { .. }
        ))
    ));

    let reopened = restore_campaign(&fixture.store).unwrap().unwrap();
    assert_eq!(reopened.deletion_recovery, [NotePath(TARGET.into())]);
    assert_eq!(
        fs::read(fixture.directory.path().join("Trash.md")).unwrap(),
        TARGET_BYTES
    );
}

#[test]
fn a_new_confirmation_after_interruption_before_trash_leaves_no_spurious_recovery() {
    let fixture = Fixture::new();

    let result = delete_with(
        &fixture.store,
        fixture.request(Uuid::new_v4()),
        |_| panic!("Trash called before the interruption"),
        |_| Err(WorkspaceError::recovery_needed()),
    );
    assert!(result.is_err());
    fixture.assert_target_intact();

    delete_with(
        &fixture.store,
        fixture.request(Uuid::new_v4()),
        |target| fixture.trash(target),
        |_| Ok(()),
    )
    .unwrap();
    let reopened = restore_campaign(&fixture.store).unwrap().unwrap();
    assert!(reopened.deletion_recovery.is_empty());
}

#[test]
fn names_the_folder_where_catalog_coverage_cannot_be_verified() {
    use std::os::unix::fs::PermissionsExt;

    let fixture = Fixture::new();
    let folder = fixture.root.join("Private Notes");
    fs::create_dir(&folder).unwrap();
    fs::set_permissions(&folder, fs::Permissions::from_mode(0o000)).unwrap();
    let other = WorkspaceStore::new(fixture.store.last_file.clone());
    assert_eq!(restore_campaign(&other).unwrap().unwrap().notes.len(), 2);

    let result = deletion_catalog(
        &fixture.store,
        fixture.workspace.clone(),
        NotePath(TARGET.into()),
    );
    fs::set_permissions(&folder, fs::Permissions::from_mode(0o700)).unwrap();

    assert!(matches!(
        result,
        Err(DeleteRestoreError::Workspace(WorkspaceError::FolderUnavailable { message }))
            if message.contains("Private Notes")
    ));
    fixture.assert_target_intact();
}

#[test]
fn rejects_markdown_paths_that_the_deletion_preview_cannot_represent() {
    let fixture = Fixture::new();
    let target = NotePath(TARGET.into());
    let odd_name = fixture.root.join("Old\nLog.md");
    fs::write(fixture.root.join("Old\nLog.txt"), b"[Target](Target.md)").unwrap();
    assert!(deletion_catalog(&fixture.store, fixture.workspace.clone(), target.clone()).is_ok());

    fs::write(&odd_name, b"[Target](Target.md)").unwrap();
    let result = deletion_catalog(&fixture.store, fixture.workspace.clone(), target);

    assert!(matches!(
        result,
        Err(DeleteRestoreError::Workspace(WorkspaceError::FolderUnavailable { message }))
            if message.contains("Old\\nLog.md")
    ));
}

#[test]
fn refuses_a_source_that_changes_after_the_intent_is_written() {
    let fixture = Fixture::new();
    let result = delete_with(
        &fixture.store,
        fixture.request(Uuid::new_v4()),
        |_| panic!("Trash should not run after the source changed"),
        |checkpoint| {
            if let DeleteCheckpoint::BeforeTrash = checkpoint {
                fs::write(fixture.root.join(SOURCE), b"[New link](Target.md)").unwrap();
            }
            Ok(())
        },
    );
    assert!(matches!(
        result,
        Err(DeleteRestoreError::Operation(DeleteFailure::StalePreview { paths, .. }))
            if paths == [NotePath(SOURCE.into())]
    ));
    fixture.assert_target_intact();
}

#[test]
fn an_in_place_edit_after_an_interrupted_intent_allows_a_fresh_preview() {
    let fixture = Fixture::new();
    let operation = Uuid::new_v4();
    let _ = delete_with(
        &fixture.store,
        fixture.request(operation),
        |_| panic!("Trash called before the interruption"),
        |_| Err(WorkspaceError::recovery_needed()),
    );

    let edited = b"# Target\n\nI edited this note after the interruption.";
    fs::write(fixture.root.join(TARGET), edited).unwrap();
    let reopened = restore_campaign(&fixture.store).unwrap().unwrap();
    assert!(reopened.deletion_recovery.is_empty());

    let mut request = fixture.request(Uuid::new_v4());
    request.workspace = reopened.workspace;
    request.observed[0].revision = Revision::of(edited);
    delete_with(
        &fixture.store,
        request,
        |target| fixture.trash(target),
        |_| Ok(()),
    )
    .unwrap();
    assert_eq!(
        fs::read(fixture.directory.path().join("Trash.md")).unwrap(),
        edited
    );
}

#[test]
fn an_unreadable_deletion_record_preserves_campaign_access_and_blocks_delete() {
    let fixture = Fixture::new();
    let key = restore_campaign(&fixture.store).unwrap().unwrap().key;
    let directory = fixture.directory.path().join("private/delete-intents");
    fs::create_dir_all(&directory).unwrap();
    let journal = directory.join(format!("{key}-{}.json", Uuid::new_v4()));
    fs::write(&journal, "unreadable deletion record").unwrap();

    let opened = restore_campaign(&fixture.store).unwrap().unwrap();
    assert_eq!(opened.notes.len(), 2);
    assert!(opened.deletion_recovery_warning.is_some());
    let target = NotePath(TARGET.into());
    assert!(
        super::super::read_note(&fixture.store, opened.workspace.clone(), target.clone()).is_ok()
    );
    assert!(deletion_catalog(&fixture.store, opened.workspace, target).is_err());
    assert!(journal.exists());
    fixture.assert_target_intact();
}

#[test]
#[cfg(target_os = "macos")]
fn refuses_target_bytes_changed_at_the_trash_boundary() {
    let fixture = Fixture::new();
    let edited = b"# Target\n\nLate edit.";
    let result = delete_with(
        &fixture.store,
        fixture.request(Uuid::new_v4()),
        |target| {
            fs::write(target.path, edited)?;
            target.verified_bytes()?;
            panic!("Trash should not proceed with the late edit");
        },
        |_| Ok(()),
    );

    assert!(matches!(
        result,
        Err(DeleteRestoreError::Operation(DeleteFailure::StalePreview { paths, .. }))
            if paths == [NotePath(TARGET.into())]
    ));
    assert_eq!(fs::read(fixture.root.join(TARGET)).unwrap(), edited);
    assert!(!fixture.directory.path().join("Trash.md").exists());
}

#[test]
fn another_workspace_can_open_but_cannot_retire_a_live_intent() {
    let fixture = Fixture::new();
    let other = WorkspaceStore::new(fixture.store.last_file.clone());
    let operation = Uuid::new_v4();
    let result = delete_with(
        &fixture.store,
        fixture.request(operation),
        |target| fixture.trash(target),
        |checkpoint| match checkpoint {
            DeleteCheckpoint::BeforeTrash => {
                let campaign = restore_campaign(&other).unwrap().unwrap();
                assert_eq!(campaign.notes.len(), 2);
                let active = other.active().unwrap();
                let lock = other.campaign_lock(active.as_ref().unwrap()).unwrap();
                assert!(matches!(
                    lock.try_lock_shared(),
                    Err(fs::TryLockError::WouldBlock)
                ));
                drop(active);

                let mut delete = fixture.request(Uuid::new_v4());
                delete.workspace = campaign.workspace;
                assert!(matches!(
                    delete_with(&other, delete, |_| panic!("concurrent Trash"), |_| Ok(())),
                    Err(DeleteRestoreError::Workspace(
                        WorkspaceError::RecoveryNeeded { .. }
                    ))
                ));
                Ok(())
            }
            DeleteCheckpoint::StageWritten
            | DeleteCheckpoint::BeforeSourceCleanup
            | DeleteCheckpoint::BeforeSource
            | DeleteCheckpoint::BeforeSourceExchange
            | DeleteCheckpoint::AfterSource => Ok(()),
            DeleteCheckpoint::AfterTrash => Err(WorkspaceError::recovery_needed()),
        },
    );
    assert!(matches!(
        result,
        Err(DeleteRestoreError::Operation(
            DeleteFailure::RecoveryIncomplete { .. }
        ))
    ));

    let reopened = restore_campaign(&other).unwrap().unwrap();
    assert_eq!(reopened.deletion_recovery, [NotePath(TARGET.into())]);
}

#[test]
fn deletion_cannot_start_during_a_note_write() {
    let fixture = Fixture::new();
    let other = WorkspaceStore::new(fixture.store.last_file.clone());
    restore_campaign(&other).unwrap().unwrap();
    let active = other.active().unwrap();
    let _writer = other.lock_note_writes(active.as_ref().unwrap()).unwrap();

    let result = delete_with(
        &fixture.store,
        fixture.request(Uuid::new_v4()),
        |_| panic!("Trash called during a note write"),
        |_| Ok(()),
    );

    assert!(matches!(
        result,
        Err(DeleteRestoreError::Workspace(
            WorkspaceError::RecoveryNeeded { .. }
        ))
    ));
    fixture.assert_target_intact();
}

#[test]
fn a_completed_retry_requires_the_journal_directory_sync() {
    use std::os::unix::fs::PermissionsExt;

    let fixture = Fixture::new();
    let operation = Uuid::new_v4();
    let directory = fixture.directory.path().join("private/delete-intents");
    let completed = delete_with(
        &fixture.store,
        fixture.request(operation),
        |target| fixture.trash(target),
        |_| Ok(()),
    )
    .unwrap();

    // Searching by exact filename still works, while opening the directory
    // itself to sync its publication is denied.
    fs::set_permissions(&directory, fs::Permissions::from_mode(0o300)).unwrap();
    let retry = || {
        delete_with(
            &fixture.store,
            fixture.request(operation),
            |_| panic!("duplicate Trash"),
            |_| Ok(()),
        )
    };
    let blocked = retry();
    fs::set_permissions(&directory, fs::Permissions::from_mode(0o700)).unwrap();

    assert!(matches!(
        blocked,
        Err(DeleteRestoreError::Operation(
            DeleteFailure::RecoveryIncomplete { .. }
        ))
    ));
    assert_eq!(retry().unwrap().deletion_id, completed.deletion_id);
}

const SECOND: &str = "Other.md";
const LINK_BYTES: &[u8] = b"\xef\xbb\xbf[A](Target.md)\r\n\rDraft\n";
const LABEL_BYTES: &[u8] = b"\xef\xbb\xbfA\r\n\rDraft\n";

fn backlink_request(fixture: &Fixture) -> DeleteNoteRequest {
    let mut request = fixture.request(Uuid::new_v4());
    request.observed.retain(|version| version.path.0 != SOURCE);

    for path in [SOURCE, SECOND] {
        fs::write(fixture.root.join(path), LINK_BYTES).unwrap();
        let base = NoteVersion {
            path: NotePath(path.into()),
            revision: Revision::of(LINK_BYTES),
        };
        request.observed.push(base.clone());
        request.rewrites.push(NoteRewrite {
            base,
            changes: vec![RangeEdit {
                from_utf16: 0,
                to_utf16: 14,
                insert_lf: "A".into(),
                line_endings: vec![],
            }],
        });
    }

    request
}

#[test]
fn delete_rolls_back_published_sources_if_the_next_write_or_trash_fails() {
    for fail_write in [true, false] {
        let fixture = Fixture::new();
        let request = backlink_request(&fixture);
        let writes = Cell::new(0);
        let result = delete_with(
            &fixture.store,
            request,
            |_| {
                assert!(!fail_write);
                assert_eq!(fs::read(fixture.root.join(SECOND)).unwrap(), LABEL_BYTES);
                Err(TrashError::Unconfirmed)
            },
            |checkpoint| {
                if matches!(checkpoint, DeleteCheckpoint::AfterSource) {
                    assert_eq!(fs::read(fixture.root.join(SOURCE)).unwrap(), LABEL_BYTES);
                    writes.set(writes.get() + 1);
                }
                if matches!(
                    (fail_write, writes.get(), checkpoint),
                    (true, 1, DeleteCheckpoint::BeforeSource)
                ) {
                    return Err(WorkspaceError::recovery_needed());
                }

                Ok(())
            },
        );
        assert!(result.is_err());
        fixture.assert_target_intact();
        for path in [SOURCE, SECOND] {
            assert_eq!(fs::read(fixture.root.join(path)).unwrap(), LINK_BYTES);
        }
        let reopened = restore_campaign(&fixture.store).unwrap().unwrap();
        assert!(reopened.deletion_recovery.is_empty());
    }
}

#[test]
fn reopening_rolls_back_an_interrupted_rewrite_and_preserves_a_newer_source() {
    for newer in [false, true] {
        let fixture = Fixture::new();
        let request = backlink_request(&fixture);
        let result = delete_with(
            &fixture.store,
            request,
            |_| panic!("Trash should follow the entire rewrite batch"),
            |checkpoint| {
                if matches!(checkpoint, DeleteCheckpoint::AfterSource) {
                    assert_eq!(fs::read(fixture.root.join(SOURCE)).unwrap(), LABEL_BYTES);
                    return Err(WorkspaceError::recovery_needed());
                }
                Ok(())
            },
        );
        assert!(matches!(
            result,
            Err(DeleteRestoreError::Operation(
                DeleteFailure::RecoveryIncomplete { .. }
            ))
        ));
        let (expected, paths) = recovery_expectation(&fixture, newer);
        verify_recovery(&fixture, expected, &paths);
    }
}

fn recovery_expectation(fixture: &Fixture, newer: bool) -> (&'static [u8], Vec<NotePath>) {
    if !newer {
        return (LINK_BYTES, vec![]);
    }

    let edited = b"A with newer writing";
    fs::write(fixture.root.join(SOURCE), edited).unwrap();
    (edited, vec![NotePath(SOURCE.into())])
}

fn verify_recovery(fixture: &Fixture, expected: &[u8], paths: &[NotePath]) {
    for _ in 0..2 {
        let reopened = restore_campaign(&fixture.store).unwrap().unwrap();
        assert_eq!(fs::read(fixture.root.join(SECOND)).unwrap(), LINK_BYTES);
        assert_eq!(reopened.deletion_recovery, paths);
        assert_eq!(fs::read(fixture.root.join(SOURCE)).unwrap(), expected);
        fixture.assert_target_intact();
    }
}

#[cfg(target_os = "macos")]
#[test]
fn restore_checks_the_source_set_and_uses_the_committed_inverse() {
    let fixture = Fixture::new();
    let deleted = delete_with(
        &fixture.store,
        backlink_request(&fixture),
        |target| fixture.trash(target),
        |_| Ok(()),
    )
    .unwrap();
    let empty = fixture.restore_request(deleted.deletion_id);
    assert!(matches!(
        restore_note(&fixture.store, empty),
        Err(DeleteRestoreError::Workspace(
            WorkspaceError::InvalidRequest { .. }
        ))
    ));
    assert_eq!(fs::read(fixture.root.join(SOURCE)).unwrap(), LABEL_BYTES);

    let mut request = fixture.restore_request(deleted.deletion_id);
    request.rewrites = deleted
        .rewrites
        .into_iter()
        .map(|rewrite| NoteRewrite {
            base: NoteVersion {
                path: rewrite.snapshot.path,
                revision: rewrite.snapshot.revision,
            },
            changes: rewrite.inverse,
        })
        .collect();
    let receipt = restore_note(&fixture.store, request).unwrap();
    assert_eq!(receipt.sources.len(), 2);

    for path in [SOURCE, SECOND] {
        assert_eq!(fs::read(fixture.root.join(path)).unwrap(), LINK_BYTES);
    }
    fixture.assert_target_intact();
}

#[cfg(target_os = "macos")]
#[test]
fn restores_an_empty_label_between_cr_and_lf_after_unrelated_writing() {
    let fixture = Fixture::new();
    let source = fixture.root.join(SOURCE);
    let original = b"Before\r[](Target.md)\nAfter";
    fs::write(&source, original).unwrap();
    let mut request = fixture.request(Uuid::new_v4());
    let base = &mut request.observed[1];
    base.revision = Revision::of(original);
    request.rewrites.push(NoteRewrite {
        base: base.clone(),
        changes: vec![RangeEdit {
            from_utf16: 7,
            to_utf16: 20,
            insert_lf: String::new(),
            line_endings: vec![],
        }],
    });
    let receipt = delete_with(
        &fixture.store,
        request,
        |target| fixture.trash(target),
        |_| Ok(()),
    )
    .unwrap();
    let rewrite = &receipt.rewrites[0];
    assert_eq!(fs::read(&source).unwrap(), b"Before\r\nAfter");
    assert_eq!(rewrite.snapshot.markdown_lf, "Before\nAfter");

    let edited = b"Before\r\nAfter, with an edit";
    fs::write(&source, edited).unwrap();
    restore_note(
        &fixture.store,
        RestoreNoteRequest {
            rewrites: vec![NoteRewrite {
                base: NoteVersion {
                    path: NotePath(SOURCE.into()),
                    revision: Revision::of(edited),
                },
                changes: rewrite.inverse.clone(),
            }],
            ..fixture.restore_request(receipt.deletion_id)
        },
    )
    .unwrap();
    assert_eq!(
        fs::read(&source).unwrap(),
        b"Before\r[](Target.md)\nAfter, with an edit"
    );
}

#[test]
fn reports_a_newer_source_written_at_the_trash_boundary() {
    let fixture = Fixture::new();
    let request = backlink_request(&fixture);
    let source = fixture.root.join(SOURCE);
    let newer = b"A with a newer change";
    let failure = delete_with(
        &fixture.store,
        request,
        |target| {
            fs::write(&source, newer)?;
            fixture.trash(target)
        },
        |_| Ok(()),
    )
    .unwrap_err();
    assert!(matches!(
        failure,
        DeleteRestoreError::Operation(DeleteFailure::RecoveryIncomplete { paths, .. })
            if paths == [NotePath(SOURCE.into())]
    ));

    let reopened = restore_campaign(&fixture.store).unwrap().unwrap();
    assert_eq!(reopened.deletion_recovery, [NotePath(SOURCE.into())]);
    assert_eq!(fs::read(source).unwrap(), newer);
    assert_eq!(fs::read(fixture.root.join(SECOND)).unwrap(), LABEL_BYTES);
    assert_eq!(
        fs::read(fixture.directory.path().join("Trash.md")).unwrap(),
        TARGET_BYTES
    );
}

#[cfg(target_os = "macos")]
#[test]
fn preserves_an_external_write_at_the_source_exchange_boundary() {
    let fixture = Fixture::new();
    let request = backlink_request(&fixture);
    let source = fixture.root.join(SOURCE);
    let newer = b"A newer edit after the last source check";
    let result = delete_with(
        &fixture.store,
        request,
        |_| panic!("Trash should not run after an external source edit"),
        |checkpoint| {
            if matches!(checkpoint, DeleteCheckpoint::BeforeSourceExchange) {
                fs::write(&source, newer).unwrap();
            }
            Ok(())
        },
    );
    assert!(matches!(
        result,
        Err(DeleteRestoreError::Operation(DeleteFailure::StalePreview { paths, .. }))
            if paths == [NotePath(SOURCE.into())]
    ));
    assert_eq!(fs::read(source).unwrap(), newer);
    assert_eq!(fs::read(fixture.root.join(SECOND)).unwrap(), LINK_BYTES);
    fixture.assert_target_intact();
    let reopened = restore_campaign(&fixture.store).unwrap().unwrap();
    assert!(reopened.deletion_recovery.is_empty());
}

#[test]
fn rejects_a_rewrite_that_would_turn_literal_text_into_a_bom() {
    let fixture = Fixture::new();
    let source = fixture.root.join(SOURCE);
    let note = "[\u{feff}](Target.md) x";
    fs::write(&source, note).unwrap();
    let mut request = fixture.request(Uuid::new_v4());
    let base = &mut request.observed[1];
    base.revision = Revision::of(note.as_bytes());
    request.rewrites.push(NoteRewrite {
        base: base.clone(),
        changes: vec![RangeEdit {
            from_utf16: 0,
            to_utf16: 14,
            insert_lf: "\u{feff}".into(),
            line_endings: vec![],
        }],
    });

    assert!(matches!(
        delete_with(
            &fixture.store,
            request,
            |_| panic!("Trash should not run after an unrepresentable source change"),
            |_| Ok(()),
        ),
        Err(DeleteRestoreError::Workspace(
            WorkspaceError::InvalidRequest { .. }
        ))
    ));
    assert_eq!(fs::read_to_string(source).unwrap(), note);
    fixture.assert_target_intact();
}

#[test]
fn retry_and_reopen_can_both_finish_a_recorded_trash_move_for_its_live_owner() {
    for reopen in [false, true] {
        let fixture = Fixture::new();
        let request = backlink_request(&fixture);
        let interrupted = delete_with(
            &fixture.store,
            request.clone(),
            |target| fixture.trash(target),
            |checkpoint| match checkpoint {
                DeleteCheckpoint::BeforeSourceCleanup => Err(WorkspaceError::recovery_needed()),
                _ => Ok(()),
            },
        );
        assert!(matches!(
            interrupted,
            Err(DeleteRestoreError::Operation(
                DeleteFailure::RecoveryIncomplete { .. }
            ))
        ));

        let other_window = WorkspaceStore::new(fixture.store.last_file.clone());
        if reopen {
            let opened = restore_campaign(&other_window).unwrap().unwrap();
            assert!(opened.deletion_recovery.is_empty());
        }

        let receipt = delete_with(
            &fixture.store,
            request,
            |_| panic!("The note already moved to Trash"),
            |_| Ok(()),
        )
        .unwrap();
        assert_eq!(receipt.rewrites.len(), 2);
        assert_eq!(fs::read(fixture.root.join(SOURCE)).unwrap(), LABEL_BYTES);
        assert_eq!(
            fs::read(fixture.directory.path().join("Trash.md")).unwrap(),
            TARGET_BYTES
        );
    }
}

#[test]
fn reopening_discards_a_partially_written_unpublished_stage() {
    let fixture = Fixture::new();
    let request = backlink_request(&fixture);
    let interrupted = delete_with(
        &fixture.store,
        request,
        |_| panic!("Trash should not run during staging"),
        |checkpoint| {
            if matches!(checkpoint, DeleteCheckpoint::StageWritten) {
                let stage = fs::read_dir(&fixture.root)
                    .unwrap()
                    .filter_map(|entry| entry.ok().map(|entry| entry.path()))
                    .find(|path| fs::read(path).is_ok_and(|bytes| bytes == LABEL_BYTES))
                    .expect("staged source");
                fs::write(stage, &LABEL_BYTES[..5]).unwrap();
                return Err(WorkspaceError::recovery_needed());
            }
            Ok(())
        },
    );
    assert!(interrupted.is_err());
    let reopened = restore_campaign(&fixture.store).unwrap().unwrap();
    assert!(reopened.deletion_recovery.is_empty());
    assert_eq!(fs::read(fixture.root.join(SOURCE)).unwrap(), LINK_BYTES);
    assert_eq!(fs::read_dir(&fixture.root).unwrap().count(), 3);
    fixture.assert_target_intact();

    let mut fresh = backlink_request(&fixture);
    fresh.workspace = reopened.workspace;
    delete_with(
        &fixture.store,
        fresh,
        |target| fixture.trash(target),
        |_| Ok(()),
    )
    .unwrap();
}
