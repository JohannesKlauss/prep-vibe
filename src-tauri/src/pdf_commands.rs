use std::sync::Arc;

use tauri::{
    AppHandle, Manager,
    async_runtime::spawn_blocking,
    ipc::{InvokeBody, Request, Response},
};

use crate::{
    SharedStore,
    workspace::{
        self, MAX_PDF_BYTES, PdfDeleted, PdfEntry, PdfError, PdfImported, PdfRename, PdfRenamed,
        PdfTarget, WorkspaceHandle, WorkspaceStore,
    },
};

async fn run<T: Send + 'static>(
    app: AppHandle,
    fallback: PdfError,
    operation: impl FnOnce(&WorkspaceStore) -> Result<T, PdfError> + Send + 'static,
) -> Result<T, PdfError> {
    let store = Arc::clone(app.state::<SharedStore>().inner());
    spawn_blocking(move || operation(&store))
        .await
        .map_err(|_| fallback)?
}

#[tauri::command]
pub async fn list_pdfs(
    app: AppHandle,
    workspace: WorkspaceHandle,
) -> Result<Vec<PdfEntry>, PdfError> {
    run(app, PdfError::ReadFailed, move |store| {
        workspace::list_pdfs(store, workspace)
    })
    .await
}

#[tauri::command]
pub async fn import_pdf(app: AppHandle, request: Request<'_>) -> Result<PdfImported, PdfError> {
    let header = |name| {
        request
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
            .ok_or(PdfError::InvalidRequest)
    };
    let target = workspace::pdf_import_target(header("x-workspace")?, header("x-pdf-name")?)?;
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(PdfError::InvalidRequest);
    };
    if bytes.len() > MAX_PDF_BYTES {
        return Err(PdfError::TooLarge);
    }

    let bytes = bytes.clone();
    run(app, PdfError::Unconfirmed, move |store| {
        workspace::import_pdf(store, target, &bytes)
    })
    .await
}

#[tauri::command]
pub async fn read_pdf(app: AppHandle, target: PdfTarget) -> Result<Response, PdfError> {
    run(app, PdfError::ReadFailed, move |store| {
        workspace::read_pdf(store, target)
    })
    .await
    .map(Response::new)
}

#[tauri::command]
pub async fn rename_pdf(app: AppHandle, request: PdfRename) -> Result<PdfRenamed, PdfError> {
    run(app, PdfError::Unconfirmed, move |store| {
        workspace::rename_pdf(store, request)
    })
    .await
}

#[tauri::command]
pub async fn delete_pdf(app: AppHandle, target: PdfTarget) -> Result<PdfDeleted, PdfError> {
    run(app, PdfError::Unconfirmed, move |store| {
        workspace::delete_pdf(store, target)
    })
    .await
}
