//! The managed state the commands read, and the sync daemon and MCP server
//! started over it.

use std::sync::Arc;
use std::sync::atomic::AtomicBool;

use crate::{commands, db, materializer, mcp, mirror, spaces, sync_event_sinks};

/// Shared cancel flag for sync — registered in managed state before
/// the `SyncDaemon` spawns so `cancel_sync` can access it even if the
/// daemon hasn't started yet.
pub struct SyncCancelFlag(pub Arc<AtomicBool>);

// The per-sweeper shutdown flags are not in managed state: nothing stops
// them, and `RunEvent::Exit` only persists snapshots. The background tasks
// receive an `Arc<AtomicBool>` flag (always observed `false`);
// crash-safety-by-design (each tick is its own transaction) is what makes an
// abrupt exit correct, not a shutdown signal. An exit-time purge is
// deliberately out of scope (it risks the single-transaction invariant).

/// Boot-phase 12 — move every still-owned shared piece into Tauri managed
/// state and install the window-focus → lifecycle listener.
///
/// This consumes `pools`, `device_id`, `materializer`, and
/// `scheduler` by value: it is the single point where the originals are
/// moved, which is why every prior phase took them by reference (cloning the
/// cheap `Arc`s it needed). The returned `cancel_flag` is shared with the
/// `SyncDaemon` spawned immediately afterwards.
pub(crate) fn register_managed_state<R: tauri::Runtime>(
    app: &tauri::App<R>,
    pools: db::DbPools,
    device_id: String,
    materializer: materializer::Materializer,
    scheduler: Arc<agaric_sync::sync_scheduler::SyncScheduler>,
    lifecycle: &agaric_sync::foreground::LifecycleHooks,
) -> Arc<AtomicBool> {
    use agaric_sync::device::DeviceId;
    use db::{ReadPool, WriteCtx, WritePool};
    use tauri::Manager;

    // Assemble the bundled write-path context BEFORE the originals
    // are moved into the standalone managed states. Every field is a cheap
    // `Arc`-backed clone (`SqlitePool`, `Materializer`) or a small `String`
    // clone (`DeviceId`), so `WriteCtx` and the standalone `WritePool` /
    // `DeviceId` / `Materializer` states share the same underlying handles.
    // The standalone states are kept for the read-only / partial-triple
    // consumers (`get_device_id`, `sync_cmds`, `link_metadata`, …).
    let device_id = DeviceId::new(device_id);
    let write_ctx = WriteCtx::new(pools.write.clone(), device_id.clone(), materializer.clone());
    #[cfg(mobile)]
    let (pool_for_suspend, materializer_for_suspend) = (pools.write.clone(), materializer.clone());

    // Store all in Tauri managed state
    app.manage(WritePool(pools.write));
    app.manage(ReadPool(pools.read));
    app.manage(write_ctx);
    // -A — extension-state guard registry for
    // in-flight search IPCs. See `cancellation.rs`.
    app.manage(agaric_store::cancellation::CancellationRegistry::new());
    app.manage(device_id);
    app.manage(materializer);
    app.manage(commands::pages::StagedVaultBytes::default());

    // Sync state
    app.manage(commands::PairingState(std::sync::Mutex::new(None)));
    app.manage(scheduler);

    // Sync cancel flag — registered before daemon spawns so
    // cancel_sync can always resolve managed state.
    let cancel_flag = Arc::new(AtomicBool::new(false));
    app.manage(SyncCancelFlag(cancel_flag.clone()));

    // Install a window-event listener that flips `is_foreground` on
    // genuine background transitions.
    //
    // `WindowEvent::Focused(false)` fires both on mere focus-loss
    // (the app is still on-screen — another window is on top) and as a
    // side effect of a real minimize/hide. We must NOT treat plain
    // focus-loss as backgrounded, or maintenance jobs gated on
    // `!is_foreground` would fire while the user is still looking at the
    // window. So on focus-loss
    // we query the window (`is_visible()` / `is_minimized()`) and let
    // the pure `agaric_sync::foreground::derive_app_state` decide the regime. The
    // mobile-only `Suspended` / `Resumed` events are unambiguous OS
    // background/foreground transitions and are mapped directly.
    match app.get_webview_window("main") {
        Some(window) => {
            let lifecycle_for_listener = lifecycle.clone();
            let window_for_query = window.clone();
            window.on_window_event(move |event| match event {
                tauri::WindowEvent::Focused(focused) => {
                    // Query live window state so a minimize/hide that
                    // arrives as `Focused(false)` is distinguished from a
                    // mere focus change. `is_visible` / `is_minimized`
                    // can fail on some platforms; default to the
                    // focus-implies-foreground reading on error.
                    //
                    // On Linux/GTK the `focus-out` and
                    // `window-state-event` (ICONIFIED) signals have no
                    // guaranteed relative order, so a minimize MAY briefly
                    // read `minimized=false` here and be classified as
                    // foreground. This is benign and self-correcting: the
                    // only effect is that backgrounded-only maintenance does
                    // not engage for that transient window (the conservative
                    // direction — we never falsely background while the user
                    // is looking), and the next window event reclassifies.
                    // Mobile backgrounding does not rely on this path — it
                    // uses the unambiguous `Suspended` event below.
                    let visible = window_for_query.is_visible().unwrap_or(true);
                    let minimized = window_for_query.is_minimized().unwrap_or(false);
                    let state = agaric_sync::foreground::derive_app_state(
                        agaric_sync::foreground::WindowStateFlags {
                            focused: *focused,
                            visible,
                            minimized,
                            os_suspended: false,
                        },
                    );
                    tracing::info!(
                        focused = *focused,
                        visible,
                        minimized,
                        ?state,
                        "window focus changed — derived app lifecycle state"
                    );
                    lifecycle_for_listener.apply_state(state);
                }
                #[cfg(mobile)]
                tauri::WindowEvent::Suspended => on_app_suspended(
                    &lifecycle_for_listener,
                    pool_for_suspend.clone(),
                    materializer_for_suspend.clone(),
                ),
                #[cfg(mobile)]
                tauri::WindowEvent::Resumed => {
                    tracing::info!("app resumed by OS — foregrounding");
                    #[cfg(target_os = "android")]
                    agaric_sync::sync_daemon::app_resumed();
                    lifecycle_for_listener.mark_foreground();
                }
                _ => {}
            });
        }
        _ => {
            tracing::warn!(
                "main webview window not available at setup; app-lifecycle hooks inactive"
            );
        }
    }

    cancel_flag
}

