mod pdf_commands;
mod pdf_export_commands;
mod updater;
mod workspace;

use std::{path::PathBuf, sync::Arc};

use tauri::{
    AppHandle, Emitter, Manager, RunEvent, WebviewWindow, WindowEvent,
    async_runtime::spawn_blocking,
    ipc::{InvokeBody, Request, Response},
    menu::{Menu, MenuItem, Submenu},
};
use tauri_plugin_dialog::DialogExt;

use workspace::{
    Campaign, CreateReceipt, CreateRequest, DraftChanges, DraftOpen, NewNoteRequest, NotePath,
    Outcome, SaveReceipt, Snapshot, WorkspaceError, WorkspaceHandle, WorkspaceStore,
};

type SharedStore = Arc<WorkspaceStore>;
const OPEN_FOLDER: &str = "open-folder";
const OPEN_RECENT: &str = "open-recent";
const RECENT_PREFIX: &str = "open-recent:";
const NEW_NOTE: &str = "new-note";
const EXPORT_PDF: &str = "export-pdf";
const TOGGLE_RAIL: &str = "toggle-notes-rail";
const TOGGLE_READING: &str = "toggle-reading";
const CHECK_CLOSE: &str = "check-close";
#[cfg(target_os = "macos")]
const UNDO: &str = "undo";
#[cfg(target_os = "macos")]
const REDO: &str = "redo";
#[cfg(all(
    feature = "release-updater",
    target_os = "macos",
    target_arch = "aarch64"
))]
const CHECK_UPDATE: &str = "check-update";

struct NewNoteMenu(MenuItem<tauri::Wry>);
struct RecentMenu(Submenu<tauri::Wry>);

const MAKE_PASSAGE_LINKABLE: &str = "make-passage-linkable";
const EDITOR_MENU: &str = "editor-menu";
const GO_COMMAND: &str = "go-command";
const GO_FOLLOW: &str = "go-follow";
const GO_RETURN: &str = "go-return";
const GO_SEARCH: &str = "go-search-notes";
const GO_PALETTE: &str = "go-command-palette";

#[derive(Clone, Copy, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "kebab-case")]
enum GoCommand {
    Follow,
    Return,
    SearchNotes,
    FindInNote,
    CommandPalette,
}

fn emit_go_to_window(window: &WebviewWindow, command: GoCommand) -> tauri::Result<()> {
    window.emit_to(
        tauri::EventTarget::webview_window(window.label()),
        GO_COMMAND,
        command,
    )
}

fn emit_go_command(app: &AppHandle, command: GoCommand) -> tauri::Result<()> {
    if let Some(window) = app.get_webview_window("main")
        && window.is_focused()?
    {
        emit_go_to_window(&window, command)?;
    }

    Ok(())
}
#[cfg(target_os = "macos")]
fn register_go_shortcuts(app: AppHandle) {
    use block2::RcBlock;
    use objc2_app_kit::{NSEvent, NSEventMask, NSEventModifierFlags as Flags};
    use std::ptr::{NonNull, null_mut};

    const RETURN_KEY: u16 = 0x24;
    const KEYPAD_ENTER_KEY: u16 = 0x4c;
    let handler = RcBlock::new(move |event: NonNull<NSEvent>| {
        // AppKit owns this event for the duration of the callback.
        let key = unsafe { event.as_ref() };
        let modifiers =
            key.modifierFlags() & (Flags::Command | Flags::Control | Flags::Option | Flags::Shift);

        let command = match (key.keyCode(), modifiers) {
            (RETURN_KEY | KEYPAD_ENTER_KEY, Flags::Command) => GoCommand::Follow,
            (RETURN_KEY | KEYPAD_ENTER_KEY, modifiers)
                if modifiers == (Flags::Command | Flags::Shift) =>
            {
                GoCommand::Return
            }
            (_, Flags::Command) => {
                let characters = key
                    .charactersIgnoringModifiers()
                    .map(|value| value.to_string());
                match characters.as_deref() {
                    Some("p" | "P") => GoCommand::CommandPalette,
                    Some("o" | "O") => GoCommand::SearchNotes,
                    Some("f" | "F") => GoCommand::FindInNote,
                    _ => return event.as_ptr(),
                }
            }
            _ => return event.as_ptr(),
        };

        if !key.isARepeat() {
            let _ = emit_go_command(&app, command);
        }

        null_mut()
    });

    // Handle Go shortcuts before WKWebView or the menu responder can act on them.
    // Returning null keeps each keypress on one dispatch path.
    // AppKit keeps the block for the application's lifetime.
    unsafe {
        NSEvent::addLocalMonitorForEventsMatchingMask_handler(NSEventMask::KeyDown, &handler)
    };
}

