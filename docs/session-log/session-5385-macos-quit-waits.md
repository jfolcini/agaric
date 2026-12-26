# Session 5385 — macOS waits for the saves on their way when it ends the app

Issue #7829, what session 5244 (#7820) left: *Quit* in the macOS Dock's menu, logging out and shutting down send `terminate:`, which ended the app at once.

**Upstream has nothing.** The pinned `tao` 0.38.0, `tauri` 2.13.1 and `tauri-runtime-wry` 2.14.0 are the newest stable releases. Neither they nor `tauri` 3.0.0-alpha.7 name `applicationShouldTerminate:` or `NSTerminateLater`, and no line of `tao`'s changelog from 0.32.1 on does.

**Now.** `macos_terminate.rs` adds `applicationShouldTerminate:` to the class of `tao`'s delegate with `class_addMethod`, which does nothing when the class has the method already. The delegate stays. The decision is `may_terminate` in `tray.rs`, which the Linux tests run:

- a page listens: macOS is told to wait, and the app goes through `quit` as from the menus;
- nobody listens (start-up, crash screen, reload, or a quit is already under way): macOS may end the app now, as before.

macOS is let go when the app would end by itself (`ExitRequested`), and by a timer of its own after the ten seconds. The timer does not depend on the window or on Tauri's event loop, because a macOS that is never answered holds the whole logout up.

**Traps.**

- The reply goes out on the main dispatch queue, not through Tauri's `run_on_main_thread`. That runs inside `tao`'s event handler with its lock held, and `terminate:` ends in `applicationWillTerminate:`, which takes the same lock.
- The reply waits for `ExitRequested` and not for the call that destroys the window: that call is only queued, and the window-state plugin would read the hidden window at the exit.

- AppKit drops a second quit while it waits for the answer to the first: the lane's first run saw `applicationShouldTerminate:` called once for two quits, and the app ended after the ten seconds. So once the app has said "later", the quit event goes to a method of ours, which asks `may_terminate` again, and that lets go of the first quit.

**The lane.** No runner had taken `terminate:`. The Mac leg of `desktop-boot` now starts the bundled app four times and quits it with `NSRunningApplication.terminate`, which sends what the Dock sends (the quit event): with a page that saves, a page process that is stopped, one that is killed, and a stopped one with a second quit.

**Reds**, with `may_terminate` answering "now", which is what macOS got before: `cargo nextest run -p agaric --lib -E 'test(tray::tests::macos)'` failed four of its five tests on the missing `wait`. The fifth, *does not wait while no page listens*, pins what stays.

**Not covered.** A logout and a shutdown themselves are for a real Mac (#6514). The end of a Windows or Linux session does not wait, as before.

**Review.** The independent review found the second quit that waited (fixed as above), the comment on `app_menu`, whose reason had changed (corrected; its *Quit* stays, because a second `Cmd+Q` ends the app at once that way), and the lane starting the app again before the one before had ended (it waits now).

**On the runner** (run 51998430326): a page that saves ended after 2 s, a stopped page after 10 s, a killed one after 11 s, and a stopped one with a second quit after 3 s, where the log shows the second question.

**The reviewer bot's notes**, both taken: the second quit's reply goes through `let_macos_go` like the others, so it is sent once and a Linux test sees it (`a_second_quit_lets_macos_go_at_once`, red before: the first quit was let go after ten seconds); and the `macos_*` tests stop listening once they have heard what they expect.