/// A mobile OS moved the app to the background, and may freeze or kill it
/// without another word.
#[cfg(mobile)]
fn on_app_suspended(
    lifecycle: &agaric_sync::foreground::LifecycleHooks,
    pool: sqlx::SqlitePool,
    materializer: materializer::Materializer,
) {
    tracing::info!("app suspended by OS — backgrounding");
    lifecycle.mark_backgrounded();
    // Here and not on the daemon's tick: Android freezes a suspended process
    // before the tick comes round.
    #[cfg(target_os = "android")]
    agaric_sync::sync_daemon::app_suspended();
    drop(spawn_save_on_suspend(pool, materializer));
}

/// A mobile OS freezes a suspended app, often before the periodic tick, so
/// suspend compacts when due and moves the apply cursor. Every
/// engine write is durable without it.
#[cfg(any(mobile, test))]
fn spawn_save_on_suspend(
    pool: sqlx::SqlitePool,
    materializer: materializer::Materializer,
) -> tauri::async_runtime::JoinHandle<()> {
    tauri::async_runtime::spawn(async move {
        let saved = agaric_engine::loro::snapshot::compact_when_due(&pool, &materializer).await;
        tracing::info!(saved, "loro: compaction check on suspend");
    })
}

/// Inputs the [`SyncDaemon`](agaric_sync::sync_daemon::SyncDaemon) needs, gathered into a
/// struct so [`wire_sync_daemon`] stays under the `too_many_arguments` ceiling.
///
/// Every field is a cheap `Arc`-backed clone taken from the still-live
/// originals BEFORE they are moved into managed state — the struct makes that
/// clone-before-move contract explicit instead of a loose run of `let … =
/// x.clone();` lines preceding a block of `app.manage(...)` calls.
pub(crate) struct SyncDaemonWiring {
    pub(crate) pool: sqlx::SqlitePool,
    pub(crate) device_id: String,
    pub(crate) materializer: materializer::Materializer,
    pub(crate) scheduler: Arc<agaric_sync::sync_scheduler::SyncScheduler>,
    pub(crate) endpoint_secret: agaric_sync::transport::SecretKey,
    pub(crate) sink: Arc<dyn agaric_sync::sync_events::SyncEventSink>,
    pub(crate) app_handle: tauri::AppHandle,
    pub(crate) lifecycle: agaric_sync::foreground::LifecycleHooks,
    pub(crate) cancel_flag: Arc<AtomicBool>,
}