#[cfg(target_os = "macos")]
const PASTE_PLAIN: &str = "paste-plain";

#[derive(Clone, Copy, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "kebab-case")]
enum FormatAction {
    Heading,
    Paragraph,
    Bold,
    Italic,
    InlineCode,
}

#[derive(serde::Deserialize)]
struct FormatMenuItem {
    action: FormatAction,
    label: String,
    shortcut: String,
}

impl FormatAction {
    fn from_menu_id(id: &str) -> Option<Self> {
        let id = serde::de::value::StrDeserializer::<serde::de::value::Error>::new(id);
        serde::Deserialize::deserialize(id).ok()
    }

    fn menu_id(self) -> &'static str {
        match self {
            Self::Heading => "heading",
            Self::Paragraph => "paragraph",
            Self::Bold => "bold",
            Self::Italic => "italic",
            Self::InlineCode => "inline-code",
        }
    }
}

#[derive(serde::Serialize, Clone)]
#[serde(tag = "kind", rename_all = "kebab-case")]
enum EditorMenuAction {
    MakePassageLinkable,
    Format {
        action: FormatAction,
    },
    #[cfg(target_os = "macos")]
    PastePlain {
        text: String,
    },
}

fn format_menu_items() -> Result<Vec<FormatMenuItem>, serde_json::Error> {
    serde_json::from_str(include_str!("../../src/writing/editor/editor-menu.json"))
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
    let outcome = run_workspace(move || workspace::restore_campaign(&store)).await;
    enable_new_note_menu(&app, &outcome);
    let _ = refresh_recent_menu(&app);
    outcome
}

fn refresh_recent_menu(app: &AppHandle) -> tauri::Result<()> {
    let Some(menu) = app.try_state::<RecentMenu>() else {
        return Ok(());
    };
    let Ok(folders) = workspace::recent_folders(&app.state::<SharedStore>()) else {
        return menu.0.set_enabled(false);
    };
    for item in menu.0.items()? {
        menu.0.remove(&item)?;
    }
    for (key, path) in &folders {
        menu.0.append(&MenuItem::with_id(
            app,
            format!("{RECENT_PREFIX}{key}"),
            path.display().to_string().replace('&', "&&"),
            true,
            None::<&str>,
        )?)?;
    }
    menu.0.set_enabled(!folders.is_empty())
}

