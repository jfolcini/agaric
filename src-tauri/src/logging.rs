//! The log file, the console and their filters, and the build's identity in
//! both.

use crate::materializer;

/// Build the tracing `EnvFilter` directive string for Agaric.
///
/// Preserves every directive the operator provided in `rust_log` (typically
/// the value of the `RUST_LOG` environment variable) and appends each default
/// in `defaults` only when the user has not already configured a directive
/// targeting that crate. A submodule directive (`agaric::db=trace`) also
/// counts as a user directive for its parent crate.
///
/// Returning the directive string (rather than an `EnvFilter`) keeps this
/// helper pure and unit-testable without touching process environment.
pub fn build_log_directives(rust_log: &str, defaults: &[(&str, &str)]) -> String {
    let trimmed = rust_log.trim();
    let mut out = String::from(trimmed);
    for (target, level) in defaults {
        if has_directive_for_target(trimmed, target) {
            continue;
        }
        if !out.is_empty() {
            out.push(',');
        }
        out.push_str(target);
        out.push('=');
        out.push_str(level);
    }
    out
}

/// Return `true` when `filter` contains a directive that targets `target`
/// (as a crate or one of its submodules). Bare level directives like
/// `info` do not count — they apply globally and do not pin any specific
/// target, so Agaric defaults should still be added alongside them.
fn has_directive_for_target(filter: &str, target: &str) -> bool {
    if filter.is_empty() {
        return false;
    }
    filter
        .split(',')
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .any(|piece| {
            // Strip span-field filter (after `[`) and level (after `=`).
            let no_span = piece.split('[').next().unwrap_or(piece);
            let directive_target = match no_span.split_once('=') {
                Some((t, _)) => t.trim(),
                None => no_span.trim(),
            };
            if directive_target == target {
                return true;
            }
            let prefix = format!("{target}::");
            directive_target.starts_with(&prefix)
        })
}

/// Keeps the tracing-appender non-blocking worker alive for the
/// application lifetime.
///
/// The inner [`tracing_appender::non_blocking::WorkerGuard`] flushes
/// buffered log writes when it is dropped.  Storing it in Tauri's managed
/// state ensures it lives until the app exits, not just until `setup()`
/// Returns. See.
pub struct LogGuard(pub tracing_appender::non_blocking::WorkerGuard);

/// Return the logs directory given the application's data directory.
///
/// The tracing-appender setup in [`crate::run`] must use this helper (rather than
/// deriving the path some other way) so the on-disk log files cannot
/// diverge from the OS-correct app-data location across platforms. See.
///
/// The helper exists because TWO paths have to agree on this
/// directory, not one:
///
/// - the WRITE path — `init_logging`, called from [`crate::run`] — which points the
///   rolling file appender at it;
/// - the READ path — `commands::bug_report`, which enumerates `agaric.log*`
///   (and the OTel signal subdirectories) beneath it, both for the
///   recent-error tail in `collect_bug_report_metadata_inner` and for the ZIP
///   bundle in `read_logs_for_report`.
///
/// If those two ever diverge — a different subdirectory name on one side, or
/// one of them resolving the app-data dir without
/// [`crate::app_paths::resolve_app_data_dir`] — nothing errors. The write path
/// keeps logging and the read path keeps finding an empty or absent directory,
/// so every bug report silently ships with NO logs. The failure is invisible
/// where it happens and only surfaces later, as a bug report nobody can act
/// on. `log_dir_write_path_and_bug_report_read_path_agree` pins the pair
/// end-to-end.
pub fn log_dir_for_app_data(app_data_dir: &std::path::Path) -> std::path::PathBuf {
    app_data_dir.join("logs")
}

/// Try to prepare the on-disk log directory and build the rolling
/// file appender, degrading gracefully instead of aborting the process.
///
/// The previous code did `let _ = create_dir_all(..)` (silent) followed by
/// `.build(..).expect("logging directory must be writable")`. That `expect`
/// ran BEFORE the tracing subscriber was installed and AFTER the panic hook
/// was replaced with one that logs via tracing (a no-op pre-subscriber), so
/// on a read-only / full disk the app died with no log, no stderr, and no
/// dialog (the abort profile produces nothing).
///
/// This helper instead:
///   - reports a `create_dir_all` failure to stderr (non-silent), and
///   - returns `None` when the appender can't be built, signalling the
///     caller to fall back to stderr-only logging so the app stays usable.
///
/// Returning `None` (rather than `Err`) keeps the app running with at least
/// stderr logging, which is strictly better than dying on a transient or
/// permanent disk problem. Factored out so the degrade path is unit-testable
/// without standing up a Tauri `AppHandle`.
fn build_log_file_appender(
    log_dir: &std::path::Path,
) -> Option<tracing_appender::rolling::RollingFileAppender> {
    if let Err(e) = std::fs::create_dir_all(log_dir) {
        // Pre-subscriber: tracing is a no-op here, so write to stderr
        // directly so the failure is never silent.
        eprintln!(
            "agaric: could not create log directory {}: {e}; \
             falling back to stderr-only logging",
            log_dir.display()
        );
        return None;
    }

    match tracing_appender::rolling::RollingFileAppender::builder()
        .rotation(tracing_appender::rolling::Rotation::DAILY)
        .max_log_files(14)
        .filename_prefix("agaric.log")
        .build(log_dir)
    {
        Ok(appender) => Some(appender),
        Err(e) => {
            eprintln!(
                "agaric: could not open log file in {}: {e}; \
                 falling back to stderr-only logging",
                log_dir.display()
            );
            None
        }
    }
}

/// Default `EnvFilter` directives every build ships for the stderr + file log
/// layers.
///
/// A constant rather than an inline literal so a test can assert on the exact
/// set the production subscriber is built from.
const BASE_LOG_LAYER_DEFAULTS: &[(&str, &str)] = &[("agaric", "info"), ("frontend", "info")];

/// The discovery diagnostic directive, added to the defaults only where the
/// user has no other way to switch it on: see [`MDNS_DEBUG_BY_DEFAULT`].
/// `swarm-discovery` is the mDNS engine under `iroh-mdns-address-lookup`
/// (`agaric-sync/src/mdns.rs`), and it reports through `tracing` natively.
const MDNS_DIAGNOSTIC_DEFAULT: (&str, &str) = ("swarm_discovery", "debug");