/// Hostnames that every device reports, and so identify none of them (#4298
/// review).
///
/// Compared against the hostname case-folded and with a trailing
/// `.localdomain` removed, so `LOCALHOST` and `localhost.localdomain` are the
/// same non-name as `localhost`.
///
/// - `localhost` is what **stock Android** reports. Verified by booting the
///   `android-34` emulator system image: `uname -a` reads
///   `Linux localhost 6.1.23-android14-4-…`, and `uname -n` is exactly the
///   value `tauri_plugin_os::hostname()` returns — it calls
///   `gethostname::gethostname()`, which on every unix is
///   `rustix::system::uname().nodename()`. Android's user-facing device name
///   lives in `Settings.Global.device_name` instead, which this API cannot
///   reach. `localhost` is also the stock value on a Linux box whose hostname
///   was never set.
/// - `(none)` is the Linux kernel's own compiled-in default and what stands on
///   any boot where userspace never overwrites it. The Android 14 GKI kernel
///   shipped in that image is built with `CONFIG_DEFAULT_HOSTNAME="(none)"`
///   (read from the kernel's embedded `IKCFG_ST` config blob).
const NON_IDENTIFYING_HOSTNAMES: [&str; 2] = ["localhost", "(none)"];

/// The OS hostname, if it actually names *this particular* device.
///
/// # Why a non-name must become *no* name rather than a name
///
/// `device_name` is a display precedence — the user's override, then the name
/// the peer advertised, then the peer's truncated id — and each level only
/// gets its turn when the one above it is absent. A hostname that every device
/// shares is therefore worse than none: it occupies the middle level on every
/// Android peer at once, so a device list holding two phones renders two rows
/// both reading `localhost`, where before #4298 it rendered two distinct hex
/// ids. Returning `None` here keeps the truncated id — the one field on the
/// row that is unique per device — as what the user reads, which is exactly
/// what the user would see without a name, so the feature can only ever add information.
///
/// Filtering at the boot refresh rather than at the display keeps the useless
/// value out of the system entirely: it is never stored in `app_settings`,
/// never put on the wire, and never persisted into a peer's
/// `remote_device_name` on the far side — so no consumer, present or future,
/// has to know about it, and no peer is left holding a stale `localhost` that
/// a later fix would have to go back and clear.
///
/// The comparison is ASCII-case-insensitive because hostnames are
/// (RFC 1035 §2.3.3), and it strips one trailing `.localdomain` because that
/// is the suffix AOSP's historical `hostname localhost` / `domainname
/// localdomain` pairing produces and the stock value on several Linux
/// distributions. The suffix is stripped for the *comparison only* — a real
/// host that genuinely lives in that domain (`pixel-8.localdomain`) is
/// returned verbatim, because the part before the dot does name a device.
fn identifying_hostname(hostname: &str) -> Option<&str> {
    let trimmed = hostname.trim();
    if trimmed.is_empty() {
        return None;
    }
    let folded = trimmed.to_ascii_lowercase();
    let bare = folded
        .strip_suffix(".localdomain")
        .unwrap_or(folded.as_str());
    if NON_IDENTIFYING_HOSTNAMES.contains(&bare) {
        return None;
    }
    Some(trimmed)
}

