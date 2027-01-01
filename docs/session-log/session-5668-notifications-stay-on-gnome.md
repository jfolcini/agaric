# Session 5668 — a notification that stays on GNOME

#8259, in 1.1.2, seen on GNOME 46.

GNOME Shell removes an app's notifications when the D-Bus connection that sent them closes (`FdoNotificationDaemonSource._onNameVanished`). `notifier.rs` opened a connection per notification and dropped it at once. It now keeps one zbus connection for the process, opens it again once the bus has closed it, and calls `Notify` itself. zbus is asynchronous on any runtime, so the detached thread around notify-rust's blocking call, its channel and their tests went, and `tokio::time::timeout` is the limit for a daemon that hangs.

- The comment that blamed notify-rust's blocking call inside Tauri's runtime was wrong: the same call did reach the daemon, and its notification was taken away milliseconds later.
- `tauri-plugin-notification` 2.8.1 keeps a connection too, and was the first candidate. It drops the daemon's error, so *Send test notification* would say "sent" whatever happened; it never reconnects; and it sends no `desktop-entry`.
- `desktop-entry` has to name the installed desktop file: `Agaric` for the `.deb` and `.rpm`, `agaric` for the AppImage (`appimage_integration.rs` writes it), `agaric_agaric` for the snap. While the window is hidden GNOME finds the app by this, or by the app name sent with the notification, which fits only the `.deb` and `.rpm`. With the old `agaric`, the `.deb`'s notification had no name or icon, and a click on it opened nothing.
- At quit the connection closes, so GNOME clears what Agaric had in its list. Nothing on this interface avoids that.

GNOME Shell 46.0 runs in a cloud container: `gnome-shell --headless --wayland --no-x11 --virtual-monitor 1280x800` in `dbus-run-session`, with a second `dbus-daemon` as `DBUS_SYSTEM_BUS_ADDRESS`. It closes a notification only when it can name the sender's app, so a `NotificationClosed` right after the sender leaves also says that the desktop file was found. GLib ignores a desktop file whose `Exec` does not exist.

## Checks

Red before the fix, green after:

- `cd src-tauri && cargo nextest run -p agaric --lib -E 'test(on_a_session_bus)'`, with the old dispatch put back under the new tests: `a_notification_keeps_its_sender_on_the_bus` failed with the senders `":1.1"` and `":1.2"`. They need `dbus-daemon`, which `libgtk-3-dev` brings.
- In the new code, `just falsify` on `.filter(|bus| !bus.is_closed())` turns `notifications_go_on_after_the_bus_or_the_daemon_restarts` red (`failed to read from socket`), as it does on the daemon's own error, and on the "timed out" message `a_daemon_that_hangs_is_given_up_on`.
- `just e2e-real e2e-tauri/reminder-due-task.e2e.ts` now asks the bus whether the reminder's sender is still there, and fails with a connection per notification. That spec and `keep-running.e2e.ts` pass.

`keep-running.e2e.ts` also ran with GNOME Shell 46.0 as the daemon: both notifications, one of them sent with the window hidden, came from one sender and stayed until *Quit*. Its count of `Notify` calls fails there, because GNOME forwards each call once more on the bus.

A click on a notification of the installed package while its window is hidden is left for a real desktop.