/// Whether `swarm_discovery=debug` is a **default**, as opposed to something an
/// operator opts into with `RUST_LOG`.
///
/// # Why this is gated at all
///
/// `swarm-discovery` logs per *incoming packet* at `debug` (`received mDNS
/// query for …`, `received mDNS response for …`), and on a busy LAN (printers,
/// casts, phones, every `_services._dns-sd._udp` sweep) that is continuous. It
/// flows into the JSON file layer, and `tracing-appender` has no per-file size
/// cap — daily rotation with 14 retained files bounds the file *count*, not the
/// bytes in the current day (#157 sub-item D). An unconditional default
/// therefore charges that to every Agaric install on every platform, forever,
/// to answer a question almost none of them are asking.
///
/// # Why Android, and why not the alternatives
///
/// * Not `cfg(debug_assertions)`. The whole point is on-device diagnosis of a
///   **release** build — #3852 was found on a shipped APK on a Pixel 8, and a
///   debug-build gate would have hidden it from the one build that had the bug.
/// * Not a narrower target filter. The socket diagnostics (`could not join
///   multicast group`, `error sending mDNS`) sit in `swarm_discovery::socket`
///   and the per-packet lines in `swarm_discovery::receiver`, but the question
///   #3852 asks — "did anything arrive at all?" — is answered by the per-packet
///   lines, so scoping the default to the socket module would keep the volume
///   down by discarding the evidence.
/// * Not a user-facing runtime toggle. A switch the user must find and flip
///   *before* reproducing is a switch that is off during the failure it exists
///   to catch, and 0.9.7 ships no settings surface for it.
///
/// What is left is the platform gate, and it happens to be the honest one:
/// `RUST_LOG` is the toggle everywhere it can be set, and Android is precisely
/// the platform where it cannot. So the default exists exactly where the
/// alternative is nothing, and everywhere else the operator asks for it by name
/// (`RUST_LOG=swarm_discovery=debug`), which `build_log_directives` honours.
///
/// `cfg!` rather than `#[cfg]` so both shapes stay compiled and the tests below
/// can assert on the Android shape from a CI runner that is not Android.
const MDNS_DEBUG_BY_DEFAULT: bool = cfg!(target_os = "android");

/// The default directives for the stderr + file log layers on this build.
///
/// Takes the gate as an argument rather than reading [`MDNS_DEBUG_BY_DEFAULT`]
/// so both branches are reachable from a test on any host.
fn log_layer_defaults(mdns_debug: bool) -> Vec<(&'static str, &'static str)> {
    let mut defaults = BASE_LOG_LAYER_DEFAULTS.to_vec();
    if mdns_debug {
        defaults.push(MDNS_DIAGNOSTIC_DEFAULT);
    }
    defaults
}

/// Does the final directive string admit discovery diagnostics at `debug`?
///
/// This is the question [`init_log_bridge`] needs answered: the `log` bridge's
/// ceiling follows the layers' filter, because bridging a record the `EnvFilter`
/// will reject still costs its construction and dispatch. Returns `true` for a
/// `debug` or `trace` directive on `swarm_discovery` or any of its submodules,
/// whether it came from the defaults or from the operator's `RUST_LOG`.
fn directives_admit_mdns_debug(directives: &str) -> bool {
    directives
        .split(',')
        .map(str::trim)
        .filter_map(|piece| piece.split('[').next().unwrap_or(piece).split_once('='))
        .any(|(target, level)| {
            let target = target.trim();
            (target == "swarm_discovery" || target.starts_with("swarm_discovery::"))
                && matches!(
                    level.trim().to_ascii_lowercase().as_str(),
                    "debug" | "trace"
                )
        })
}

/// Install the `log` → `tracing` bridge.
///
/// # This is a bug fix, not a nicety
///
/// Agaric logs through `tracing`. The `log` crate discards every record until
/// some process installs a global logger, and Agaric installed none, so every
/// `log`-facade dependency was a silent no-op: records emitted and dropped with
/// no logger, no error, and nothing for an operator to notice. That was one of
/// the three silences that made #3852 invisible for three days, when the
/// discovery crate was `mdns-sd` and reported every socket failure through
/// `log`.
///
/// `mdns-sd` is gone: `swarm-discovery` and `iroh-mdns-address-lookup`
/// report through `tracing` natively, so the bridge is no longer on the
/// discovery path. It stays because the silence it fixes is a property of the
/// `log` facade, not of one crate — any remaining `log`-facade dependency would
/// go quiet the same way. The `swarm_discovery` directive in [`init_logging`]
/// is the other half: letting discovery records past the subscriber's filter —
/// by default on Android, and on request (`RUST_LOG=swarm_discovery=debug`)
/// everywhere else. See [`MDNS_DEBUG_BY_DEFAULT`] for why that split.
///
/// # Why the failure is swallowed
///
/// `LogTracer::init` fails only when a global logger is *already* installed —
/// which means records already reach somewhere, and re-installing is neither
/// possible nor needed. A boot that cannot install a logging bridge is not a
/// boot worth aborting.
///
/// # Why the bridge is capped, and why the cap follows the filter
///
/// `LogTracer::init()` installs with the maximal filter, which drives
/// `log::max_level()` to `Trace`: from then on every `log::trace!` in every
/// dependency is *constructed* and dispatched into `tracing`, only to be
/// dropped by the per-layer `EnvFilter`. `log::max_level()` is the only cheap
/// gate there is — it is what lets the `log` macros short-circuit before a
/// record is built — so it should never sit above what the layers will accept.
///
/// Hence `max_level`: `Debug` when the log layers admit discovery at debug,
/// `Info` otherwise, so the two ceilings move together — on a desktop build,
/// where `swarm_discovery=debug` is not a default (see
/// [`MDNS_DEBUG_BY_DEFAULT`]), a `log`-facade dependency's `debug!` calls
/// short-circuit inside the macro instead of being formatted and then thrown
/// away by the filter. An operator's `RUST_LOG=swarm_discovery=debug` raises
/// both.
fn init_log_bridge(max_level: tracing_log::log::LevelFilter) {
    if let Err(e) = tracing_log::LogTracer::builder()
        .with_max_level(max_level)
        .init()
    {
        // No `tracing::warn!` — the subscriber does not exist yet at this point
        // in boot, so a `tracing` event here would itself be dropped, which
        // would be a small re-run of the bug this function fixes.
        eprintln!("log→tracing bridge not installed (a global logger already exists): {e}");
    }
}

/// The stderr layer's filter: `AGARIC_STDERR_LOG` when set, else the log file's.
///
/// A harness sets it to `warn` so the console carries only problems while the
/// file keeps the full `info` record. An invalid value comes back as an error
/// message beside the file's filter, to report once the subscriber is up.
fn stderr_log_filter(
    stderr_log: &str,
    file_filter: impl Fn() -> tracing_subscriber::EnvFilter,
) -> (tracing_subscriber::EnvFilter, Option<String>) {
    if stderr_log.trim().is_empty() {
        return (file_filter(), None);
    }
    match tracing_subscriber::EnvFilter::try_new(stderr_log) {
        Ok(filter) => (filter, None),
        Err(e) => (file_filter(), Some(format!("{stderr_log:?}: {e}"))),
    }
}

