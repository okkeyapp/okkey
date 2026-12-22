//! Desktop webview runtime config injection helpers.
//!
//! The Tauri shell injects `window.__OKKEY_RUNTIME__` via
//! `WebviewWindowBuilder::initialization_script` so the value survives
//! `location.reload()`. Kept free of Tauri so unit tests can run without GTK.

/// JS that runs before every document load (including `location.reload()`).
///
/// Must run ahead of `apps/web/public/config.js`, which only fills in an empty
/// `__OKKEY_RUNTIME__` stub and must not wipe a desktop-injected `apiBaseUrl`.
///
/// `apiBaseUrl` comes from persisted `getServerUrl()`. `channel: "Desktop"`
/// makes device fingerprints use the `desktop_app-…` prefix.
pub fn runtime_injection_script(server_url: &str) -> String {
    let encoded = serde_json::to_string(server_url).unwrap_or_else(|_| "\"\"".into());
    format!(
        "(function(){{var cfg={{apiBaseUrl:{encoded},channel:\"Desktop\"}};Object.defineProperty(window,'__OKKEY_RUNTIME__',{{value:cfg,writable:false,configurable:false}});}})();"
    )
}

#[cfg(test)]
mod tests {
    use super::runtime_injection_script;

    #[test]
    fn embeds_api_base_url_and_desktop_channel_as_nonwritable() {
        let script = runtime_injection_script("https://vault.example.com/api");
        assert!(script.contains("apiBaseUrl:\"https://vault.example.com/api\""));
        assert!(script.contains("channel:\"Desktop\""));
        assert!(script.contains("__OKKEY_RUNTIME__"));
        assert!(script.contains("writable:false"));
        assert!(script.contains("configurable:false"));
        // JSON-encode so quotes/backslashes in URLs cannot break out of the literal.
        assert!(!script.contains("apiBaseUrl:https://"));
    }

    #[test]
    fn escapes_quotes_in_url() {
        let script = runtime_injection_script("https://example.com/\"evil");
        assert!(script.contains("apiBaseUrl:\"https://example.com/\\\"evil\""));
        assert!(script.contains("channel:\"Desktop\""));
    }
}
