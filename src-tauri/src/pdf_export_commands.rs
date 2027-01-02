use std::{path::PathBuf, sync::Arc};

use crate::{
    SharedStore,
    workspace::{
        PdfError, PdfFilename, WorkspaceStore, decode_pdf_filename, publish_export_pdf,
        validate_pdf_bytes,
    },
};
use serde::Serialize;
use tauri::{
    Manager, WebviewWindow,
    async_runtime::spawn_blocking,
    ipc::{InvokeBody, Request},
};
use tauri_plugin_dialog::DialogExt;

#[derive(Debug, Eq, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub(crate) enum ExportPdfOutcome {
    Saved { path: PathBuf },
    Cancelled,
}

fn choose_destination(
    window: &WebviewWindow,
    name: PdfFilename,
) -> Result<Option<PathBuf>, PdfError> {
    #[cfg(feature = "native-test")]
    if let Some(directory) = crate::native_test_directory() {
        return Ok((!directory.join("cancel-pdf-export").is_file())
            .then(|| directory.join("Exported packet.pdf")));
    }

    window
        .dialog()
        .file()
        .set_parent(window)
        .set_title("Export PDF")
        .set_file_name(name.as_ref())
        .add_filter("PDF", &["pdf"])
        .blocking_save_file()
        .map(|path| path.into_path().map_err(|_| PdfError::WriteFailed))
        .transpose()
}

fn export_pdf(
    store: &WorkspaceStore,
    bytes: &[u8],
    choose: impl FnOnce() -> Result<Option<PathBuf>, PdfError>,
) -> Result<ExportPdfOutcome, PdfError> {
    let Some(destination) = choose()? else {
        return Ok(ExportPdfOutcome::Cancelled);
    };
    publish_export_pdf(store, &destination, bytes)?;
    Ok(ExportPdfOutcome::Saved { path: destination })
}

fn decode_export<'a>(
    encoded: &str,
    body: &'a InvokeBody,
) -> Result<(PdfFilename, &'a [u8]), PdfError> {
    if encoded.match_indices('%').any(|(index, _)| {
        !encoded
            .as_bytes()
            .get(index + 1..index + 3)
            .is_some_and(|pair| pair.iter().all(u8::is_ascii_hexdigit))
    }) {
        return Err(PdfError::InvalidRequest);
    }
    let name = decode_pdf_filename(encoded)?;
    let InvokeBody::Raw(bytes) = body else {
        return Err(PdfError::InvalidRequest);
    };
    validate_pdf_bytes(bytes)?;
    Ok((name, bytes))
}

#[tauri::command]
pub(crate) async fn save_export_pdf(
    window: WebviewWindow,
    request: Request<'_>,
) -> Result<ExportPdfOutcome, PdfError> {
    let encoded = request
        .headers()
        .get("x-pdf-name")
        .and_then(|value| value.to_str().ok())
        .ok_or(PdfError::InvalidRequest)?;
    let (name, bytes) = decode_export(encoded, request.body())?;
    let bytes = bytes.to_vec();
    let store = Arc::clone(window.state::<SharedStore>().inner());
    spawn_blocking(move || export_pdf(&store, &bytes, || choose_destination(&window, name)))
        .await
        .map_err(|_| PdfError::Unconfirmed)?
}

#[cfg(target_os = "macos")]
#[tauri::command]
pub(crate) async fn reveal_export_pdf(window: WebviewWindow, path: String) -> Result<(), PdfError> {
    use objc2_app_kit::NSWorkspace;
    use objc2_foundation::{NSArray, NSString, NSURL};

    if !std::path::Path::new(&path).is_absolute() {
        return Err(PdfError::InvalidRequest);
    }
    let path = spawn_blocking(move || std::path::Path::new(&path).is_file().then_some(path))
        .await
        .map_err(|_| PdfError::Unavailable)?
        .ok_or(PdfError::Unavailable)?;

    window
        .run_on_main_thread(move || {
            let url = NSURL::fileURLWithPath(&NSString::from_str(&path));
            NSWorkspace::sharedWorkspace()
                .activateFileViewerSelectingURLs(&NSArray::from_retained_slice(&[url]));
        })
        .map_err(|_| PdfError::Unavailable)
}

#[cfg(test)]
mod tests {
    use std::{fs, os::unix::fs::symlink};

    use super::*;
    use crate::workspace::open_campaign;

    const PDF: &[u8] = b"%PDF-1.7\nExport bytes";

    #[test]
    fn refuses_to_create_or_replace_a_pdf_in_the_managed_campaign_directory() {
        let area = tempfile::tempdir().unwrap();
        let root = area.path().join("Campaign");
        fs::create_dir(&root).unwrap();
        let alias = area.path().join("Alias");
        symlink(&root, &alias).unwrap();
        let store = WorkspaceStore::new(area.path().join("workspace.json"));
        let previous = root.join("Library.pdf");
        fs::write(&previous, b"%PDF-1.7\nLibrary bytes").unwrap();
        open_campaign(&store, root.clone()).unwrap();

        assert_eq!(
            export_pdf(&store, PDF, || Ok(Some(alias.join("Library.pdf")))),
            Err(PdfError::CampaignDestination),
        );
        assert_eq!(fs::read(previous).unwrap(), b"%PDF-1.7\nLibrary bytes");
        assert_eq!(
            export_pdf(&store, PDF, || Ok(Some(root.join("New.pdf")))),
            Err(PdfError::CampaignDestination),
        );
        assert_eq!(fs::read_dir(root).unwrap().count(), 1);
    }