/// [`init_logging`]'s tail: announce the outcome, then park the appender and
/// OTel guards plus the frontend-span ingestor in managed state.
fn manage_logging_guards<R: tauri::Runtime>(
    app: &tauri::App<R>,
    log_dir: &std::path::Path,
    obs_config: &agaric_observability::ObservabilityConfig,
    obs_enabled: bool,
    log_guard: Option<tracing_appender::non_blocking::WorkerGuard>,
    obs_guard: Option<agaric_observability::ObservabilityGuard>,
    stderr_log_error: Option<String>,
) {
    use tauri::Manager;

    if let Some(error) = stderr_log_error {
        tracing::warn!(
            %error,
            "AGARIC_STDERR_LOG is not a valid filter; the console uses the log file's level"
        );
    }

    // #2110 M1a/M1b — announce only when telemetry is actually enabled; stay
    // silent (no new log line) when off so the existing logging output is
    // unchanged.
    if obs_enabled {
        tracing::info!(
            traces_dir = %log_dir.join("traces").display(),
            otel_logs_dir = %log_dir.join("otel-logs").display(),
            sampling_ratio = obs_config.sampling_ratio,
            "OpenTelemetry traces + logs enabled"
        );
    }

    if log_guard.is_some() {
        tracing::info!(log_dir = %log_dir.display(), "log directory initialized");
    } else {
        tracing::warn!(
            log_dir = %log_dir.display(),
            "log directory unwritable — logging to stderr only"
        );
    }

    // Issue #157 sub-item A — retention is now enforced by the
    // RollingFileAppender::builder().max_log_files(14) call above,
    // Continuously rather than boot-only. The previous boot
    // sweep (`cleanup_old_log_files`) was removed along with its
    // tests.

    // Keep the non-blocking appender's worker guard alive for the
    // lifetime of the app so buffered writes are never lost. #635:
    // only present when the file appender was built; on the
    // stderr-only degrade path there is nothing to flush.
    if let Some(log_guard) = log_guard {
        app.manage(LogGuard(log_guard));
    }

    // #2110 M1a — keep the OTel trace pipeline alive for the app lifetime so
    // spans flush + the provider shuts down cleanly on exit (mirrors LogGuard).
    // Only present when traces were enabled and the file exporter was built.
    if let Some(obs_guard) = obs_guard {
        app.manage(obs_guard);
    }

    // #2110 M3b — manage the frontend-span ingestor so `ingest_otel_spans`'s
    // `State` resolves. Built with the SAME enabled flag as the trace pipeline:
    // when observability is off it holds no sink and `ingest` is a no-op, so the
    // command stays a zero-cost local-file write that never leaves the machine.
    app.manage(agaric_observability::build_frontend_ingestor(
        log_dir,
        obs_enabled,
    ));
}

