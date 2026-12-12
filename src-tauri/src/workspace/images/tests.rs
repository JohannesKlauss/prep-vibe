use std::fs;

use image::{DynamicImage, ImageFormat};

use super::*;
use crate::workspace::{list_reference_sources, open_campaign, restore_campaign};

struct CampaignFixture {
    _area: tempfile::TempDir,
    root: PathBuf,
    preferences: PathBuf,
    store: WorkspaceStore,
    workspace: WorkspaceHandle,
    note: NotePath,
}

impl CampaignFixture {
    fn new() -> Self {
        let area = tempfile::tempdir().unwrap();
        let root = area.path().join("Campaign");
        fs::create_dir_all(root.join("Rooms")).unwrap();
        let note = NotePath("Rooms/Relé [Gallery].MD".into());
        fs::write(root.join(&note.0), "# Relay Gallery").unwrap();
        let preferences = area.path().join("preferences").join("last.json");
        let store = WorkspaceStore::new(preferences.clone());
        let workspace = open_campaign(&store, root.clone()).unwrap().workspace;
        Self {
            _area: area,
            root,
            preferences,
            store,
            workspace,
            note,
        }
    }

    fn import(&self, bytes: &[u8]) -> Result<NoteImageRef, ImageError> {
        import_note_image(
            &self.store,
            self.workspace.clone(),
            self.note.clone(),
            bytes,
        )
    }

    fn sidecar(&self) -> PathBuf {
        self.root.join("Rooms/Relé [Gallery].assets")
    }
}

fn one_pixel(format: ImageFormat) -> Vec<u8> {
    let mut buffer = Cursor::new(Vec::new());
    DynamicImage::new_rgb8(1, 1)
        .write_to(&mut buffer, format)
        .unwrap();
    buffer.into_inner()
}

#[cfg(target_os = "macos")]
#[test]
fn dropped_images_reuse_the_same_file_and_reopen_with_their_original_bytes() {
    let fixture = CampaignFixture::new();
    for (format, extension) in [
        (ImageFormat::Png, "png"),
        (ImageFormat::Jpeg, "jpg"),
        (ImageFormat::Gif, "gif"),
        (ImageFormat::WebP, "webp"),
    ] {
        let bytes = one_pixel(format);
        let reference = fixture.import(&bytes).unwrap();
        assert_eq!(reference.note, fixture.note);
        assert_eq!(reference.file, format!("{}.{extension}", digest(&bytes)));
        assert_eq!(fixture.import(&bytes), Ok(reference));
        assert_eq!(
            fs::read(
                fixture
                    .sidecar()
                    .join(format!("{}.{extension}", digest(&bytes)))
            )
            .unwrap(),
            bytes,
        );

        let reader = WorkspaceStore::new(fixture.preferences.clone());
        let reopened = restore_campaign(&reader).unwrap().unwrap();
        assert_eq!(reopened.notes.len(), 1);
        assert_eq!(reopened.notes[0].path, fixture.note);
        assert_eq!(
            list_reference_sources(&reader, reopened.workspace.clone()).unwrap(),
            std::slice::from_ref(&fixture.note),
        );
        let read = NoteImageRef {
            note: fixture.note.clone(),
            file: format!("{}.{extension}", digest(&bytes)),
        };
        assert_eq!(
            read_note_image(&reader, reopened.workspace, read),
            Ok(bytes)
        );
    }
    assert_eq!(fs::read_dir(fixture.sidecar()).unwrap().count(), 4);
}

#[test]
fn an_invalid_or_oversized_image_cannot_claim_the_sidecar() {
    let fixture = CampaignFixture::new();
    let png = one_pixel(ImageFormat::Png);
    assert_eq!(fixture.import(&png[..8]), Err(ImageError::InvalidImage));
    assert_eq!(
        fixture.import(&vec![0; MAX_IMAGE_BYTES + 1]),
        Err(ImageError::ImageTooLarge)
    );

    let mut gif = one_pixel(ImageFormat::Gif);
    gif[6..8].copy_from_slice(&u16::MAX.to_le_bytes());
    assert_eq!(fixture.import(&gif), Err(ImageError::ImageTooLarge));
    assert!(!fixture.sidecar().exists());
}

#[test]
fn a_note_cannot_claim_a_sidecar_shared_by_extension_variants() {
    let fixture = CampaignFixture::new();
    let sibling = fixture.root.join("Rooms/Relé [Gallery].md");
    if sibling.exists() {
        return;
    }
    fs::write(&sibling, "# Another note").unwrap();
    let png = one_pixel(ImageFormat::Png);

    assert_eq!(fixture.import(&png), Err(ImageError::AssetCollision));
    assert!(!fixture.sidecar().exists());
}

#[test]
#[cfg(target_os = "macos")]
fn finishing_one_image_restore_keeps_the_other_note_reserved() {
    let fixture = CampaignFixture::new();
    let other = NotePath("Rooms/relé [Gallery].MD".into());
    let operation = Uuid::new_v4();
    let other_operation = Uuid::new_v4();
    {
        let mut active = fixture.store.active().unwrap();
        let active = active.as_mut().unwrap();
        active.set_image_reservation(operation, Some(&fixture.note));
        active.set_image_reservation(other_operation, Some(&other));
        active.set_image_reservation(other_operation, None);
    }

    let png = one_pixel(ImageFormat::Png);
    assert_eq!(fixture.import(&png), Err(ImageError::WriteFailed));

    fixture
        .store
        .active()
        .unwrap()
        .as_mut()
        .unwrap()
        .set_image_reservation(operation, None);
    assert!(fixture.import(&png).is_ok());
}