    #[test]
    fn validates_the_binary_request_before_the_picker() {
        let body = InvokeBody::Raw(PDF.to_vec());

        assert_eq!(
            decode_export("%C3%89cho%25.pdf", &body).unwrap().0.as_ref(),
            "Écho%.pdf"
        );
        for invalid in ["Packet%G2.pdf", "Packet.pdf%", "%2E%2E%2FPacket.pdf"] {
            assert_eq!(decode_export(invalid, &body), Err(PdfError::InvalidRequest));
        }
        assert_eq!(
            decode_export("Packet.pdf", &InvokeBody::Json("not raw bytes".into())),
            Err(PdfError::InvalidRequest)
        );
        assert_eq!(
            decode_export("Packet.pdf", &InvokeBody::Raw(b"not a PDF".to_vec())),
            Err(PdfError::InvalidPdf)
        );
    }

    #[test]
    fn writes_the_pdf_to_the_confirmed_destination() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("Campaign");
        let subdirectory = root.join("Exports");
        fs::create_dir_all(&subdirectory).unwrap();
        let store = WorkspaceStore::new(directory.path().join("workspace.json"));
        open_campaign(&store, root).unwrap();
        let destination = subdirectory.join("Packet.pdf");
        fs::write(&destination, b"Previous bytes").unwrap();

        let receipt = export_pdf(&store, PDF, || Ok(Some(destination.clone()))).unwrap();
        assert_eq!(
            serde_json::to_value(receipt).unwrap(),
            serde_json::json!({ "kind": "saved", "path": destination })
        );
        assert_eq!(fs::read(destination).unwrap(), PDF);
        assert_eq!(fs::read_dir(subdirectory).unwrap().count(), 1);
    }

    #[test]
    #[cfg(target_os = "macos")]
    fn exports_to_a_writable_folder_without_listing_permission() {
        let directory = tempfile::tempdir().unwrap();
        let destination = directory.path().join("Packet.pdf");
        let result = export_with_folder_mode(&destination, 0o300);

        assert_eq!(
            result,
            Ok(ExportPdfOutcome::Saved {
                path: destination.clone()
            })
        );
        assert_eq!(fs::read(destination).unwrap(), PDF);
    }

    #[test]
    #[cfg(target_os = "macos")]
    fn explains_missing_write_permission_and_preserves_the_existing_pdf() {
        let directory = tempfile::tempdir().unwrap();
        let destination = directory.path().join("Packet.pdf");
        fs::write(&destination, b"Previous bytes").unwrap();
        let result = export_with_folder_mode(&destination, 0o500);

        let failure = serde_json::to_value(result.unwrap_err()).unwrap();
        assert_eq!(failure["kind"], "write-failed");
        assert!(
            failure["message"].as_str().unwrap().contains("permission"),
            "{failure}"
        );
        assert_eq!(fs::read(destination).unwrap(), b"Previous bytes");
    }

    #[cfg(target_os = "macos")]
    fn export_with_folder_mode(
        destination: &std::path::Path,
        mode: u32,
    ) -> Result<ExportPdfOutcome, PdfError> {
        use std::os::unix::fs::PermissionsExt;

        let folder = destination.parent().unwrap();
        let store = WorkspaceStore::new(folder.join("workspace.json"));
        let permissions = fs::metadata(folder).unwrap().permissions();
        fs::set_permissions(folder, fs::Permissions::from_mode(mode)).unwrap();
        let result = export_pdf(&store, PDF, || Ok(Some(destination.to_owned())));
        fs::set_permissions(folder, permissions).unwrap();
        result
    }

    #[test]
    fn cancelled_picker_writes_no_file() {
        let directory = tempfile::tempdir().unwrap();
        let store = WorkspaceStore::new(directory.path().join("workspace.json"));

        let receipt = export_pdf(&store, PDF, || Ok(None)).unwrap();
        assert_eq!(
            serde_json::to_value(receipt).unwrap(),
            serde_json::json!({ "kind": "cancelled" })
        );
    }

    #[test]
    fn failed_publish_leaves_the_destination_and_cleans_up_staging() {
        let directory = tempfile::tempdir().unwrap();
        let store = WorkspaceStore::new(directory.path().join("workspace.json"));
        let destination = directory.path().join("Packet.pdf");
        fs::create_dir(&destination).unwrap();
        let original = destination.join("Existing data.txt");
        fs::write(&original, b"Existing data").unwrap();

        let result = export_pdf(&store, PDF, || Ok(Some(destination)));
        let failure = serde_json::to_value(result.unwrap_err()).unwrap();
        assert_eq!(failure["kind"], "write-failed");
        assert!(
            failure["message"].as_str().unwrap().contains("folder"),
            "{failure}"
        );
        assert_eq!(fs::read(original).unwrap(), b"Existing data");
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
    }
}