/// Boot-phase 1 — install the tracing-appender file/stderr subscriber and
/// Keep the non-blocking worker guard alive in managed state.
///
/// Must run with the OS-correct `app_data_dir` so the on-disk log files and
/// the "Open logs folder" action resolve to the same path on every platform.
pub(crate) fn init_logging<R: tauri::Runtime>(app: &tauri::App<R>, app_data_dir: &std::path::Path) {
    use tracing_subscriber::EnvFilter;
    use tracing_subscriber::Layer;
    use tracing_subscriber::layer::SubscriberExt;
    use tracing_subscriber::util::SubscriberInitExt;

    // Preserve any user-provided `RUST_LOG` directives for
    // `agaric` / `frontend`. The log layers (stderr + file) default to `info`.
    // `EnvFilter` is not `Clone`, so build the directive string once and mint a
    // fresh filter per layer (each layer now carries its OWN filter — see the
    // registry composition below — instead of one global filter).
    //
    // #3852 adds the discovery crate at `debug`, and PR #4034 scoped it to the
    // platform that has no other way to ask for it. `swarm_discovery` is the only
    // discovery Agaric has, and every diagnostic that distinguishes "the LAN is
    // quiet" from "this device cannot open a multicast socket" — `could not join
    // multicast group`, `error sending mDNS`, the per-packet receive lines — is
    // emitted at `debug`. On Android, where #3852 was found on a release build,
    // there is no practical way for a user to set `RUST_LOG`, so a default that
    // hides those lines hides them on the one platform that needs them.
    // Everywhere else `RUST_LOG=swarm_discovery=debug` is available and the
    // default is not paid for. `MDNS_DEBUG_BY_DEFAULT` carries the full
    // argument, including why the other three ways of scoping it were rejected.
    //
    // The cost where it IS on, stated plainly because the note below is
    // about exactly this: a `debug` directive on ANY target raises the
    // registry's global max level to DEBUG, so `debug!` callsites elsewhere in
    // `agaric` start evaluating their (per-layer, rejecting) filter instead of
    // being skipped at the callsite. That is the same level the OTel layer
    // already asks for whenever observability is enabled. An operator who wants
    // the quieter shape can set `RUST_LOG=swarm_discovery=warn`, which
    // `build_log_directives` honours — a user directive for a target always
    // wins over the default.
    let defaults = log_layer_defaults(MDNS_DEBUG_BY_DEFAULT);
    let rust_log = std::env::var("RUST_LOG").unwrap_or_default();
    let directives = build_log_directives(&rust_log, &defaults);

    // Install the `log` → `tracing` bridge, so that records emitted
    // through the `log` facade by dependencies are not silently discarded. See
    // `init_log_bridge` for why this is a bug fix and not a nicety, and why its
    // ceiling tracks the filter built just above rather than being a constant.
    init_log_bridge(if directives_admit_mdns_debug(&directives) {
        tracing_log::log::LevelFilter::Debug
    } else {
        tracing_log::log::LevelFilter::Info
    });

    // Initialize tracing-appender using the OS-correct
    // `app_data_dir` so the on-disk log files resolve to the same path
    // on every platform (Linux, macOS, Windows, Android).
    let log_dir = log_dir_for_app_data(app_data_dir);

    // Daily rotation with a hard cap on retained files: the appender
    // enforces retention continuously, so the file count cannot grow
    // unbounded between boots and no separate sweep is needed.
    //
    // `tracing-appender` has no per-file size cap, so a single bad day
    // can spike a file beyond expectations; the `retry_queue_giveup` job
    // prevents the noisy-warn-storm class at its root.
    //
    // A read-only / full disk must not abort boot:
    // `build_log_file_appender` degrades to `None`, and the
    // file layer below is simply omitted so the app keeps running
    // with stderr-only logging.
    let (non_blocking, log_guard) = match build_log_file_appender(&log_dir) {
        Some(file_appender) => {
            let (nb, guard) = tracing_appender::non_blocking(file_appender);
            (Some(nb), Some(guard))
        }
        None => (None, None),
    };

    // The fallback is the same defaults with the user's `RUST_LOG` dropped —
    // derived, not a hand-copied literal, so it cannot drift away from the
    // defaults above the way a duplicated string would.
    let make_log_filter = || {
        EnvFilter::try_new(&directives)
            .unwrap_or_else(|_| EnvFilter::new(build_log_directives("", &defaults)))
    };
    let stderr_log = std::env::var("AGARIC_STDERR_LOG").unwrap_or_default();
    let (stderr_filter, stderr_log_error) = stderr_log_filter(&stderr_log, make_log_filter);

    // The OTel trace layer captures at `debug` (default), so the
    // dispatch-time `ipc::request::run` span (Tauri `tracing` feature; target
    // `agaric_lib::…`, debug level) is recorded and carries the frontend
    // `traceparent` parent into the async command future. RUST_LOG still
    // overrides. This is a SEPARATE, more permissive filter from the log layers'
    // `info`, and it is attached only when the OTel layers exist (below) so it
    // never raises the registry's max level — and thus never makes debug spans
    // (e.g. the op-hash spans) evaluate — when observability is off.
    let otel_directives =
        build_log_directives(&rust_log, &[("agaric", "debug"), ("frontend", "info")]);
    let otel_filter = EnvFilter::try_new(&otel_directives)
        .unwrap_or_else(|_| EnvFilter::new("agaric=debug,frontend=info"));

    // The file appender emits JSON-per-line so
    // the deny-list redaction pipeline (`bug_report::redact_line`)
    // engages on `agaric.log` content. The stderr layer stays in the
    // human-readable text format for live dev debugging — only the
    // bug-report bundle (built from `agaric.log`) needs the JSON
    // structure for safe-token-based redaction.
    //
    // Note: `agaric.log` is now JSON-per-line. Read it with `jq`:
    //   tail -f agaric.log | jq
    // or any structured-log viewer.
    // The JSON file layer is present only when the on-disk
    // appender was successfully built; `Option<Layer>` is a no-op
    // layer when `None`, so the stderr layer always runs and the
    // app stays usable on a read-only / full disk.
    let file_layer = non_blocking.map(|nb| {
        tracing_subscriber::fmt::layer()
            .json()
            .with_writer(nb)
            .with_ansi(false)
    });

    // OpenTelemetry traces + span-correlated logs to LOCAL FILES only (zero
    // egress), gated OFF by default (AGARIC_OTEL unset).
    // `obs.layers` is a `Vec<Box<dyn Layer<Registry>>>` (the trace bridge plus,
    // when its sink built, the logs bridge); an empty `Vec` is a no-op on the
    // registry, so when observability is disabled the subscriber chain is
    // unchanged.
    let obs_config = agaric_observability::ObservabilityConfig::from_env();
    // Wire the materializer's process-global counter readers into the
    // observability crate so its observable counters can surface them without
    // that leaf crate depending up on the materializer.
    let obs = agaric_observability::init(
        &log_dir,
        &obs_config,
        agaric_observability::MaterializerCounters {
            sql_only_fallback: materializer::sql_only_fallback_count,
        },
    );
    let obs_guard = obs.guard;
    let obs_enabled = !obs.layers.is_empty();

    // The OTel layers are `Box<dyn Layer<Registry>>`, so they must be added
    // directly onto the bare `Registry` (each implements `Layer` only for that
    // exact subscriber type, not for an already-`Layered` one). A `Vec` of them
    // is itself one `Layer<Registry>`; it carries its own `debug` filter and is
    // added first. The stderr + file layers each carry their own filter.
    // `Option::then` attaches the OTel layers (with the debug filter) ONLY when
    // they exist — when disabled this is `None`, a no-op that leaves the
    // registry's max level at `info` so debug callsites stay free.
    let otel_layers = obs_enabled.then(|| obs.layers.with_filter(otel_filter));
    tracing_subscriber::registry()
        .with(otel_layers)
        .with(
            tracing_subscriber::fmt::layer()
                .with_writer(std::io::stderr)
                .with_filter(stderr_filter),
        )
        .with(file_layer.map(|f| f.with_filter(make_log_filter())))
        // NOT `.init()`. `SubscriberInitExt::init` sets the global default
        // subscriber and then installs `LogTracer` a second time, at the
        // registry's own max level — and it `expect()`s on the result. Since
        // `init_log_bridge` above has already installed the bridge (with the
        // capped level that is the entire point of that function), that second
        // install always returns `SetLoggerError`, so `.init()` panicked on
        // every boot. `try_init` sets the global default FIRST and only
        // then attempts the bridge, so an `Err` here means exactly one thing:
        // the subscriber is live and the bridge we deliberately installed
        // ourselves is still the one in place.
        .try_init()
        .ok();

    manage_logging_guards(
        app,
        &log_dir,
        &obs_config,
        obs_enabled,
        log_guard,
        obs_guard,
        stderr_log_error,
    );
}

/// The first seven characters of the commit a CI build was made from (CI sets
/// `GITHUB_SHA` at build time), or `local` for a build made elsewhere.
fn short_commit(sha: Option<&'static str>) -> &'static str {
    sha.map_or("local", |sha| sha.get(..7).unwrap_or(sha))
}

/// The commit this binary was built from, logged beside its version.
pub(crate) fn build_commit() -> &'static str {
    short_commit(option_env!("GITHUB_SHA"))
}

/// How long until the next UTC day starts, when the daily log file rolls over.
fn until_next_utc_day(now: chrono::DateTime<chrono::Utc>) -> std::time::Duration {
    let tomorrow = now
        .date_naive()
        .succ_opt()
        .unwrap_or(chrono::NaiveDate::MAX);
    (tomorrow.and_time(chrono::NaiveTime::MIN).and_utc() - now)
        .to_std()
        .unwrap_or_default()
}

/// Logs the version and commit again once each UTC day starts, so a log file
/// the app rolled into while running names its build as the boot line does.
/// Checked at least hourly, as a suspended machine's timers fall behind.
pub(crate) async fn log_build_each_day() {
    let mut logged = chrono::Utc::now().date_naive();
    loop {
        let wait = until_next_utc_day(chrono::Utc::now()).min(std::time::Duration::from_secs(3600));
        tokio::time::sleep(wait).await;
        let today = chrono::Utc::now().date_naive();
        if today != logged {
            logged = today;
            tracing::info!(
                version = env!("CARGO_PKG_VERSION"),
                commit = build_commit(),
                "log day started"
            );
        }
    }
}

/// The `log` → `tracing` bridge, and the filter that lets the bridged
/// records through.
#[cfg(test)]
mod log_bridge_tests {
    use super::{
        build_log_directives, directives_admit_mdns_debug, init_log_bridge, log_layer_defaults,
    };

