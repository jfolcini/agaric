// Test bodies are exempt from the 70-code-line ceiling and the `debug_assert!`
// ban; production functions over the ceiling carry `#[expect]` so the marker
// expires when the function is split.
#![cfg_attr(test, allow(clippy::too_many_lines, clippy::disallowed_macros))]
// `recursion_depth_exceeding_limit` (rust-lang/rust#159228), a future hard
// error the pinned nightly already reports: proving these async futures `Send`
// nests deeper than the default limit of 128.
#![recursion_limit = "256"]
// The fuzz crate builds this lib without `run()` (`#[cfg(not(fuzzing))]`), so
// the app wiring only `run()` reaches is dead there by design.
#![cfg_attr(
    fuzzing,
    expect(
        dead_code,
        unused_macros,
        reason = "the fuzz build leaves out run() and the wiring only it reaches"
    )
)]
// First, so that `agaric_commands!` is in textual scope below.
#[macro_use]
mod command_list;
// `JNI_OnLoad`, exported from this crate's `cdylib` (`libagaric_lib.so`)
// so the Android JavaVM + Application context are installed before any Rust
// code runs. Must live in the cdylib root crate; see the module docs.
#[cfg(target_os = "android")]
mod android_jni;
#[cfg(target_os = "linux")]
pub mod appimage_integration;
#[cfg(target_os = "linux")]
mod linux_fonts;
#[cfg(target_os = "linux")]
#[cfg_attr(
    test,
    expect(dead_code, reason = "a test's session bus is the developer's own")
)]
mod linux_session;
#[cfg(target_os = "macos")]
mod macos_terminate;
#[cfg(target_os = "linux")]
mod skip_library_teardown;
#[cfg(target_os = "linux")]
mod snap_single_instance;
#[cfg(windows)]
mod windows_session;
// The ONE seam that resolves the app-data directory ("the vault"),
// honouring `AGARIC_DATA_DIR` and refusing to fall back to the real vault under
// `AGARIC_E2E_SANDBOX`. Nothing else may call `app.path().app_data_dir()`.
pub mod app_paths;
mod background_jobs;
mod boot_failure;
mod boot_vault;
mod cache_gating;
pub mod change_feed;
pub mod commands;
pub mod db;
pub mod deeplink;
// `import` — the query-free markdown→spec parser lives in `agaric-engine`;
// consumers reach it via `agaric_engine::import::…`.
// This app-side module hosts only the Tauri-integration seam
// (`ImportProgressSink` + its `UiChannel` impl) which cannot live in
// the framework-free engine crate.
pub mod import;
mod logging;
pub mod main_thread;
pub mod maintenance;
// The materializer lives in `agaric-engine`; the app-coupled half of
// its tests lives here as `materializer_app_tests` (below).
pub use agaric_engine::materializer;
pub mod mcp;
pub mod mirror;
// `recovery` lives in `agaric-sync`; the app keeps the path.
pub use agaric_sync::recovery;
pub mod recurrence;
pub mod reminders;
pub mod repair;
pub mod soft_delete;
pub mod spaces;
// The Tauri-backed sinks (`TauriEventSink`, `ChannelEventSink`) live here;
// `sync_events` (the pure event types + `SyncEventSink` trait) lives in
// `agaric-sync` and is re-exported below.
pub mod sync_event_sinks;
// The sync half of `StatusInfo`, kept out of `materializer/` so that
// module does not depend on `agaric_sync`.
pub mod sync_host;
pub mod tray;
pub mod ulid;
#[cfg(desktop)]
mod window_start;
mod wiring;

#[cfg(any(test, feature = "test-util"))]
pub mod headless;

/// #3346 (programme #3351, theme T2): the batch-vs-fold equivalence oracle —
/// drive the same inputs through a bulk command once and through its
/// single-item sibling in a loop, then diff the resulting observable state.
/// Covers the four GENUINELY FORKED bulk paths (`delete_blocks_by_ids_inner`,
/// `restore_blocks_by_ids_inner`, `purge_blocks_by_ids_inner`,
/// `reverse::compute_reverse_batch`); the
/// `scripts/check-bulk-equivalence.mjs` ratchet keeps the inventory honest.
#[cfg(test)]
mod bulk_equivalence;
#[cfg(test)]
mod integration_tests;
/// The materializer tests that need this crate — the command layer,
/// `CommandTx` + the boot reprojection, and the reconciliation oracle above.
#[cfg(test)]
mod materializer_app_tests;
/// #3345 (programme #3351, theme T3): the reconciliation oracle — rebuild each
/// covered derived artefact from base tables and diff it against the
/// incrementally-maintained state. Consumed by
/// `materializer::handlers::apply_reproject_proptest` (op-sequence wiring), by
/// its own attachment-lifecycle property test, and since #4886 by
/// `commands::reconciliation` in release builds, so a user can run it against
/// a real vault. Its test-only half (settles, coverage, panicking asserts)
/// stays under `cfg(test)` in `reconciliation_oracle/harness.rs`.
mod reconciliation_oracle;
#[cfg(test)]
mod upgrade_vault_tests;
#[cfg(test)]
mod upgrade_walk_tests;
// LoroSync end-to-end integration tests live in
// `agaric_sync::sync_protocol::tests` (`loro_sync_e2e_*`).
// The command suites, the command-integration suites and the
// five `*_app_tests` modules left this crate for the `commands`,
// `command_integration` and `app_tests` binaries under `src-tauri/tests/`.

