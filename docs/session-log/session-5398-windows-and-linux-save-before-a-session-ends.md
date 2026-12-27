# Session 5398 — Windows and Linux save before a session ends

What sessions 5244 (#7820) and 5385 (#7829) left: logging out and shutting down on Windows and Linux did not wait for the last saves. No issue; the maintainer asked for it.

**What was lost, and how that was established.**

- Windows, from `tao` 0.38.0's source: `WM_QUERYENDSESSION` is commented out, and `WM_ENDSESSION` calls `std::process::exit(0)` in the window procedure of its hidden event-target window. Nothing asked the page. A save that waited in the page behind another one, and what was typed since the last draft autosave, were gone.
- Linux, from `tao`, GTK 3 and the session managers' sources: `tao` registers its `gtk::Application` before the app could ask GTK to be a session client, so the app heard nothing. The session then ended it by closing the display or with `SIGTERM` to the whole scope, the page's process included, where `watch_page_process` ends the app at once. The same loss.

**The decision** is one function in `tray.rs`, `save_and_go_on`. A session that asks whether it may end can still be kept, by the user or by another app, so the page saves (`"save"` on the tray event, answered with `tray-saved` `"save"`) and the app goes on. The session ends the app itself.

**Windows** (`windows_session.rs`). The main window is subclassed with `SetWindowSubclass`, from the `windows` crate Tauri already resolves. At `WM_QUERYENDSESSION` the answer is held back in a message loop of its own, which the page's answer needs, for four seconds at most and 800 ms when the shutdown is forced (`ENDSESSION_CRITICAL`): Windows allows five seconds and one, by its documentation of the shutdown changes in Vista, the newest that states them. `WM_ENDSESSION` stays `tao`'s. A cancelled log-out sends nothing the app acts on, so it runs on. The answer is given here and not by the window, which says no once it is destroyed, and a message is posted after the wait, because `tao` looks at its exit flag only after a message of its own. A question that arrives during the wait is answered at once, and the wait handles one message per turn, so a queue that never empties cannot outlast the limit. The Restart Manager (`ENDSESSION_CLOSEAPP`) is passed on at once, because its documentation asks for that. No `ShutdownBlockReasonCreate`: it adds no time, and it puts the app into the list of what blocks the shutdown.

**Linux** (`linux_session.rs`). One mechanism, the desktop portal's session monitor (`org.freedesktop.portal.Inhibit.CreateMonitor`), spoken with the `gio` that GTK brings. It is the only one a strict snap may use with the plugs it has: snapd's `desktop` interface allows `org.freedesktop.portal.*` and nothing of `org.gnome.SessionManager`, and a logind delay lock needs the `shutdown` interface, which the Snap Store connects by hand. The delay lock would also help little: GNOME asks its clients before it calls logind, and Plasma calls logind after it has closed the session. At *Query End* and at *Ending* the page saves and the portal is answered; the app does not quit at either. Plasma says *Ending* before KWin closes the windows, where the log-out can still be cancelled, and its portal goes on saying it to every new monitor (plasma-workspace, kwin and xdg-desktop-portal-kde, from source): an app that quit there would quit again at each start.

Which desktop says what, from the portals' sources: the GTK portal (GNOME) and the xapp one (Cinnamon, MATE) are clients of the session manager and say both; the KDE portal has the monitor, and Plasma tells it only that the session is ending, from 6.9; the GNOME, LXQt and wlroots portals have no `Inhibit`, and on Xfce the xapp portal finds no `org.gnome.SessionManager`.

**Traps.**

- `CreateMonitor` refuses a call without a `session_handle_token`. The first stand-in did not, and the spec was green on an app that the real portal turned away with `Missing token`. The portal happened to be installed in the container and was started by the app's call. The stand-in now refuses as the portal does.
- The stand-in takes the portal's name with `REPLACE`, because an earlier app start in the same spec may have started the real portal.
- `tray::plugin` grew past clippy's line limit on Windows only; its setup moved to `listen`.
- The mock runtime runs a main-thread task at once when the test's own thread asks for it, and queues the end of a window. A marker that is to come after an end has to be queued from another thread. The first version of the test survived its falsification over this.
- This path has no timer in `tray.rs`, so there is nothing for tokio's paused clock to skip. The test waits for one turn of the mock runtime's loop, which sleeps a real second.
- Clippy for `x86_64-pc-windows-gnu` reports `unnested_or_patterns` in `mcp/mod.rs` and `too_many_lines` in `mcp/server.rs`. Both are on `main`; no lane lints the Windows build.
- Wine aborts on the cloud container's environment, not on the tests: under `xvfb-run` with `env -i` and only `DISPLAY`, `XAUTHORITY`, `HOME`, `PATH` and `WINEPREFIX` it runs them, and the app crate's test binary also wants `WebView2Loader.dll` (from `webview2-com-sys`) beside it. The reviewer found this.
- WebView2's processes outlive an app that was killed and keep its user data folder. The first run of the lane's step started the app ten seconds after the boot step had killed it, waited thirty more for those processes, and the app still failed to create its web view (`0x800700AA`, "The requested resource is in use"). Each case now has a folder of its own (`WEBVIEW2_USER_DATA_FOLDER`). That the old processes were what held it is inferred from the timing, not seen.

**Seen with the real portal** (not committed): xdg-desktop-portal 1.18.4 and xdg-desktop-portal-gtk 1.15.1 on a private bus, with a throwaway `org.gnome.SessionManager` and `org.gnome.ScreenSaver`, and the debug app. `QueryEndSession` reached the app as state 2, and the session manager had its `EndSessionResponse` after 8 ms, not the portal's own second; `CancelEndSession` left the app running; `EndSession` arrived as state 3, the page was asked a third time, and the app ran on. The portal answers the session manager at once there and waits for nobody.

**Seen on a Windows runner** (`desktop-boot` lane, dispatched on the branch). Run 52165016594 failed before it sent a message, on the web view folder above; its four module tests passed. Run 52176849278, on b7f68ea73, is green: the six module tests, and the step that sends the release build what Windows sends. A page that saves was answered after 3 ms, with `saved=true` in the log; a `WM_ENDSESSION` with FALSE left the app running, and the next question was answered after 2 ms; `WM_ENDSESSION` with TRUE ended it with status 0. With the page's processes suspended the answer came after 4015 ms, after 807 ms when forced, and after 0 ms for the Restart Manager.

**Reds.**

- `cargo nextest run -p agaric --lib -E 'test(tray::tests::a_session)'` with `save_and_go_on` answering `false`: *a session that only asks has the page save and the app goes on* failed on `assertion failed: waits`.
- The same test with the answer to a `"save"` also ending the app (`just falsify src-tauri/src/tray.rs 'return saved.into_iter()…' 'saved.into_iter()…'`): `left: "ended"`, `right: "goes on"`.
- `npx vitest run src/hooks/__tests__/useTray.test.ts` before `useTray.ts` knew `"save"`: two failed, the page's save not called and no `['tray-saved', 'save']`.
- `just falsify src-tauri/src/tray.rs '#[cfg(all(target_os = "linux", not(test)))]' '#[cfg(any())]' -- <build, then keep-running.e2e.ts>`: the new cases failed on `the portal never printed monitor, only: ready`.
- `just falsify src-tauri/src/linux_session.rs 'Ok(Some(QUERY_END | ENDING))' 'Ok(Some(QUERY_END))' -- <the same>`: *a session that says it is ending…* failed on `the app never answered the portal`.
- The stand-in that refuses a missing token, on the app that sent none: `the portal never printed monitor, only: ready`.
- `npx vitest run src/__tests__/classify-changes.test.ts` before the pattern knew the two paths: two failed.
- The six tests of `windows_session.rs`, under Wine, each with `just falsify` on one line of the module: the answer left to the window (`left: 0`, `right: 1` for the destroyed window), no guard against a second question (the page asked twice), the two limits swapped, the Restart Manager not told apart (`assertion failed: !asked`), an answer waited for that nobody gives, and a wait that ignores the page's answer.

One assertion was edited: `useTray.test.ts` expected `['tray-saved']` after a quit and now `['tray-saved', 'quit']`, because the answer says which question it answers.

**Review** (independent, before the PR; nine findings).

- On Plasma 6.9 a cancelled log-out would have ended Agaric, and again at every start: fixed, the app saves at *Ending* and does not quit.
- A window destroyed during the wait on Windows said no to the log-out and left a process without a window: fixed, with a test.
- A second question during the wait nested the waits past Windows' five seconds: fixed, with a test.
- The wait emptied the queue before it looked at the limit: one message per turn now. The branch for `WM_QUIT`, which nothing posts, is deleted.
- "A log-out that is cancelled leaves Agaric running" was too strong for Windows, which may have ended Agaric before another app cancels: reworded in `editor.md`.
- A page that has crashed on Windows is waited for, for the four seconds; no lane shows which way WebView2 goes after a crash. Left as it is, under *Not covered*.
- No lane shows that WebView2's processes are still alive when a real log-out asks Agaric: a line for #6515.

The reviewer bot approved #7968 with one note taken: a second question replaces the first one's answer, which is then never given. Nothing is lost, because each asker goes on at its own limit; `save_and_go_on` now says so.

**Mutants** (`just mutants-diff`, `tray.rs`): five caught, five unviable, one missed, the label check on the Windows-only line that installs the subclass. It and the mutants of the two platform files, which no Linux test build compiles, are in `mutation-accepted.tsv`.

**Keeping the draft sooner** does not replace this. The draft holds the text of the block being typed, two seconds after the last key and five at most (`useDraftAutosave.ts`); a save that waits behind another one, a property or a title is in no draft. It would narrow what a crash, a `systemctl poweroff` or an Xfce log-out loses, and it is cheap: one draft save is about 0.2 ms in the database (`cargo bench -p agaric --features test-util --bench io_bench -- save_draft`, in the cloud container: 166 to 180 µs alone, 192 to 212 µs beside a thousand other drafts), plus one call from the page. Not changed here.

**Not covered.** A real log-out or shutdown on Windows (#6515) and on a Linux desktop (#7715). On Linux: Xfce, Plasma before 6.9, a bare window manager and `systemctl poweroff` end the app as before. On Windows: the Restart Manager of an installer is not held, and a page that has crashed is waited for like one that is slow, for the four seconds.
