use std::{fs, os::unix::fs::PermissionsExt, path::PathBuf};

use serde_json::{Value, json};

use super::*;
use crate::workspace::{open_campaign, read_note, restore_campaign};

const TITLE: &str = "Signal";
const FROM: &str = "Notes/Signal.MD";
const TO: &str = "Notes/signal.MD";
const CLOSED: &str = "Backlinks/Closed.md";
const NOTE: &str = "# Original heading\n\n[Self](Signal.MD#anchor)";

struct Fixture {
    _area: tempfile::TempDir,
    root: PathBuf,
    store: WorkspaceStore,
    workspace: WorkspaceHandle,
}

impl Fixture {
    fn open() -> Self {
        let area = tempfile::tempdir().unwrap();
        let root = area.path().join("Campaign");
        fs::create_dir_all(root.join("Notes")).unwrap();
        fs::create_dir_all(root.join("Backlinks")).unwrap();
        fs::write(root.join(FROM), NOTE).unwrap();
        fs::write(
            root.join(CLOSED),
            "\u{feff}🛰 [Inbound](../Notes/Signal.MD)\r\n\rBody",
        )
        .unwrap();
        let store = WorkspaceStore::new(area.path().join("profile/last.json"));
        let campaign = open_campaign(&store, root.clone()).unwrap();
        assert_eq!(
            campaign
                .notes
                .iter()
                .find(|note| note.path.0 == FROM)
                .unwrap()
                .title,
            TITLE
        );
        Self {
            _area: area,
            root,
            store,
            workspace: campaign.workspace,
        }
    }

    fn request(&self, to: &str) -> Value {
        let read = |path: &str| {
            read_note(&self.store, self.workspace.clone(), NotePath(path.into())).unwrap()
        };
        let moved = read(FROM);
        let filename = to.rsplit('/').next().unwrap();
        json!({
            "workspace": self.workspace,
            "operationId": Uuid::new_v4(),
            "move": {"from": FROM, "to": to},
            "base": moved.revision,
            "rewrites": [
                rewrite(&moved, "Signal.MD", filename),
                rewrite(&read(CLOSED), "Signal.MD", filename)
            ]
        })
    }
}

fn rewrite(snapshot: &Snapshot, before: &str, after: &str) -> Value {
    let body = &snapshot.markdown_lf;
    let index = body.find(before).unwrap();
    let start = body[..index].encode_utf16().count();
    let end = start + before.encode_utf16().count();
    json!({
        "source": snapshot.path,
        "base": snapshot.revision,
        "edit": {"changes": [
            {"fromUtf16": start, "toUtf16": end, "insertLf": after, "lineEndings": []}
        ]}
    })
}

fn request(value: &Value) -> RenameRequest {
    serde_json::from_value(value.clone()).unwrap()
}

#[test]
fn reopen_completes_an_interrupted_case_only_move_and_replays_its_receipt() {
    let fixture = Fixture::open();
    let mut payload = fixture.request(TO);
    let paths = list_reference_sources(&fixture.store, fixture.workspace.clone()).unwrap();
    assert_eq!(paths, [NotePath(CLOSED.into()), NotePath(FROM.into())]);

    let result = rename_with_checkpoint(&fixture.store, request(&payload), || {
        Err(WorkspaceError::recovery_needed())
    });
    let Err(RenameError::ResumeRequired { operation_id, .. }) = result else {
        panic!("expected an unconfirmed rename");
    };
    assert_eq!(payload["operationId"], json!(operation_id));
    assert_eq!(
        fs::read_dir(fixture.root.join("Notes"))
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect::<Vec<_>>(),
        ["signal.MD"]
    );
    assert_eq!(
        fs::read(fixture.root.join(TO)).unwrap(),
        b"# Original heading\n\n[Self](signal.MD#anchor)"
    );
    assert_eq!(
        fs::read(fixture.root.join(CLOSED)).unwrap(),
        "\u{feff}🛰 [Inbound](../Notes/Signal.MD)\r\n\rBody".as_bytes()
    );

    let reopened = WorkspaceStore::new(fixture.store.last_file.clone());
    let campaign = restore_campaign(&reopened).unwrap().unwrap();
    assert!(
        campaign
            .notes
            .iter()
            .any(|note| note.path.0 == TO && note.title == "signal")
    );
    assert!(!campaign.notes.iter().any(|note| note.path.0 == FROM));
    let closed = fixture.root.join(CLOSED);
    assert_eq!(
        fs::read(&closed).unwrap(),
        "\u{feff}🛰 [Inbound](../Notes/signal.MD)\r\n\rBody".as_bytes()
    );

    payload["workspace"] = json!(campaign.workspace);
    let receipt = rename_note(&reopened, request(&payload)).unwrap();
    assert_eq!(receipt.note_move.to.0, TO);
    assert_eq!(receipt.rewritten[0].source.0, FROM);
    assert_eq!(receipt.rewritten[0].snapshot.path.0, TO);
    assert_eq!(receipt.rewritten[1].snapshot.path.0, CLOSED);
    assert_eq!(receipt.revision, receipt.rewritten[0].snapshot.revision);

    fs::write(&closed, b"Later saved text").unwrap();
    let replayed = rename_note(&reopened, request(&payload)).unwrap();
    assert_eq!(json!(replayed), json!(receipt));
    assert_eq!(fs::read(closed).unwrap(), b"Later saved text");
}