/// Publish this device's own name — its OS hostname — into `app_settings`, so
/// the sync layer can advertise it to peers in `HeadExchange`.
///
/// # Why the app crate writes it and the sync crate reads it back off the pool
///
/// `tauri_plugin_os::hostname()` is the only cross-platform hostname source
/// this app has, and it lives behind a Tauri plugin. `agaric-sync` must not
/// gain a `tauri` dependency for one string, so the value travels through the
/// database the two already share — the same seam the pending-pairing marker
/// uses (`peer_refs::set_local_device_name` / `get_local_device_name`).
///
/// # Why every boot, and why best-effort
///
/// A hostname is user-editable and does change; pinning it at first run would
/// leave every renamed device advertising a stale name with nothing to ever
/// correct it. Re-reading it each launch costs one UPSERT and makes a rename
/// propagate on the next sync.
///
/// It is spawned rather than awaited, and swallows its failure: the name is a
/// display nicety, not a precondition for syncing. Losing the race with the
/// first outbound session — the daemon spawns immediately after this — costs
/// that one session's advertisement, and the peer keeps whatever name it
/// already had until the next dial. Blocking boot on it would be the wrong
/// trade in the other direction.
///
/// # Why a hostname can be rejected outright
///
/// A hostname that names no particular device — empty, or one of
/// [`NON_IDENTIFYING_HOSTNAMES`] — is written as nothing at all, and
/// [`identifying_hostname`] is what decides. Stock Android reports `localhost`
/// for every device, so storing it would make this feature *remove*
/// information from a device list holding two phones rather than add it. With
/// nothing stored, `get_local_device_name` returns `None`, no name reaches the
/// wire, and every consumer falls through to the peer's truncated id — the
/// behaviour that shipped before #4298.
pub(crate) fn spawn_local_device_name_refresh(pool: sqlx::SqlitePool) {
    tauri::async_runtime::spawn(async move {
        let raw = tauri_plugin_os::hostname();
        let Some(hostname) = identifying_hostname(&raw) else {
            tracing::debug!(
                "the OS reported no device-identifying hostname; advertising no device name (#4298)"
            );
            return;
        };
        match agaric_store::peer_refs::set_local_device_name(&pool, hostname).await {
            Ok(()) => tracing::debug!(
                // A hostname frequently embeds a real name (a person's given
                // name, a work laptop's asset tag); this codebase otherwise
                // logs discriminants and ids, not payloads, so log the
                // length only — enough to tell whether an unusually
                // long/short name is being clamped downstream, without
                // writing the name itself into the log.
                device_name_len = hostname.chars().count(),
                "published this device's own name for peers to display (#4298)"
            ),
            Err(e) => tracing::warn!(
                error = %e,
                "could not publish this device's own name; peers will keep rendering \
                 this device by whatever name they already have (#4298)"
            ),
        }
    });
}

/// The hooks the sync daemon gates its periodic round on. A computer syncs
/// while the window is hidden or minimised, as *Keep running* promises; a phone
/// stops in the background, where its connections die.
fn sync_daemon_lifecycle(
    app: agaric_sync::foreground::LifecycleHooks,
) -> agaric_sync::foreground::LifecycleHooks {
    if cfg!(desktop) {
        app.never_backgrounded()
    } else {
        app
    }
}

