//! `e2e_session_portal` stands in for the desktop portal in the real-backend e2e
//! lane, where no desktop ends a session or has a font set: its session monitor,
//! and GNOME's monospace font, which is the argument it is started with.
//!
//! It takes the portal's name on the session bus and answers the two calls
//! `src-tauri/src/linux_session.rs` makes and the one of `linux_fonts.rs`. `e2e-tauri/keep-running.e2e.ts`
//! drives it: a line on stdin, `query-end` or `ending`, is the session state it
//! reports to the app that asked for a monitor, and it prints `ready` once it
//! has the name, `monitor` when the app asks for one and `answered` when the
//! app answers. Like the portal, it refuses a monitor without a
//! `session_handle_token` and an answer for another session than the one it
//! made of the token. The end of stdin ends it.

#[cfg(target_os = "linux")]
mod portal {
    use std::sync::{Arc, Mutex};

    use gio::IOErrorEnum;
    use gio::prelude::*;
    use gio::{BusNameOwnerFlags, BusType, Cancellable};
    use gio::{DBusInterfaceInfo, DBusMethodInvocation, DBusNodeInfo};
    use glib::variant::ObjectPath;
    use glib::{MainLoop, Variant, VariantDict};

    const PORTAL: &str = "org.freedesktop.portal.Desktop";
    const PATH: &str = "/org/freedesktop/portal/desktop";
    const INHIBIT: &str = "org.freedesktop.portal.Inhibit";
    const INTERFACE: &str = r#"<node><interface name="org.freedesktop.portal.Inhibit">
        <method name="CreateMonitor">
            <arg type="s" direction="in"/><arg type="a{sv}" direction="in"/>
            <arg type="o" direction="out"/>
        </method>
        <method name="QueryEndResponse"><arg type="o" direction="in"/></method>
        <signal name="StateChanged"><arg type="o"/><arg type="a{sv}"/></signal>
    </interface></node>"#;

    const SETTINGS: &str = "org.freedesktop.portal.Settings";
    const SETTINGS_INTERFACE: &str = r#"<node><interface name="org.freedesktop.portal.Settings">
        <method name="Read">
            <arg type="s" direction="in"/><arg type="s" direction="in"/>
            <arg type="v" direction="out"/>
        </method>
    </interface></node>"#;
    /// What an app on GNOME reads its code's font from.
    const MONOSPACE: (&str, &str) = ("org.gnome.desktop.interface", "monospace-font-name");

    fn interface(xml: &str, name: &str) -> DBusInterfaceInfo {
        DBusNodeInfo::for_xml(xml)
            .expect("the interface parses")
            .lookup_interface(name)
            .expect("the interface is in it")
    }

    /// The bus name of the app that asked for a monitor, and its session.
    type Monitor = Mutex<Option<(String, ObjectPath)>>;

    fn path(below: &str) -> ObjectPath {
        ObjectPath::try_from(format!("{PATH}/{below}")).expect("a valid object path")
    }

    /// One of the two calls an app makes.
    fn called(
        monitor: &Monitor,
        app: &str,
        method: &str,
        arguments: &Variant,
        call: DBusMethodInvocation,
    ) {
        // As the portal names what belongs to a caller.
        let caller = app.trim_start_matches(':').replace('.', "_");
        let mut monitor = monitor.lock().expect("no holder panics");
        if method == "CreateMonitor" {
            let token = arguments
                .get::<(String, VariantDict)>()
                .and_then(|(_, options)| options.lookup::<String>("session_handle_token").ok()?);
            let Some(token) = token else {
                return call.return_error(IOErrorEnum::Failed, "Missing token");
            };
            *monitor = Some((app.to_owned(), path(&format!("session/{caller}/{token}"))));
            println!("monitor");
            call.return_value(Some(&(path(&format!("request/{caller}/t")),).to_variant()));
        } else if arguments.get::<(ObjectPath,)>().map(|(session,)| session)
            == monitor.as_ref().map(|(_, session)| session.clone())
        {
            println!("answered");
            call.return_value(None);
        } else {
            call.return_error(IOErrorEnum::PermissionDenied, "Invalid session");
        }
    }

    /// Each line of stdin is a session state for the app that has a monitor.
    fn report_states(monitor: &Monitor) {
        let bus = gio::bus_get_sync(BusType::Session, Cancellable::NONE).expect("a session bus");
        for line in std::io::stdin().lines().map_while(Result::ok) {
            let state: u32 = match line.as_str() {
                "query-end" => 2,
                "ending" => 3,
                other => {
                    eprintln!("e2e_session_portal: unknown state {other}");
                    std::process::exit(2);
                }
            };
            let changed = VariantDict::new(None);
            changed.insert("session-state", state);
            let Some((app, session)) = monitor.lock().expect("no holder panics").clone() else {
                eprintln!("e2e_session_portal: no app has asked for a monitor");
                std::process::exit(2);
            };
            bus.emit_signal(
                Some(&app),
                PATH,
                INHIBIT,
                "StateChanged",
                Some(&(session, changed).to_variant()),
            )
            .expect("the signal goes out");
        }
        std::process::exit(0);
    }

    pub fn run() {
        let monitor = Arc::new(Monitor::default());
        let asked = Arc::clone(&monitor);
        let font = std::env::args().nth(1).expect("the monospace font");
        let inhibit = interface(INTERFACE, INHIBIT);
        let settings = interface(SETTINGS_INTERFACE, SETTINGS);
        gio::bus_own_name(
            BusType::Session,
            PORTAL,
            // The app's first call may have started the real portal.
            BusNameOwnerFlags::REPLACE,
            move |bus, _| {
                let asked = Arc::clone(&asked);
                bus.register_object(PATH, &inhibit)
                    .method_call(move |_, app, _, _, method, arguments, call| {
                        let app = app.expect("a call over the bus has a sender");
                        called(&asked, app, method, &arguments, call);
                    })
                    .build()
                    .expect("the portal's object registers");
                let font = font.clone();
                bus.register_object(PATH, &settings)
                    .method_call(move |_, _, _, _, _, arguments, call| {
                        if arguments != MONOSPACE.to_variant() {
                            return call.return_error(
                                IOErrorEnum::NotFound,
                                "Requested setting not found",
                            );
                        }
                        // The reply's own variant, and the one `Read` puts around the value.
                        let value = font.to_variant().to_variant().to_variant();
                        call.return_value(Some(&Variant::tuple_from_iter([value])));
                    })
                    .build()
                    .expect("the settings register");
            },
            |_, _| println!("ready"),
            |_, _| {
                eprintln!("e2e_session_portal: the portal's name is taken");
                std::process::exit(1);
            },
        );
        std::thread::spawn(move || report_states(&monitor));
        MainLoop::new(None, false).run();
    }
}

fn main() {
    #[cfg(target_os = "linux")]
    portal::run();
}