pub use logging::{LogGuard, build_log_directives, log_dir_for_app_data};
pub use wiring::SyncCancelFlag;

use background_jobs::{spawn_background_tasks, spawn_boot_maintenance};
use boot_failure::{
    keep_boot_failure_for_the_web_view, show_boot_failure_dialog, show_fatal_error_dialog,
};
use boot_vault::{
    build_materializer, init_persistence, recover_and_bootstrap, surface_recovery_status,
};
use logging::init_logging;
use wiring::{
    SyncDaemonWiring, build_mcp_server_wiring, build_sync_daemon_wiring, manage_settings_state,
    register_managed_state, spawn_local_device_name_refresh, wire_mcp_server, wire_sync_daemon,
};

// Linux: WebKitGTK's DMABUF renderer hangs the webview on a blank,
// unresponsive window with several GPU drivers (notably the NVIDIA
// proprietary stack and some Intel/Mesa combos). It bites packaged builds
// (AppImage/.deb) far more than `npm run dev`, which is why the symptom
// shows up only after bundling. Forcing the renderer off restores the
// stable path. Only set it when the user hasn't already chosen a value, so
// an explicit override (e.g. WEBKIT_DISABLE_DMABUF_RENDERER=0) still wins.
#[cfg(target_os = "linux")]
#[allow(unsafe_code)]
fn disable_webkit_dmabuf_if_unset() {
    if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
        // SAFETY: called at app startup before any threads are spawned.
        unsafe { std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1") };
    }
}

// Linux: WebKitGTK denies a `permission-request` the app leaves unanswered, so
// the pairing QR scanner's camera and a voice note's microphone
// failed with `NotAllowedError`. Granting both without a prompt is safe because
// the webview loads only the app's own origin (AGENTS.md "Threat Model"); every
// other request stays on WebKitGTK's default.
#[cfg(target_os = "linux")]
fn allow_capture_permission(
    kind: tauri::webview::PermissionKind,
) -> tauri::webview::PermissionResponse {
    use tauri::webview::{PermissionKind, PermissionResponse};
    if matches!(kind, PermissionKind::Camera | PermissionKind::Microphone) {
        PermissionResponse::Allow
    } else {
        PermissionResponse::Default
    }
}

// The e2e-tauri runner has no camera or microphone, so under the e2e sandbox
// WebKitGTK's mock capture devices stand in for the capture specs. Those specs
// never reach `allow_capture_permission`: under WebDriver, WebKit grants
// `getUserMedia` itself and emits no `permission-request`.
#[cfg(target_os = "linux")]
fn enable_mock_capture_devices_under_e2e_sandbox(app: &tauri::App) {
    use tauri::Manager;
    use webkit2gtk::{SettingsExt as _, WebViewExt as _};
    if !app_paths::sandboxed() {
        return;
    }
    let Some(window) = app.get_webview_window("main") else {
        tracing::warn!("e2e sandbox: no main window to give mock capture devices");
        return;
    };
    if let Err(e) = window.with_webview(|webview| {
        if let Some(settings) = webview.inner().settings() {
            settings.set_enable_mock_capture_devices(true);
        }
    }) {
        tracing::warn!(error = %e, "e2e sandbox: could not enable mock capture devices");
    }
}

/// Whether the bundled updater stays off because a package manager or store
/// installed this copy.
///
/// Such a copy is updated by that tool, and the bundled updater would install a
/// GitHub build over files the tool owns: Tauri's updater picks `dpkg`, `rpm` or
/// the AppImage installer from the bundle type compiled into the binary. The
/// `tauri_plugin_updater` registration guard in [`run`] and the
/// `self_update_disabled` command (`src-tauri/src/commands/mod.rs`) both call
/// this, so the two cannot drift.
///
/// - snapd sets `SNAP_NAME` to the running snap's name. Only ours counts: a
///   process started from another snap (a terminal in the VS Code snap)
///   inherits that snap's variables.
/// - Windows installs Microsoft Store (MSIX) packages under
///   `C:\Program Files\WindowsApps\<PackageFullName>\`.
/// - On Android, Google Play records itself as the installer. A copy it
///   installed must not point at the releases page, Android's only other
///   update path: Play forbids an app updating itself outside Play. A
///   failed read keeps the check on, as the frontend does for a failed IPC.
///   Only a device shows this path working.
fn self_update_disabled() -> bool {
    #[cfg(target_os = "linux")]
    {
        is_agaric_snap(std::env::var_os("SNAP_NAME").as_deref())
    }
    #[cfg(windows)]
    {
        std::env::current_exe().is_ok_and(|exe| is_windows_apps_path(&exe.to_string_lossy()))
    }
    #[cfg(target_os = "android")]
    {
        match agaric_sync::android_context::installer_package_name() {
            Ok(installer) => is_google_play_installer(installer.as_deref()),
            Err(e) => {
                tracing::warn!(error = %e, "could not read the installer; keeping the release check");
                false
            }
        }
    }
    #[cfg(not(any(target_os = "linux", windows, target_os = "android")))]
    {
        false
    }
}