    /// Until a global `log` logger exists, `log::max_level()` is `Off` and
    /// EVERY `log::debug!` in every dependency short-circuits inside the macro
    /// — the record is never even constructed. That is the state Agaric shipped
    /// in, and it is why `mdns-sd`'s socket/send diagnostics were unreachable
    /// no matter what filter was configured. The discovery crate now
    /// reports through `tracing`; the bridge stays for any other `log`-facade
    /// dependency.
    ///
    /// nextest runs each test in its own process, so the pre-init reading below
    /// is the real boot-time state and not another test's leftovers.
    #[test]
    fn init_log_bridge_makes_log_crate_records_reachable() {
        use tracing_log::log::LevelFilter;

        let before = tracing_log::log::max_level();
        init_log_bridge(LevelFilter::Debug);
        let after = tracing_log::log::max_level();

        assert!(
            after >= LevelFilter::Debug,
            "after init_log_bridge, a dependency's `log::debug!` records must at least be \
             constructed and offered to `tracing`; max_level was {before:?} before and \
             {after:?} after"
        );
        assert_eq!(
            after,
            LevelFilter::Debug,
            "the bridge must honour the ceiling it is given: `LogTracer::init()` would set \
             Trace, making every dependency's `log::trace!` record be constructed and \
             dispatched into `tracing` only for the layers' EnvFilter to drop it. max_level \
             was {before:?} before and {after:?} after"
        );
    }

    /// Boot ordering: `init_log_bridge` runs BEFORE the subscriber is installed,
    /// so by the time the registry goes in, a global `log` logger already exists.
    /// `SubscriberInitExt::init` `expect()`s on installing its own bridge on top
    /// of that, so it panicked before the first window ever appeared — every
    /// launch, every platform. This asserts the surviving half: the subscriber
    /// must end up installed, and the second bridge install must be a tolerated
    /// `Err` rather than an abort.
    ///
    /// nextest runs each test in its own process, so this is a real boot
    /// sequence and not a fight with another test's globals.
    #[test]
    fn installing_the_subscriber_after_the_bridge_does_not_abort_boot() {
        use tracing_subscriber::layer::SubscriberExt;
        use tracing_subscriber::util::SubscriberInitExt;

        init_log_bridge(tracing_log::log::LevelFilter::Info);

        let result = tracing_subscriber::registry()
            .with(tracing_subscriber::fmt::layer().with_writer(std::io::stderr))
            .try_init();

        assert!(
            result.is_err(),
            "guard on the premise: with the bridge already installed, the subscriber's own \
             `LogTracer` install must fail — if this ever passes, the `.ok()` in `init_logging` \
             is swallowing something else"
        );
        assert!(
            tracing::dispatcher::has_been_set(),
            "`try_init` sets the global default BEFORE attempting the bridge, so a boot that \
             tolerates the bridge error must still come up with a live subscriber; without one, \
             every `tracing` event in the process is dropped"
        );
    }

    /// A record still has to pass the subscriber's `EnvFilter`. With only
    /// `agaric` / `frontend` directives, every `swarm_discovery` event is
    /// rejected for having no matching directive. This is the shape Android
    /// boots with, asserted from any host because the gate is a parameter.
    #[test]
    fn the_android_default_log_filter_admits_swarm_discovery_at_debug() {
        let directives = build_log_directives("", &log_layer_defaults(true));
        assert!(
            directives.contains("swarm_discovery=debug"),
            "on the platform with no RUST_LOG, the default directives must admit the \
             discovery crate's debug diagnostics (multicast-join and send failures are all \
             emitted at debug), got: {directives}"
        );
        assert!(
            tracing_subscriber::EnvFilter::try_new(&directives).is_ok(),
            "the default directive string must parse as an EnvFilter, got: {directives}"
        );
        assert!(
            directives_admit_mdns_debug(&directives),
            "the bridge ceiling is derived from this string; it must read the directive it \
             just built, got: {directives}"
        );
    }

    /// The scoping this whole gate exists for (PR #4034 note 5): off Android,
    /// `swarm_discovery=debug` is NOT a default, so it does not stream into a
    /// JSON log file that has no per-file size cap (#157 sub-item D) on every
    /// desktop install that never asked for it.
    ///
    /// Asserted through the constant the production path actually reads, so a
    /// widened `cfg!` — say back to an unconditional `true` — reddens here on
    /// every non-Android CI runner rather than shipping quietly.
    #[test]
    #[cfg(not(target_os = "android"))]
    fn mdns_debug_is_not_a_default_off_android() {
        use super::MDNS_DEBUG_BY_DEFAULT;

        // Asserted through the directive string rather than on the constant
        // directly: `assert!(!MDNS_DEBUG_BY_DEFAULT)` is a constant assertion
        // clippy rejects, and this form checks the thing that actually ships —
        // what the production subscriber is handed.
        let directives = build_log_directives("", &log_layer_defaults(MDNS_DEBUG_BY_DEFAULT));
        assert!(
            !directives.contains("swarm_discovery"),
            "no discovery directive may be shipped by default off Android, got: {directives}"
        );
        assert!(
            !directives_admit_mdns_debug(&directives),
            "and the log bridge must therefore stay below Debug, so a `log`-facade \
             dependency's `debug!` calls short-circuit instead of being built and dropped, \
             got: {directives}"
        );
    }

    /// The default being off must not put the diagnostics out of reach: on
    /// every platform that has an environment, asking for them by name still
    /// works, and the bridge ceiling rises with the filter.
    #[test]
    fn an_operator_can_still_opt_in_off_android() {
        let directives = build_log_directives("swarm_discovery=debug", &log_layer_defaults(false));
        assert!(
            directives.contains("swarm_discovery=debug"),
            "RUST_LOG=swarm_discovery=debug must survive into the layer filter, got: \
             {directives}"
        );
        assert!(
            directives_admit_mdns_debug(&directives),
            "and must raise the log bridge's ceiling, or the records it asks for are \
             short-circuited before they are built, got: {directives}"
        );
    }

    /// Submodule directives count too — `tracing` targets are module paths, so
    /// an operator naming `swarm_discovery::socket` is asking for discovery
    /// diagnostics.
    #[test]
    fn a_submodule_directive_raises_the_bridge_ceiling() {
        assert!(
            directives_admit_mdns_debug("agaric=info,swarm_discovery::socket=debug"),
            "a submodule directive must be recognised"
        );
        assert!(
            !directives_admit_mdns_debug("agaric=debug,frontend=info,swarm_discovery_helper=debug"),
            "a target that merely starts with the same letters must not"
        );
        assert!(
            !directives_admit_mdns_debug("swarm_discovery=warn"),
            "a directive that rejects debug must not raise the ceiling"
        );
    }

    /// An operator who finds mDNS debug noisy must be able to turn it down, and
    /// the existing "user directive wins" rule is what makes the Android
    /// default safe to ship. Falsifying this would mean `RUST_LOG` could not
    /// quiet it.
    #[test]
    fn a_user_rust_log_directive_still_overrides_the_mdns_default() {
        let directives = build_log_directives("swarm_discovery=warn", &log_layer_defaults(true));
        assert!(
            directives.contains("swarm_discovery=warn"),
            "the operator's directive must be preserved, got: {directives}"
        );
        assert!(
            !directives.contains("swarm_discovery=debug"),
            "the default must NOT be appended alongside the operator's, got: {directives}"
        );
    }
}