/// Boot-phase 13 — install the rustls CryptoProvider and spawn the
/// [`SyncDaemon`](agaric_sync::sync_daemon::SyncDaemon).
///
/// `start_if_peers_exist` keeps the daemon dormant until a device is
/// Paired; lifecycle threading short-circuits the resync tick while
/// a phone has the app in the background.
pub(crate) fn wire_sync_daemon(w: SyncDaemonWiring) {
    use tauri::Manager;

    // Install rustls CryptoProvider before any TLS usage (#sync)
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();

    // Spawn SyncDaemon
    //
    // Use `start_if_peers_exist` so the daemon enters
    // dormant mode when no peers are paired. mDNS announce/browse
    // and the QUIC endpoint are deferred until the user pairs a
    // device. The dormant waiter wakes on `scheduler.notify_change`
    // (called by `confirm_pairing`) and on a periodic poll.
    //
    // `_with_lifecycle` threads the foreground flag +
    // wake notify into the daemon loop so its periodic resync
    // tick short-circuits while a phone has the app in the background.
    tauri::async_runtime::spawn(async move {
        // Read once, here, so the setting takes effect at the next app
        // launch — the endpoint binds exactly once per daemon. A read failure
        // keeps the LAN-only default rather than stopping sync.
        let internet_relay = match commands::get_sync_relay_settings_inner(&w.pool).await {
            Ok(settings) => settings.enabled,
            Err(e) => {
                tracing::warn!(error = %e, "reading the sync relay setting failed; staying LAN-only");
                false
            }
        };
        match agaric_sync::sync_daemon::SyncDaemon::start_if_peers_exist_with_lifecycle(
            agaric_sync::sync_daemon::SyncDaemonContext {
                pool: w.pool,
                device_id: w.device_id,
                // Erase the concrete coordinator
                // to `Arc<dyn ApplyHost>` at the app→sync boundary so the daemon
                // context never names `Materializer`.
                materializer: Arc::new(w.materializer),
                scheduler: w.scheduler,
                endpoint_secret: w.endpoint_secret,
                event_sink: w.sink,
                cancel: w.cancel_flag,
                lifecycle: sync_daemon_lifecycle(w.lifecycle),
                internet_relay,
            },
        )
        .await
        {
            Ok(daemon) => {
                tracing::info!("SyncDaemon started successfully");
                w.app_handle.manage(daemon);
            }
            Err(e) => tracing::error!(error = %e, "Failed to start SyncDaemon"),
        }
    });
}

/// The pools, materializer and device_id clones the MCP server needs,
/// gathered into a struct so [`wire_mcp_server`] stays under the
/// `too_many_arguments` ceiling. Reads use the reader pool; writes, and
/// `journal_for_date`'s create, use the writer pool. Every field is a cheap
/// `Arc`-backed clone taken before the originals move into managed state.
pub(crate) struct McpServerWiring {
    read_pool: sqlx::SqlitePool,
    write_pool: sqlx::SqlitePool,
    materializer: materializer::Materializer,
    device_id: String,
    lifecycle: Arc<mcp::McpLifecycle>,
    activity_ring: mcp::activity::McpActivityRing,
}

/// The managed state the Settings panels read beside the daemons'.
/// [`manage_settings_state`] hands back the pieces boot's daemons share.
pub(crate) struct SettingsState {
    mcp_lifecycle: Arc<mcp::McpLifecycle>,
    mcp_activity_ring: mcp::activity::McpActivityRing,
    pub(crate) mirror: mirror::MirrorState,
}

/// Manage the Settings panels' state, for boot and `HeadlessApp` alike, so a
/// state boot gains is one the headless bridge manages too.
///
/// - `McpLifecycle`: `get_mcp_status`, `mcp_disconnect_all` and
///   `mcp_set_enabled` observe its connection counter and fire its
///   disconnect signal.
/// - `McpToggleGate` serialises rapid `mcp_set_enabled` toggles so the marker
///   write and the spawn cannot interleave.
/// - `McpActivityRing`: one ring, so `get_mcp_recent_activity` reads
///   what the serve task writes, kept across enable/disable cycles.
/// - `MirrorState`: the Markdown mirror's commands.
/// - `MdnsStatusState` and `BindExposureStatusState`: managed
///   before the sync daemon spawns, or its first emission lands nowhere and
///   `get_mdns_status` / `get_bind_exposure_status` report a clean device
///   that isn't.
pub(crate) fn manage_settings_state<R: tauri::Runtime>(
    app: &tauri::App<R>,
    app_data_dir: &std::path::Path,
) -> SettingsState {
    use tauri::Manager;

    let state = SettingsState {
        mcp_lifecycle: Arc::new(mcp::McpLifecycle::new()),
        mcp_activity_ring: mcp::activity::McpActivityRing::new(),
        mirror: mirror::MirrorState::new(app_data_dir.to_path_buf()),
    };
    app.manage(state.mcp_lifecycle.clone());
    app.manage(commands::McpToggleGate::new());
    app.manage(state.mcp_activity_ring.clone());
    app.manage(state.mirror.clone());
    app.manage(agaric_sync::sync_events::MdnsStatusState(
        std::sync::Mutex::default(),
    ));
    app.manage(agaric_sync::sync_events::BindExposureStatusState(
        std::sync::Mutex::default(),
    ));
    state
}

