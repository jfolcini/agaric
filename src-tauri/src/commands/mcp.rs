//! Tauri commands backing the Settings "Agent access" tab's switch.
//! Agents themselves are `commands/mcp_agents.rs`.
//!
//! Three commands are exposed to the frontend, plus
//! `get_mcp_recent_activity`, which reads the shared activity ring:
//!
//! - `get_mcp_status` — returns `{ enabled, socket_path, bridge_command,
//!   bridge_args, foreign_path_bridge, listening, active_connections }` for the
//!   switch, the copied agent configs, the stale-bridge and nothing-listens
//!   notices and the connection count. Reads the `mcp-enabled` marker file
//!   and the shared [`McpLifecycle`] counter. Never touches the socket
//!   itself.
//! - `mcp_set_enabled(enabled)` — creates or deletes the marker file, then
//!   either spawns the MCP serve task (enable) or notifies the disconnect
//!   signal and lets the serve loop drop its listener (disable). The
//!   marker file is always the source of truth for the `enabled`
//!   status — the runtime `McpLifecycle::is_running()` flag decides whether a
//!   re-spawn is needed, and is reported beside it as `listening`.
//! - `mcp_disconnect_all` — fires `McpLifecycle::disconnect_all()` so every
//!   in-flight connection's `select!` branch wakes and the handler drops
//!   the socket. Subsequent connects succeed — the kill switch is a
//!   one-shot, not a toggle.
//!
//! Each command has an `inner_*` helper that takes the pieces of state it
//! needs as plain arguments so the unit tests do not need a full Tauri
//! `AppHandle`.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use specta::Type;

use super::sanitize_internal_error;
use crate::mcp::activity::{ActivityEntry, McpActivityRing};
use crate::mcp::{self, MCP_ENABLED_MARKER, McpLifecycle, default_mcp_socket_path, mcp_enabled};
use agaric_core::error::AppError;

// ---------------------------------------------------------------------------
// Response type
// ---------------------------------------------------------------------------

/// Snapshot of the MCP server state surfaced to the Settings tab.
///
/// `socket_path` is a display string on every platform (the Unix socket
/// filesystem path on Linux / macOS, the named-pipe path on Windows).
/// `active_connections` reports the instantaneous count from
/// [`McpLifecycle::connection_count`] — it is not a rolling average.
#[derive(Debug, Clone, Serialize, Deserialize, Type, PartialEq, Eq)]
pub struct McpStatus {
    pub enabled: bool,
    pub socket_path: String,
    /// The absolute path an agent config runs to start the bridge
    /// ([`mcp::bridge_invocation`]).
    pub bridge_command: String,
    /// Arguments before the bridge's own: `["agaric-mcp"]` when
    /// `bridge_command` is the AppImage, else none.
    pub bridge_args: Vec<String>,
    /// An `agaric-mcp` in `~/.local/bin` that the AppImage did not put there
    /// and leaves alone, so scripts may run it instead of the app's own
    /// (#6980). Always `None` outside an AppImage.
    pub foreign_path_bridge: Option<String>,
    /// Whether a serve task runs ([`McpLifecycle::is_running`]). `false` while
    /// `enabled` is `true` means the socket could not be opened.
    pub listening: bool,
    pub active_connections: u32,
}

/// What the status reads from a running AppImage.
#[derive(Debug, Clone, Copy)]
pub struct AppImageBridge<'a> {
    /// `$APPIMAGE`.
    pub file: &'a Path,
    /// The bridge copy outside the AppImage, when this start installed one.
    pub stable_copy: Option<&'a Path>,
    /// [`McpStatus::foreign_path_bridge`].
    pub foreign_path_bridge: Option<&'a Path>,
}

// ---------------------------------------------------------------------------
// Inner implementations — testable without Tauri state
// ---------------------------------------------------------------------------

/// Resolve the default MCP socket path for `app_data_dir` and render it
/// as a display string. On Windows this is the named-pipe path; on unix
/// it is the filesystem socket path under the app data directory.
pub fn get_mcp_socket_path_inner(app_data_dir: &Path) -> String {
    default_mcp_socket_path(app_data_dir)
        .to_string_lossy()
        .into_owned()
}