/// `AGARIC_STDERR_LOG` moves the console's level without moving the file's.
#[cfg(test)]
mod stderr_log_filter_tests {
    use super::{BASE_LOG_LAYER_DEFAULTS, build_log_directives, stderr_log_filter};
    use tracing::Level;
    use tracing_subscriber::EnvFilter;
    use tracing_subscriber::layer::SubscriberExt;

    fn file_filter() -> EnvFilter {
        EnvFilter::new(build_log_directives("", BASE_LOG_LAYER_DEFAULTS))
    }

    #[test]
    fn unset_keeps_the_file_filter() {
        let (stderr, error) = stderr_log_filter("", file_filter);
        assert!(error.is_none());
        assert_eq!(stderr.to_string(), file_filter().to_string());
    }

    #[test]
    fn warn_drops_an_info_event_the_file_keeps() {
        let (stderr, error) = stderr_log_filter("warn", file_filter);
        assert!(error.is_none());
        let console = tracing_subscriber::registry().with(stderr);
        let file = tracing_subscriber::registry().with(file_filter());
        assert!(!tracing::subscriber::with_default(console, || {
            tracing::enabled!(target: "agaric_store::cache", Level::INFO)
        }));
        assert!(tracing::subscriber::with_default(file, || {
            tracing::enabled!(target: "agaric_store::cache", Level::INFO)
        }));
    }

    #[test]
    fn an_invalid_value_falls_back_to_the_file_filter() {
        let (stderr, error) = stderr_log_filter("agaric=loud", file_filter);
        assert!(error.is_some());
        assert_eq!(stderr.to_string(), file_filter().to_string());
    }
}

/// #4080 Tier 1 — the boot path itself, not the pieces it is made of.
///
/// `init_logging` is reachable only from Tauri's setup hook, so until this
/// module existed the whole sequence — bridge install, appender build, registry
/// composition, subscriber install — ran for the first time on a user's
/// machine. 0.9.7 shipped a build that aborted there on every launch, on every
/// platform, with the entire Rust suite green and four release jobs reporting
/// success. The tests above cover the halves in isolation; this one runs the
/// sequence.
#[cfg(test)]
mod boot_path_tests {
    /// Drives the real `init_logging` against a mock app and a throwaway
    /// app-data dir. Pre-#4079 this call aborted the process with
    /// `SetLoggerError`, so the assertions below are almost incidental — the
    /// load-bearing claim is that the call returns at all.
    ///
    /// nextest runs each test in its own process, so this is a real boot from
    /// clean globals and not a fight with another test's logger.
    #[test]
    fn init_logging_completes_the_real_boot_sequence() {
        let app = tauri::test::mock_app();
        let dir = tempfile::tempdir().expect("throwaway app-data dir");

        // Pre-#4079 this panicked instead of returning.
        super::init_logging(&app, dir.path());

        assert!(
            tracing::dispatcher::has_been_set(),
            "boot must leave a live global subscriber behind; without one every `tracing` \
             event in the process is dropped and the app runs blind"
        );
        assert!(
            super::log_dir_for_app_data(dir.path()).is_dir(),
            "boot must create the log directory beneath the app-data dir it was handed, or \
             `agaric.log` and the bug-report bundle both resolve to a path that does not exist"
        );
    }
}

#[cfg(test)]
mod build_identity_tests {
    use std::time::Duration;

    use chrono::TimeZone;

    use super::{short_commit, until_next_utc_day};

    #[test]
    fn a_ci_sha_is_cut_to_seven_characters_and_a_local_build_says_so() {
        assert_eq!(
            short_commit(Some("80cabd336a1b2c3d4e5f60718293a4b5c6d7e8f9")),
            "80cabd3"
        );
        assert_eq!(short_commit(Some("80cab")), "80cab");
        assert_eq!(short_commit(None), "local");
    }

    #[test]
    fn the_next_utc_day_is_counted_from_now() {
        let late = chrono::Utc
            .with_ymd_and_hms(2026, 12, 3, 23, 59, 30)
            .unwrap();
        assert_eq!(until_next_utc_day(late), Duration::from_secs(30));
        let midnight = chrono::Utc.with_ymd_and_hms(2026, 12, 3, 0, 0, 0).unwrap();
        assert_eq!(until_next_utc_day(midnight), Duration::from_secs(86_400));
    }
}

#[cfg(test)]
mod log_directives_tests {
    use super::{build_log_directives, has_directive_for_target};

    const DEFAULTS: &[(&str, &str)] = &[("agaric", "info"), ("frontend", "info")];

    #[test]
    fn empty_input_yields_only_defaults() {
        let out = build_log_directives("", DEFAULTS);
        assert_eq!(out, "agaric=info,frontend=info");
    }

    #[test]
    fn whitespace_only_input_is_treated_as_empty() {
        let out = build_log_directives("   \t\n", DEFAULTS);
        assert_eq!(out, "agaric=info,frontend=info");
    }

    #[test]
    fn user_agaric_directive_overrides_default() {
        // RUST_LOG=agaric=error — user wants agaric at error.
        let out = build_log_directives("agaric=error", DEFAULTS);
        assert!(
            out.contains("agaric=error"),
            "user directive must be preserved, got: {out}"
        );
        assert!(
            !out.contains("agaric=info"),
            "default agaric=info must NOT be appended when user specified a directive for agaric, got: {out}"
        );
        // frontend default still applies.
        assert!(
            out.contains("frontend=info"),
            "frontend default should still be appended, got: {out}"
        );
    }

    #[test]
    fn user_frontend_directive_overrides_default() {
        let out = build_log_directives("frontend=trace", DEFAULTS);
        assert!(out.contains("frontend=trace"), "got: {out}");
        assert!(!out.contains("frontend=info"), "got: {out}");
        assert!(out.contains("agaric=info"), "got: {out}");
    }

    #[test]
    fn unrelated_user_directive_preserves_all_defaults() {
        let out = build_log_directives("sqlx=trace", DEFAULTS);
        assert!(out.contains("sqlx=trace"), "got: {out}");
        assert!(out.contains("agaric=info"), "got: {out}");
        assert!(out.contains("frontend=info"), "got: {out}");
    }

    #[test]
    fn submodule_directive_counts_as_target_override() {
        // User pins agaric::db=trace — they care about the agaric crate,
        // so we must not clobber it with the default agaric=info.
        let out = build_log_directives("agaric::db=trace", DEFAULTS);
        assert!(out.contains("agaric::db=trace"), "got: {out}");
        assert!(!out.contains("agaric=info"), "got: {out}");
        // frontend default should still apply since user didn't mention it.
        assert!(out.contains("frontend=info"), "got: {out}");
    }