fn enable_new_note_menu(app: &AppHandle, outcome: &Outcome<Option<Campaign>>) {
    if let Outcome::Ok { value: Some(_) } = outcome
        && let Some(menu) = app.try_state::<NewNoteMenu>()
    {
        let _ = menu.0.set_enabled(true);
    }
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
async fn choose_and_open(
    window: WebviewWindow,
    recent: Option<String>,
) -> Outcome<Option<Campaign>> {
    let store = Arc::clone(window.state::<SharedStore>().inner());
    let chooser = window.clone();
    let outcome = run_workspace(move || {
        if let Some(key) = recent {
            return workspace::open_recent(&store, &key).map(Some);
        }
        choose_folder(&chooser)?
            .map(|root| workspace::open_campaign(&store, root))
            .transpose()
    })
    .await;
    enable_new_note_menu(window.app_handle(), &outcome);
    if matches!(outcome, Outcome::Ok { value: Some(_) }) {
        let _ = refresh_recent_menu(window.app_handle());
    }
    outcome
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
async fn import_note_image(
    app: AppHandle,
    request: Request<'_>,
) -> Result<workspace::NoteImageRef, workspace::ImageError> {
    use workspace::ImageError;
    let header = |name| {
        request
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
            .ok_or(ImageError::InvalidRequest)
    };
    let (workspace, note) =
        workspace::image_import_target(header("x-workspace")?, header("x-note")?)?;
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(ImageError::InvalidRequest);
    };
    if bytes.len() > workspace::MAX_IMAGE_BYTES {
        return Err(ImageError::ImageTooLarge);
    }

    let store = Arc::clone(app.state::<SharedStore>().inner());
    let bytes = bytes.clone();
    spawn_blocking(move || workspace::import_note_image(&store, workspace, note, &bytes))
        .await
        .map_err(|_| ImageError::WriteFailed)?
}

#[tauri::command]
async fn read_note_image(
    app: AppHandle,
    workspace: WorkspaceHandle,
    image: workspace::NoteImageRef,
) -> Result<Response, workspace::ImageError> {
    let store = Arc::clone(app.state::<SharedStore>().inner());
    spawn_blocking(move || workspace::read_note_image(&store, workspace, image))
        .await
        .map_err(|_| workspace::ImageError::ReadFailed)?
        .map(Response::new)
}

#[tauri::command]
async fn list_reference_sources(
    app: AppHandle,
    workspace: WorkspaceHandle,
) -> Outcome<Vec<NotePath>> {
    let store = Arc::clone(app.state::<SharedStore>().inner());
    run_workspace(move || workspace::list_reference_sources(&store, workspace)).await
}

#[tauri::command]
async fn rename_note(
    app: AppHandle,
    request: workspace::RenameRequest,
) -> Result<workspace::RenameOutcome, String> {
    let store = Arc::clone(app.state::<SharedStore>().inner());
    spawn_blocking(move || {
        #[cfg(feature = "native-test")]
        if native_test_directory().is_some() {
            return workspace::rename_at_checkpoints(&store, request, |stage| match stage {
                workspace::RenameCheckpoint::AfterNoteMove => {
                    pause_native_test_at("pause-rename-move", "rename-move-paused")
                }
                workspace::RenameCheckpoint::AfterRewrite => Ok(()),
            });
        }
        workspace::rename_note(&store, request)
    })
    .await
    .map(Into::into)
    .map_err(|_| "Prep Vibe couldn’t confirm the note rename.".into())
}

#[tauri::command]
async fn deletion_catalog(
    app: AppHandle,
    workspace: WorkspaceHandle,
    path: NotePath,
) -> workspace::NoteMutationOutcome<Vec<NotePath>> {
    let store = Arc::clone(app.state::<SharedStore>().inner());
    spawn_blocking(move || workspace::deletion_catalog(&store, workspace, path))
        .await
        .unwrap_or_else(|_| Err(WorkspaceError::recovery_needed().into()))
        .into()
}

#[tauri::command]
async fn delete_note(
    app: AppHandle,
    request: workspace::DeleteNoteRequest,
) -> workspace::NoteMutationOutcome<workspace::DeleteReceipt> {
    let store = Arc::clone(app.state::<SharedStore>().inner());
    spawn_blocking(move || {
        #[cfg(feature = "native-test")]
        if native_test_directory().is_some_and(|directory| directory.join("fail-trash").is_file()) {
            return workspace::delete_with_trash_failure(&store, request);
        }
        workspace::delete_note(&store, request)
    })
    .await
    .unwrap_or_else(|_| Err(WorkspaceError::recovery_needed().into()))
    .into()
}

#[tauri::command]
async fn restore_note(
    app: AppHandle,
    request: workspace::RestoreNoteRequest,
) -> workspace::NoteMutationOutcome<workspace::RestoreReceipt> {
    let store = Arc::clone(app.state::<SharedStore>().inner());
    spawn_blocking(move || workspace::restore_note(&store, request))
        .await
        .unwrap_or_else(|_| Err(WorkspaceError::recovery_needed().into()))
        .into()
}

#[tauri::command]
async fn open_draft(
    app: AppHandle,
    workspace: WorkspaceHandle,
    path: NotePath,
) -> Outcome<DraftOpen> {
    let store = Arc::clone(app.state::<SharedStore>().inner());
    run_workspace(move || {
        let opened = workspace::open_draft(&store, workspace, path)?;

        #[cfg(feature = "native-test")]
        pause_native_test_at("pause-open", "open-paused")?;

        Ok(opened)
    })
    .await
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
async fn create_note(app: AppHandle, request: NewNoteRequest) -> Outcome<Snapshot> {
    let store = Arc::clone(app.state::<SharedStore>().inner());
    run_workspace(move || workspace::create_note(&store, request)).await
}

#[tauri::command]
async fn create_and_link(app: AppHandle, request: CreateRequest) -> Outcome<CreateReceipt> {
    let store = Arc::clone(app.state::<SharedStore>().inner());
    run_workspace(move || {
        #[cfg(feature = "native-test")]
        if native_test_directory().is_some() {
            return workspace::create_with_checkpoint(&store, request, pause_native_test_create);
        }

        workspace::create_and_link(&store, request)
    })
    .await
}

#[tauri::command]
async fn recover_draft(app: AppHandle, draft: DraftChanges) -> Outcome<()> {
    let store = Arc::clone(app.state::<SharedStore>().inner());
    run_workspace(move || workspace::recover_draft(&store, draft)).await
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct DiscardedDraft {
    workspace: WorkspaceHandle,
    path: NotePath,
}

#[tauri::command]
async fn close_after_flush(app: AppHandle, discard: Option<Vec<DiscardedDraft>>) {
    if let Some(discarded) = discard {
        let store = Arc::clone(app.state::<SharedStore>().inner());
        // Explicit discard allows exit even when app support storage is unavailable.
        let _ = run_workspace(move || {
            for draft in discarded {
                let _ = workspace::discard_recovery(&store, draft.workspace, draft.path);
            }
            Ok(())
        })
        .await;
    }
    app.exit(0);
}

#[cfg(feature = "native-test")]
fn pause_native_test_save() -> Result<(), WorkspaceError> {
    pause_native_test_at("pause-save", "save-paused")
}

#[cfg(feature = "native-test")]
fn pause_native_test_create(checkpoint: workspace::CreateCheckpoint) -> Result<(), WorkspaceError> {
    use workspace::CreateCheckpoint;

    match checkpoint {
        CreateCheckpoint::IntentRecorded => {
            pause_native_test_at("pause-create-intent", "create-intent-paused")
        }
        CreateCheckpoint::TargetPublished => {
            pause_native_test_at("pause-create-target", "create-target-paused")
        }
        CreateCheckpoint::SourceWritten => {
            pause_native_test_at("pause-create-source", "create-source-paused")
        }
    }
}

#[cfg(feature = "native-test")]
fn pause_native_test_at(pause: &str, marker: &str) -> Result<(), WorkspaceError> {
    use std::{
        fs, thread,
        time::{Duration, Instant},
    };

    let Some(directory) = native_test_directory() else {
        return Ok(());
    };
    let pause = directory.join(pause);
    if pause.exists() {
        fs::write(directory.join(marker), b"").map_err(|_| WorkspaceError::recovery_needed())?;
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

#[cfg(feature = "native-test")]
#[tauri::command]
fn emit_test_go_command(window: WebviewWindow, command: GoCommand) -> Result<(), String> {
    if native_test_directory().is_none() {
        return Err("Missing isolated native test workspace.".into());
    }

    emit_go_to_window(&window, command).map_err(|error| error.to_string())
}

#[cfg(all(feature = "native-test", target_os = "macos"))]
#[tauri::command]
fn perform_test_file_item(submenu: Option<String>, title: String) -> Result<(), String> {
    use objc2::MainThreadMarker;
    use objc2_app_kit::NSApplication;
    use objc2_foundation::NSString;

    if native_test_directory().is_none() {
        return Err("Missing isolated native test workspace.".into());
    }

    let main_thread = MainThreadMarker::new().ok_or("Expected the AppKit main thread.")?;
    let menu = NSApplication::sharedApplication(main_thread)
        .mainMenu()
        .ok_or("Missing application menu.")?;
    let file = menu
        .itemWithTitle(&NSString::from_str("File"))
        .and_then(|item| item.submenu())
        .ok_or("Missing File menu.")?;
    let items = match submenu {
        Some(name) => file
            .itemWithTitle(&NSString::from_str(&name))
            .filter(|item| item.isEnabled())
            .and_then(|item| item.submenu())
            .ok_or_else(|| format!("Missing or disabled {name} submenu."))?,
        None => file,
    };
    let index = items.indexOfItemWithTitle(&NSString::from_str(&title));
    if index < 0 {
        return Err(format!("Missing {title} menu item."));
    }

    items.performActionForItemAtIndex(index);
    Ok(())
}

#[cfg(all(
    feature = "release-updater",
    target_os = "macos",
    target_arch = "aarch64"
))]
fn insert_update_menu(app: &AppHandle, menu: &Menu<tauri::Wry>) -> tauri::Result<()> {
    if let Some(item) = menu
        .items()?
        .first()
        .and_then(|item| item.as_submenu().cloned())
    {
        item.insert(
            &MenuItem::with_id(app, CHECK_UPDATE, "Check for Updates…", true, None::<&str>)?,
            1,
        )?;
    }
    Ok(())
}

fn insert_file_commands(app: &AppHandle, file: &Submenu<tauri::Wry>) -> tauri::Result<()> {
    let export = Submenu::new(app, "Export", true)?;
    export.append(&MenuItem::with_id(
        app,
        EXPORT_PDF,
        "PDF…",
        true,
        Some("CmdOrCtrl+E"),
    )?)?;
    file.prepend(&export)?;
    let recent = Submenu::new(app, "Open Recent", false)?;
    file.prepend(&recent)?;
    app.manage(RecentMenu(recent));
    file.prepend(&MenuItem::with_id(
        app,
        OPEN_FOLDER,
        "Open Campaign Folder…",
        true,
        None::<&str>,
    )?)?;
    let new_note = MenuItem::with_id(app, NEW_NOTE, "New Note…", false, Some("CmdOrCtrl+N"))?;
    file.prepend(&new_note)?;
    app.manage(NewNoteMenu(new_note));
    Ok(())
}

fn format_menu(app: &AppHandle) -> tauri::Result<Submenu<tauri::Wry>> {
    let format = Submenu::new(app, "Format", true)?;
    for item in format_menu_items().map_err(tauri::Error::Json)? {
        let accelerator = item
            .shortcut
            .replacen("Mod-", "CmdOrCtrl+", 1)
            .replace('-', "+");
        format.append(&MenuItem::with_id(
            app,
            item.action.menu_id(),
            item.label,
            true,
            Some(accelerator),
        )?)?;
    }
    Ok(format)
}

#[cfg(target_os = "macos")]
fn reserve_close_tab_shortcut(app: &AppHandle, submenu: &Submenu<tauri::Wry>) -> tauri::Result<()> {
    for (index, item) in submenu.items()?.into_iter().enumerate() {
        if let Some(predefined) = item.as_predefined_menuitem()
            && predefined.text()? == "Close"
        {
            // Reserve Command-W for the webview and keep window close on its existing route.
            submenu.remove(&item)?;
            submenu.insert(
                &MenuItem::with_id(app, CHECK_CLOSE, "Close Window", true, None::<&str>)?,
                index,
            )?;
            break;
        }
    }

    Ok(())
}

#[cfg(target_os = "macos")]
fn install_edit_commands(app: &AppHandle, submenu: &Submenu<tauri::Wry>) -> tauri::Result<()> {
    for (index, item) in submenu.items()?.into_iter().enumerate() {
        let Some(predefined) = item.as_predefined_menuitem() else {
            continue;
        };
        let (id, label, shortcut) = match predefined.text()?.as_str() {
            "Undo" => (UNDO, "Undo", "CmdOrCtrl+Z"),
            "Redo" => (REDO, "Redo", "CmdOrCtrl+Shift+Z"),
            _ => continue,
        };
        submenu.remove(&item)?;
        submenu.insert(
            &MenuItem::with_id(app, id, label, true, Some(shortcut))?,
            index,
        )?;
    }

    submenu.append(&MenuItem::with_id(
        app,
        PASTE_PLAIN,
        "Paste as Plain Text",
        true,
        Some("CmdOrCtrl+Shift+V"),
    )?)
}

fn go_menu(app: &AppHandle) -> tauri::Result<Submenu<tauri::Wry>> {
    let go = Submenu::new(app, "Go", true)?;
    go.append(&MenuItem::with_id(
        app,
        GO_PALETTE,
        "Command Palette…",
        true,
        Some("CmdOrCtrl+P"),
    )?)?;
    go.append(&MenuItem::with_id(
        app,
        GO_SEARCH,
        "Search Notes…",
        true,
        Some("CmdOrCtrl+O"),
    )?)?;
    go.append(&MenuItem::with_id(
        app,
        MAKE_PASSAGE_LINKABLE,
        "Make Passage Linkable",
        true,
        Some("CmdOrCtrl+Alt+L"),
    )?)?;
    go.append(&MenuItem::with_id(
        app,
        GO_FOLLOW,
        "Follow Link",
        true,
        Some("CmdOrCtrl+Enter"),
    )?)?;
    go.append(&MenuItem::with_id(
        app,
        GO_RETURN,
        "Return to Draft",
        true,
        Some("CmdOrCtrl+Shift+Enter"),
    )?)?;

    Ok(go)
}

fn app_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::default(app)?;
    #[cfg(all(
        feature = "release-updater",
        target_os = "macos",
        target_arch = "aarch64"
    ))]
    insert_update_menu(app, &menu)?;
    let toggle = MenuItem::with_id(app, TOGGLE_RAIL, "Toggle Notes Rail", true, None::<&str>)?;
    let reading = MenuItem::with_id(
        app,
        TOGGLE_READING,
        "Toggle Reading Mode",
        true,
        Some("CmdOrCtrl+Shift+E"),
    )?;
    let format = format_menu(app)?;
    let go = go_menu(app)?;

    for (index, item) in menu.items()?.into_iter().enumerate() {
        if let Some(submenu) = item.as_submenu() {
            match submenu.text()?.as_str() {
                "File" => {
                    #[cfg(target_os = "macos")]
                    reserve_close_tab_shortcut(app, submenu)?;
                    insert_file_commands(app, submenu)?;
                }
                #[cfg(target_os = "macos")]
                "Window" => reserve_close_tab_shortcut(app, submenu)?,
                "View" => {
                    menu.insert(&format, index)?;
                    menu.insert(&go, index + 2)?;
                    submenu.prepend(&reading)?;
                    submenu.prepend(&toggle)?;
                }
                #[cfg(target_os = "macos")]
                "Edit" => install_edit_commands(app, submenu)?,
                _ => {}
            }
        }
    }

    Ok(menu)
}