/// Whether `installer`, the package `PackageManager` names as this app's
/// installer, is Google Play.
#[cfg(any(target_os = "android", test))]
fn is_google_play_installer(installer: Option<&str>) -> bool {
    installer == Some("com.android.vending")
}

/// Whether `snap_name`, the `SNAP_NAME` snapd sets, names this app's snap.
#[cfg(any(target_os = "linux", test))]
fn is_agaric_snap(snap_name: Option<&std::ffi::OsStr>) -> bool {
    snap_name.is_some_and(|name| name == "agaric")
}

/// Whether `path` passes through a `WindowsApps` directory, the root Windows
/// installs MSIX packages under. It splits on both separators so the tests run
/// on every host.
#[cfg(any(windows, test))]
fn is_windows_apps_path(path: &str) -> bool {
    path.split(['\\', '/'])
        .any(|part| part.eq_ignore_ascii_case("WindowsApps"))
}

/// A second launch's hand-off, from `tauri-plugin-single-instance` or, in a
/// snap, [`snap_single_instance`]: bring the window forward and route an
/// `agaric://` argument. Either may call off the main thread, and
/// `handle_cli_arguments` emits, so the work runs on the main thread
/// (`crate::main_thread`).
#[cfg(desktop)]
fn focus_and_forward_launch(app: &tauri::AppHandle, args: Vec<String>) {
    use tauri_plugin_deep_link::DeepLinkExt;
    let handle = app.clone();
    main_thread::run(app, move || {
        tray::show_window(&handle);
        // The deep-link plugin keeps a lone argument in one of
        // `tauri.conf.json`'s schemes (`agaric`) and ignores anything else.
        handle.deep_link().handle_cli_arguments(args.into_iter());
    });
}