    #[test]
    fn bare_level_does_not_suppress_defaults() {
        // RUST_LOG=warn is a global level directive, not target-specific.
        // Defaults should still be appended (they're more specific and win
        // for agaric/frontend as intended).
        let out = build_log_directives("warn", DEFAULTS);
        assert!(out.contains("warn"), "got: {out}");
        assert!(out.contains("agaric=info"), "got: {out}");
        assert!(out.contains("frontend=info"), "got: {out}");
    }

    #[test]
    fn multiple_user_directives_preserved() {
        let out = build_log_directives("agaric=error,frontend=debug,sqlx=warn", DEFAULTS);
        assert!(out.contains("agaric=error"), "got: {out}");
        assert!(out.contains("frontend=debug"), "got: {out}");
        assert!(out.contains("sqlx=warn"), "got: {out}");
        assert!(!out.contains("agaric=info"), "got: {out}");
        assert!(!out.contains("frontend=info"), "got: {out}");
    }

    #[test]
    fn output_parses_as_valid_env_filter() {
        // A smoke test: whatever build_log_directives returns must parse as
        // a tracing_subscriber EnvFilter, otherwise the fallback path is
        // the only protection against panics in `run()`.
        let cases = [
            "",
            "agaric=error",
            "frontend=trace",
            "agaric::db=trace,sqlx=warn",
            "info",
            "   ",
        ];
        for input in cases {
            let out = build_log_directives(input, DEFAULTS);
            let result = tracing_subscriber::EnvFilter::try_new(&out);
            assert!(
                result.is_ok(),
                "build_log_directives({input:?}) produced invalid EnvFilter string: {out}"
            );
        }
    }

    #[test]
    fn has_directive_for_target_positive_cases() {
        assert!(has_directive_for_target("agaric=info", "agaric"));
        assert!(has_directive_for_target("agaric", "agaric"));
        assert!(has_directive_for_target("agaric::db=trace", "agaric"));
        assert!(has_directive_for_target("sqlx=warn,agaric=debug", "agaric"));
        assert!(has_directive_for_target(
            "agaric[span_field]=debug",
            "agaric"
        ));
    }

    #[test]
    fn has_directive_for_target_negative_cases() {
        assert!(!has_directive_for_target("", "agaric"));
        assert!(!has_directive_for_target("info", "agaric"));
        assert!(!has_directive_for_target("sqlx=warn", "agaric"));
        // Bare level — not a target directive.
        assert!(!has_directive_for_target("debug", "agaric"));
        // Different target that happens to share a prefix substring.
        assert!(!has_directive_for_target("agaric_extras=trace", "agaric"));
    }

    /// I-Core-6: a directive like `agaric_extras=trace` must NOT be treated
    /// as targeting the `agaric` crate. The prefix check in
    /// `has_directive_for_target` uses `"agaric::"` (with `::`) as the
    /// submodule boundary, so `agaric_extras` correctly fails the match.
    /// The existing `unrelated_user_directive_preserves_all_defaults` test
    /// only exercises `sqlx=trace`; this test pins the namespace-prefix
    /// collision case specifically — both at the predicate level and end
    /// to end through `build_log_directives`, so the `agaric=info` default
    /// is still appended even when the user filter contains a name that
    /// merely starts with `agaric`.
    #[test]
    fn build_log_directives_preserves_default_under_namespace_prefix_collision_i_core_6() {
        // Predicate-level: `agaric_extras` is a different crate from `agaric`.
        assert!(
            !has_directive_for_target("agaric_extras=trace", "agaric"),
            "I-Core-6: `agaric_extras=trace` is a different crate and must \
             not satisfy `has_directive_for_target(_, \"agaric\")`"
        );

        // End-to-end: the `agaric=info` default must still be appended.
        let out = build_log_directives("agaric_extras=trace", DEFAULTS);
        assert!(
            out.contains("agaric_extras=trace"),
            "I-Core-6: user directive `agaric_extras=trace` must be preserved, got: {out}"
        );
        assert!(
            out.contains("agaric=info"),
            "I-Core-6: `agaric=info` default must still be appended when the \
             only user directive is `agaric_extras=trace` (prefix-only collision), got: {out}"
        );
        assert!(
            out.contains("frontend=info"),
            "I-Core-6: unrelated `frontend=info` default must also still be appended, got: {out}"
        );
    }

    /// I-Core-6: positive coverage that an exact-target directive
    /// (`agaric=trace`) IS recognised by `has_directive_for_target` and
    /// causes `build_log_directives` to drop the matching default — the
    /// user override wins, no duplicate `agaric=info` is appended. This
    /// pairs with the prefix-collision negative test above to pin both
    /// halves of the `has_directive_for_target` contract.
    #[test]
    fn build_log_directives_recognises_exact_target_match_i_core_6() {
        // Predicate-level: an exact target match must be recognised.
        assert!(
            has_directive_for_target("agaric=trace", "agaric"),
            "I-Core-6: exact target `agaric=trace` must satisfy \
             `has_directive_for_target(_, \"agaric\")`"
        );

        // End-to-end: the user override wins; no duplicate default is added.
        let out = build_log_directives("agaric=trace", DEFAULTS);
        assert!(
            out.contains("agaric=trace"),
            "I-Core-6: user override `agaric=trace` must be preserved, got: {out}"
        );
        assert!(
            !out.contains("agaric=info"),
            "I-Core-6: `agaric=info` default must NOT be appended when the \
             user has already set `agaric=trace`, got: {out}"
        );
        // Sanity: unrelated default still applies.
        assert!(
            out.contains("frontend=info"),
            "I-Core-6: unrelated `frontend=info` default must still be appended, got: {out}"
        );
    }
}

// ===========================================================================
// Log_dir_for_app_data helper tests
// ===========================================================================
//
// This helper is used by the tracing-appender setup in `run()` (and by
// `src/commands/bug_report.rs` when locating logs for a bug report). These
// tests pin down the invariant: it MUST resolve to "<app_data_dir>/logs"
// regardless of platform. Before this was fixed, `run()` hard-coded a Linux
// XDG path instead of using Tauri's OS-correct resolver, so the on-disk log
// location drifted from the app-data directory on macOS / Windows.

#[cfg(test)]
mod log_dir_tests {
    use super::{build_log_file_appender, log_dir_for_app_data};
    use std::path::Path;
    use tempfile::TempDir;

    /// A writable log dir yields a real appender (the happy path
    /// that keeps file logging on).
    #[test]
    fn writable_log_dir_builds_appender() {
        let tmp = TempDir::new().expect("temp dir");
        let log_dir = tmp.path().join("logs");
        let appender = build_log_file_appender(&log_dir);
        assert!(
            appender.is_some(),
            "a writable log dir must yield a file appender"
        );
        assert!(log_dir.exists(), "create_dir_all must have run");
    }