#[test]
#[cfg(target_os = "macos")]
fn creation_preserves_the_owner_of_an_existing_image_folder() {
    use crate::workspace::{WorkspaceError, create_note};

    let fixture = CampaignFixture::new();
    let owner = NotePath("Rooms/Relay.MD".into());
    let alias = fixture.root.join("Rooms/Relay.md");
    fs::write(fixture.root.join(&owner.0), "# Relay").unwrap();
    if alias.exists() {
        return;
    }
    let png = one_pixel(ImageFormat::Png);
    let image = import_note_image(&fixture.store, fixture.workspace.clone(), owner, &png).unwrap();
    let request = serde_json::from_value(serde_json::json!({
        "workspace": fixture.workspace,
        "operationId": Uuid::new_v4(),
        "title": "Relay",
        "target": "Rooms/Relay.md",
        "noteType": "room",
        "initialMarkdownLf": "---\ntype: room\n---\n<!-- prep-vibe: pfm-v1 -->\n\n"
    }))
    .unwrap();

    let result = create_note(&fixture.store, request);

    assert!(matches!(result, Err(WorkspaceError::PathTaken { .. })));
    assert!(!alias.exists());
    assert_eq!(
        read_note_image(&fixture.store, fixture.workspace.clone(), image),
        Ok(png)
    );
}

#[cfg(target_os = "macos")]
#[test]
fn finder_metadata_does_not_block_images_in_a_managed_sidecar() {
    let fixture = CampaignFixture::new();
    let png = one_pixel(ImageFormat::Png);
    let original = fixture.import(&png).unwrap();
    let sidecar = fixture.sidecar();
    let metadata = sidecar.join(".DS_Store");
    fs::write(&metadata, b"Finder metadata").unwrap();
    assert_eq!(fixture.import(&png), Ok(original));

    let gif = one_pixel(ImageFormat::Gif);
    let imported = fixture.import(&gif).unwrap();
    assert_eq!(
        read_note_image(&fixture.store, fixture.workspace.clone(), imported),
        Ok(gif)
    );
    assert_eq!(fs::read(metadata).unwrap(), b"Finder metadata");

    fs::write(sidecar.join("unrelated.txt"), b"keep me").unwrap();
    assert_eq!(fixture.import(&png), Err(ImageError::AssetCollision));
}

#[test]
fn an_unrecognized_sidecar_is_occupied() {
    let fixture = CampaignFixture::new();
    let bytes = one_pixel(ImageFormat::Png);
    let sidecar = fixture.sidecar();
    fs::write(&sidecar, "Existing file").unwrap();
    assert_eq!(fixture.import(&bytes), Err(ImageError::AssetCollision));
    assert_eq!(fs::read_to_string(&sidecar).unwrap(), "Existing file");

    fs::remove_file(&sidecar).unwrap();
    fs::create_dir(&sidecar).unwrap();
    fs::write(sidecar.join(".DS_Store"), b"Finder metadata").unwrap();
    assert_eq!(fixture.import(&bytes), Err(ImageError::AssetCollision));

    let other = sidecar.join("original.png");
    fs::write(&other, b"Existing asset").unwrap();
    assert_eq!(fixture.import(&bytes), Err(ImageError::AssetCollision));
    assert_eq!(fs::read(&other).unwrap(), b"Existing asset");
    assert_eq!(fs::read_dir(sidecar).unwrap().count(), 2);
}

#[test]
fn a_content_address_with_different_bytes_is_occupied() {
    let fixture = CampaignFixture::new();
    let bytes = one_pixel(ImageFormat::Png);
    let sidecar = fixture.sidecar();
    fs::create_dir(&sidecar).unwrap();
    let name = format!("{}.png", digest(&bytes));
    let path = sidecar.join(&name);
    let other = one_pixel(ImageFormat::Jpeg);
    fs::write(&path, &other).unwrap();

    assert_eq!(fixture.import(&bytes), Err(ImageError::AssetCollision));
    assert_eq!(fs::read(path).unwrap(), other);
    let reference = NoteImageRef {
        note: fixture.note,
        file: name,
    };
    assert_eq!(
        read_note_image(&fixture.store, fixture.workspace, reference),
        Err(ImageError::ReadFailed)
    );
}

#[test]
fn an_image_requires_the_active_workspace_and_a_regular_owning_note() {
    let fixture = CampaignFixture::new();
    let bytes = one_pixel(ImageFormat::Png);
    assert_eq!(
        import_note_image(
            &fixture.store,
            WorkspaceHandle::new(),
            fixture.note.clone(),
            &bytes,
        ),
        Err(ImageError::InvalidRequest)
    );
    assert_eq!(
        import_note_image(
            &fixture.store,
            fixture.workspace.clone(),
            NotePath("../Outside.md".into()),
            &bytes,
        ),
        Err(ImageError::InvalidRequest)
    );
    assert_eq!(
        import_note_image(
            &fixture.store,
            fixture.workspace.clone(),
            NotePath("Rooms/relé [gallery].md".into()),
            &bytes,
        ),
        Err(ImageError::NoteUnavailable)
    );

    fs::remove_file(fixture.root.join(&fixture.note.0)).unwrap();
    assert_eq!(fixture.import(&bytes), Err(ImageError::NoteUnavailable));
    let reference = NoteImageRef {
        note: fixture.note,
        file: "../Outside.png".into(),
    };
    assert_eq!(
        read_note_image(&fixture.store, fixture.workspace, reference),
        Err(ImageError::InvalidRequest)
    );
}
