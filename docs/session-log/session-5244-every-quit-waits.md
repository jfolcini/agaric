# Session 5244 — Every way of quitting waits for the saves on their way

What session 5135 (#7767) left: `Cmd+Q`, the updater on Windows, `SIGTERM`, and a window closed while the page reloads. No issue; the brief named it.

**What the pinned crates do.** muda's predefined *Quit* calls `terminate:`. tao 0.38's app delegate has no `applicationShouldTerminate:`, only `applicationWillTerminate:`, so Tauri reports `RunEvent::Exit` and never an `ExitRequested` that could be held back. On Windows, tao answers `WM_ENDSESSION` by ending the process, and does not handle `WM_QUERYENDSESSION`. The updater's `install()` calls `std::process::exit` on Windows, so `downloadAndInstall()` never came back to the save that followed it.

**Now.**

- On macOS the app menu is Tauri's with its *Quit* replaced by an ordinary entry that goes through `quit` in `tray.rs`, as the tray's does.
- `SIGTERM` goes there too, on Linux and macOS. At the end of a systemd session WebKit's processes get the signal as well, and the app then waited ten seconds for a dead page and held the logout up. On Linux it now hears that the page's process ended and ends too: such a logout still loses a save that waits in the page.
- `quit` a second time ends the app: asking the page clears `PageListens`, so a second press finds nobody to wait for.
- `PageListens` is cleared when a new page starts to load. The runtimes report that at the commit of a navigation, so a refused link or a download does not clear it.
- The updater downloads, saves, installs, saves and restarts.

**Left out.** The Dock's *Quit* and logging out on macOS reach `terminate:` without the menu; holding them back needs `applicationShouldTerminate:` added to tao's delegate class. Windows' end of session needs a window procedure that answers `WM_QUERYENDSESSION`. Both are platform code nothing here could run.

**Not verified.** The macOS menu was type-checked on Linux with its `cfg` lifted; that `Cmd+Q` waits is for a real Mac (#6514). The updater's order is a unit test; no real update was installed on Windows (#6515).

**Reds**, each on the code before the change:

- `cargo nextest run -p agaric --lib -E 'test(tray::)'`: with `load` in place of `swap` in `quit`, `quitting_a_second_time_does_not_wait_for_the_page` gets `"quit"` twice and no end. The helper listened for 200 ms where the mock runtime handles one message a second, so it could not see an end after a first event; it listens for 3 s now.
- `e2e-tauri/keep-running.e2e.ts`: *SIGTERM keeps a save…* lost the queued save; *closing ends the process at once while a page that is loading…* waited past 8 s. The page is held at `about:blank`, which clears the flag as a reload does and never listens.
- Same spec, on the build that already waited at `SIGTERM`: *SIGTERM to all its processes…* waited past 8 s.
- `npx vitest run src/hooks/__tests__/useUpdateCheck.test.tsx`: the install order.

**Existing assertions edited.** `useUpdateCheck.test.tsx` mocked `downloadAndInstall`; it mocks `download` and `install`, and the expected order has a save before each. `e2e/settings-help.spec.ts` answered the updater's `download_and_install`; it answers `download` and `install`.
