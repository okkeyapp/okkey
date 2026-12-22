//! Persist the self-hosted server base URL in the app config directory.
//!
//! Validation uses `okkey_desktop_security::normalize_server_url` so IPC cannot
//! bypass the https-except-loopback rule. Values are never written to a remote
//! origin's `localStorage`.

use okkey_desktop_security::{normalize_server_url, ServerUrlError};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, Runtime};

const STORE_FILE_NAME: &str = "server-url.json";
const STORE_KEY_VERSION: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct ServerUrlDocument {
    version: u32,
    /// Normalized http(s) base URL, or omitted/empty when unset.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    server_url: Option<String>,
}

#[derive(Debug)]
enum PersistError {
    Validate(ServerUrlError),
    Io(String),
}

impl PersistError {
    fn message(&self) -> String {
        match self {
            Self::Validate(err) => err.message().to_string(),
            Self::Io(detail) => format!("Failed to persist server URL: {detail}"),
        }
    }
}

fn store_path<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, PersistError> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|err| PersistError::Io(err.to_string()))?;
    Ok(dir.join(STORE_FILE_NAME))
}

fn read_document(path: &Path) -> Result<ServerUrlDocument, PersistError> {
    if !path.exists() {
        return Ok(ServerUrlDocument {
            version: STORE_KEY_VERSION,
            server_url: None,
        });
    }
    let raw = fs::read_to_string(path).map_err(|err| PersistError::Io(err.to_string()))?;
    let mut doc: ServerUrlDocument =
        serde_json::from_str(&raw).map_err(|err| PersistError::Io(err.to_string()))?;
    if doc.version == 0 {
        doc.version = STORE_KEY_VERSION;
    }
    if let Some(url) = doc.server_url.as_deref() {
        if url.trim().is_empty() {
            doc.server_url = None;
        }
    }
    Ok(doc)
}

fn write_document(path: &Path, doc: &ServerUrlDocument) -> Result<(), PersistError> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|err| PersistError::Io(err.to_string()))?;
    }
    let raw =
        serde_json::to_string_pretty(doc).map_err(|err| PersistError::Io(err.to_string()))?;
    fs::write(path, raw).map_err(|err| PersistError::Io(err.to_string()))
}

pub fn load_server_url<R: Runtime>(app: &AppHandle<R>) -> Result<Option<String>, String> {
    let path = store_path(app).map_err(|err| err.message())?;
    let doc = read_document(&path).map_err(|err| err.message())?;
    Ok(doc.server_url)
}

pub fn save_server_url<R: Runtime>(app: &AppHandle<R>, raw: &str) -> Result<String, String> {
    let normalized = normalize_server_url(raw).map_err(|err| err.message().to_string())?;
    let path = store_path(app).map_err(|err| err.message())?;
    let mut doc = read_document(&path).map_err(|err| err.message())?;
    doc.version = STORE_KEY_VERSION;
    doc.server_url = Some(normalized.clone());
    write_document(&path, &doc).map_err(|err| err.message())?;
    Ok(normalized)
}

pub fn clear_server_url_store<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    let path = store_path(app).map_err(|err| err.message())?;
    let mut doc = read_document(&path).map_err(|err| err.message())?;
    doc.version = STORE_KEY_VERSION;
    doc.server_url = None;
    write_document(&path, &doc).map_err(|err| err.message())
}

#[tauri::command]
pub fn get_server_url(app: AppHandle) -> Result<Option<String>, String> {
    load_server_url(&app)
}

#[tauri::command]
pub fn set_server_url(app: AppHandle, url: String) -> Result<String, String> {
    save_server_url(&app, &url)
}

#[tauri::command]
pub fn clear_server_url(app: AppHandle) -> Result<(), String> {
    clear_server_url_store(&app)
}