/// Compute the status struct from `app_data_dir` + a shared
/// [`McpLifecycle`]. Pure function — no IO besides `is_file()` on the
/// marker file. Safe to call regardless of whether the MCP task is
/// currently running.
#[tracing::instrument(skip(app_data_dir, lifecycle))]
pub fn get_mcp_status_inner(
    app_data_dir: &Path,
    lifecycle: &McpLifecycle,
    app_exe: &Path,
    appimage: Option<AppImageBridge<'_>>,
) -> McpStatus {
    let enabled = mcp_enabled(app_data_dir);
    let socket_path = get_mcp_socket_path_inner(app_data_dir);
    let (bridge_command, bridge_args) = mcp::bridge_invocation(
        app_exe,
        appimage.map(|a| a.file),
        appimage.and_then(|a| a.stable_copy),
    );
    // `connection_count` is a usize; cap at u32::MAX for the wire (the
    // serialized frontend type uses `number`, which is a safe IEEE-754
    // double — anything under 2^53 round-trips cleanly).
    let active_connections = u32::try_from(lifecycle.connection_count()).unwrap_or(u32::MAX);
    McpStatus {
        enabled,
        socket_path,
        bridge_command: bridge_command.to_string_lossy().into_owned(),
        bridge_args,
        foreign_path_bridge: appimage
            .and_then(|a| a.foreign_path_bridge)
            .map(|path| path.to_string_lossy().into_owned()),
        listening: lifecycle.is_running(),
        active_connections,
    }
}

/// Wake every in-flight MCP connection so the serve loop's per-connection
/// `select!` branch fires and the stream is dropped. Idempotent.
pub fn mcp_disconnect_all_inner(lifecycle: &McpLifecycle) {
    lifecycle.disconnect_all();
}

/// Snapshot the shared activity ring, oldest first. Pure read;
/// tolerates a poisoned lock the same way `emit_activity` does (a
/// panicked tool-call task must not brick the diagnostics surface).
pub fn get_mcp_recent_activity_inner(ring: &McpActivityRing) -> Vec<ActivityEntry> {
    let guard = ring
        .0
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    guard.entries().iter().cloned().collect()
}

/// Toggle the `mcp-enabled` marker file under `app_data_dir`.
///
/// - `enabled=true`: creates the marker (if missing). The caller is
///   responsible for re-spawning the MCP task if `lifecycle.is_running()`
///   is `false` — this helper only owns the on-disk state so it is
///   trivially testable without a Tauri runtime.
/// - `enabled=false`: removes the marker (if present) and fires
///   [`McpLifecycle::shutdown`]. Shutdown stores `enabled = false` into
///   the lifecycle gate so the accept loop's next iteration drops its
///   listener and returns (releasing the OS socket file / named pipe),
///   then notifies every in-flight per-connection task so each observes
///   the disconnect signal via its `select!` and drops its stream.
///
/// Returns `Ok(true)` when the marker file state actually changed and
/// `Ok(false)` when the requested state was already in effect (so the
/// frontend can surface "already on / already off" without an error).
#[tracing::instrument(skip(app_data_dir, lifecycle), err(level = "info"))]
pub fn mcp_set_enabled_inner(
    app_data_dir: &Path,
    lifecycle: &McpLifecycle,
    enabled: bool,
) -> Result<bool, AppError> {
    let marker_path = app_data_dir.join(MCP_ENABLED_MARKER);
    if enabled == marker_path.is_file() {
        // Already in the requested state — keep the operation idempotent
        // so the frontend does not have to track UI-local state to avoid
        // double-toggle errors.
        return Ok(false);
    }

    if enabled {
        // Ensure parent dir exists (may be a freshly-created temp dir in
        // tests). `app_data_dir` is assumed to exist in production since
        // it is set up by the Tauri bootstrap in `lib.rs`.
        if !app_data_dir.exists() {
            std::fs::create_dir_all(app_data_dir)?;
        }
        std::fs::write(&marker_path, b"")?;
        tracing::info!(
            target: "mcp",
            path = %marker_path.display(),
            "MCP marker created (enabled)",
        );
    } else {
        match std::fs::remove_file(&marker_path) {
            Ok(()) => {
                tracing::info!(
                    target: "mcp",
                    path = %marker_path.display(),
                    "MCP marker removed (disabled)",
                );
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                // Race with another toggle — treat as idempotent rather
                // than surfacing an IO error.
            }
            Err(e) => return Err(AppError::Io(e)),
        }
        // Tell the accept loop to drop its listener AND kick every
        // in-flight connection. Without `shutdown`'s `enabled = false`
        // store the loop would just re-arm `accept()` on the next
        // iteration; with it the loop's gate check fires before another
        // `accept()` call and the function returns, dropping the listener.
        lifecycle.shutdown();
    }

    Ok(true)
}

// ---------------------------------------------------------------------------
// Tauri command wrappers
// ---------------------------------------------------------------------------

fn app_data_dir_from_handle<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Result<PathBuf, AppError> {
    // The `app_paths` seam. The MCP sockets and their enable markers
    // live in the app-data directory, so an agent connecting to a sandboxed
    // run must reach that run's socket, not the developer's.
    crate::app_paths::resolve_app_data_dir(app).map_err(AppError::Io)
}

