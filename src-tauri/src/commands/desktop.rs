//! What the desktop session the app runs in can do.

use std::ffi::OsString;

use agaric_core::error::AppError;

/// Whether this is a Wayland session, which shows a system-wide shortcut's keys only to the app in
/// front: the shortcut plugin knows X11 alone on Linux.
#[tauri::command]
#[tracing::instrument(err(level = "info"))]
pub fn get_on_wayland() -> Result<bool, AppError> {
    Ok(is_wayland(std::env::var_os("WAYLAND_DISPLAY")))
}

fn is_wayland(display: Option<OsString>) -> bool {
    cfg!(target_os = "linux") && display.is_some_and(|name| !name.is_empty())
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::is_wayland;

    #[test]
    fn a_named_wayland_display_is_a_wayland_session() {
        assert!(is_wayland(Some("wayland-0".into())));
        assert!(!is_wayland(Some("".into())));
        assert!(!is_wayland(None));
    }
}
