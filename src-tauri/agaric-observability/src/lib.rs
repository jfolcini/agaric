// Test bodies are exempt from the 70-code-line ceiling and the `debug_assert!`
// ban; production functions over the ceiling carry `#[expect]` so the marker
// expires when the function is split (#4639).
#![cfg_attr(test, allow(clippy::too_many_lines, clippy::disallowed_macros))]
//! OpenTelemetry observability for the Agaric backend (issue #2110, M1a + M1b).
//!
//! This module turns the `tracing` spans **and** events emitted by backend
//! commands into OpenTelemetry traces (M1a) and span-correlated logs (M1b) and
//! writes both to LOCAL FILES. It plugs into the existing `init_logging`
//! subscriber chain in `lib.rs` as a small set of optional
//! `tracing_subscriber::Layer`s, and a Drop-guard flushes both pipelines on
//! exit (mirroring `LogGuard`).
//!
//! # Architecture
//!
//! ```text
//!   #[instrument] commands ──► tracing ──► Registry
//!                                            ├─ EnvFilter (RUST_LOG / agaric=info)
//!                                            ├─ stderr fmt layer        (unchanged)
//!                                            ├─ JSON file layer         (unchanged)
//!                                            ├─ OTel trace layer (spans)
//!                                            │      │  tracing-opentelemetry
//!                                            │      ▼
//!                                            │   SdkTracerProvider
//!                                            │     ├─ Resource(service.name/version)
//!                                            │     ├─ ParentBased(TraceIdRatio) sampler
//!                                            │     └─ BatchSpanProcessor ─► FileSpanExporter
//!                                            │                                 └─► traces/*.log
//!                                            └─ OTel logs bridge (events, M1b)
//!                                                   │  opentelemetry-appender-tracing
//!                                                   ▼
//!                                                SdkLoggerProvider
//!                                                  ├─ Resource(service.name/version)
//!                                                  └─ BatchLogProcessor ──► FileLogExporter
//!                                                                              └─► otel-logs/*.log
//! ```
//!
//! Span↔log correlation is automatic: the trace layer activates each span's
//! OTel context as *current* on enter, and the SDK logger stamps every bridged
//! event with that active span's trace + span id.
//!
//! Submodules: [`config`] (pure env parsing), [`exporter`] (the only place that
//! knows the span/log on-disk formats + owns the shared rolling-file sink),
//! [`provider`] (resource + sampler + batch processors for both signals),
//! `layer` (the two tracing↔OTel bridges), [`metrics_exporter`] (the M6
//! local-file metric exporter, reusing the shared sink) + [`metrics`] (the M6
//! meter provider, observable counters over the existing materializer atomics,
//! and latency histograms), [`guard`] (flush all three signals on exit).
//!
//! # M6 metrics (local-file, off by default)
//!
//! ```text
//!   process-global atomics ──► observable counters ┐
//!   record_ipc_duration / _op_apply ──► histograms ┤
//!                                                   ▼
//!                                          SdkMeterProvider
//!                                            ├─ Resource(service.name/version)
//!                                            └─ PeriodicReader (~30s, thread)
//!                                                   └─► FileMetricExporter
//!                                                         └─► metrics/*.log
//! ```
//!
//! The `PeriodicReader` collects on a background `std::thread` (no async
//! runtime, same "no rt-tokio" posture as the batch span/log processors) and
//! drives the local-file exporter — zero egress. The histogram helpers resolve
//! the global meter lazily, so they are unconditional + free when disabled (the
//! global default is a no-op meter).
//!
//! # Three invariants (hard rules)
//!
//! 1. **Zero egress BY DEFAULT.** With the default configuration (env unset),
//!    spans, log records, and metrics go ONLY to local files — nothing leaves
//!    the machine. The SINGLE exception is an OPT-IN, OFF-BY-DEFAULT,
//!    LOOPBACK-ONLY OTLP/HTTP span exporter (M8, #2121): it is built ONLY when
//!    the user sets `AGARIC_OTEL_ENDPOINT` to a loopback collector
//!    (`127.0.0.0/8`, `::1`, or `localhost`), validated IN CODE by
//!    [`config::validate_loopback_endpoint`] — ANY other host (LAN IP, public
//!    host, DNS name) is rejected at parse time, logged, and dropped to
//!    file-only. When enabled it is ADDITIVE: spans fan out to BOTH the local
//!    file and the loopback collector (`otlp` + [`provider`]); the local-file
//!    sink is never replaced. So the default + the privacy promise = local
//!    files only, and a user cannot accidentally egress spans off-machine.
//!    (Logs/metrics OTLP are a deferred follow-up; only traces egress in M8.)
//! 2. **Off by default.** When `AGARIC_OTEL` is unset, [`init`] returns a no-op
//!    `Observability { layers: <empty>, guard: None }`. An empty `Vec<Layer>`
//!    is a no-op on the registry, so the existing logging behaviour is
//!    byte-identical and overhead is ~zero.
//! 3. **PII discipline — with the boundary drawn where it actually holds.**
//!    Span names + attributes carry ONLY opaque ids (ULIDs), enums/op-types,
//!    counts, durations, and booleans. NEVER block `content`, `to_text`,
//!    search query strings, tag names, or property values. This is enforced at
//!    every `#[instrument(... fields(...))]` site — and, since #3317, by a
//!    mechanism rather than a convention: `agaric::commands::observability`'s
//!    `span_fields_stay_on_the_pii_allowlist` test scans every
//!    `#[instrument(... fields(...))]` key, every `...span!` inline field
//!    (the generic `tracing::span!` and all five
//!    `{info,debug,trace,warn,error}_span!` shorthands), and every
//!    `<receiver>.record("key", ...)` call in the workspace against an
//!    opaque-only allowlist. (It exists because the two leak-guard tests at
//!    the bottom of this file only ever inspect spans they build themselves,
//!    so they could not see the real `page_title` attribute #3317 removed.)
//!    #3712 widened it three times over: span-macro inline fields were not
//!    scanned at all, `.record` matched only a binding named exactly `span`,
//!    and the generic `span!` the shorthands expand to was still missed.
//!    Both scans are now deny-by-default — the `.record` scan checks every
//!    receiver and skips only an explicit list confirmed not to be spans, so
//!    the guard no longer rests on what a span binding is called. It is
//!    still a text scan, so a non-literal key and `.record_all(...)` are
//!    outside it.
//!
//!    Two surfaces are deliberately NOT covered by that allowlist, and the
//!    honest statement of the guarantee is:
//!    - Bridged log records (`otel-logs/`) carry arbitrary `tracing` event
//!      fields, and span EVENTS (which `tracing-opentelemetry` folds into the
//!      enclosing span, including the `err` line) carry them too. Both may
//!      contain user content.
//!    - What is guaranteed is therefore CONTAINMENT plus REDACTION AT THE
//!      EGRESS POINTS, not a PII-free pipeline: the local files never leave the
//!      app data dir, the opt-in OTLP path is loopback-validated with redirects
//!      and the system proxy both disabled (`otlp`), and the one path that
//!      hands these files to a third party — the bug-report bundle — redacts
//!      every value deny-by-default (`commands::bug_report`, `LineFormat`).

