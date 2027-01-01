//! Has the page save when a Linux session is about to end, through the desktop
//! portal's session monitor (`org.freedesktop.portal.Inhibit`): the one way a
//! snap may hear of it, and the same in the other packages. The portal says
//! that the session asks whether it may end, and waits a second for the answer;
//! then that it is ending. The page saves at both and the app goes on: a
//! log-out can still be cancelled after either, and Plasma's portal goes on
//! saying "ending" after one that was. The session ends the app itself.
//!
//! GNOME says both, and the portal of Cinnamon and MATE has the same code;
//! Plasma from 6.9 says only the second. A desktop whose portal has no session
//! monitor (Xfce, older Plasma, a bare window manager) says neither and ends
//! the app as before, and so does a shutdown that no desktop was asked for
//! (`systemctl poweroff`).
//!
//! The real binary sees it work against a stand-in for the portal:
//! `e2e-tauri/keep-running.e2e.ts`.

use gtk::gio::prelude::*;
use gtk::gio::{BusType, DBusCallFlags, DBusConnection, DBusMessage, DBusSignalFlags};
use gtk::gio::{DBusSendMessageFlags, bus_get_future};
use gtk::glib::variant::ObjectPath;
use gtk::glib::{Error, MainContext, VariantDict};

pub const PORTAL: &str = "org.freedesktop.portal.Desktop";
pub const PATH: &str = "/org/freedesktop/portal/desktop";
const INHIBIT: &str = "org.freedesktop.portal.Inhibit";

/// `session-state` in the portal's `StateChanged`.
const QUERY_END: u32 = 2;
const ENDING: u32 = 3;

/// When the session asks whether it may end, or says that it is ending, run
/// `save`, which says whether the page will save, and answer once the page
/// calls what it was given. Called on the main thread, where `save` runs.
pub fn ask_first(save: impl Fn(Box<dyn FnOnce() + Send>) -> bool + 'static) {
    MainContext::default().spawn_local(async move {
        if let Err(e) = watch(save).await {
            tracing::info!(error = %e, "this desktop does not say when the session ends");
        }
    });
}

async fn watch(save: impl Fn(Box<dyn FnOnce() + Send>) -> bool + 'static) -> Result<(), Error> {
    let bus = bus_get_future(BusType::Session).await?;
    let _listening = bus.subscribe_to_signal(
        Some(PORTAL),
        Some(INHIBIT),
        Some("StateChanged"),
        Some(PATH),
        None,
        DBusSignalFlags::NONE,
        move |signal| {
            let Some((session, state)) = signal.parameters.get::<(ObjectPath, VariantDict)>()
            else {
                return;
            };
            if let Ok(Some(QUERY_END | ENDING)) = state.lookup::<u32>("session-state") {
                let (bus, answered) = (signal.connection.clone(), session.clone());
                if !save(Box::new(move || answer(&bus, &answered))) {
                    answer(signal.connection, &session);
                }
            }
        },
    );
    let options = VariantDict::new(None);
    // The last part of the session's name, which the portal refuses to pick.
    options.insert("session_handle_token", "agaric");
    let monitor = ("", options).to_variant();
    bus.call_future(
        Some(PORTAL),
        PATH,
        INHIBIT,
        "CreateMonitor",
        Some(&monitor),
        None,
        DBusCallFlags::NONE,
        -1,
    )
    .await?;
    // The subscription lasts as long as this does.
    std::future::pending().await
}

/// Tell the portal that the session may end, from any thread. It goes on by
/// itself a second after it asked, and does not wait once the session is ending.
fn answer(bus: &DBusConnection, session: &ObjectPath) {
    let message =
        DBusMessage::new_method_call(Some(PORTAL), PATH, Some(INHIBIT), "QueryEndResponse");
    message.set_body(&(session,).to_variant());
    if let Err(e) = bus.send_message(&message, DBusSendMessageFlags::NONE) {
        tracing::warn!(error = %e, "could not answer the session");
    }
}