#[test]
fn a_stale_reference_revision_rejects_the_entire_move() {
    let fixture = Fixture::open();
    let payload = fixture.request(TO);
    fs::write(fixture.root.join(CLOSED), b"Later saved text").unwrap();
    let result = rename_note(&fixture.store, request(&payload));
    assert!(matches!(
        result,
        Err(RenameError::Rejected { cause: WorkspaceError::Conflict { path, .. } })
            if path.0 == CLOSED
    ));
    assert_eq!(fs::read_to_string(fixture.root.join(FROM)).unwrap(), NOTE);
    assert_eq!(
        fs::read(fixture.root.join(CLOSED)).unwrap(),
        b"Later saved text"
    );
    assert_eq!(
        fs::read_dir(fixture.root.join("Notes"))
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .file_name(),
        "Signal.MD"
    );
}

#[test]
fn a_folded_collision_is_rejected_only_in_the_sibling_directory() {
    let fixture = Fixture::open();
    let name = "Straße\u{301}.md";
    fs::write(fixture.root.join(name), b"Different directory").unwrap();
    let sibling = fixture.root.join("Notes").join(name);
    fs::write(&sibling, b"Sibling").unwrap();
    let destination = "Notes/STRASSÉ.MD";
    let mut payload = fixture.request(destination);
    payload["rewrites"] = json!([]);

    let result = rename_note(&fixture.store, request(&payload));
    assert!(matches!(
        result,
        Err(RenameError::Rejected { cause: WorkspaceError::PathTaken { path } })
            if path.0 == destination
    ));
    assert_eq!(fs::read(&sibling).unwrap(), b"Sibling");

    fs::remove_file(sibling).unwrap();
    let receipt = rename_note(&fixture.store, request(&payload)).unwrap();
    assert_eq!(receipt.note_move.to.0, destination);
    assert_eq!(
        fs::read_to_string(fixture.root.join(destination)).unwrap(),
        NOTE
    );
    assert_eq!(
        fs::read(fixture.root.join(name)).unwrap(),
        b"Different directory"
    );
}

#[test]
fn reopening_stops_at_unexpected_reference_contents() {
    let fixture = Fixture::open();
    let payload = fixture.request(TO);
    let interrupted = rename_with_checkpoint(&fixture.store, request(&payload), || {
        Err(WorkspaceError::recovery_needed())
    });
    assert!(matches!(
        interrupted,
        Err(RenameError::ResumeRequired { .. })
    ));
    let closed = fixture.root.join(CLOSED);
    fs::write(&closed, b"Unexpected").unwrap();
    let reopened = WorkspaceStore::new(fixture.store.last_file.clone());
    assert!(matches!(
        restore_campaign(&reopened),
        Err(WorkspaceError::FolderUnavailable { message }) if message.contains(CLOSED)
    ));
    assert_eq!(fs::read(&closed).unwrap(), b"Unexpected");
}

#[test]
fn reopening_keeps_an_interrupted_rename_when_the_old_path_reappears() {
    let fixture = Fixture::open();
    let destination = "Notes/Beacon.MD";
    let payload = fixture.request(destination);
    let interrupted = rename_with_checkpoint(&fixture.store, request(&payload), || {
        Err(WorkspaceError::recovery_needed())
    });
    assert!(matches!(
        interrupted,
        Err(RenameError::ResumeRequired { .. })
    ));

    let recreated = fixture.root.join(FROM);
    fs::write(&recreated, b"A different note").unwrap();
    let reopened = WorkspaceStore::new(fixture.store.last_file.clone());
    assert!(matches!(
        restore_campaign(&reopened),
        Err(WorkspaceError::FolderUnavailable { message })
            if message.contains(FROM) && message.contains(destination)
    ));
    assert_eq!(fs::read(&recreated).unwrap(), b"A different note");
    assert_eq!(
        fs::read(fixture.root.join(destination)).unwrap(),
        b"# Original heading\n\n[Self](Beacon.MD#anchor)"
    );
    let closed = fixture.root.join(CLOSED);
    assert_eq!(
        fs::read(&closed).unwrap(),
        "\u{feff}🛰 [Inbound](../Notes/Signal.MD)\r\n\rBody".as_bytes()
    );

    fs::remove_file(recreated).unwrap();
    restore_campaign(&reopened).unwrap().unwrap();
    assert_eq!(
        fs::read(&closed).unwrap(),
        "\u{feff}🛰 [Inbound](../Notes/Beacon.MD)\r\n\rBody".as_bytes()
    );
}

#[test]
fn a_blocked_reference_write_names_the_note_and_resumes_when_writable() {
    let fixture = Fixture::open();
    let payload = fixture.request(TO);
    let path = fixture.root.join(CLOSED);
    let folder = path.parent().unwrap();
    fs::set_permissions(folder, fs::Permissions::from_mode(0o500)).unwrap();
    let failed = rename_note(&fixture.store, request(&payload));
    let reopened = WorkspaceStore::new(fixture.store.last_file.clone());
    let opening = restore_campaign(&reopened);
    fs::set_permissions(folder, fs::Permissions::from_mode(0o700)).unwrap();

    assert!(matches!(
        failed,
        Err(RenameError::ResumeRequired { message, .. }) if message.contains(CLOSED)
    ));
    assert!(matches!(
        opening,
        Err(WorkspaceError::FolderUnavailable { message }) if message.contains(CLOSED)
    ));
    assert_eq!(
        fs::read(&path).unwrap(),
        "\u{feff}🛰 [Inbound](../Notes/Signal.MD)\r\n\rBody".as_bytes()
    );

    restore_campaign(&reopened).unwrap().unwrap();
    assert_eq!(
        fs::read(&path).unwrap(),
        "\u{feff}🛰 [Inbound](../Notes/signal.MD)\r\n\rBody".as_bytes()
    );
}
