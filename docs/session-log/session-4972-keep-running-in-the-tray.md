# Session 4972 — closing the window can keep Agaric running, with a tray icon

Closing the window ended Agaric and, unsaid, its reminders, Quick Capture and sync (#7622). Settings › General has a switch for that now, off by default and per device, and a line under the reminders switch says what closing does while it is off.

The issue's main trap was the Linux library: `libappindicator-sys` panics when none is installed, and the release profile aborts on a panic, so the app would die. Tauri's `linux-ksni` feature goes around it. The icon is a D-Bus object from pure Rust, a failure is an error the switch can answer, and a click on the icon is reported on Linux too. What it gives up is the XEmbed fallback for panels that know no StatusNotifierItem.

- The icon decides what closing does: the window hides only while the icon exists (`src-tauri/src/tray.rs`).
- `tauri build` asks for an appindicator library whichever backend is on, and names it in the `.deb`. The build machines install the ayatana one, because Debian 12 and 13 no longer have `libappindicator3-1`.
- Hiding tells the frontend first, which runs the `pagehide` handlers that save what is being typed.
- Our plugin was called `tray` at first. Tauri has one of that name and registers it later, so ours was replaced without a word and closing still ended the app.
- An X11 window manager places a window that comes back from hidden as a new one, so hiding asks for the place it had. Only on Linux: on Windows, setting the position takes a maximized window out of maximized.

**Seen red**

- `just falsify src-tauri/src/tray.rs 'if app.tray_by_id(TRAY_ID).is_some() =>' '=>'` with `cargo nextest run -p agaric --lib -E 'test(tray::tests)'`: `closing_without_an_icon_ends_the_app`, "the app kept running with no icon to say so".
- The same tests with an unset switch read as on (`!= Some("0")`), and with the `store(pool, false)` after a failed icon removed: `assertion failed: !keep_running(…)` in the other two.
- `e2e-tauri/keep-running.e2e.ts`, on a rebuilt app: the plugin called `tray` (six of the seven tests), `set_position` left out ("the window came back somewhere else"), the `today` and `capture` events not sent (no date, no dialog), `app.exit(0)` left out ("the app is still running"), `remove_tray_by_id` left out ("the icon outlived the switch").
- Frontend: 16 single mutations in `useTray.ts`, `useKeepRunning.ts`, `KeepRunningRow.tsx` and `NotificationsTab.tsx`, each caught by the test written for it.

**A trap in the spec**: a WebDriver call that lands while the page is being hidden is never answered. The spec asks X whether the window is shown; 60 rounds of close and open passed that way.

**Independent review**, seven findings:

- Fixed: a maximized window, and one closed while minimized, would have come back wrong on Windows (read in tao's source, not seen).
- Fixed: the global quick capture shortcut brought the window back elsewhere. The place is now kept when hiding, so every way back has it.
- Fixed: on macOS a link opened while the window is hidden did not show it. Not tried on a Mac.
- Fixed: after a failed write the switch showed the opposite of what was asked, not what is stored. Seen red both ways in `useTray.test.ts` and `KeepRunningRow.test.tsx`.
- Fixed: a PR that changes only the tray files did not run the real-binary spec (`scripts/classify-changes.sh`, `scripts/lib/e2e-areas.sh`).
- Noted: the frontend mutations above are counted, not listed; the reviewer repeated five of its own choice.

**In the way of merging**: npm published a sixth `domutils` 3.x advisory (GHSA-67qx-9g9r-35qr) after #7639 had waived five, and the audit stops a PR that changes a dependency manifest. Its `.nsprc` entry is in this PR.
