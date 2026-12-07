#![cfg(unix)]

use std::{cell::Cell, fs, io};

use tempfile::TempDir;

use super::*;
use crate::workspace::{open_campaign, restore_campaign};

struct Fixture {
    directory: TempDir,
    root: PathBuf,
    store: WorkspaceStore,
    workspace: WorkspaceHandle,
}

const TARGET: &str = "Target.md";
const SOURCE: &str = "Source.md";
const TARGET_BYTES: &[u8] = b"\xef\xbb\xbf# Target\r\n\rDraft edit\n";
const SOURCE_BYTES: &[u8] = b"# Source";

impl Fixture {
    fn new() -> Self {
        let directory = TempDir::new().unwrap();
        let root = directory.path().join("Campaign");
        fs::create_dir(&root).unwrap();
        fs::write(root.join(TARGET), TARGET_BYTES).unwrap();
        fs::write(root.join(SOURCE), SOURCE_BYTES).unwrap();
        let store = WorkspaceStore::new(directory.path().join("private").join("last.json"));
        let workspace = open_campaign(&store, root.clone()).unwrap().workspace;
        Self {
            directory,
            root,
            store,
            workspace,
        }
    }

    fn request(&self, operation_id: Uuid) -> DeleteNoteRequest {
        DeleteNoteRequest {
            workspace: self.workspace.clone(),
            operation_id,
            target: NotePath(TARGET.into()),
            observed: [(TARGET, TARGET_BYTES), (SOURCE, SOURCE_BYTES)]
                .into_iter()
                .map(|(path, bytes)| NoteVersion {
                    path: NotePath(path.into()),
                    revision: Revision::of(bytes),
                })
                .collect(),
            rewrites: vec![],
        }
    }

    fn trash(&self, path: &Path) -> io::Result<PathBuf> {
        let item = self.directory.path().join("Trash.md");
        fs::rename(path, &item)?;
        Ok(item)
    }

    fn assert_target_intact(&self) {
        assert_eq!(fs::read(self.root.join(TARGET)).unwrap(), TARGET_BYTES);
        assert!(!self.directory.path().join("Trash.md").exists());
    }
}

#[test]
fn rejects_stale_catalog_and_names_unreadable_notes_before_trash() {
    let fixture = Fixture::new();
    let request = || fixture.request(Uuid::new_v4());

    fs::write(fixture.root.join(SOURCE), b"new revision").unwrap();
    let error = delete_with(
        &fixture.store,
        request(),
        |_, _| panic!("Trash called"),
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
        |_, _| panic!("Trash called"),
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
        delete_with(&fixture.store, request, |_, _| panic!("Trash called"), |_| Ok(())),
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
            |_, _| panic!("Trash called"),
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
        |_, _| Err(io::Error::other("Trash unavailable")),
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
        |path, _| {
            moves.set(moves.get() + 1);
            fixture.trash(path)
        },
        |_| Ok(()),
    )
    .unwrap();
    let repeated = delete_with(
        &fixture.store,
        request(),
        |_, _| panic!("duplicate Trash move"),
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
        |path, _| fixture.trash(path),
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
            |_, _| panic!("duplicate Trash move"),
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
        |_, _| panic!("Trash called before the interruption"),
        |_| Err(WorkspaceError::recovery_needed()),
    );
    assert!(result.is_err());
    fixture.assert_target_intact();

    delete_with(
        &fixture.store,
        fixture.request(Uuid::new_v4()),
        |path, _| fixture.trash(path),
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
