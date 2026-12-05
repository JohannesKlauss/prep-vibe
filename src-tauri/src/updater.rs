#[cfg(not(all(
    feature = "release-updater",
    target_os = "macos",
    target_arch = "aarch64"
)))]
#[tauri::command]
pub fn check_for_update() -> serde_json::Value {
    serde_json::json!({"kind": "disabled"})
}

#[cfg(all(
    feature = "release-updater",
    target_os = "macos",
    target_arch = "aarch64"
))]
mod enabled;
#[cfg(all(
    feature = "release-updater",
    target_os = "macos",
    target_arch = "aarch64"
))]
pub use enabled::*;
