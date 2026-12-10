//! Shell ↔ web UI security helpers for the Okkey desktop client.
//!
//! Crypto stays in `packages/crypto` / the Rust WASM engine. This crate only
//! covers navigation, IPC exposure policy, and server URL validation for the
//! Tauri shell.

mod navigation;
mod policy;
mod server_url;

pub use navigation::{is_navigation_allowed, is_origin_allowed, NavigationDecision};
pub use policy::{load_embedded_policy, DesktopSecurityPolicy, IpcAllowlist};
pub use server_url::{normalize_server_url, ServerUrlError};
