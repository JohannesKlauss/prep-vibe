mod workspace;

use std::{path::PathBuf, sync::Arc};

use tauri::{
    AppHandle, Emitter, Manager, RunEvent, WebviewWindow, WindowEvent,
    async_runtime::spawn_blocking,
    menu::{Menu, MenuItem, Submenu},
};
use tauri_plugin_dialog::DialogExt;

use workspace::{
    Campaign, DraftChanges, NotePath, Outcome, SaveReceipt, Snapshot, WorkspaceError,
    WorkspaceHandle, WorkspaceStore,
};

type SharedStore = Arc<WorkspaceStore>;
const OPEN_FOLDER: &str = "open-folder";
const TOGGLE_RAIL: &str = "toggle-notes-rail";
const CHECK_CLOSE: &str = "check-close";

const EDITOR_MENU: &str = "editor-menu";
#[cfg(target_os = "macos")]
const PASTE_PLAIN: &str = "paste-plain";

const FORMATTING: [(&str, &str, &str); 5] = [
    ("heading", "Heading", "CmdOrCtrl+Alt+2"),
    ("paragraph", "Paragraph", "CmdOrCtrl+Alt+0"),
    ("bold", "Bold", "CmdOrCtrl+B"),
    ("italic", "Italic", "CmdOrCtrl+I"),
    ("inline-code", "Inline Code", "CmdOrCtrl+E"),
];

#[derive(serde::Serialize, Clone)]
#[serde(tag = "kind", rename_all = "kebab-case")]
enum EditorMenuAction<'a> {
    Format {
        action: &'a str,
    },
    #[cfg(target_os = "macos")]
    PastePlain {
        text: String,
    },
}

async fn run_workspace<T: Send + 'static>(
    operation: impl FnOnce() -> Result<T, WorkspaceError> + Send + 'static,
) -> Outcome<T> {
    spawn_blocking(operation)
        .await
        .unwrap_or_else(|_| Err(WorkspaceError::recovery_needed()))
        .into()
}

#[tauri::command]
async fn open_last(app: AppHandle) -> Outcome<Option<Campaign>> {
    let store = Arc::clone(app.state::<SharedStore>().inner());
    run_workspace(move || workspace::restore_campaign(&store)).await
}

fn choose_folder(window: &WebviewWindow) -> Result<Option<PathBuf>, WorkspaceError> {
    #[cfg(feature = "native-test")]
    if let Some(directory) = native_test_directory() {
        return Ok(Some(directory.join("Glass Station")));
    }

    window
        .dialog()
        .file()
        .set_parent(window)
        .set_title("Open Campaign Folder")
        .blocking_pick_folder()
        .map(|path| {
            path.into_path()
                .map_err(|_| WorkspaceError::folder_unavailable())
        })
        .transpose()
}

#[tauri::command]
async fn choose_and_open(window: WebviewWindow) -> Outcome<Option<Campaign>> {
    let store = Arc::clone(window.state::<SharedStore>().inner());
    run_workspace(move || {
        choose_folder(&window)?
            .map(|root| workspace::open_campaign(&store, root))
            .transpose()
    })
    .await
}

#[tauri::command]
async fn read_note(
    app: AppHandle,
    workspace: WorkspaceHandle,
    path: NotePath,
) -> Outcome<Snapshot> {
    let store = Arc::clone(app.state::<SharedStore>().inner());
    run_workspace(move || workspace::read_note(&store, workspace, path)).await
}

#[tauri::command]
async fn save_draft(app: AppHandle, draft: DraftChanges) -> Outcome<SaveReceipt> {
    let store = Arc::clone(app.state::<SharedStore>().inner());
    run_workspace(move || {
        #[cfg(feature = "native-test")]
        pause_native_test_save()?;

        workspace::save_draft(&store, draft)
    })
    .await
}

#[tauri::command]
fn close_after_flush(app: AppHandle) {
    app.exit(0);
}

#[cfg(feature = "native-test")]
fn pause_native_test_save() -> Result<(), WorkspaceError> {
    use std::{
        fs, thread,
        time::{Duration, Instant},
    };

    let Some(directory) = native_test_directory() else {
        return Ok(());
    };
    let pause = directory.join("pause-save");
    if pause.exists() {
        fs::write(directory.join("save-paused"), b"")
            .map_err(|_| WorkspaceError::recovery_needed())?;
        let deadline = Instant::now() + Duration::from_secs(30);
        while pause.exists() {
            if Instant::now() >= deadline {
                return Err(WorkspaceError::recovery_needed());
            }
            thread::sleep(Duration::from_millis(10));
        }
    }

    Ok(())
}