/// Serialise rapid `mcp_set_enabled` calls so the marker write +
/// `is_running()` check + spawn cannot interleave with a concurrent
/// disable.
///
/// Under fast UI toggling (double-click, power-user flicking the
/// Settings switch) the read-modify-spawn sequence inside
/// [`mcp_set_enabled`] could race with itself — a previous serve loop's
/// `task_running` flag could already be `false` while the listener was
/// still bound, and the next spawn would hit "already bound" and silently
/// no-op, leaving the user in an "enabled but not bound" stall that
/// survived until restart.
///
/// Holding this gate for the *full* command body (inner toggle +
/// re-spawn) forces sequential execution; the underlying lifecycle
/// shutdown / restart can then complete in order.
pub struct McpToggleGate(pub Arc<tokio::sync::Mutex<()>>);

impl McpToggleGate {
    /// Construct a fresh gate for managed state in `wiring.rs`.
    pub fn new() -> Self {
        Self(Arc::new(tokio::sync::Mutex::new(())))
    }
}

impl Default for McpToggleGate {
    fn default() -> Self {
        Self::new()
    }
}

/// Bounded wait for the accept loop to actually exit (and
/// release its listener) after a disable.
///
/// [`McpLifecycle::shutdown`] (fired inside the inner disable toggle)
/// stores `enabled = false` and wakes the parked accept loop, but the
/// loop clears `task_running` only *after* `serve()` returns —
/// asynchronously, on the spawned serve task. If the command releases
/// the toggle gate before that happens, an immediately-following
/// `mcp_set_enabled(true)` observes `is_running() == true`, skips the
/// re-spawn, and — because the gate's `enabled = true` re-arm lives only
/// inside the (now-skipped) spawn helper — the old loop then exits at its
/// next gate check with `enabled` still `false`. The marker file is
/// present (so `get_mcp_status` reports `enabled = true`) but nothing is
/// listening until the user cycles the toggle again.
///
/// Holding the toggle gate across this wait forces the next enable to
/// see `is_running() == false` and spawn a fresh, bound listener. The
/// wait is **bounded** (`MAX_WAIT`) so a wedged serve loop can never
/// block the command indefinitely — on timeout we log and proceed.
///
/// Mirrors what `mcp/server/tests.rs`'s rebind test does by hand
/// (waits for `task_running == false` before re-enabling).
async fn await_accept_loop_exit(lifecycle: &McpLifecycle) {
    const POLL_INTERVAL: std::time::Duration = std::time::Duration::from_millis(10);
    const MAX_WAIT: std::time::Duration = std::time::Duration::from_secs(2);

    let start = std::time::Instant::now();
    while lifecycle.is_running() {
        if start.elapsed() >= MAX_WAIT {
            tracing::warn!(
                target: "mcp",
                waited_ms = u64::try_from(MAX_WAIT.as_millis()).unwrap_or(u64::MAX),
                "MCP accept loop still marked running after disable; releasing \
                 toggle gate without confirmed listener release (#2721)",
            );
            return;
        }
        tokio::time::sleep(POLL_INTERVAL).await;
    }
}

/// Tauri command: return the current MCP status for the Settings tab.
#[tauri::command]
pub async fn get_mcp_status<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    lifecycle: tauri::State<'_, Arc<McpLifecycle>>,
) -> Result<McpStatus, AppError> {
    let app_data_dir = app_data_dir_from_handle(&app).map_err(sanitize_internal_error)?;
    let app_exe = std::env::current_exe()
        .map_err(AppError::Io)
        .map_err(sanitize_internal_error)?;
    // Only Linux runs AppImages, and only Linux hands over to the bridge.
    #[cfg(target_os = "linux")]
    {
        use crate::appimage_integration::{foreign_path_bridge, local_bin_dir, stable_bridge_path};
        if let Some(file) = std::env::var_os("APPIMAGE")
            .filter(|f| !f.is_empty())
            .map(PathBuf::from)
        {
            let stable = stable_bridge_path(&app_data_dir);
            let foreign = local_bin_dir().and_then(|bin| foreign_path_bridge(&bin, &stable));
            let appimage = AppImageBridge {
                file: &file,
                stable_copy: stable.is_file().then_some(stable.as_path()),
                foreign_path_bridge: foreign.as_deref(),
            };
            return Ok(get_mcp_status_inner(
                &app_data_dir,
                lifecycle.inner(),
                &app_exe,
                Some(appimage),
            ));
        }
    }
    Ok(get_mcp_status_inner(
        &app_data_dir,
        lifecycle.inner(),
        &app_exe,
        None,
    ))
}