/// [`run`]'s plugin registration, in the order upstream requires:
/// `tauri-plugin-single-instance` first, then the cross-platform set, then the
/// desktop-only plugins.
// Only the `#[cfg(desktop)]` registration reads the flag.
#[cfg_attr(mobile, allow(unused_variables))]
fn build_tauri_builder(single_instance_plugin: bool) -> tauri::Builder<tauri::Wry> {
    let mut tauri_builder = tauri::Builder::default();

    // Tauri-plugin-single-instance MUST be the first plugin
    // registered (per upstream docs) so the second-instance probe runs
    // before any other plugin's setup hook touches the file system / DB.
    // The callback fires in the *original* (still-running) instance with
    // the second instance's argv + cwd; we focus the existing window and
    // let the second process exit cleanly.  This guards against two
    // SQLite pools racing on the same `notes.db` (see AGENTS.md
    // "Database").  Desktop-only — Android/iOS enforce single-instance
    // via the OS task model, so the plugin is gated behind `#[cfg(desktop)]`
    // (matching upstream's `desktop_only_plugin` posture). A snap leaves it
    // out (`single_instance_plugin` is false) for `snap_single_instance`.
    //
    // On Linux + Windows, OS deep-link activations spawn a
    // **new** Agaric process with the URL as a CLI argument; the
    // single-instance handler is the only place we can intercept those
    // args and forward them to the still-running primary instance.
    #[cfg(desktop)]
    if single_instance_plugin {
        tauri_builder =
            tauri_builder.plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
                focus_and_forward_launch(app, args);
            }));
    }

    tauri_builder = tauri_builder
        // Cross-platform deep-link routing for `agaric://` URLs.
        // Required on desktop AND Android (Android OAuth via Custom-Tabs
        // + PKCE + App-Link callback is the unblocker). See
        // `src-tauri/src/deeplink/mod.rs` for the URL → typed-event
        // router; `register_deeplink_handlers` is wired from the setup
        // hook below.  No `#[cfg(desktop)]` gate on purpose.
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_process::init())
        // Cross-platform platform/version/arch/locale/hostname
        // API used by `commands::collect_bug_report_metadata`.  Works on
        // both desktop and mobile, so no cfg gate.
        .plugin(tauri_plugin_os::init())
        // Native OS notifications for due / scheduled tasks.
        // The `notify_task` command (commands::notifier::notify_task)
        // fires a notification through this plugin.  Cross-platform
        // (desktop + mobile), so no `#[cfg(desktop)]` gate.  Part of the
        // Tauri plugin coupled stack per AGENTS.md §"Coupled Dependency
        // Updates" — move in lockstep with the other tauri-plugin-* crates.
        .plugin(tauri_plugin_notification::init())
        // Read aloud's engine: Android's `TextToSpeech` plugin, and
        // the state the speech commands read on every build.
        .plugin(commands::speech::plugin())
        // Android's file save: the `MediaStore` plugin, and the state
        // `save_to_downloads` and `save_export_zip` read on every build.
        .plugin(commands::file_save::plugin())
        // Android's check for a newer release: the HTTPS plugin, and
        // the state the check command reads on every build.
        .plugin(commands::release_check::plugin());
    // Android's folder import: the system's folder picker and the files it gives.
    #[cfg(target_os = "android")]
    {
        tauri_builder = tauri_builder.plugin(commands::folder_import::plugin());
    }

    // Remember window size / position / monitor / maximized
    // state across launches.  Operates entirely Rust-side (no frontend
    // permission needed).  Desktop-only — Android/iOS handle window
    // state via the OS task lifecycle, so the plugin is gated behind
    // `#[cfg(desktop)]`.
    #[cfg(desktop)]
    {
        tauri_builder = tauri_builder.plugin(tauri_plugin_window_state::Builder::default().build());
        tauri_builder = tauri_builder.plugin(window_start::plugin());
    }

    // Closing hides the window while the tray icon stands.
    #[cfg(desktop)]
    {
        tauri_builder = tauri_builder.plugin(tray::plugin());
    }
    #[cfg(target_os = "macos")]
    {
        tauri_builder = tauri_builder.menu(tray::app_menu);
    }

    // Register `tauri-plugin-global-shortcut` so the JS API can
    // bind / unbind the user-configured "quick capture" hotkey at runtime.
    // The plugin doesn't need a fixed binding at registration time —
    // bindings are registered/unregistered dynamically from the frontend
    // (see `src/lib/platform/global-shortcut.ts` +
    // `src/components/dialogs/QuickCaptureDialog.tsx`).
    // Desktop-only — Android / iOS have no global-shortcut concept, so
    // the plugin is gated behind `#[cfg(desktop)]`.
    #[cfg(desktop)]
    {
        tauri_builder = tauri_builder.plugin(tauri_plugin_global_shortcut::Builder::new().build());
    }

    // Launch-on-login support. Wired up to the Settings →
    // General → "Launch on login" toggle (frontend reads/writes via
    // `@tauri-apps/plugin-autostart`'s `isEnabled` / `enable` /
    // `disable` IPC).  The `MacosLauncher::LaunchAgent` variant tells
    // the plugin to register the autostart entry as a `~/Library/
    // LaunchAgents/<bundle-id>.plist` rather than the legacy AppleScript
    // approach (matches upstream's recommended default).  The
    // `--silent` arg is passed to the relaunched process so future
    // Notifier / sync-daemon code can detect a "started at
    // login" launch and avoid popping the main window to the front.
    // Desktop-only — Android/iOS expose start-at-boot via the OS task
    // model (foreground service / WorkManager / background fetch
    // entitlements), not the autostart plugin.
    #[cfg(desktop)]
    {
        tauri_builder = tauri_builder.plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--silent"]),
        ));
    }

    // Desktop-only auto-update. Minisign signing is wired in
    // `release.yml` (TAURI_SIGNING_PRIVATE_KEY + _PASSWORD secrets);
    // `tauri.conf.json` carries the matching pubkey + the
    // `releases/latest/download/latest.json` endpoint. The frontend
    // boot check (`src/hooks/useUpdateCheck.ts`) consumes this plugin
    // via the `updater:default` capability granted in
    // `capabilities/default.json`. Android updates by installing a
    // newer sideloaded APK, not through Tauri's updater, so
    // gate registration behind `not(mobile)`.
    //
    // A copy a package manager or store installed registers no updater at
    // all (`self_update_disabled`). The check runs at runtime because the
    // snap ships the release `.deb`'s binary unchanged.
    #[cfg(not(mobile))]
    {
        if !self_update_disabled() {
            tauri_builder = tauri_builder.plugin(tauri_plugin_updater::Builder::new().build());
        }
    }
    #[cfg(target_os = "linux")]
    {
        tauri_builder =
            tauri_builder.on_permission_request(|_webview, kind| allow_capture_permission(kind));
    }
    tauri_builder
}

// ---------------------------------------------------------------------------
// Boot-wiring helpers
//
// The Tauri `.setup(|app| { … })` closure was a ~1072-line god-function that
// inlined every boot phase back to back with a hand-threaded, order-fragile
// "clone everything before moving the originals into managed state" block.
//
// These helpers cut the closure at its natural seams WITHOUT changing what
// runs when: the order of every side-effecting step (`app.manage(...)`
// registrations, `spawn_*` task creation, migrations, materializer/sync
// startup) is the order they are called in.
//
// The clone-before-move hazard is collapsed by passing each shared piece
// (all cheap `Arc`-backed clones) explicitly through the helper signatures:
// the wiring helpers receive exactly the clones they need, while the
// originals are moved into managed state by `register_managed_state`. The
// borrow checker enforces the clone-before-move order.
// ---------------------------------------------------------------------------

