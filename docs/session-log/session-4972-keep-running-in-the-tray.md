# Session 4972 — closing the window can keep Agaric running, with a tray icon

Closing the window ended Agaric and, unsaid, its reminders, Quick Capture and sync (#7622). Settings › General has a switch for that now, off by default and per device, and a line under the reminders switch says what closing does while it is off.

The issue's main trap was the Linux library: `libappindicator-sys` panics when none is installed, and the release profile aborts on a panic, so the app would die. Tauri's `linux-ksni` feature goes around it. The icon is a D-Bus object from pure Rust, a failure is an error the switch can answer, and a click on the icon is reported on Linux too. What it gives up is the XEmbed fallback for panels that know no StatusNotifierItem.

- The icon decides what closing does: the window hides only while the icon exists (`src-tauri/src/tray.rs`).
- `tauri build` asks for an appindicator library whichever backend is on, and names it in the `.deb`. The build machines install the ayatana one, because Debian 12 and 13 no longer have `libappindicator3-1`.
- Hiding tells the frontend first, which runs the `pagehide` handlers that save what is being typed.
