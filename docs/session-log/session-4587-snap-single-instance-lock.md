# Session 4587 — Single instance in the snap without the dbus slot

Set out to close #7203. The Snap Store held every upload for manual review because `packaging/snap/snapcraft.yaml` declared a `dbus` slot for `tauri-plugin-single-instance`'s session-bus name, and the forum request to grant it needs publisher vetting the maintainer does not qualify for. Without the name the plugin (2.5.5, `platform_impl/linux.rs`) logs "launching normally" and a second launch opens a second process on the same database.

## What shipped

- `src-tauri/src/snap_single_instance.rs`: in Agaric's own snap, `run()` takes an exclusive `File::try_lock` on `$SNAP_USER_COMMON/agaric.lock` before Tauri starts. The holder deletes and binds `$XDG_RUNTIME_DIR/agaric.sock` and, once `setup_app` has run, serves it on a thread; a second launch writes its argv and cwd as one JSON object and exits 0. A failed lock or a hand-off that cannot connect after 2 s exits 1 with the fatal dialog, never reaching the database. The plugin stays everywhere else.
- The lock lives in the app's resources table once setup starts, as the plugin keeps its D-Bus name: every restart path runs `cleanup_before_exit` before it spawns the next process.
- `focus_and_forward_launch` in `lib.rs` is the one callback both paths call.
- The slot, the plug and their comments are gone from `snapcraft.yaml`; `docs/BUILD.md` § Snap Store loses the forum request.

## Decisions and traps

- **`SNAP_NAME`, not `SNAP`.** `self_update_disabled` already learned that a process started from another snap's terminal inherits that snap's variables. Keyed on `SNAP`, a `.deb` Agaric started from the VS Code snap would skip the plugin while a launch from the desktop used it, and the two would never see each other.
- **Lock in `$SNAP_USER_COMMON`, not `$SNAP_USER_DATA`.** The lock holder deletes whatever is at the socket path, which is safe only while lock and socket share a scope. `$XDG_RUNTIME_DIR` is shared by every revision; `$SNAP_USER_DATA` is per revision.
- **The hand-off runs on the main thread.** `handle_cli_arguments` emits, and `clippy.toml` bans `emit` off the main thread (it deadlocks against an in-flight IPC request under Tauri's `tracing` feature). The plugin's D-Bus callback had the same shape; the shared callback now hops to the main thread for both.
- **No acknowledgement.** A second launch exits once its JSON is written; an instance still booting reads it from the backlog. A lost hand-off costs a relaunch.
- **The second launch logs to stderr.** Logging starts in Tauri's setup hook, which that process never reaches.
- **A restart must release the lock first (found in review).** The first draft held the lock in `run()`'s frame. `relaunch()` (Restore…, *Restart now*, the error boundary) spawns the new process before the old one exits, so the new one handed off to a dying instance or reported a false "already running", and Agaric closed. Tauri 2.12's restart paths all call `cleanup_before_exit`, which empties the resources table, before `process::restart`.
- **`XDG_RUNTIME_DIR` is required, like `SNAP_USER_COMMON`.** snapd sets both for every snap app, so the brief's fallback to the data dir could never run.

## Tests

Four Rust tests in the module (hand-off, stale socket, an unreachable instance fails rather than starting, a restart releases the lock), each shown red by breaking the code it covers. `cargo clippy --workspace --all-targets`, `cargo fmt --check` and `just test-be-related --range origin/main...HEAD` ran green; `just e2e-related` picked no Playwright spec and the whole WebdriverIO lane, which CI runs. CI never runs an installed snap, so AppArmor and the store review are untested; the module docs and `docs/BUILD.md` say so.