/// [`setup_app`]'s boot orchestration. The ORDER of every step is load-bearing.
/// Each helper takes the shared pieces it needs as explicit (cheap `Arc`)
/// clones, so the "clone-before-move" discipline is enforced by the borrow
/// checker.
fn boot(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    // Resolve the app data directory through the single
    // `app_paths` seam: normally the OS-standard directory derived
    // from the `tauri.conf.json` identifier, but `AGARIC_DATA_DIR`
    // relocates it and `AGARIC_E2E_SANDBOX` makes that relocation
    // MANDATORY. A sandboxed harness whose override went missing
    // fails here — loudly, in the boot dialog — rather than
    // quietly opening the user's real vault.
    let app_data_dir = crate::app_paths::resolve_app_data_dir(app)?;
    std::fs::create_dir_all(&app_data_dir)?;
    let db_path = app_data_dir.join(db::VAULT_DB_FILE);

    // Tracing-appender setup using the OS-correct
    // `app_data_dir`; keeps the worker guard alive in managed state.
    let started = std::time::Instant::now();
    init_logging(app, &app_data_dir);
    tracing::info!(
        elapsed_ms = started.elapsed().as_millis(),
        "boot: logging initialised"
    );

    // AppImage first-run desktop self-integration (Linux).
    // No-op unless `$APPIMAGE` is set (only inside a running AppImage),
    // so deb/rpm, `cargo tauri dev`, and non-Linux are all excluded.
    #[cfg(target_os = "linux")]
    appimage_integration::integrate_appimage_if_running(&app_data_dir);
    #[cfg(target_os = "linux")]
    appimage_integration::apply_host_decoration_layout_if_running();

    // Install the deep-link router as early as possible
    // so launch-time `agaric://…` URLs are routed once the rest of
    // setup completes.  The frontend `useDeepLinkRouter` hook
    // additionally calls `getCurrent()` on mount to backfill any
    // event the listener missed before it was registered.
    deeplink::register_deeplink_handlers(app.handle());

    // Open the read/write pools and resolve device-id + sync endpoint identity.
    let (pools, device_id, endpoint_secret, restore_given_up) =
        init_persistence(&db_path, &app_data_dir)?;

    // Build the materializer BEFORE recovery so the boot-time
    // op-log replay can drive ApplyOp tasks through the foreground queue.
    let (lifecycle, materializer) = build_materializer(&pools, &app_data_dir);

    // Loro init + rehydrate, crash recovery, and per-space bootstrap
    // (bootstrap_spaces is boot-fatal).
    let report = recover_and_bootstrap(&pools, &device_id, &materializer)?;

    // Surface a degraded boot to the user. When the boot-time
    // op-log replay failed wholesale (`replay_errors` non-empty),
    // the materialized view is behind the canonical `op_log`, and
    // the user must not edit a stale view with zero signal. Store the status in
    // managed state (so a late-mounting frontend can backfill it
    // via `get_recovery_status`), emit a durable `recovery:degraded`
    // event, and log at `error` (not `info`). Boot still continues —
    // the app is usable and the op_log is canonical.
    surface_recovery_status(app, &report, restore_given_up);

    // Best-effort boot maintenance (off-critical-path spawn + the
    // remaining synchronous enqueues + post-draft-recovery refresh).
    spawn_boot_maintenance(&pools, &materializer, &report);

    let settings = manage_settings_state(app, &app_data_dir);
    // The Markdown mirror runs on desktop only. Its first pass is off
    // the critical path, a tick after boot.
    if cfg!(desktop) {
        let ingest = mirror::ingest::Ingest::for_app(
            app.handle().clone(),
            pools.write.clone(),
            materializer.clone(),
        );
        mirror::spawn(
            pools.read.clone(),
            device_id.clone(),
            settings.mirror.clone(),
            ingest,
        );
    }

    // Long-running background tasks: sweepers, maintenance daemon,
    // periodic Loro snapshot.
    spawn_background_tasks(
        app.handle().clone(),
        &db_path,
        &pools,
        &device_id,
        &materializer,
        &lifecycle,
    );

    // Create scheduler wrapped in Arc for sharing with the SyncDaemon
    let scheduler = std::sync::Arc::new(agaric_sync::sync_scheduler::SyncScheduler::new());
    // A local edit asks for a sync round, so it reaches the other
    // device without waiting for the periodic one.
    materializer.on_local_commit({
        let scheduler = std::sync::Arc::clone(&scheduler);
        move || scheduler.notify_local_edit()
    });

    // Gather the cheap `Arc` clones each downstream consumer
    // needs BEFORE the originals are moved into managed state by
    // `register_managed_state`. Passing them through the wiring
    // function signatures is what collapses the old
    // clone-before-move hazard — the borrow checker now enforces
    // that the originals are still live here.
    let daemon_wiring = build_sync_daemon_wiring(
        app,
        &pools,
        &device_id,
        &materializer,
        &scheduler,
        endpoint_secret,
        &lifecycle,
    );

    // Slice 2 — clone the pools + materializer +
    // device_id the MCP RO and RW servers need before the move.
    let mcp_wiring = build_mcp_server_wiring(&pools, &materializer, &device_id, &settings);

    // Move all originals into Tauri managed state + install the
    // window-focus lifecycle listener. Returns the shared sync
    // cancel flag used by the daemon spawned next.
    let cancel_flag =
        register_managed_state(app, pools, device_id, materializer, scheduler, &lifecycle);

    // Sweep orphaned `snapshot-recv-*.tmp` files left in
    // `app_data_dir` by a previous process that died mid-receive
    // (SIGKILL / OOM / power-loss, where the receive path's temp-file
    // guard never ran). That receive path is gone, so no NEW
    // orphan can appear; this sweeps ones an older build left
    // behind, which can be 256 MB each. Safe to delete unconditionally
    // here because it
    // runs BEFORE `wire_sync_daemon` below starts accepting inbound
    // connections, so no snapshot receive can be in flight yet.
    agaric_sync::sync_daemon::sweep_orphaned_snapshot_temps(&app_data_dir);

    // Publish this device's hostname before the daemon
    // spawns, so the first session that reaches `HeadExchange` has
    // a name to advertise and the peer stops rendering this device
    // as a truncated UUID.
    spawn_local_device_name_refresh(daemon_wiring.pool.clone());

    // Install rustls + spawn the SyncDaemon.
    let daemon_wiring = SyncDaemonWiring {
        cancel_flag,
        ..daemon_wiring
    };
    wire_sync_daemon(daemon_wiring);

    // / 4h — MCP read-only + read-write servers.
    wire_mcp_server(app, &app_data_dir, mcp_wiring);

    Ok(())
}

