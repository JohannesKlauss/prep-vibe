use super::*;
use crate::workspace::{
    create::{CreateCheckpoint, create_with_checkpoint},
    tests::archive_request,
};

#[test]
fn reopening_protects_an_image_restore_from_an_unfinished_linked_note_creation() {
    recover_restore_before_linked_creation(false);
}

#[test]
fn opening_the_active_campaign_restores_images_before_resuming_linked_creation() {
    recover_restore_before_linked_creation(true);
}

fn recover_restore_before_linked_creation(reopen_active: bool) {
    let fixture = Fixture::with_target("Draft.md");
    let (request, linked_note) = archive_request(&fixture.store, &fixture.root, false);
    let create = create_with_checkpoint(&fixture.store, request, |stage| {
        assert!(matches!(stage, CreateCheckpoint::IntentRecorded));
        Err(WorkspaceError::recovery_needed())
    });
    assert!(matches!(create, Err(WorkspaceError::RecoveryNeeded { .. })));

    let draft = fixture.root.join(&fixture.target.0);
    let original = fs::read(&draft).unwrap();
    let (sidecar, image) = seed_sidecar(&fixture);
    let handle = fixture
        .store
        .active()
        .unwrap()
        .as_ref()
        .unwrap()
        .handle
        .clone();
    let mut deletion = fixture.request(Uuid::new_v4());
    deletion.workspace = handle.clone();
    deletion
        .observed
        .iter_mut()
        .find(|version| version.path == fixture.target)
        .unwrap()
        .revision = Revision::of(&original);
    let deleted = delete_with(
        &fixture.store,
        deletion,
        |target| fixture.trash(target),
        |_| Ok(()),
    )
    .unwrap();

    let trash = fixture.directory.path().join("Trash.assets");
    let displaced = fixture.directory.path().join("Displaced.assets");
    let mut restore = fixture.restore_request(deleted.deletion_id);
    restore.workspace = handle;
    let partial = restoration::restore_with(&fixture.store, restore, |stage| {
        if matches!(stage, restoration::Checkpoint::AfterMove) {
            fs::rename(&trash, &displaced).unwrap();
        }
        Ok(())
    });
    assert!(partial.is_err());

    let store = if reopen_active {
        fixture.store
    } else {
        let reopened = WorkspaceStore::new(fixture.store.last_file.clone());
        drop(fixture.store);
        let campaign = restore_campaign(&reopened).unwrap().unwrap();
        assert_eq!(campaign.deletion_recovery, [fixture.target]);
        assert_eq!(fs::read(&draft).unwrap(), original);
        assert!(!fixture.root.join(&linked_note).exists());
        reopened
    };

    fs::rename(displaced, trash).unwrap();
    let recovered = open_campaign(&store, fixture.root.clone()).unwrap();
    assert!(recovered.deletion_recovery.is_empty());
    assert_eq!(fs::read(sidecar.join(image)).unwrap(), IMAGE_BYTES);
    assert!(
        recovered
            .notes
            .iter()
            .any(|note| note.path.0 == linked_note)
    );
    assert_ne!(fs::read(&draft).unwrap(), original);
}