/// Boot-phase 14 — spawn the MCP server over the lifecycle and activity ring
/// [`manage_settings_state`] manages.
///
/// The server is opt-in via its marker file; absent the marker the spawn
/// helper logs and returns immediately.
pub(crate) fn wire_mcp_server<R: tauri::Runtime>(
    app: &tauri::App<R>,
    app_data_dir: &std::path::Path,
    w: McpServerWiring,
) {
    // Access that was on under either legacy socket stays on.
    if let Err(e) = mcp::adopt_legacy_markers(app_data_dir) {
        tracing::error!(target: "mcp", error = %e, "could not adopt the legacy MCP markers");
    }
    // When the marker is absent, `spawn_mcp_task` logs and returns
    // immediately. When present, it binds the default socket and spawns the
    // serve loop. A second Agaric instance detects the existing socket and
    // logs a warning without crashing.
    mcp::spawn_mcp_task(
        app_data_dir,
        app.handle().clone(),
        w.read_pool,
        w.write_pool,
        w.materializer,
        w.device_id,
        w.activity_ring.0.clone(),
        Some((*w.lifecycle).clone()),
    );
}

/// [`crate::boot`]'s `SyncDaemonWiring`, assembled from clones while the originals
/// are still live. `cancel_flag` is a placeholder that `boot` replaces with the
/// one `register_managed_state` allocates, so the daemon and `cancel_sync`
/// share the same flag.
pub(crate) fn build_sync_daemon_wiring(
    app: &tauri::App,
    pools: &db::DbPools,
    device_id: &str,
    materializer: &materializer::Materializer,
    scheduler: &Arc<agaric_sync::sync_scheduler::SyncScheduler>,
    endpoint_secret: agaric_sync::transport::SecretKey,
    lifecycle: &agaric_sync::foreground::LifecycleHooks,
) -> SyncDaemonWiring {
    SyncDaemonWiring {
        pool: pools.write.clone(),
        device_id: device_id.to_owned(),
        materializer: materializer.clone(),
        scheduler: Arc::clone(scheduler),
        endpoint_secret,
        // Place a synced-in space-less block when the
        // session completes, not at the next boot.
        sink: std::sync::Arc::new(spaces::SpacePlacementSink::new(
            std::sync::Arc::new(sync_event_sinks::TauriEventSink(app.handle().clone())),
            pools.write.clone(),
            pools.read.clone(),
            device_id.to_owned(),
            materializer.clone(),
            std::sync::Arc::new(mcp::view_notify::TauriViewChangeEmitter::new(
                app.handle().clone(),
            )),
        )),
        app_handle: app.handle().clone(),
        lifecycle: lifecycle.clone(),
        // `cancel_flag` is filled in below from the value
        // `register_managed_state` allocates + registers, so the
        // daemon and `cancel_sync` share the same flag.
        cancel_flag: Arc::new(AtomicBool::new(false)),
    }
}

