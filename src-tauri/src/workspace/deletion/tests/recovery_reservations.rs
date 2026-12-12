use super::*;

#[test]
fn failing_to_save_the_open_campaign_keeps_the_current_trash_receipt() {
    let fixture = Fixture::new();
    let deleted = fixture.delete_target(Uuid::new_v4());
    fs::remove_file(&fixture.store.last_file).unwrap();
    fs::create_dir(&fixture.store.last_file).unwrap();

    assert!(matches!(
        open_campaign(&fixture.store, fixture.root.clone()),
        Err(WorkspaceError::RecoveryNeeded { .. })
    ));

    restore_note(&fixture.store, fixture.restore_request(deleted.deletion_id)).unwrap();
    fixture.assert_target_intact();
}

#[test]
fn failing_to_save_the_open_campaign_keeps_an_unfinished_image_restore_retryable() {
    let fixture = Fixture::new();
    let (sidecar, filename) = seed_sidecar(&fixture);
    let deleted = fixture.delete_target(Uuid::new_v4());
    let trash = fixture.directory.path().join("Trash.assets");
    let displaced = fixture.directory.path().join("Displaced.assets");
    let request = fixture.restore_request(deleted.deletion_id);
    let retry = RestoreNoteRequest {
        workspace: request.workspace.clone(),
        operation_id: request.operation_id,
        deletion_id: request.deletion_id,
        rewrites: vec![],
    };
    let interrupted = restoration::restore_with(&fixture.store, request, |stage| {
        if matches!(stage, restoration::Checkpoint::AfterMove) {
            fs::rename(&trash, &displaced).unwrap();
        }
        Ok(())
    });
    assert!(interrupted.is_err());
    fs::rename(&displaced, &trash).unwrap();

    fs::remove_file(&fixture.store.last_file).unwrap();
    fs::create_dir(&fixture.store.last_file).unwrap();
    assert!(matches!(
        open_campaign(&fixture.store, fixture.root.clone()),
        Err(WorkspaceError::RecoveryNeeded { .. })
    ));

    assert!(!sidecar.exists());
    assert!(trash.exists());
    restore_note(&fixture.store, retry).unwrap();
    assert_eq!(fs::read(sidecar.join(filename)).unwrap(), IMAGE_BYTES);
    edit_target(&fixture.store, fixture.workspace.clone()).unwrap();
}

#[test]
fn an_unfinished_image_trash_reserves_the_note_and_its_sidecar() {
    use crate::workspace::{ImageError, import_note_image};

    let fixture = Fixture::new();
    let (source, name) = seed_sidecar(&fixture);
    let trash = fixture.directory.path().join("Trash.assets");
    let displaced = fixture.directory.path().join("Displaced.assets");
    let result = delete_with(
        &fixture.store,
        fixture.request(Uuid::new_v4()),
        |target| match target.content {
            trash::TrashContent::Sidecar => fixture.trash(target),
            trash::TrashContent::Note(_) => {
                fs::rename(&trash, &displaced).unwrap();
                Err(TrashError::Unconfirmed)
            }
        },
        |_| Ok(()),
    );
    assert!(matches!(
        result,
        Err(DeleteRestoreError::Operation(
            DeleteFailure::RecoveryIncomplete { .. }
        ))
    ));

    let png = one_pixel_png();
    let verify_reservation = |store: &WorkspaceStore, workspace: WorkspaceHandle| {
        assert!(matches!(
            edit_target(store, workspace.clone()),
            Err(WorkspaceError::RecoveryNeeded { .. })
        ));
        assert_eq!(
            import_note_image(store, workspace, fixture.target.clone(), &png),
            Err(ImageError::WriteFailed)
        );
        assert_eq!(
            (
                fs::read(fixture.root.join(TARGET)).unwrap().as_slice(),
                source.exists()
            ),
            (TARGET_BYTES, false)
        );
    };
    verify_reservation(&fixture.store, fixture.workspace.clone());

    let campaign = restore_campaign(&fixture.store).unwrap().unwrap();
    assert_eq!(
        campaign.deletion_recovery,
        std::slice::from_ref(&fixture.target)
    );
    verify_reservation(&fixture.store, campaign.workspace);

    fs::rename(&displaced, &trash).unwrap();
    let recovered = restore_campaign(&fixture.store).unwrap().unwrap();
    assert_eq!(
        (
            recovered.deletion_recovery.is_empty(),
            fs::read(source.join(name)).unwrap().as_slice()
        ),
        (true, IMAGE_BYTES)
    );
    edit_target(&fixture.store, recovered.workspace.clone()).unwrap();
    import_note_image(&fixture.store, recovered.workspace, fixture.target, &png).unwrap();
}