/// The Tauri `setup` hook: run [`boot`] and turn any failure into a native
/// dialog + exit, or on a phone into the text its start screen shows.
fn setup_app(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    // Run the boot orchestration through the fallible `boot`
    // so ANY failure (corrupt SQLite page, failed `sqlx::migrate!` run —
    // e.g. `MigrateError::VersionMissing` after a downgrade — or a failed
    // engine reprojection) surfaces to the user in a native dialog rather
    // than a silent `exit(1)`. We handle the error here (dialog + exit)
    // instead of returning it so the same failure does NOT also bubble to
    // the `.build().unwrap_or_else` handler and pop a second dialog.
    if let Err(e) = boot(app) {
        tracing::error!(error = %e, "fatal error during application setup");
        // A phone has no native dialog, and exiting takes the window with
        // it: the app closed as it opened, with the reason only in logcat.
        // Its web view is already up and its commands already answer, so
        // the window stays, with no vault state, and shows the reason.
        // No host test reaches this arm: `cfg!(mobile)` is false there.
        if cfg!(mobile) {
            keep_boot_failure_for_the_web_view(app, &e);
            return Ok(());
        }
        // A downgrade / failed update, a corrupt vault database,
        // or a failed reprojection reaches here. Show it, then exit.
        show_boot_failure_dialog(app, &e);
        std::process::exit(1);
    }

    #[cfg(target_os = "linux")]
    {
        use tauri::Manager as _;
        enable_mock_capture_devices_under_e2e_sandbox(app);
        if let Some(window) = app.get_webview_window("main") {
            commands::gtk_clipboard::watch_drags(&window);
            linux_fonts::use_gnome_monospace(&window);
        }
    }

    Ok(())
}

/// #2110 M3 — wrap the tauri-specta invoke handler to extract a W3C
/// `traceparent` header (set by the frontend `invoke` shim) and re-parent
/// this request's span onto the frontend trace. Tauri's `tracing` feature
/// makes the async command future run under an `ipc::request::run` span
/// created *here*, synchronously, while `ipc.frontend` is entered — so it
/// (and every command + subsystem `#[instrument]` span beneath it) becomes
/// a child of the frontend interaction. No `traceparent` (the default, and
/// whenever observability is off) ⇒ the inner handler runs unwrapped and
/// the command starts a fresh root trace, exactly as before.
fn build_invoke_handler<R: tauri::Runtime>(
    builder: &tauri_specta::Builder<R>,
) -> impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static {
    let specta_invoke_handler = builder.invoke_handler();
    // `read_attachment` returns a raw-byte `tauri::ipc::Response`
    // (see its doc comment) which cannot be a tauri-specta command, so it
    // lives on its own generated handler and is routed here by command
    // name. Every other command flows through the tauri-specta handler.
    let raw_bytes_invoke_handler: Box<dyn Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync> =
        Box::new(tauri::generate_handler![
            crate::commands::attachments::read_attachment
        ]);
    move |invoke| {
        use tracing_opentelemetry::OpenTelemetrySpanExt as _;
        // Time each IPC command dispatch and record it to the
        // `agaric.ipc.duration` histogram, attributed by the command
        // NAME (an opaque compile-time identifier, never user data).
        //
        // Gate the timing on the process-global IPC-metrics flag
        // (set in `agaric_observability::init` only when the meter is
        // installed). When observability is OFF (the default) this skips
        // BOTH per-invoke `String` allocations — the command-name clone
        // here and the `KeyValue` inside `record_ipc_duration` — so the
        // wrapper costs one relaxed atomic load on the hot path. When on,
        // the command name is captured BEFORE dispatch (which consumes
        // `invoke`). The trace re-parenting below is independent of this
        // gate and still runs whenever a `traceparent` is present.
        let ipc_timing = agaric_observability::ipc_metrics_enabled().then(|| {
            (
                invoke.message.command().to_owned(),
                std::time::Instant::now(),
            )
        });
        // Route raw-byte commands to their dedicated handler; the command
        // name is an opaque compile-time identifier (never user data).
        let is_raw_bytes = invoke.message.command() == "read_attachment";
        let dispatch = |invoke| {
            if is_raw_bytes {
                raw_bytes_invoke_handler(invoke)
            } else {
                specta_invoke_handler(invoke)
            }
        };
        let response = match agaric_observability::extract_trace_context(invoke.message.headers()) {
            Some(parent_cx) => {
                let span = tracing::info_span!("ipc.frontend");
                let _ = span.set_parent(parent_cx);
                let _enter = span.enter();
                dispatch(invoke)
            }
            None => dispatch(invoke),
        };
        if let Some((cmd, started)) = ipc_timing {
            agaric_observability::record_ipc_duration(
                started.elapsed().as_secs_f64() * 1000.0,
                &cmd,
            );
        }
        response
    }
}

