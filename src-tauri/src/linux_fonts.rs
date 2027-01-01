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

use gtk::gio::{BusType, DBusCallFlags, DBusConnection, bus_get_future};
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
            let font = match bus_get_future(BusType::Session).await {
                Ok(bus) => monospace_font_name(&bus).await,
                Err(e) => Err(e),
            };
            match font {
                Ok(font) => {
                    // The setting has a style and a size too.
                    if let Some(family) = FontDescription::from_string(&font).family() {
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
async fn monospace_font_name(bus: &DBusConnection) -> Result<String, Error> {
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

#[cfg(test)]
mod tests {
    use std::cell::RefCell;
    use std::time::Duration;

    use gtk::gio::prelude::*;
    use gtk::gio::{
        Cancellable, DBusConnectionFlags, DBusNodeInfo, DBusServer, DBusServerFlags, IOErrorEnum,
        dbus_generate_guid,
    };
    use gtk::glib::Variant;

    use super::*;

    const SETTINGS: &str = r#"<node><interface name="org.freedesktop.portal.Settings">
        <method name="Read">
            <arg type="s" direction="in"/><arg type="s" direction="in"/>
            <arg type="v" direction="out"/>
        </method>
    </interface></node>"#;

    #[test]
    fn gnome_is_one_of_the_desktops_listed() {
        assert!(is_gnome("GNOME"));
        assert!(is_gnome("ubuntu:GNOME"));
        assert!(!is_gnome("KDE"));
        assert!(!is_gnome("X-Cinnamon"));
        assert!(!is_gnome(""));
    }

    #[test]
    fn the_font_is_the_one_a_slow_portal_names() {
        let dir = tempfile::tempdir().unwrap();
        let address = format!("unix:path={}", dir.path().join("portal").display());
        let settings = DBusNodeInfo::for_xml(SETTINGS)
            .unwrap()
            .lookup_interface("org.freedesktop.portal.Settings")
            .unwrap();

        let font = MainContext::new().block_on(async {
            let portal = DBusServer::new_sync(
                &address,
                DBusServerFlags::NONE,
                &dbus_generate_guid(),
                None,
                Cancellable::NONE,
            )
            .unwrap();
            // The server drops a connection that nothing holds.
            let held = RefCell::new(None);
            portal.connect_new_connection(move |_, app| {
                app.register_object(PATH, &settings)
                    .method_call(|_, _, _, _, _, asked, call| {
                        if asked
                            != ("org.gnome.desktop.interface", "monospace-font-name").to_variant()
                        {
                            return call.return_error(IOErrorEnum::NotFound, "no such setting");
                        }
                        std::thread::sleep(Duration::from_millis(50));
                        // The reply's own variant, and the one `Read` puts around the value.
                        let value = "FreeMono Bold 11".to_variant().to_variant().to_variant();
                        call.return_value(Some(&Variant::tuple_from_iter([value])));
                    })
                    .build()
                    .unwrap();
                held.replace(Some(app.clone()));
                true
            });
            portal.start();

            let app = DBusConnection::for_address_future(
                &address,
                DBusConnectionFlags::AUTHENTICATION_CLIENT,
                None,
            )
            .await
            .unwrap();
            monospace_font_name(&app).await
        });

        assert_eq!(font.unwrap(), "FreeMono Bold 11");
    }
}
