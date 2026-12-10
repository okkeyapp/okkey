//! Server base URL validation shared by the desktop shell and unit tests.
//! Kept free of Tauri/GTK so CI can exercise the rules without WebKit.

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ServerUrlError {
    Required,
    Invalid,
    HttpsRequired,
}

impl ServerUrlError {
    pub fn message(&self) -> &'static str {
        match self {
            Self::Required => "Server URL is required",
            Self::Invalid => "Server URL must be a valid http(s) URL",
            Self::HttpsRequired => {
                "Server URL must use https (http is allowed only for localhost or 127.0.0.1)"
            }
        }
    }
}

impl std::fmt::Display for ServerUrlError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.message())
    }
}

impl std::error::Error for ServerUrlError {}

fn is_loopback_hostname(hostname: &str) -> bool {
    matches!(
        hostname.trim().to_ascii_lowercase().as_str(),
        "localhost" | "127.0.0.1"
    )
}

/// Validate and normalize a user-entered server base URL.
pub fn normalize_server_url(raw: &str) -> Result<String, ServerUrlError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(ServerUrlError::Required);
    }

    let has_explicit_scheme = trimmed.contains("://");
    let with_scheme = if has_explicit_scheme {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    };

    let url = url::Url::parse(&with_scheme).map_err(|_| ServerUrlError::Invalid)?;

    match url.scheme() {
        "http" | "https" => {}
        _ => return Err(ServerUrlError::Invalid),
    }

    if !url.username().is_empty() || url.password().is_some() {
        return Err(ServerUrlError::Invalid);
    }

    let host = url.host_str().ok_or(ServerUrlError::Invalid)?;
    if url.scheme() == "http" && !is_loopback_hostname(host) {
        return Err(ServerUrlError::HttpsRequired);
    }

    let origin = url.origin().ascii_serialization();
    let path = url.path().trim_end_matches('/');
    if path.is_empty() || path == "/" {
        Ok(origin)
    } else {
        Ok(format!("{origin}{path}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_https_and_loopback_http() {
        assert_eq!(
            normalize_server_url("https://vault.example.com/").unwrap(),
            "https://vault.example.com"
        );
        assert_eq!(
            normalize_server_url("vault.example.com").unwrap(),
            "https://vault.example.com"
        );
        assert_eq!(
            normalize_server_url("http://localhost:4000").unwrap(),
            "http://localhost:4000"
        );
        assert_eq!(
            normalize_server_url("http://127.0.0.1:4000/api/").unwrap(),
            "http://127.0.0.1:4000/api"
        );
    }

    #[test]
    fn rejects_non_loopback_http_and_bad_schemes() {
        assert_eq!(
            normalize_server_url("http://vault.example.com").unwrap_err(),
            ServerUrlError::HttpsRequired
        );
        assert_eq!(
            normalize_server_url("ftp://files.example").unwrap_err(),
            ServerUrlError::Invalid
        );
        assert_eq!(
            normalize_server_url("https://user:pass@vault.example").unwrap_err(),
            ServerUrlError::Invalid
        );
        assert_eq!(
            normalize_server_url("   ").unwrap_err(),
            ServerUrlError::Required
        );
    }
}