// The src-tauri/fuzz crate compiles this lib as a path dependency under
// `--cfg fuzzing` to reach the byte-level parsers
// (`deeplink::parse_deep_link`). `run()` is the tauri app entry; its
// `generate_context!` ACL codegen is both irrelevant to fuzzing pure parsers and
// fragile under the nightly + sanitizer fuzz build, so exclude the whole GUI
// builder from the fuzz build. Only `main.rs` (not compiled by the fuzz crate's
// path dependency) calls `run()`.
#[cfg(not(fuzzing))]
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    use boot_failure::install_panic_hook;
    use db::WritePool;
    use tauri_specta::Builder;

    #[cfg(target_os = "linux")]
    skip_library_teardown::skip_library_teardown();

    // In a snap, before anything opens a window, the database or a
    // socket: become the one instance or hand this launch to it and exit.
    #[cfg(target_os = "linux")]
    let snap_instance = snap_single_instance::claim_or_hand_off();
    #[cfg(target_os = "linux")]
    let single_instance_plugin = snap_instance.is_none();
    #[cfg(not(target_os = "linux"))]
    let single_instance_plugin = true;

    #[cfg(target_os = "linux")]
    disable_webkit_dmabuf_if_unset();

    // Tracing-appender setup lives in the Tauri `setup()` hook so it can use
    // `app.path().app_data_dir()`. The panic hook is installed here early —
    // it uses the global tracing subscriber and is a no-op until the
    // subscriber is installed in `setup()`.
    install_panic_hook();

    // The command list lives in the `agaric_commands!` macro in
    // `command_list.rs`. Edit that macro to add or remove a command.
    let builder = Builder::<tauri::Wry>::new().commands(agaric_commands!());

    build_tauri_builder(single_instance_plugin)
        .setup(move |app| {
            #[cfg(target_os = "linux")]
            let snap_listener = snap_instance.map(|(lock, listener)| {
                snap_single_instance::hold_until_exit(app.handle(), lock);
                listener
            });
            setup_app(app)?;
            // After `setup_app`, so the hand-off thread logs to the log file.
            // A launch that arrives sooner waits in the socket's backlog.
            #[cfg(target_os = "linux")]
            if let Some(listener) = snap_listener {
                let handle = app.handle().clone();
                snap_single_instance::serve(listener, move |handoff| {
                    focus_and_forward_launch(&handle, handoff.args);
                });
            }
            Ok(())
        })
        .invoke_handler(build_invoke_handler(&builder))
        .build(tauri::generate_context!())
        .unwrap_or_else(|e| {
            tracing::error!(error = %e, "failed to build Tauri application");
            // Surface the failure in a native dialog instead of exiting
            // with no visible window. Setup-closure failures exit inside the
            // `setup` handler (see its own dialog above), so reaching here means
            // a Tauri-internal build failure.
            show_fatal_error_dialog(
                "Agaric failed to start",
                &format!(
                    "Agaric could not start and had to close.\n\n{e}\n\n\
                     This can happen after a failed or downgraded update, where an \
                     older version cannot open a vault upgraded by a newer one. \
                     Your data has not been modified.\n\n\
                     Details are in the log files under your app data directory \
                     (the \"logs\" folder, agaric.log)."
                ),
            );
            std::process::exit(1);
        })
        .run(|app_handle, event| {
            // A session shorter than the periodic tick still compacts when
            // due and moves the apply cursor. Every engine write is
            // durable without it.
            if let tauri::RunEvent::Exit = event {
                use tauri::Manager;
                if let (Some(materializer), Some(pool)) = (
                    app_handle.try_state::<materializer::Materializer>(),
                    app_handle.try_state::<WritePool>(),
                ) {
                    let (materializer, pool) = (materializer.inner().clone(), pool.0.clone());
                    let check = async move {
                        agaric_engine::loro::snapshot::compact_when_due(&pool, &materializer).await
                    };
                    if let Some(saved) = block_on_at_most(EXIT_COMPACTION_WAIT, check) {
                        tracing::info!(saved, "loro: compaction check on exit");
                    } else {
                        tracing::warn!("loro: compaction check on exit did not end");
                    }
                }
            }
        });
}

