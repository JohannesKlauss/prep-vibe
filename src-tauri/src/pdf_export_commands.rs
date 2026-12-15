use std::{
    io::{self, Write},
    path::{Path, PathBuf},
};

use serde::Serialize;
use tauri::{
    WebviewWindow,
    async_runtime::spawn_blocking,
    ipc::{InvokeBody, Request},
};
use tauri_plugin_dialog::DialogExt;
use tempfile::NamedTempFile;

use crate::workspace::{PdfError, PdfFilename, decode_pdf_filename, validate_pdf_bytes};

#[derive(Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum ExportPdfOutcome {
    Saved,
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

fn publish_pdf(destination: &Path, bytes: &[u8]) -> io::Result<()> {
    let directory = destination
        .parent()
        .ok_or_else(|| io::Error::from(io::ErrorKind::InvalidInput))?;
    let mut staged = NamedTempFile::new_in(directory)?;
    staged.write_all(bytes)?;
    staged.as_file().sync_all()?;
    staged.persist(destination)?;
    Ok(())
}

fn export_pdf(
    bytes: &[u8],
    choose: impl FnOnce() -> Result<Option<PathBuf>, PdfError>,
) -> Result<ExportPdfOutcome, PdfError> {
    let Some(destination) = choose()? else {
        return Ok(ExportPdfOutcome::Cancelled);
    };
    publish_pdf(&destination, bytes).map_err(|_| PdfError::WriteFailed)?;
    Ok(ExportPdfOutcome::Saved)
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
    spawn_blocking(move || export_pdf(&bytes, || choose_destination(&window, name)))
        .await
        .map_err(|_| PdfError::Unconfirmed)?
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    const PDF: &[u8] = b"%PDF-1.7\nExport bytes";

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
        let destination = directory.path().join("Packet.pdf");
        fs::write(&destination, b"Previous bytes").unwrap();

        assert_eq!(
            export_pdf(PDF, || Ok(Some(destination.clone()))),
            Ok(ExportPdfOutcome::Saved)
        );
        assert_eq!(fs::read(destination).unwrap(), PDF);
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
    }

    #[test]
    fn cancelled_picker_writes_no_file() {
        assert_eq!(
            export_pdf(PDF, || Ok(None)),
            Ok(ExportPdfOutcome::Cancelled)
        );
    }

    #[test]
    fn failed_publish_leaves_the_destination_and_cleans_up_staging() {
        let directory = tempfile::tempdir().unwrap();
        let destination = directory.path().join("Packet.pdf");
        fs::create_dir(&destination).unwrap();
        let original = destination.join("Existing data.txt");
        fs::write(&original, b"Existing data").unwrap();

        assert_eq!(
            export_pdf(PDF, || Ok(Some(destination))),
            Err(PdfError::WriteFailed)
        );
        assert_eq!(fs::read(original).unwrap(), b"Existing data");
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
    }
}
