//! Vyme Agent desktop shell.
//!
//! The web UI is bundled into the app. It connects to a Vyme server that the
//! user adds on first launch, the same way the Android app does. Rust only
//! hosts the webview and opens links in the system browser.

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .run(tauri::generate_context!())
        .expect("error while running Vyme Agent");
}
