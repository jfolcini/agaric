//! Code in the monospace font set in GNOME (#8269). WebKitGTK gives a page's
//! `monospace` what fontconfig has, and GNOME's own setting is no part of that,
//! so the web view is told the setting, as GNOME's browser tells its own. It is
//! read through the desktop portal, which answers a snap and an AppImage too.
//!
//! Only on GNOME: another desktop's portal can answer with GNOME's default,
//! which nobody there chose.
//!
//! The real binary sees it work against a stand-in for the portal:
//! `e2e-tauri/keep-running.e2e.ts`.

use gtk::gio::{BusType, DBusCallFlags, bus_get_future};
use gtk::glib::{Error, MainContext, VariantTy};
use gtk::pango::FontDescription;
use gtk::pango::prelude::*;
use webkit2gtk::{SettingsExt as _, WebViewExt as _};

use crate::linux_session::{PATH, PORTAL};

/// Called on the main thread. The page is drawn again once the portal answers.
pub fn use_gnome_monospace<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>) {
    if !is_gnome(&std::env::var("XDG_CURRENT_DESKTOP").unwrap_or_default()) {
        return;
    }
    let told = window.with_webview(|webview| {
        let Some(settings) = webview.inner().settings() else {
            return;
        };
        MainContext::default().spawn_local(async move {
            match monospace_font_name().await {
                Ok(font) => {
                    if let Some(family) = installed_family(&font) {
                        settings.set_monospace_font_family(&family);
                    }
                }
                Err(e) => {
                    tracing::info!(error = %e, "this desktop does not name its monospace font");
                }
            }
        });
    });
    if let Err(e) = told {
        tracing::warn!(error = %e, "could not reach the web view's fonts");
    }
}

/// `XDG_CURRENT_DESKTOP` is a list: Ubuntu's is `ubuntu:GNOME`.
fn is_gnome(desktop: &str) -> bool {
    desktop.split(':').any(|name| name == "GNOME")
}

/// The setting, a family with its style and size, as in `FreeMono Bold 11`.
async fn monospace_font_name() -> Result<String, Error> {
    let bus = bus_get_future(BusType::Session).await?;
    let setting = ("org.gnome.desktop.interface", "monospace-font-name").to_variant();
    let reply = bus
        .call_future(
            Some(PORTAL),
            PATH,
            "org.freedesktop.portal.Settings",
            "Read",
            Some(&setting),
            None,
            DBusCallFlags::NONE,
            -1,
        )
        .await?;
    // `Read` wraps the value in a variant twice.
    let mut value = reply.child_value(0);
    while value.is_type(VariantTy::VARIANT) {
        value = value.child_value(0);
    }
    Ok(value.str().unwrap_or_default().to_owned())
}

/// The family in `font`, if it is installed. With one that is not, WebKit would
/// draw code in its proportional font.
fn installed_family(font: &str) -> Option<String> {
    let family = FontDescription::from_string(font).family()?;
    gtk::gdk::pango_context_get()?
        .list_families()
        .iter()
        .any(|installed| installed.name().eq_ignore_ascii_case(&family))
        .then(|| family.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gnome_is_one_of_the_desktops_listed() {
        assert!(is_gnome("GNOME"));
        assert!(is_gnome("ubuntu:GNOME"));
        assert!(!is_gnome("KDE"));
        assert!(!is_gnome("X-Cinnamon"));
        assert!(!is_gnome(""));
    }
}