fn workspace_store(app: &AppHandle) -> tauri::Result<WorkspaceStore> {
    #[cfg(feature = "native-test")]
    if let Some(directory) = native_test_directory() {
        return Ok(WorkspaceStore::new(
            directory.join("isolated-state/last-campaign.json"),
        ));
    }

    Ok(WorkspaceStore::new(
        app.path().app_local_data_dir()?.join("last-campaign.json"),
    ))
}

#[cfg(feature = "native-test")]
fn native_test_directory() -> Option<PathBuf> {
    std::env::var_os("PREP_VIBE_NATIVE_TEST_DIR").map(PathBuf::from)
}

fn app_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::default(app)?;
    let open = MenuItem::with_id(
        app,
        OPEN_FOLDER,
        "Open Campaign Folder…",
        true,
        Some("CmdOrCtrl+O"),
    )?;
    let toggle = MenuItem::with_id(app, TOGGLE_RAIL, "Toggle Notes Rail", true, None::<&str>)?;
    let format = Submenu::new(app, "Format", true)?;
    for (action, label, accelerator) in FORMATTING {
        format.append(&MenuItem::with_id(
            app,
            action,
            label,
            true,
            Some(accelerator),
        )?)?;
    }
    for (index, item) in menu.items()?.into_iter().enumerate() {
        if let Some(submenu) = item.as_submenu() {
            match submenu.text()?.as_str() {
                "File" => submenu.prepend(&open)?,
                "View" => {
                    menu.insert(&format, index)?;
                    submenu.prepend(&toggle)?;
                }
                #[cfg(target_os = "macos")]
                "Edit" => submenu.append(&MenuItem::with_id(
                    app,
                    PASTE_PLAIN,
                    "Paste as Plain Text",
                    true,
                    Some("CmdOrCtrl+Shift+V"),
                )?)?,
                _ => {}
            }
        }
    }

    Ok(menu)
}

fn main() {
    let builder = tauri::Builder::default().plugin(tauri_plugin_dialog::init());

    #[cfg(feature = "native-test")]
    let builder = builder.plugin(tauri_plugin_wdio_webdriver::init());

    builder
        .menu(app_menu)
        .on_menu_event(|app, event| {
            let command = event.id().as_ref();
            if matches!(command, OPEN_FOLDER | TOGGLE_RAIL) {
                let _ = app.emit(command, ());
            } else if FORMATTING.iter().any(|(action, _, _)| *action == command) {
                let _ = app.emit_to(
                    "main",
                    EDITOR_MENU,
                    EditorMenuAction::Format { action: command },
                );
            }
            #[cfg(target_os = "macos")]
            if command == PASTE_PLAIN {
                use objc2_app_kit::{NSPasteboard, NSPasteboardTypeString};

                // AppKit provides this immutable singleton pasteboard type.
                if let Some(text) = NSPasteboard::generalPasteboard()
                    .stringForType(unsafe { NSPasteboardTypeString })
                {
                    let _ = app.emit_to(
                        "main",
                        EDITOR_MENU,
                        EditorMenuAction::PastePlain {
                            text: text.to_string(),
                        },
                    );
                }
            }
        })
        .setup(|app| {
            app.manage(Arc::new(workspace_store(app.handle())?));
            #[cfg(feature = "native-test")]
            if native_test_directory().is_some()
                && let Some(window) = app.get_webview_window("main")
            {
                // WKWebView reports DOM-only selection changes to the editor only
                // while this bundled test window is the active native window.
                window.set_focus()?;
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            open_last,
            choose_and_open,
            read_note,
            save_draft,
            close_after_flush
        ])
        .build(tauri::generate_context!())
        .expect("Prep Vibe could not start")
        .run(|app, event| match event {
            RunEvent::WindowEvent {
                event: WindowEvent::CloseRequested { api, .. },
                ..
            } => {
                api.prevent_close();
                let _ = app.emit(CHECK_CLOSE, ());
            }
            RunEvent::ExitRequested {
                code: None, api, ..
            } => {
                api.prevent_exit();
                let _ = app.emit(CHECK_CLOSE, ());
            }
            _ => {}
        });
}