// The submodules cross-referenced from module docs (here + in the app crate's
// `bug_report` collector, which documents the on-disk sink layout) are `pub mod`
// so those intra-doc links resolve; the rest stay private (their public items
// are re-exported at the crate root below). #2878.
pub mod config;
pub mod exporter;
pub mod guard;
mod ingest;
mod layer;
pub mod metrics;
pub mod metrics_exporter;
// M8 (#2110, #2121) — the opt-in, off-by-default, loopback-only OTLP/HTTP span
// exporter. The ONLY network-egress path in this crate; built only when
// `AGARIC_OTEL_ENDPOINT` resolves to a loopback collector (validated in
// `config::validate_loopback_endpoint`) and additive to the file sink.
mod otlp;
mod propagation;
pub mod provider;
mod sampling;

pub use config::{ObservabilityConfig, from_env};
pub use guard::ObservabilityGuard;
pub use ingest::{FrontendSpan, FrontendSpanIngestor, build_frontend_ingestor};
pub use metrics::MaterializerCounters;
// #2110 M5 — runtime head-sampling toggle. `set_sampling_ratio` is driven by the
// `set_trace_sampling` command (one call toggles backend + frontend); the
// tracer provider uses `RuntimeSampler` (re-exported to `provider`).
pub use sampling::{sampling_ratio, set_sampling_ratio};
// #2110 M6 — the two latency-histogram record helpers. Unconditional + free at
// every call site: when observability is off (the default) the global meter is
// a no-op, so these compile to a couple of moves into a no-op instrument. The
// IPC helper is called from the `lib.rs` invoke wrapper; the apply helper from
// `materializer::handlers::apply::apply_op`.
pub use metrics::{ipc_metrics_enabled, record_ipc_duration, record_op_apply_duration};
pub use propagation::extract_trace_context;