/// Tauri command: disconnect every in-flight MCP connection.
///
/// Fires the `McpLifecycle` disconnect signal — every connection's
/// `select!` branch wakes asynchronously and drops its stream. The
/// signal is fire-and-forget; this command returns `Ok(())` as soon
/// as the signal has been emitted.
///
/// The previous doc-comment promised this command "returns the
/// connection count observed immediately after firing the signal", but
/// the signature is `Result<(), AppError>`. The mismatch was a doc
/// drift — the count was never surfaced. The Settings tab observes the
/// connection count via `get_mcp_status` (which polls
/// `lifecycle.connection_count()` directly) rather than via this
/// command's return value, so adding a count return here would be
/// pure noise. Aligned the doc to the actual `Ok(())` contract.
///
/// Reporting a count adjacent to disconnect-all would also be
/// misleading: `lifecycle.disconnect_all()` is asynchronous, so any
/// snapshot taken right after the signal fires is racy — connections
/// observed at T may already be unwinding by T + ε. The Settings tab's
/// `get_mcp_status` polling loop is the right place to read the
/// post-disconnect count, not this command.
#[tauri::command]
pub async fn mcp_disconnect_all(
    lifecycle: tauri::State<'_, Arc<McpLifecycle>>,
) -> Result<(), AppError> {
    mcp_disconnect_all_inner(lifecycle.inner());
    Ok(())
}

/// Tauri command: return the most recent MCP tool-call activity entries
/// (oldest first, capped at the ring's 100-entry capacity).
///
/// #695 — read surface for the activity ring. The ring is the
/// shared [`McpActivityRing`] managed state the serve task writes, so late
/// subscribers (a Settings tab opened after
/// the calls happened) and diagnostics can inspect recent history
/// without having been subscribed to the `mcp:activity` event stream.
#[tauri::command]
pub async fn get_mcp_recent_activity(
    ring: tauri::State<'_, McpActivityRing>,
) -> Result<Vec<ActivityEntry>, AppError> {
    Ok(get_mcp_recent_activity_inner(ring.inner()))
}

