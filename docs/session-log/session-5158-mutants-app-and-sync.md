# Session 5158 — The week's mutants in the app shell and the sync crate

Part B of the check of what merged after the last full mutation run (`0d3fd157`): the Rust under `src-tauri/src` outside `commands/`, and `agaric-sync`, without the files #7587 owns.

## The run

`cargo mutants --in-diff` lists 348 mutants on the changed lines. An app mutant took about four minutes of build here and its tests took seconds, so the mutants were compiled into one build behind an environment variable, as session 5095 did. Each ran against the tests of its own module with `--fail-fast`, and a survivor of that ran against its whole package (`agaric` and `agaric-tests` for the app).

59 of the 348 do not compile and one is macOS only. Of the other 288 the tests already killed 268, all of `agaric-sync` among them.

## What survived

- **A reminder at the instant it is due.** In that one millisecond `take_back` could count an alarm that is ringing as one still to come: its ledger row would go and the task would be announced a second time. `the_tick_does_not_repeat_a_handed_over_reminder` now hands over at that instant too.
- **The deep-link listener.** The test called the dispatcher and not the listener that feeds it. It now sends the plugin's event.
- **The left click on the tray icon.** Nothing pressed it, on any lane. The keep-running spec now brings the window back once with the click and not with the menu, which it already does before that.
- **Wiring, skipped as a class.** 17 mutants in `lib.rs` and `tray.rs` are left to the real-binary specs. Most need a real Tauri app, a window or a session bus; the menu's Capture, Today and Quit events could be heard on a mock app, and the keep-running spec already asserts all three. The specs run 16 of the 17: boot, the job list, the sync daemon, the second launch and the rest of the tray. The boot-failure dialog is native and no lane opens it; its text has tests. They are not in `mutation-accepted.tsv`, because they are not equivalent and no weekly lane mutates these files.

## Reds

- `just falsify src-tauri/src/reminders.rs 'row.at > now_ms' 'row.at >= now_ms' -- bash -c "cd src-tauri && cargo nextest run -p agaric --lib -E 'test(the_tick_does_not_repeat_a_handed_over_reminder)'"`: one announcement where Android's was the only one due.
- `just falsify src-tauri/src/deeplink/mod.rs 'dispatch_url(&app_handle, &url);' 'let _ = &url;' -- bash -c "cd src-tauri && cargo nextest run -p agaric --lib -E 'test(opened_links_emit)'"`: "capture event never emitted".
- `just falsify src-tauri/src/tray.rs '}) => show_window(app),' '}) => {}' -- just e2e-real e2e-tauri/keep-running.e2e.ts`: "the window never became visible" in the one case that clicks, the other six green. Run here as one build with the arm behind an environment variable, on and off.