fn dispatch_menu_command(app: &AppHandle, command: &str) -> tauri::Result<()> {
    if let Some(key) = command.strip_prefix(RECENT_PREFIX) {
        return app.emit_to(tauri::EventTarget::webview_window("main"), OPEN_RECENT, key);
    }
    match command {
        OPEN_FOLDER | NEW_NOTE | EXPORT_PDF | TOGGLE_RAIL | TOGGLE_READING | CHECK_CLOSE => {
            app.emit(command, ())
        }
        #[cfg(all(
            feature = "release-updater",
            target_os = "macos",
            target_arch = "aarch64"
        ))]
        CHECK_UPDATE => app.emit_to(tauri::EventTarget::webview_window("main"), CHECK_UPDATE, ()),
        MAKE_PASSAGE_LINKABLE => app.emit_to(
            tauri::EventTarget::webview_window("main"),
            EDITOR_MENU,
            EditorMenuAction::MakePassageLinkable,
        ),
        GO_FOLLOW => emit_go_command(app, GoCommand::Follow),
        GO_RETURN => emit_go_command(app, GoCommand::Return),
        GO_SEARCH => emit_go_command(app, GoCommand::SearchNotes),
        GO_PALETTE => emit_go_command(app, GoCommand::CommandPalette),
        #[cfg(target_os = "macos")]
        UNDO | REDO => app.emit_to(tauri::EventTarget::webview_window("main"), command, ()),
        #[cfg(target_os = "macos")]
        PASTE_PLAIN => paste_plain(app),
        _ => {
            if let Some(action) = FormatAction::from_menu_id(command) {
                app.emit_to(
                    tauri::EventTarget::webview_window("main"),
                    EDITOR_MENU,
                    EditorMenuAction::Format { action },
                )?;
            }
            Ok(())
        }
    }
}

