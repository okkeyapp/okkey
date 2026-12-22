//! Labels used when recreating the desktop shell window with a fresh
//! `initialization_script` (needed when `server-url.json` changes).
//!
//! Creating the replacement before destroying the previous window avoids a
//! zero-window moment that would make Tauri exit.

/// Primary shell window label (matches `tauri.conf.json` / capabilities).
pub const MAIN_WINDOW_LABEL: &str = "main";

/// Alternate label used while swapping so the old window can stay alive until
/// the replacement exists. Capabilities allowlist both labels.
pub const SWAP_WINDOW_LABEL: &str = "main-swap";

/// Whether this label is one of the desktop shell windows.
pub fn is_shell_window_label(label: &str) -> bool {
    label == MAIN_WINDOW_LABEL || label == SWAP_WINDOW_LABEL
}

/// Pick the label for the next shell window so it never collides with `current`.
///
/// - No current window → `main`
/// - Current is `main` → `main-swap`
/// - Current is `main-swap` → `main`
/// - Unknown label → `main` (bootstrap fallback)
pub fn next_shell_window_label(current: Option<&str>) -> &'static str {
    match current {
        Some(MAIN_WINDOW_LABEL) => SWAP_WINDOW_LABEL,
        Some(SWAP_WINDOW_LABEL) => MAIN_WINDOW_LABEL,
        Some(_) | None => MAIN_WINDOW_LABEL,
    }
}

#[cfg(test)]
mod tests {
    use super::{
        is_shell_window_label, next_shell_window_label, MAIN_WINDOW_LABEL, SWAP_WINDOW_LABEL,
    };

    #[test]
    fn first_window_uses_main() {
        assert_eq!(next_shell_window_label(None), MAIN_WINDOW_LABEL);
    }

    #[test]
    fn swap_alternates_between_main_and_main_swap() {
        assert_eq!(
            next_shell_window_label(Some(MAIN_WINDOW_LABEL)),
            SWAP_WINDOW_LABEL
        );
        assert_eq!(
            next_shell_window_label(Some(SWAP_WINDOW_LABEL)),
            MAIN_WINDOW_LABEL
        );
        assert_eq!(
            next_shell_window_label(Some(next_shell_window_label(Some(MAIN_WINDOW_LABEL)))),
            MAIN_WINDOW_LABEL
        );
    }

    #[test]
    fn unknown_current_label_falls_back_to_main() {
        assert_eq!(next_shell_window_label(Some("other")), MAIN_WINDOW_LABEL);
    }

    #[test]
    fn shell_label_helper_recognizes_both_slots() {
        assert!(is_shell_window_label(MAIN_WINDOW_LABEL));
        assert!(is_shell_window_label(SWAP_WINDOW_LABEL));
        assert!(!is_shell_window_label("settings"));
    }
}