/// [`crate::boot`]'s `McpServerWiring`: the pools, materializer and device-id clones
/// the MCP server needs, taken before the originals move.
pub(crate) fn build_mcp_server_wiring(
    pools: &db::DbPools,
    materializer: &materializer::Materializer,
    device_id: &str,
    settings: &SettingsState,
) -> McpServerWiring {
    McpServerWiring {
        read_pool: pools.read.clone(),
        write_pool: pools.write.clone(),
        materializer: materializer.clone(),
        device_id: device_id.to_owned(),
        lifecycle: settings.mcp_lifecycle.clone(),
        activity_ring: settings.mcp_activity_ring.clone(),
    }
}

#[cfg(test)]
mod local_device_name_tests {
    use super::identifying_hostname;

    /// The motivating device for #4298 is a Pixel 8, and stock Android never
    /// gives the kernel a hostname that names the phone.
    ///
    /// Established by booting the `android-34` emulator system image and
    /// reading the value the plugin's source path actually returns:
    /// `tauri_plugin_os::hostname()` → `gethostname::gethostname()` →
    /// `rustix::system::uname().nodename()`, i.e. the UTS nodename that
    /// `uname -n` prints. On that image `uname -a` reads
    /// `Linux localhost 6.1.23-android14-4-…`. The Android device name a user
    /// would recognise lives in `Settings.Global.device_name`
    /// (`sdk_gphone64_x86_64` there) and is not the nodename.
    ///
    /// So every Android peer would advertise the identical string
    /// `"localhost"`. Advertising nothing instead lets each of them fall back
    /// to its own truncated id, which is the one thing on the row that is
    /// distinct per device.
    #[test]
    fn android_localhost_hostname_advertises_no_device_name_4298() {
        assert_eq!(
            identifying_hostname("localhost"),
            None,
            "`localhost` is what stock Android reports for EVERY device;              advertising it would make two Android peers render as two              identical rows"
        );
    }

    /// The same non-name in the spellings the OS actually produces.
    ///
    /// `(none)` is the Linux kernel's own default — the Android 14 GKI kernel
    /// in the `android-34` image is built with
    /// `CONFIG_DEFAULT_HOSTNAME="(none)"` (read out of the kernel's embedded
    /// `IKCFG_ST` config blob), which is the value left standing on any boot
    /// where userspace does not overwrite it.
    ///
    /// `.localdomain` is the historical AOSP pairing (`hostname localhost` +
    /// `domainname localdomain`) and the stock value on more than one Linux
    /// distribution.
    #[test]
    fn non_identifying_hostname_variants_advertise_nothing_4298() {
        for raw in [
            "",
            "   ",
            "\t\n",
            "LOCALHOST",
            "LocalHost",
            "localhost.localdomain",
            "LocalHost.LocalDomain",
            "  localhost  ",
            "(none)",
            "(NONE)",
        ] {
            assert_eq!(
                identifying_hostname(raw),
                None,
                "{raw:?} names no particular device and must not be advertised"
            );
        }
    }

    /// The other half of the contract: a hostname that DOES name a device is
    /// still advertised, or #4298 would have shipped a feature that never
    /// fires.
    #[test]
    fn a_real_hostname_is_still_advertised_4298() {
        assert_eq!(
            identifying_hostname("javier-thinkpad"),
            Some("javier-thinkpad")
        );
        assert_eq!(identifying_hostname("  Pixel 8  "), Some("Pixel 8"));
        assert_eq!(
            identifying_hostname("MacBook-Pro.local"),
            Some("MacBook-Pro.local")
        );
    }

    /// `.localdomain` is stripped only to *recognise* a non-name; it must not
    /// swallow a real host that happens to sit in that domain, and a name that
    /// merely contains the substring is untouched.
    #[test]
    fn localdomain_suffix_does_not_discard_a_real_hostname_4298() {
        assert_eq!(
            identifying_hostname("pixel-8.localdomain"),
            Some("pixel-8.localdomain"),
            "the suffix is stripped for the comparison only; a real host in              that domain keeps the name the OS reports"
        );
        assert_eq!(
            identifying_hostname("localhost-upstairs"),
            Some("localhost-upstairs"),
            "a device genuinely named this is not the stock value"
        );
        assert_eq!(identifying_hostname("not-localhost"), Some("not-localhost"));
    }
}

