use std::{ffi::OsStr, fs, path::PathBuf};

use tempfile::TempDir;

use super::*;
use crate::workspace::{open_campaign, restore_campaign};

const PDF_BYTES: &[u8] = b"%PDF-1.7\nImported bytes";

struct Fixture {
    _area: TempDir,
    root: PathBuf,
    workspace: WorkspaceHandle,
    store: WorkspaceStore,
}

impl Fixture {
    fn open() -> Self {
        let area = tempfile::tempdir().unwrap();
        let root = area.path().join("campaign");
        fs::create_dir(&root).unwrap();
        let store = WorkspaceStore::new(area.path().join("workspace.json"));
        let workspace = open_campaign(&store, root.clone()).unwrap().workspace;
        Self {
            _area: area,
            root,
            workspace,
            store,
        }
    }

    fn target(&self, name: &str) -> PdfTarget {
        PdfTarget {
            workspace: self.workspace.clone(),
            name: filename(name),
        }
    }

    fn rename(&self, from: &str, to: &str) -> Result<PdfRenamed, PdfError> {
        rename_pdf(
            &self.store,
            PdfRename {
                workspace: self.workspace.clone(),
                r#move: PdfMove {
                    from: filename(from),
                    to: filename(to),
                },
            },
        )
    }
}

fn filename(name: &str) -> PdfFilename {
    PdfFilename::try_from(name.to_owned()).unwrap()
}

#[test]
fn export_stays_in_the_open_directory_when_its_previous_path_is_replaced() {
    let area = tempfile::tempdir().unwrap();
    let selected = area.path().join("Selected");
    let relocated = area.path().join("Relocated");
    fs::create_dir(&selected).unwrap();
    let parent = Dir::open_ambient_dir(&selected, ambient_authority()).unwrap();

    fs::rename(&selected, &relocated).unwrap();
    fs::create_dir(&selected).unwrap();
    fs::write(selected.join("Packet.pdf"), b"Existing PDF").unwrap();

    files::publish_export(&parent, OsStr::new("Packet.pdf"), PDF_BYTES).unwrap();

    assert_eq!(
        fs::read(selected.join("Packet.pdf")).unwrap(),
        b"Existing PDF"
    );
    assert_eq!(fs::read(relocated.join("Packet.pdf")).unwrap(), PDF_BYTES);
}

#[test]
fn folded_destination_conflicts_keep_the_original_pdf_and_catalog() {
    let fixture = Fixture::open();
    fs::write(fixture.root.join("Écho.pdf"), b"original PDF").unwrap();
    fs::write(fixture.root.join("Source.pdf"), b"source PDF").unwrap();
    let target = "e\u{301}CHO.PDF";
    assert_eq!(
        import_pdf(&fixture.store, fixture.target(target), PDF_BYTES).unwrap_err(),
        PdfError::NameTaken(filename(target)),
    );
    assert_eq!(
        fixture.rename("Source.pdf", target).unwrap_err(),
        PdfError::NameTaken(filename(target)),
    );
    assert_eq!(
        fs::read(fixture.root.join("Écho.pdf")).unwrap(),
        b"original PDF"
    );
    assert_eq!(
        fs::read(fixture.root.join("Source.pdf")).unwrap(),
        b"source PDF"
    );
    assert_eq!(fs::read_dir(&fixture.root).unwrap().count(), 2);
    assert_eq!(
        list_pdfs(&fixture.store, fixture.workspace.clone())
            .unwrap()
            .len(),
        2
    );
}

#[test]
fn reopen_finds_only_regular_visible_root_pdfs_and_rejects_an_old_handle() {
    use std::os::unix::fs::symlink;

    let fixture = Fixture::open();
    fs::write(fixture.root.join("Relay.PDF"), PDF_BYTES).unwrap();
    fs::write(fixture.root.join(".hidden.pdf"), PDF_BYTES).unwrap();
    fs::create_dir(fixture.root.join("nested.pdf")).unwrap();
    fs::write(fixture.root.join("nested.pdf/log.pdf"), PDF_BYTES).unwrap();
    symlink("Relay.PDF", fixture.root.join("alias.pdf")).unwrap();
    let unrelated = fixture
        .root
        .join(".prep-vibe-pdf-314e924f-2922-4990-bae5-bd03634dfff5.tmp");
    fs::write(&unrelated, b"unrelated file").unwrap();

    let campaign = restore_campaign(&fixture.store).unwrap().unwrap();
    assert_eq!(
        campaign.pdfs,
        [PdfEntry {
            name: filename("Relay.PDF")
        }]
    );
    assert_eq!(fs::read(unrelated).unwrap(), b"unrelated file");
    assert_eq!(
        read_pdf(&fixture.store, fixture.target("Relay.PDF")),
        Err(PdfError::StaleWorkspace)
    );
    assert_eq!(
        read_pdf(
            &fixture.store,
            PdfTarget {
                workspace: campaign.workspace,
                name: filename("alias.pdf"),
            }
        ),
        Err(PdfError::Unavailable)
    );
}

#[test]
fn imported_bytes_survive_a_case_only_rename() {
    let fixture = Fixture::open();
    let imported = import_pdf(&fixture.store, fixture.target("Relay.pdf"), PDF_BYTES).unwrap();
    assert_eq!(imported.name, filename("Relay.pdf"));
    let renamed = fixture.rename("Relay.pdf", "relay.pdf").unwrap();
    assert_eq!(renamed.r#move.to, filename("relay.pdf"));
    assert_eq!(
        read_pdf(&fixture.store, fixture.target("relay.pdf")).unwrap(),
        PDF_BYTES
    );
    assert_eq!(
        read_pdf(&fixture.store, fixture.target("Relay.pdf")),
        Err(PdfError::Unavailable)
    );
    assert_eq!(fs::read_dir(&fixture.root).unwrap().count(), 1);
}

#[test]
fn native_import_rejects_non_pdf_bytes_before_publishing() {
    let fixture = Fixture::open();
    assert_eq!(
        import_pdf(&fixture.store, fixture.target("Relay.pdf"), b"other bytes").unwrap_err(),
        PdfError::InvalidPdf,
    );
    assert_eq!(fs::read_dir(&fixture.root).unwrap().count(), 0);
}
