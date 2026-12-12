#![cfg(unix)]

use std::{cell::Cell, fs, path::PathBuf};

use tempfile::TempDir;

use super::*;
use crate::workspace::{open_campaign, restore_campaign};

#[cfg(target_os = "macos")]
mod recovery_reservations;
#[cfg(target_os = "macos")]
mod restore_creation;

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
        let name = match target.content {
            trash::TrashContent::Note(_) => "Trash.md",
            trash::TrashContent::Sidecar => "Trash.assets",
        };
        let item = self.directory.path().join(name);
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
            DeleteCheckpoint::BeforeTrash => Ok(()),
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
fn an_unreadable_deletion_record_preserves_reads_and_blocks_note_mutations() {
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
    assert!(deletion_catalog(&fixture.store, opened.workspace.clone(), target).is_err());

    let update = edit_target(&fixture.store, opened.workspace);
    assert!(matches!(update, Err(WorkspaceError::RecoveryNeeded { .. })));
    assert!(journal.exists());
    fixture.assert_target_intact();
}

fn edit_target(
    store: &WorkspaceStore,
    workspace: WorkspaceHandle,
) -> Result<crate::workspace::SaveReceipt, WorkspaceError> {
    use crate::workspace::{DraftChanges, draft::EditStep, save_draft};

    save_draft(
        store,
        DraftChanges {
            workspace,
            path: NotePath(TARGET.into()),
            base: Revision::of(TARGET_BYTES),
            steps: vec![EditStep {
                changes: vec![RangeEdit {
                    from_utf16: 0,
                    to_utf16: 0,
                    insert_lf: "New".into(),
                    line_endings: vec![],
                }],
            }],
        },
    )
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

#[cfg(target_os = "macos")]
const IMAGE_BYTES: &[u8] = b"original image bytes";

#[cfg(target_os = "macos")]
fn seed_sidecar(fixture: &Fixture) -> (PathBuf, String) {
    let source = fixture.root.join(sidecar::path(&fixture.target));
    let name = format!("{}.png", crate::workspace::digest(IMAGE_BYTES));
    fs::create_dir(&source).unwrap();
    fs::write(source.join(&name), IMAGE_BYTES).unwrap();
    (source, name)
}

#[cfg(target_os = "macos")]
fn one_pixel_png() -> Vec<u8> {
    let mut buffer = std::io::Cursor::new(Vec::new());
    image::DynamicImage::new_rgb8(1, 1)
        .write_to(&mut buffer, image::ImageFormat::Png)
        .unwrap();
    buffer.into_inner()
}

#[test]
#[cfg(target_os = "macos")]
fn trash_rejects_an_image_folder_shared_by_extension_variants() {
    let fixture = Fixture::new();
    let sibling = fixture.root.join("Target.MD");
    if sibling.exists() {
        return;
    }
    let (assets, name) = seed_sidecar(&fixture);
    fs::write(&sibling, format!("![Shared](Target.assets/{name})")).unwrap();

    let result = delete_with(
        &fixture.store,
        fixture.request(Uuid::new_v4()),
        |target| fixture.trash(target),
        |_| Ok(()),
    );

    assert!(matches!(
        result,
        Err(DeleteRestoreError::Workspace(
            WorkspaceError::PathTaken { .. }
        ))
    ));
    assert_eq!(
        (
            fs::read(fixture.root.join(TARGET)).unwrap(),
            fs::read(assets.join(name)).unwrap(),
        ),
        (TARGET_BYTES.to_vec(), IMAGE_BYTES.to_vec())
    );
    assert!(!fixture.directory.path().join("Trash.md").exists());
}

#[test]
#[cfg(target_os = "macos")]
fn restore_rejects_a_second_owner_before_returning_either_item() {
    let fixture = Fixture::new();
    let sibling = fixture.root.join("Target.MD");
    if sibling.exists() {
        return;
    }
    let (assets, name) = seed_sidecar(&fixture);
    let deleted = fixture.delete_target(Uuid::new_v4());
    fs::write(&sibling, "# Another note").unwrap();

    let result = restore_note(&fixture.store, fixture.restore_request(deleted.deletion_id));

    assert!(matches!(
        result,
        Err(DeleteRestoreError::Operation(
            DeleteFailure::RestoreBlocked { .. }
        ))
    ));
    assert!(!fixture.root.join(TARGET).exists());
    assert!(!assets.exists());
    let trash = fixture.directory.path();
    assert_eq!(fs::read(trash.join("Trash.md")).unwrap(), TARGET_BYTES);
    assert_eq!(
        fs::read(trash.join("Trash.assets").join(name)).unwrap(),
        IMAGE_BYTES
    );
}

#[test]
#[cfg(target_os = "macos")]
fn restore_rejects_an_occupied_sidecar_then_returns_both_items() {
    let fixture = Fixture::new();
    let (source, name) = seed_sidecar(&fixture);
    let note = fixture.root.join(&fixture.target.0);
    let deletion = fixture.delete_target(Uuid::new_v4());
    let trash_asset = fixture.directory.path().join("Trash.assets").join(&name);
    assert!(!note.exists());
    assert!(!source.exists());
    assert_eq!(fs::read(&trash_asset).unwrap(), IMAGE_BYTES);

    fs::create_dir(&source).unwrap();
    fs::write(source.join("other.txt"), b"keep me").unwrap();
    let request = fixture.restore_request(deletion.deletion_id);
    let retry = RestoreNoteRequest {
        rewrites: vec![],
        ..request
    };
    let result = restore_note(&fixture.store, retry);
    assert!(matches!(
        result,
        Err(DeleteRestoreError::Operation(
            DeleteFailure::RestoreBlocked { .. }
        ))
    ));
    assert!(!note.exists());
    assert_eq!(fs::read(source.join("other.txt")).unwrap(), b"keep me");
    assert_eq!(fs::read(&trash_asset).unwrap(), IMAGE_BYTES);

    fs::remove_dir_all(&source).unwrap();
    let operation = fixture.restore_request(deletion.deletion_id);
    let request = || RestoreNoteRequest {
        workspace: operation.workspace.clone(),
        rewrites: vec![],
        ..operation
    };
    let interrupted =
        restoration::restore_with(&fixture.store, request(), |checkpoint| match checkpoint {
            restoration::Checkpoint::AfterMove => Err(WorkspaceError::recovery_needed()),
            _ => Ok(()),
        });
    assert!(matches!(
        interrupted,
        Err(DeleteRestoreError::Operation(
            DeleteFailure::RecoveryIncomplete { .. }
        ))
    ));
    assert_eq!(fs::read(&note).unwrap(), TARGET_BYTES);
    assert!(!source.exists());

    let restored = restore_note(&fixture.store, request()).unwrap();
    assert_eq!(restored.target.path, fixture.target);
    assert_eq!(fs::read(note).unwrap(), TARGET_BYTES);
    assert_eq!(fs::read(source.join(name)).unwrap(), IMAGE_BYTES);
    assert!(!trash_asset.exists());
}

#[test]
#[cfg(target_os = "macos")]
fn restore_rejects_an_occupied_sidecar_for_a_note_without_images() {
    let fixture = Fixture::new();
    let deletion = fixture.delete_target(Uuid::new_v4());
    let collision = fixture.root.join(sidecar::path(&fixture.target));
    fs::write(&collision, b"unrelated file").unwrap();

    let result = restore_note(
        &fixture.store,
        fixture.restore_request(deletion.deletion_id),
    );

    assert!(matches!(
        result,
        Err(DeleteRestoreError::Operation(
            DeleteFailure::RestoreBlocked { .. }
        ))
    ));
    assert!(!fixture.root.join(&fixture.target.0).exists());
    assert_eq!(
        (
            fs::read(&collision).unwrap(),
            fs::read(fixture.directory.path().join("Trash.md")).unwrap(),
        ),
        (b"unrelated file".to_vec(), TARGET_BYTES.to_vec())
    );
}

#[test]
#[cfg(target_os = "macos")]
fn an_incomplete_image_restore_reserves_the_note_and_its_sidecar() {
    use crate::workspace::{ImageError, import_note_image};

    let fixture = Fixture::new();
    let (source, name) = seed_sidecar(&fixture);
    let deleted = fixture.delete_target(Uuid::new_v4());
    let trash = fixture.directory.path().join("Trash.assets");
    let unavailable_assets = fixture.directory.path().join("Displaced.assets");
    let interrupted = restoration::restore_with(
        &fixture.store,
        fixture.restore_request(deleted.deletion_id),
        |checkpoint| {
            if matches!(checkpoint, restoration::Checkpoint::AfterMove) {
                fs::rename(&trash, &unavailable_assets).unwrap();
            }
            Ok(())
        },
    );
    assert!(interrupted.is_err());

    let png = one_pixel_png();
    let import = |store: &WorkspaceStore, workspace| {
        import_note_image(store, workspace, fixture.target.clone(), &png)
    };
    assert_eq!(
        import(&fixture.store, fixture.workspace.clone()),
        Err(ImageError::WriteFailed)
    );

    let reopened = WorkspaceStore::new(fixture.store.last_file.clone());
    drop(fixture.store);
    let campaign = restore_campaign(&reopened).unwrap().unwrap();
    assert_eq!(
        campaign.deletion_recovery,
        std::slice::from_ref(&fixture.target)
    );
    assert_eq!(
        import(&reopened, campaign.workspace.clone()),
        Err(ImageError::WriteFailed)
    );
    let update = edit_target(&reopened, campaign.workspace);
    assert!(matches!(update, Err(WorkspaceError::RecoveryNeeded { .. })));
    assert_eq!(fs::read(fixture.root.join(TARGET)).unwrap(), TARGET_BYTES);
    assert!(!source.exists());

    fs::rename(&unavailable_assets, &trash).unwrap();
    let recovered = restore_campaign(&reopened).unwrap().unwrap();
    assert!(recovered.deletion_recovery.is_empty());
    assert!(import(&reopened, recovered.workspace).is_ok());
    assert_eq!(fs::read(source.join(name)).unwrap(), IMAGE_BYTES);
}

#[test]
#[cfg(target_os = "macos")]
fn an_unpublished_image_restore_reserves_the_shared_sidecar_name() {
    use crate::workspace::{ImageError, import_note_image};

    let fixture = Fixture::with_target("Target.MD");
    let (source, name) = seed_sidecar(&fixture);
    let deleted = fixture.delete_target(Uuid::new_v4());
    let interrupted = restoration::restore_with(
        &fixture.store,
        fixture.restore_request(deleted.deletion_id),
        |_| Err(WorkspaceError::recovery_needed()),
    );
    assert!(interrupted.is_err());

    fs::write(fixture.root.join(TARGET), "# Another note").unwrap();
    let png = one_pixel_png();
    let import = |path: &str| {
        import_note_image(
            &fixture.store,
            fixture.workspace.clone(),
            NotePath(path.into()),
            &png,
        )
    };
    assert_eq!(import(TARGET), Err(ImageError::WriteFailed));
    assert!(!source.exists());

    assert!(import(SOURCE).is_ok());
    let trash = fixture.directory.path().join("Trash.assets");
    assert_eq!(fs::read(trash.join(name)).unwrap(), IMAGE_BYTES);
}

#[test]
#[cfg(target_os = "macos")]
fn note_trash_failure_returns_the_images_to_the_original_sidecar() {
    let fixture = Fixture::new();
    let (source, name) = seed_sidecar(&fixture);
    let delete = |operation| {
        delete_with(
            &fixture.store,
            fixture.request(operation),
            |target| match target.content {
                trash::TrashContent::Sidecar => fixture.trash(target),
                trash::TrashContent::Note(_) => {
                    let journal = fixture.directory.path().join("private/delete-intents");
                    let expected = format!("-{operation}.assets.json");
                    let entry = fs::read_dir(journal)
                        .unwrap()
                        .map(|entry| entry.unwrap())
                        .find(|entry| entry.file_name().to_string_lossy().ends_with(&expected))
                        .unwrap();
                    let intent: serde_json::Value =
                        serde_json::from_slice(&fs::read(entry.path()).unwrap()).unwrap();
                    assert_eq!(
                        intent["sidecar"]["trash_item"],
                        serde_json::json!(fixture.directory.path().join("Trash.assets"))
                    );
                    Err(TrashError::Unconfirmed)
                }
            },
            |_| Ok(()),
        )
    };

    let result = delete(Uuid::new_v4());
    assert!(matches!(
        result,
        Err(DeleteRestoreError::Operation(
            DeleteFailure::TrashUnavailable { .. }
        ))
    ));
    fixture.assert_target_intact();
    assert_eq!(fs::read(source.join(name)).unwrap(), IMAGE_BYTES);
    assert!(!fixture.directory.path().join("Trash.assets").exists());

    fixture.delete_target(Uuid::new_v4());
}
