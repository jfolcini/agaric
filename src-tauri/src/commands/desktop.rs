//! What the desktop session the app runs in can do.

use std::ffi::OsString;

#[cfg(target_os = "linux")]
use crate::commands::sanitize_internal_error;
use agaric_core::error::AppError;

/// Whether this is a Wayland session, which shows a system-wide shortcut's keys only to the app in
/// front: the shortcut plugin knows X11 alone on Linux.
#[tauri::command]
#[tracing::instrument(err(level = "info"))]
pub fn get_on_wayland() -> Result<bool, AppError> {
    Ok(is_wayland(std::env::var_os("WAYLAND_DISPLAY")))
}

/// Mark misspelt words in the languages of the session and in `language`, the one the app is
/// shown in. Linux alone needs telling: Windows, macOS and Android check by themselves, and
/// WebKitGTK does not until the program turns it on. It passes over a language that has no
/// dictionary installed.
#[tauri::command]
#[tracing::instrument(skip(window), err(level = "info"))]
pub fn set_spell_check_language<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    language: String,
) -> Result<(), AppError> {
    #[cfg(target_os = "linux")]
    window
        .with_webview(move |webview| {
            use webkit2gtk::{WebContextExt as _, WebViewExt as _};
            let Some(context) = webview.inner().context() else {
                return;
            };
            let session = gtk::glib::language_names();
            let languages =
                spell_check_languages(session.iter().map(gtk::glib::GString::as_str), &language);
            let languages: Vec<&str> = languages.iter().map(String::as_str).collect();
            context.set_spell_checking_languages(&languages);
            context.set_spell_checking_enabled(true);
        })
        .map_err(|e| AppError::InvalidOperation(e.to_string()))
        .map_err(sanitize_internal_error)?;
    #[cfg(not(target_os = "linux"))]
    let _ = (window, language);
    Ok(())
}

/// The dictionaries to ask for. `session` is glib's list, most wanted first, which names a locale
/// in every form it has (`es_ES.UTF-8`, `es_ES`, `es`) and ends in `C`. A language without its
/// country is left out where one with a country stands in for it, or it would be checked twice.
#[cfg(target_os = "linux")]
fn spell_check_languages<'a>(session: impl Iterator<Item = &'a str>, app: &str) -> Vec<String> {
    let mut names: Vec<String> = Vec::new();
    for name in session.map(str::to_owned).chain([app.replace('-', "_")]) {
        if name != "C" && name != "POSIX" && !name.contains(['.', '@']) && !names.contains(&name) {
            names.push(name);
        }
    }
    let all = names.clone();
    names.retain(|name| {
        !all.iter()
            .any(|other| other.starts_with(&format!("{name}_")))
    });
    names
}

fn is_wayland(display: Option<OsString>) -> bool {
    cfg!(target_os = "linux") && display.is_some_and(|name| !name.is_empty())
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::{is_wayland, spell_check_languages};

    #[test]
    fn words_are_checked_in_the_languages_of_the_session_and_of_the_app() {
        let of = |session: &[&str], app| spell_check_languages(session.iter().copied(), app);
        let spanish = ["es_ES.UTF-8", "es_ES", "es.UTF-8", "es", "C"];
        assert_eq!(of(&spanish, "es"), ["es_ES"]);
        assert_eq!(of(&spanish, "de"), ["es_ES", "de"]);
        assert_eq!(of(&spanish, "pt-PT"), ["es_ES", "pt_PT"]);
        assert_eq!(of(&["fr", "en_GB", "en", "C"], "en"), ["fr", "en_GB"]);
        assert_eq!(
            of(&["ca_ES@valencia", "ca_ES", "ca", "C"], "en"),
            ["ca_ES", "en"]
        );
        assert_eq!(of(&["C"], "en"), ["en"]);
        assert_eq!(of(&["C.UTF-8", "C"], "en"), ["en"]);
    }

    #[test]
    fn a_named_wayland_display_is_a_wayland_session() {
        assert!(is_wayland(Some("wayland-0".into())));
        assert!(!is_wayland(Some("".into())));
        assert!(!is_wayland(None));
    }
}