/// Room for a snapshot pass of a large vault (`durability_cost_tests` times
/// one), and short enough that a quit with every worker held still ends.
const EXIT_COMPACTION_WAIT: std::time::Duration = std::time::Duration::from_secs(5);

/// The output of `future`, or `None` when it takes longer than `limit`.
///
/// For the main thread at quit. A page still starting has `listen` calls that
/// hold every worker until the main thread runs their script
/// ([`main_thread`]), which it no longer does: work that needs a worker never
/// ends, nor does the runtime's own timer fire.
fn block_on_at_most<F>(limit: std::time::Duration, future: F) -> Option<F::Output>
where
    F: Future + Send + 'static,
    F::Output: Send + 'static,
{
    let (done, output) = std::sync::mpsc::channel();
    std::thread::spawn(move || done.send(tauri::async_runtime::block_on(future)));
    output.recv_timeout(limit).ok()
}

/// This test binary again, running only `test`, with `marker` set for the test to know it by.
#[cfg(all(test, target_os = "linux"))]
pub(crate) fn test_in_a_child(test: &str, marker: &str) -> std::process::Command {
    let mut child = std::process::Command::new(std::env::current_exe().unwrap());
    child.args(["--exact", test]).env(marker, "1");
    child
}

#[cfg(test)]
mod block_on_at_most_tests {
    use super::block_on_at_most;
    use std::time::Duration;

    #[test]
    fn gives_the_output_and_leaves_what_does_not_end() {
        assert_eq!(block_on_at_most(Duration::MAX, async { 7 }), Some(7));
        assert_eq!(
            block_on_at_most(Duration::from_millis(10), std::future::pending::<i32>()),
            None
        );
    }
}

#[cfg(all(test, target_os = "linux"))]
mod capture_permission_tests {
    use super::allow_capture_permission;
    use tauri::webview::{PermissionKind, PermissionResponse};

    /// The only check of the grant: under WebDriver, WebKit answers
    /// `getUserMedia` itself, so no e2e-tauri spec reaches this handler.
    #[test]
    fn grants_the_camera_and_microphone_and_defers_every_other_request() {
        for kind in [PermissionKind::Camera, PermissionKind::Microphone] {
            assert_eq!(
                allow_capture_permission(kind),
                PermissionResponse::Allow,
                "{kind:?}"
            );
        }
        for kind in [
            PermissionKind::DisplayCapture,
            PermissionKind::Geolocation,
            PermissionKind::Notifications,
        ] {
            assert_eq!(
                allow_capture_permission(kind),
                PermissionResponse::Default,
                "{kind:?}"
            );
        }
    }
}

#[cfg(test)]
mod self_update_tests {
    use super::{is_agaric_snap, is_google_play_installer, is_windows_apps_path};
    use std::ffi::OsStr;

    #[test]
    fn a_google_play_install_disables_self_update() {
        assert!(is_google_play_installer(Some("com.android.vending")));
    }

    #[test]
    fn a_sideloaded_or_other_store_install_keeps_self_update() {
        // `adb install` records no installer; the system package installer
        // is what a downloaded APK goes through.
        assert!(!is_google_play_installer(None));
        assert!(!is_google_play_installer(Some(
            "com.google.android.packageinstaller"
        )));
        assert!(!is_google_play_installer(Some("org.fdroid.fdroid")));
    }

    #[test]
    fn the_agaric_snap_disables_self_update() {
        assert!(is_agaric_snap(Some(OsStr::new("agaric"))));
    }

    #[test]
    fn a_copy_started_from_another_snap_keeps_self_update() {
        assert!(!is_agaric_snap(Some(OsStr::new("code"))));
        assert!(!is_agaric_snap(None));
    }

    #[test]
    fn a_microsoft_store_install_path_disables_self_update() {
        assert!(is_windows_apps_path(
            r"C:\Program Files\WindowsApps\Agaric_1.0.0.0_x64__8wekyb3d8bbwe\agaric.exe"
        ));
    }

    #[test]
    fn the_windows_apps_component_matches_in_any_case() {
        assert!(is_windows_apps_path(
            r"c:\program files\WINDOWSAPPS\Agaric_1.0.0.0_x64__8wekyb3d8bbwe\agaric.exe"
        ));
    }

    #[test]
    fn an_installer_path_keeps_self_update() {
        assert!(!is_windows_apps_path(r"C:\Program Files\Agaric\agaric.exe"));
        assert!(!is_windows_apps_path(
            r"C:\Users\me\AppData\Local\Agaric\agaric.exe"
        ));
    }

    #[test]
    fn windows_apps_inside_a_longer_name_keeps_self_update() {
        assert!(!is_windows_apps_path(
            r"C:\Users\me\MyWindowsApps\Agaric\agaric.exe"
        ));
        assert!(!is_windows_apps_path(
            r"D:\WindowsAppsBackup\Agaric\agaric.exe"
        ));
    }
}