    /// An unwritable log dir must DEGRADE (return `None`) rather than
    /// panic/abort. Pre-#635 this path hit `.expect(..)` before the tracing
    /// subscriber existed, killing the app silently under the abort profile.
    ///
    /// We make the PARENT read-only so `create_dir_all(parent/logs)` fails,
    /// then assert the helper returns `None` instead of unwinding.
    #[cfg(unix)]
    #[test]
    fn unwritable_log_dir_degrades_without_panic() {
        use std::os::unix::fs::PermissionsExt;

        let tmp = TempDir::new().expect("temp dir");
        let parent = tmp.path().join("readonly");
        std::fs::create_dir(&parent).expect("create parent");

        // 0o500 = r-x------ : the parent can be traversed but not written,
        // so creating a child `logs/` subdirectory is denied.
        let mut perms = std::fs::metadata(&parent).unwrap().permissions();
        perms.set_mode(0o500);
        std::fs::set_permissions(&parent, perms).expect("chmod readonly");

        // Root bypasses DAC permission checks (CAP_DAC_OVERRIDE), so on a
        // uid-0 runner (container/sandbox) the 0o500 parent is still
        // writable and the unwritable-dir premise doesn't hold. Probe the
        // actual effect instead of assuming it: if this write succeeds,
        // skip rather than fail on an environment artifact.
        if std::fs::write(parent.join(".dac-probe"), b"x").is_ok() {
            eprintln!(
                "skipping unwritable_log_dir_degrades_without_panic: \
                 0o500 parent is still writable (running as root?)"
            );
            return;
        }

        let log_dir = parent.join("logs");
        let appender = build_log_file_appender(&log_dir);

        // Restore write perms so TempDir cleanup can remove the dir.
        let mut perms = std::fs::metadata(&parent).unwrap().permissions();
        perms.set_mode(0o700);
        let _ = std::fs::set_permissions(&parent, perms);

        assert!(
            appender.is_none(),
            "an unwritable log dir must degrade to None, not panic"
        );
    }

    #[test]
    fn log_dir_for_app_data_appends_logs_subdir() {
        let app_data = Path::new("/tmp/agaric-test-data");
        let log_dir = log_dir_for_app_data(app_data);
        assert_eq!(
            log_dir,
            Path::new("/tmp/agaric-test-data/logs"),
            "log directory must be <app_data_dir>/logs"
        );
    }

    #[test]
    fn log_dir_for_app_data_preserves_base_directory() {
        // The helper must never mutate the app_data_dir (no `../` etc).
        let app_data = Path::new("/var/mobile/Containers/Data/Application/XYZ/Data/com.agaric");
        let log_dir = log_dir_for_app_data(app_data);
        assert!(
            log_dir.starts_with(app_data),
            "log dir must start with app_data_dir, got {log_dir:?}"
        );
        assert!(
            log_dir.ends_with("logs"),
            "log dir must end with 'logs', got {log_dir:?}"
        );
    }

    /// The log-dir divergence guard, re-pointed at the pair that
    /// still exists.
    ///
    /// `log_dir_for_app_data` is a single source of truth precisely because
    /// two independent paths have to land on the same directory: `init_logging`
    /// WRITES the rolling log file beneath it, and `commands::bug_report` READS
    /// that file back out of it. The original version of this test guarded the
    /// pair `run()` / `get_log_dir`. #3240 deleted `get_log_dir`, and what was
    /// left asserted `<app_data>/logs` a second time — a restatement of
    /// `log_dir_for_app_data_appends_logs_subdir`, not a guard.
    ///
    /// Asserting that both callers invoke the same helper would be vacuous:
    /// textually, they already do. What can actually drift is everything the
    /// two sides own SEPARATELY — the appender's rotation + `filename_prefix`
    /// on the write side (which yields `agaric.log.YYYY-MM-DD`; #4127 fixed
    /// the read side, which used to look for a plain `agaric.log` FIRST and
    /// only reached the real name through a "fallback" branch) against the
    /// filenames `recent_errors_from_log_dir` looks for, and either side
    /// deriving its app-data directory by a different route. So this test
    /// drives the real
    /// write path and then the real read path over the SAME app-data
    /// directory, and asserts the second one finds what the first one wrote.
    ///
    /// The failure mode it exists to catch is silent: no error anywhere, just
    /// bug reports that ship with no logs in them.
    ///
    /// `init_logging` installs the process-global subscriber, so this test
    /// needs a clean process — which nextest, the arbiter here, gives every
    /// test. The precondition is asserted rather than assumed so a
    /// shared-process runner fails with the reason instead of a mystery.
    #[test]
    fn log_dir_write_path_and_bug_report_read_path_agree() {
        assert!(
            !tracing::dispatcher::has_been_set(),
            "this test needs a clean process: it installs the global subscriber via the real \
             `init_logging`, and a subscriber set by an earlier test in the same process would \
             swallow the probe line and make the assertions below meaningless"
        );

        let app = tauri::test::mock_app();
        let app_data = TempDir::new().expect("app-data dir");
        let device_id = "logdir-contract-device";

        // WRITE path: the real boot sequence, pointed at `app_data`. It picks
        // the directory, the filename, and the rotation scheme.
        super::init_logging(&app, app_data.path());
        tracing::error!("bug-report log-dir contract probe");

        // READ path: the real bug-report entry point, handed the SAME app-data
        // directory and left to locate the logs on its own.
        let read_back = || {
            crate::commands::collect_bug_report_metadata_inner(
                app_data.path(),
                device_id.to_owned(),
                None,
                &[],
                None,
                None,
            )
            .expect("bug-report metadata collection must succeed")
            .recent_errors
        };

        // The non-blocking appender hands the line to a worker thread, so poll
        // for it instead of guessing a sleep duration. Measured: the very first
        // `read_back()` already sees the line (whole test < 0.1s), so 5s is
        // ~60x headroom and also caps what a genuine regression costs.
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        let mut found = read_back();
        while found.is_empty() && std::time::Instant::now() < deadline {
            std::thread::sleep(std::time::Duration::from_millis(25));
            found = read_back();
        }

        assert!(
            !found.is_empty(),
            "the bug-report read path found no ERROR lines under {} even though the real \
             `init_logging` write path had just logged one there — the two paths have diverged \
             and every bug report from this build ships with empty logs",
            app_data.path().display()
        );

        // Negative control: the read path is genuinely resolving the directory
        // from the app-data dir it was handed, not finding logs regardless.
        let unrelated = TempDir::new().expect("unrelated app-data dir");
        let from_elsewhere = crate::commands::collect_bug_report_metadata_inner(
            unrelated.path(),
            device_id.to_owned(),
            None,
            &[],
            None,
            None,
        )
        .expect("bug-report metadata collection must succeed")
        .recent_errors;
        assert!(
            from_elsewhere.is_empty(),
            "a different app-data dir must yield no log lines, otherwise the positive assertion \
             above proves nothing about which directory was read; got {from_elsewhere:?}"
        );
    }
}
