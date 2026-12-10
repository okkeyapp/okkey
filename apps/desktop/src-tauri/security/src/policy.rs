use serde::Deserialize;

/// IPC commands the web UI may invoke. Keep this allowlist minimal.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IpcAllowlist {
    /// Explicit command names (server URL store / settings only for TSK-499).
    pub allowed_commands: Vec<String>,
}

/// Navigation and IPC policy shared with Node config tests via `security-policy.json`.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopSecurityPolicy {
    /// Exact origins the webview may navigate to (scheme + host [+ port]).
    pub allowed_origins: Vec<String>,
    /// IPC surface exposed to the webview.
    pub ipc: IpcAllowlist,
}

/// Compile-time policy file. Node tests read the same path on disk.
pub const POLICY_JSON: &str = include_str!("../../security-policy.json");

pub fn load_embedded_policy() -> DesktopSecurityPolicy {
    serde_json::from_str(POLICY_JSON).expect("security-policy.json must deserialize")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_policy_parses_and_allowlists_server_url_ipc() {
        let policy = load_embedded_policy();
        assert!(
            !policy.allowed_origins.is_empty(),
            "origins must list Vite and asset URLs"
        );
        assert_eq!(
            policy.ipc.allowed_commands,
            vec![
                "get_server_url".to_string(),
                "set_server_url".to_string(),
                "clear_server_url".to_string(),
                "show_server_settings".to_string(),
                "continue_with_server_url".to_string(),
            ]
        );
        assert!(
            policy
                .allowed_origins
                .iter()
                .any(|o| o == "http://localhost:5173"),
            "Vite default origin must be allowlisted"
        );
        assert!(
            !policy
                .allowed_origins
                .iter()
                .any(|o| o.contains(":4000")),
            "API origin must not be treatable as a navigation target"
        );
    }
}
