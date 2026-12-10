//! Okkey desktop shell.
//!
//! UI strategy: reuse `apps/web` without forking. Dev loads the Vite server;
//! debug/release bundles load `apps/web/dist` inside the webview.
//!
//! Desktop-only code stays here. Do not push Tauri types into `packages/*`.
//! Cryptography must go through `packages/crypto` / the WASM engine only —
//! never implement crypto in these handlers, and never send master passwords
//! or raw keys to the server.

use okkey_desktop_security::is_navigation_allowed;
use tauri::plugin::{Builder as PluginBuilder, TauriPlugin};
use tauri::Runtime;

fn navigation_guard_plugin<R: Runtime>() -> TauriPlugin<R> {
    PluginBuilder::new("okkey-navigation-guard")
        .on_navigation(|_webview, url| {
            is_navigation_allowed(url.scheme(), url.host_str().unwrap_or(""), url.port())
        })
        .build()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Login / unlock / read-only vault: shared apps/web UI + Vault SDK (TSK-85).
    // Server URL for the webview comes from apps/desktop/src/serverUrl.mjs
    // (env/dev fallback written into dist/config.js + Vite env). TSK-499 owns
    // persisted server URL settings, CORS, and WebAuthn origin — swap the
    // accessor there later; do not implement those here.
    // TODO(desktop): SSH agent and passkeys provider IPC (keep allowlist empty until then).
    // TODO(desktop): offline mode / OS secure storage / SQLite.
    // TODO(desktop): CI packaging for macOS / Windows / Linux.

    tauri::Builder::default()
        .plugin(navigation_guard_plugin())
        .run(tauri::generate_context!())
        .expect("error while running Okkey desktop shell");
}