/// Tauri command: toggle the MCP enabled marker file and start / stop
/// the serve task accordingly.
///
/// The inner toggle + spawn sequence is serialised through the
/// shared [`McpToggleGate`] (`tokio::sync::Mutex`) so rapid UI toggles
/// cannot interleave and leave the server in an "enabled but not
/// bound" stall. The lock is held for the full command body so a
/// concurrent disable cannot race ahead of the spawn.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn mcp_set_enabled<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    lifecycle: tauri::State<'_, Arc<McpLifecycle>>,
    toggle_gate: tauri::State<'_, McpToggleGate>,
    read_pool: tauri::State<'_, crate::db::ReadPool>,
    write_pool: tauri::State<'_, crate::db::WritePool>,
    materializer: tauri::State<'_, crate::materializer::Materializer>,
    device_id: tauri::State<'_, agaric_sync::device::DeviceId>,
    activity_ring: tauri::State<'_, McpActivityRing>,
    enabled: bool,
) -> Result<bool, AppError> {
    // Serialise rapid toggles. Cloning the `Arc` lets us hold the
    // gate across `await` without borrowing the `tauri::State`.
    let gate = toggle_gate.inner().0.clone();
    let _guard = gate.lock().await;

    let app_data_dir = app_data_dir_from_handle(&app).map_err(sanitize_internal_error)?;
    let lc = lifecycle.inner().clone();
    let changed =
        mcp_set_enabled_inner(&app_data_dir, &lc, enabled).map_err(sanitize_internal_error)?;

    // On disable, block (bounded) until the accept loop has
    // actually exited and dropped its listener before releasing the
    // toggle gate. Otherwise a rapid disable→enable observes a still-set
    // `task_running`, skips the re-spawn, and strands the surface
    // "enabled but unbound". See `await_accept_loop_exit`.
    if !enabled {
        await_accept_loop_exit(&lc).await;
    }

    // Start the task if the marker was just created and no serve loop
    // is currently running. `spawn_mcp_task` rechecks the marker file
    // itself, so racing with a concurrent disable ends in a no-op rather
    // than a phantom serve loop. The pools, materializer and device_id come
    // from managed state so the respawn wires the real registries.
    if enabled && !lc.is_running() {
        let bind_settled = mcp::spawn_mcp_task(
            &app_data_dir,
            app.clone(),
            read_pool.inner().0.clone(),
            write_pool.inner().0.clone(),
            materializer.inner().clone(),
            device_id.inner().as_str().to_string(),
            // Re-spawns reuse the shared managed ring so the
            // activity history survives the enable/disable cycle.
            activity_ring.inner().0.clone(),
            Some((*lc).clone()),
        );
        // The tab reads the status next, which must not call a bind that is
        // about to fail a running server.
        if let Some(bind_settled) = bind_settled {
            let _ = bind_settled.await;
        }
    }

    Ok(changed)
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn make_lifecycle() -> McpLifecycle {
        McpLifecycle::new()
    }

    // ── get_mcp_socket_path_inner ────────────────────────────────────────

    #[test]
    fn socket_path_is_non_empty() {
        let dir = TempDir::new().unwrap();
        let path = get_mcp_socket_path_inner(dir.path());
        assert!(!path.is_empty(), "socket path must be non-empty");
    }

    #[cfg(unix)]
    #[test]
    fn socket_path_is_under_app_data_dir_on_unix() {
        let dir = TempDir::new().unwrap();
        let path = get_mcp_socket_path_inner(dir.path());
        let expected = dir.path().join("mcp.sock");
        assert_eq!(path, expected.to_string_lossy().into_owned());
    }

    #[cfg(windows)]
    #[test]
    fn socket_path_is_named_pipe_on_windows() {
        let dir = TempDir::new().unwrap();
        let path = get_mcp_socket_path_inner(dir.path());
        assert_eq!(path, crate::mcp::MCP_PIPE_PATH);
    }

    // ── get_mcp_status_inner ─────────────────────────────────────────────

    #[test]
    fn status_reports_disabled_when_marker_absent() {
        let dir = TempDir::new().unwrap();
        let lc = make_lifecycle();
        let status = get_mcp_status_inner(dir.path(), &lc, Path::new("/usr/bin/agaric"), None);
        assert!(!status.enabled, "must be disabled when marker absent");
        assert_eq!(status.active_connections, 0);
        assert!(
            !status.socket_path.is_empty(),
            "socket path reported even when disabled",
        );
    }

    #[test]
    fn status_reports_enabled_when_marker_present() {
        let dir = TempDir::new().unwrap();
        std::fs::write(dir.path().join(MCP_ENABLED_MARKER), b"").unwrap();
        let lc = make_lifecycle();
        let status = get_mcp_status_inner(dir.path(), &lc, Path::new("/usr/bin/agaric"), None);
        assert!(status.enabled, "must be enabled when marker present");
    }

    #[test]
    fn status_reports_whether_a_serve_task_runs() {
        let dir = tempfile::TempDir::new().unwrap();
        let lc = make_lifecycle();
        for listening in [false, true] {
            lc.task_running
                .store(listening, std::sync::atomic::Ordering::Release);
            let status = get_mcp_status_inner(dir.path(), &lc, Path::new("/usr/bin/agaric"), None);
            assert_eq!(status.listening, listening);
        }
    }

    #[test]
    fn status_reports_current_connection_count() {
        let dir = TempDir::new().unwrap();
        let lc = make_lifecycle();
        lc.active_connections
            .store(3, std::sync::atomic::Ordering::Release);
        let status = get_mcp_status_inner(dir.path(), &lc, Path::new("/usr/bin/agaric"), None);
        assert_eq!(
            status.active_connections, 3,
            "status must reflect the lifecycle's current connection count",
        );
    }

    #[test]
    fn status_names_the_bridge_an_appimage_config_runs_6736() {
        let dir = TempDir::new().unwrap();
        let status = get_mcp_status_inner(
            dir.path(),
            &make_lifecycle(),
            Path::new("/tmp/.mount_Agaric/usr/bin/agaric"),
            Some(AppImageBridge {
                file: Path::new("/home/me/Agaric.AppImage"),
                stable_copy: None,
                foreign_path_bridge: None,
            }),
        );
        assert_eq!(status.bridge_command, "/home/me/Agaric.AppImage");
        assert_eq!(status.bridge_args, ["agaric-mcp"]);
    }

    #[test]
    fn status_names_the_stable_copy_and_a_foreign_path_bridge_6980() {
        let dir = TempDir::new().unwrap();
        let status = get_mcp_status_inner(
            dir.path(),
            &make_lifecycle(),
            Path::new("/tmp/.mount_Agaric/usr/bin/agaric"),
            Some(AppImageBridge {
                file: Path::new("/home/me/Agaric.AppImage"),
                stable_copy: Some(Path::new(
                    "/home/me/.local/share/com.agaric.app/bin/agaric-mcp",
                )),
                foreign_path_bridge: Some(Path::new("/home/me/.local/bin/agaric-mcp")),
            }),
        );
        assert_eq!(
            status.bridge_command,
            "/home/me/.local/share/com.agaric.app/bin/agaric-mcp"
        );
        assert_eq!(status.bridge_args, Vec::<String>::new());
        assert_eq!(
            status.foreign_path_bridge.as_deref(),
            Some("/home/me/.local/bin/agaric-mcp")
        );
    }

    #[test]
    fn status_outside_an_appimage_reports_no_foreign_path_bridge_6980() {
        let dir = TempDir::new().unwrap();
        let status = get_mcp_status_inner(
            dir.path(),
            &make_lifecycle(),
            Path::new("/usr/bin/agaric"),
            None,
        );
        assert_eq!(status.bridge_command, "/usr/bin/agaric-mcp");
        assert_eq!(status.foreign_path_bridge, None);
    }

    // ── mcp_set_enabled_inner ────────────────────────────────────────────

    #[test]
    fn set_enabled_true_creates_marker() {
        let dir = TempDir::new().unwrap();
        let lc = make_lifecycle();
        let changed = mcp_set_enabled_inner(dir.path(), &lc, true).unwrap();
        assert!(changed, "must report a state change on fresh enable");
        assert!(
            dir.path().join(MCP_ENABLED_MARKER).is_file(),
            "marker file must exist after enable",
        );
    }

    #[test]
    fn set_enabled_false_removes_marker() {
        let dir = TempDir::new().unwrap();
        std::fs::write(dir.path().join(MCP_ENABLED_MARKER), b"").unwrap();
        let lc = make_lifecycle();
        let changed = mcp_set_enabled_inner(dir.path(), &lc, false).unwrap();
        assert!(changed, "must report a state change on fresh disable");
        assert!(
            !dir.path().join(MCP_ENABLED_MARKER).exists(),
            "marker file must not exist after disable",
        );
    }

    #[test]
    fn set_enabled_is_idempotent_when_already_enabled() {
        let dir = TempDir::new().unwrap();
        std::fs::write(dir.path().join(MCP_ENABLED_MARKER), b"").unwrap();
        let lc = make_lifecycle();
        let changed = mcp_set_enabled_inner(dir.path(), &lc, true).unwrap();
        assert!(
            !changed,
            "enabling when already enabled must not report a change",
        );
    }

    #[test]
    fn set_enabled_is_idempotent_when_already_disabled() {
        let dir = TempDir::new().unwrap();
        let lc = make_lifecycle();
        let changed = mcp_set_enabled_inner(dir.path(), &lc, false).unwrap();
        assert!(
            !changed,
            "disabling when already disabled must not report a change",
        );
    }

    #[test]
    fn set_enabled_false_fires_disconnect_signal() {
        // The disconnect_signal is a tokio::Notify — to assert that a
        // waiter was woken we need a tokio runtime. Run the test inside
        // a single-threaded runtime and await the notification.
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .start_paused(true)
            .build()
            .unwrap()
            .block_on(async {
                let dir = TempDir::new().unwrap();
                std::fs::write(dir.path().join(MCP_ENABLED_MARKER), b"").unwrap();
                let lc = make_lifecycle();

                // Pre-register a waiter on the notify so we can observe
                // that the disable path woke it.
                let signal = lc.disconnect_signal.clone();
                let waiter = tokio::spawn(async move { signal.notified().await });

                // Yield once so the waiter is registered before we fire.
                tokio::task::yield_now().await;

                mcp_set_enabled_inner(dir.path(), &lc, false).unwrap();

                // The waiter must complete within a tight timeout if the
                // notify fired.
                tokio::time::timeout(std::time::Duration::from_millis(500), waiter)
                    .await
                    .expect("disconnect_signal must fire on disable")
                    .expect("waiter task joined cleanly");
            });
    }

    // ── mcp_disconnect_all_inner ─────────────────────────────────────────

    #[test]
    fn disconnect_all_wakes_waiters() {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .start_paused(true)
            .build()
            .unwrap()
            .block_on(async {
                let lc = make_lifecycle();
                let signal = lc.disconnect_signal.clone();
                let waiter = tokio::spawn(async move { signal.notified().await });
                tokio::task::yield_now().await;

                mcp_disconnect_all_inner(&lc);

                tokio::time::timeout(std::time::Duration::from_millis(500), waiter)
                    .await
                    .expect("disconnect_all must fire the notify")
                    .expect("waiter task joined cleanly");
            });
    }

    #[test]
    fn disconnect_all_is_safe_with_no_waiters() {
        // Safety property: calling disconnect with no active connections
        // must not panic or deadlock — the notify is a one-shot-per-call.
        let lc = make_lifecycle();
        mcp_disconnect_all_inner(&lc);
        mcp_disconnect_all_inner(&lc);
    }

    #[test]
    fn lifecycle_counter_guard_increments_and_decrements() {
        let lc = make_lifecycle();
        assert_eq!(lc.connection_count(), 0, "starts at zero");
        {
            let _g = crate::mcp::ConnectionCounterGuard::new(lc.active_connections.clone());
            assert_eq!(lc.connection_count(), 1, "guard bumps the counter");
            {
                let _g2 = crate::mcp::ConnectionCounterGuard::new(lc.active_connections.clone());
                assert_eq!(lc.connection_count(), 2, "nested guard stacks");
            }
            assert_eq!(lc.connection_count(), 1, "inner drop restores previous");
        }
        assert_eq!(lc.connection_count(), 0, "outer drop restores zero");
    }

    // ── #695: get_mcp_recent_activity ────────────────────────────────────

    fn make_activity_entry(tag: &str) -> crate::mcp::activity::ActivityEntry {
        crate::mcp::activity::ActivityEntry {
            tool_name: tag.to_string(),
            summary: format!("summary for {tag}"),
            timestamp: chrono::Utc::now(),
            actor_kind: crate::mcp::activity::ActorKind::Agent,
            agent_name: Some("test-agent".to_string()),
            result: crate::mcp::activity::ActivityResult::Ok,
            session_id: "SESSION".to_string(),
            op_ref: None,
            additional_op_refs: Vec::new(),
            page_id: None,
        }
    }

    /// #695 happy path: entries pushed through the activity-emission
    /// seam (the same `emit_activity` the serve loops use) are readable
    /// via the command inner, oldest first.
    #[test]
    fn get_mcp_recent_activity_returns_pushed_entries_oldest_first() {
        use crate::mcp::activity::{McpActivityRing, NoopEmitter, emit_activity};

        let ring = McpActivityRing::new();
        assert!(
            get_mcp_recent_activity_inner(&ring).is_empty(),
            "fresh ring reads as empty"
        );

        emit_activity(&ring.0, &NoopEmitter, make_activity_entry("search"));
        emit_activity(&ring.0, &NoopEmitter, make_activity_entry("append_block"));

        let entries = get_mcp_recent_activity_inner(&ring);
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].tool_name, "search", "oldest first");
        assert_eq!(entries[1].tool_name, "append_block");
    }

    /// The read surface tolerates a poisoned ring lock — a
    /// panicked tool-call task must not brick the diagnostics command.
    #[test]
    fn get_mcp_recent_activity_survives_poisoned_lock() {
        use crate::mcp::activity::{McpActivityRing, NoopEmitter, emit_activity};

        let ring = McpActivityRing::new();
        emit_activity(&ring.0, &NoopEmitter, make_activity_entry("search"));
        let poison = ring.0.clone();
        let _ = std::thread::spawn(move || {
            let _g = poison.lock().unwrap();
            panic!("poison the ring mutex");
        })
        .join();
        assert!(ring.0.is_poisoned(), "mutex must be poisoned before read");

        let entries = get_mcp_recent_activity_inner(&ring);
        assert_eq!(entries.len(), 1, "read survives the poisoned lock");
    }

    /// #695 root cause regression: the ring an `ActivityContext` writes
    /// must be the SAME ring the command reads, and rebuilding the
    /// context (an enable/disable cycle) must not reset the history.
    /// Pre-fix, `ActivityContext::from_app_handle` allocated a fresh
    /// unreadable ring per spawn.
    #[test]
    fn shared_ring_survives_context_rebuild_across_enable_cycles() {
        use crate::mcp::activity::{ActivityContext, McpActivityRing, NoopEmitter, emit_activity};
        use std::sync::Arc;

        let managed = McpActivityRing::new();

        // First "enable cycle": a context built around the shared ring.
        let ctx_v1 = ActivityContext::new(managed.0.clone(), Arc::new(NoopEmitter));
        emit_activity(
            &ctx_v1.ring,
            ctx_v1.emitter.as_ref(),
            make_activity_entry("search"),
        );
        drop(ctx_v1);

        // Second "enable cycle": fresh context, same managed ring.
        let ctx_v2 = ActivityContext::new(managed.0.clone(), Arc::new(NoopEmitter));
        emit_activity(
            &ctx_v2.ring,
            ctx_v2.emitter.as_ref(),
            make_activity_entry("delete_block"),
        );

        let entries = get_mcp_recent_activity_inner(&managed);
        assert_eq!(
            entries.len(),
            2,
            "history must accumulate across context rebuilds (enable cycles)",
        );
        assert_eq!(entries[0].tool_name, "search");
        assert_eq!(entries[1].tool_name, "delete_block");
    }

    // ── the real command ──────────────────────────────────────────

    /// A mock app holding what `mcp_set_enabled` reads from managed state,
    /// with its vault in `dir`.
    #[cfg(unix)]
    fn app_with_mcp_state(dir: &Path) -> tauri::App<tauri::test::MockRuntime> {
        use tauri::Manager;
        let app = tauri::test::mock_app();
        let pool = crate::mcp::test_support::unused_pool();
        app.manage(crate::headless::HeadlessDataDir(dir.to_path_buf()));
        app.manage(Arc::new(McpLifecycle::new()));
        app.manage(McpToggleGate::new());
        app.manage(crate::db::ReadPool(pool.clone()));
        app.manage(crate::db::WritePool(pool.clone()));
        app.manage(crate::materializer::Materializer::new(pool));
        app.manage(agaric_sync::device::DeviceId::new("dev-mcp".into()));
        app.manage(McpActivityRing::new());
        app
    }

    #[cfg(unix)]
    async fn set_enabled(app: &tauri::App<tauri::test::MockRuntime>, enabled: bool) -> bool {
        use tauri::Manager;
        mcp_set_enabled(
            app.handle().clone(),
            app.state(),
            app.state(),
            app.state(),
            app.state(),
            app.state(),
            app.state(),
            app.state(),
            enabled,
        )
        .await
        .unwrap()
    }

    /// Whether an agent could connect to the vault's socket right now.
    #[cfg(unix)]
    async fn listening(dir: &Path) -> bool {
        tokio::net::UnixStream::connect(default_mcp_socket_path(dir))
            .await
            .is_ok()
    }

    /// Makes this test's runtime the one `tauri::async_runtime::spawn` uses,
    /// so the serve task is first polled when the test yields. That is
    /// process-wide state: the test needs its own process (nextest).
    #[cfg(unix)]
    #[tokio::test]
    async fn a_disable_before_the_serve_task_is_first_polled_leaves_nothing_listening() {
        tauri::async_runtime::set(tokio::runtime::Handle::current());
        let dir = TempDir::new().unwrap();
        let app = app_with_mcp_state(dir.path());

        assert!(set_enabled(&app, true).await, "the switch turned on");
        assert!(set_enabled(&app, false).await, "the switch turned off");
        let_the_serve_task_run().await;

        assert!(!mcp_enabled(dir.path()), "Settings shows agent access off");
        assert!(
            !listening(dir.path()).await,
            "agent access is off, so no agent may connect",
        );
    }

    /// Lets the serve task run until it has bound or ended.
    #[cfg(unix)]
    async fn let_the_serve_task_run() {
        for _ in 0..10 {
            tokio::task::yield_now().await;
        }
    }

    /// An enable that arrives while a disable waits for the accept loop to end
    /// must start a new loop, not count on the one that is ending (#2721).
    /// Process-wide runtime, as above: nextest only.
    #[cfg(unix)]
    #[tokio::test]
    async fn an_enable_during_a_disable_ends_listening_2721() {
        tauri::async_runtime::set(tokio::runtime::Handle::current());
        let dir = TempDir::new().unwrap();
        let app = app_with_mcp_state(dir.path());
        set_enabled(&app, true).await;
        let_the_serve_task_run().await;
        assert!(listening(dir.path()).await, "the surface is up");

        tokio::join!(set_enabled(&app, false), set_enabled(&app, true));
        let_the_serve_task_run().await;

        assert!(mcp_enabled(dir.path()), "Settings shows agent access on");
        assert!(
            listening(dir.path()).await,
            "agent access is on, so an agent can connect",
        );
    }

    /// A second serve task would fail to bind and, ending, mark the first one
    /// as not running. Process-wide runtime, as above: nextest only.
    #[cfg(unix)]
    #[tokio::test]
    async fn an_enable_before_the_serve_task_is_first_polled_starts_no_second_task() {
        use tauri::Manager;
        tauri::async_runtime::set(tokio::runtime::Handle::current());
        let dir = TempDir::new().unwrap();
        let app = app_with_mcp_state(dir.path());

        set_enabled(&app, true).await;
        set_enabled(&app, true).await;
        let_the_serve_task_run().await;

        assert!(listening(dir.path()).await);
        assert!(
            app.state::<Arc<McpLifecycle>>().is_running(),
            "the task that listens is the one marked running",
        );
    }

    /// Process-wide runtime, as above: nextest only.
    #[cfg(unix)]
    #[tokio::test]
    async fn toggles_in_a_row_report_each_change_and_end_in_the_last_state() {
        tauri::async_runtime::set(tokio::runtime::Handle::current());
        let dir = TempDir::new().unwrap();
        let app = app_with_mcp_state(dir.path());

        let mut changed = Vec::new();
        for enable in [true, false, true, true, false, false, true] {
            changed.push(set_enabled(&app, enable).await);
        }
        let_the_serve_task_run().await;

        assert_eq!(changed, [true, true, true, false, true, false, true]);
        assert!(mcp_enabled(dir.path()));
        assert!(listening(dir.path()).await);
    }
}