#[cfg(target_os = "macos")]
fn paste_plain(app: &AppHandle) -> tauri::Result<()> {
    use objc2_app_kit::{NSPasteboard, NSPasteboardTypeString};

    // AppKit provides this immutable singleton pasteboard type.
    if let Some(text) =
        NSPasteboard::generalPasteboard().stringForType(unsafe { NSPasteboardTypeString })
    {
        app.emit_to(
            tauri::EventTarget::webview_window("main"),
            EDITOR_MENU,
            EditorMenuAction::PastePlain {
                text: text.to_string(),
            },
        )?;
    }
    Ok(())
}

fn setup_app(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    app.manage(Arc::new(workspace_store(app.handle())?));
    #[cfg(target_os = "macos")]
    register_go_shortcuts(app.handle().clone());
    #[cfg(feature = "native-test")]
    if native_test_directory().is_some()
        && let Some(window) = app.get_webview_window("main")
    {
        window.set_size(tauri::LogicalSize::new(1024.0, 682.0))?;
        // WKWebView reports DOM-only selection changes to the editor only
        // while this bundled test window is the active native window.
        window.set_focus()?;
    }
    Ok(())
}

fn main() {
    let builder = tauri::Builder::default().plugin(tauri_plugin_dialog::init());

    #[cfg(all(
        feature = "release-updater",
        target_os = "macos",
        target_arch = "aarch64"
    ))]
    let builder = builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(updater::UpdateSession::default());

    #[cfg(feature = "native-test")]
    let builder = builder.plugin(tauri_plugin_wdio_webdriver::init());

    builder
        .menu(app_menu)
        .on_menu_event(|app, event| {
            let _ = dispatch_menu_command(app, event.id().as_ref());
        })
        .setup(setup_app)
        .invoke_handler(tauri::generate_handler![
            updater::check_for_update,
            #[cfg(all(
                feature = "release-updater",
                target_os = "macos",
                target_arch = "aarch64"
            ))]
            updater::download_update,
            #[cfg(all(
                feature = "release-updater",
                target_os = "macos",
                target_arch = "aarch64"
            ))]
            updater::install_update,
            open_last,
            choose_and_open,
            read_note,
            import_note_image,
            read_note_image,
            pdf_commands::list_pdfs,
            pdf_commands::import_pdf,
            pdf_commands::read_pdf,
            pdf_commands::rename_pdf,
            pdf_commands::delete_pdf,
            pdf_export_commands::save_export_pdf,
            #[cfg(target_os = "macos")]
            pdf_export_commands::reveal_export_pdf,
            deletion_catalog,
            list_reference_sources,
            rename_note,
            delete_note,
            restore_note,
            open_draft,
            save_draft,
            create_note,
            create_and_link,
            recover_draft,
            close_after_flush,
            #[cfg(feature = "native-test")]
            emit_test_go_command,
            #[cfg(all(feature = "native-test", target_os = "macos"))]
            perform_test_file_item
        ])
        .build(tauri::generate_context!())
        .expect("Prep Vibe could not start")
        .run(handle_run_event);
}

fn handle_run_event(app: &AppHandle, event: RunEvent) {
    match event {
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
    }
}

#[cfg(test)]
mod menu_tests {
    use super::{EditorMenuAction, FormatAction, format_menu_items};

    #[test]
    fn format_menu_ids_round_trip_to_webview_actions() -> Result<(), serde_json::Error> {
        let items = format_menu_items()?;
        assert_eq!(items.len(), 5);
        for item in items {
            let id = item.action.menu_id();
            let action = FormatAction::from_menu_id(id).expect("known format menu ID");
            let payload = serde_json::to_value(EditorMenuAction::Format { action })?;
            assert_eq!(
                payload,
                serde_json::json!({ "kind": "format", "action": id })
            );
        }
        Ok(())
    }
}
