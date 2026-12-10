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

use okkey_desktop_security::{is_navigation_allowed, runtime_injection_script};
use server_url::{clear_server_url, get_server_url, load_server_url, set_server_url};
use tauri::plugin::{Builder as PluginBuilder, TauriPlugin};
use tauri::{AppHandle, Manager, Runtime, Url, WebviewWindow, WebviewWindowBuilder};

const SETTINGS_PAGE: &str = "/okkey-desktop-server-settings.html";
const MAIN_WINDOW_LABEL: &str = "main";

fn navigation_guard_plugin<R: Runtime>() -> TauriPlugin<R> {
    PluginBuilder::new("okkey-navigation-guard")
        .on_navigation(|_webview, url| {
            is_navigation_allowed(url.scheme(), url.host_str().unwrap_or(""), url.port())
        })
        .build()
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

fn main_window_config<R: Runtime>(
    app: &AppHandle<R>,
) -> Result<tauri::utils::config::WindowConfig, String> {
    app.config()
        .app
        .windows
        .iter()
        .find(|window| window.label == MAIN_WINDOW_LABEL)
        .cloned()
        .ok_or_else(|| "main window config missing".to_string())
}

/// Build the main window with an initialization script so reloads keep the API URL.
///
/// `initialization_script` is fixed at webview creation. When `server-url.json`
/// changes, destroy and recreate the window so the next load/reload sees the new value.
fn create_main_window<R: Runtime>(
    app: &AppHandle<R>,
    server_url: Option<&str>,
) -> Result<WebviewWindow<R>, String> {
    let config = main_window_config(app)?;
    let mut builder =
        WebviewWindowBuilder::from_config(app, &config).map_err(|err| err.to_string())?;
    if let Some(url) = server_url {
        builder = builder.initialization_script(runtime_injection_script(url));
    }
    builder.build().map_err(|err| err.to_string())
}

fn destroy_main_window_if_present<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    if let Some(existing) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        existing.destroy().map_err(|err| err.to_string())?;
    }
    Ok(())
}

fn show_server_settings_window<R: Runtime>(window: &WebviewWindow<R>) -> Result<(), String> {
    window
        .navigate(url_with_path(window, SETTINGS_PAGE)?)
        .map_err(|err| err.to_string())
}

fn open_web_ui_with_server_url<R: Runtime>(
    app: &AppHandle<R>,
    server_url: &str,
) -> Result<(), String> {
    destroy_main_window_if_present(app)?;
    let window = create_main_window(app, Some(server_url))?;
    window
        .navigate(url_with_path(&window, "/")?)
        .map_err(|err| err.to_string())?;
    Ok(())
}

fn apply_stored_or_settings<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    destroy_main_window_if_present(app)?;
    match load_server_url(app)? {
        Some(ref server_url) => {
            let window = create_main_window(app, Some(server_url))?;
            window
                .navigate(url_with_path(&window, "/")?)
                .map_err(|err| err.to_string())?;
            Ok(())
        }
        None => {
            let window = create_main_window(app, None)?;
            show_server_settings_window(&window)
        }
    }
}

#[tauri::command]
fn show_server_settings(app: AppHandle) -> Result<(), String> {
    let window = app
        .get_webview_window(MAIN_WINDOW_LABEL)
        .ok_or_else(|| "main window missing".to_string())?;
    show_server_settings_window(&window)
}

#[tauri::command]
async fn continue_with_server_url(app: AppHandle) -> Result<(), String> {
    // Async: WebviewWindowBuilder::from_config can deadlock in sync commands on Windows.
    let server_url = load_server_url(&app)?.ok_or_else(|| "Server URL is required".to_string())?;
    open_web_ui_with_server_url(&app, &server_url)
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
                let _ = destroy_main_window_if_present(app.handle());
                if let Ok(window) = create_main_window(app.handle(), None) {
                    let _ = show_server_settings_window(&window);
                }
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Okkey desktop shell");
}
