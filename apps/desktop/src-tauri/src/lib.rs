//! Okkey desktop shell.
//!
//! UI strategy: reuse `apps/web` without forking. Dev loads the Vite server;
//! debug/release bundles load `apps/web/dist` inside the webview.
//!
//! Desktop-only code stays here. Do not push Tauri types into `packages/*`.
//! Cryptography must go through `packages/crypto` / the WASM engine only —
//! never implement crypto in these handlers, and never send master passwords
//! or raw keys to the server.

mod server_url;

use okkey_desktop_security::is_navigation_allowed;
use server_url::{clear_server_url, get_server_url, load_server_url, set_server_url};
use tauri::plugin::{Builder as PluginBuilder, TauriPlugin};
use tauri::{AppHandle, Manager, Runtime, Url, WebviewWindow};

const SETTINGS_PAGE: &str = "/okkey-desktop-server-settings.html";

fn navigation_guard_plugin<R: Runtime>() -> TauriPlugin<R> {
    PluginBuilder::new("okkey-navigation-guard")
        .on_navigation(|_webview, url| {
            is_navigation_allowed(url.scheme(), url.host_str().unwrap_or(""), url.port())
        })
        .build()
}

fn runtime_injection_script(server_url: &str) -> String {
    // Inject before the web app boots so `getApiBaseUrl()` / device channel see
    // the desktop choice. `apiBaseUrl` comes from persisted `getServerUrl()`
    // (apps/desktop/src/serverUrl.ts ↔ this module). `channel: "Desktop"` makes
    // fingerprints use the `desktop_app-…` prefix.
    let encoded = serde_json::to_string(server_url).unwrap_or_else(|_| "\"\"".into());
    format!(
        "(function(){{var cfg={{apiBaseUrl:{encoded},channel:\"Desktop\"}};Object.defineProperty(window,'__OKKEY_RUNTIME__',{{value:cfg,writable:false,configurable:false}});}})();"
    )
}

fn origin_url(window: &WebviewWindow<impl Runtime>) -> Result<Url, String> {
    window.url().map_err(|err| err.to_string())
}

fn url_with_path(window: &WebviewWindow<impl Runtime>, path: &str) -> Result<Url, String> {
    let mut url = origin_url(window)?;
    url.set_path(path);
    url.set_query(None);
    url.set_fragment(None);
    Ok(url)
}

fn show_server_settings_window<R: Runtime>(window: &WebviewWindow<R>) -> Result<(), String> {
    window
        .navigate(url_with_path(window, SETTINGS_PAGE)?)
        .map_err(|err| err.to_string())
}

fn load_web_ui_with_server_url<R: Runtime>(
    window: &WebviewWindow<R>,
    server_url: &str,
) -> Result<(), String> {
    let script = runtime_injection_script(server_url);
    window
        .navigate(url_with_path(window, "/")?)
        .map_err(|err| err.to_string())?;

    // Navigation is async; retry injection shortly after the document swap.
    let win = window.clone();
    std::thread::spawn(move || {
        for delay_ms in [0_u64, 50, 200, 500] {
            if delay_ms > 0 {
                std::thread::sleep(std::time::Duration::from_millis(delay_ms));
            }
            let _ = win.eval(&script);
        }
    });

    Ok(())
}

fn apply_stored_or_settings<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "main window missing".to_string())?;
    match load_server_url(app)? {
        Some(ref server_url) => load_web_ui_with_server_url(&window, server_url),
        None => show_server_settings_window(&window),
    }
}

#[tauri::command]
fn show_server_settings(app: AppHandle) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "main window missing".to_string())?;
    show_server_settings_window(&window)
}

#[tauri::command]
fn continue_with_server_url(app: AppHandle) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "main window missing".to_string())?;
    let server_url = load_server_url(&app)?.ok_or_else(|| "Server URL is required".to_string())?;
    load_web_ui_with_server_url(&window, &server_url)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Login / unlock / read-only vault: shared apps/web UI + Vault SDK (TSK-85).
    // Server URL / CORS / WebAuthn origin: apps/desktop/src/serverUrl.ts + Rust
    // persistence (TSK-499). Runtime inject sets apiBaseUrl from getServerUrl()
    // and channel Desktop for device identity.
    // TODO(desktop): SSH agent and passkeys provider IPC (keep allowlist narrow).
    // TODO(desktop): offline mode / OS secure storage / SQLite.

    tauri::Builder::default()
        .plugin(navigation_guard_plugin())
        .invoke_handler(tauri::generate_handler![
            get_server_url,
            set_server_url,
            clear_server_url,
            show_server_settings,
            continue_with_server_url,
        ])
        .setup(|app| {
            if let Err(err) = apply_stored_or_settings(app.handle()) {
                eprintln!("desktop server URL bootstrap failed: {err}");
                if let Some(window) = app.get_webview_window("main") {
                    let _ = show_server_settings_window(&window);
                }
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Okkey desktop shell");
}