use tracing_subscriber::Layer;
use tracing_subscriber::registry::Registry;

/// The outputs of [`init`]: the OTel `tracing` layers to add to the registry
/// and an optional shutdown guard to place in Tauri managed state.
///
/// `layers` is **empty** (and `guard` is `None`) when observability is disabled
/// or the span exporter could not be built — the caller then adds a no-op and
/// registers no guard.
pub struct Observability {
    /// The OTel `tracing` layers — the trace bridge plus, when its sink built,
    /// the M1b logs bridge.
    ///
    /// Returned as a `Vec` rather than two `Option` fields on purpose: a
    /// `Vec<Box<dyn Layer<Registry>>>` is *itself* one `Layer<Registry>`, so the
    /// caller adds both in a single `.with(...)`. Two separately-boxed
    /// `Box<dyn Layer<Registry>>` values cannot be chained via `.with().with()`
    /// — each implements `Layer` only for the bare `Registry`, not for the
    /// `Layered<…>` that the first `.with` produces. An empty `Vec` is a no-op
    /// on the registry, so the caller adds it unconditionally.
    pub layers: Vec<Box<dyn Layer<Registry> + Send + Sync>>,

    /// Flush-on-exit guard, or `None` when disabled / unavailable.
    ///
    /// When `Some`, the caller must keep it alive for the app lifetime
    /// (Tauri managed state), exactly like `LogGuard`.
    pub guard: Option<ObservabilityGuard>,
}

impl Observability {
    /// The disabled / unavailable result: no layers, no guard.
    fn disabled() -> Self {
        Self {
            layers: Vec::new(),
            guard: None,
        }
    }
}