#[cfg(test)]
mod boot_path_tests {
    /// Access that was on under either legacy socket stays on: the boot
    /// phase that starts the MCP server turns a legacy marker into
    /// `mcp-enabled`.
    #[test]
    fn boot_turns_a_legacy_mcp_marker_into_mcp_enabled_5667() {
        let runtime = tokio::runtime::Runtime::new().expect("a runtime for the pool");
        let app = tauri::test::mock_app();
        let dir = tempfile::tempdir().expect("throwaway app-data dir");
        std::fs::write(dir.path().join("mcp-rw-enabled"), b"").expect("the legacy marker");
        let wiring = runtime.block_on(async {
            let pool = crate::db::init_pool(&dir.path().join("notes.db"))
                .await
                .expect("a migrated pool");
            super::McpServerWiring {
                materializer: crate::materializer::Materializer::new(pool.clone()),
                read_pool: pool.clone(),
                write_pool: pool,
                device_id: "dev-5667".to_owned(),
                lifecycle: std::sync::Arc::new(crate::mcp::McpLifecycle::new()),
                activity_ring: crate::mcp::activity::McpActivityRing::new(),
            }
        });

        super::wire_mcp_server(&app, dir.path(), wiring);

        assert!(
            crate::mcp::mcp_enabled(dir.path()),
            "a client that had the read-write socket on must find access still on"
        );
        assert!(
            !dir.path().join("mcp-rw-enabled").exists(),
            "the legacy marker is replaced, not kept beside the new one"
        );
    }

    /// An OS suspend below the compaction threshold writes no
    /// snapshot: the write's delta row is what keeps it. It moves the apply
    /// cursor to the op-log head, so the next boot does not fan the write
    /// out again.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn suspend_moves_the_cursor_and_leaves_the_delta_rows_6521() {
        let dir = tempfile::tempdir().expect("throwaway app-data dir");
        let pool = crate::db::init_pool(&dir.path().join("notes.db"))
            .await
            .expect("a migrated pool");
        let materializer = crate::materializer::Materializer::new(pool.clone());
        crate::commands::create_space_inner(&pool, "dev-6521", &materializer, "S".into(), None)
            .await
            .expect("a write");
        let head: i64 = sqlx::query_scalar("SELECT MAX(seq) FROM op_log")
            .fetch_one(&pool)
            .await
            .expect("head");

        super::spawn_save_on_suspend(pool.clone(), materializer.clone())
            .await
            .expect("the suspend task");

        let (cursor, snapshots, deltas): (i64, i64, i64) = sqlx::query_as(
            "SELECT (SELECT materialized_through_seq FROM materializer_apply_cursor), \
                    (SELECT COUNT(*) FROM loro_doc_state), \
                    (SELECT COUNT(*) FROM loro_doc_delta)",
        )
        .fetch_one(&pool)
        .await
        .expect("read");
        assert_eq!((cursor, snapshots), (head, 0));
        assert!(deltas > 0, "the write's delta rows stay");
        materializer.assert_saved_engines_match_live().await;
        materializer.shutdown();
    }
}

#[cfg(all(test, desktop))]
mod sync_daemon_lifecycle_tests {
    /// Closing the window with *Keep running* on, or minimising it, marks the
    /// app backgrounded. Showing it again wakes the daemon for a round at once.
    #[test]
    fn sync_daemon_goes_on_while_a_computers_window_is_hidden() {
        let app = agaric_sync::foreground::LifecycleHooks::new();
        let daemon = super::sync_daemon_lifecycle(app.clone());
        let mut woken = std::pin::pin!(daemon.wake.notified());
        assert!(!woken.as_mut().enable());

        app.mark_backgrounded();
        assert!(!daemon.is_backgrounded());

        app.mark_foreground();
        assert!(woken.as_mut().enable(), "the shown window wakes the daemon");
    }
}
