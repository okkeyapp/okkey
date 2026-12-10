use crate::policy::{load_embedded_policy, DesktopSecurityPolicy};

/// Result of evaluating a webview navigation request.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NavigationDecision {
    Allow,
    Deny,
}

impl NavigationDecision {
    pub fn is_allowed(self) -> bool {
        matches!(self, Self::Allow)
    }
}

/// Returns whether an exact origin string is allowlisted.
pub fn is_origin_allowed(origin: &str) -> bool {
    decide_origin(origin, &load_embedded_policy()).is_allowed()
}

/// Builds an origin key and checks it against the embedded policy.
pub fn is_navigation_allowed(scheme: &str, host: &str, port: Option<u16>) -> bool {
    is_origin_allowed(&origin_key(scheme, host, port))
}

fn decide_origin(origin: &str, policy: &DesktopSecurityPolicy) -> NavigationDecision {
    if policy.allowed_origins.iter().any(|allowed| allowed == origin) {
        NavigationDecision::Allow
    } else {
        NavigationDecision::Deny
    }
}

fn origin_key(scheme: &str, host: &str, port: Option<u16>) -> String {
    match port {
        Some(port) => format!("{scheme}://{host}:{port}"),
        None => format!("{scheme}://{host}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::policy::{DesktopSecurityPolicy, IpcAllowlist};

    fn sample_policy() -> DesktopSecurityPolicy {
        DesktopSecurityPolicy {
            allowed_origins: vec![
                "http://localhost:5173".into(),
                "http://127.0.0.1:5173".into(),
                "tauri://localhost".into(),
                "http://tauri.localhost".into(),
                "https://tauri.localhost".into(),
            ],
            ipc: IpcAllowlist {
                allowed_commands: vec![],
            },
        }
    }

    #[test]
    fn allows_vite_dev_origins() {
        let policy = sample_policy();
        assert_eq!(
            decide_origin("http://localhost:5173", &policy),
            NavigationDecision::Allow
        );
        assert_eq!(
            decide_origin("http://127.0.0.1:5173", &policy),
            NavigationDecision::Allow
        );
    }

    #[test]
    fn allows_bundled_asset_hosts() {
        let policy = sample_policy();
        assert_eq!(
            decide_origin("tauri://localhost", &policy),
            NavigationDecision::Allow
        );
        assert_eq!(
            decide_origin("https://tauri.localhost", &policy),
            NavigationDecision::Allow
        );
        assert_eq!(
            decide_origin("http://tauri.localhost", &policy),
            NavigationDecision::Allow
        );
    }

    #[test]
    fn denies_external_api_and_file_urls() {
        let policy = sample_policy();
        assert_eq!(
            decide_origin("https://evil.example", &policy),
            NavigationDecision::Deny
        );
        assert_eq!(
            decide_origin("http://localhost:4000", &policy),
            NavigationDecision::Deny
        );
        assert_eq!(
            decide_origin("file://", &policy),
            NavigationDecision::Deny
        );
        assert_eq!(
            decide_origin("https://localhost", &policy),
            NavigationDecision::Deny
        );
    }

    #[test]
    fn helper_builds_origin_from_parts() {
        assert!(is_navigation_allowed("http", "localhost", Some(5173)));
        assert!(is_navigation_allowed("tauri", "localhost", None));
        assert!(!is_navigation_allowed("http", "localhost", Some(4000)));
        assert!(!is_navigation_allowed("https", "example.com", None));
        assert!(is_origin_allowed("https://tauri.localhost"));
    }
}