/// Initialize the trace + logs + metrics pipelines for one app boot.
///
/// Returns `Observability::disabled` (no layers, no guard) when
/// `config.enabled` is `false` OR the span exporter cannot be built (e.g. a
/// read-only disk). Otherwise builds the span exporter under `<log_dir>/traces/`,
/// the batched `SdkTracerProvider`, and the trace layer; then — independently —
/// the log exporter under `<log_dir>/otel-logs/`, its `SdkLoggerProvider`, and
/// the M1b logs bridge layer; then — also independently — the M6 metric exporter
/// under `<log_dir>/metrics/`, its `SdkMeterProvider` (installed as the global
/// meter provider, with the observable counters registered). Each of the logs +
/// metrics signals degrades on its own: if only its sink is unwritable, the
/// other pipelines still run without it.
///
/// `counters` carries the process-global materializer atom readers this crate
/// surfaces as observable counters; the app wires them in so this crate stays a
/// leaf that never depends up on the materializer (#2878). See
/// [`MaterializerCounters`].
///
/// This function never touches the network and never panics.
#[must_use]
pub fn init(
    log_dir: &std::path::Path,
    config: &ObservabilityConfig,
    counters: MaterializerCounters,
) -> Observability {
    if !config.enabled {
        return Observability::disabled();
    }

    // Degrade exactly like the log file appender: if the traces dir is
    // unwritable, skip the whole pipeline and keep the app running.
    let Some(exporter) = exporter::build_file_exporter(log_dir) else {
        return Observability::disabled();
    };

    let provider = provider::build_tracer_provider(config, exporter);
    let mut layers: Vec<Box<dyn Layer<Registry> + Send + Sync>> =
        vec![layer::build_trace_layer(&provider)];

    // M1b — the OTel logs bridge is an independent signal: if its `otel-logs/`
    // sink can't be opened, traces still run (no logs layer, no logger guard).
    let logger_provider = match exporter::build_log_exporter(log_dir) {
        Some(log_exporter) => {
            let logger_provider = provider::build_logger_provider(log_exporter);
            layers.push(layer::build_logs_layer(&logger_provider));
            Some(logger_provider)
        }
        None => None,
    };

    // M6 — the metrics pipeline is likewise an independent signal: if its
    // `metrics/` sink can't be opened, traces + logs still run (no meter
    // provider, no metrics in the guard). When built, install it as the
    // process-global meter provider (so the lazily-resolved latency-histogram
    // helpers reach it) and register the observable counters that read the
    // existing materializer atomics on each collection cycle.
    let meter_provider = match metrics_exporter::build_metric_exporter(log_dir) {
        Some(metric_exporter) => {
            let meter_provider = metrics::build_meter_provider(config, metric_exporter);
            opentelemetry::global::set_meter_provider(meter_provider.clone());
            metrics::register_instruments(&meter_provider, counters);
            // #2282 — flip the process-global IPC-metrics gate now that the
            // meter is installed and `agaric.ipc.duration` is actually
            // captured. Until this point (and in the default observability-off
            // build) the `lib.rs` invoke wrapper + `record_ipc_duration` skip
            // their per-invoke `String` allocations behind this flag.
            metrics::set_ipc_metrics_enabled(true);
            Some(meter_provider)
        }
        None => None,
    };

    let guard = ObservabilityGuard::new(provider, logger_provider, meter_provider);

    Observability {
        layers,
        guard: Some(guard),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use opentelemetry::trace::TracerProvider as _;
    use opentelemetry_sdk::Resource;
    use opentelemetry_sdk::trace::{InMemorySpanExporter, Sampler, SdkTracerProvider};
    use tracing_subscriber::layer::SubscriberExt;

    /// Zero-valued materializer counter readers for the `init` tests, which
    /// assert layer/guard construction, not counter collection.
    fn noop_counters() -> MaterializerCounters {
        MaterializerCounters {
            sql_only_fallback: || 0,
            descendant_fanout_dropped: || 0,
        }
    }

    /// `init` with a disabled config must be a complete no-op: no layer, no
    /// guard. This is the off-by-default invariant.
    #[test]
    fn init_disabled_returns_noop() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let cfg = ObservabilityConfig {
            enabled: false,
            sampling_ratio: 1.0,
            endpoint: None,
        };
        let obs = init(tmp.path(), &cfg, noop_counters());
        assert!(obs.layers.is_empty(), "disabled ⇒ no OTel layers");
        assert!(obs.guard.is_none(), "disabled ⇒ no guard");
    }

    /// `init` with an enabled config must produce both OTel layers (trace +
    /// logs) and a guard, and must create the on-disk traces + otel-logs dirs.
    #[test]
    fn init_enabled_builds_layers_and_guard() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let cfg = ObservabilityConfig {
            enabled: true,
            sampling_ratio: 1.0,
            endpoint: None,
        };
        let obs = init(tmp.path(), &cfg, noop_counters());
        assert_eq!(
            obs.layers.len(),
            2,
            "enabled ⇒ both the trace bridge and the M1b logs bridge are present"
        );
        assert!(obs.guard.is_some(), "enabled ⇒ guard present");
        assert!(
            tmp.path().join("traces").is_dir(),
            "enabled ⇒ traces/ dir created"
        );
        assert!(
            tmp.path().join("otel-logs").is_dir(),
            "enabled ⇒ otel-logs/ dir created"
        );
        // M6 — the metrics pipeline degrades independently, so an enabled boot
        // on a writable dir must also create the metrics/ sink.
        assert!(
            tmp.path().join("metrics").is_dir(),
            "enabled ⇒ metrics/ dir created"
        );
        // Drop the guard explicitly (flush + shutdown all three providers) —
        // must not panic.
        drop(obs);
    }

    /// End-to-end pipeline + PII leak-guard.
    ///
    /// Builds a provider with the SDK's in-memory exporter, drives a span
    /// through the real `tracing-opentelemetry` layer, force-flushes, and
    /// asserts (a) the span landed with the expected name and (b) every
    /// attribute key is on a PII-safe allowlist.
    ///
    /// SCOPE (#3317): the allowlist assertion covers the span THIS TEST
    /// BUILDS, so it proves the pipeline preserves attribute keys end-to-end —
    /// it does NOT see real `#[instrument]` sites and never did. The comment
    /// here used to claim "if any future `#[instrument]` adds a
    /// content/query/tag attribute, this test fails", which is how a real
    /// `page_title` attribute shipped under a green test. The guard that
    /// actually reads the codebase is
    /// `agaric::commands::observability::tests::span_fields_stay_on_the_pii_allowlist`.
    #[test]
    fn span_pipeline_emits_safe_attributes_only() {
        let exporter = InMemorySpanExporter::default();

        let resource = Resource::builder().with_service_name("agaric").build();
        let provider = SdkTracerProvider::builder()
            .with_resource(resource)
            // Simple processor exports synchronously on span end, which makes
            // force_flush deterministic for the test (no batch timing).
            .with_span_processor(opentelemetry_sdk::trace::SimpleSpanProcessor::new(
                exporter.clone(),
            ))
            .with_sampler(Sampler::ParentBased(Box::new(Sampler::TraceIdRatioBased(
                1.0,
            ))))
            .build();

        let tracer = provider.tracer("agaric");
        let otel_layer = tracing_opentelemetry::layer().with_tracer(tracer);
        let subscriber = tracing_subscriber::registry().with(otel_layer);

        // PII-safe fields only: opaque id + count + op-type enum.
        tracing::subscriber::with_default(subscriber, || {
            let span = tracing::info_span!(
                "create_block",
                block_type = "page",
                parent_id = "01ARZ3NDEKTSV4RRFFQ69G5FAV",
                child_count = 3_i64,
            );
            let _e = span.enter();
        });

        provider.force_flush().expect("force_flush");

        let spans = exporter.get_finished_spans().expect("finished spans");
        assert_eq!(spans.len(), 1, "exactly one span should be exported");
        let span = &spans[0];
        assert_eq!(span.name, "create_block", "span name must match");

        // Leak guard. Two layers:
        //
        // 1. FORBIDDEN: no attribute key may be (or contain) a PII-bearing
        //    name — content/text/query/tag-name/property/value. This is the
        //    hard "nothing leaks" assertion.
        // 2. ALLOWLIST: every *app-chosen* attribute (anything not in the
        //    framework `code.*` / `thread.*` source-location + runtime
        //    metadata namespaces) must appear on `ALLOWED_KEYS` and be opaque
        //    (id / enum tag / count / boolean). `code.*` / `thread.*` are
        //    injected automatically by `tracing-opentelemetry` from the span's
        //    `Metadata` — they describe OUR source/runtime, never user data
        //    (the same paths already ship in the binary), so they are exempt.
        const ALLOWED_KEYS: &[&str] = &[
            "block_type",
            "parent_id",
            "child_count",
            "space_id",
            "count",
            "op_type",
            "block_id",
            "has_parent",
            "has_tag_filter",
            "limit",
            "index",
        ];
        // Substrings that would indicate a PII leak if they appeared in a key.
        const FORBIDDEN_SUBSTRINGS: &[&str] = &[
            "content", "to_text", "query", "tag", "property", "value", "text", "title", "name",
        ];

        for kv in &span.attributes {
            let key = kv.key.as_str();

            // Framework-injected metadata is exempt from the allowlist but is
            // still checked for forbidden substrings below.
            // `code.*` / `thread.*` / `*_ns` are source-location + timing
            // metadata; `target` / `level` are the tracing event's own
            // module-path + verbosity (our code, not user data).
            let is_framework_meta = key.starts_with("code.")
                || key.starts_with("thread.")
                || key.ends_with("_ns")
                || key == "target"
                || key == "level";

            // Layer 1: hard PII-leak guard. `thread.name` / `code.*` legitimately
            // contain "name"; exempt framework metadata from the substring check.
            if !is_framework_meta {
                for bad in FORBIDDEN_SUBSTRINGS {
                    assert!(
                        !key.contains(bad),
                        "PII-leak guard: span attribute {key:?} contains forbidden \
                         substring {bad:?}"
                    );
                }
                // Layer 2: app-chosen keys must be explicitly allowlisted.
                assert!(
                    ALLOWED_KEYS.contains(&key),
                    "span carried non-allowlisted attribute {key:?} — add to \
                     ALLOWED_KEYS only after confirming it is opaque \
                     (id/enum/count/bool), never PII"
                );
            }
        }
    }

    /// M1b headline guarantee: a `tracing` event emitted inside an instrumented
    /// span reaches the OTel logs bridge as a `LogRecord` **correlated** to that
    /// span (same `trace_id` + `span_id`), and leaks no PII through its
    /// attribute keys.
    ///
    /// Correlation is not done by the appender bridge itself — the SDK logger
    /// fills the record's trace context from the *current* OTel context, which
    /// the `tracing-opentelemetry` layer activates on span enter (its default
    /// `context_activation`). This test wires the real trace layer + real
    /// bridge together to prove that seam, so a regression (e.g. a future
    /// `with_context_activation(false)`) fails here instead of silently
    /// shipping uncorrelated logs.
    #[test]
    fn logs_are_span_correlated_and_pii_safe() {
        use opentelemetry::logs::AnyValue;
        use opentelemetry_appender_tracing::layer::OpenTelemetryTracingBridge;
        use opentelemetry_sdk::logs::{InMemoryLogExporter, SdkLoggerProvider};

        // Trace side: in-memory span exporter behind the real tracing-otel layer.
        let span_exporter = InMemorySpanExporter::default();
        let tracer_provider = SdkTracerProvider::builder()
            .with_resource(Resource::builder().with_service_name("agaric").build())
            .with_span_processor(opentelemetry_sdk::trace::SimpleSpanProcessor::new(
                span_exporter.clone(),
            ))
            .with_sampler(Sampler::ParentBased(Box::new(Sampler::TraceIdRatioBased(
                1.0,
            ))))
            .build();
        let otel_trace_layer =
            tracing_opentelemetry::layer().with_tracer(tracer_provider.tracer("agaric"));

        // Logs side: in-memory log exporter behind the real appender bridge. A
        // simple (synchronous) processor makes force_flush deterministic.
        let log_exporter = InMemoryLogExporter::default();
        let logger_provider = SdkLoggerProvider::builder()
            .with_simple_exporter(log_exporter.clone())
            .build();
        let logs_bridge = OpenTelemetryTracingBridge::new(&logger_provider);

        let subscriber = tracing_subscriber::registry()
            .with(otel_trace_layer)
            .with(logs_bridge);

        tracing::subscriber::with_default(subscriber, || {
            // PII-safe span + event fields only: opaque id, enum tag, count.
            let span = tracing::info_span!("apply_op", block_id = "01ARZ3NDEKTSV4RRFFQ69G5FAV");
            let _enter = span.enter();
            tracing::error!(op_type = "insert", count = 2_i64, "op apply failed");
        });

        tracer_provider.force_flush().expect("flush spans");
        logger_provider.force_flush().expect("flush logs");

        let spans = span_exporter.get_finished_spans().expect("finished spans");
        assert_eq!(spans.len(), 1, "exactly one span should be exported");
        let span = &spans[0];

        let logs = log_exporter.get_emitted_logs().expect("emitted logs");
        // The bridged `tracing::error!` must be among the emitted records.
        let rec = logs
            .iter()
            .map(|l| &l.record)
            .find(|r| {
                r.body().is_some_and(
                    |b| matches!(b, AnyValue::String(s) if s.as_str().contains("op apply failed")),
                )
            })
            .expect("the tracing::error! event must reach the OTel logs bridge");

        // Correlation: the record must carry the active span's trace context.
        let tc = rec
            .trace_context()
            .expect("log record must carry trace context (span correlation)");
        assert_eq!(
            tc.trace_id,
            span.span_context.trace_id(),
            "log trace_id must equal the span's trace_id"
        );
        assert_eq!(
            tc.span_id,
            span.span_context.span_id(),
            "log span_id must equal the span's span_id"
        );

        // PII leak-guard on log attribute keys — same discipline as spans, and
        // the same scope caveat (#3317): these are the keys THIS TEST emitted.
        // Real bridged records carry arbitrary `tracing` event fields; the
        // boundary that covers those is the bug-report bundle's
        // deny-by-default `LineFormat::OtelSignal` pass, not this assertion.
        const FORBIDDEN_SUBSTRINGS: &[&str] = &[
            "content", "to_text", "query", "tag", "property", "value", "text", "title",
        ];
        for (key, _value) in rec.attributes_iter() {
            let key = key.as_str();
            for bad in FORBIDDEN_SUBSTRINGS {
                assert!(
                    !key.contains(bad),
                    "PII-leak guard: log attribute {key:?} contains forbidden substring {bad:?}"
                );
            }
        }
    }
}
