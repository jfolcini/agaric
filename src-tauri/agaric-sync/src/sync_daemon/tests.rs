use super::*;
use crate::mdns;
use crate::sync_events::RecordingEventSink;
use crate::sync_events::{SyncEvent, SyncEventSink};
use crate::sync_protocol::{DeviceHead, SyncMessage, SyncOrchestrator};
use crate::sync_scheduler::SyncScheduler;
use crate::transport::SecretKey;
use crate::transport::session::{recv_sync_message, send_sync_message};
use crate::transport::test_support::{ServiceHarness, TestSide, quic_pair};
use agaric_core::error::AppError;
use agaric_engine::materializer::Materializer;
use agaric_store::peer_refs::{self, PeerRef};
use agaric_store::test_support::init_pool;
use sqlx::SqlitePool;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::Ordering;
use tempfile::TempDir;
use tokio::sync::Notify;

/// Create a fresh DB pool for daemon tests.
async fn test_pool() -> (SqlitePool, TempDir) {
    let dir = TempDir::new().unwrap();
    let db_path: PathBuf = dir.path().join("test.db");
    let pool = init_pool(&db_path).await.unwrap();
    (pool, dir)
}

// ── the responder fixture ──────────────────────────────────────────────────
//
// `handle_incoming_sync` takes an `InboundSession`, and that type has no public
// constructor: the only way to obtain one is to run the real admission path
// (bind → accept → establish). That is precisely the property that makes "a
// handler cannot name an unauthenticated peer" hold, so every responder test
// below stands up two real loopback endpoints instead of handing the responder
// a fabricated connection whose identity the test chose.

/// Spawn the production responder against the next inbound session of `harness`.
///
/// `establish` resolves on the peer's FIRST frame, so the returned handle stays
/// parked until the caller's first [`send_sync_message`] — deliberately, because
/// that is what production does and because a fixture byte here would be
/// dispatched as a protocol frame.
fn spawn_responder(
    harness: &ServiceHarness,
    pool: SqlitePool,
    device_id: &str,
    materializer: Materializer,
    scheduler: Arc<SyncScheduler>,
    event_sink: Arc<dyn SyncEventSink>,
    cancel: Arc<AtomicBool>,
) -> tokio::task::JoinHandle<Result<(), AppError>> {
    let service = harness.service.clone();
    let device_id = device_id.to_string();
    tokio::spawn(async move {
        let session = service
            .accept()
            .await
            .expect("the accept loop does not error")
            .expect("an inbound connection is admitted")
            .establish()
            .await
            .expect("the peer completes the handshake and opens its stream");
        handle_incoming_sync(
            session,
            pool,
            device_id,
            std::sync::Arc::new(materializer),
            scheduler,
            event_sink,
            cancel,
        )
        .await
    })
}

/// The dialling endpoint's authenticated key, in the canonical `Display` spelling
/// `peer_refs.endpoint_id` stores (64 lowercase hex — `fmt_short` is rejected).
fn client_key(harness: &ServiceHarness) -> String {
    harness.client_endpoint.id().to_string()
}

/// Make the responder resolve the dialling endpoint as `peer_id`.
///
/// Identity is the ed25519 key the QUIC handshake authenticated, and
/// the responder resolves it through `peer_refs` — so "the responder sees this
/// peer as X" is a row this device wrote, and a test that wants it has to write
/// that row.
async fn bind_client_as(pool: &SqlitePool, peer_id: &str, harness: &ServiceHarness) {
    peer_refs::upsert_peer_ref(pool, peer_id).await.unwrap();
    peer_refs::bind_endpoint_id(pool, peer_id, &client_key(harness))
        .await
        .unwrap();
}

/// A `HeadExchange` advertising exactly `heads`, with every negotiable feature
/// left off — the shape all the responder-gate tests below send.
fn head_exchange(heads: Vec<DeviceHead>, pairing_proof: Option<String>) -> SyncMessage {
    SyncMessage::HeadExchange {
        heads,
        loro_vvs: vec![],
        engine_format_version: agaric_engine::loro::engine::ENGINE_FORMAT_VERSION,
        op_log_replication: false,
        op_log_batch_chunked: false,
        pairing_proof,
        device_name: None,
        sender_device_id: None,
    }
}

/// One synthetic head for `device_id`: what a device with a single op advertises.
fn fake_head(device_id: &str) -> DeviceHead {
    DeviceHead {
        device_id: device_id.to_string(),
        seq: 0,
        hash: "fakehash".to_string(),
    }
}

/// The `DiscoveredPeer` an mDNS announcement of `harness`'s service produces.
///
/// A dial names a key now, so the key is the load-bearing field and the
/// addresses are candidate paths iroh races. `endpoint_id` is taken from the
/// service itself rather than derived, for the reason `SyncService::endpoint_id`
/// documents: a record advertising a key nobody is listening on is worse than no
/// record at all.
fn discovered_service_peer(device_id: &str, harness: &ServiceHarness) -> mdns::DiscoveredPeer {
    let sa = harness
        .service
        .addr()
        .ip_addrs()
        .copied()
        .find(|sa: &std::net::SocketAddr| sa.ip().is_loopback())
        .expect("a loopback-bound service publishes its loopback socket address");
    mdns::DiscoveredPeer {
        device_id: device_id.to_string(),
        endpoint_id: Some(harness.service.endpoint_id()),
        addresses: vec![sa.ip()],
        port: sa.port(),
    }
}

/// Publish an endpoint on `scheduler`, as a running daemon does once it binds.
///
/// `start_pairing_armed` waits up to its bind budget (5 s) for one before rendering
/// the QR. These tests run no daemon and never read the QR, so without this each
/// call would burn the whole budget.
fn publish_daemon_endpoint(scheduler: &SyncScheduler, device_id: &str) {
    scheduler.publish_local_endpoint(crate::sync_scheduler::LocalEndpointAdvert {
        device_id: device_id.to_string(),
        endpoint_id: mdns::test_endpoint_id(device_id).to_string(),
        addrs: vec![std::net::SocketAddr::from(([127, 0, 0, 1], 1))],
    });
}

/// A peer announcing a well-formed key that nobody is listening on, at a
/// loopback port nothing is bound to.
///
/// This is the "connection refused" case restated for a transport that dials
/// keys: there is no socket to refuse the connection, so the dial fails by
/// exhausting its own budget rather than by an immediate RST. Every caller wraps
/// it in a `tokio::time::timeout` for that reason.
fn unreachable_peer(device_id: &str) -> mdns::DiscoveredPeer {
    mdns::DiscoveredPeer {
        device_id: device_id.to_string(),
        endpoint_id: Some(mdns::test_endpoint_id(device_id)),
        addresses: vec!["127.0.0.1".parse().unwrap()],
        port: 1,
    }
}

/// Tear down a *rejected* session's client side, then reap the responder.
///
/// A rejection ends in `finish_session(spoke_last = true)`, which waits up to
/// `SessionLimits::close_wait` for the peer to close — the responder is a round
/// trip ahead of our read and the peer's close is its only evidence the
/// rejection landed. Closing from here resolves that wait at once instead of
/// letting every rejection test burn the full budget.
///
/// Also asserts the invariant every rejection path shares: a rejection is not an
/// error, so `handle_incoming_sync` returns `Ok(())`.
async fn close_and_join_ok(
    client: TestSide,
    handle: tokio::task::JoinHandle<Result<(), AppError>>,
) {
    client.conn.close(0u32.into(), b"test done");
    let result = tokio::time::timeout(std::time::Duration::from_secs(15), handle)
        .await
        .expect("the responder must resolve once the peer closes")
        .expect("the responder task must not panic");
    assert!(
        result.is_ok(),
        "a rejection is not an error — handle_incoming_sync must return Ok, got {result:?}"
    );
}

/// Assert `response` is the wire rejection the responder sends for `rejection`.
///
/// Asserted through [`Rejection::peer_message`] rather than against a duplicated
/// literal, so a reworded rejection cannot leave a test green while asserting on
/// text nothing sends any more.
fn assert_rejected(response: &SyncMessage, rejection: &Rejection) {
    let expected = rejection.peer_message();
    assert!(
        matches!(response, SyncMessage::Error { message } if message == expected),
        "expected the responder's {rejection:?} rejection ({expected:?}), got: {response:?}"
    );
}

/// Generic polling barrier for `SyncDaemon` / `SyncScheduler` tests.
///
/// Repeatedly evaluates `predicate` every 5 ms until it returns `true` or
/// `timeout` elapses, in which case it panics with `label` for triage.
///
/// Use this in place of a `tokio::time::sleep(…)` "barrier" whenever the
/// test has an observable predicate it can poll (e.g.
/// `scheduler.failure_count(peer) >= 1`, `daemon.handle.is_finished()`,
/// `sink.events().iter().any(…)`). Pick `timeout` generously (rule of
/// thumb: 4× the original sleep) so the converted test still fails fast
/// on a real hang rather than masking a regression.
///
/// If no observable predicate exists for a given sleep, leave the sleep
/// In place with a `// no observable predicate available` comment
/// — a blind `|| true` predicate would just hide the same race.
async fn wait_for<F>(mut predicate: F, timeout: std::time::Duration, label: &'static str)
where
    F: FnMut() -> bool,
{
    let start = std::time::Instant::now();
    loop {
        if predicate() {
            return;
        }
        assert!(
            start.elapsed() < timeout,
            "wait_for({label}) timed out after {timeout:?}"
        );
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    }
}

#[test]
fn shutdown_notifies_waiter() {
    let shutdown_notify = Arc::new(Notify::new());
    let daemon = SyncDaemon {
        shutdown_notify: shutdown_notify.clone(),
        handle: None,
        activation: DaemonActivation::default(),
    };
    daemon.shutdown();
    // A subsequent `notified()` future must complete immediately because
    // notify_one() stored a permit on the Notify.
    let permit_ready = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async {
            tokio::time::timeout(
                std::time::Duration::from_millis(50),
                shutdown_notify.notified(),
            )
            .await
            .is_ok()
        });
    assert!(
        permit_ready,
        "shutdown() must deliver a permit to the shutdown_notify"
    );
}

// The drain pattern (handle_message returns first message;
// next_message drains the rest) is covered for `LoroSync` by the
// `loro_sync_e2e_*` tests in `sync_protocol::tests`.

// ── peer_refs helper lookup test ────────────────────────────────────

/// Verify the peer_refs helper: get_peer_ref returns None for unknown
/// devices and Some for paired devices. The full rejection path (where
/// None triggers a connection refusal) is covered by
/// `inmem_handle_incoming_sync_rejects_unpaired`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn peer_ref_lookup_returns_none_for_unknown_device() {
    use agaric_store::test_support::init_pool;
    use tempfile::TempDir;

    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("test.db");
    let pool = init_pool(&db_path).await.unwrap();

    // No peer_refs entries → lookup should return None (unpaired)
    let result = peer_refs::get_peer_ref(&pool, "UNKNOWN_DEVICE_XYZ")
        .await
        .unwrap();
    assert!(
        result.is_none(),
        "unknown device must return None (would be rejected)"
    );

    // Insert a paired device
    peer_refs::upsert_peer_ref(&pool, "PAIRED_DEVICE_ABC")
        .await
        .unwrap();

    // Paired device → lookup should return Some
    let result = peer_refs::get_peer_ref(&pool, "PAIRED_DEVICE_ABC")
        .await
        .unwrap();
    assert!(
        result.is_some(),
        "paired device must return Some (would be accepted)"
    );
    assert_eq!(
        result.unwrap().peer_id,
        "PAIRED_DEVICE_ABC",
        "returned peer_id must match"
    );
}

// ── stale mDNS peer eviction ─────────────────────────────────

/// The periodic round forgets a discovered peer last seen `MDNS_STALE_AFTER` ago or
/// earlier, and keeps every peer seen since.
///
/// The clock stands still across the round's first poll, which is where the round
/// reads it, so the edge is exact. It runs again before the round waits on the
/// database.
#[tokio::test]
async fn the_resync_round_evicts_the_peers_mdns_stopped_announcing() {
    use discovery::MDNS_STALE_AFTER;

    let (pool, _dir) = test_pool().await;
    let apply_host: Arc<dyn crate::apply_host::ApplyHost> =
        Arc::new(crate::apply_host::test_support::RecordingApplyHost::new());
    let scheduler = SyncScheduler::new();
    let sink: Arc<dyn SyncEventSink> = Arc::new(RecordingEventSink::new());
    let cancel = AtomicBool::new(false);
    let harness = ServiceHarness::new().await;
    let ctx = SyncSessionContext {
        pool: &pool,
        device_id: "DEV_EVICTION",
        materializer: &apply_host,
        scheduler: &scheduler,
        event_sink: &sink,
        cancel: &cancel,
        endpoint: &harness.client_endpoint,
        bind_prefix_len: None,
        relay_url: None,
    };

    tokio::time::pause();
    let now = tokio::time::Instant::now();
    let edge = now - MDNS_STALE_AFTER;
    let mut discovered: DiscoveredPeers = [
        ("SEEN_NOW", now),
        ("JUST_INSIDE", edge + std::time::Duration::from_nanos(1)),
        ("ON_THE_EDGE", edge),
        ("LONG_GONE", edge - MDNS_STALE_AFTER),
    ]
    .into_iter()
    .map(|(id, last_seen)| (id.to_string(), (discovered_peer(id), last_seen)))
    .collect();
    let mut ticks = 0;
    tokio::join!(
        biased;
        session_supervisor::run_resync_round(&ctx, &mut discovered, &mut ticks),
        async { tokio::time::resume() },
    );

    let mut kept: Vec<&str> = discovered.keys().map(String::as_str).collect();
    kept.sort_unstable();
    assert_eq!(
        kept,
        ["JUST_INSIDE", "SEEN_NOW"],
        "a peer is evicted from exactly MDNS_STALE_AFTER since its last announcement"
    );
}

// ── identity ───────────────────────────────────────────────────────────
//
// "Is this claimed identity really the peer's" is answered by the QUIC
// handshake, before a single application byte moves. That an unrecognised peer
// cannot sync this vault is pinned by the unpaired-device gate, passphrase-proof
// and no-take-over responder tests further down, which exercise the real
// admission path.

// ======================================================================
// Peer discovery filtering logic
// ======================================================================

/// Helper to build a minimal `PeerRef` for filter tests.
fn make_peer_ref(peer_id: &str) -> PeerRef {
    PeerRef {
        peer_id: peer_id.to_string(),
        last_hash: None,
        last_sent_hash: None,
        synced_at: None,
        streamed_at: None,
        reset_count: 0,
        last_reset_at: None,
        cert_hash: None,
        device_name: None,
        remote_device_name: None,
        last_address: None,
        endpoint_id: None,
        unpaired_by_peer_at_ms: None,
    }
}

#[test]
fn should_attempt_sync_rejects_self_discovery() {
    let refs = vec![make_peer_ref("MY_DEVICE")];
    assert!(
        !should_attempt_sync_with_discovered_peer("MY_DEVICE", "MY_DEVICE", false, &refs, false),
        "must never attempt sync with self even if paired"
    );
}

#[test]
fn should_attempt_sync_rejects_already_discovered_peer() {
    let refs = vec![make_peer_ref("PEER_B")];
    assert!(
        !should_attempt_sync_with_discovered_peer("PEER_B", "MY_DEVICE", true, &refs, false),
        "must not re-trigger sync for a peer already in the discovered map"
    );
}

#[test]
fn should_attempt_sync_rejects_unpaired_peer() {
    // Peer refs list contains PEER_A but NOT PEER_C
    let refs = vec![make_peer_ref("PEER_A")];
    assert!(
        !should_attempt_sync_with_discovered_peer("PEER_C", "MY_DEVICE", false, &refs, false),
        "must not attempt sync with an unpaired peer"
    );
}

#[test]
fn should_attempt_sync_accepts_new_paired_peer() {
    let refs = vec![make_peer_ref("PEER_A"), make_peer_ref("PEER_B")];
    assert!(
        should_attempt_sync_with_discovered_peer("PEER_B", "MY_DEVICE", false, &refs, false),
        "must trigger sync for a newly discovered, paired peer"
    );
}

/// During a pairing window the initiator must be willing to sync with
/// an UNPAIRED discovered peer — this is the initiator-side counterpart to
/// the responder's admit-while-pending. Without it nobody initiates
/// the first session and pairing deadlocks.
#[test]
fn should_attempt_sync_accepts_unpaired_peer_while_pairing_pending() {
    let refs: Vec<agaric_store::peer_refs::PeerRef> = vec![]; // no peer_refs yet — mid-pairing
    assert!(
        should_attempt_sync_with_discovered_peer("PEER_NEW", "MY_DEVICE", false, &refs, true),
        "while pairing is pending, an unpaired discovered peer must be a \
         valid initiation target (#2008)"
    );
}

/// The pairing-pending bypass must NOT override the self-discovery guard:
/// a device must never try to sync with itself, pairing or not.
#[test]
fn should_attempt_sync_rejects_self_even_while_pairing_pending() {
    let refs: Vec<agaric_store::peer_refs::PeerRef> = vec![];
    assert!(
        !should_attempt_sync_with_discovered_peer("MY_DEVICE", "MY_DEVICE", false, &refs, true),
        "self-discovery guard must hold even while pairing is pending"
    );
}

/// The pairing-pending bypass MUST override the already-discovered
/// guard; the name is the specification.
///
/// A first-ever pair is always in this configuration by the time the user
/// finishes typing the code: both dialogs arm on open, both devices dial and
/// reject each other on a proof mismatch, and both therefore sit in each
/// other's `discovered` map before the passphrase is ever entered. If
/// `already_discovered` outranks `pairing_pending`, the window closes with
/// nobody dialling.
///
/// The guard's real job — not re-firing a session on every mDNS refresh of an
/// already-known peer in the *paired steady state* — is unaffected, and is
/// pinned by `should_attempt_sync_rejects_already_discovered_peer` above
/// (same inputs, `pairing_pending: false`). The two tests differ in exactly
/// one argument, which is the whole of the fix.
#[test]
fn should_attempt_sync_accepts_already_discovered_while_pairing_pending() {
    let refs: Vec<agaric_store::peer_refs::PeerRef> = vec![];
    assert!(
        should_attempt_sync_with_discovered_peer("PEER_NEW", "MY_DEVICE", true, &refs, true),
        "#3502: a rediscovered unpaired peer must be re-initiated against while \
         pairing is pending — the window is exactly when rediscovery MUST dial"
    );
}

// ======================================================================
// Fallback peer construction
// ======================================================================

#[test]
fn build_fallback_peer_parses_valid_ipv4_socket_addr() {
    let peer = build_fallback_peer("DEV_A", "192.168.1.42:9443", None);
    assert!(peer.is_some(), "valid IPv4 socket addr must parse");
    let peer = peer.unwrap();
    assert_eq!(peer.device_id, "DEV_A", "device_id must match input");
    assert_eq!(peer.port, 9443, "port must be extracted from socket addr");
    assert_eq!(peer.addresses.len(), 1, "must contain exactly one address");
    assert_eq!(
        peer.addresses[0].to_string(),
        "192.168.1.42",
        "IP must match"
    );
    // The consequence of this being the one constructor that yields no key: a
    // peer built from `last_address` alone cannot be dialled at all, because a
    // dial names a key now. `try_sync_with_peer_skips_peer_it_cannot_dial` is
    // what that costs. Pinned here so the two facts sit next to each other —
    // see the note above `daemon_branch_c_resync_timer_attempts_overdue_peer`.
    assert!(
        peer.endpoint_id.is_none(),
        "a peer synthesised from last_address carries no key to dial"
    );
}

#[test]
fn build_fallback_peer_parses_valid_ipv6_socket_addr() {
    let peer = build_fallback_peer("DEV_B", "[::1]:8080", None);
    assert!(peer.is_some(), "valid IPv6 socket addr must parse");
    let peer = peer.unwrap();
    assert_eq!(peer.device_id, "DEV_B", "device_id must match input");
    assert_eq!(peer.port, 8080, "port must be extracted from socket addr");
    assert!(peer.addresses[0].is_loopback(), "::1 must be loopback");
}

#[test]
fn build_fallback_peer_returns_none_for_invalid_address() {
    assert!(
        build_fallback_peer("DEV_X", "not-an-address", None).is_none(),
        "garbage input must return None"
    );
    assert!(
        build_fallback_peer("DEV_X", "192.168.1.1", None).is_none(),
        "IP without port must return None (not a SocketAddr)"
    );
    assert!(
        build_fallback_peer("DEV_X", "", None).is_none(),
        "empty string must return None"
    );
}

#[test]
fn build_fallback_peer_parses_ipv6_link_local_with_scope_id() {
    // Bracketed form — the canonical IPv6+port syntax with a scope ID.
    let peer = build_fallback_peer("DEV_LINK_LOCAL", "[fe80::1%eth0]:8080", None);
    assert!(
        peer.is_some(),
        "bracketed IPv6 with scope ID (%eth0) must parse; got None"
    );
    let peer = peer.unwrap();
    assert_eq!(
        peer.device_id, "DEV_LINK_LOCAL",
        "device_id must match input"
    );
    assert_eq!(peer.port, 8080, "port must be extracted after the bracket");
    assert_eq!(peer.addresses.len(), 1, "must contain exactly one address");
    assert_eq!(
        peer.addresses[0].to_string(),
        "fe80::1",
        "scope ID must be stripped from the stored IpAddr"
    );
}

#[test]
fn build_fallback_peer_parses_unbracketed_ipv6_with_scope_id() {
    // Some sources (legacy configs, user entry) omit the brackets even
    // though the result is ambiguous without them. Best-effort parse:
    // everything before '%' is the IPv6 literal, ':' after the scope is
    // the port boundary.
    let peer = build_fallback_peer("DEV_LINK_LOCAL_2", "fe80::1%eth0:8080", None);
    assert!(
        peer.is_some(),
        "un-bracketed IPv6 with scope ID must still parse; got None"
    );
    let peer = peer.unwrap();
    assert_eq!(peer.port, 8080, "port must be extracted from tail");
    assert_eq!(
        peer.addresses[0].to_string(),
        "fe80::1",
        "scope ID must be stripped"
    );
}

#[test]
fn build_fallback_peer_handles_numeric_scope_id() {
    // Numeric scope IDs are valid on some platforms (e.g. Windows).
    let peer = build_fallback_peer("DEV_NUM_SCOPE", "[fe80::1%2]:8080", None);
    assert!(peer.is_some(), "numeric scope ID must also parse");
    assert_eq!(peer.unwrap().addresses[0].to_string(), "fe80::1");
}

#[test]
fn build_fallback_peer_strips_a_non_ascii_scope_id_in_both_forms() {
    for addr in ["[fe80::1%wlé0]:8080", "fe80::1%wlé0:8080"] {
        let peer = build_fallback_peer("DEV_UTF8_SCOPE", addr, None)
            .unwrap_or_else(|| panic!("{addr} must parse"));
        assert_eq!(peer.port, 8080, "port of {addr}");
        assert_eq!(
            peer.addresses[0].to_string(),
            "fe80::1",
            "address of {addr}"
        );
    }
}

// ======================================================================
// Tests for daemon async functions (now pub(crate))
//
// Tests 1-2 exercise try_sync_with_peer without a live connection:
//   - backoff gate prevents connection attempt entirely
//   - connection failure to unreachable address emits error event
// Tests 3-4 use loopback QUIC sessions:
//   - handle_incoming_sync rejects self-sync via HeadExchange
//   - run_sync_session exits early when cancel flag is set
// Additional edge-case tests follow.
// ======================================================================

/// Test 1: When a peer is in backoff, try_sync_with_peer returns
/// immediately — no "connecting" event, no connection attempt.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn try_sync_with_peer_respects_backoff_gate() {
    let (pool, _dir) = test_pool().await;
    let materializer = Materializer::new(pool.clone());
    let scheduler = Arc::new(SyncScheduler::new());
    let sink = Arc::new(RecordingEventSink::new());
    let event_sink: Arc<dyn SyncEventSink> = sink.clone();
    let cancel = AtomicBool::new(false);
    let harness = ServiceHarness::new().await;

    let peer = unreachable_peer("PEER_X");
    let refs = vec![make_peer_ref("PEER_X")];

    // Put peer in backoff
    scheduler.record_failure("PEER_X");
    assert!(
        !scheduler.may_retry("PEER_X"),
        "peer must be in backoff after failure"
    );

    let apply_host_ctx_845: std::sync::Arc<dyn crate::apply_host::ApplyHost> =
        std::sync::Arc::new(materializer.clone());
    let ctx = SyncSessionContext {
        pool: &pool,
        device_id: "LOCAL_DEV",
        materializer: &apply_host_ctx_845,
        scheduler: &scheduler,
        event_sink: &event_sink,
        cancel: &cancel,
        endpoint: &harness.client_endpoint,
        bind_prefix_len: None,
        relay_url: None,
    };
    try_sync_with_peer(&ctx, &peer, &refs, None).await;

    // No events — backoff gate prevents any progress
    assert_eq!(
        sink.events().len(),
        0,
        "no events should be emitted when backoff gate blocks"
    );

    // Failure count stays at 1 (no additional failure recorded)
    assert_eq!(
        scheduler.failure_count("PEER_X"),
        1,
        "failure count must not change when backoff gate blocks"
    );

    materializer.shutdown();
}

/// Test 2: When connect_to_peer fails, try_sync_with_peer emits a
/// "connecting" progress event followed by an Error event, and records
/// one failure on the scheduler.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn try_sync_with_peer_emits_error_event_on_connection_failure() {
    let (pool, _dir) = test_pool().await;
    let materializer = Materializer::new(pool.clone());
    let scheduler = Arc::new(SyncScheduler::new().with_connect_timeout(UNANSWERED_DIAL_BUDGET));
    let sink = Arc::new(RecordingEventSink::new());
    let event_sink: Arc<dyn SyncEventSink> = sink.clone();
    let cancel = AtomicBool::new(false);
    let harness = ServiceHarness::new().await;

    // Peer with unreachable address (connection will be refused)
    let peer = unreachable_peer("PEER_UNREACHABLE");
    let refs = vec![make_peer_ref("PEER_UNREACHABLE")];

    let apply_host_ctx_896: std::sync::Arc<dyn crate::apply_host::ApplyHost> =
        std::sync::Arc::new(materializer.clone());
    let ctx = SyncSessionContext {
        pool: &pool,
        device_id: "LOCAL_DEV",
        materializer: &apply_host_ctx_896,
        scheduler: &scheduler,
        event_sink: &event_sink,
        cancel: &cancel,
        endpoint: &harness.client_endpoint,
        bind_prefix_len: None,
        relay_url: None,
    };
    // Wrap in a timeout to prevent the test from hanging if the dial blocks.
    // mDNS announces the peer, so its timeout is a failure, not a peer that is
    // away.
    let was_cancelled = tokio::time::timeout(
        std::time::Duration::from_secs(60),
        try_sync_with_peer(&ctx, &peer, &refs, Some(tokio::time::Instant::now())),
    )
    .await
    .expect("try_sync_with_peer must complete within timeout");
    assert!(
        !was_cancelled,
        "a failed dial with no cancel pending is not a cancel: the round goes on"
    );

    let events = sink.events();
    assert_eq!(
        events.len(),
        2,
        "should emit 'connecting' progress and then 'error' event"
    );

    // First event: Progress("connecting")
    match &events[0] {
        SyncEvent::Progress {
            state,
            remote_device_id,
            ..
        } => {
            assert_eq!(
                state, "connecting",
                "first event should be 'connecting' progress"
            );
            assert_eq!(
                remote_device_id, "PEER_UNREACHABLE",
                "remote_device_id must match peer"
            );
        }
        other => panic!("expected Progress event, got {other:?}"),
    }

    // Second event: Error — `SyncEvent::Error.message` is unstructured `String`,
    // so combine the variant pin (matches!) with a substring check for the failure category.
    assert!(
        matches!(
            &events[1],
            SyncEvent::Error { message, remote_device_id, .. }
                if message.contains("Connection failed")
                    && remote_device_id.as_str() == "PEER_UNREACHABLE"
        ),
        "expected SyncEvent::Error mentioning 'Connection failed' for PEER_UNREACHABLE, got: {:?}",
        events[1]
    );

    // Scheduler records the failure
    assert_eq!(
        scheduler.failure_count("PEER_UNREACHABLE"),
        1,
        "one failure should be recorded after connection failure"
    );

    materializer.shutdown();
}

/// The repeat-report suppression is *wired into* the real
/// initiator path, not merely correct inside its helper.
///
/// Every other suppression test calls `record_initiator_failure` directly, which pins the
/// predicate but not the call. A call site that handed it the wrong `peer_id`,
/// or a `peer_refs` slice that did not contain this peer, would satisfy all of
/// them and still re-raise the toast on every cycle — the exact bug. So this
/// one drives `try_sync_with_peer` end to end against a peer that does not
/// answer, and asserts on what the user is told.
///
/// The daemon reaches the suppressed state by failing twice. Here the "already
/// reported once" state is *seeded* instead (`record_failure` +
/// `remember_reported_failure`, then the gate is expired, the state the daemon
/// is in once it has waited the gate out), and the observed text of a real
/// failure is what gets seeded — arm A produces it, arm B feeds it back.
/// Nothing here hardcodes the message.
///
/// Four arms, because no one of them alone is enough:
///
/// * **A — a failure the user has not been shown reports.** It also supplies
///   the failure text and proves the run reaches `record_initiator_failure` at
///   all.
/// * **B — the same failure against a peer that is still pulling from us is
///   silent**, and the `connecting` progress event proves the run got past the
///   backoff gate and really dialled rather than returning early.
/// * **C — the same failure against a peer that has gone dark, already
///   reported while dark, is also silent.** An `already_reported &&
///   still_serving` gate fails this arm: it can never close for a peer that has
///   stopped streaming, so this text would re-toast every 60 s forever.
/// * **D — a peer that goes dark after being told while it was still
///   serving reports once more.** The `still_serving` signal survives; only its
///   unbounded repetition does not.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_repeat_report_suppression_is_wired_into_try_sync_with_peer_4120() {
    const PEER: &str = "PEER_RESPONDER_ONLY_4120";

    /// One daemon cycle against an unreachable peer, entered in the state a
    /// second cycle of a streak is in: one failure booked, `already_reported`
    /// already shown to the user, backoff expired.
    ///
    /// Returns every event the sink saw plus the peer's failure count.
    async fn cycle(
        streamed_at: Option<i64>,
        already_reported: &str,
        // The suppression key is `(text, still-serving)`, so seeding
        // "already shown" has to say which of the two the user was shown.
        reported_while_serving: bool,
    ) -> (Vec<SyncEvent>, u32) {
        let (pool, _dir) = test_pool().await;
        let materializer = Materializer::new(pool.clone());
        let scheduler = Arc::new(SyncScheduler::new().with_connect_timeout(UNANSWERED_DIAL_BUDGET));
        let sink = Arc::new(RecordingEventSink::new());
        let event_sink: Arc<dyn SyncEventSink> = sink.clone();
        let cancel = AtomicBool::new(false);
        let harness = ServiceHarness::new().await;

        // `remember_reported_failure` is a no-op without a backoff entry, so
        // the booking has to come first — which is also the real ordering.
        scheduler.record_failure(PEER);
        scheduler.remember_reported_failure(PEER, already_reported, reported_while_serving);
        // …and that booking arms the backoff gate. Expiring it is what makes
        // this a *second cycle* rather than an early return at step 1.
        assert!(
            !scheduler.may_retry(PEER),
            "the booking arms the backoff gate"
        );
        scheduler.expire_backoff(PEER);

        let peer = unreachable_peer(PEER);
        let mut peer_ref = make_peer_ref(PEER);
        peer_ref.streamed_at = streamed_at;
        let refs = vec![peer_ref];

        let apply_host: Arc<dyn crate::apply_host::ApplyHost> = Arc::new(materializer.clone());
        let ctx = SyncSessionContext {
            pool: &pool,
            device_id: "LOCAL_DEV",
            materializer: &apply_host,
            scheduler: &scheduler,
            event_sink: &event_sink,
            cancel: &cancel,
            endpoint: &harness.client_endpoint,
            bind_prefix_len: None,
            relay_url: None,
        };
        // mDNS announces the peer, so the timeout is a failure the suppression
        // governs, not a peer that is away.
        tokio::time::timeout(
            std::time::Duration::from_secs(60),
            try_sync_with_peer(&ctx, &peer, &refs, Some(tokio::time::Instant::now())),
        )
        .await
        .expect("the dial must exhaust its own budget well inside the test timeout");

        let events = sink.events();
        let failures = scheduler.failure_count(PEER);
        materializer.shutdown();
        (events, failures)
    }

    fn error_texts(events: &[SyncEvent]) -> Vec<String> {
        events
            .iter()
            .filter_map(|e| match e {
                SyncEvent::Error { message, .. } => Some(message.clone()),
                _ => None,
            })
            .collect()
    }

    // ---- Arm A: a failure text the user has never been shown. Reports, and
    // hands us the exact text a real failure produces.
    let (dark_events, dark_failures) =
        cycle(None, "a failure text nothing will ever produce", false).await;
    let reported = error_texts(&dark_events);
    assert_eq!(
        reported.len(),
        1,
        "the first report of a given failure is news and must always land — a peer \
         going from healthy to unreachable may never fail in silence; got {dark_events:?}"
    );
    assert!(
        reported[0].starts_with("Connection failed"),
        "the dial-failure arms of try_sync_with_peer report a 'Connection failed: …' \
         text; got {:?}",
        reported[0]
    );
    assert_eq!(
        dark_failures, 2,
        "the seeded failure plus this one — the backoff is booked on every cycle"
    );

    // ---- Arm B: the same failure, same peer id, against a peer whose
    // `streamed_at` says it is still pulling from us. Silent.
    //
    // This is the assertion the helper-level tests cannot make: it goes red if
    // the call site passes a `peer_id` the scheduler's memory is not keyed on,
    // or a `peer_refs` slice this peer is not in.
    //
    // Arms B, C and D share nothing but the text A produced, so they dial together.
    let (
        (fresh_events, fresh_failures),
        (dark_repeat_events, dark_repeat_failures),
        (went_dark_events, _),
    ) = tokio::join!(
        cycle(Some(agaric_store::db::now_ms()), &reported[0], true),
        cycle(None, &reported[0], false),
        cycle(None, &reported[0], true),
    );
    assert!(
        error_texts(&fresh_events).is_empty(),
        "#4084/#4120: the SAME failure against a peer that is still streaming to us \
         must not re-raise the toast, through the real call path and not just the \
         helper; got {fresh_events:?}"
    );
    assert!(
        fresh_events.iter().any(|e| matches!(
            e,
            SyncEvent::Progress { state, remote_device_id, .. }
                if state == "connecting" && remote_device_id == PEER
        )),
        "…and the run must actually have dialled: without the 'connecting' event \
         this arm would be green because nothing ran, not because the report was \
         suppressed; got {fresh_events:?}"
    );
    assert_eq!(
        fresh_failures, 2,
        "suppressing the report must not suppress the booking — the backoff is what \
         paces the retry (#4120)"
    );
    assert!(
        matches!(fresh_events.last(), Some(SyncEvent::Progress { state, .. }) if state == "error"),
        "#5739: the report is withheld, not the outcome — the attempt's progress still \
         ends, or the device row keeps showing the dial and its Cancel; got {fresh_events:?}"
    );

    // ---- Arm C: the same failure against a peer that has gone dark,
    // already reported *while dark*. Silent.
    //
    // `still_serving` is false here and stays false — a peer that has genuinely
    // gone away stops streaming immediately — so an `already_reported &&
    // still_serving` gate could never close and this text would fire once every
    // resync interval, forever, with nothing about it having changed.
    assert!(
        error_texts(&dark_repeat_events).is_empty(),
        "#4305: an unchanged failure against a peer the user has already been told \
         about must not re-raise the toast just because the peer is no longer \
         streaming to us. The peer row and the status dot are the durable \
         surfaces; a toast is transient and transient means once. Got \
         {dark_repeat_events:?}"
    );
    assert_eq!(
        dark_repeat_failures, 2,
        "…and the backoff is still booked on the suppressed cycle"
    );

    // ---- Arm D: the peer has gone dark, but what the user was told
    // was told while it was still serving us. That is a different fact about
    // the pair — "we cannot pull" became "we are not exchanging at all" — so it
    // reports once more.
    assert_eq!(
        error_texts(&went_dark_events),
        vec![reported[0].clone()],
        "#4305: folding still-serving into the key rather than deleting it is what \
         keeps a pair going dark audible — exactly once. Got {went_dark_events:?}"
    );
}

/// Through the real initiator path: the pinned-identity refusal
/// routes through the same repeat-report gate as every other initiator failure.
///
/// The refusal fires at step 4 of `try_sync_with_peer` — before the dial — so
/// two real cycles cost nothing but the backoff gate between them. That is what
/// makes this the wiring pin the helper-level tests cannot be: it goes red if
/// the call site books the failure and emits its own event, if it passes a
/// `peer_id` the scheduler's memory is not keyed on, or if it passes a
/// `peer_refs` slice this peer is not in.
///
/// Three arms are driven because the suppression key is
/// `(text, still_serving)`: the pair going dark is still news, but it is news
/// once — not once per cycle, which a refusal that by its nature never resolves
/// on its own would otherwise produce.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_pinned_identity_refusal_is_wired_into_try_sync_with_peer_4203() {
    const PEER: &str = "PEER_IDENTITY_4203";
    const REFUSAL: &str = "peer identity does not match the one paired with this device";

    /// Two consecutive refusal cycles against the same peer, with the backoff
    /// the first one arms expired in between.
    async fn two_cycles(streamed_at: [Option<i64>; 2]) -> (Vec<SyncEvent>, u32) {
        let (pool, _dir) = test_pool().await;
        let materializer = Materializer::new(pool.clone());
        let scheduler = Arc::new(SyncScheduler::new());
        let sink = Arc::new(RecordingEventSink::new());
        let event_sink: Arc<dyn SyncEventSink> = sink.clone();
        let cancel = AtomicBool::new(false);
        let harness = ServiceHarness::new().await;

        // The row this peer is pinned to names a DIFFERENT key from the one the
        // discovery record announces — "a different device answering to a paired
        // peer's name", which is the condition step 4 refuses on.
        let peer = unreachable_peer(PEER);
        let mut peer_ref = make_peer_ref(PEER);
        peer_ref.endpoint_id = Some(mdns::test_endpoint_id("A_DIFFERENT_DEVICE").to_string());
        assert_ne!(
            peer_ref.endpoint_id.as_deref(),
            peer.endpoint_id.map(|k| k.to_string()).as_deref(),
            "precondition: the pinned key and the announced key must differ, or this \
             test would exercise the ordinary dial path"
        );

        let apply_host: Arc<dyn crate::apply_host::ApplyHost> = Arc::new(materializer.clone());
        for (cycle, streamed) in streamed_at.iter().enumerate() {
            // Per-cycle, so an arm can move the peer from "still
            // pulling from us" to "gone dark" between the two refusals — the
            // transition the key exists to keep audible.
            let mut peer_ref = peer_ref.clone();
            peer_ref.streamed_at = *streamed;
            let refs = vec![peer_ref];
            if cycle > 0 {
                // The first refusal booked a failure, which arms the backoff
                // gate at step 1. Expiring it is what makes the second call a
                // second *cycle* rather than an early return.
                assert!(
                    !scheduler.may_retry(PEER),
                    "the refusal arms the backoff gate"
                );
                scheduler.expire_backoff(PEER);
            }
            let ctx = SyncSessionContext {
                pool: &pool,
                device_id: "LOCAL_DEV",
                materializer: &apply_host,
                scheduler: &scheduler,
                event_sink: &event_sink,
                cancel: &cancel,
                endpoint: &harness.client_endpoint,
                bind_prefix_len: None,
                relay_url: None,
            };
            try_sync_with_peer(&ctx, &peer, &refs, None).await;
        }

        let events = sink.events();
        let failures = scheduler.failure_count(PEER);
        materializer.shutdown();
        (events, failures)
    }

    fn refusals(events: &[SyncEvent]) -> Vec<String> {
        events
            .iter()
            .filter_map(|e| match e {
                SyncEvent::Error { message, .. } => Some(message.clone()),
                _ => None,
            })
            .collect()
    }

    // ---- Arm A: the pair is visibly working in the other direction.
    let now = agaric_store::db::now_ms();
    let (fresh_events, fresh_failures) = two_cycles([Some(now), Some(now)]).await;
    assert_eq!(
        refusals(&fresh_events),
        vec![REFUSAL.to_string()],
        "#4203: two cycles of the same refusal against a peer that is still pulling \
         from us must raise ONE toast, not one per cycle; got {fresh_events:?}"
    );
    assert!(
        !fresh_events
            .iter()
            .any(|e| matches!(e, SyncEvent::Progress { state, .. } if state == "connecting")),
        "…and the refusal must still refuse: reaching the dial would mean step 4 \
         stopped gating. Got {fresh_events:?}"
    );
    assert_eq!(
        fresh_failures, 2,
        "…while the backoff is booked on every cycle — quieting the toast must not \
         quieten the scheduler"
    );

    // ---- Arm B: nothing is pulling from us either. The refusal is the whole
    // story of a peer we have lost, so it is told — and told
    // once. The condition does not resolve by itself, so repeating it every
    // cycle would teach the user to dismiss red toasts unread, costing them the
    // *next* one. The peer row carries it from here.
    let (dark_events, dark_failures) = two_cycles([None, None]).await;
    assert_eq!(
        refusals(&dark_events),
        vec![REFUSAL.to_string()],
        "#4305: an unchanged refusal against an unchanged peer is one toast per \
         streak, not one per resync interval; got {dark_events:?}"
    );
    assert_eq!(dark_failures, 2);

    // ---- Arm C: the peer was still pulling from us when we told the
    // user, and has since gone dark. That is new information — a key mismatch
    // while the pair still works is a nuisance, a key mismatch on a pair that
    // has stopped exchanging is the loss of the device — so it reports again.
    let (went_dark_events, went_dark_failures) = two_cycles([Some(now), None]).await;
    assert_eq!(
        refusals(&went_dark_events),
        vec![REFUSAL.to_string(), REFUSAL.to_string()],
        "#4305: still-serving lives in the suppression KEY, so a pair going dark \
         mid-streak surfaces the refusal a second time; got {went_dark_events:?}"
    );
    assert_eq!(went_dark_failures, 2);
}

/// Test 4: When the cancel flag is set before (or during) a sync session,
/// `run_sync_session` returns Err("[transport::driver] session cancelled") after
/// sending the initial `HeadExchange`.
///
/// Runs over a real loopback QUIC bi-stream. The peer is never driven: the
/// point is that the initiator gives up on its own signal, not that anyone
/// answered. `quic_pair` owns both endpoints, so the connection stays up for as
/// long as the fixture is held.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn run_sync_session_respects_cancel_flag() {
    let (pool, _dir) = test_pool().await;
    let materializer = Materializer::new(pool.clone());

    let mut pair = quic_pair().await;

    let mut orch = SyncOrchestrator::new(
        pool.clone(),
        "INITIATOR_DEV".to_string(),
        std::sync::Arc::new(materializer.clone()),
    );

    // Set the cancel flag BEFORE calling run_sync_session.
    let cancel = AtomicBool::new(true);
    let event_sink: Arc<dyn SyncEventSink> = Arc::new(RecordingEventSink::new());

    // run_sync_session:
    // 1. orch.start() → HeadExchange (succeeds)
    // 2. send_sync_message(...) (succeeds — the frame is written)
    // 3. the driver loop's pre-recv cancel check → Err("[transport::driver]
    //    session cancelled")
    let run_session_host: std::sync::Arc<dyn crate::apply_host::ApplyHost> =
        std::sync::Arc::new(materializer.clone());
    let result = run_sync_session(
        &mut orch,
        &mut pair.client.send,
        &mut pair.client.recv,
        &pair.client.conn,
        &cancel,
        &pool,
        &run_session_host,
        &event_sink,
    )
    .await;

    assert!(
        result.is_err(),
        "run_sync_session should return an error when cancelled"
    );
    // The cancellation error comes from the one session driver. Pinned exactly, not by
    // substring: `try_sync_with_peer` distinguishes a cancel from a failure by
    // reading the shared flag rather than by matching this text, so this
    // string is what a user and a log see and nothing else keeps it honest.
    let err = result.unwrap_err();
    assert!(
        matches!(&err, AppError::InvalidOperation(msg) if msg == "[transport::driver] session cancelled"),
        "expected AppError::InvalidOperation(\"[transport::driver] session cancelled\"), got: {err:?}"
    );

    materializer.shutdown();
}

// ======================================================================
// Additional edge-case tests for daemon async functions
// ======================================================================

/// When a DiscoveredPeer cannot be dialled at all, try_sync_with_peer returns
/// early with no events and no failure recorded.
///
/// Under iroh a dial names a KEY and the addresses are only
/// candidate paths to it, so the peer that cannot be dialled is the one with no
/// `endpoint_id` — the shape `build_fallback_peer` still synthesises from a
/// pre-iroh `peer_refs.last_address` row. An empty address list is not an
/// early exit at all: iroh is handed a keyed `EndpointAddr` with no paths and
/// fails the connect, which is a *failure*, not a skip.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn try_sync_with_peer_skips_peer_it_cannot_dial() {
    let (pool, _dir) = test_pool().await;
    let materializer = Materializer::new(pool.clone());
    let scheduler = Arc::new(SyncScheduler::new());
    let sink = Arc::new(RecordingEventSink::new());
    let event_sink: Arc<dyn SyncEventSink> = sink.clone();
    let cancel = AtomicBool::new(false);
    let harness = ServiceHarness::new().await;

    let peer = mdns::DiscoveredPeer {
        device_id: "PEER_NOADDR".to_string(),
        // No key: nothing to dial, whatever the addresses say.
        endpoint_id: None,
        addresses: vec!["192.168.1.1".parse().unwrap()],
        port: 9999,
    };
    let refs = vec![make_peer_ref("PEER_NOADDR")];

    let apply_host_ctx_1171: std::sync::Arc<dyn crate::apply_host::ApplyHost> =
        std::sync::Arc::new(materializer.clone());
    let ctx = SyncSessionContext {
        pool: &pool,
        device_id: "LOCAL",
        materializer: &apply_host_ctx_1171,
        scheduler: &scheduler,
        event_sink: &event_sink,
        cancel: &cancel,
        endpoint: &harness.client_endpoint,
        bind_prefix_len: None,
        relay_url: None,
    };
    try_sync_with_peer(&ctx, &peer, &refs, None).await;

    // And it is skipped before the per-peer lock too, not after it. The key is
    // derived from the endpoint id, so resolving that sits above the lock —
    // which also means a peer we cannot dial at all does not take and release a
    // lock on its way out. `gc_unused_peer_locks` counts the entries `try_lock_peer`
    // would have left behind; locking first would leave 1.
    assert_eq!(
        scheduler.gc_unused_peer_locks(),
        0,
        "#3511: a peer that cannot be dialled must not allocate a peer lock"
    );

    // No events — the peer is skipped before the "connecting" event
    assert_eq!(
        sink.events().len(),
        0,
        "no events should be emitted for a peer that cannot be dialled"
    );
    assert_eq!(
        scheduler.failure_count("PEER_NOADDR"),
        0,
        "no failure should be recorded for a peer that was never dialled"
    );

    materializer.shutdown();
}

/// A peer that announced no *name* is skipped before anything is spent on it.
///
/// The empty `device_id` is refused in four independent places (mDNS parse, here,
/// `bind_endpoint_id`, `get_peer_ref_by_endpoint_id`) because each closes the hole on
/// its own and an announcement is not the only way a `DiscoveredPeer` is built —
/// `build_fallback_peer` synthesises one from a `peer_refs` row. The row an empty id
/// produces is filtered out of `list_peer_refs` (`WHERE peer_id != ''`), so it is
/// absent from the device list and from unpair while still being present enough to
/// resolve the responder's unpaired-device gate.
///
/// # Why this asserts on events rather than the return value
///
/// The return value is `false` either way: without the skip the peer falls through to
/// the dial, which fails, which also returns `false`. What separates the two is what
/// was *spent* — the "connecting" event, the error event, and the recorded failure that
/// backs this nameless id off. Asserting zero of each is the only reading that can tell
/// the skip from the failure.
///
/// The endpoint id is real and the address is the same one
/// `try_sync_with_peer_emits_error_event_on_connection_failure` uses, so nothing but
/// the empty name distinguishes this case from that one — which emits exactly 2 events
/// and records 1 failure.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn try_sync_with_peer_skips_a_peer_with_no_device_id() {
    let (pool, _dir) = test_pool().await;
    let materializer = Materializer::new(pool.clone());
    let scheduler = Arc::new(SyncScheduler::new());
    let sink = Arc::new(RecordingEventSink::new());
    let event_sink: Arc<dyn SyncEventSink> = sink.clone();
    let cancel = AtomicBool::new(false);
    let harness = ServiceHarness::new().await;

    // Everything about this peer is well-formed except its name.
    let peer = unreachable_peer("");
    assert!(
        peer.endpoint_id.is_some(),
        "the fixture must carry a real key, or this test would exercise the \
         cannot-dial arm instead"
    );
    // A ref list that does not mention this peer, so the pinned-key check at step 4
    // could not be what stops it.
    let refs = vec![make_peer_ref("SOME_OTHER_PEER")];

    let apply_host: std::sync::Arc<dyn crate::apply_host::ApplyHost> =
        std::sync::Arc::new(materializer.clone());
    let ctx = SyncSessionContext {
        pool: &pool,
        device_id: "LOCAL",
        materializer: &apply_host,
        scheduler: &scheduler,
        event_sink: &event_sink,
        cancel: &cancel,
        endpoint: &harness.client_endpoint,
        bind_prefix_len: None,
        relay_url: None,
    };
    let cancelled = tokio::time::timeout(
        std::time::Duration::from_secs(60),
        try_sync_with_peer(&ctx, &peer, &refs, None),
    )
    .await
    .expect("try_sync_with_peer must complete within the timeout");

    assert!(!cancelled, "no session ran, so no cancel was observed");
    assert_eq!(
        sink.events().len(),
        0,
        "a nameless peer must be skipped before the 'connecting' event — reaching the \
         dial means the empty id was carried far enough to be bound"
    );
    assert_eq!(
        scheduler.failure_count(""),
        0,
        "nothing may be recorded against a device id that does not exist"
    );

    materializer.shutdown();
}

/// When the per-peer lock is already held, try_sync_with_peer returns
/// immediately — no events emitted.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn try_sync_with_peer_skips_when_peer_locked() {
    let (pool, _dir) = test_pool().await;
    let materializer = Materializer::new(pool.clone());
    let scheduler = Arc::new(SyncScheduler::new());
    let sink = Arc::new(RecordingEventSink::new());
    let event_sink: Arc<dyn SyncEventSink> = sink.clone();
    let cancel = AtomicBool::new(false);
    let harness = ServiceHarness::new().await;

    let peer = unreachable_peer("PEER_LOCKED");
    let refs = vec![make_peer_ref("PEER_LOCKED")];

    // Acquire the per-peer lock before calling try_sync_with_peer. The key is
    // the peer's endpoint id, not its device id — the responder cannot key on a device
    // id it has not been told, so both roles key on the handshake identity.
    let _guard = scheduler
        .try_lock_peer(&peer_lock_key(peer.endpoint_id.unwrap()))
        .unwrap();

    let apply_host_ctx_1219: std::sync::Arc<dyn crate::apply_host::ApplyHost> =
        std::sync::Arc::new(materializer.clone());
    let ctx = SyncSessionContext {
        pool: &pool,
        device_id: "LOCAL",
        materializer: &apply_host_ctx_1219,
        scheduler: &scheduler,
        event_sink: &event_sink,
        cancel: &cancel,
        endpoint: &harness.client_endpoint,
        bind_prefix_len: None,
        relay_url: None,
    };
    try_sync_with_peer(&ctx, &peer, &refs, None).await;

    assert_eq!(
        sink.events().len(),
        0,
        "no events should be emitted when peer is already locked"
    );

    materializer.shutdown();
}

/// Wait until `sink` holds `count` "connecting" events: that many attempts
/// have committed to a session and are dialling.
async fn until_dialling(sink: &RecordingEventSink, count: usize) {
    let started = std::time::Instant::now();
    while sink
        .events()
        .iter()
        .filter(|e| matches!(e, SyncEvent::Progress { state, .. } if state == "connecting"))
        .count()
        < count
    {
        assert!(
            started.elapsed() < std::time::Duration::from_secs(10),
            "the attempts never reached the dial"
        );
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
}

/// Is `event` the coded end of a user cancel for `peer_id`?
fn is_user_cancel(event: &SyncEvent, peer_id: &str) -> bool {
    matches!(
        event,
        SyncEvent::Error { remote_device_id, code: Some(crate::sync_events::SyncErrorCode::Cancelled), .. }
            if remote_device_id == peer_id
    )
}

/// A cancel while the peer has not answered the dial lands, ends the dial
/// at once, and books nothing. Before, the dial was not a live session, so
/// `request_cancel` dropped the cancel and the dial ran out its budget into a
/// failure. The peer never answers, so only the cancel can end the attempt
/// inside its connect budget.
///
/// The progress channel a `start_sync` left is taken before "connecting": the
/// dial and its cancel are what the device row shows, and its Cancel needs the
/// dial on screen.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_cancel_during_the_dial_ends_it_and_books_nothing_5739() {
    const PEER: &str = "PEER_DIAL_CANCEL_5739";
    let (pool, _dir) = test_pool().await;
    let materializer = Materializer::new(pool.clone());
    let scheduler = Arc::new(SyncScheduler::new());
    let base = Arc::new(RecordingEventSink::new());
    let event_sink: Arc<dyn SyncEventSink> = base.clone();
    let channel = Arc::new(RecordingEventSink::new());
    let channel_sink: Arc<dyn SyncEventSink> = channel.clone();
    scheduler.register_channel(PEER, Box::new(move |_base| channel_sink));
    let cancel = AtomicBool::new(false);
    let harness = ServiceHarness::new().await;

    let peer = unreachable_peer(PEER);
    let refs = vec![make_peer_ref(PEER)];
    let apply_host: Arc<dyn crate::apply_host::ApplyHost> = Arc::new(materializer.clone());
    let ctx = SyncSessionContext {
        pool: &pool,
        device_id: "LOCAL_DEV",
        materializer: &apply_host,
        scheduler: &scheduler,
        event_sink: &event_sink,
        cancel: &cancel,
        endpoint: &harness.client_endpoint,
        bind_prefix_len: None,
        relay_url: None,
    };

    let (was_cancelled, latched) =
        tokio::time::timeout(crate::sync_constants::CONNECT_TIMEOUT, async {
            tokio::join!(try_sync_with_peer(&ctx, &peer, &refs, None), async {
                until_dialling(&channel, 1).await;
                scheduler.request_cancel(&cancel)
            })
        })
        .await
        .expect("a cancel must end the dial before its connect budget does");

    assert!(
        latched,
        "a cancel during the dial must land: the dial is a live session"
    );
    assert!(
        was_cancelled,
        "the attempt reports the cancel, so a round stops"
    );
    let events = channel.events();
    assert!(
        matches!(&events[..], [SyncEvent::Progress { state, .. }, end]
            if state == "connecting" && is_user_cancel(end, PEER)),
        "the dial and its coded cancel go to the progress channel, got {events:?}"
    );
    assert!(
        base.events().is_empty(),
        "the channel wraps every event of the attempt"
    );
    assert_eq!(
        scheduler.failure_count(PEER),
        0,
        "#2537: a cancel books no failure"
    );
    assert!(
        scheduler.may_retry(PEER),
        "#2537: a cancel puts the peer in no backoff"
    );
    assert!(
        !scheduler.has_active_session(),
        "no live session is left behind"
    );
    assert!(
        !cancel.load(Ordering::Acquire),
        "the last owner out resets the flag"
    );
    assert!(
        scheduler
            .try_lock_peer(&peer_lock_key(peer.endpoint_id.unwrap()))
            .is_some(),
        "the per-peer lock is released"
    );
    assert!(
        scheduler.take_channel(PEER).is_none(),
        "the channel was used, not left behind"
    );

    materializer.shutdown();
}

/// `start_sync` answers "queued" once its probe finds the per-peer lock free. A
/// session the peer dials in can take the lock before the daemon's round does,
/// and the round then skips its dial. The press hears so on its progress
/// channel, as it would have from `start_sync` a moment later; left unanswered
/// it waited out its limit and reported a failed sync. A round with no press
/// waiting says nothing.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_queued_sync_whose_dial_is_skipped_for_a_running_session_is_answered() {
    const PEER: &str = "PEER_QUEUED_THEN_BUSY";
    for pressed in [true, false] {
        let (pool, _dir) = test_pool().await;
        let materializer = Materializer::new(pool.clone());
        let scheduler = Arc::new(SyncScheduler::new());
        let base = Arc::new(RecordingEventSink::new());
        let event_sink: Arc<dyn SyncEventSink> = base.clone();
        let channel = Arc::new(RecordingEventSink::new());
        if pressed {
            let channel_sink: Arc<dyn SyncEventSink> = channel.clone();
            scheduler.register_channel(PEER, Box::new(move |_base| channel_sink));
        }
        let cancel = AtomicBool::new(false);
        let harness = ServiceHarness::new().await;

        let peer = unreachable_peer(PEER);
        let refs = vec![make_peer_ref(PEER)];
        let _the_peers_session = scheduler
            .try_lock_peer(&peer_lock_key(peer.endpoint_id.unwrap()))
            .expect("setup: the session the peer dialled in holds the lock");
        let apply_host: Arc<dyn crate::apply_host::ApplyHost> = Arc::new(materializer.clone());
        let ctx = SyncSessionContext {
            pool: &pool,
            device_id: "LOCAL_DEV",
            materializer: &apply_host,
            scheduler: &scheduler,
            event_sink: &event_sink,
            cancel: &cancel,
            endpoint: &harness.client_endpoint,
            bind_prefix_len: None,
            relay_url: None,
        };

        let was_cancelled = try_sync_with_peer(&ctx, &peer, &refs, None).await;

        assert!(!was_cancelled, "nothing was cancelled");
        let answered: Vec<(String, String)> = channel
            .events()
            .into_iter()
            .map(|event| match event {
                SyncEvent::Progress {
                    state,
                    remote_device_id,
                    ..
                } => (state, remote_device_id),
                other => panic!("the press is answered by one progress update, got {other:?}"),
            })
            .collect();
        let expected: Vec<(String, String)> = if pressed {
            vec![("in_progress".to_owned(), PEER.to_owned())]
        } else {
            vec![]
        };
        assert_eq!(answered, expected, "pressed: {pressed}");
        assert!(
            base.events().is_empty(),
            "a skipped dial is no event for the rest of the app, got {:?}",
            base.events()
        );
        assert!(
            scheduler.take_channel(PEER).is_none(),
            "the channel is not left for the next, unrelated session"
        );
        assert_eq!(
            scheduler.failure_count(PEER),
            0,
            "a skipped dial failed nothing"
        );

        materializer.shutdown();
    }
}

/// A cancel reaches every session live when it was issued. An
/// attempt that ends on a cancel while a sibling session is still live leaves
/// the flag set for that sibling; only the last owner out resets it (its
/// no-sibling half is `a_cancel_during_the_dial_ends_it_and_books_nothing_5739`).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_dial_ended_by_a_cancel_leaves_the_flag_for_a_live_sibling_5739() {
    const PEER: &str = "PEER_SIBLING_5739";
    let (pool, _dir) = test_pool().await;
    let materializer = Materializer::new(pool.clone());
    let scheduler = Arc::new(SyncScheduler::new());
    let sink = Arc::new(RecordingEventSink::new());
    let event_sink: Arc<dyn SyncEventSink> = sink.clone();
    let harness = ServiceHarness::new().await;

    // A session still running elsewhere, and the cancel the user aimed at it.
    let sibling = scheduler.begin_session_activity();
    let cancel = AtomicBool::new(true);

    let peer = unreachable_peer(PEER);
    let refs = vec![make_peer_ref(PEER)];
    let apply_host: Arc<dyn crate::apply_host::ApplyHost> = Arc::new(materializer.clone());
    let ctx = SyncSessionContext {
        pool: &pool,
        device_id: "LOCAL_DEV",
        materializer: &apply_host,
        scheduler: &scheduler,
        event_sink: &event_sink,
        cancel: &cancel,
        endpoint: &harness.client_endpoint,
        bind_prefix_len: None,
        relay_url: None,
    };
    let was_cancelled = tokio::time::timeout(
        crate::sync_constants::CONNECT_TIMEOUT,
        try_sync_with_peer(&ctx, &peer, &refs, None),
    )
    .await
    .expect("a pending cancel ends the dial at once");

    assert!(was_cancelled, "the dial saw the pending cancel");
    assert!(
        sink.events()
            .last()
            .is_some_and(|e| is_user_cancel(e, PEER)),
        "the attempt ends as a user cancel, got {:?}",
        sink.events()
    );
    assert!(
        cancel.load(Ordering::Acquire),
        "#637: an owner that ends while a sibling is live must leave the cancel for it"
    );

    drop(sibling);
    materializer.shutdown();
}

/// With two attempts dialling at once, one cancel ends both. Each polls the
/// flag on its own clock, so whichever notices first must not reset it under the
/// other — that one would dial on into a failure booked against its peer.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_cancel_reaches_every_dialling_peer_not_only_the_first_to_notice_5739() {
    let (pool, _dir) = test_pool().await;
    let materializer = Materializer::new(pool.clone());
    let scheduler = Arc::new(SyncScheduler::new());
    let sink = Arc::new(RecordingEventSink::new());
    let event_sink: Arc<dyn SyncEventSink> = sink.clone();
    let cancel = AtomicBool::new(false);
    let harness = ServiceHarness::new().await;

    let (first, second) = (
        unreachable_peer("PEER_ONE_5739"),
        unreachable_peer("PEER_TWO_5739"),
    );
    let refs = vec![
        make_peer_ref("PEER_ONE_5739"),
        make_peer_ref("PEER_TWO_5739"),
    ];
    let apply_host: Arc<dyn crate::apply_host::ApplyHost> = Arc::new(materializer.clone());
    let ctx = SyncSessionContext {
        pool: &pool,
        device_id: "LOCAL_DEV",
        materializer: &apply_host,
        scheduler: &scheduler,
        event_sink: &event_sink,
        cancel: &cancel,
        endpoint: &harness.client_endpoint,
        bind_prefix_len: None,
        relay_url: None,
    };

    let (first_cancelled, second_cancelled, latched) =
        tokio::time::timeout(crate::sync_constants::CONNECT_TIMEOUT, async {
            tokio::join!(
                Box::pin(try_sync_with_peer(&ctx, &first, &refs, None)),
                Box::pin(try_sync_with_peer(&ctx, &second, &refs, None)),
                async {
                    until_dialling(&sink, 2).await;
                    scheduler.request_cancel(&cancel)
                },
            )
        })
        .await
        .expect("one cancel must end both dials before their connect budget does");

    assert!(latched, "the cancel lands on the live dials");
    assert!(
        first_cancelled && second_cancelled,
        "both attempts saw the cancel"
    );
    for peer in ["PEER_ONE_5739", "PEER_TWO_5739"] {
        assert!(
            sink.events().iter().any(|e| is_user_cancel(e, peer)),
            "{peer} ends as a user cancel, got {:?}",
            sink.events()
        );
        assert_eq!(scheduler.failure_count(peer), 0, "{peer} books no failure");
    }
    assert!(
        !cancel.load(Ordering::Acquire),
        "the last owner out resets the flag"
    );

    materializer.shutdown();
}

// ======================================================================
// Cancel flag ownership on early-exit paths
//
// Original cancel-flag invariant ("clear the flag on every exit path") was unsafe
// once Branch B started spawning one task per peer against a single SHARED
// cancel flag: an early-exiting task would clear a user cancel aimed at a
// still-running sibling. The corrected invariant: only a task that
// committed to a session (from its dial) OWNS the cancel and clears
// it, and only as the last live owner; early-exit paths (backoff / lock /
// no endpoint id / identity refusal) PRESERVE a pre-set flag so a
// sibling-targeted cancel survives.
// ======================================================================

/// The backoff-gate early return runs no session, so it must
/// PRESERVE a pre-set user cancel (it may be aimed at a still-running
/// sibling) — not clear it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancel_preserved_on_backoff_early_exit() {
    let (pool, _dir) = test_pool().await;
    let materializer = Materializer::new(pool.clone());
    let scheduler = Arc::new(SyncScheduler::new());
    let sink = Arc::new(RecordingEventSink::new());
    let event_sink: Arc<dyn SyncEventSink> = sink.clone();
    let cancel = AtomicBool::new(true); // cancel is set
    let harness = ServiceHarness::new().await;

    let peer = unreachable_peer("PEER_BACKOFF");
    let refs = vec![make_peer_ref("PEER_BACKOFF")];

    // Put peer in backoff so the gate triggers
    scheduler.record_failure("PEER_BACKOFF");
    assert!(
        !scheduler.may_retry("PEER_BACKOFF"),
        "peer must be in backoff"
    );

    let apply_host_ctx_1421: std::sync::Arc<dyn crate::apply_host::ApplyHost> =
        std::sync::Arc::new(materializer.clone());
    let ctx = SyncSessionContext {
        pool: &pool,
        device_id: "LOCAL",
        materializer: &apply_host_ctx_1421,
        scheduler: &scheduler,
        event_sink: &event_sink,
        cancel: &cancel,
        endpoint: &harness.client_endpoint,
        bind_prefix_len: None,
        relay_url: None,
    };
    try_sync_with_peer(&ctx, &peer, &refs, None).await;

    assert!(
        cancel.load(Ordering::Acquire),
        "#637: backoff early-exit must PRESERVE a pre-set cancel flag"
    );

    materializer.shutdown();
}

/// The already-syncing (per-peer lock held) early return runs
/// no session here, so it must PRESERVE a pre-set user cancel rather than
/// clear a sibling's cancel.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancel_preserved_on_already_syncing_early_exit() {
    let (pool, _dir) = test_pool().await;
    let materializer = Materializer::new(pool.clone());
    let scheduler = Arc::new(SyncScheduler::new());
    let sink = Arc::new(RecordingEventSink::new());
    let event_sink: Arc<dyn SyncEventSink> = sink.clone();
    let cancel = AtomicBool::new(true); // cancel is set
    let harness = ServiceHarness::new().await;

    let peer = unreachable_peer("PEER_LOCKED");
    let refs = vec![make_peer_ref("PEER_LOCKED")];

    // Hold the per-peer lock so the function returns early. Keyed on the
    // endpoint id, which is what `try_sync_with_peer` locks on.
    let _lock = scheduler
        .try_lock_peer(&peer_lock_key(peer.endpoint_id.unwrap()))
        .unwrap();

    let apply_host_ctx_1463: std::sync::Arc<dyn crate::apply_host::ApplyHost> =
        std::sync::Arc::new(materializer.clone());
    let ctx = SyncSessionContext {
        pool: &pool,
        device_id: "LOCAL",
        materializer: &apply_host_ctx_1463,
        scheduler: &scheduler,
        event_sink: &event_sink,
        cancel: &cancel,
        endpoint: &harness.client_endpoint,
        bind_prefix_len: None,
        relay_url: None,
    };
    try_sync_with_peer(&ctx, &peer, &refs, None).await;

    assert!(
        cancel.load(Ordering::Acquire),
        "#637: already-syncing early-exit must PRESERVE a pre-set cancel flag"
    );

    materializer.shutdown();
}

/// The undiallable-peer early return runs no session, so it must
/// PRESERVE a pre-set user cancel rather than clear a sibling's cancel.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancel_preserved_on_undiallable_peer_early_exit() {
    let (pool, _dir) = test_pool().await;
    let materializer = Materializer::new(pool.clone());
    let scheduler = Arc::new(SyncScheduler::new());
    let sink = Arc::new(RecordingEventSink::new());
    let event_sink: Arc<dyn SyncEventSink> = sink.clone();
    let cancel = AtomicBool::new(true); // cancel is set
    let harness = ServiceHarness::new().await;

    let peer = mdns::DiscoveredPeer {
        device_id: "PEER_NOADDR".to_string(),
        // No key → the early return, before anything is dialled.
        endpoint_id: None,
        addresses: vec!["192.168.1.1".parse().unwrap()],
        port: 9999,
    };
    let refs = vec![make_peer_ref("PEER_NOADDR")];

    let apply_host_ctx_1501: std::sync::Arc<dyn crate::apply_host::ApplyHost> =
        std::sync::Arc::new(materializer.clone());
    let ctx = SyncSessionContext {
        pool: &pool,
        device_id: "LOCAL",
        materializer: &apply_host_ctx_1501,
        scheduler: &scheduler,
        event_sink: &event_sink,
        cancel: &cancel,
        endpoint: &harness.client_endpoint,
        bind_prefix_len: None,
        relay_url: None,
    };
    try_sync_with_peer(&ctx, &peer, &refs, None).await;

    assert!(
        cancel.load(Ordering::Acquire),
        "#637: the undiallable-peer early-exit must PRESERVE a pre-set cancel flag"
    );

    materializer.shutdown();
}

// ======================================================================
// Responder gate tests, over a real admitted QUIC session
// ======================================================================
//
// `handle_incoming_sync` takes an `InboundSession`, which only the real
// admission path can produce, and the identity it reads is the ed25519 key the
// QUIC handshake authenticated. So a test that wants the responder to see
// `REMOTE_DEV` binds the dialling key to that row (`bind_client_as`),
// exactly as `confirm_pairing` and the initiator's TOFU do in production.

/// A connection whose authenticated key resolves to our
/// OWN device id is refused as a self-sync.
///
/// The key is resolved through `peer_refs` and the resulting `peer_id` is
/// compared — so the
/// case is set up by binding the dialling key to a row named after this device.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn handle_incoming_sync_rejects_self() {
    let (pool, _dir) = test_pool().await;
    let materializer = Materializer::new(pool.clone());
    let scheduler = Arc::new(SyncScheduler::new());
    let event_sink: Arc<dyn SyncEventSink> = Arc::new(RecordingEventSink::new());

    let harness = ServiceHarness::new().await;
    // The dialling endpoint resolves to LOCAL_DEV — this device's own id.
    bind_client_as(&pool, "LOCAL_DEV", &harness).await;

    let handle = spawn_responder(
        &harness,
        pool.clone(),
        "LOCAL_DEV",
        materializer.clone(),
        scheduler,
        event_sink,
        Arc::new(AtomicBool::new(false)),
    );

    let mut client = harness.dial().await;
    send_sync_message(
        &mut client.send,
        &head_exchange(vec![fake_head("LOCAL_DEV")], None),
    )
    .await
    .unwrap();

    let response = recv_sync_message(&mut client.recv).await.unwrap();
    assert_rejected(&response, &Rejection::Self_);

    close_and_join_ok(client, handle).await;
    materializer.shutdown();
}

/// Unpaired-device gate: a key with no `peer_refs` row and no pairing in progress is a stranger,
/// however well the handshake authenticated it.
///
/// QUIC proves *which key* dialled and proves it cryptographically — which is exactly
/// why this test still matters: anyone can generate a keypair, so "authenticated"
/// and "authorized to sync this vault" remain different questions.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn handle_incoming_sync_rejects_unpaired() {
    let (pool, _dir) = test_pool().await;
    let materializer = Materializer::new(pool.clone());
    let scheduler = Arc::new(SyncScheduler::new());
    let event_sink: Arc<dyn SyncEventSink> = Arc::new(RecordingEventSink::new());

    // No peer_refs row for the dialling key, and no pairing window open.
    let harness = ServiceHarness::new().await;

    let handle = spawn_responder(
        &harness,
        pool.clone(),
        "LOCAL_DEV",
        materializer.clone(),
        scheduler,
        event_sink,
        Arc::new(AtomicBool::new(false)),
    );

    let mut client = harness.dial().await;
    send_sync_message(
        &mut client.send,
        &head_exchange(vec![fake_head("UNKNOWN_DEVICE")], None),
    )
    .await
    .unwrap();

    let response = recv_sync_message(&mut client.recv).await.unwrap();
    assert_rejected(&response, &Rejection::Unpaired);

    close_and_join_ok(client, handle).await;
    materializer.shutdown();
}

/// The no-take-over guarantee: a key that is NOT bound to the target row is
/// refused even though a row for that device id exists with a *different* key.
///
/// An anonymous connection claiming a pinned device id in its `HeadExchange`
/// heads is unrepresentable: the handshake names a key and the heads are not an
/// identity input at all. What is representable is a peer that presents *some*
/// authenticated key and wants to be treated as `REMOTE_PAIRED`. It is refused,
/// and refused at the unpaired-device gate rather than by a hash comparison,
/// because the lookup runs on the key the handshake proved and finds nothing.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn handle_incoming_sync_rejects_a_key_not_bound_to_the_claimed_peer_800() {
    let (pool, _dir) = test_pool().await;
    let materializer = Materializer::new(pool.clone());
    let scheduler = Arc::new(SyncScheduler::new());
    let event_sink: Arc<dyn SyncEventSink> = Arc::new(RecordingEventSink::new());

    // The victim is fully paired AND already key-bound — to somebody else's key.
    peer_refs::upsert_peer_ref(&pool, "REMOTE_PAIRED")
        .await
        .unwrap();
    peer_refs::bind_endpoint_id(
        &pool,
        "REMOTE_PAIRED",
        &mdns::test_endpoint_id("the real REMOTE_PAIRED").to_string(),
    )
    .await
    .unwrap();

    // The attacker dials with its own key and claims the victim's id in its heads.
    let harness = ServiceHarness::new().await;
    assert_ne!(
        client_key(&harness),
        mdns::test_endpoint_id("the real REMOTE_PAIRED").to_string(),
        "test premise: the attacker must not hold the victim's key"
    );

    let handle = spawn_responder(
        &harness,
        pool.clone(),
        "LOCAL_DEV",
        materializer.clone(),
        scheduler,
        event_sink,
        Arc::new(AtomicBool::new(false)),
    );

    let mut client = harness.dial().await;
    send_sync_message(
        &mut client.send,
        &head_exchange(vec![fake_head("REMOTE_PAIRED")], None),
    )
    .await
    .unwrap();

    let response = recv_sync_message(&mut client.recv).await.unwrap();
    assert_rejected(&response, &Rejection::Unpaired);

    close_and_join_ok(client, handle).await;

    // And the claim left no trace: the victim's binding is untouched, so the
    // legitimate device can still connect.
    let victim = peer_refs::get_peer_ref(&pool, "REMOTE_PAIRED")
        .await
        .unwrap()
        .expect("the victim row must survive the refused claim");
    assert_eq!(
        victim.endpoint_id.as_deref(),
        Some(
            mdns::test_endpoint_id("the real REMOTE_PAIRED")
                .to_string()
                .as_str()
        ),
        "#800: a refused claim must not re-point the victim's key binding"
    );

    materializer.shutdown();
}

/// A paired peer one engine format behind (a 0.18 device dialling a
/// 0.19 one) is refused over a real QUIC session, and this device's error is
/// coded and names the peer as the older device.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_older_engine_format_is_refused_with_a_coded_error_naming_the_peer_5728() {
    assert_engine_format_refused(agaric_engine::loro::engine::ENGINE_FORMAT_VERSION - 1).await;
}

/// Engine format 4 is the last whose Loro bytes rode inside the JSON
/// frame. Such a peer would take this build's header frame for an unsupported
/// variant and the raw bytes after it for a frame, so it is refused at the
/// handshake with the coded mismatch instead.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_peer_sending_loro_bytes_inside_the_json_is_refused_with_the_coded_mismatch_5761() {
    assert_engine_format_refused(4).await;
}

/// A paired peer advertising an older engine format `version` is refused over a
/// real QUIC session: this device's one coded error names it as the older
/// device, and the dialling side gets the refusal as a frame.
async fn assert_engine_format_refused(version: u32) {
    let (pool, _dir) = test_pool().await;
    let materializer = Materializer::new(pool.clone());
    let sink = Arc::new(RecordingEventSink::new());
    let harness = ServiceHarness::new().await;
    bind_client_as(&pool, "REMOTE_OLDER", &harness).await;

    let handle = spawn_responder(
        &harness,
        pool.clone(),
        "LOCAL_DEV",
        materializer.clone(),
        Arc::new(SyncScheduler::new()),
        sink.clone(),
        Arc::new(AtomicBool::new(false)),
    );
    let mut client = harness.dial().await;
    let mut hello = head_exchange(vec![fake_head("REMOTE_OLDER")], None);
    if let SyncMessage::HeadExchange {
        engine_format_version,
        ..
    } = &mut hello
    {
        *engine_format_version = version;
    }
    send_sync_message(&mut client.send, &hello).await.unwrap();

    let reply = tokio::time::timeout(
        std::time::Duration::from_secs(15),
        recv_sync_message(&mut client.recv),
    )
    .await
    .expect("the responder answers");
    let Ok(SyncMessage::Error { message }) = reply else {
        panic!("the dialling side gets the refusal as a frame, got {reply:?}");
    };
    assert!(
        message.ends_with("update Agaric on this device"),
        "the refusal tells the older, dialling device to update itself: {message:?}"
    );
    client.conn.close(0u32.into(), b"test done");
    let result = tokio::time::timeout(std::time::Duration::from_secs(15), handle)
        .await
        .expect("the responder finishes")
        .expect("the responder task does not panic");
    assert!(result.is_err(), "the responder's session fails: {result:?}");

    let coded: Vec<(String, crate::sync_events::SyncErrorCode, Option<bool>)> = sink
        .events()
        .into_iter()
        .filter_map(|e| match e {
            SyncEvent::Error {
                remote_device_id,
                code: Some(code),
                peer_is_older,
                ..
            } => Some((remote_device_id, code, peer_is_older)),
            _ => None,
        })
        .collect();
    assert_eq!(
        coded,
        vec![(
            "REMOTE_OLDER".to_owned(),
            crate::sync_events::SyncErrorCode::EngineFormatMismatch,
            Some(true)
        )],
        "one coded error, naming the peer as the older device"
    );
    materializer.shutdown();
}

/// Play the responder for the next inbound session on `harness`: read the
/// initiator's `HeadExchange` and send the first of `answers`, then send each
/// later one in reply to the initiator's next message, and end the session the
/// way the production responder does.
fn spawn_scripted_responder(
    harness: &ServiceHarness,
    answers: Vec<SyncMessage>,
) -> tokio::task::JoinHandle<()> {
    let service = harness.service.clone();
    tokio::spawn(async move {
        let mut session = service
            .accept()
            .await
            .expect("the accept loop does not error")
            .expect("an inbound connection is admitted")
            .establish()
            .await
            .expect("the initiator opens its stream");
        let opening = recv_sync_message(&mut session.recv)
            .await
            .expect("the initiator's opening frame arrives");
        assert!(
            matches!(opening, SyncMessage::HeadExchange { .. }),
            "the initiator opens with a HeadExchange, got {opening:?}"
        );
        let spoke_last = !answers.is_empty();
        for (i, answer) in answers.iter().enumerate() {
            if i > 0 {
                recv_sync_message(&mut session.recv)
                    .await
                    .expect("the initiator's next message arrives");
            }
            send_sync_message(&mut session.send, answer)
                .await
                .expect("the scripted answer is sent");
        }
        if let Err(e) = crate::transport::driver::finish_session(
            spoke_last,
            &mut session.send,
            &session.conn,
            crate::transport::driver::SessionLimits::default(),
        )
        .await
        {
            tracing::debug!(error = %e, "the scripted responder's close failed");
        }
    })
}

/// Play the responder for the next inbound session on `harness`: read the
/// initiator's `HeadExchange`, send `frames` one after another without waiting
/// on the initiator, and close the stream.
fn spawn_unprompted_responder(
    harness: &ServiceHarness,
    frames: Vec<SyncMessage>,
) -> tokio::task::JoinHandle<()> {
    let service = harness.service.clone();
    tokio::spawn(async move {
        let mut session = service
            .accept()
            .await
            .expect("the accept loop does not error")
            .expect("an inbound connection is admitted")
            .establish()
            .await
            .expect("the initiator opens its stream");
        recv_sync_message(&mut session.recv)
            .await
            .expect("the initiator's opening frame arrives");
        for frame in &frames {
            send_sync_message(&mut session.send, frame)
                .await
                .expect("the frame is sent");
        }
        session.send.finish().expect("the stream closes");
        session.conn.closed().await;
    })
}

/// One `try_sync_with_peer` against a scripted responder on `harness`; the
/// initiator's events and the failures it booked against `peer_ref`'s peer.
async fn dial_scripted_responder(
    harness: &ServiceHarness,
    answer: Option<SyncMessage>,
    peer_ref: PeerRef,
) -> (Vec<SyncEvent>, u32) {
    let (pool, _dir) = test_pool().await;
    let materializer = Materializer::new(pool.clone());
    dial_scripted_responder_from(
        harness,
        answer.into_iter().collect(),
        peer_ref,
        pool,
        materializer,
    )
    .await
}

/// [`dial_scripted_responder`], dialling from the device `materializer` holds.
async fn dial_scripted_responder_from(
    harness: &ServiceHarness,
    answers: Vec<SyncMessage>,
    peer_ref: PeerRef,
    pool: SqlitePool,
    materializer: Materializer,
) -> (Vec<SyncEvent>, u32) {
    let responder = spawn_scripted_responder(harness, answers);
    dial_responder_from(harness, responder, peer_ref, pool, materializer).await
}

/// One `try_sync_with_peer` from the device `materializer` holds against
/// `responder`, the task answering the next inbound session on `harness`; the
/// initiator's events and the failures it booked against `peer_ref`'s peer.
async fn dial_responder_from<T>(
    harness: &ServiceHarness,
    responder: tokio::task::JoinHandle<T>,
    peer_ref: PeerRef,
    pool: SqlitePool,
    materializer: Materializer,
) -> (Vec<SyncEvent>, u32) {
    let scheduler = SyncScheduler::new();
    let peer_id = peer_ref.peer_id.clone();
    let events = dial_under(&scheduler, harness, peer_ref, &pool, &materializer).await;
    tokio::time::timeout(std::time::Duration::from_secs(20), responder)
        .await
        .expect("the responder finishes")
        .expect("the responder does not panic");
    let failures = scheduler.failure_count(&peer_id);
    materializer.shutdown();
    (events, failures)
}

/// One `try_sync_with_peer` from the device `materializer` holds, paced by
/// `scheduler`, towards `peer_ref`'s peer on `harness`; the events it emitted.
async fn dial_under(
    scheduler: &SyncScheduler,
    harness: &ServiceHarness,
    peer_ref: PeerRef,
    pool: &SqlitePool,
    materializer: &Materializer,
) -> Vec<SyncEvent> {
    let sink = Arc::new(RecordingEventSink::new());
    let event_sink: Arc<dyn SyncEventSink> = sink.clone();
    let cancel = AtomicBool::new(false);
    let apply_host: Arc<dyn crate::apply_host::ApplyHost> = Arc::new(materializer.clone());
    let ctx = SyncSessionContext {
        pool,
        device_id: "LOCAL_DEV",
        materializer: &apply_host,
        scheduler,
        event_sink: &event_sink,
        cancel: &cancel,
        endpoint: &harness.client_endpoint,
        bind_prefix_len: None,
        relay_url: None,
    };
    let peer = discovered_service_peer(&peer_ref.peer_id, harness);
    tokio::time::timeout(
        std::time::Duration::from_secs(30),
        try_sync_with_peer(&ctx, &peer, &[peer_ref], None),
    )
    .await
    .expect("try_sync_with_peer finishes");
    sink.events()
}

/// Every `SyncEvent::Error` in `events`, as `(code, peer_is_older)`.
fn reported_errors(
    events: &[SyncEvent],
) -> Vec<(Option<crate::sync_events::SyncErrorCode>, Option<bool>)> {
    events
        .iter()
        .filter_map(|e| match e {
            SyncEvent::Error {
                code,
                peer_is_older,
                ..
            } => Some((*code, *peer_is_older)),
            _ => None,
        })
        .collect()
}

/// The dialling side of an engine-format refusal. The responder runs
/// a newer format, so the refusal frame tells this device to update itself:
/// one coded error naming the peer as the newer device, and no generic
/// "Sync failed" after it to bury the explanation. The failure is still booked.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_engine_format_refusal_reaches_the_dialling_device_coded_and_once_6523() {
    // The refusal a real orchestrator sends an initiator on an older format.
    let (pool, _dir) = test_pool().await;
    let materializer = Materializer::new(pool.clone());
    let mut newer_responder =
        SyncOrchestrator::new(pool, "RESP6523".into(), Arc::new(materializer.clone()));
    let mut hello = head_exchange(vec![fake_head("LOCAL_DEV")], None);
    if let SyncMessage::HeadExchange {
        engine_format_version,
        ..
    } = &mut hello
    {
        *engine_format_version = agaric_engine::loro::engine::ENGINE_FORMAT_VERSION - 1;
    }
    let refusal = newer_responder
        .handle_message(hello)
        .await
        .expect("the gate answers")
        .expect("the gate answers with a refusal frame");
    materializer.shutdown();

    let harness = ServiceHarness::new().await;
    let (events, failures) =
        dial_scripted_responder(&harness, Some(refusal), make_peer_ref("RESP6523")).await;

    assert_eq!(
        reported_errors(&events),
        vec![(
            Some(crate::sync_events::SyncErrorCode::EngineFormatMismatch),
            Some(false)
        )],
        "one coded error naming the responder as the newer device, got {events:?}"
    );
    assert_eq!(failures, 1, "the refusal is booked against the peer");
}

/// A peer that has synced with us before and ends the session without
/// answering our `HeadExchange` is how a build without the refusal frame ends
/// an engine-format mismatch, so the error is coded for the frontend to say
/// "check the versions". A drop after the peer answered, or a silent end from
/// a peer that never synced with us, stays an uncoded failure.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_silent_end_after_head_exchange_from_a_synced_peer_is_coded_6523() {
    let synced = || {
        let mut peer_ref = make_peer_ref("RESP_SYNCED_6523");
        peer_ref.synced_at = Some(agaric_store::db::now_ms() - 86_400_000);
        peer_ref
    };
    let mid_session = SyncMessage::OpLogBatch {
        records: vec![],
        is_last: false,
    };

    let harness = ServiceHarness::new().await;
    let (silent, silent_failures) = dial_scripted_responder(&harness, None, synced()).await;
    let (dropped, _) = dial_scripted_responder(&harness, Some(mid_session), synced()).await;
    let (stranger, _) =
        dial_scripted_responder(&harness, None, make_peer_ref("RESP_NEW_6523")).await;

    assert_eq!(
        reported_errors(&silent),
        vec![(
            Some(crate::sync_events::SyncErrorCode::HandshakeUnanswered),
            None
        )],
        "a synced peer's silent end after HeadExchange is coded, got {silent:?}"
    );
    assert_eq!(silent_failures, 1, "and booked like any failure");
    assert_eq!(
        reported_errors(&dropped),
        vec![(None, None)],
        "a drop after the peer answered is an ordinary failure, got {dropped:?}"
    );
    assert_eq!(
        reported_errors(&stranger),
        vec![(None, None)],
        "a peer that never synced with us gets no version hint, got {stranger:?}"
    );
}

/// `LOCAL_DEV` after a restore from an older database, with one block minted
/// under its old peer id, and the frame of a peer's snapshot holding three
/// blocks `LOCAL_DEV` made before the restore: more of its own operations than
/// it holds itself.
async fn restored_device_and_its_peers_snapshot() -> (SqlitePool, TempDir, Materializer, SyncMessage)
{
    use crate::sync_protocol::loro_sync;
    use agaric_engine::loro::doc_key::DocKey;
    use agaric_engine::loro::registry::LoroEngineRegistry;

    let space = DocKey::from_stored("01HZ6523FORKEDSPACEAAAAAAA");
    let (peer_pool, _peer_dir) = test_pool().await;
    let peer_registry = LoroEngineRegistry::new();
    for id in ["01HZ6523FORKA", "01HZ6523FORKB", "01HZ6523FORKC"] {
        peer_registry
            .for_doc(&space, "LOCAL_DEV")
            .expect("for_doc")
            .engine_mut()
            .apply_create_block(id, "content", "made before the restore", None, 0)
            .expect("create");
    }
    let held_by_peer =
        loro_sync::prepare_outgoing_for_pool(&peer_pool, &peer_registry, &space, "LOCAL_DEV", None)
            .await
            .expect("prepare")
            .expect("a consistent space exports");

    let (pool, dir) = test_pool().await;
    let materializer = Materializer::new(pool.clone());
    materializer
        .loro_state()
        .registry
        .for_doc(&space, "LOCAL_DEV")
        .expect("for_doc")
        .engine_mut()
        .apply_create_block("01HZ6523FORKD", "content", "made after it", None, 0)
        .expect("create");
    let snapshot = SyncMessage::LoroSync {
        msg: held_by_peer,
        is_last: true,
    };
    (pool, dir, materializer, snapshot)
}

/// The peer holds more of this device's own operations than this
/// device does: the snapshot catch-up cannot merge its snapshot. The
/// failure is coded, so the frontend says why and what to do instead of
/// showing the raw text, and it is booked like any failure.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_snapshot_that_forks_this_devices_own_history_is_coded_6523() {
    let (pool, _dir, materializer, snapshot) = restored_device_and_its_peers_snapshot().await;

    // The session's stream, then the catch-up it asks for: both carry the fork.
    let harness = ServiceHarness::new().await;
    let (events, failures) = dial_scripted_responder_from(
        &harness,
        vec![snapshot.clone(), snapshot],
        make_peer_ref("RESP_FORK_6523"),
        pool,
        materializer,
    )
    .await;

    assert_eq!(
        reported_errors(&events),
        vec![(
            Some(crate::sync_events::SyncErrorCode::OwnHistoryFork),
            None
        )],
        "one coded error, got {events:?}"
    );
    let texts: Vec<&str> = events
        .iter()
        .filter_map(|e| match e {
            SyncEvent::Error { message, .. } => Some(message.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(
        texts,
        vec![super::session_supervisor::OWN_HISTORY_FORK_MESSAGE],
        "the text, which keys the once-per-streak report, carries no counter"
    );
    assert_eq!(failures, 1, "and booked like any failure");
}

/// A session whose exchange ends, after one space was imported, any way but
/// complete says what it imported: no `Complete` names it, and the next
/// session finds nothing new to report.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_session_that_fails_after_importing_says_what_it_imported() {
    use crate::sync_protocol::loro_sync_types::{LORO_SYNC_PROTOCOL_VERSION, LoroSyncMessage};
    use agaric_engine::loro::doc_key::DocKey;
    use agaric_engine::loro::registry::LoroEngineRegistry;

    const PEER: &str = "RESP_GONE_MID_STREAM";
    const PAGE: &str = "01HZ0000000000000000PAGE91";
    let space = DocKey::from_stored("01ARZ3NDEKTSV4RRFFQ69G5FAV");
    let peer_registry = LoroEngineRegistry::new();
    let bytes = {
        let mut held = peer_registry.for_doc(&space, PEER).expect("for_doc");
        let engine = held.engine_mut();
        engine
            .apply_create_block(PAGE, "page", "Plan", None, 0)
            .expect("create");
        engine.export_snapshot().expect("export")
    };
    let first_space_of_several = SyncMessage::LoroSync {
        msg: LoroSyncMessage::Snapshot {
            protocol_version: LORO_SYNC_PROTOCOL_VERSION,
            space_id: space,
            bytes,
        },
        is_last: false,
    };
    let gives_up = SyncMessage::Error {
        message: "gave up".into(),
    };
    let falls_back_to_a_snapshot = SyncMessage::ResetRequired {
        reason: "scripted".into(),
    };
    let offers_no_snapshot = SyncMessage::SyncComplete {
        last_hash: String::new(),
    };
    let from_the_exchange = (PEER, &[PAGE.to_owned()][..], Some(1));
    let from_an_empty_catch_up = (PEER, &[][..], Some(0));
    // More spaces were to follow. The peer closes or gives up instead, or
    // sends the rest as a snapshot catch-up, whose own report covers only
    // what the catch-up merged.
    let endings = [
        (vec![], 1, vec![from_the_exchange]),
        (vec![gives_up], 1, vec![from_the_exchange]),
        (
            vec![falls_back_to_a_snapshot.clone()],
            1,
            vec![from_the_exchange],
        ),
        (
            vec![falls_back_to_a_snapshot, offers_no_snapshot],
            0,
            vec![from_the_exchange, from_an_empty_catch_up],
        ),
    ];
    let harness = ServiceHarness::new().await;
    for (rest, failed, said) in endings {
        let (pool, _dir) = test_pool().await;
        let materializer = Materializer::new(pool.clone());
        let mut frames = vec![first_space_of_several.clone()];
        frames.extend(rest.clone());
        let responder = spawn_unprompted_responder(&harness, frames);
        let (events, failures) =
            dial_responder_from(&harness, responder, make_peer_ref(PEER), pool, materializer).await;

        assert_eq!(failures, failed, "after {rest:?}, got {events:?}");
        let imported: Vec<_> = events.iter().filter_map(SyncEvent::imported).collect();
        assert_eq!(imported, said, "after {rest:?}, got {events:?}");
    }
}

/// Sets the session's cancel flag when the session reports `state`, which is
/// where a press on Cancel lands for a user who saw that state.
struct CancelsAt {
    state: &'static str,
    cancel: Arc<AtomicBool>,
    events: RecordingEventSink,
}

impl SyncEventSink for CancelsAt {
    fn on_sync_event(&self, event: SyncEvent) {
        if matches!(&event, SyncEvent::Progress { state, .. } if state == self.state) {
            self.cancel.store(true, Ordering::SeqCst);
        }
        self.events.on_sync_event(event);
    }
}

/// A cancel during the snapshot catch-up ends it at its next wait on the peer,
/// as one during the exchange does: the catch-up's receives had no cancel, so
/// the session sat out the receive clock of a peer that had gone quiet. A
/// snapshot that had arrived is merged whole first, and the session says so.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_cancel_during_the_snapshot_catch_up_ends_it_at_the_next_receive() {
    use crate::sync_protocol::loro_sync_types::{LORO_SYNC_PROTOCOL_VERSION, LoroSyncMessage};
    use agaric_engine::loro::doc_key::DocKey;
    use agaric_engine::loro::registry::LoroEngineRegistry;

    const PEER: &str = "RESP_QUIET_IN_CATCH_UP";
    const PAGE: &str = "01HZ0000000000000000PAGE92";
    let space = DocKey::from_stored("01ARZ3NDEKTSV4RRFFQ69G5FAV");
    let bytes = {
        let peer_registry = LoroEngineRegistry::new();
        let mut held = peer_registry.for_doc(&space, PEER).expect("for_doc");
        let engine = held.engine_mut();
        engine
            .apply_create_block(PAGE, "page", "Plan", None, 0)
            .expect("create");
        engine.export_snapshot().expect("export")
    };
    let falls_back_to_a_snapshot = SyncMessage::ResetRequired {
        reason: "scripted".into(),
    };
    let first_space_of_several = SyncMessage::LoroSync {
        msg: LoroSyncMessage::Snapshot {
            protocol_version: LORO_SYNC_PROTOCOL_VERSION,
            space_id: space,
            bytes,
        },
        is_last: false,
    };
    let the_page = [PAGE.to_owned()];
    // The peer goes quiet, its stream open, before its offer and in the middle
    // of it.
    let cancelled_at = [
        (
            "reset_required",
            vec![falls_back_to_a_snapshot.clone()],
            vec![],
        ),
        (
            "loro_snapshot_merging",
            vec![falls_back_to_a_snapshot, first_space_of_several],
            vec![(PEER, &the_page[..], None)],
        ),
    ];
    let harness = ServiceHarness::new().await;
    for (state, frames, merged) in cancelled_at {
        let (pool, _dir) = test_pool().await;
        let materializer = Materializer::new(pool.clone());
        let scheduler = SyncScheduler::new();
        let cancel = Arc::new(AtomicBool::new(false));
        let sink = Arc::new(CancelsAt {
            state,
            cancel: Arc::clone(&cancel),
            events: RecordingEventSink::new(),
        });
        let event_sink: Arc<dyn SyncEventSink> = sink.clone();
        let responder = {
            let service = harness.service.clone();
            tokio::spawn(async move {
                let mut session = service
                    .accept()
                    .await
                    .expect("the accept loop does not error")
                    .expect("an inbound connection is admitted")
                    .establish()
                    .await
                    .expect("the initiator opens its stream");
                recv_sync_message(&mut session.recv)
                    .await
                    .expect("the initiator's opening frame arrives");
                for frame in &frames {
                    send_sync_message(&mut session.send, frame)
                        .await
                        .expect("the frame is sent");
                }
                session.conn.closed().await;
            })
        };

        let apply_host: Arc<dyn crate::apply_host::ApplyHost> = Arc::new(materializer.clone());
        let ctx = SyncSessionContext {
            pool: &pool,
            device_id: "LOCAL_DEV",
            materializer: &apply_host,
            scheduler: &scheduler,
            event_sink: &event_sink,
            cancel: &cancel,
            endpoint: &harness.client_endpoint,
            bind_prefix_len: None,
            relay_url: None,
        };
        let peer = discovered_service_peer(PEER, &harness);
        let was_cancelled = tokio::time::timeout(
            std::time::Duration::from_secs(15),
            try_sync_with_peer(&ctx, &peer, &[make_peer_ref(PEER)], None),
        )
        .await
        .unwrap_or_else(|_| panic!("a cancel at {state} must end the catch-up's wait on the peer"));
        tokio::time::timeout(std::time::Duration::from_secs(20), responder)
            .await
            .expect("the initiator closed the connection")
            .expect("the responder does not panic");

        assert!(was_cancelled, "at {state}: the attempt reports the cancel");
        let events = sink.events.events();
        assert!(
            events.last().is_some_and(|end| is_user_cancel(end, PEER)),
            "at {state}: the session ends as the user's cancel, got {events:?}"
        );
        let imported: Vec<_> = events.iter().filter_map(SyncEvent::imported).collect();
        assert_eq!(imported, merged, "at {state}, got {events:?}");
        let pages: Vec<String> = sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
            .bind(PAGE)
            .fetch_all(&pool)
            .await
            .unwrap();
        let whole: Vec<String> = merged.iter().map(|_| "Plan".to_owned()).collect();
        assert_eq!(
            pages, whole,
            "at {state}: a snapshot is merged whole or not at all"
        );
        assert_eq!(
            scheduler.failure_count(PEER),
            0,
            "at {state}: a cancel books no failure"
        );
        assert!(
            !cancel.load(Ordering::Acquire),
            "at {state}: the session that took the cancel resets the flag"
        );

        materializer.shutdown();
    }
}

/// The fork above fails the same way at every retry, and the whole
/// snapshot crosses again for each. Once a session has failed so, the daemon's
/// own dials (the backoff retry, the resync tick, an mDNS announcement, a
/// local edit) all stop at the scheduler's gate, and a press on Sync, which
/// clears the peer's backoff, dials at once.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_peer_whose_session_forked_is_dialled_again_only_on_a_press_7065() {
    const PEER: &str = "RESP_HELD_7065";
    let fork = (
        Some(crate::sync_events::SyncErrorCode::OwnHistoryFork),
        None,
    );
    let (pool, _dir, materializer, snapshot) = restored_device_and_its_peers_snapshot().await;
    let harness = ServiceHarness::new().await;
    let scheduler = SyncScheduler::new();
    let forked_session =
        || spawn_scripted_responder(&harness, vec![snapshot.clone(), snapshot.clone()]);
    let answered = |responder: tokio::task::JoinHandle<()>| async {
        tokio::time::timeout(std::time::Duration::from_secs(20), responder)
            .await
            .expect("the responder was dialled")
            .expect("the responder does not panic");
    };

    let responder = forked_session();
    let first = dial_under(
        &scheduler,
        &harness,
        make_peer_ref(PEER),
        &pool,
        &materializer,
    )
    .await;
    answered(responder).await;
    assert_eq!(
        reported_errors(&first),
        vec![fork],
        "precondition: the session failed as a history fork, got {first:?}"
    );

    scheduler.expire_backoff(PEER);
    assert!(
        !scheduler.may_retry(PEER),
        "the backoff running out does not make the peer dialable"
    );
    assert_eq!(
        scheduler.peers_due_for_resync(&[make_peer_ref(PEER)]),
        Vec::<String>::new(),
        "nor is it due at the resync tick"
    );
    // Nobody answers here, so a dial would time out and be booked.
    let undialled = dial_under(
        &scheduler,
        &harness,
        make_peer_ref(PEER),
        &pool,
        &materializer,
    )
    .await;
    assert!(undialled.is_empty(), "no dial, got {undialled:?}");
    assert_eq!(scheduler.failure_count(PEER), 1, "and nothing booked");

    // What `start_sync` does for a press, and for no timer.
    scheduler.clear_peer_backoff(PEER);
    let responder = forked_session();
    let pressed = dial_under(
        &scheduler,
        &harness,
        make_peer_ref(PEER),
        &pool,
        &materializer,
    )
    .await;
    answered(responder).await;
    assert_eq!(
        reported_errors(&pressed),
        vec![fork],
        "the press dials and reports that dial's result, got {pressed:?}"
    );
    materializer.shutdown();
}

/// The other side of the fork above: the peer was restored from an
/// older database and wrote again, so its snapshot reuses operation ids this
/// device holds with other content and Loro refuses the merge. The peer's own
/// responder asks for the reset and offers the snapshot. The failure is coded
/// for the frontend, under a text that carries no operation id, and booked
/// like any failure.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_snapshot_from_a_peer_that_forked_its_own_history_is_coded_7065() {
    use crate::sync_protocol::loro_sync;
    use agaric_engine::loro::doc_key::DocKey;
    use agaric_engine::loro::registry::LoroEngineRegistry;

    const PEER: &str = "RESP_FORK_7065";
    let space = DocKey::from_stored("01HZ7065FORKEDSPACEAAAAAAA");
    // What this device holds of the peer: three blocks the peer made before
    // it was restored.
    let (scratch_pool, _scratch_dir) = test_pool().await;
    let before_restore = LoroEngineRegistry::new();
    for id in ["01HZ7065FORKA", "01HZ7065FORKB", "01HZ7065FORKC"] {
        before_restore
            .for_doc(&space, PEER)
            .expect("for_doc")
            .engine_mut()
            .apply_create_block(id, "content", "made before the restore", None, 0)
            .expect("create");
    }
    let made_before_restore =
        loro_sync::prepare_outgoing_for_pool(&scratch_pool, &before_restore, &space, PEER, None)
            .await
            .expect("prepare")
            .expect("a consistent space exports");
    let (pool, _dir) = test_pool().await;
    let materializer = Materializer::new(pool.clone());
    let pulled = loro_sync::apply_remote(
        &pool,
        &materializer.loro_state().registry,
        "LOCAL_DEV",
        made_before_restore,
    )
    .await
    .expect("this device pulls what the peer made before the restore");
    assert!(
        matches!(pulled, loro_sync::ApplyOutcome::Imported { .. }),
        "precondition: this device holds the peer's three blocks, got {pulled:?}"
    );

    // The peer after the restore: one block, minted under the same peer id.
    let (peer_pool, _peer_dir) = test_pool().await;
    let peer_materializer = Materializer::new(peer_pool.clone());
    peer_materializer
        .loro_state()
        .registry
        .for_doc(&space, PEER)
        .expect("for_doc")
        .engine_mut()
        .apply_create_block("01HZ7065FORKD", "content", "made after it", None, 0)
        .expect("create");

    let harness = ServiceHarness::new().await;
    bind_client_as(&peer_pool, "LOCAL_DEV", &harness).await;
    let responder = spawn_responder(
        &harness,
        peer_pool,
        PEER,
        peer_materializer.clone(),
        Arc::new(SyncScheduler::new()),
        Arc::new(RecordingEventSink::new()),
        Arc::new(AtomicBool::new(false)),
    );
    let (events, failures) = dial_responder_from(
        &harness,
        responder,
        make_peer_ref(PEER),
        pool.clone(),
        materializer,
    )
    .await;
    peer_materializer.shutdown();

    assert_eq!(
        reported_errors(&events),
        vec![(
            Some(crate::sync_events::SyncErrorCode::PeerHistoryFork),
            None
        )],
        "one coded error, got {events:?}"
    );
    let texts: Vec<&str> = events
        .iter()
        .filter_map(|e| match e {
            SyncEvent::Error { message, .. } => Some(message.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(
        texts,
        vec![super::session_supervisor::PEER_HISTORY_FORK_MESSAGE],
        "the text, which keys the once-per-streak report, carries no operation id"
    );
    assert_eq!(failures, 1, "and booked like any failure");
    let kept_for_replay: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM loro_sync_inbox")
        .fetch_one(&pool)
        .await
        .expect("count inbox");
    assert_eq!(
        kept_for_replay, 0,
        "no replay can import the refused snapshot, and each retry would keep another"
    );
}

/// A dial that times out against a paired peer mDNS is not announcing,
/// and that has not pulled from us lately, is a device that is simply away: coded
/// `PeerAway` on every attempt, since the frontend shows it as a state rather
/// than a toast. Announced, still pulling from us, or never paired (the host a
/// pairing window scanned), the same timeout stays an uncoded failure, reported
/// once per streak.
///
/// Only the failure warns in the log: an away peer is retried every backoff cycle
/// for as long as it is away, and a warning per retry buried every other warning.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_dial_timeout_is_away_only_for_a_silent_peer_not_pulling_from_us_6523() {
    const PEER: &str = "PEER_AWAY_6523";

    /// Mirrors `snapshot::tests::WarnCapture` (test helper duplication is intentional).
    #[derive(Clone, Default)]
    struct LogCapture(Arc<std::sync::Mutex<Vec<u8>>>);
    impl std::io::Write for LogCapture {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(buf);
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for LogCapture {
        type Writer = LogCapture;
        fn make_writer(&'a self) -> Self::Writer {
            self.clone()
        }
    }

    /// A `peer_refs` row for the peer, last streamed to at `streamed_at`.
    fn paired(streamed_at: Option<i64>) -> Vec<PeerRef> {
        let mut peer_ref = make_peer_ref(PEER);
        peer_ref.streamed_at = streamed_at;
        vec![peer_ref]
    }

    /// Two dial cycles against an unreachable peer; the errors they reported, and
    /// how many of their timeouts were logged as warnings.
    async fn two_cycles(
        mdns_seen_at: Option<tokio::time::Instant>,
        refs: Vec<PeerRef>,
    ) -> (
        Vec<(Option<crate::sync_events::SyncErrorCode>, Option<bool>)>,
        usize,
    ) {
        let (pool, _dir) = test_pool().await;
        let materializer = Materializer::new(pool.clone());
        let scheduler = SyncScheduler::new().with_connect_timeout(UNANSWERED_DIAL_BUDGET);
        let sink = Arc::new(RecordingEventSink::new());
        let event_sink: Arc<dyn SyncEventSink> = sink.clone();
        let cancel = AtomicBool::new(false);
        let harness = ServiceHarness::new().await;
        let peer = unreachable_peer(PEER);
        let apply_host: Arc<dyn crate::apply_host::ApplyHost> = Arc::new(materializer.clone());
        let ctx = SyncSessionContext {
            pool: &pool,
            device_id: "LOCAL_DEV",
            materializer: &apply_host,
            scheduler: &scheduler,
            event_sink: &event_sink,
            cancel: &cancel,
            endpoint: &harness.client_endpoint,
            bind_prefix_len: None,
            relay_url: None,
        };
        let log = LogCapture::default();
        let subscriber = tracing_subscriber::fmt()
            .with_max_level(tracing::Level::WARN)
            .with_writer(log.clone())
            .with_ansi(false)
            .finish();
        {
            // The block_on thread polls the dial, so its thread-local default sees the warning.
            let _guard = tracing::subscriber::set_default(subscriber);
            for _ in 0..2 {
                scheduler.expire_backoff(PEER);
                tokio::time::timeout(
                    std::time::Duration::from_secs(60),
                    try_sync_with_peer(&ctx, &peer, &refs, mdns_seen_at),
                )
                .await
                .expect("the dial exhausts its own budget well inside the test timeout");
            }
        }
        assert_eq!(scheduler.failure_count(PEER), 2, "both cycles are booked");
        materializer.shutdown();
        let logged = String::from_utf8_lossy(&log.0.lock().unwrap()).into_owned();
        let timeout_warnings = logged.matches("did not answer the dial").count();
        (reported_errors(&sink.events()), timeout_warnings)
    }

    let away = (Some(crate::sync_events::SyncErrorCode::PeerAway), None);
    assert_eq!(
        two_cycles(None, paired(None)).await,
        (vec![away, away], 0),
        "a silent peer that is not pulling from us is away, on every attempt, and \
         waiting for it is no warning"
    );
    assert_eq!(
        two_cycles(Some(tokio::time::Instant::now()), paired(None)).await,
        (vec![(None, None)], 2),
        "a peer mDNS announces is on the network: its timeout is a failure, told once \
         and warned on every attempt"
    );
    assert_eq!(
        two_cycles(None, paired(Some(agaric_store::db::now_ms()))).await,
        (vec![(None, None)], 2),
        "a peer still pulling from us is not away: its timeout is a failure, told once \
         and warned on every attempt"
    );
    assert_eq!(
        two_cycles(None, vec![]).await,
        (vec![(None, None)], 2),
        "a peer this device never paired with is no device to wait for: its timeout \
         is a failure, told once and warned on every attempt"
    );
}

/// Per-peer lock: a second concurrent session with the same peer is refused.
///
/// The per-peer lock keys on the peer's endpoint id in both roles, so an
/// inbound session cannot run alongside an outbound one to the same install.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn handle_incoming_sync_rejects_busy_peer() {
    let (pool, _dir) = test_pool().await;
    let materializer = Materializer::new(pool.clone());
    let scheduler = Arc::new(SyncScheduler::new());
    let event_sink: Arc<dyn SyncEventSink> = Arc::new(RecordingEventSink::new());

    let harness = ServiceHarness::new().await;
    bind_client_as(&pool, "REMOTE_DEV", &harness).await;

    // Pre-acquire the per-peer lock to simulate a concurrent outbound session. The key
    // is the dialling endpoint's, which is what `try_sync_with_peer` would hold.
    let _guard = scheduler.try_lock_peer(&client_key(&harness)).unwrap();

    let handle = spawn_responder(
        &harness,
        pool.clone(),
        "LOCAL_DEV",
        materializer.clone(),
        scheduler.clone(),
        event_sink,
        Arc::new(AtomicBool::new(false)),
    );

    let mut client = harness.dial().await;
    send_sync_message(
        &mut client.send,
        &head_exchange(vec![fake_head("REMOTE_DEV")], None),
    )
    .await
    .unwrap();

    let response = recv_sync_message(&mut client.recv).await.unwrap();
    assert_rejected(&response, &Rejection::Busy);

    close_and_join_ok(client, handle).await;
    materializer.shutdown();
}

/// The dialling side of that refusal. Two devices that dial each other at
/// once each answer the other `Busy`; that is the scheduler working, so the
/// initiator books the failure (the backoff is what de-syncs the next two dials)
/// and ends the attempt with a quiet terminal `Progress`, never a red
/// `SyncEvent::Error`.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_busy_refusal_is_booked_and_ends_quietly_6051() {
    const INIT_DEV: &str = "INIT6051";
    const RESP_DEV: &str = "RESP6051";
    let harness = ServiceHarness::new().await;

    // The responder: knows the initiator, and is mid-session with it already.
    let (resp_pool, _resp_dir) = test_pool().await;
    let resp_mat = Materializer::new(resp_pool.clone());
    bind_client_as(&resp_pool, INIT_DEV, &harness).await;
    let resp_sched = Arc::new(SyncScheduler::new());
    let _their_own_dial = resp_sched.try_lock_peer(&client_key(&harness)).unwrap();
    let resp_task = spawn_responder(
        &harness,
        resp_pool,
        RESP_DEV,
        resp_mat.clone(),
        resp_sched.clone(),
        Arc::new(RecordingEventSink::new()),
        Arc::new(AtomicBool::new(false)),
    );

    // The initiator: the real daemon layer.
    let (init_pool, _init_dir) = test_pool().await;
    let init_mat = Materializer::new(init_pool.clone());
    let typed_sink = Arc::new(RecordingEventSink::new());
    let event_sink: Arc<dyn SyncEventSink> = typed_sink.clone();
    let scheduler = SyncScheduler::new();
    let cancel = AtomicBool::new(false);
    let apply_host: Arc<dyn crate::apply_host::ApplyHost> = Arc::new(init_mat.clone());
    let ctx = SyncSessionContext {
        pool: &init_pool,
        device_id: INIT_DEV,
        materializer: &apply_host,
        scheduler: &scheduler,
        event_sink: &event_sink,
        cancel: &cancel,
        endpoint: &harness.client_endpoint,
        bind_prefix_len: None,
        relay_url: None,
    };
    let peer = discovered_service_peer(RESP_DEV, &harness);
    tokio::time::timeout(
        std::time::Duration::from_secs(30),
        try_sync_with_peer(&ctx, &peer, &[make_peer_ref(RESP_DEV)], None),
    )
    .await
    .expect("try_sync_with_peer timed out");
    tokio::time::timeout(std::time::Duration::from_secs(20), resp_task)
        .await
        .expect("responder task timed out")
        .expect("responder task panicked")
        .expect("a refusal is not a responder error");

    assert_eq!(
        scheduler.failure_count(RESP_DEV),
        1,
        "the refusal is booked, so the backoff de-syncs the next pair of dials"
    );
    let events = typed_sink.events();
    let errors = events
        .iter()
        .filter(|e| matches!(e, SyncEvent::Error { .. }))
        .count();
    let terminal_progress = events
        .iter()
        .filter(|e| matches!(e, SyncEvent::Progress { state, .. } if state == "error"))
        .count();
    assert_eq!(
        errors, 0,
        "no red \"Sync failed\" for a Busy, got {events:?}"
    );
    assert_eq!(
        terminal_progress, 1,
        "the attempt still ends, quietly, got {events:?}"
    );
    resp_mat.shutdown();
    init_mat.shutdown();
}

/// A `Busy` refusal came from the bound key over the dialled address, so
/// that address is cached as a successful session's is. Without it, a device
/// that mDNS never shows (QR pairing needs no multicast) has no dialable path
/// left once its first sync after pairing collides with the peer's own.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_busy_refusal_caches_the_address_that_answered_6353() {
    const INIT_DEV: &str = "INIT6353";
    const RESP_DEV: &str = "RESP6353";
    let harness = ServiceHarness::new().await;

    let (resp_pool, _resp_dir) = test_pool().await;
    let resp_mat = Materializer::new(resp_pool.clone());
    bind_client_as(&resp_pool, INIT_DEV, &harness).await;
    let resp_sched = Arc::new(SyncScheduler::new());
    let _their_own_dial = resp_sched.try_lock_peer(&client_key(&harness)).unwrap();
    let resp_task = spawn_responder(
        &harness,
        resp_pool,
        RESP_DEV,
        resp_mat.clone(),
        resp_sched.clone(),
        Arc::new(RecordingEventSink::new()),
        Arc::new(AtomicBool::new(false)),
    );

    let (init_pool, _init_dir) = test_pool().await;
    let init_mat = Materializer::new(init_pool.clone());
    peer_refs::upsert_peer_ref(&init_pool, RESP_DEV)
        .await
        .unwrap();
    peer_refs::bind_endpoint_id(
        &init_pool,
        RESP_DEV,
        &harness.service.endpoint_id().to_string(),
    )
    .await
    .unwrap();
    let event_sink: Arc<dyn SyncEventSink> = Arc::new(RecordingEventSink::new());
    let scheduler = SyncScheduler::new();
    let cancel = AtomicBool::new(false);
    let apply_host: Arc<dyn crate::apply_host::ApplyHost> = Arc::new(init_mat.clone());
    let ctx = SyncSessionContext {
        pool: &init_pool,
        device_id: INIT_DEV,
        materializer: &apply_host,
        scheduler: &scheduler,
        event_sink: &event_sink,
        cancel: &cancel,
        endpoint: &harness.client_endpoint,
        bind_prefix_len: None,
        relay_url: None,
    };
    let peer = discovered_service_peer(RESP_DEV, &harness);
    let refs = peer_refs::list_peer_refs(&init_pool).await.unwrap();
    tokio::time::timeout(
        std::time::Duration::from_secs(30),
        try_sync_with_peer(&ctx, &peer, &refs, None),
    )
    .await
    .expect("try_sync_with_peer timed out");
    tokio::time::timeout(std::time::Duration::from_secs(20), resp_task)
        .await
        .expect("responder task timed out")
        .expect("responder task panicked")
        .expect("a refusal is not a responder error");

    assert_eq!(
        scheduler.failure_count(RESP_DEV),
        1,
        "precondition: the session was refused, not completed"
    );
    assert_eq!(
        peer_refs::get_peer_ref(&init_pool, RESP_DEV)
            .await
            .unwrap()
            .and_then(|r| r.last_address),
        Some(format!("{}:{}", peer.addresses[0], peer.port)),
        "the address the bound key answered on must be cached"
    );
    resp_mat.shutdown();
    init_mat.shutdown();
}

/// Unpairs `peer_id` from `pool` at the first event its device's session emits,
/// which comes after the session's gates have admitted the peer and before its
/// bookkeeping.
struct UnpairOnFirstEvent {
    pool: SqlitePool,
    peer_id: &'static str,
    unpaired: AtomicBool,
}

impl SyncEventSink for UnpairOnFirstEvent {
    fn on_sync_event(&self, _event: SyncEvent) {
        if self.unpaired.swap(true, Ordering::SeqCst) {
            return;
        }
        tokio::task::block_in_place(|| {
            tokio::runtime::Handle::current()
                .block_on(peer_refs::delete_peer_ref(&self.pool, self.peer_id))
                .expect("the peer is paired when its session starts");
        });
    }
}

/// A device the user unpairs while a session with it runs stays unpaired on both
/// sides: the session's bookkeeping and the responder's bind do not create its
/// row again.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn unpairing_during_a_session_keeps_the_peer_unpaired() {
    unpair_during_a_session(true).await;
}

/// The same for a paired peer whose row has no key yet, which the initiator binds
/// after the session.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn unpairing_an_unbound_peer_during_a_session_keeps_it_unpaired() {
    unpair_during_a_session(false).await;
}

/// One session in which each side unpairs the other at its first event.
/// `initiator_bound` is whether the initiator's row carries the responder's key.
async fn unpair_during_a_session(initiator_bound: bool) {
    const INIT_DEV: &str = "INITUNPAIR";
    const RESP_DEV: &str = "RESPUNPAIR";
    let harness = ServiceHarness::new().await;

    let (resp_pool, _resp_dir) = test_pool().await;
    let resp_mat = Materializer::new(resp_pool.clone());
    bind_client_as(&resp_pool, INIT_DEV, &harness).await;
    // Something to stream, so the responder's first event comes before its
    // bookkeeping rather than after it, as an empty vault's short-circuit does.
    make_local_edit_602(
        &resp_pool,
        &resp_mat,
        resp_mat.loro_state(),
        RESP_DEV,
        &agaric_engine::loro::doc_key::DocKey::from_stored("01HZ6956SPACEXXXXXXXXXXXXX"),
        "01HZ6956BLKXXXXXXXXXXXXXXX",
        "an edit to stream",
        1_736_942_400_000,
    )
    .await;
    let resp_sink = Arc::new(UnpairOnFirstEvent {
        pool: resp_pool.clone(),
        peer_id: INIT_DEV,
        unpaired: AtomicBool::new(false),
    });
    let resp_task = spawn_responder(
        &harness,
        resp_pool.clone(),
        RESP_DEV,
        resp_mat.clone(),
        Arc::new(SyncScheduler::new()),
        resp_sink.clone(),
        Arc::new(AtomicBool::new(false)),
    );

    let (init_pool, _init_dir) = test_pool().await;
    let init_mat = Materializer::new(init_pool.clone());
    peer_refs::upsert_peer_ref(&init_pool, RESP_DEV)
        .await
        .unwrap();
    if initiator_bound {
        peer_refs::bind_endpoint_id(
            &init_pool,
            RESP_DEV,
            &harness.service.endpoint_id().to_string(),
        )
        .await
        .unwrap();
    }
    let init_sink = Arc::new(UnpairOnFirstEvent {
        pool: init_pool.clone(),
        peer_id: RESP_DEV,
        unpaired: AtomicBool::new(false),
    });
    let event_sink: Arc<dyn SyncEventSink> = init_sink.clone();
    let scheduler = SyncScheduler::new();
    let cancel = AtomicBool::new(false);
    let apply_host: Arc<dyn crate::apply_host::ApplyHost> = Arc::new(init_mat.clone());
    let ctx = SyncSessionContext {
        pool: &init_pool,
        device_id: INIT_DEV,
        materializer: &apply_host,
        scheduler: &scheduler,
        event_sink: &event_sink,
        cancel: &cancel,
        endpoint: &harness.client_endpoint,
        bind_prefix_len: None,
        relay_url: None,
    };
    let peer = discovered_service_peer(RESP_DEV, &harness);
    let refs = peer_refs::list_peer_refs(&init_pool).await.unwrap();
    tokio::time::timeout(
        std::time::Duration::from_secs(30),
        try_sync_with_peer(&ctx, &peer, &refs, None),
    )
    .await
    .expect("try_sync_with_peer timed out");
    tokio::time::timeout(std::time::Duration::from_secs(20), resp_task)
        .await
        .expect("responder task timed out")
        .expect("responder task panicked")
        .expect("the responder session completes");

    assert_eq!(
        scheduler.failure_count(RESP_DEV),
        0,
        "precondition: the session completed"
    );
    assert!(
        init_sink.unpaired.load(Ordering::SeqCst) && resp_sink.unpaired.load(Ordering::SeqCst),
        "precondition: both sides unpaired during the session"
    );
    assert_eq!(
        peer_refs::get_peer_ref(&init_pool, RESP_DEV)
            .await
            .unwrap()
            .map(|r| r.peer_id),
        None,
        "the initiator's session re-created the row of the peer it unpaired"
    );
    assert_eq!(
        peer_refs::get_peer_ref(&resp_pool, INIT_DEV)
            .await
            .unwrap()
            .map(|r| r.peer_id),
        None,
        "the responder's session re-created the row of the peer it unpaired"
    );
    resp_mat.shutdown();
    init_mat.shutdown();
}

/// A harness whose dialling key sorts below (or above) the service's, so a test
/// of the glare tie-break can pin each side of it.
async fn harness_where_client_sorts_lower(lower: bool) -> ServiceHarness {
    loop {
        let harness = ServiceHarness::new().await;
        let client_lower =
            harness.client_endpoint.id().as_bytes() < harness.service.endpoint_id().as_bytes();
        if client_lower == lower {
            return harness;
        }
    }
}

/// The initiator side of a glare inside a pairing window: it dials a responder
/// whose own dial back holds the per-peer lock, so the answer is `Busy`.
/// Returns how many sync rounds the refused initiator asked for.
async fn rounds_asked_after_a_busy_in_the_pairing_window(harness: &ServiceHarness) -> u64 {
    const INIT_DEV: &str = "INITGLARE";
    const RESP_DEV: &str = "RESPGLARE";
    let (resp_pool, _resp_dir) = test_pool().await;
    let resp_mat = Materializer::new(resp_pool.clone());
    bind_client_as(&resp_pool, INIT_DEV, harness).await;
    let resp_sched = Arc::new(SyncScheduler::new());
    let _their_own_dial = resp_sched.try_lock_peer(&client_key(harness)).unwrap();
    let resp_task = spawn_responder(
        harness,
        resp_pool,
        RESP_DEV,
        resp_mat.clone(),
        resp_sched.clone(),
        Arc::new(RecordingEventSink::new()),
        Arc::new(AtomicBool::new(false)),
    );

    let (init_pool, _init_dir) = test_pool().await;
    let init_mat = Materializer::new(init_pool.clone());
    peer_refs::set_pending_pairing(&init_pool, "test-proof")
        .await
        .unwrap();
    let event_sink: Arc<dyn SyncEventSink> = Arc::new(RecordingEventSink::new());
    let scheduler = SyncScheduler::new();
    let cancel = AtomicBool::new(false);
    let apply_host: Arc<dyn crate::apply_host::ApplyHost> = Arc::new(init_mat.clone());
    let ctx = SyncSessionContext {
        pool: &init_pool,
        device_id: INIT_DEV,
        materializer: &apply_host,
        scheduler: &scheduler,
        event_sink: &event_sink,
        cancel: &cancel,
        endpoint: &harness.client_endpoint,
        bind_prefix_len: None,
        relay_url: None,
    };
    let peer = discovered_service_peer(RESP_DEV, harness);
    let before = scheduler.change_count();
    tokio::time::timeout(
        std::time::Duration::from_secs(30),
        try_sync_with_peer(&ctx, &peer, &[], None),
    )
    .await
    .expect("try_sync_with_peer timed out");
    tokio::time::timeout(std::time::Duration::from_secs(20), resp_task)
        .await
        .expect("responder task timed out")
        .expect("responder task panicked")
        .expect("a refusal is not a responder error");
    assert_eq!(
        scheduler.failure_count(RESP_DEV),
        0,
        "precondition: a refusal inside the pairing window books no backoff"
    );
    resp_mat.shutdown();
    init_mat.shutdown();
    scheduler.change_count() - before
}

/// Glare in the pairing window: both devices dialled at once and each refused
/// the other as `Busy`. No backoff is booked there and the resync round dials
/// only paired peers, so unless one side dials again the pairing never ends.
/// The side whose key sorts lower asks for one more round; the other waits for
/// it, or both would collide again.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn after_a_busy_in_the_pairing_window_only_the_lower_key_dials_again() {
    let lower = harness_where_client_sorts_lower(true).await;
    assert_eq!(
        rounds_asked_after_a_busy_in_the_pairing_window(&lower).await,
        1,
        "the lower key must ask for another round"
    );
    let higher = harness_where_client_sorts_lower(false).await;
    assert_eq!(
        rounds_asked_after_a_busy_in_the_pairing_window(&higher).await,
        0,
        "the higher key must leave the next dial to the lower one"
    );
}

/// The per-peer lock across the two roles: an inbound session is refused while an
/// OUTBOUND session with the same physical peer is in flight — *during the
/// pairing window*, which is the only window in which the two roles' keys could
/// disagree.
///
/// # Why this test and not `handle_incoming_sync_rejects_busy_peer`
///
/// That test pre-holds the lock with a bare `try_lock_peer`, so it asserts the
/// responder honours *a* lock. The per-peer lock is a stronger claim: mutual exclusion **across
/// roles**, which is a statement about two call sites agreeing on a spelling. A
/// test that exercises one role cannot see a disagreement. So the lock here is
/// held by the real `try_sync_with_peer`, and the two halves are checked to
/// overlap in time (`!outbound.is_finished()` on both sides of the exchange).
///
/// # The fixture detail the whole test hangs on
///
/// The joiner's `HeadExchange` advertises **no heads at all**. That is not
/// decoration — it is the case:
///
/// * `get_local_heads` reads only `op_log`, so a fresh joiner with an empty log
///   has no head of its own to advertise;
/// * the responder's `claimed_id` therefore resolves to `""`, and before this fix
///   the responder fell back to locking on the endpoint id while the initiator
///   locked on `peer.device_id` — two keys, no exclusion.
///
/// Hand this test `head_exchange(vec![fake_head("JOINING_DEV")], …)` instead and
/// it passes with or without the fix, because both roles would then have the
/// device id and would agree by accident. Empty heads is what makes it a test.
///
/// # Why the outbound half never connects
///
/// It dials the peer's real key at a loopback port nothing is bound to, so it sits
/// in `CONNECT_TIMEOUT` holding the peer lock — the state a live outbound session
/// is in, reached without needing a second full daemon. `lan_only` clears address
/// lookup and disables relays, so the dial cannot find the peer's endpoint by any
/// route other than the (dead) address given.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn inbound_is_refused_while_outbound_holds_the_same_peer_3511() {
    let (pool, _dir) = test_pool().await;
    let materializer = Materializer::new(pool.clone());
    // ONE scheduler, as in production: both roles on this device share it. Two
    // schedulers would make the test vacuous.
    let scheduler = Arc::new(SyncScheduler::new());

    // The pairing window: a pending marker and NO `peer_refs` row for the joiner.
    let proof = crate::pairing::pairing_proof("the pairing passphrase");
    peer_refs::set_pending_pairing(&pool, &proof).await.unwrap();

    // `harness.service` is THIS device's inbound service; `harness.client_endpoint` is
    // the PEER's endpoint — the identity that dials us, and the identity we dial.
    let harness = ServiceHarness::new().await;
    // A second harness, used only for its endpoint: this device's outbound dialler.
    let local = ServiceHarness::new().await;
    assert_ne!(
        local.client_endpoint.id(),
        harness.client_endpoint.id(),
        "precondition: the dialler and the peer must be distinct identities"
    );
    assert!(
        peer_refs::get_peer_ref_by_endpoint_id(&pool, &client_key(&harness))
            .await
            .unwrap()
            .is_none(),
        "precondition: the peer must be unbound — that is what the pairing window is"
    );

    // ── the outbound half ────────────────────────────────────────────────────
    //
    // The same physical peer as seen from the initiator's side: a device id (which
    // the initiator always has, from the announcement) and the endpoint id it dials.
    let peer = mdns::DiscoveredPeer {
        device_id: "JOINING_DEV".to_string(),
        endpoint_id: Some(harness.client_endpoint.id()),
        addresses: vec!["127.0.0.1".parse().unwrap()],
        port: 1,
    };

    let out_sink = Arc::new(RecordingEventSink::new());
    let outbound = tokio::spawn({
        let pool = pool.clone();
        let scheduler = scheduler.clone();
        let materializer = materializer.clone();
        let endpoint = local.client_endpoint.clone();
        let out_sink = out_sink.clone();
        let peer = peer.clone();
        async move {
            let apply_host: Arc<dyn crate::apply_host::ApplyHost> = Arc::new(materializer);
            let event_sink: Arc<dyn SyncEventSink> = out_sink;
            let cancel = AtomicBool::new(false);
            let ctx = SyncSessionContext {
                pool: &pool,
                device_id: "LOCAL_DEV",
                materializer: &apply_host,
                scheduler: &scheduler,
                event_sink: &event_sink,
                cancel: &cancel,
                endpoint: &endpoint,
                bind_prefix_len: None,
                relay_url: None,
            };
            // An empty ref list, so the step-4 pinned-key check cannot be what stops
            // (or fails to stop) anything here.
            try_sync_with_peer(&ctx, &peer, &[], None).await
        }
    });

    // Barrier: the "connecting" event is emitted AFTER the per-peer lock is taken and
    // BEFORE the dial — so it marks the start
    // of the overlap window without itself assuming which key was used.
    wait_for(
        || !out_sink.events().is_empty(),
        std::time::Duration::from_secs(10),
        "the outbound half takes the peer lock and reaches its dial",
    )
    .await;
    assert!(
        !outbound.is_finished(),
        "fixture: the outbound half must still hold the peer lock when the inbound \
         session arrives"
    );

    // ── the inbound half, from that same peer ────────────────────────────────
    let in_sink: Arc<dyn SyncEventSink> = Arc::new(RecordingEventSink::new());
    let handle = spawn_responder(
        &harness,
        pool.clone(),
        "LOCAL_DEV",
        materializer.clone(),
        scheduler.clone(),
        in_sink,
        Arc::new(AtomicBool::new(false)),
    );

    let mut client = harness.dial().await;
    send_sync_message(
        &mut client.send,
        // No heads: the fresh joiner. See the doc comment — this is the fixture
        // detail that makes the two roles' keys differ before the fix.
        &head_exchange(vec![], Some(proof.clone())),
    )
    .await
    .unwrap();

    let response = tokio::time::timeout(
        std::time::Duration::from_secs(10),
        recv_sync_message(&mut client.recv),
    )
    .await
    .expect(
        "the responder must answer the inbound HeadExchange; a silent responder here \
         means it was admitted past the per-peer lock and is running a session that overlaps the \
         outbound one",
    )
    .unwrap();

    assert!(
        !outbound.is_finished(),
        "fixture: the outbound half must still have been holding the peer lock while \
         the responder decided — otherwise there was nothing to contend with"
    );
    assert_rejected(&response, &Rejection::Busy);

    outbound.abort();
    close_and_join_ok(client, handle).await;
    materializer.shutdown();
}

/// The documented pairing flow leaves the responder with NO `peer_refs`
/// row at confirm time — `confirm_pairing_inner` only writes the
/// `set_pending_pairing` marker, because the QR carries a passphrase and not the
/// joiner's identity. The first post-pair connection therefore arrives from a
/// device this side has never heard of.
///
/// `peer_refs.endpoint_id` cannot be written
/// before the key that fills it has connected, so an unbound key during the
/// pairing window is still the normal case and the unpaired-device gate would still
/// deadlock pairing without this exception.
///
/// The transition is proven by pre-acquiring the per-peer lock: a device that
/// gets past the unpaired-device gate lands on the busy branch, an observably different answer from
/// the "not paired" rejection.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn handle_incoming_sync_admits_first_connection_while_pairing_pending() {
    let (pool, _dir) = test_pool().await;
    let materializer = Materializer::new(pool.clone());
    let scheduler = Arc::new(SyncScheduler::new());
    let event_sink: Arc<dyn SyncEventSink> = Arc::new(RecordingEventSink::new());

    // The responder has just confirmed pairing: no peer_refs row exists yet,
    // only the marker, which is what admits an unbound key past the unpaired-device gate.
    let expected_proof = crate::pairing::pairing_proof("pass one two three four");
    peer_refs::set_pending_pairing(&pool, &expected_proof)
        .await
        .unwrap();
    assert!(
        peer_refs::is_pending_pairing(&pool).await.unwrap(),
        "precondition: a pairing must be pending"
    );

    let harness = ServiceHarness::new().await;

    // Pre-acquire the per-peer lock so that — and only if — the connection gets
    // PAST the unpaired-device gate, it lands on the busy branch. The key is the
    // dialling endpoint's, which is what both roles lock on; the harness therefore has
    // to exist before the lock is taken.
    let _guard = scheduler.try_lock_peer(&client_key(&harness)).unwrap();

    assert!(
        peer_refs::get_peer_ref_by_endpoint_id(&pool, &client_key(&harness))
            .await
            .unwrap()
            .is_none(),
        "precondition: the joiner's key must be unknown to this device"
    );

    let handle = spawn_responder(
        &harness,
        pool.clone(),
        "LOCAL_DEV",
        materializer.clone(),
        scheduler.clone(),
        event_sink,
        Arc::new(AtomicBool::new(false)),
    );

    let mut client = harness.dial().await;
    send_sync_message(
        &mut client.send,
        // The matching proof is what admits the device past the unpaired-device gate.
        &head_exchange(vec![fake_head("JOINING_DEV")], Some(expected_proof.clone())),
    )
    .await
    .unwrap();

    let response = recv_sync_message(&mut client.recv).await.unwrap();
    assert_rejected(&response, &Rejection::Busy);
    assert_ne!(
        &response,
        &SyncMessage::Error {
            message: Rejection::Unpaired.peer_message().to_owned()
        },
        "#1519: the first post-pair connection must NOT be rejected as unpaired \
         while a pairing is pending"
    );

    close_and_join_ok(client, handle).await;
    materializer.shutdown();
}

/// Passphrase-proof driver: with a pairing pending (the marker holding the proof for
/// `"the real passphrase"`), drive `handle_incoming_sync` against a first
/// connection from an unbound key that offers `offered_proof`, and return
/// `(response, victim_was_bound, still_pending, events)`, the events being
/// what this device told its own user.
///
/// The per-peer lock for the dialling endpoint is pre-held throughout, so an
/// ADMITTED connection has a distinct observable — the busy rejection — rather
/// than running a whole session. That makes one driver serve the reject cases
/// and the admit case alike.
#[cfg(test)]
async fn run_pairing_proof_scenario_855(
    offered_proof: Option<String>,
) -> (SyncMessage, bool, bool, Vec<SyncEvent>) {
    let (pool, _dir) = test_pool().await;
    let materializer = Materializer::new(pool.clone());
    let scheduler = Arc::new(SyncScheduler::new());
    let sink = Arc::new(RecordingEventSink::new());
    let event_sink: Arc<dyn SyncEventSink> = sink.clone();

    let expected_proof = crate::pairing::pairing_proof("the real passphrase");
    peer_refs::set_pending_pairing(&pool, &expected_proof)
        .await
        .unwrap();

    let harness = ServiceHarness::new().await;
    // The responder locks on the dialling endpoint's key, so that is what has to
    // be pre-held for an admitted connection to land on the busy branch.
    let _guard = scheduler.try_lock_peer(&client_key(&harness)).unwrap();

    let handle = spawn_responder(
        &harness,
        pool.clone(),
        "LOCAL_DEV",
        materializer.clone(),
        scheduler.clone(),
        event_sink,
        Arc::new(AtomicBool::new(false)),
    );

    let mut client = harness.dial().await;
    send_sync_message(
        &mut client.send,
        &head_exchange(vec![fake_head("VICTIM_DEV")], offered_proof),
    )
    .await
    .unwrap();

    let response = recv_sync_message(&mut client.recv).await.unwrap();
    close_and_join_ok(client, handle).await;

    // Did the connection get TOFU-bound as the victim device? The key binding is
    // the thing an admitted attacker would walk away with.
    let victim_was_bound = peer_refs::get_peer_ref(&pool, "VICTIM_DEV")
        .await
        .unwrap()
        .is_some();
    let still_pending = peer_refs::is_pending_pairing(&pool).await.unwrap();

    materializer.shutdown();
    (response, victim_was_bound, still_pending, sink.events())
}

/// A caller that offers no proof during a pairing window is not pairing: it is
/// a device that still lists this one, dialling on its schedule. It is turned
/// away with the same words as before, and this device's user is not told
/// "wrong passphrase" for one they may have typed correctly. A proof that does
/// not match is a mistyped passphrase, and they are told.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn only_a_proof_that_does_not_match_is_this_users_wrong_passphrase() {
    let wrong = crate::pairing::pairing_proof("a wrong passphrase guess");
    let wrong_passphrase = vec![Rejection::PairingProofMissing.peer_message().to_owned()];
    for (offered, told) in [(None, vec![]), (Some(wrong), wrong_passphrase)] {
        let (response, _, _, events) = run_pairing_proof_scenario_855(offered.clone()).await;
        assert_rejected(&response, &Rejection::PairingProofMissing);
        let errors: Vec<String> = events
            .into_iter()
            .map(|event| match event {
                SyncEvent::Error { message, .. } => message,
                other => panic!("a rejection reports nothing else, got {other:?}"),
            })
            .collect();
        assert_eq!(errors, told, "offered {offered:?}");
    }
}

/// An unpaired device that connects during the pairing window
/// with NO passphrase proof is REJECTED at the unpaired-device gate, is never bound, and
/// does not consume the pairing window.
///
/// **This is the most important test in this file.** QUIC proves *which key*
/// dialled; it says nothing about whether that key may touch this vault, and
/// anyone can generate a keypair. Without the proof, the pairing window would
/// admit *and bind* whichever endpoint happened to connect during it. The proof's job is to
/// authorize a genuine but unknown identity.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn handle_incoming_sync_rejects_pairing_without_proof_855() {
    let (response, victim_bound, still_pending, _) = run_pairing_proof_scenario_855(None).await;
    assert_rejected(&response, &Rejection::PairingProofMissing);
    assert!(
        !victim_bound,
        "#855: a proofless connection must never be bound as the victim device"
    );
    assert!(
        still_pending,
        "#855: a rejected proofless attempt must not consume the pairing window"
    );
}

/// The same, but the peer offers a WRONG proof — a value it
/// guessed or minted without knowing the passphrase. Constant-time-mismatched →
/// rejected, never bound, window preserved.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn handle_incoming_sync_rejects_pairing_with_wrong_proof_855() {
    let wrong = crate::pairing::pairing_proof("a wrong passphrase guess");
    let (response, victim_bound, still_pending, _) =
        run_pairing_proof_scenario_855(Some(wrong)).await;
    assert_rejected(&response, &Rejection::PairingProofMissing);
    assert!(
        !victim_bound,
        "#855: an attacker with a wrong proof must never be bound as the victim device"
    );
    assert!(
        still_pending,
        "#855: a rejected wrong-proof attempt must not consume the pairing window"
    );
}

/// The SAME unbound key, during the SAME pairing
/// window, offering the RIGHT proof is admitted past the unpaired-device gate — landing on the
/// pre-held lock's busy branch rather than on either rejection.
///
/// Without this the two tests above would be satisfied by a responder that
/// refuses everything, which is not the property the proof exists for.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn handle_incoming_sync_admits_pairing_with_correct_proof_855() {
    let right = crate::pairing::pairing_proof("the real passphrase");
    let (response, _victim_bound, still_pending, _) =
        run_pairing_proof_scenario_855(Some(right)).await;
    assert_rejected(&response, &Rejection::Busy);
    assert!(
        still_pending,
        "the pairing window is consumed by a completed session, not by admission"
    );
}

/// Drive the real command layer on TWO devices, then feed
/// the joiner's resulting proof into the responder's passphrase-proof gate.
///
/// This closes a loop the unit tests can only assert half of. The host runs
/// `start_pairing_armed_inner` (what the `start_pairing` command calls) and the
/// joiner runs `start_pairing_inner` + `confirm_pairing_inner` with the host's
/// passphrase — the exact production call sequence, on two independent pools.
///
/// As in `handle_incoming_sync_admits_first_connection_while_pairing_pending`,
/// the per-peer lock is pre-held so admission has an observable that is not a
/// whole sync session.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn pairing_proof_from_two_device_command_flow_is_admitted_3463() {
    // --- Device JOINER: real command-layer pairing with the HOST's passphrase.
    let (joiner_pool, _joiner_dir) = test_pool().await;
    let joiner_state = std::sync::Mutex::new(None);
    let joiner_sched = SyncScheduler::new();

    // --- Device HOST: the test's responder. Its pool is the daemon's pool.
    let (pool, _dir) = test_pool().await;
    let materializer = Materializer::new(pool.clone());
    let scheduler = Arc::new(SyncScheduler::new());
    let event_sink: Arc<dyn SyncEventSink> = Arc::new(RecordingEventSink::new());

    publish_daemon_endpoint(&scheduler, "LOCAL_DEV");
    let host_passphrase = crate::pairing::start_pairing_armed(
        &pool,
        &std::sync::Mutex::new(None),
        &scheduler,
        "LOCAL_DEV",
    )
    .await
    .unwrap()
    .passphrase;

    // The joiner's dialog mints a competing passphrase of its own, but the user
    // types the host's.
    crate::pairing::start_pairing(&joiner_state, "JOINING_DEV").unwrap();
    crate::pairing::confirm_pairing(
        &joiner_pool,
        &joiner_state,
        &joiner_sched,
        host_passphrase,
        None,
    )
    .await
    .expect("#3463: the joiner accepts the host's passphrase");

    // What the initiator puts on the wire (`session_state_machine::start`).
    let offered_proof = peer_refs::get_pending_pairing_proof(&joiner_pool)
        .await
        .unwrap()
        .expect("#3463: the joiner must hold a pending-pairing marker after confirm");

    assert!(
        peer_refs::get_peer_ref(&pool, "JOINING_DEV")
            .await
            .unwrap()
            .is_none(),
        "precondition: the joining device must still be unpaired on the host"
    );
    let harness = ServiceHarness::new().await;
    // Pre-held on the dialling endpoint's key, the spelling both roles use.
    let _guard = scheduler.try_lock_peer(&client_key(&harness)).unwrap();

    let handle = spawn_responder(
        &harness,
        pool.clone(),
        "LOCAL_DEV",
        materializer.clone(),
        scheduler.clone(),
        event_sink,
        Arc::new(AtomicBool::new(false)),
    );

    let mut client = harness.dial().await;
    send_sync_message(
        &mut client.send,
        &head_exchange(vec![fake_head("JOINING_DEV")], Some(offered_proof)),
    )
    .await
    .unwrap();

    let response = recv_sync_message(&mut client.recv).await.unwrap();
    close_and_join_ok(client, handle).await;
    materializer.shutdown();

    assert_rejected(&response, &Rejection::Busy);
    assert_ne!(
        &response,
        &SyncMessage::Error {
            message: Rejection::Unpaired.peer_message().to_owned()
        },
        "#3463: the joiner must not be rejected as unpaired"
    );
    assert_ne!(
        &response,
        &SyncMessage::Error {
            message: Rejection::PairingProofMissing.peer_message().to_owned()
        },
        "#3463: the joiner's proof must satisfy the #855 constant-time check"
    );
}

/// The pending-pairing exception is gated on the marker — an
/// unbound key with NO active marker is still rejected at the unpaired-device gate. This
/// guards against the exception accidentally admitting every unknown key.
/// Mirrors `handle_incoming_sync_admits_first_connection_while_pairing_pending`
/// but with no marker set.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn handle_incoming_sync_rejects_unpaired_without_pending_marker() {
    let (pool, _dir) = test_pool().await;
    let materializer = Materializer::new(pool.clone());
    let scheduler = Arc::new(SyncScheduler::new());
    let event_sink: Arc<dyn SyncEventSink> = Arc::new(RecordingEventSink::new());

    // No peer_refs row for the dialling key AND no pending-pairing marker.
    assert!(
        !peer_refs::is_pending_pairing(&pool).await.unwrap(),
        "precondition: no pairing may be pending"
    );

    let harness = ServiceHarness::new().await;
    // Hold the lock too: if the gate were (wrongly) bypassed we would see
    // "busy"; the correct behaviour is the "not paired" rejection before it.
    // Keyed on the dialling endpoint, the key the responder locks on.
    let _guard = scheduler.try_lock_peer(&client_key(&harness)).unwrap();

    let handle = spawn_responder(
        &harness,
        pool.clone(),
        "LOCAL_DEV",
        materializer.clone(),
        scheduler.clone(),
        event_sink,
        Arc::new(AtomicBool::new(false)),
    );

    let mut client = harness.dial().await;
    send_sync_message(
        &mut client.send,
        &head_exchange(vec![fake_head("UNKNOWN_DEV")], None),
    )
    .await
    .unwrap();

    let response = recv_sync_message(&mut client.recv).await.unwrap();
    assert_rejected(&response, &Rejection::Unpaired);

    close_and_join_ok(client, handle).await;
    materializer.shutdown();
}

/// When the daemon's shared cancel flag is set, the responder session
/// aborts PROMPTLY — well before the 180 s receive bound it would otherwise
/// block on while waiting for the next message from a slow/hung initiator — and
/// releases the per-peer lock.
///
/// A responder that threaded a fresh, never-set `AtomicBool` would not see a
/// flipped shutdown/user-cancel signal. The client sends a single `HeadExchange`
/// and then goes silent; without the cancel check the responder would block for the full
/// receive budget.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn handle_incoming_sync_aborts_on_cancel_and_releases_lock() {
    let (pool, _dir) = test_pool().await;
    let materializer = Materializer::new(pool.clone());
    let scheduler = Arc::new(SyncScheduler::new());
    let event_sink: Arc<dyn SyncEventSink> = Arc::new(RecordingEventSink::new());

    // Bind the peer so the session reaches the message loop (an unbound key is
    // rejected before the orchestrator is even built).
    let harness = ServiceHarness::new().await;
    bind_client_as(&pool, "REMOTE_DEV", &harness).await;

    // The daemon's REAL shared cancel flag, flipped to simulate a shutdown /
    // user-cancel that arrives while the session is in flight.
    let cancel = Arc::new(AtomicBool::new(true));

    let handle = spawn_responder(
        &harness,
        pool.clone(),
        "LOCAL_DEV",
        materializer.clone(),
        scheduler.clone(),
        event_sink,
        cancel.clone(),
    );

    let mut client = harness.dial().await;
    send_sync_message(
        &mut client.send,
        &head_exchange(vec![fake_head("REMOTE_DEV")], None),
    )
    .await
    .unwrap();

    // Drain whatever the responder managed to send and then close, so its
    // shutdown is never waiting on our read. The assertion is the timeout: a
    // responder that ignored the cancel would sit on the receive bound instead.
    tokio::spawn(async move {
        while recv_sync_message(&mut client.recv).await.is_ok() {}
        client.conn.close(0u32.into(), b"test done");
    });

    let _result = tokio::time::timeout(std::time::Duration::from_secs(20), handle)
        .await
        .expect("a cancelled responder session must abort promptly, not sit on the recv bound")
        .expect("the responder task must not panic");

    // The per-peer lock must have been released when the session aborted —
    // otherwise a cancelled/hung responder would strand the peer as "busy".
    assert!(
        scheduler.try_lock_peer(&client_key(&harness)).is_some(),
        "the per-peer lock must be released after the responder aborts on cancel"
    );

    // The responder session that consumed the cancel is a legitimate
    // resetter (mirroring the initiator's CancelGuard owns-path) — the flag must
    // be cleared on teardown, not latched forever.
    assert!(
        !cancel.load(Ordering::Acquire),
        "#2537: a responder session that consumed the cancel must clear the \
         shared flag on exit"
    );

    materializer.shutdown();
}

/// Shared harness: drive `handle_incoming_sync` with `first_msg` as the
/// responder's FIRST frame and assert the connection is refused before the
/// orchestrator — and therefore before
/// `snapshot_transfer::try_offer_loro_snapshot_catchup` — ever sees it.
///
/// Nothing is dispatched until the checks below have run, AND
/// `Role::Responder { opening }` carries the frame, so the driver cannot dispatch
/// a frame this function did not hand it. The rejection is load-bearing for
/// something else: the passphrase proof rides *inside* `HeadExchange`, so
/// admitting any other variant during the pairing window would let a single
/// unauthenticated `ResetRequired` reach the snapshot export.
///
/// No key is bound and no pairing is pending, which is deliberate: the frame is
/// refused ahead of the peer lookup, so an authorized peer would fare no better.
///
/// Asserts, in order:
/// 1. the responder's reply is `Error` naming `HeadExchange`;
/// 2. nothing follows it on the wire (no snapshot / `SyncComplete` — the
///    catch-up sub-flow was never entered);
/// 3. the task returns `Ok` and does not panic (the file-transfer variants trip
///    a `debug_assert!` if they reach `handle_message`);
/// 4. NO sync event was emitted — the orchestrator was never constructed.
async fn assert_non_head_exchange_first_msg_rejected(first_msg: SyncMessage) {
    let (pool, _dir) = test_pool().await;
    let materializer = Materializer::new(pool.clone());
    let scheduler = Arc::new(SyncScheduler::new());
    let sink = Arc::new(RecordingEventSink::new());
    let event_sink: Arc<dyn SyncEventSink> = sink.clone();

    let harness = ServiceHarness::new().await;
    let handle = spawn_responder(
        &harness,
        pool.clone(),
        "LOCAL_DEV",
        materializer.clone(),
        scheduler,
        event_sink,
        Arc::new(AtomicBool::new(false)),
    );

    let mut client = harness.dial().await;
    send_sync_message(&mut client.send, &first_msg)
        .await
        .unwrap();

    // (1)
    let response = tokio::time::timeout(
        std::time::Duration::from_secs(5),
        recv_sync_message(&mut client.recv),
    )
    .await
    .expect("the responder must reply within the timeout")
    .expect("the responder must send a rejection before closing");
    assert_rejected(&response, &Rejection::NotHeadExchange);

    // (2) Nothing else on the wire: the responder finishes its send stream right
    // after the rejection, so the next receive fails rather than yielding a
    // `LoroSync` snapshot or the catch-up's terminal `SyncComplete`.
    let after = tokio::time::timeout(
        std::time::Duration::from_secs(5),
        recv_sync_message(&mut client.recv),
    )
    .await
    .expect("the responder must close promptly after rejecting");
    assert!(
        after.is_err(),
        "the responder must send NOTHING after the rejection (no vault snapshot \
         export) for first message {first_msg:?}, got: {after:?}"
    );

    // (3)
    close_and_join_ok(client, handle).await;

    // (4) A dispatched `ResetRequired` first message would emit a `SyncEvent::Error`
    // from the orchestrator plus the catch-up's `loro_snapshot_offered` progress
    // event; a refused connection must emit neither.
    assert_eq!(
        sink.events().len(),
        0,
        "a refused connection must emit no sync events, got: {:?}",
        sink.events()
    );

    materializer.shutdown();
}

/// `SyncComplete` as a first frame is refused up front.
///
/// This variant is always harmless (the state table rejects it in `Idle`), which
/// is precisely why it alone would not catch an unauthenticated dispatch.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn handle_incoming_sync_rejects_sync_complete_first_msg() {
    assert_non_head_exchange_first_msg_rejected(SyncMessage::SyncComplete {
        last_hash: "fakehash".to_string(),
    })
    .await;
}

/// `ResetRequired` is the dangerous first frame. The state
/// machine accepts it in ANY state, its dispatch arm sets
/// `SyncState::ResetRequired`, and `is_terminal()` counts it terminal — so
/// if dispatched, a single anonymous `{"type":"ResetRequired","reason":"x"}` frame
/// would skip the message loop and fall straight into
/// `try_offer_loro_snapshot_catchup`, which exports every registered space's
/// full `LoroDoc`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn handle_incoming_sync_rejects_reset_required_first_msg() {
    assert_non_head_exchange_first_msg_rejected(SyncMessage::ResetRequired {
        reason: "x".to_string(),
    })
    .await;
}

/// `Error` is `ResetRequired`'s nearest miss — the only OTHER
/// variant the state table accepts in *any* state (`session_state_machine.rs`,
/// the `(_, SyncMessage::Error { .. } | SyncMessage::ResetRequired { .. })` arm)
/// and the only other one whose dispatch returns `Ok(None)` while moving the
/// session into a state `is_terminal()` accepts. Pinned here so the guard, and
/// not one `matches!`, is what keeps it out.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn handle_incoming_sync_rejects_error_first_msg() {
    assert_non_head_exchange_first_msg_rejected(SyncMessage::Error {
        message: "x".to_string(),
    })
    .await;
}

/// `FileRequest` passes state-validation in any state, so
/// pre-fix an unauthenticated first message reached `handle_message`'s
/// file-transfer dispatch arm and tripped its `debug_assert!`. It must be
/// refused before the orchestrator exists.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn handle_incoming_sync_rejects_file_request_first_msg() {
    assert_non_head_exchange_first_msg_rejected(SyncMessage::FileRequest {
        attachment_ids: vec!["att-1".to_string()],
    })
    .await;
}

/// the same as `FileRequest` but for the unit variant
/// `FileTransferComplete`, reachable as a two-field-free frame
/// (`{"type":"FileTransferComplete"}`) thanks to `#[serde(tag = "type")]`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn handle_incoming_sync_rejects_file_transfer_complete_first_msg() {
    assert_non_head_exchange_first_msg_rejected(SyncMessage::FileTransferComplete).await;
}

// ======================================================================
// resolve_peer_address tests
// ======================================================================

#[test]
fn resolve_peer_address_returns_discovered_peer() {
    use tokio::time::Instant;

    let mut discovered: HashMap<String, (mdns::DiscoveredPeer, Instant)> = HashMap::new();
    let dp = mdns::DiscoveredPeer {
        device_id: "PEER_A".into(),
        endpoint_id: None,
        addresses: vec!["10.0.0.1".parse().unwrap()],
        port: 9443,
    };
    discovered.insert("PEER_A".into(), (dp, Instant::now()));

    let result = resolve_peer_address("PEER_A", Some("192.168.1.1:8080"), None, &discovered, false);
    assert!(result.is_some(), "must return discovered peer");
    let peer = result.unwrap();
    assert_eq!(peer.device_id, "PEER_A");
    assert_eq!(
        peer.port, 9443,
        "must use discovered peer's port, not fallback"
    );
    assert_eq!(
        peer.addresses[0].to_string(),
        "10.0.0.1",
        "must use discovered peer's address"
    );
}

#[test]
fn resolve_peer_address_falls_back_to_cached_address() {
    use tokio::time::Instant;

    let discovered: HashMap<String, (mdns::DiscoveredPeer, Instant)> = HashMap::new();

    let result = resolve_peer_address(
        "PEER_B",
        Some("192.168.1.42:9443"),
        Some(&"a".repeat(64)),
        &discovered,
        false,
    );
    assert!(
        result.is_some(),
        "must fall back to cached address when not discovered"
    );
    let peer = result.unwrap();
    assert_eq!(peer.device_id, "PEER_B");
    assert_eq!(peer.port, 9443);
    assert_eq!(peer.addresses[0].to_string(), "192.168.1.42");
}

/// What the daemon dials for a paired peer mDNS does not see, such as a
/// device that is away on another network. The resync round resolves it from
/// `peer_refs` (key + stale cached address) and, with the internet fallback on,
/// names the pinned relay in that dial too; with it off the dial is IP-only. The
/// docs and the setting's copy describe exactly this, so both arms are pinned.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn absent_paired_peer_is_dialled_through_the_relay_only_when_the_fallback_is_on() {
    use tokio::time::Instant;

    let (pool, _dir) = test_pool().await;
    let materializer: Arc<dyn crate::apply_host::ApplyHost> =
        Arc::new(Materializer::new(pool.clone()));
    let scheduler = Arc::new(SyncScheduler::new());
    let event_sink: Arc<dyn SyncEventSink> = Arc::new(RecordingEventSink::new());
    let cancel = AtomicBool::new(false);
    let harness = ServiceHarness::new().await;

    let discovered: HashMap<String, (mdns::DiscoveredPeer, Instant)> = HashMap::new();
    let key = mdns::test_endpoint_id("PEER_AWAY");
    let peer = resolve_peer_address(
        "PEER_AWAY",
        Some("192.168.1.42:9443"),
        Some(&key.to_string()),
        &discovered,
        false,
    )
    .expect("a paired peer with a cached key and address resolves without mDNS");

    let relay = crate::transport::endpoint::internet_relay_url();
    let dial = |relay_url| {
        let ctx = SyncSessionContext {
            pool: &pool,
            device_id: "LOCAL_DEV",
            materializer: &materializer,
            scheduler: &scheduler,
            event_sink: &event_sink,
            cancel: &cancel,
            endpoint: &harness.client_endpoint,
            bind_prefix_len: None,
            relay_url,
        };
        session_supervisor::dial_addr(&ctx, &peer, key)
    };

    let with_fallback = dial(Some(&relay));
    assert_eq!(with_fallback.id, key);
    assert_eq!(
        with_fallback.ip_addrs().copied().collect::<Vec<_>>(),
        vec!["192.168.1.42:9443".parse().unwrap()],
    );
    assert_eq!(
        with_fallback.relay_urls().cloned().collect::<Vec<_>>(),
        vec![relay.clone()],
    );

    let lan_only = dial(None);
    assert_eq!(lan_only.relay_urls().count(), 0);
    assert_eq!(lan_only.ip_addrs().count(), 1);
}

#[test]
fn resolve_peer_address_returns_none_when_both_unavailable() {
    use tokio::time::Instant;

    let discovered: HashMap<String, (mdns::DiscoveredPeer, Instant)> = HashMap::new();

    let result = resolve_peer_address("PEER_C", None, None, &discovered, false);
    assert!(
        result.is_none(),
        "must return None when neither discovered nor cached"
    );
}

/// A device that only answered its pairing session holds the peer's key
/// and no address. A relay dial names the key alone, so with the fallback on
/// the peer resolves; LAN-only there is still nothing to dial.
#[test]
fn a_bound_peer_with_no_address_resolves_only_for_the_relay_6764() {
    let discovered = HashMap::new();
    let key = mdns::test_endpoint_id("PEER_KEY_ONLY");

    let via_relay = resolve_peer_address(
        "PEER_KEY_ONLY",
        None,
        Some(&key.to_string()),
        &discovered,
        true,
    )
    .expect("a bound key is all a relay dial needs");
    assert_eq!(via_relay.endpoint_id, Some(key));
    assert_eq!(via_relay.addresses, Vec::<std::net::IpAddr>::new());

    assert_eq!(
        resolve_peer_address(
            "PEER_KEY_ONLY",
            None,
            Some(&key.to_string()),
            &discovered,
            false,
        ),
        None,
        "LAN-only, a key with no address is not dialable"
    );
    assert_eq!(
        resolve_peer_address("PEER_KEY_ONLY", None, None, &discovered, true),
        None,
        "the relay cannot dial a peer with no bound key"
    );
}

/// A session with a peer resolved for the relay alone reached it at no address,
/// and `0.0.0.0:0` written over the row would be dialled on the next round.
#[tokio::test]
async fn a_relay_only_peer_leaves_the_cached_address_alone_6764() {
    let (pool, _dir) = test_pool().await;
    let materializer: Arc<dyn crate::apply_host::ApplyHost> =
        Arc::new(Materializer::new(pool.clone()));
    let scheduler = Arc::new(SyncScheduler::new());
    let event_sink: Arc<dyn SyncEventSink> = Arc::new(RecordingEventSink::new());
    let cancel = AtomicBool::new(false);
    let harness = ServiceHarness::new().await;
    let ctx = SyncSessionContext {
        pool: &pool,
        device_id: "LOCAL_DEV",
        materializer: &materializer,
        scheduler: &scheduler,
        event_sink: &event_sink,
        cancel: &cancel,
        endpoint: &harness.client_endpoint,
        bind_prefix_len: None,
        relay_url: None,
    };
    peer_refs::upsert_peer_ref(&pool, "PEER_RELAYED")
        .await
        .unwrap();
    let cached = || async {
        peer_refs::get_peer_ref(&pool, "PEER_RELAYED")
            .await
            .unwrap()
            .and_then(|row| row.last_address)
    };
    let mut peer = mdns::DiscoveredPeer {
        device_id: "PEER_RELAYED".into(),
        endpoint_id: Some(mdns::test_endpoint_id("PEER_RELAYED")),
        addresses: Vec::new(),
        port: 0,
    };

    session_supervisor::cache_peer_address(&ctx, &peer).await;
    assert_eq!(cached().await, None);

    peer.addresses = vec!["192.168.1.42".parse().unwrap()];
    peer.port = 9443;
    session_supervisor::cache_peer_address(&ctx, &peer).await;
    assert_eq!(cached().await.as_deref(), Some("192.168.1.42:9443"));
}

#[test]
fn resolve_peer_address_prefers_discovered_over_fallback() {
    use tokio::time::Instant;

    let mut discovered: HashMap<String, (mdns::DiscoveredPeer, Instant)> = HashMap::new();
    let dp = mdns::DiscoveredPeer {
        device_id: "PEER_D".into(),
        endpoint_id: None,
        addresses: vec!["10.0.0.99".parse().unwrap()],
        port: 5555,
    };
    discovered.insert("PEER_D".into(), (dp, Instant::now()));

    let result = resolve_peer_address("PEER_D", Some("192.168.1.1:8080"), None, &discovered, false);
    assert!(result.is_some(), "must return discovered peer");
    let peer = result.unwrap();
    assert_eq!(
        peer.port, 5555,
        "must prefer discovered (port 5555) over fallback (port 8080)"
    );
    assert_eq!(
        peer.addresses[0].to_string(),
        "10.0.0.99",
        "must prefer discovered address over fallback"
    );
}

// ======================================================================
// Expiry eviction
// ======================================================================

/// An expiry names a key, and the map is keyed by device id, so eviction has to find
/// the row holding that key. Two rows, one expiry: exactly the right one goes and the
/// call returns `None` (no peer to sync with — eviction is the side effect). A
/// key-by-device-id removal would evict nothing and leave the 5-minute stale-entry
/// window the enum exists to close.
#[test]
fn an_expired_event_evicts_the_row_holding_that_endpoint_id() {
    let mut discovered = HashMap::new();
    for name in ["GONE", "STAYS"] {
        let event = make_resolved_event(name, 9443);
        assert!(
            process_discovery_event(event, "LOCAL", &mut discovered, &[], false).is_none(),
            "fixture: an unpaired peer is recorded, not synced"
        );
    }
    assert_eq!(discovered.len(), 2, "fixture: both peers are in the map");

    let result = process_discovery_event(
        mdns::ServiceEventKind::Removed {
            endpoint_id: mdns::test_endpoint_id("GONE"),
        },
        "LOCAL",
        &mut discovered,
        &[],
        false,
    );

    assert!(
        result.is_none(),
        "an expiry must not return a peer to sync with"
    );
    assert!(
        !discovered.contains_key("GONE"),
        "the row holding the expired key must be gone"
    );
    assert!(
        discovered.contains_key("STAYS"),
        "the other peer's row must be untouched"
    );
}

// ======================================================================
// Daemon lifecycle smoke tests
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn daemon_start_and_shutdown() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let scheduler = Arc::new(SyncScheduler::new());
    let sink: Arc<dyn SyncEventSink> = Arc::new(RecordingEventSink::new());
    let cancel = Arc::new(AtomicBool::new(false));

    // Generate a real self-signed cert for the test
    let endpoint_secret = SecretKey::generate();

    // Start the daemon — this binds a QUIC endpoint on a random port
    // and may or may not start mDNS (depends on test environment)
    let daemon = SyncDaemon::start(
        pool.clone(),
        "TEST_DEV".to_string(),
        std::sync::Arc::new(mat.clone()),
        scheduler,
        endpoint_secret,
        sink,
        cancel,
    )
    .await
    .expect("daemon should start successfully");

    // No observable predicate available — sleep retained.
    // We just want the spawned daemon task to make a turn in its select!
    // loop before we issue shutdown. There is no production-side signal
    // exposing "select! loop entered", and adding one to the production
    // Type just for this test is out of scope.
    tokio::time::sleep(std::time::Duration::from_millis(100)).await;

    // Shutdown should exit cleanly
    daemon.shutdown();

    // Poll until the spawned task finishes; 4× cap on the
    // original 200 ms guess so a real hang fails fast.
    wait_for(
        || {
            daemon
                .handle
                .as_ref()
                .is_none_or(tokio::task::JoinHandle::is_finished)
        },
        std::time::Duration::from_millis(800),
        "daemon_start_and_shutdown: handle.is_finished()",
    )
    .await;

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn two_daemons_start_on_different_ports() {
    let (pool1, _dir1) = test_pool().await;
    let (pool2, _dir2) = test_pool().await;
    let mat1 = Materializer::new(pool1.clone());
    let mat2 = Materializer::new(pool2.clone());
    let sched1 = Arc::new(SyncScheduler::new());
    let sched2 = Arc::new(SyncScheduler::new());
    let sink1: Arc<dyn SyncEventSink> = Arc::new(RecordingEventSink::new());
    let sink2: Arc<dyn SyncEventSink> = Arc::new(RecordingEventSink::new());
    let cancel1 = Arc::new(AtomicBool::new(false));
    let cancel2 = Arc::new(AtomicBool::new(false));

    let endpoint_secret1 = SecretKey::generate();
    let endpoint_secret2 = SecretKey::generate();

    let d1 = SyncDaemon::start(
        pool1,
        "DEV_A".into(),
        std::sync::Arc::new(mat1.clone()),
        sched1,
        endpoint_secret1,
        sink1,
        cancel1,
    )
    .await
    .expect("daemon 1 should start");
    let d2 = SyncDaemon::start(
        pool2,
        "DEV_B".into(),
        std::sync::Arc::new(mat2.clone()),
        sched2,
        endpoint_secret2,
        sink2,
        cancel2,
    )
    .await
    .expect("daemon 2 should start");

    // No observable predicate available — sleep retained.
    // Both daemons need a turn in their select! loop after start; no
    // production-side "loop entered" signal exists.
    tokio::time::sleep(std::time::Duration::from_millis(100)).await;

    d1.shutdown();
    d2.shutdown();
    // Poll until BOTH daemon tasks finish; 4× cap on 200 ms.
    wait_for(
        || {
            d1.handle
                .as_ref()
                .is_none_or(tokio::task::JoinHandle::is_finished)
                && d2
                    .handle
                    .as_ref()
                    .is_none_or(tokio::task::JoinHandle::is_finished)
        },
        std::time::Duration::from_millis(800),
        "two_daemons_start_on_different_ports: both handles finished",
    )
    .await;

    mat1.shutdown();
    mat2.shutdown();
}

// ======================================================================
// Test daemon_loop select! branches B and C
// ======================================================================

/// Give a `peer_refs` row the two things a dial needs: a cached candidate address
/// **and** a bound key.
///
/// Under iroh a dial names a *key*, and addresses are only candidate paths to it,
/// so a row with one and not the other resolves a peer nothing can reach.
/// `resolve_peer_address` therefore requires both, and these branch tests exist
/// to prove the daemon *dispatches* a due peer, which it cannot do for a peer it
/// cannot resolve.
///
/// The key is freshly generated, so nothing is listening on it. That is deliberate: the
/// dial must fail, and it must fail as a recorded failure rather than a silent skip.
///
/// `exclude_from_resync` stamps `synced_at` so Branch C's round
/// (`peers_due_for_resync`, which gates on it) cannot claim the peer and a dial
/// against it is Branch B's, with no sleep needed for the attribution. The stamp lands
/// *before* the key bind on purpose: the row is unresolvable until the key
/// arrives, so no tick can find it due in between.
async fn seed_unreachable_peer(pool: &sqlx::SqlitePool, peer_id: &str, exclude_from_resync: bool) {
    peer_refs::upsert_peer_ref(pool, peer_id).await.unwrap();
    sqlx::query("UPDATE peer_refs SET last_address = '127.0.0.1:1' WHERE peer_id = ?")
        .bind(peer_id)
        .execute(pool)
        .await
        .unwrap();
    if exclude_from_resync {
        sqlx::query("UPDATE peer_refs SET synced_at = ? WHERE peer_id = ?")
            .bind(agaric_store::db::now_ms())
            .bind(peer_id)
            .execute(pool)
            .await
            .unwrap();
    }
    peer_refs::bind_endpoint_id(pool, peer_id, &SecretKey::generate().public().to_string())
        .await
        .unwrap();
}

/// The dial budget for a test whose peer never answers.
///
/// QUIC runs over UDP, where a dial to a key with nothing listening gets no
/// response at all, so it fails only by timing out: each such dial takes exactly
/// this long, where production's `sync_constants::CONNECT_TIMEOUT` would cost 10 s
/// per dial.
const UNANSWERED_DIAL_BUDGET: std::time::Duration = std::time::Duration::from_millis(200);

/// How long a branch test waits for an unreachable peer's failure to be recorded:
/// [`UNANSWERED_DIAL_BUDGET`] plus the daemon's debounce, with room for a loaded
/// runner. A pass returns as soon as the failure is booked.
const BRANCH_DISPATCH_DEADLINE: std::time::Duration = std::time::Duration::from_secs(15);

/// How long the daemon gets to shut down after a round that dialled an unreachable
/// peer. Branch B awaits its `JoinSet` inline (a `KNOWN:` in `daemon_loop`),
/// so shutdown is not observed until that round's dials have timed out.
const BRANCH_SHUTDOWN_DEADLINE: std::time::Duration = std::time::Duration::from_secs(15);

/// Branch B: A local-change notification triggers the debounced-change path in
/// `daemon_loop`, which resolves paired peers and calls `try_sync_with_peer`. With an
/// unreachable peer the dial fails and the scheduler records a failure.
///
/// Approach: start the daemon with NO peer refs, then insert a peer ref that is
/// resolvable but unreachable and stamped out of Branch C's round (see
/// [`seed_unreachable_peer`]), fire `notify_change()`, and verify a failure is
/// recorded.
///
/// The `notify_change()` deliberately lands in the startup window where
/// Branch C's immediate first tick cancels Branch B's debounce. There is no
/// sleep here any more — a change signalled in that window has to survive it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn daemon_branch_b_local_change_triggers_sync_attempt() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let scheduler = Arc::new(
        SyncScheduler::with_intervals(
            std::time::Duration::from_millis(100),
            std::time::Duration::from_secs(60),
        )
        .with_connect_timeout(UNANSWERED_DIAL_BUDGET),
    );
    let sink = Arc::new(RecordingEventSink::new());
    let sink_dyn: Arc<dyn SyncEventSink> = sink.clone();
    let cancel = Arc::new(AtomicBool::new(false));
    let endpoint_secret = SecretKey::generate();

    // Start daemon with NO peer refs — Branch C's first tick finds nothing.
    let daemon = SyncDaemon::start(
        pool.clone(),
        "BRANCH_B_DEV".into(),
        std::sync::Arc::new(mat.clone()),
        scheduler.clone(),
        endpoint_secret,
        sink_dyn,
        cancel,
    )
    .await
    .unwrap();

    // No wait for startup: the notify below lands inside the window where
    // Branch C's immediate first tick cancels Branch B's debounce, and the claim
    // under test is that a change signalled there is still owed a
    // round when the loop comes back to Branch B.

    // Insert a peer ref with an unreachable last_address (port 1).
    seed_unreachable_peer(&pool, "REMOTE_PEER", true).await;

    // Trigger Branch B by notifying a local change.
    scheduler.notify_change();

    // Poll until the unreachable peer accumulates a failure, with a
    // 4× cap on the original 800 ms guess so a real hang fails fast.
    {
        let sched = scheduler.clone();
        wait_for(
            move || sched.failure_count("REMOTE_PEER") >= 1,
            BRANCH_DISPATCH_DEADLINE,
            "branch_b: REMOTE_PEER failure_count >= 1",
        )
        .await;
    }

    // Verify the scheduler recorded a failure for REMOTE_PEER
    // (try_sync_with_peer couldn't connect → record_failure was called).
    let failure_count = scheduler.failure_count("REMOTE_PEER");
    assert!(
        failure_count >= 1,
        "Branch B should have triggered a sync attempt that failed, got failure_count={failure_count}"
    );

    daemon.shutdown();
    // Poll until the spawned task finishes; 4× cap on 200 ms.
    wait_for(
        || {
            daemon
                .handle
                .as_ref()
                .is_none_or(tokio::task::JoinHandle::is_finished)
        },
        BRANCH_SHUTDOWN_DEADLINE,
        "branch_b: handle.is_finished()",
    )
    .await;
    mat.shutdown();
}

/// A press on a paired peer the daemon has no address for is dialled by nobody,
/// so nothing reported on its channel and it waited out the frontend's minute
/// (#7629). It is told `not_found` once it has waited as long as a dial takes; a
/// peer with an address is dialled, and told what that dial found.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_sync_with_a_peer_that_has_no_address_is_answered_not_found() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let scheduler = Arc::new(SyncScheduler::new().with_connect_timeout(UNANSWERED_DIAL_BUDGET));
    let base = Arc::new(RecordingEventSink::new());
    let base_dyn: Arc<dyn SyncEventSink> = base.clone();
    peer_refs::upsert_peer_ref(&pool, "NOWHERE").await.unwrap();
    seed_unreachable_peer(&pool, "SILENT", true).await;
    let daemon = SyncDaemon::start(
        pool.clone(),
        "PRESSED_DEV".into(),
        std::sync::Arc::new(mat.clone()),
        scheduler.clone(),
        SecretKey::generate(),
        base_dyn,
        Arc::new(AtomicBool::new(false)),
    )
    .await
    .unwrap();

    let press = |peer_id: &str| {
        let channel = Arc::new(RecordingEventSink::new());
        let channel_sink: Arc<dyn SyncEventSink> = channel.clone();
        scheduler.register_channel(peer_id, Box::new(move |_base| channel_sink));
        channel
    };
    let nowhere = press("NOWHERE");
    let silent = press("SILENT");
    scheduler.notify_change();
    let states = |channel: &RecordingEventSink| -> Vec<String> {
        channel
            .events()
            .into_iter()
            .map(|event| match event {
                SyncEvent::Progress { state, .. } => state,
                SyncEvent::Error { .. } => "error".to_owned(),
                other => panic!("unexpected {other:?}"),
            })
            .collect()
    };
    wait_for(
        || !nowhere.events().is_empty() && states(&silent).contains(&"error".to_owned()),
        BRANCH_DISPATCH_DEADLINE,
        "both presses answered",
    )
    .await;

    assert_eq!(states(&nowhere), vec!["not_found"]);
    assert_eq!(states(&silent), vec!["connecting", "error"]);
    assert!(
        !base
            .events()
            .iter()
            .any(|event| matches!(event, SyncEvent::Progress { .. } | SyncEvent::Error { .. })),
        "the answers are the presses' alone, got {:?}",
        base.events()
    );
    assert_eq!(
        scheduler.failure_count("NOWHERE"),
        0,
        "nothing was dialled, so nothing failed"
    );

    daemon.shutdown();
    mat.shutdown();
}

/// Smoke test: Branch B must dispatch ALL paired peers, not just
/// the first one. Before peers were dispatched concurrently the loop was
/// `for peer_ref in &refs { ... .await; }`, so a hypothetical regression that dropped peers 2+ from
/// the iteration would still pass the single-peer
/// `daemon_branch_b_local_change_triggers_sync_attempt` above. This
/// test pins down "all peers in the round get a sync attempt" with two
/// unreachable peers and asserts BOTH end up with a recorded failure.
///
/// We do NOT directly assert wall-clock parallelism here: the existing
/// harness has no virtual-time hooks for `try_sync_with_peer` and
/// 127.0.0.1:1 connection refusals are sub-millisecond, so a sequential
/// vs concurrent dispatch is indistinguishable on the wire. The
/// concurrency property is guaranteed by the structural shift to
/// `JoinSet::spawn`; what this test verifies is the smoke property
/// that the new code dispatches every peer rather than dropping any.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn daemon_branch_b_dispatches_all_peers_in_round() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let scheduler = Arc::new(
        SyncScheduler::with_intervals(
            std::time::Duration::from_millis(100),
            std::time::Duration::from_secs(60),
        )
        .with_connect_timeout(UNANSWERED_DIAL_BUDGET),
    );
    let sink = Arc::new(RecordingEventSink::new());
    let sink_dyn: Arc<dyn SyncEventSink> = sink.clone();
    let cancel = Arc::new(AtomicBool::new(false));
    let endpoint_secret = SecretKey::generate();

    let daemon = SyncDaemon::start(
        pool.clone(),
        "BRANCH_B_L61_DEV".into(),
        std::sync::Arc::new(mat.clone()),
        scheduler.clone(),
        endpoint_secret,
        sink_dyn,
        cancel,
    )
    .await
    .unwrap();

    // Insert TWO peer refs, both with unreachable addresses.  Before
    // peers were dispatched concurrently the sequential loop visited them one at a
    // time; now the JoinSet visits them concurrently.  Either way, both must
    // accumulate a failure.
    for peer_id in ["REMOTE_PEER_1", "REMOTE_PEER_2"] {
        seed_unreachable_peer(&pool, peer_id, true).await;
    }

    // Trigger Branch B by notifying a local change.
    scheduler.notify_change();

    // Poll until BOTH unreachable peers accumulate a failure (the
    // Regression guard). 4× cap on the original 800 ms guess.
    {
        let sched = scheduler.clone();
        wait_for(
            move || {
                sched.failure_count("REMOTE_PEER_1") >= 1
                    && sched.failure_count("REMOTE_PEER_2") >= 1
            },
            BRANCH_DISPATCH_DEADLINE,
            "branch_b: both peers failure_count >= 1",
        )
        .await;
    }

    let f1 = scheduler.failure_count("REMOTE_PEER_1");
    let f2 = scheduler.failure_count("REMOTE_PEER_2");
    assert!(
        f1 >= 1,
        "Branch B must dispatch peer 1; got failure_count={f1}"
    );
    assert!(
        f2 >= 1,
        "Branch B must dispatch peer 2 (regression guard for  \
         concurrent dispatch dropping later peers); got failure_count={f2}"
    );

    daemon.shutdown();
    // Poll until the spawned task finishes; 4× cap on 200 ms.
    wait_for(
        || {
            daemon
                .handle
                .as_ref()
                .is_none_or(tokio::task::JoinHandle::is_finished)
        },
        BRANCH_SHUTDOWN_DEADLINE,
        "branch_b: handle.is_finished()",
    )
    .await;
    mat.shutdown();
}

/// Branch C: The periodic resync timer (30 s interval, first tick fires
/// immediately) calls peers_due_for_resync and attempts sync with overdue
/// peers.  A peer whose synced_at is NULL is always overdue.
///
/// Approach: insert a peer ref that has never synced (synced_at IS NULL)
/// with an unreachable last_address, start the daemon, and verify that
/// the immediate first tick triggers a sync attempt (failure recorded).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn daemon_branch_c_resync_timer_attempts_overdue_peer() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let scheduler = Arc::new(SyncScheduler::new().with_connect_timeout(UNANSWERED_DIAL_BUDGET));
    let sink = Arc::new(RecordingEventSink::new());
    let sink_dyn: Arc<dyn SyncEventSink> = sink.clone();
    let cancel = Arc::new(AtomicBool::new(false));
    let endpoint_secret = SecretKey::generate();

    // Insert a peer ref that has NEVER synced (synced_at IS NULL → always due)
    // with a last_address so resolve_peer_address can find it.
    seed_unreachable_peer(&pool, "OVERDUE_PEER", false).await;

    // Start daemon — the first resync tick fires immediately.
    let daemon = SyncDaemon::start(
        pool.clone(),
        "BRANCH_C_DEV".into(),
        std::sync::Arc::new(mat.clone()),
        scheduler.clone(),
        endpoint_secret,
        sink_dyn,
        cancel,
    )
    .await
    .unwrap();

    // Poll until the first resync tick fires and the unreachable
    // OVERDUE_PEER accumulates a failure. 4× cap on the original 800 ms guess.
    {
        let sched = scheduler.clone();
        wait_for(
            move || sched.failure_count("OVERDUE_PEER") >= 1,
            BRANCH_DISPATCH_DEADLINE,
            "branch_c: OVERDUE_PEER failure_count >= 1",
        )
        .await;
    }

    // Check if a sync was attempted (failure recorded since port 1 is unreachable).
    let failure_count = scheduler.failure_count("OVERDUE_PEER");
    assert!(
        failure_count >= 1,
        "Branch C should have triggered a resync attempt for overdue peer, got failure_count={failure_count}"
    );

    daemon.shutdown();
    // Poll until the spawned task finishes; 4× cap on 200 ms.
    wait_for(
        || {
            daemon
                .handle
                .as_ref()
                .is_none_or(tokio::task::JoinHandle::is_finished)
        },
        BRANCH_SHUTDOWN_DEADLINE,
        "branch_c: handle.is_finished()",
    )
    .await;
    mat.shutdown();
}

// ======================================================================
// process_discovery_event (Branch A extraction)
// ======================================================================

/// The `Resolved` kind the daemon would see for `device_id` announcing on `port`,
/// driven through `mdns::discovery_event_to_kind` so the tests below exercise the same
/// narrowing production does. The key is derived from `device_id` so distinct devices
/// get distinct identities.
fn make_resolved_event(device_id: &str, port: u16) -> mdns::ServiceEventKind {
    let event = mdns::test_discovered_event(
        mdns::test_endpoint_id(device_id),
        Some(device_id),
        std::net::SocketAddr::from(([127, 0, 0, 1], port)),
    );
    mdns::discovery_event_to_kind(&event).expect("a named discovery resolves")
}

#[test]
fn process_discovery_self_returns_none() {
    let event = make_resolved_event("LOCAL_DEV", 8443);
    let mut discovered = HashMap::new();
    assert!(
        process_discovery_event(event, "LOCAL_DEV", &mut discovered, &[], false).is_none(),
        "self-discovery must return None"
    );
}

#[test]
fn process_discovery_already_discovered_returns_none() {
    let event1 = make_resolved_event("PEER_A", 8443);
    let event2 = make_resolved_event("PEER_A", 8443);
    let mut discovered = HashMap::new();

    // First discovery (unpaired -> None, but added to discovered)
    assert!(
        process_discovery_event(event1, "LOCAL", &mut discovered, &[], false).is_none(),
        "first discovery of unpaired peer must return None"
    );
    assert_eq!(discovered.len(), 1, "peer must be added to discovered map");

    // Second discovery -> already discovered -> None
    assert!(
        process_discovery_event(event2, "LOCAL", &mut discovered, &[], false).is_none(),
        "already-discovered peer must return None"
    );
    assert_eq!(
        discovered.len(),
        1,
        "discovered map must still have one entry"
    );
}

#[test]
fn process_discovery_unpaired_returns_none() {
    let event = make_resolved_event("UNKNOWN_PEER", 8443);
    let mut discovered = HashMap::new();
    let result = process_discovery_event(event, "LOCAL", &mut discovered, &[], false);
    assert!(result.is_none(), "unpaired peer should not trigger sync");
    assert_eq!(
        discovered.len(),
        1,
        "peer should still be added to discovered map"
    );
}

#[test]
fn process_discovery_paired_returns_some() {
    let event = make_resolved_event("PAIRED_PEER", 8443);
    let mut discovered = HashMap::new();
    let peer_refs = vec![make_peer_ref("PAIRED_PEER")];
    let result = process_discovery_event(event, "LOCAL", &mut discovered, &peer_refs, false);
    assert!(result.is_some(), "new paired peer should trigger sync");
    let peer = result.unwrap();
    assert_eq!(peer.device_id, "PAIRED_PEER");
    assert_eq!(discovered.len(), 1);
}

/// An UNPAIRED discovered peer returns `None` normally but
/// `Some` while a pairing is pending, so Branch A initiates the first session
/// that the responder's admit-while-pending is waiting to accept.
///
/// # Why this drives ONE map across both halves
///
/// A fresh `HashMap` for the pending half would make the test unable to fail for
/// the reason it names: it would assert the pairing-initiation property against
/// the one configuration in which that property already holds, and skip the
/// configuration production is *always* in by the time the user types the code
/// (the peer is in the map, put there by the pre-code dial that failed the proof
/// check).
///
/// So the map persists across the flip: drive the event twice against the same map with
/// `pairing_pending` going `false → true`, and require the second call to
/// return `Some`. That is unsatisfiable unless BOTH the caller has no
/// `already_discovered` short-circuit AND
/// `should_attempt_sync_with_discovered_peer` orders `pairing_pending` above
/// `already_discovered` — either half alone still returns `None` here.
#[test]
fn process_discovery_unpaired_returns_some_only_while_pairing_pending() {
    let no_refs: Vec<agaric_store::peer_refs::PeerRef> = vec![];
    let mut discovered = HashMap::new();

    // Not pending: unpaired peer is ignored (paired-only steady-state
    // behaviour) — but it IS recorded in the map, which is what sets up the
    // second half.
    let event = make_resolved_event("UNPAIRED_PEER", 8443);
    assert!(
        process_discovery_event(event, "LOCAL", &mut discovered, &no_refs, false).is_none(),
        "unpaired peer must be ignored when no pairing is pending"
    );
    assert!(
        discovered.contains_key("UNPAIRED_PEER"),
        "the peer must be in the discovered map before the pairing window opens — \
         without this the second half proves nothing (#3502)"
    );

    // Pending, SAME map: the already-known unpaired peer becomes a valid
    // initiation target. This is the user typing the code after both devices
    // have already found and rejected each other.
    let event = make_resolved_event("UNPAIRED_PEER", 8443);
    let result = process_discovery_event(event, "LOCAL", &mut discovered, &no_refs, true);
    assert!(
        result.is_some(),
        "an ALREADY-DISCOVERED unpaired peer must trigger sync while pairing is \
         pending (#2008, #3502) — the rediscovery guard must not outrank the window"
    );
    assert_eq!(result.unwrap().device_id, "UNPAIRED_PEER");
    assert_eq!(
        discovered.len(),
        1,
        "the rediscovery must refresh the existing entry, not add a second"
    );
}

// ======================================================================
// peers_for_change_round (Branch B's pairing-window round)
// ======================================================================

/// Build a `DiscoveredPeer` for the change-round tests.
///
/// Shared with the scanned-candidate tests so a QR candidate and an mDNS
/// announcement of the same device are byte-identical peers — which is the
/// claim those tests are about: everything below the round cannot tell them
/// apart.
fn discovered_peer(device_id: &str) -> crate::mdns::DiscoveredPeer {
    crate::mdns::DiscoveredPeer {
        device_id: device_id.to_string(),
        endpoint_id: Some(mdns::test_endpoint_id(device_id)),
        addresses: vec![std::net::IpAddr::from([127, 0, 0, 1])],
        port: 8443,
    }
}

/// Build a `DiscoveredPeer` map entry for the change-round tests.
fn discovered_entry(
    device_id: &str,
) -> (String, (crate::mdns::DiscoveredPeer, tokio::time::Instant)) {
    (
        device_id.to_string(),
        (discovered_peer(device_id), tokio::time::Instant::now()),
    )
}

/// Steady state: a discovered but unpaired peer is NOT a target for a
/// debounced local change. Branch B pushes local work to devices we are paired
/// with; outside a pairing window an unpaired peer is not one.
#[tokio::test]
async fn change_round_ignores_unpaired_discovered_peer_when_not_pairing() {
    let no_refs: Vec<PeerRef> = vec![];
    let discovered: HashMap<_, _> = [discovered_entry("UNPAIRED_PEER")].into_iter().collect();

    let round = peers_for_change_round(&no_refs, &discovered, false, None, false);

    assert!(
        round.is_empty(),
        "outside a pairing window an unpaired discovered peer must not be dialled \
         by Branch B; got {:?}",
        round.iter().map(|p| &p.device_id).collect::<Vec<_>>()
    );
}

/// The first-ever pair. `peer_refs` is EMPTY — so the paired-only enumeration
/// of Branch B (and Branch C, same source) can never produce a partner, and the
/// flow would depend on a subsequent mDNS announcement that a quiet network
/// need never send. With the window open, the peer already in the `discovered`
/// map becomes the round.
///
/// This is the branch reached by `confirm_pairing_inner`'s `notify_change()`,
/// the moment the user's typed code lands in the marker.
#[tokio::test]
async fn change_round_dials_discovered_unpaired_peer_while_pairing_pending() {
    let no_refs: Vec<PeerRef> = vec![];
    let discovered: HashMap<_, _> = [discovered_entry("UNPAIRED_PEER")].into_iter().collect();

    let round = peers_for_change_round(&no_refs, &discovered, true, None, false);

    assert_eq!(
        round
            .iter()
            .map(|p| p.device_id.as_str())
            .collect::<Vec<_>>(),
        vec!["UNPAIRED_PEER"],
        "#3502: while a pairing is pending, a peer already in the discovered map \
         must be re-attempted on the change wake without waiting for mDNS"
    );
}

/// A peer that is both paired and discovered must appear ONCE, not twice:
/// the pairing tail adds only peers with no `peer_ref`. Two entries would mean
/// two concurrent dials to one device per round — harmless thanks to
/// `try_lock_peer`, but it would burn the second as a lock-contention no-op
/// and make the round's size meaningless.
#[tokio::test]
async fn change_round_does_not_duplicate_a_paired_and_discovered_peer() {
    let refs = vec![make_peer_ref("PEER_A")];
    let discovered: HashMap<_, _> = [discovered_entry("PEER_A"), discovered_entry("PEER_B")]
        .into_iter()
        .collect();

    let round = peers_for_change_round(&refs, &discovered, true, None, false);

    assert_eq!(
        round
            .iter()
            .map(|p| p.device_id.as_str())
            .collect::<Vec<_>>(),
        vec!["PEER_A", "PEER_B"],
        "the paired peer must appear exactly once, and the unpaired one must be \
         appended after it in device-id order"
    );
}

/// The network this feature exists for. Multicast never arrives, so
/// `discovered` is EMPTY and `peer_refs` is empty — every existing clause
/// composes an empty round — and the only thing that knows a host exists is the
/// QR the user's camera read.
#[tokio::test]
async fn change_round_dials_the_scanned_host_when_mdns_found_nothing_4037() {
    let no_refs: Vec<PeerRef> = vec![];
    let no_mdns = DiscoveredPeers::new();
    let scanned = discovered_peer("SCANNED_HOST_4037");

    let round = peers_for_change_round(&no_refs, &no_mdns, true, Some(&scanned), false);

    assert_eq!(
        round
            .iter()
            .map(|p| p.device_id.as_str())
            .collect::<Vec<_>>(),
        vec!["SCANNED_HOST_4037"],
        "with nothing discovered and nothing paired, the scanned host is the \
         whole round — otherwise a first pair on a LAN without multicast has no \
         dial at all"
    );
}

/// The other arm: outside a pairing window a scanned candidate is inert.
///
/// It is what keeps a scan from an abandoned attempt — the slot is never
/// cleared, deliberately, so a retry inside the window still has it — from
/// dialling a stranger on every later local edit.
#[tokio::test]
async fn change_round_ignores_the_scanned_host_outside_a_pairing_window_4037() {
    let no_refs: Vec<PeerRef> = vec![];
    let no_mdns = DiscoveredPeers::new();
    let scanned = discovered_peer("SCANNED_HOST_4037");

    let round = peers_for_change_round(&no_refs, &no_mdns, false, Some(&scanned), false);

    assert!(
        round.is_empty(),
        "a scanned candidate must only ever be dialled while a pairing is \
         pending; got {:?}",
        round.iter().map(|p| &p.device_id).collect::<Vec<_>>()
    );
}

/// mDNS working and a QR scanned name the same device, and the round must
/// contain it ONCE.
///
/// `try_lock_peer` would make the second attempt a no-op, but only after the
/// round had spawned a task and emitted a second "connecting" event for one
/// device — which the pairing dialog shows the user.
#[tokio::test]
async fn change_round_does_not_duplicate_a_scanned_host_mdns_already_found_4037() {
    let no_refs: Vec<PeerRef> = vec![];
    let discovered: DiscoveredPeers = [discovered_entry("SCANNED_HOST_4037")]
        .into_iter()
        .collect();
    let scanned = discovered_peer("SCANNED_HOST_4037");

    let round = peers_for_change_round(&no_refs, &discovered, true, Some(&scanned), false);

    assert_eq!(
        round
            .iter()
            .map(|p| p.device_id.as_str())
            .collect::<Vec<_>>(),
        vec!["SCANNED_HOST_4037"],
        "one device, one round entry, however many sources found it"
    );
}

// ======================================================================
// The same claims, through `daemon_loop` rather than the helper
// ======================================================================
//
// The three tests above call `peers_for_change_round` directly, so they pin
// what the round *should* contain and nothing about who asks for it. Branch B
// is the only production caller, and its `discovered` map is written in
// production only by Branch A (a real `mdns_rx.recv()`), so without a seam no
// test could put a peer where Branch B would look: deleting the call site would
// turn nothing red, and the two-device harness does not close the gap either — it drives
// `process_discovery_event` / `try_sync_with_peer` directly and never enters
// `daemon_loop`.
//
// `SyncDaemon::start_with_lifecycle_seeded` hands `daemon_loop` its map, so
// these two drive the real select! loop. The observable is the "connecting"
// progress event `try_sync_with_peer` emits immediately before it dials —
// earlier than the failure it eventually records, and specific to one peer.

/// Whether the sink shows a dial being *started* against `peer_id`.
///
/// `try_sync_with_peer` emits this after the backoff gate, the per-peer lock
/// and the pinned-key check, and before `Endpoint::connect` — so it is the
/// first externally visible consequence of a peer being in a round, and it
/// does not wait out a 10 s connect timeout to appear.
fn dial_started(sink: &RecordingEventSink, peer_id: &str) -> bool {
    sink.events().iter().any(|e| {
        matches!(
            e,
            SyncEvent::Progress { state, remote_device_id, .. }
                if state == "connecting" && remote_device_id == peer_id
        )
    })
}

/// With a pairing window open
/// and `peer_refs` EMPTY, Branch B must dial a peer that exists only in
/// `daemon_loop`'s discovered map.
///
/// This is the first-ever-pair shape: the paired-only enumeration produces
/// nothing at all, so the round can only be non-empty if Branch B composes it
/// with `peers_for_change_round(&refs, &discovered, pairing_pending, scanned)`. Reverting
/// that call site to the paired-only round reds this test.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn daemon_branch_b_dials_discovered_unpaired_peer_while_pairing_pending_3533() {
    const SEEDED_PEER: &str = "SEEDED_UNPAIRED_3533";

    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    // Short debounce so Branch B's round starts ~100 ms after the notify.
    let scheduler = Arc::new(
        SyncScheduler::with_intervals(
            std::time::Duration::from_millis(100),
            std::time::Duration::from_secs(60),
        )
        .with_connect_timeout(UNANSWERED_DIAL_BUDGET),
    );
    let sink = Arc::new(RecordingEventSink::new());
    let sink_dyn: Arc<dyn SyncEventSink> = sink.clone();
    let cancel = Arc::new(AtomicBool::new(false));

    // The pairing window is open and NO peer is paired — `confirm_pairing`'s
    // state at the moment it calls `notify_change()`.
    peer_refs::set_pending_pairing(&pool, "test-proof")
        .await
        .unwrap();
    let refs = peer_refs::list_peer_refs(&pool).await.unwrap();
    assert!(
        refs.is_empty(),
        "precondition: the paired-only round must be empty, or this test could \
         pass through the ordinary paired path"
    );

    let discovered: DiscoveredPeers = [discovered_entry(SEEDED_PEER)].into_iter().collect();

    // Backgrounded, so Branch C's body never runs and only Branch B can dial.
    let lifecycle = crate::foreground::LifecycleHooks::new();
    lifecycle.mark_backgrounded();

    let daemon = SyncDaemon::start_with_lifecycle_seeded(
        SyncDaemonContext {
            pool: pool.clone(),
            device_id: "DEV_3533_A".into(),
            materializer: std::sync::Arc::new(mat.clone()),
            scheduler: scheduler.clone(),
            endpoint_secret: SecretKey::generate(),
            event_sink: sink_dyn,
            cancel,
            lifecycle,
            internet_relay: false,
        },
        discovered,
    )
    .await
    .expect("the seeded daemon must start");

    // The wake both pairing commands end with. The daemon is backgrounded, so
    // Branch C's body never runs, and Branch B is the only branch that can
    // produce this peer.
    {
        let sink = sink.clone();
        scheduler.notify_change();
        wait_for(
            move || dial_started(&sink, SEEDED_PEER),
            BRANCH_DISPATCH_DEADLINE,
            "branch_b/#3533: connecting event for the seeded unpaired peer",
        )
        .await;
    }

    daemon.shutdown();
    wait_for(
        || {
            daemon
                .handle
                .as_ref()
                .is_none_or(tokio::task::JoinHandle::is_finished)
        },
        BRANCH_SHUTDOWN_DEADLINE,
        "branch_b/#3533: handle.is_finished()",
    )
    .await;
    mat.shutdown();
}

/// End to end through the real `select!` loop: a QR-scanned host is
/// dialled with `discovered` EMPTY.
///
/// This is the test the feature exists for, and the empty map is what makes it
/// one. The seeded test above puts a peer into `discovered`, so it cannot
/// distinguish "Branch B reads the scanned slot" from "Branch B reads the mDNS
/// map"; here there is no mDNS entry to read, no `peer_ref`, and no
/// announcement will ever arrive — exactly the AP-with-client-isolation shape.
/// The only route from the user's camera to a dial is
/// `publish_scanned_peer` → `peers_for_change_round`, so the "connecting" event
/// cannot appear unless that route is wired.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn daemon_branch_b_dials_the_scanned_host_with_an_empty_discovered_map_4037() {
    const SCANNED_HOST: &str = "SCANNED_HOST_4037";

    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let scheduler = Arc::new(
        SyncScheduler::with_intervals(
            std::time::Duration::from_millis(100),
            std::time::Duration::from_secs(60),
        )
        .with_connect_timeout(UNANSWERED_DIAL_BUDGET),
    );
    let sink = Arc::new(RecordingEventSink::new());
    let sink_dyn: Arc<dyn SyncEventSink> = sink.clone();
    let cancel = Arc::new(AtomicBool::new(false));

    // The joiner's state the instant `confirm_pairing` returns: marker armed,
    // no peers, and the scanned host published.
    peer_refs::set_pending_pairing(&pool, "test-proof")
        .await
        .unwrap();
    scheduler.publish_scanned_peer(discovered_peer(SCANNED_HOST));

    // Backgrounded, so Branch C's body never runs and only Branch B can dial.
    let lifecycle = crate::foreground::LifecycleHooks::new();
    lifecycle.mark_backgrounded();

    let daemon = SyncDaemon::start_with_lifecycle_seeded(
        SyncDaemonContext {
            pool: pool.clone(),
            device_id: "DEV_4037_JOINER".into(),
            materializer: std::sync::Arc::new(mat.clone()),
            scheduler: scheduler.clone(),
            endpoint_secret: SecretKey::generate(),
            event_sink: sink_dyn,
            cancel,
            lifecycle,
            internet_relay: false,
        },
        // No mDNS ever reached this device — the whole point.
        DiscoveredPeers::new(),
    )
    .await
    .expect("the seeded daemon must start");

    {
        let sink = sink.clone();
        scheduler.notify_change();
        wait_for(
            move || dial_started(&sink, SCANNED_HOST),
            BRANCH_DISPATCH_DEADLINE,
            "branch_b/#4037: connecting event for the scanned host",
        )
        .await;
    }

    daemon.shutdown();
    wait_for(
        || {
            daemon
                .handle
                .as_ref()
                .is_none_or(tokio::task::JoinHandle::is_finished)
        },
        BRANCH_SHUTDOWN_DEADLINE,
        "branch_b/#4037: handle.is_finished()",
    )
    .await;
    mat.shutdown();
}

/// The other arm: with NO pairing window open, Branch B must NOT dial a
/// discovered-but-unpaired peer.
///
/// This pins the `is_pending_pairing` read at the wiring site, which the
/// positive test above cannot: a Branch B that passed a hard-coded `true` (or
/// appended the discovered tail unconditionally) would satisfy it.
///
/// The "no dial" is asserted against two barriers rather than a sleep, so it
/// cannot pass by simply out-running the round:
///
/// 1. `PAIRED_MISMATCH` is paired, discovered, and announces a key that is not
///    the one bound to it — so `try_sync_with_peer` records a failure at the
///    pinned-key check, before any dial. That failure proves the round *ran*.
///    The daemon starts backgrounded so that only Branch B could have produced
///    it: Branch C's body short-circuits on `is_backgrounded`, while the
///    event-driven branches are documented as ungated. Without that, a failure
///    recorded by Branch C's immediate first tick would let this test pass with
///    Branch B never running at all.
/// 2. Shutdown then completes only once Branch B's `JoinSet` has joined every
///    task it spawned, so any peer that had been in the round has necessarily
///    reached (and got past) its "connecting" event by the time we assert.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn daemon_branch_b_ignores_discovered_unpaired_peer_outside_pairing_window_3533() {
    const SEEDED_PEER: &str = "SEEDED_UNPAIRED_3533_B";
    const PAIRED_MISMATCH: &str = "PAIRED_MISMATCH_3533";

    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let scheduler = Arc::new(SyncScheduler::with_intervals(
        std::time::Duration::from_millis(100),
        std::time::Duration::from_secs(60),
    ));
    let sink = Arc::new(RecordingEventSink::new());
    let sink_dyn: Arc<dyn SyncEventSink> = sink.clone();
    let cancel = Arc::new(AtomicBool::new(false));

    // `seed_unreachable_peer` binds a freshly generated key, while
    // `discovered_entry` announces `test_endpoint_id(peer_id)` — two different
    // keys for one device, which is exactly the pinned-identity refusal.
    seed_unreachable_peer(&pool, PAIRED_MISMATCH, false).await;
    assert!(
        !peer_refs::is_pending_pairing(&pool).await.unwrap(),
        "precondition: no pairing window is open"
    );

    let discovered: DiscoveredPeers = [
        discovered_entry(PAIRED_MISMATCH),
        discovered_entry(SEEDED_PEER),
    ]
    .into_iter()
    .collect();

    let lifecycle = crate::foreground::LifecycleHooks::new();
    lifecycle.mark_backgrounded();

    let daemon = SyncDaemon::start_with_lifecycle_seeded(
        SyncDaemonContext {
            pool: pool.clone(),
            device_id: "DEV_3533_B".into(),
            materializer: std::sync::Arc::new(mat.clone()),
            scheduler: scheduler.clone(),
            endpoint_secret: SecretKey::generate(),
            event_sink: sink_dyn,
            cancel,
            lifecycle,
            internet_relay: false,
        },
        discovered,
    )
    .await
    .expect("the seeded daemon must start");

    // Barrier 1 — a Branch B round ran.
    {
        let sched = scheduler.clone();
        scheduler.notify_change();
        wait_for(
            move || sched.failure_count(PAIRED_MISMATCH) >= 1,
            BRANCH_DISPATCH_DEADLINE,
            "branch_b/#3533: paired peer's pinned-key refusal recorded",
        )
        .await;
    }

    // Barrier 2 — every task the round spawned has been joined.
    daemon.shutdown();
    wait_for(
        || {
            daemon
                .handle
                .as_ref()
                .is_none_or(tokio::task::JoinHandle::is_finished)
        },
        BRANCH_SHUTDOWN_DEADLINE,
        "branch_b/#3533 (negative): handle.is_finished()",
    )
    .await;

    assert!(
        !dial_started(&sink, SEEDED_PEER),
        "outside a pairing window Branch B must not dial a discovered-but-unpaired \
         peer; events were: {:?}",
        sink.events()
    );
    mat.shutdown();
}

// ── conditional daemon startup ──────────────────────────────
//
// `SyncDaemon::start_if_peers_exist` avoids starting mDNS + the QUIC endpoint
// when no paired peers exist. These tests exercise the peer-count helper,
// the pending-pairing wake path, and the dormant/active transition.

/// How long the dormant waiter gets to reach `daemon_loop` after a pair
/// notification.
///
/// Bounded on both sides, and both bounds carry meaning. It must be *large*
/// enough to absorb a loaded runner: the wake itself is a watch-channel change
/// notification plus one `should_start_active` query against a temp-file SQLite
/// DB, observed in the low milliseconds. It must be *far below* `SyncDaemon::DORMANT_POLL_INTERVAL`
/// (30 s) or a daemon that only ever transitioned on the periodic poll would
/// also pass, and the notify path — the one `confirm_pairing` depends on, and
/// the one most suspect on Android — would go untested. 5 s is ~1000× the
/// observed cost and 6× under the poll.
const DORMANT_ACTIVATION_DEADLINE: std::time::Duration = std::time::Duration::from_secs(5);

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn should_start_active_returns_false_with_zero_peers() {
    let (pool, _dir) = test_pool().await;

    let start = SyncDaemon::should_start_active(&pool).await.unwrap();
    assert!(
        !start,
        "with no paired peers, SyncDaemon must remain dormant at startup"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn should_start_active_returns_true_with_one_peer() {
    let (pool, _dir) = test_pool().await;
    peer_refs::upsert_peer_ref(&pool, "PEER_ALPHA")
        .await
        .unwrap();

    let start = SyncDaemon::should_start_active(&pool).await.unwrap();
    assert!(
        start,
        "with a paired peer, SyncDaemon must start actively at startup"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn should_start_active_returns_true_with_many_peers() {
    let (pool, _dir) = test_pool().await;
    peer_refs::upsert_peer_ref(&pool, "PEER_A").await.unwrap();
    peer_refs::upsert_peer_ref(&pool, "PEER_B").await.unwrap();
    peer_refs::upsert_peer_ref(&pool, "PEER_C").await.unwrap();

    let start = SyncDaemon::should_start_active(&pool).await.unwrap();
    assert!(start, "multiple paired peers must trigger active startup");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn should_start_active_true_when_pairing_pending() {
    // A just-completed pairing (no real peer yet) must wake the
    // dormant daemon so it can accept the first inbound connection.
    let (pool, _dir) = test_pool().await;
    peer_refs::set_pending_pairing(&pool, "test-proof")
        .await
        .unwrap();

    let start = SyncDaemon::should_start_active(&pool).await.unwrap();
    assert!(
        start,
        "a pending pairing (no peers yet) must trigger active startup"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn should_start_active_clears_pending_marker_once_a_real_peer_exists() {
    // Once a real peer is established, the pending-pairing bridge is redundant
    // and should be cleared (hygiene) while still reporting active.
    let (pool, _dir) = test_pool().await;
    peer_refs::set_pending_pairing(&pool, "test-proof")
        .await
        .unwrap();
    peer_refs::upsert_peer_ref(&pool, "PEER_REAL")
        .await
        .unwrap();

    let start = SyncDaemon::should_start_active(&pool).await.unwrap();
    assert!(start, "a real peer must trigger active startup");
    assert!(
        !peer_refs::is_pending_pairing(&pool).await.unwrap(),
        "the pending-pairing marker must be cleared once a real peer exists"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn peers_appeared_returns_true_on_pending_pairing_with_no_peer_rows() {
    // The dormant waiter must wake when confirm_pairing sets the
    // pending-pairing marker even if no real peer row exists yet.
    // Before the fix, peers_appeared only checked list_peer_refs and
    // returned false here, leaving the daemon dormant forever.
    let (pool, _dir) = test_pool().await;
    peer_refs::set_pending_pairing(&pool, "test-proof")
        .await
        .unwrap();

    // peers_appeared is private; exercise it via should_start_active
    // which is the same gate it now delegates to.
    let active = SyncDaemon::should_start_active(&pool).await.unwrap();
    assert!(
        active,
        "dormant waiter must transition to active when pending-pairing marker is set"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn start_if_peers_exist_spawns_dormant_when_empty() {
    // When no peers are paired, the daemon task should NOT initialize
    // mDNS or the QUIC endpoint. We verify this by:
    //   1. spawning `start_if_peers_exist` with an empty peer table,
    //   2. observing that the returned handle is alive (dormant task),
    //   3. shutting down cleanly.
    //
    // If the daemon had started in active mode, it would have bound a
    // random-port QUIC endpoint and attempted mDNS init — both of which
    // are side effects we want to avoid. The dormant task has no such
    // side effects; it just polls `peer_refs`.

    let (pool, _dir) = test_pool().await;
    let materializer = Materializer::new(pool.clone());
    let scheduler = Arc::new(SyncScheduler::new());
    let endpoint_secret = SecretKey::generate();
    let event_sink: Arc<dyn crate::sync_events::SyncEventSink> =
        Arc::new(RecordingEventSink::new());
    let cancel = Arc::new(AtomicBool::new(false));

    let daemon = SyncDaemon::start_if_peers_exist(
        pool,
        "DEV_LOCAL".into(),
        std::sync::Arc::new(materializer),
        scheduler,
        endpoint_secret,
        event_sink,
        cancel,
    )
    .await
    .unwrap();

    // The daemon is dormant but alive — it has a handle that will
    // terminate on shutdown.
    assert!(
        daemon.handle.is_some(),
        "dormant daemon must still hold a handle"
    );
    // The other half of what `activation` means: a daemon that never
    // left the dormant waiter reads false. Without this arm, a flag that was
    // simply always true would satisfy every "wakes on ..." assertion.
    assert!(
        !daemon.activation.is_active(),
        "with an empty peer table the daemon must NOT enter daemon_loop"
    );

    // Cleanly shutting down a dormant daemon must not hang.
    daemon.shutdown();
    let handle = daemon.handle;
    tokio::time::timeout(std::time::Duration::from_secs(5), async move {
        if let Some(h) = handle {
            let _ = h.await;
        }
    })
    .await
    .expect("dormant daemon must shut down within 5s");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn start_if_peers_exist_clears_orphaned_pending_pairing_at_startup() {
    // Regression (Android pairing crash-loop): opening the pairing dialog
    // persists a pending-pairing marker (`start_pairing_armed_inner`). The
    // in-memory `PairingSession` that marker stands for never survives a
    // process restart, so a marker still present at startup is orphaned. It
    // must be cleared at boot — otherwise `should_start_active` drives the
    // daemon into the active mDNS/TLS-listener path on every launch for the
    // marker's whole TTL. On Android that path can crash the process
    // (`panic = "abort"`), turning a one-off pairing crash into a boot
    // crash-loop where reopening the app crashes it again.

    let (pool, _dir) = test_pool().await;

    // Simulate a process that armed pairing and then restarted: the marker
    // survived in the DB, but there are no real peers and no live session.
    peer_refs::set_pending_pairing(&pool, "test-proof")
        .await
        .unwrap();
    assert!(
        peer_refs::is_pending_pairing(&pool).await.unwrap(),
        "precondition: the pending-pairing marker is set before startup"
    );

    let materializer = Materializer::new(pool.clone());
    let scheduler = Arc::new(SyncScheduler::new());
    let endpoint_secret = SecretKey::generate();
    let event_sink: Arc<dyn crate::sync_events::SyncEventSink> =
        Arc::new(RecordingEventSink::new());
    let cancel = Arc::new(AtomicBool::new(false));

    let daemon = SyncDaemon::start_if_peers_exist(
        pool.clone(),
        "DEV_LOCAL".into(),
        std::sync::Arc::new(materializer),
        scheduler,
        endpoint_secret,
        event_sink,
        cancel,
    )
    .await
    .unwrap();

    // The orphaned marker must be gone, so a fresh boot does not auto-activate
    // the full daemon (and re-run the Android startup path) solely because of
    // a stale pairing attempt from a previous process.
    assert!(
        !peer_refs::is_pending_pairing(&pool).await.unwrap(),
        "startup must clear the orphaned pending-pairing marker"
    );
    assert!(
        !SyncDaemon::should_start_active(&pool).await.unwrap(),
        "with the marker cleared and no peers, the daemon must stay dormant"
    );
    assert!(
        !daemon.activation.is_active(),
        "the daemon this boot actually started must be the dormant one — \
         `should_start_active` above says what a fresh call would decide, not \
         which path this instance took"
    );

    // A dormant daemon must still shut down cleanly.
    daemon.shutdown();
    let handle = daemon.handle;
    tokio::time::timeout(std::time::Duration::from_secs(5), async move {
        if let Some(h) = handle {
            let _ = h.await;
        }
    })
    .await
    .expect("dormant daemon must shut down within 5s");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn start_if_peers_exist_starts_actively_when_peers_present() {
    // With at least one paired peer, `start_if_peers_exist` must call the
    // full `start` path rather than the dormant waiter. `daemon.activation`
    // states which one ran: the active path marks it before spawning,
    // the dormant path only after leaving its select!, so with a peer already
    // present it must read `true` the moment `start_if_peers_exist` returns —
    // no wait, and no inference from a sink the environment may or may not
    // populate.

    let (pool, _dir) = test_pool().await;
    peer_refs::upsert_peer_ref(&pool, "PEER_X").await.unwrap();

    let materializer = Materializer::new(pool.clone());
    let scheduler = Arc::new(SyncScheduler::new());
    let endpoint_secret = SecretKey::generate();
    let sink = Arc::new(RecordingEventSink::new());
    let event_sink: Arc<dyn crate::sync_events::SyncEventSink> = sink.clone();
    let cancel = Arc::new(AtomicBool::new(false));

    let daemon = SyncDaemon::start_if_peers_exist(
        pool,
        "DEV_LOCAL".into(),
        std::sync::Arc::new(materializer),
        scheduler,
        endpoint_secret,
        event_sink,
        cancel,
    )
    .await
    .unwrap();

    assert!(
        daemon.activation.is_active(),
        "with a paired peer present, start_if_peers_exist must take the active \
         path — a daemon that parked in the dormant waiter reads false here"
    );

    daemon.shutdown();
    let handle = daemon.handle;
    tokio::time::timeout(std::time::Duration::from_secs(10), async move {
        if let Some(h) = handle {
            let _ = h.await;
        }
    })
    .await
    .expect("active daemon must shut down within 10s");
    // Note: we don't assert on the sink contents because mDNS may or may
    // not succeed in the test environment.
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn dormant_daemon_wakes_on_pair_notification() {
    // `confirm_pairing_inner` calls `scheduler.notify_change()` after
    // persisting the peer. The dormant waiter selects on that notify
    // and on a periodic poll; the notify path transitions to active
    // much faster than the 30s poll.
    //
    // Checking only that `shutdown()` completes cannot fail: the dormant
    // `select!` has a `shutdown_notify` branch that returns immediately, so a
    // waiter that NEVER left dormant mode would satisfy that just as well as one
    // that transitioned.
    //
    // It awaits `daemon.activation`, which the waiter marks at
    // the point it commits to `daemon_loop`. The deadline is deliberately far
    // below `DORMANT_POLL_INTERVAL` (30 s): if the transition could only
    // happen on the periodic poll, this test would time out, so what passes
    // here is specifically the notify path the pairing commands rely on.

    let (pool, _dir) = test_pool().await;
    let materializer = Materializer::new(pool.clone());
    let scheduler = Arc::new(SyncScheduler::new());
    let endpoint_secret = SecretKey::generate();
    let event_sink: Arc<dyn crate::sync_events::SyncEventSink> =
        Arc::new(RecordingEventSink::new());
    let cancel = Arc::new(AtomicBool::new(false));

    let daemon = SyncDaemon::start_if_peers_exist(
        pool.clone(),
        "DEV_LOCAL".into(),
        std::sync::Arc::new(materializer),
        scheduler.clone(),
        endpoint_secret,
        event_sink,
        cancel,
    )
    .await
    .unwrap();

    assert!(
        !daemon.activation.is_active(),
        "with an empty peer table the daemon must start dormant — otherwise the \
         wake this test is about has nothing left to prove"
    );

    // Simulate a pair event: insert a peer, then wake the dormant waiter.
    peer_refs::upsert_peer_ref(&pool, "PEER_NEW").await.unwrap();
    scheduler.notify_change();

    let activated = tokio::time::timeout(
        DORMANT_ACTIVATION_DEADLINE,
        daemon.activation.wait_until_active(),
    )
    .await
    .expect(
        "the dormant waiter must transition to active on the pair notification, \
         well inside DORMANT_POLL_INTERVAL",
    );
    assert!(
        activated,
        "wait_until_active resolved without the daemon becoming active"
    );

    daemon.shutdown();
    let handle = daemon.handle;
    tokio::time::timeout(std::time::Duration::from_secs(10), async move {
        if let Some(h) = handle {
            let _ = h.await;
        }
    })
    .await
    .expect("daemon must shut down within 10s after pair notification");
}

/// The dormant waiter transitions on the wake itself, not a debounce
/// window later.
///
/// The debounce was pure latency here and the user paid it twice over: the host
/// dialog's `start_pairing_armed` sits waiting for the QUIC endpoint to publish
/// where it bound, and the endpoint is not bound until this waiter has left the
/// `select!`. A spinner before a QR appeared was that window.
///
/// The bound is a 30 s debounce against a 5 s deadline rather than a race
/// against the real one: a waiter that still debounced could not pass by
/// being lucky on a loaded runner, it would have to beat its own window by 25 s.
/// `DORMANT_POLL_INTERVAL` (30 s) also sits above the deadline, so the periodic
/// poll cannot be what satisfies this either.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn dormant_waiter_activates_without_waiting_out_the_debounce_window_4037() {
    let (pool, _dir) = test_pool().await;
    let materializer = Materializer::new(pool.clone());
    let scheduler = Arc::new(SyncScheduler::with_intervals(
        std::time::Duration::from_secs(30),
        std::time::Duration::from_secs(60),
    ));
    let event_sink: Arc<dyn crate::sync_events::SyncEventSink> =
        Arc::new(RecordingEventSink::new());

    let daemon = SyncDaemon::start_if_peers_exist(
        pool.clone(),
        "DEV_LOCAL_4037".into(),
        std::sync::Arc::new(materializer),
        scheduler.clone(),
        SecretKey::generate(),
        event_sink,
        Arc::new(AtomicBool::new(false)),
    )
    .await
    .unwrap();
    assert!(
        !daemon.activation.is_active(),
        "precondition: an empty peer table must park the daemon in the dormant \
         waiter, or there is no wake to time"
    );

    // The host's `start_pairing_armed`: arm the marker, then wake.
    peer_refs::set_pending_pairing(&pool, "test-proof-4037")
        .await
        .unwrap();
    scheduler.notify_change();

    let activated = tokio::time::timeout(
        DORMANT_ACTIVATION_DEADLINE,
        daemon.activation.wait_until_active(),
    )
    .await
    .expect(
        "the dormant waiter must transition on the wake itself; a waiter that \
         still debounced would take the scheduler's 30 s window",
    );
    assert!(activated, "wait_until_active resolved without activation");

    daemon.shutdown();
    let handle = daemon.handle;
    tokio::time::timeout(std::time::Duration::from_secs(10), async move {
        if let Some(h) = handle {
            let _ = h.await;
        }
    })
    .await
    .expect("daemon must shut down within 10s");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn peers_appeared_returns_false_on_empty_pool() {
    let (pool, _dir) = test_pool().await;

    let found = super::peers_appeared(&pool).await;
    assert!(
        !found,
        "peers_appeared must return false on empty peer table"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn peers_appeared_returns_true_after_pair() {
    let (pool, _dir) = test_pool().await;

    assert!(!super::peers_appeared(&pool).await, "initially no peers");

    peer_refs::upsert_peer_ref(&pool, "PEER_FRESH")
        .await
        .unwrap();

    assert!(
        super::peers_appeared(&pool).await,
        "peers_appeared must return true after a peer is added"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn dormant_daemon_unaffected_when_last_peer_removed() {
    // Once the daemon has transitioned to active, it keeps running even
    // if peers are later removed — `daemon_loop` does not re-check
    // `should_start_active` mid-run. This is the documented behaviour:
    // "graceful degradation" — the daemon stays up after initial
    // activation so future re-pairs don't require a restart.

    let (pool, _dir) = test_pool().await;
    peer_refs::upsert_peer_ref(&pool, "PEER_TRANSIENT")
        .await
        .unwrap();

    let materializer = Materializer::new(pool.clone());
    let scheduler = Arc::new(SyncScheduler::new());
    let endpoint_secret = SecretKey::generate();
    let event_sink: Arc<dyn crate::sync_events::SyncEventSink> =
        Arc::new(RecordingEventSink::new());
    let cancel = Arc::new(AtomicBool::new(false));

    let daemon = SyncDaemon::start_if_peers_exist(
        pool.clone(),
        "DEV_LOCAL".into(),
        std::sync::Arc::new(materializer),
        scheduler,
        endpoint_secret,
        event_sink,
        cancel,
    )
    .await
    .unwrap();

    // The peer-presence check has to have chosen the ACTIVE path, or "keeps
    // running after the peer is removed" would be a claim about a daemon that
    // never started. `activation` states exactly that and no more:
    // `start_seeded` flips it synchronously before `tokio::spawn`, so
    // it is a fact about the branch `start_if_peers_exist` took, readable
    // before the daemon task has been polled once.
    //
    // What it does NOT establish is that `daemon_loop` has been entered — and
    // it replaced a 100 ms sleep whose job was precisely to wait for that, so
    // the peer below is now deleted at an arbitrarily earlier point. That is
    // safe only because `daemon_loop` never re-reads peer presence as a
    // liveness condition: it lists peer refs per sync cycle and proceeds with
    // whatever it gets (`list_peer_refs_or_empty`), so an empty peer table at
    // any point in the loop's life ends nothing. The timeout below is what
    // actually holds up "still alive, shuts down cleanly".
    assert!(
        daemon.activation.is_active(),
        "the daemon must have taken the active path before the peer is deleted"
    );

    // Remove the only peer — daemon must still be alive and shutdown
    // cleanly.
    peer_refs::delete_peer_ref(&pool, "PEER_TRANSIENT")
        .await
        .unwrap();

    daemon.shutdown();
    let handle = daemon.handle;
    tokio::time::timeout(std::time::Duration::from_secs(10), async move {
        if let Some(h) = handle {
            let _ = h.await;
        }
    })
    .await
    .expect("daemon must continue running and shut down cleanly after peers removed");
}

// ── app-lifecycle integration ───────────────────────────────
//
// The daemon's periodic 30 s resync tick checks `lifecycle.is_foreground`
// before running its body. We exercise the gate at two levels:
//
// 1. `LifecycleHooks` in isolation — the atomic flag is shared between
//    clones (covered in `crate::foreground::tests`; smoke-asserted here
//    too to catch integration drift).
// 2. Full daemon startup — `start_with_lifecycle` completes and the
//    daemon shuts down cleanly regardless of initial foreground state.
//    The gate itself is driven tick by tick in `session_supervisor`'s own
//    tests (`a_resync_tick_runs_its_round_only_in_the_foreground`).

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn start_with_lifecycle_accepts_backgrounded_initial_state() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let scheduler = Arc::new(SyncScheduler::new());
    let sink: Arc<dyn SyncEventSink> = Arc::new(RecordingEventSink::new());
    let cancel = Arc::new(AtomicBool::new(false));
    let endpoint_secret = SecretKey::generate();

    let lifecycle = crate::foreground::LifecycleHooks::new();
    lifecycle.mark_backgrounded();
    assert!(
        lifecycle.is_backgrounded(),
        "test precondition: hooks must reflect backgrounded state"
    );

    let daemon = SyncDaemon::start_with_lifecycle(SyncDaemonContext {
        pool: pool.clone(),
        device_id: "DEV_LIFECYCLE_A".into(),
        materializer: std::sync::Arc::new(mat.clone()),
        scheduler,
        endpoint_secret,
        event_sink: sink,
        cancel,
        lifecycle: lifecycle.clone(),
        internet_relay: false,
    })
    .await
    .expect("daemon should start even when the app is backgrounded");

    // No observable predicate available — sleep retained.
    // The "select! loop entered" signal isn't exposed; the post-shutdown
    // timeout-await is the actual liveness assertion.
    // Let the daemon reach its select! loop.
    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    daemon.shutdown();

    let handle = daemon.handle;
    tokio::time::timeout(std::time::Duration::from_secs(10), async move {
        if let Some(h) = handle {
            let _ = h.await;
        }
    })
    .await
    .expect("daemon must shut down cleanly even when backgrounded at start");

    mat.shutdown();
}

/// The daemon publishes where it bound, and publishes the truth.
///
/// This is the one line that turns the QR feature on in production, and it is
/// the only place the two halves meet: everything downstream (the payload, the
/// wait in `start_pairing_armed`) is exercised against a fixture advert, so a
/// daemon that published an empty address list, or a key it had derived rather
/// than read back from the bound endpoint, would leave every other test green
/// and the feature dead.
///
/// Both fields are checked against something the *test* knows independently:
/// the endpoint id against the public half of the secret handed in, and the
/// addresses against non-emptiness plus a port the OS actually assigned. That
/// is what stops it passing on a placeholder.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn daemon_publishes_its_bound_endpoint_for_the_pairing_qr_4037() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let scheduler = Arc::new(SyncScheduler::new());
    let sink: Arc<dyn SyncEventSink> = Arc::new(RecordingEventSink::new());
    let cancel = Arc::new(AtomicBool::new(false));
    let endpoint_secret = SecretKey::generate();
    let expected_id = endpoint_secret.public().to_string();

    let daemon = SyncDaemon::start_with_lifecycle(SyncDaemonContext {
        pool: pool.clone(),
        device_id: "DEV_QR_ADVERT".into(),
        materializer: std::sync::Arc::new(mat.clone()),
        scheduler: Arc::clone(&scheduler),
        endpoint_secret,
        event_sink: sink,
        cancel,
        lifecycle: crate::foreground::LifecycleHooks::new(),
        internet_relay: false,
    })
    .await
    .expect("the daemon starts");

    let advert = scheduler
        .await_local_endpoint(std::time::Duration::from_secs(10))
        .await
        .expect("the daemon publishes its bound endpoint within the budget");

    daemon.shutdown();
    let handle = daemon.handle;
    tokio::time::timeout(std::time::Duration::from_secs(10), async move {
        if let Some(h) = handle {
            let _ = h.await;
        }
    })
    .await
    .expect("the daemon shuts down cleanly");
    mat.shutdown();

    assert_eq!(
        advert.endpoint_id, expected_id,
        "the advertised key must be the public half of the secret the daemon was \
         given — a peer that dials anything else reaches nobody"
    );
    assert!(
        !advert.addrs.is_empty(),
        "an advert with no candidates is the same as no advert: the QR would carry \
         a key with no path to it, which fails in microseconds"
    );
    assert!(
        advert.addrs.iter().all(|a| a.port() != 0),
        "the bind requests port 0 and the OS assigns a real one; publishing the \
         request rather than the assignment would advertise an unreachable socket. \
         Got {:?}",
        advert.addrs
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn start_with_lifecycle_wake_notify_does_not_crash_daemon() {
    // Regression: the select! branch for `lifecycle.wake.notified()`
    // must not panic or leak the daemon when the wake fires while
    // foregrounded. We notify once and assert the daemon keeps running
    // until the explicit shutdown.
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let scheduler = Arc::new(SyncScheduler::new());
    let sink: Arc<dyn SyncEventSink> = Arc::new(RecordingEventSink::new());
    let cancel = Arc::new(AtomicBool::new(false));
    let endpoint_secret = SecretKey::generate();

    let lifecycle = crate::foreground::LifecycleHooks::new();
    let daemon = SyncDaemon::start_with_lifecycle(SyncDaemonContext {
        pool: pool.clone(),
        device_id: "DEV_LIFECYCLE_B".into(),
        materializer: std::sync::Arc::new(mat.clone()),
        scheduler,
        endpoint_secret,
        event_sink: sink,
        cancel,
        lifecycle: lifecycle.clone(),
        internet_relay: false,
    })
    .await
    .expect("daemon should start");

    // No observable predicate available — sleep retained.
    // We need the daemon's select! loop to be running before we toggle
    // lifecycle state, but the daemon doesn't expose that. The actual
    // liveness assertion is the post-shutdown timeout-await below.
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;

    // Simulate a background→foreground transition while the daemon is
    // running. The wake notify should cause the select! loop to
    // re-enter and reset the resync interval; it should NOT terminate
    // the daemon.
    lifecycle.mark_backgrounded();
    // No observable predicate available — sleep retained.
    // mark_backgrounded() is a fire-and-forget atomic; the wake notify's
    // effect on the select! loop isn't surfaced to test code.
    tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    lifecycle.mark_foreground();

    // No observable predicate available — sleep retained.
    // Same rationale as the background sleep above — we want both wake
    // notifies to be processed by the select! loop before we shut down,
    // but the daemon doesn't expose that.
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;

    // Daemon must still be alive. shutdown() terminates cleanly.
    daemon.shutdown();
    let handle = daemon.handle;
    tokio::time::timeout(std::time::Duration::from_secs(10), async move {
        if let Some(h) = handle {
            let _ = h.await;
        }
    })
    .await
    .expect("daemon must survive a wake-notify cycle");

    mat.shutdown();
}

#[tokio::test]
async fn lifecycle_default_from_start_is_equivalent_to_always_foreground() {
    // The non-lifecycle `start` variant constructs a
    // `LifecycleHooks::default()` internally. Assert the default
    // starts in foreground so legacy callers (tests, benches) observe
    // The same behaviour as before.
    let hooks = crate::foreground::LifecycleHooks::default();
    assert!(
        !hooks.is_backgrounded(),
        "default lifecycle hooks must report foreground so the legacy `start` path runs tick bodies normally"
    );
}

// ======================================================================
// End-to-end snapshot-driven catch-up on ResetRequired
// ======================================================================

/// End-to-end: responder's op log has been compacted past the
/// initiator's advertised frontier, the initiator's HeadExchange
/// triggers `ResetRequired`, and the snapshot sub-flow catches the
/// initiator up to the responder's state.
///
/// Flow under test (Loro-snapshot merge catch-up):
/// 1. Responder has a paired peer + a materialized block mirrored into its
///    Loro engine. Its op_log is compacted so any head the initiator claims
///    looks "lost" — but the ENGINE truth survives compaction.
/// 2. Initiator sends HeadExchange advertising a crafted Loro VV claiming
///    responder-authored ops the responder's engine can no longer produce.
/// 3. Responder's orchestrator returns `ResetRequired`; server.rs then runs
///    `try_offer_loro_snapshot_catchup` which streams the responder's
///    per-space Loro snapshot(s) as `LoroSync { Snapshot }`.
/// 4. Initiator's catch-up (`try_receive_snapshot_catchup`) MERGES the
///    snapshot into its own engine and reprojects SQL — no wipe.
/// 5. Verify: initiator's DB + engine reflect the responder's block, and the
///    merge is a pull (`synced_at` set, `reset_count` NOT bumped).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn end_to_end_compact_then_snapshot_catchup() {
    use agaric_core::ulid::BlockId;
    use agaric_store::op::{CreateBlockPayload, OpPayload};
    use agaric_store::op_log::append_local_op_at;

    // ── Responder side: one materialized block ───────────────────────
    let (resp_pool, _resp_dir) = test_pool().await;
    let resp_mat = Materializer::new(resp_pool.clone());
    let resp_scheduler = Arc::new(SyncScheduler::new());
    let resp_sink: Arc<dyn SyncEventSink> = Arc::new(RecordingEventSink::new());

    // Pair the initiator so responder doesn't reject as unpaired.
    peer_refs::upsert_peer_ref(&resp_pool, "FEAT6_INIT")
        .await
        .unwrap();

    // Seed + materialize one block on the responder.
    let record = append_local_op_at(
        &resp_pool,
        "FEAT6_RESP",
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::test_id("FEAT6BLK001"),
            block_type: "content".into(),
            parent_id: None,
            position: Some(1),
            index: None,
            content: "compacted-state content".into(),
        }),
        1_736_942_400_000,
    )
    .await
    .unwrap();
    resp_mat.dispatch_op(&record).await.unwrap();
    resp_mat.flush_foreground().await.unwrap();

    // Mirror the op into the responder's ENGINE (dispatch_op writes only
    // the SQL projection) so its per-space Loro vv holds one FEAT6_RESP op —
    // the local frontier the own-lineage-loss reset check compares against.
    let resp_space =
        agaric_engine::loro::doc_key::DocKey::from_stored("01HZFEAT6SPACEXXXXXXXXXXXX");
    let resp_state = resp_mat.loro_state();
    agaric_engine::merge::engine_apply(
        &format!("FEAT6_RESP/{}", record.seq),
        &OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::test_id("FEAT6BLK001"),
            block_type: "content".into(),
            parent_id: None,
            position: Some(1),
            index: None,
            content: "compacted-state content".into(),
        }),
        "FEAT6_RESP",
        &resp_space,
        &record.created_at.to_string(),
        resp_state,
    );

    // NO op is hand-seeded into the responder's op_log for the
    // initiator's device. Inbound sync lands remote
    // state via the Loro engine + SQL projection, never as applied op_log
    // rows, so a responder holds no applied row for the initiator's
    // device — and a hand-seed here would mask the op-log-seq reset bug.

    // Simulate compaction: wipe the responder's op_log so it cannot
    // satisfy any HeadExchange claim. In production this is what
    // `compact_op_log` would do after a 90-day cutoff.
    //
    // op_log mutations require the compaction bypass. Wrap the
    // DELETE in the same enable/disable dance the real compaction path
    // uses so the BEFORE DELETE trigger (migration 0036) permits it.
    let mut tx = resp_pool.begin().await.unwrap();
    agaric_store::op_log::enable_op_log_mutation_bypass(&mut tx)
        .await
        .unwrap();
    sqlx::query("DELETE FROM op_log")
        .execute(&mut *tx)
        .await
        .unwrap();
    agaric_store::op_log::disable_op_log_mutation_bypass(&mut tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();

    // ── Initiator side: empty DB ─────────────────────────────────────
    let (init_pool, _init_dir) = test_pool().await;
    let init_mat = Materializer::new(init_pool.clone());
    let init_sink: Arc<dyn SyncEventSink> = Arc::new(RecordingEventSink::new());

    // Pair the responder on the initiator side (for peer_refs update
    // in the catch-up sub-flow).
    peer_refs::upsert_peer_ref(&init_pool, "FEAT6_RESP")
        .await
        .unwrap();

    // ── Wire the two sides together over a real admitted QUIC session ──
    let harness = ServiceHarness::new().await;
    // The responder resolves the initiator by its authenticated key. The
    // `upsert_peer_ref` above is not sufficient on its own: a row with no
    // key bound to it is a row no inbound connection can match.
    peer_refs::bind_endpoint_id(&resp_pool, "FEAT6_INIT", &client_key(&harness))
        .await
        .unwrap();

    let server_task = spawn_responder(
        &harness,
        resp_pool.clone(),
        "FEAT6_RESP",
        resp_mat.clone(),
        resp_scheduler.clone(),
        resp_sink.clone(),
        Arc::new(AtomicBool::new(false)),
    );
    let mut client = harness.dial().await;

    // Initiator side: we drive a minimal client manually through the
    // wire protocol to exercise the same code path as
    // `run_sync_session` without the full daemon scaffolding.
    //
    // The initiator advertises its own device at seq 0 (it has no
    // local ops — its DB is empty) plus a STALE op-log claim on the responder's
    // history at seq 1. The head does not double as peer identification: that
    // comes from the handshake, which is why the key binding above is written.
    // The reset is driven by a Loro-VV own-lineage check, so the initiator
    // also advertises a crafted `loro_vvs` claiming MORE FEAT6_RESP-authored
    // ops than the responder's engine holds — the responder's engine cannot
    // produce them, so the orchestrator transitions to `ResetRequired` (the
    // genuine own-lineage-loss case: the peer observed ops we authored but no
    // longer have).
    let init_self_head = DeviceHead {
        device_id: "FEAT6_INIT".into(),
        seq: 0,
        hash: String::new(),
    };
    let stale_resp_head = DeviceHead {
        device_id: "FEAT6_RESP".into(),
        seq: 1, // present in snapshot's frontier; absent from compacted op_log
        hash: "fake_resp_hash".into(),
    };
    // Op-log compaction alone does not force a reset — state
    // causality is judged from Loro VVs. Advertise a crafted vv claiming the
    // responder authored MORE ops (5) than its engine holds (1), so the
    // responder's own-lineage-loss check trips ResetRequired. The stale op-log
    // head above is retained as part of the crafted advertisement.
    let crafted_resp_vv = {
        let mut craft = agaric_engine::loro::engine::LoroEngine::with_peer_id("FEAT6_RESP")
            .expect("craft engine");
        for i in 0..5_i64 {
            craft
                .apply_create_block(&format!("01HZFEAT6CRAFT{i:012}"), "content", "x", None, i)
                .expect("craft op");
        }
        craft.version_vector()
    };
    send_sync_message(
        &mut client.send,
        &SyncMessage::HeadExchange {
            heads: vec![init_self_head, stale_resp_head],
            loro_vvs: vec![crate::sync_protocol::types::SpaceVersionVector {
                space_id: resp_space.clone(),
                vv: crafted_resp_vv,
            }],
            engine_format_version: agaric_engine::loro::engine::ENGINE_FORMAT_VERSION,
            op_log_replication: false,
            op_log_batch_chunked: false,
            pairing_proof: None,
            device_name: None,
            sender_device_id: None,
        },
    )
    .await
    .unwrap();

    // Responder must reply with ResetRequired.
    let reset = recv_sync_message(&mut client.recv).await.unwrap();
    match reset {
        SyncMessage::ResetRequired { .. } => {}
        other => panic!("expected ResetRequired, got {other:?}"),
    }

    // Now emulate what `run_sync_session` does after seeing ResetRequired: run
    // the initiator-side catch-up helper. We use the public helper directly so
    // the test does not depend on the mDNS / daemon scaffolding; the wiring in
    // `run_sync_session` is covered by the shorter sub-flow tests in the
    // snapshot_transfer module.
    // The responder now streams a Loro snapshot (engine truth); the
    // initiator MERGES it into its own engine and reprojects SQL. Thread the
    // initiator's live registry so `apply_remote` has an engine to merge into.
    let init_state = init_mat.loro_state();
    crate::sync_daemon::snapshot_transfer::try_receive_snapshot_catchup(
        &mut client.recv,
        &AtomicBool::new(false),
        &init_pool,
        &init_mat,
        &init_sink,
        "FEAT6_RESP",
        None,
        Some(crate::sync_daemon::snapshot_transfer::EngineReloadCtx {
            registry: &init_state.registry,
            device_id: "FEAT6_INIT",
            paired_peer: false,
        }),
    )
    .await
    .expect("catch-up must succeed end-to-end");

    // Let the server task finish cleanly.
    let _ = tokio::time::timeout(std::time::Duration::from_secs(5), server_task).await;

    init_mat.flush_background().await.unwrap();

    // ── Verify: initiator now has the snapshot's blocks ───────────────
    // The snapshot covers the responder's seeded op only (nothing
    // is hand-mirrored into the responder's op_log for FEAT6_INIT),
    // so the initiator's `blocks` table holds exactly that row
    // post-apply.
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blocks")
        .fetch_one(&init_pool)
        .await
        .unwrap();
    assert_eq!(
        count, 1,
        "initiator must have the responder's snapshot block"
    );

    let content: String = sqlx::query_scalar("SELECT content FROM blocks WHERE id = 'FEAT6BLK001'")
        .fetch_one(&init_pool)
        .await
        .unwrap();
    assert_eq!(
        content, "compacted-state content",
        "FEAT6BLK001 content must match the responder's pre-compaction state"
    );

    // peer_refs bookkeeping was updated on the initiator side.
    let peer = peer_refs::get_peer_ref(&init_pool, "FEAT6_RESP")
        .await
        .unwrap()
        .expect("peer_refs row must exist after snapshot catch-up");
    assert!(
        peer.synced_at.is_some(),
        "synced_at must be populated after catch-up (this catch-up is a pull)"
    );
    // The Loro-snapshot catch-up is a MERGE, not a reset — the
    // reset_count must NOT be bumped (that is a legacy-CBOR-only concern).
    assert_eq!(
        peer.reset_count, 0,
        "#2503: a Loro-snapshot merge catch-up must NOT bump reset_count"
    );

    // The initiator's engine merged the responder's snapshot — the
    // block is present in the live engine, not just SQL.
    {
        let space = agaric_engine::loro::doc_key::DocKey::from_stored("01HZFEAT6SPACEXXXXXXXXXXXX");
        let mut g = init_state.registry.for_doc(&space, "FEAT6_INIT").unwrap();
        assert!(
            g.engine_mut().read_block("FEAT6BLK001").unwrap().is_some(),
            "#2503: merged responder block must be present in the initiator engine"
        );
    }

    resp_mat.shutdown();
    init_mat.shutdown();
}

/// The responder that has nothing to offer must stay
/// silent, and the initiator must record the empty catch-up as a pull.
///
/// `end_to_end_compact_then_snapshot_catchup` above is the same flow with
/// a responder that CAN export; this is the shape users hit. Device B
/// lost its own-authored ops, so A's advertised version vector claims ops B's
/// engine cannot produce, B answers `ResetRequired` — and B's engine registry
/// is empty, so the catch-up it then offers carries nothing.
///
/// One failure per side:
///
///   * B's user would see "Sync failed: local engine missing own-authored ops
///     claimed by remote" on every session if the arm that DECIDES a
///     `ResetRequired` emitted `SyncEvent::Error`; emitted straight from the
///     state machine it would also bypass
///     `SyncScheduler::record_failure_and_take_report`'s repeat suppression.
///   * If A did not stamp `peer_refs.synced_at` on the empty path,
///     `peers_due_for_resync` — which reads that column alone — would find B due
///     forever and A would redial every `RESYNC_TICK` while `clear_peer_backoff`
///     kept clearing the backoff.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn empty_responder_reset_is_progress_and_stamps_synced_at_4960() {
    const INIT_DEV: &str = "R4960_INIT";
    const RESP_DEV: &str = "R4960_RESP";

    // ── Responder: paired, but its engine registry is empty ───────────
    // No `engine_apply` here, unlike feat6: an empty registry is what makes
    // the catch-up terminate with `SyncComplete` and nothing merged.
    let (resp_pool, _resp_dir) = test_pool().await;
    let resp_mat = Materializer::new(resp_pool.clone());
    let resp_scheduler = Arc::new(SyncScheduler::new());
    let resp_recorder = Arc::new(RecordingEventSink::new());
    let resp_sink: Arc<dyn SyncEventSink> = resp_recorder.clone();
    peer_refs::upsert_peer_ref(&resp_pool, INIT_DEV)
        .await
        .unwrap();

    // ── Initiator: empty DB, knows the responder ─────────────────────
    let (init_pool, _init_dir) = test_pool().await;
    let init_mat = Materializer::new(init_pool.clone());
    let init_sink: Arc<dyn SyncEventSink> = Arc::new(RecordingEventSink::new());
    peer_refs::upsert_peer_ref(&init_pool, RESP_DEV)
        .await
        .unwrap();
    assert!(
        peer_refs::get_peer_ref(&init_pool, RESP_DEV)
            .await
            .unwrap()
            .expect("fixture: the initiator's row for the responder exists")
            .synced_at
            .is_none(),
        "fixture: the initiator has never pulled from this peer, or the stamp \
         assertion below cannot tell a fresh write from a pre-existing one"
    );

    let harness = ServiceHarness::new().await;
    peer_refs::bind_endpoint_id(&resp_pool, INIT_DEV, &client_key(&harness))
        .await
        .unwrap();
    let server_task = spawn_responder(
        &harness,
        resp_pool.clone(),
        RESP_DEV,
        resp_mat.clone(),
        resp_scheduler.clone(),
        resp_sink.clone(),
        Arc::new(AtomicBool::new(false)),
    );
    let mut client = harness.dial().await;

    // The own-lineage-loss claim: a version vector carrying five ops authored
    // under the RESPONDER's own peer id, for a space its (empty) registry holds
    // no local vv for. That is `check_reset_required`'s missing-local-space
    // case, and it is what B's restored-from-an-older-backup engine looks like.
    let space = agaric_engine::loro::doc_key::DocKey::from_stored("01HZ4960SPACEXXXXXXXXXXXXX");
    let crafted_resp_vv = {
        let mut craft =
            agaric_engine::loro::engine::LoroEngine::with_peer_id(RESP_DEV).expect("craft engine");
        for i in 0..5_i64 {
            craft
                .apply_create_block(&format!("01HZ4960CRAFT{i:013}"), "content", "x", None, i)
                .expect("craft op");
        }
        craft.version_vector()
    };
    send_sync_message(
        &mut client.send,
        &SyncMessage::HeadExchange {
            heads: vec![DeviceHead {
                device_id: INIT_DEV.into(),
                seq: 0,
                hash: String::new(),
            }],
            loro_vvs: vec![crate::sync_protocol::types::SpaceVersionVector {
                space_id: space.clone(),
                vv: crafted_resp_vv,
            }],
            engine_format_version: agaric_engine::loro::engine::ENGINE_FORMAT_VERSION,
            op_log_replication: false,
            op_log_batch_chunked: false,
            pairing_proof: None,
            device_name: None,
            sender_device_id: None,
        },
    )
    .await
    .unwrap();

    match recv_sync_message(&mut client.recv).await.unwrap() {
        SyncMessage::ResetRequired { reason } => assert!(
            reason.contains("own-authored"),
            "the wire reply must still carry the responder's diagnostic, got {reason:?}"
        ),
        other => panic!("expected ResetRequired, got {other:?}"),
    }

    let init_state = init_mat.loro_state();
    crate::sync_daemon::snapshot_transfer::try_receive_snapshot_catchup(
        &mut client.recv,
        &AtomicBool::new(false),
        &init_pool,
        &init_mat,
        &init_sink,
        RESP_DEV,
        None,
        Some(crate::sync_daemon::snapshot_transfer::EngineReloadCtx {
            registry: &init_state.registry,
            device_id: INIT_DEV,
            paired_peer: false,
        }),
    )
    .await
    .expect("an empty catch-up is not a sync failure");

    let _ = tokio::time::timeout(std::time::Duration::from_secs(5), server_task).await;

    // ── The responder's user is not told its sync failed ─────────────
    let resp_events = resp_recorder.events();
    let resp_errors: Vec<&SyncEvent> = resp_events
        .iter()
        .filter(|e| matches!(e, SyncEvent::Error { .. }))
        .collect();
    assert!(
        resp_errors.is_empty(),
        "#4960: the side that DECIDES the reset must not toast its own user — \
         the catch-up it hands off to is what settles the session, got {resp_errors:?}"
    );
    assert!(
        resp_events
            .iter()
            .any(|e| matches!(e, SyncEvent::Progress { state, .. } if state == "reset_required")),
        "#4960: …and must still report the side-exit as progress, or the UI keeps \
         the state it last saw, got {resp_events:?}"
    );

    // ── The initiator stops redialling ───────────────────────────────
    let peer = peer_refs::get_peer_ref(&init_pool, RESP_DEV)
        .await
        .unwrap()
        .expect("the responder's row must survive the catch-up");
    assert!(
        peer.synced_at.is_some(),
        "#4960: an empty catch-up is still a completed pull — `peers_due_for_resync` \
         reads `synced_at` alone, so leaving it NULL keeps this peer permanently due"
    );
    assert_eq!(
        peer.reset_count, 0,
        "#2503: nothing was reset, so `reset_count` must not move"
    );

    resp_mat.shutdown();
    init_mat.shutdown();
}

// ======================================================================
// Two devices with local edits must converge via normal sessions
// ======================================================================

/// Serde round-trip a message through its JSON wire encoding — exactly
/// what `SyncConnection::send_json` / `recv_json` do on the real
/// transport.
fn wire_roundtrip_602(msg: &SyncMessage) -> SyncMessage {
    let json = serde_json::to_string(msg).expect("serialize SyncMessage");
    serde_json::from_str(&json).expect("deserialize SyncMessage")
}

/// Drive one full initiator↔responder session at the protocol layer,
/// mirroring the message loops of `run_sync_session` (initiator) and
/// `handle_incoming_sync` (responder): each side feeds incoming
/// messages to `handle_message`, forwards the reply, and drains
/// `next_message` — until neither side has anything left to deliver.
async fn pump_full_session_602(
    initiator: &mut crate::sync_protocol::SyncOrchestrator,
    responder: &mut crate::sync_protocol::SyncOrchestrator,
) {
    use std::collections::VecDeque;
    let first = initiator.start().await.expect("initiator start");
    let mut to_responder: VecDeque<SyncMessage> = VecDeque::from([wire_roundtrip_602(&first)]);
    let mut to_initiator: VecDeque<SyncMessage> = VecDeque::new();
    loop {
        let mut progressed = false;
        while let Some(msg) = to_responder.pop_front() {
            progressed = true;
            if let Some(resp) = responder
                .handle_message(msg)
                .await
                .expect("responder handle_message")
            {
                to_initiator.push_back(wire_roundtrip_602(&resp));
            }
            while let Some(m) = responder.next_message() {
                to_initiator.push_back(wire_roundtrip_602(&m));
            }
        }
        while let Some(msg) = to_initiator.pop_front() {
            progressed = true;
            if let Some(resp) = initiator
                .handle_message(msg)
                .await
                .expect("initiator handle_message")
            {
                to_responder.push_back(wire_roundtrip_602(&resp));
            }
            while let Some(m) = initiator.next_message() {
                to_responder.push_back(wire_roundtrip_602(&m));
            }
        }
        if !progressed {
            break;
        }
    }
}

/// Make ONE local edit on a device through the real local-edit
/// pipeline: op_log append (`append_local_op_at`, the only legitimate
/// op_log writer) → materializer SQL projection (`dispatch_op`) →
/// engine dispatch (`merge::engine_apply` — the same dispatcher the
/// production in-tx via-loro apply mirrors, invoked here against
/// THIS device's registry because the process-global `OnceLock`
/// registry cannot represent two devices in one test process).
///
/// Crucially this seeds ONLY the device's own state — nothing is ever
/// hand-written into the PEER's op_log (no real flow does).
// Surfaced once clippy began linting test targets (`--all-targets`).
// This is a test fixture that mirrors the local-edit pipeline's full
// parameter set (pool, materializer, engine state, device, space, block,
// content, timestamp); bundling them into a struct would obscure the
// call sites more than it helps. Allow the arg count for the helper.
#[allow(clippy::too_many_arguments)]
async fn make_local_edit_602(
    pool: &SqlitePool,
    mat: &Materializer,
    state: &agaric_engine::loro::shared::LoroState,
    device_id: &str,
    space: &agaric_engine::loro::doc_key::DocKey,
    block_id: &str,
    content: &str,
    ts: i64,
) {
    use agaric_store::op::{CreateBlockPayload, OpPayload};
    let payload = OpPayload::CreateBlock(CreateBlockPayload {
        block_id: agaric_core::ulid::BlockId::from_trusted(block_id),
        block_type: "content".into(),
        parent_id: None,
        position: Some(1),
        index: None,
        content: content.into(),
    });
    let record = agaric_store::op_log::append_local_op_at(pool, device_id, payload.clone(), ts)
        .await
        .expect("append_local_op_at");
    mat.dispatch_op(&record).await.expect("dispatch_op");
    mat.flush_foreground().await.expect("flush_foreground");
    agaric_engine::merge::engine_apply(
        &format!("{device_id}/{}", record.seq),
        &payload,
        device_id,
        space,
        &record.created_at.to_string(),
        state,
    );
}

/// Apply an ARBITRARY local op through the SAME real local-edit
/// pipeline as `make_local_edit_602` (op_log append → materializer SQL
/// projection → engine dispatch against THIS device's registry). Lets the
/// real-loopback convergence test seed richer divergent state (tags, typed
/// properties, soft-deletes) than a single `CreateBlock`, so the
/// convergence assertions cover more than plain block content.
async fn apply_local_op_602(
    pool: &SqlitePool,
    mat: &Materializer,
    state: &agaric_engine::loro::shared::LoroState,
    device_id: &str,
    space: &agaric_engine::loro::doc_key::DocKey,
    payload: agaric_store::op::OpPayload,
    ts: i64,
) {
    let record = agaric_store::op_log::append_local_op_at(pool, device_id, payload.clone(), ts)
        .await
        .expect("append_local_op_at");
    mat.dispatch_op(&record).await.expect("dispatch_op");
    mat.flush_foreground().await.expect("flush_foreground");
    agaric_engine::merge::engine_apply(
        &format!("{device_id}/{}", record.seq),
        &payload,
        device_id,
        space,
        &record.created_at.to_string(),
        state,
    );
}

/// Two devices that have BOTH made local edits must still be able to sync.
///
/// Inbound sync lands remote state via the Loro engine + SQL
/// projection + write-ahead inbox, never as applied op_log rows (a
/// foreign record is stored only as an `is_replicated = 1` audit row). A reset
/// check that resolved EVERY head the remote advertised against the LOCAL
/// op_log would answer `NotFound` → `ResetRequired` the moment the initiator
/// advertised any own-device op — every session, both directions, with no
/// path to convergence.
///
/// This test runs two devices (distinct device_ids, DBs, and Loro
/// registries — the two-registry test seam) that each appended ONE local op
/// through the real local-edit pipeline, drives one full sync session
/// in each direction over the JSON wire encoding, and asserts:
///   1. every session completes — no `ResetRequired` (the op-log-seq reset
///      failure signature) and no `Failed`,
///   2. both SQL DBs hold both blocks,
///   3. both Loro engines converge to the same version vector.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn issue602_two_edited_devices_converge_without_reset_required() {
    use crate::sync_protocol::{SyncOrchestrator, SyncState};

    const DEV_A: &str = "DEV602A";
    const DEV_B: &str = "DEV602B";
    const BLOCK_A: &str = "01HZ602BLKAXXXXXXXXXXXXXXX";
    const BLOCK_B: &str = "01HZ602BLKBXXXXXXXXXXXXXXX";
    let space = agaric_engine::loro::doc_key::DocKey::from_stored("01HZ602SPACEXXXXXXXXXXXXXX");

    let (pool_a, _dir_a) = test_pool().await;
    let (pool_b, _dir_b) = test_pool().await;
    let mat_a = Materializer::new(pool_a.clone());
    let mat_b = Materializer::new(pool_b.clone());

    // two-registry test seam: one Loro registry per device. Each `Materializer`
    // owns its own `Arc<LoroState>` (an explicitly threaded value,
    // not a process global), so cloning the `Arc` keeps the two devices'
    // engine state independent.
    let state_a = std::sync::Arc::clone(mat_a.loro_state());
    let state_b = std::sync::Arc::clone(mat_b.loro_state());

    // The devices are mutually paired.
    peer_refs::upsert_peer_ref(&pool_a, DEV_B).await.unwrap();
    peer_refs::upsert_peer_ref(&pool_b, DEV_A).await.unwrap();

    // Each device makes one local edit of its own.
    make_local_edit_602(
        &pool_a,
        &mat_a,
        &state_a,
        DEV_A,
        &space,
        BLOCK_A,
        "edit from device A",
        1_736_942_400_000,
    )
    .await;
    make_local_edit_602(
        &pool_b,
        &mat_b,
        &state_b,
        DEV_B,
        &space,
        BLOCK_B,
        "edit from device B",
        1_736_942_401_000,
    )
    .await;

    // ── Session 1: A initiates, B responds (B's state flows to A) ────
    let mut init_a = SyncOrchestrator::new(
        pool_a.clone(),
        DEV_A.into(),
        std::sync::Arc::new(mat_a.clone()),
    )
    .with_expected_remote_id(DEV_B.into());
    let mut resp_b = SyncOrchestrator::new(
        pool_b.clone(),
        DEV_B.into(),
        std::sync::Arc::new(mat_b.clone()),
    )
    .with_expected_remote_id(DEV_A.into());
    pump_full_session_602(&mut init_a, &mut resp_b).await;

    assert_eq!(
        resp_b.session().state,
        SyncState::Complete,
        "#602: responder B must complete the session for an initiator \
         that advertised its own op_log head — ResetRequired here means \
         check_reset_required resolved the remote's own-device head \
         against the LOCAL op_log, which never contains remote ops \
         post-#490-M1"
    );
    assert_eq!(
        init_a.session().state,
        SyncState::Complete,
        "#602: initiator A must complete session 1 (got a terminal \
         non-Complete state — see responder assertion)"
    );

    // ── Session 2: B initiates, A responds (A's state flows to B) ────
    let mut init_b = SyncOrchestrator::new(
        pool_b.clone(),
        DEV_B.into(),
        std::sync::Arc::new(mat_b.clone()),
    )
    .with_expected_remote_id(DEV_A.into());
    let mut resp_a = SyncOrchestrator::new(
        pool_a.clone(),
        DEV_A.into(),
        std::sync::Arc::new(mat_a.clone()),
    )
    .with_expected_remote_id(DEV_B.into());
    pump_full_session_602(&mut init_b, &mut resp_a).await;

    assert_eq!(
        resp_a.session().state,
        SyncState::Complete,
        "#602: responder A must complete session 2 (reverse direction)"
    );
    assert_eq!(
        init_b.session().state,
        SyncState::Complete,
        "#602: initiator B must complete session 2 (reverse direction)"
    );

    // ── Convergence: both SQL DBs hold both blocks ────────────────────
    for (label, pool) in [("A", &pool_a), ("B", &pool_b)] {
        for (block_id, content) in [
            (BLOCK_A, "edit from device A"),
            (BLOCK_B, "edit from device B"),
        ] {
            let row: Option<String> = sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
                .bind(block_id)
                .fetch_optional(pool)
                .await
                .unwrap();
            assert_eq!(
                row.as_deref(),
                Some(content),
                "device {label}'s DB must hold block {block_id} after both sessions"
            );
        }
    }

    // ── Convergence: both engines reached the same version vector ────
    let vv_a = {
        let mut g = state_a.registry.for_doc(&space, DEV_A).expect("space A");
        g.engine_mut().version_vector()
    };
    let vv_b = {
        let mut g = state_b.registry.for_doc(&space, DEV_B).expect("space B");
        g.engine_mut().version_vector()
    };
    let decoded_a = loro::VersionVector::decode(&vv_a).expect("decode vv A");
    let decoded_b = loro::VersionVector::decode(&vv_b).expect("decode vv B");
    assert_eq!(
        decoded_a, decoded_b,
        "both engines must converge to the same Loro version vector"
    );

    mat_a.flush_background().await.unwrap();
    mat_b.flush_background().await.unwrap();
    mat_a.shutdown();
    mat_b.shutdown();
}

// ======================================================================
// A sync session marks only the spaces its imports changed
// ======================================================================

const DEV_A_6525: &str = "DEV6525A";
const DEV_B_6525: &str = "DEV6525B";
const SPACES_6525: [&str; 2] = ["01HZ6525SPACE1XXXXXXXXXXXX", "01HZ6525SPACE2XXXXXXXXXXXX"];

/// Two paired devices that both hold B's blocks in both [`SPACES_6525`],
/// every engine saved: nothing is dirty.
struct ConvergedPair6525 {
    pool_a: SqlitePool,
    mat_a: Materializer,
    pool_b: SqlitePool,
    mat_b: Materializer,
    _dirs: (TempDir, TempDir),
}

impl ConvergedPair6525 {
    async fn new() -> Self {
        let (pool_a, dir_a) = test_pool().await;
        let (pool_b, dir_b) = test_pool().await;
        let mat_a = Materializer::new(pool_a.clone());
        let mat_b = Materializer::new(pool_b.clone());
        peer_refs::upsert_peer_ref(&pool_a, DEV_B_6525)
            .await
            .unwrap();
        peer_refs::upsert_peer_ref(&pool_b, DEV_A_6525)
            .await
            .unwrap();
        let pair = Self {
            pool_a,
            mat_a,
            pool_b,
            mat_b,
            _dirs: (dir_a, dir_b),
        };
        for (n, space) in SPACES_6525.iter().enumerate() {
            pair.edit_on_b(space, &format!("01HZ6525B{n}XXXXXXXXXXXXXXXX"), "seed")
                .await;
        }
        pair.pull().await;
        for (pool, mat) in [(&pair.pool_a, &pair.mat_a), (&pair.pool_b, &pair.mat_b)] {
            mat.flush_background().await.unwrap();
            agaric_engine::loro::snapshot::save_all_engines(pool, &mat.loro_state().registry).await;
            assert_eq!(mat.loro_state().registry.dirty_count(), 0, "saved");
        }
        pair
    }

    /// Device B creates `block` in `space` through the local-edit pipeline.
    async fn edit_on_b(&self, space: &str, block: &str, content: &str) {
        make_local_edit_602(
            &self.pool_b,
            &self.mat_b,
            self.mat_b.loro_state(),
            DEV_B_6525,
            &agaric_engine::loro::doc_key::DocKey::from_stored(space),
            block,
            content,
            1_736_942_400_000,
        )
        .await;
    }

    /// One whole session: A pulls from B.
    async fn pull(&self) {
        let mut init = SyncOrchestrator::new(
            self.pool_a.clone(),
            DEV_A_6525.into(),
            Arc::new(self.mat_a.clone()),
        )
        .with_expected_remote_id(DEV_B_6525.into());
        let mut resp = SyncOrchestrator::new(
            self.pool_b.clone(),
            DEV_B_6525.into(),
            Arc::new(self.mat_b.clone()),
        )
        .with_expected_remote_id(DEV_A_6525.into());
        pump_full_session_602(&mut init, &mut resp).await;
        assert_eq!(
            init.session().state,
            crate::sync_protocol::SyncState::Complete,
            "the session completes"
        );
        self.mat_a.flush_background().await.unwrap();
        self.mat_b.flush_background().await.unwrap();
    }

    fn shutdown(&self) {
        self.mat_a.shutdown();
        self.mat_b.shutdown();
    }
}

/// A session between converged devices marks no space dirty on
/// either side, so the next snapshot pass writes nothing. Reddens if the
/// responder's export or the puller's import goes back to marking every
/// space it reads.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_session_that_changes_nothing_leaves_every_space_clean_6525() {
    let pair = ConvergedPair6525::new().await;

    pair.pull().await;

    for (side, pool, mat) in [
        ("puller", &pair.pool_a, &pair.mat_a),
        ("responder", &pair.pool_b, &pair.mat_b),
    ] {
        let registry = &mat.loro_state().registry;
        assert_eq!(registry.dirty_count(), 0, "the {side} has no dirty space");
        assert_eq!(
            agaric_engine::loro::snapshot::save_all_engines(pool, registry)
                .await
                .saved,
            0,
            "the {side}'s next snapshot pass writes nothing"
        );
    }
    pair.shutdown();
}

/// A session that brings one space's edit leaves exactly that space
/// dirty on the puller, and none on the responder.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_importing_session_leaves_exactly_the_imported_space_dirty_6525() {
    let pair = ConvergedPair6525::new().await;
    pair.edit_on_b(SPACES_6525[1], "01HZ6525NEWXXXXXXXXXXXXXXX", "new")
        .await;
    agaric_engine::loro::snapshot::save_all_engines(
        &pair.pool_b,
        &pair.mat_b.loro_state().registry,
    )
    .await;

    pair.pull().await;

    let dirty: Vec<agaric_engine::loro::doc_key::DocKey> = pair
        .mat_a
        .loro_state()
        .registry
        .snapshot_dirty_engines()
        .into_iter()
        .map(|(space, _, _)| space)
        .collect();
    assert_eq!(
        dirty,
        vec![agaric_engine::loro::doc_key::DocKey::from_stored(
            SPACES_6525[1]
        )],
        "the puller's only dirty space is the one the session imported into"
    );
    assert_eq!(
        pair.mat_b.loro_state().registry.dirty_count(),
        0,
        "the responder only read"
    );
    pair.shutdown();
}

// ======================================================================
// Multi-space delta sync must not fail on the second LoroSync
// ======================================================================

/// a responder streamingLoroSync for TWO registered
/// spaces (the normal case in production: every vault seeds a "Personal"
/// and a "Work" space) must not fail the puller's session.
///
/// `head_exchange_outgoing_loro` streams one `LoroSync` per registered
/// space, marking only the LAST one `is_last: true`. On the puller side,
/// `handle_message`'s `LoroSync` arm sets `self.state =
/// SyncState::ApplyingOps` before importing, and — critically — only
/// restores `StreamingOps` on the FINAL (`is_last: true`) message; a
/// non-final message hits `if !is_last { return Ok(None) }` and leaves
/// the puller parked in `ApplyingOps`. The state-validation match only
/// accepts `LoroSync` in `StreamingOps | ExchangingHeads`, so the second
/// `LoroSync` (for the second space) is rejected by the wildcard arm
/// with "LoroSync received before HeadExchange" and the session fails —
/// even though the puller never actually saw a HeadExchange-ordering
/// violation.
///
/// This test seeds a responder (device B) with local edits in TWO
/// distinct, dirty/registered Loro spaces (mirroring the production
/// Personal + Work default vaults), drives one full session with device
/// A as the initiator/puller, and asserts both spaces' blocks converge
/// on the puller and BOTH sides reach `SyncState::Complete` — i.e. no
/// `Failed` from the second `LoroSync` in the stream.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn issue2536_multi_space_delta_sync_completes() {
    use crate::sync_protocol::{SyncOrchestrator, SyncState};

    const DEV_A: &str = "DEV2536A";
    const DEV_B: &str = "DEV2536B";
    const BLOCK_PERSONAL: &str = "01HZ2536BLKPERSONALXXXXXXX";
    const BLOCK_WORK: &str = "01HZ2536BLKWORKXXXXXXXXXXX";
    let space_personal =
        agaric_engine::loro::doc_key::DocKey::from_stored("01HZ2536SPACEPERSONALXXXXX");
    let space_work =
        agaric_engine::loro::doc_key::DocKey::from_stored("01HZ2536SPACEWORKXXXXXXXXX");

    let (pool_a, _dir_a) = test_pool().await;
    let (pool_b, _dir_b) = test_pool().await;
    let mat_a = Materializer::new(pool_a.clone());
    let mat_b = Materializer::new(pool_b.clone());

    let state_a = std::sync::Arc::clone(mat_a.loro_state());
    let state_b = std::sync::Arc::clone(mat_b.loro_state());

    peer_refs::upsert_peer_ref(&pool_a, DEV_B).await.unwrap();
    peer_refs::upsert_peer_ref(&pool_b, DEV_A).await.unwrap();

    // The responder (B) has touched/dirty edits in TWO distinct spaces —
    // this is what forces `head_exchange_outgoing_loro` to stream two
    // `LoroSync` messages (one per space), with only the second marked
    // `is_last: true`.
    make_local_edit_602(
        &pool_b,
        &mat_b,
        &state_b,
        DEV_B,
        &space_personal,
        BLOCK_PERSONAL,
        "personal space content",
        1_752_000_000_000,
    )
    .await;
    make_local_edit_602(
        &pool_b,
        &mat_b,
        &state_b,
        DEV_B,
        &space_work,
        BLOCK_WORK,
        "work space content",
        1_752_000_001_000,
    )
    .await;
    assert_eq!(
        state_b.registry.dirty_count(),
        2,
        "responder must have two dirty/registered spaces going into the session"
    );

    // ── A initiates, B responds — B streams both spaces to A ─────────
    let mut init_a = SyncOrchestrator::new(
        pool_a.clone(),
        DEV_A.into(),
        std::sync::Arc::new(mat_a.clone()),
    )
    .with_expected_remote_id(DEV_B.into());
    let mut resp_b = SyncOrchestrator::new(
        pool_b.clone(),
        DEV_B.into(),
        std::sync::Arc::new(mat_b.clone()),
    )
    .with_expected_remote_id(DEV_A.into());
    pump_full_session_602(&mut init_a, &mut resp_b).await;

    assert_eq!(
        init_a.session().state,
        SyncState::Complete,
        "#2536: puller (initiator A) must reach Complete after receiving \
         LoroSync for BOTH spaces — a Failed state here reproduces the \
         'LoroSync received before HeadExchange' bug on the second \
         space's message"
    );
    assert_eq!(
        resp_b.session().state,
        SyncState::Complete,
        "#2536: responder B (the streamer) must also reach Complete"
    );

    mat_a.flush_background().await.unwrap();

    // ── Convergence: puller's DB holds BOTH spaces' blocks ────────────
    for (block_id, content) in [
        (BLOCK_PERSONAL, "personal space content"),
        (BLOCK_WORK, "work space content"),
    ] {
        let row: Option<String> = sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
            .bind(block_id)
            .fetch_optional(&pool_a)
            .await
            .unwrap();
        assert_eq!(
            row.as_deref(),
            Some(content),
            "puller's DB must hold block {block_id} after multi-space sync"
        );
    }

    // ── Convergence: puller's engines match the responder's per-space ──
    for (label, space, block_id) in [
        ("personal", &space_personal, BLOCK_PERSONAL),
        ("work", &space_work, BLOCK_WORK),
    ] {
        let mut g = state_a
            .registry
            .for_doc(space, DEV_A)
            .expect("puller space");
        let block = g
            .engine_mut()
            .read_block(block_id)
            .unwrap()
            .unwrap_or_else(|| panic!("puller engine must have {label} space's block"));
        let _ = block;
    }

    mat_a.shutdown();
    mat_b.shutdown();
}

/// Pin the INTERMEDIATE puller
/// state between the two streamed `LoroSync` messages, not just the
/// terminal `Complete`.
///
/// The end-to-end `issue2536_multi_space_delta_sync_completes` test only
/// pins the `self.state = StreamingOps` half of the fix: the daemon's
/// state-validation match reads `self.state`, so reverting only that line
/// makes the second `LoroSync` fail validation and the pump panics. But
/// the fix also restores `self.session.state`, and NOTHING in the
/// end-to-end test observes `session().state` mid-stream — reverting only
/// the `self.session.state` line still passes that test.
///
/// This test drives the initiator's `handle_message` MANUALLY (no pump)
/// and, after delivering the first non-final `LoroSync`, asserts
/// `init_a.session().state == StreamingOps`. That directly pins the
/// `self.session.state = StreamingOps` line: without it the puller would
/// be observably parked in `ApplyingOps` between messages. It then feeds
/// the final `LoroSync` and asserts the terminal `Complete`, and confirms
/// no intermediate handle_message errored.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn issue2536_puller_rests_in_streaming_ops_between_loro_messages() {
    use crate::sync_protocol::{SyncMessage, SyncOrchestrator, SyncState};

    const DEV_A: &str = "DEV2536IA";
    const DEV_B: &str = "DEV2536IB";
    const BLOCK_PERSONAL: &str = "01HZ2536IBLKPERSONALXXXXXX";
    const BLOCK_WORK: &str = "01HZ2536IBLKWORKXXXXXXXXXX";
    let space_personal =
        agaric_engine::loro::doc_key::DocKey::from_stored("01HZ2536ISPACEPERSONALXXXX");
    let space_work =
        agaric_engine::loro::doc_key::DocKey::from_stored("01HZ2536ISPACEWORKXXXXXXXX");

    let (pool_a, _dir_a) = test_pool().await;
    let (pool_b, _dir_b) = test_pool().await;
    let mat_a = Materializer::new(pool_a.clone());
    let mat_b = Materializer::new(pool_b.clone());

    let state_b = std::sync::Arc::clone(mat_b.loro_state());

    peer_refs::upsert_peer_ref(&pool_a, DEV_B).await.unwrap();
    peer_refs::upsert_peer_ref(&pool_b, DEV_A).await.unwrap();

    make_local_edit_602(
        &pool_b,
        &mat_b,
        &state_b,
        DEV_B,
        &space_personal,
        BLOCK_PERSONAL,
        "personal space content",
        1_752_000_000_000,
    )
    .await;
    make_local_edit_602(
        &pool_b,
        &mat_b,
        &state_b,
        DEV_B,
        &space_work,
        BLOCK_WORK,
        "work space content",
        1_752_000_001_000,
    )
    .await;
    assert_eq!(state_b.registry.dirty_count(), 2, "two dirty spaces seeded");

    let mut init_a = SyncOrchestrator::new(
        pool_a.clone(),
        DEV_A.into(),
        std::sync::Arc::new(mat_a.clone()),
    )
    .with_expected_remote_id(DEV_B.into());
    let mut resp_b = SyncOrchestrator::new(
        pool_b.clone(),
        DEV_B.into(),
        std::sync::Arc::new(mat_b.clone()),
    )
    .with_expected_remote_id(DEV_A.into());

    // A -> B: HeadExchange.
    let head = init_a.start().await.expect("initiator start");

    // B handles HeadExchange, streams its two LoroSync messages.
    let first_loro = resp_b
        .handle_message(wire_roundtrip_602(&head))
        .await
        .expect("responder handles HeadExchange")
        .expect("responder replies with first LoroSync");
    let mut streamed: Vec<SyncMessage> = vec![first_loro];
    while let Some(m) = resp_b.next_message() {
        streamed.push(m);
    }
    // B authored two ops that A lacks and A advertises
    // op_log_replication, so B now streams two LoroSync (one per dirty space)
    // PLUS an OpLogBatch audit tail. The two LoroSync are therefore both
    // non-final; the OpLogBatch carries the single `is_last`.
    assert_eq!(
        streamed.len(),
        3,
        "responder streams two LoroSync (one per dirty space) + one OpLogBatch tail (#2481)"
    );
    for (i, m) in streamed.iter().take(2).enumerate() {
        match m {
            SyncMessage::LoroSync { is_last, .. } => assert!(
                !is_last,
                "LoroSync #{i} must be non-final — the OpLogBatch tail carries is_last"
            ),
            other => panic!("expected LoroSync at {i}, got {other:?}"),
        }
    }
    match &streamed[2] {
        SyncMessage::OpLogBatch { is_last, records } => {
            assert!(is_last, "the OpLogBatch tail is the final streamed message");
            assert!(
                !records.is_empty(),
                "B replicates its two authored ops as audit records"
            );
        }
        other => panic!("expected an OpLogBatch tail, got {other:?}"),
    }

    // A handles the two non-final LoroSync messages. Each returns Ok(None) and
    // parks in StreamingOps, NOT ApplyingOps.
    for m in streamed.iter().take(2) {
        let r = init_a
            .handle_message(wire_roundtrip_602(m))
            .await
            .expect("initiator handles a non-final LoroSync without error");
        assert!(r.is_none(), "non-final LoroSync yields no immediate reply");
        assert_eq!(
            init_a.session().state,
            SyncState::StreamingOps,
            "#2536: between stream messages the puller must rest in \
             StreamingOps (pins `self.session.state`); ApplyingOps here means \
             the `self.session.state` line was dropped"
        );
        assert!(
            !init_a.is_terminal(),
            "puller must not be terminal mid-stream"
        );
    }

    // A handles the FINAL message (the OpLogBatch tail) -> Complete + SyncComplete.
    let r_final = init_a
        .handle_message(wire_roundtrip_602(&streamed[2]))
        .await
        .expect("initiator handles the final OpLogBatch without error")
        .expect("the final message yields a SyncComplete reply");
    assert!(
        matches!(r_final, SyncMessage::SyncComplete { .. }),
        "the final message must reply SyncComplete, got {r_final:?}"
    );
    assert_eq!(
        init_a.session().state,
        SyncState::Complete,
        "#2536: puller must reach Complete after the final message"
    );

    mat_a.shutdown();
    mat_b.shutdown();
}

// ======================================================================
// Two-instance convergence over a REAL loopback QUIC socket
// ======================================================================

/// Drive ONE full sync session — initiator → responder — over a genuine
/// loopback QUIC connection.
///
/// This is the real-transport analog of the in-memory
/// `pump_full_session_602`. Where that helper hand-pumps two orchestrators
/// through an in-process `VecDeque` (no socket, no handshake, no framing), this
/// stands up a real `SyncService` and a real dialling endpoint, runs the
/// production responder (`handle_incoming_sync`, over an `InboundSession` the
/// service's own admission path produced) and the production initiator
/// (`run_sync_session`) against each other, and drives the initiator to
/// completion. Every message therefore rides the length-prefixed QUIC framing in
/// `transport::session`.
///
/// Both orchestrators carry a PER-DEVICE `LoroState` (the two-registry test
/// seam), which is required because one process-global registry cannot represent
/// two distinct devices in one test process.
///
/// # Why the key is bound here and not once per device
///
/// The old helper took one STABLE identity cert per device, because the
/// responder pinned its hash on first connection and a fresh cert per session
/// would have tripped "certificate hash mismatch" on the second. The equivalent
/// stable thing here would be a per-device `SecretKey` threaded into a
/// per-device endpoint, but `ServiceHarness` mints its own — so instead each
/// session binds the dialling key to the initiator's `peer_refs` row before it
/// dials. `bind_endpoint_id` is `ON CONFLICT(peer_id) DO UPDATE`, so re-binding
/// the same peer to a new key preserves its `last_hash` / `synced_at` /
/// `reset_count`, which is what these multi-session convergence tests depend on.
/// It refuses only the other direction — one key pointed at two peers — which
/// two freshly generated keys never hit.
///
/// Returns the initiator orchestrator's terminal `SyncState` so the caller can
/// assert it reached `Complete` (NOT `ResetRequired` — i.e. no snapshot fallback
/// was taken; this is an incremental-reachable session).
async fn run_one_real_loopback_session_2129(
    init_pool: &SqlitePool,
    init_mat: &Materializer,
    init_device: &str,
    resp_pool: &SqlitePool,
    resp_mat: &Materializer,
    resp_device: &str,
) -> crate::sync_protocol::SyncState {
    run_real_loopback_session_reporting_to(
        (init_pool, init_mat, init_device),
        (resp_pool, resp_mat, resp_device),
        Arc::new(RecordingEventSink::new()),
    )
    .await
}

/// [`run_one_real_loopback_session_2129`], with the initiator's events going
/// to `init_sink`.
async fn run_real_loopback_session_reporting_to(
    init: (&SqlitePool, &Materializer, &str),
    resp: (&SqlitePool, &Materializer, &str),
    init_sink: Arc<dyn SyncEventSink>,
) -> crate::sync_protocol::SyncState {
    run_real_loopback_session_with(init, resp, init_sink, Arc::new(SyncScheduler::new())).await
}

/// [`run_real_loopback_session_reporting_to`], with the responder asking
/// `resp_scheduler` for its sync rounds.
async fn run_real_loopback_session_with(
    (init_pool, init_mat, init_device): (&SqlitePool, &Materializer, &str),
    (resp_pool, resp_mat, resp_device): (&SqlitePool, &Materializer, &str),
    init_sink: Arc<dyn SyncEventSink>,
    resp_scheduler: Arc<SyncScheduler>,
) -> crate::sync_protocol::SyncState {
    use crate::sync_protocol::SyncOrchestrator;

    let timeout = std::time::Duration::from_secs(20);

    let harness = ServiceHarness::new().await;
    // The responder resolves its peer from the handshake-authenticated key, so
    // the initiator's key has to be bound to its device id before it dials.
    bind_client_as(resp_pool, init_device, &harness).await;

    let resp_handle = spawn_responder(
        &harness,
        resp_pool.clone(),
        resp_device,
        resp_mat.clone(),
        resp_scheduler,
        Arc::new(RecordingEventSink::new()),
        Arc::new(AtomicBool::new(false)),
    );

    // The initiator dials; its first `HeadExchange` is what completes the
    // responder's `establish`.
    let mut client = harness.dial().await;

    let mut init_orch = SyncOrchestrator::new(
        init_pool.clone(),
        init_device.into(),
        std::sync::Arc::new(init_mat.clone()),
    )
    .with_expected_remote_id(resp_device.into());
    let init_cancel = AtomicBool::new(false);

    let init_run_host: std::sync::Arc<dyn crate::apply_host::ApplyHost> =
        std::sync::Arc::new(init_mat.clone());
    let init_result = tokio::time::timeout(
        timeout,
        run_sync_session(
            &mut init_orch,
            &mut client.send,
            &mut client.recv,
            &client.conn,
            &init_cancel,
            init_pool,
            &init_run_host,
            &init_sink,
        ),
    )
    .await
    .expect("initiator session timed out");
    init_result.expect("initiator run_sync_session must not error");

    // Responder must finish cleanly (no panic / JoinError, no AppError).
    let resp_result = tokio::time::timeout(timeout, resp_handle)
        .await
        .expect("responder handler timed out")
        .expect("responder task panicked");
    resp_result.expect("responder handle_incoming_sync must not error");

    init_orch.session().state.clone()
}

/// One real session in which `puller` dials `server`. Returns how many sync
/// rounds serving it made `server` ask for: its pull-backs.
async fn pull_counting_pull_backs_6551(puller: &Device2141, server: &Device2141) -> u64 {
    let server_scheduler = Arc::new(SyncScheduler::new());
    let state = run_real_loopback_session_with(
        (&puller.pool, &puller.mat, &puller.id),
        (&server.pool, &server.mat, &server.id),
        Arc::new(RecordingEventSink::new()),
        Arc::clone(&server_scheduler),
    )
    .await;
    assert_eq!(state, crate::sync_protocol::SyncState::Complete);
    puller.mat.flush_background().await.unwrap();
    server_scheduler.change_count()
}

async fn holds_block_6551(device: &Device2141, block_id: &str) -> bool {
    sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM blocks WHERE id = ?)")
        .bind(block_id)
        .fetch_one(&device.pool)
        .await
        .unwrap()
}

const SPACE_6551: &str = "01HZ6551SPACEXXXXXXXXXXXXX";

/// Two paired devices, each holding the other's one block.
async fn converged_pair_6551() -> (Device2141, Device2141) {
    let space = agaric_engine::loro::doc_key::DocKey::from_stored(SPACE_6551);
    let mut devices = make_n_devices_2141(&["DEV6551A", "DEV6551B"]).await;
    for (n, dev) in devices.iter().enumerate() {
        let block = format!("01HZ6551SEED{n:0>14}");
        make_local_edit_602(
            &dev.pool,
            &dev.mat,
            &dev.state,
            &dev.id,
            &space,
            &block,
            "seed",
            1_736_942_400_000,
        )
        .await;
    }
    let b = devices.pop().unwrap();
    let a = devices.pop().unwrap();
    pull_counting_pull_backs_6551(&a, &b).await;
    pull_counting_pull_backs_6551(&b, &a).await;
    (a, b)
}

/// A session is a pull, so an edit on A reaches B in two sessions: A
/// dials and B learns A is ahead, then B pulls back and A learns nothing new.
/// Around it, a converged pair's sessions ask for no round at all, so the
/// periodic pulls of an idle pair stay the only sessions there are.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_edit_costs_one_pull_back_and_a_converged_pair_none_6551() {
    const EDIT: &str = "01HZ6551EDITXXXXXXXXXXXXXX";
    let space = agaric_engine::loro::doc_key::DocKey::from_stored(SPACE_6551);
    let (a, b) = converged_pair_6551().await;

    let idle_pull_backs = async || {
        let mut asked = 0;
        for _resync in 0..3 {
            asked += pull_counting_pull_backs_6551(&a, &b).await;
            asked += pull_counting_pull_backs_6551(&b, &a).await;
        }
        asked
    };
    assert_eq!(idle_pull_backs().await, 0, "converged before the edit");

    make_local_edit_602(
        &a.pool,
        &a.mat,
        &a.state,
        &a.id,
        &space,
        EDIT,
        "typed on A",
        1_736_942_500_000,
    )
    .await;

    assert_eq!(
        pull_counting_pull_backs_6551(&a, &b).await,
        1,
        "B served a device that holds an edit it lacks, so it pulls back"
    );
    assert!(
        !holds_block_6551(&b, EDIT).await,
        "serving brought nothing in"
    );
    assert_eq!(
        pull_counting_pull_backs_6551(&b, &a).await,
        0,
        "A served the device that just pulled everything it has"
    );
    assert!(
        holds_block_6551(&b, EDIT).await,
        "the pull-back brought the edit"
    );

    assert_eq!(idle_pull_backs().await, 0, "converged after the edit");

    a.flush_and_shutdown().await;
    b.flush_and_shutdown().await;
}

/// A gap a pull cannot close prompts one pull-back, not one per
/// session. A holds a block its export gate refuses to send (live in the
/// engine, deleted in SQL, with a quarantined inbound change that keeps the
/// export's repair off the space), so B stays behind however often it
/// pulls; B asks again only once A's advertisement has moved.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_gap_no_pull_can_close_is_pulled_for_once_6551() {
    const WITHHELD: &str = "01HZ6551WITHHELDXXXXXXXXXX";
    let space = agaric_engine::loro::doc_key::DocKey::from_stored(SPACE_6551);
    let (a, b) = converged_pair_6551().await;

    let withhold_a_block = async |block: &str| {
        a.state
            .registry
            .for_doc(&space, &a.id)
            .unwrap()
            .engine_mut()
            .apply_create_block(block, "content", "withheld", None, 9)
            .unwrap();
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position, deleted_at) \
             VALUES (?, 'content', 'withheld', NULL, 9, ?)",
        )
        .bind(block)
        .bind(agaric_store::db::now_ms())
        .execute(&a.pool)
        .await
        .unwrap();
    };
    // A change the engine already holds: the kind that keeps the repair off.
    let held: Vec<(String, i32)> =
        loro::VersionVector::decode(&a.state.registry.loro_vv(&space).unwrap())
            .unwrap()
            .iter()
            .map(|(peer, counter)| (peer.to_string(), *counter))
            .collect();
    sqlx::query(
        "INSERT INTO loro_sync_quarantine (inbox_id, space_id, bytes, declared_end_vv, \
         last_reason, unresolved_boots, first_seen_at_ms, quarantined_at_ms) \
         VALUES (1, ?, x'00', ?, 'projection failed', 5, 0, 0)",
    )
    .bind(space.as_str())
    .bind(serde_json::to_string(&held).unwrap())
    .execute(&a.pool)
    .await
    .unwrap();
    withhold_a_block(WITHHELD).await;

    assert_eq!(
        pull_counting_pull_backs_6551(&a, &b).await,
        1,
        "first shown"
    );
    assert_eq!(pull_counting_pull_backs_6551(&b, &a).await, 0);
    assert!(
        !holds_block_6551(&b, WITHHELD).await,
        "precondition: the pull-back could not close the gap"
    );
    for _resync in 0..3 {
        assert_eq!(
            pull_counting_pull_backs_6551(&a, &b).await,
            0,
            "the same advertisement, already pulled for"
        );
        assert_eq!(pull_counting_pull_backs_6551(&b, &a).await, 0);
    }

    withhold_a_block("01HZ6551WITHHELD2XXXXXXXXX").await;
    assert_eq!(
        pull_counting_pull_backs_6551(&a, &b).await,
        1,
        "A's advertisement moved"
    );

    a.flush_and_shutdown().await;
    b.flush_and_shutdown().await;
}

/// A running daemon for `device` that syncs only when its scheduler is asked:
/// backgrounded, so the periodic round never runs.
async fn start_daemon_6551(
    device: &Device2141,
    secret: &SecretKey,
    scheduler: &Arc<SyncScheduler>,
) -> SyncDaemon {
    let lifecycle = crate::foreground::LifecycleHooks::new();
    lifecycle.mark_backgrounded();
    SyncDaemon::start_with_lifecycle(SyncDaemonContext {
        pool: device.pool.clone(),
        device_id: device.id.clone(),
        materializer: std::sync::Arc::new(device.mat.clone()),
        scheduler: Arc::clone(scheduler),
        endpoint_secret: secret.clone(),
        event_sink: Arc::new(RecordingEventSink::new()),
        cancel: Arc::new(AtomicBool::new(false)),
        lifecycle,
        internet_relay: false,
    })
    .await
    .expect("the daemon starts")
}

/// Give `device` what it needs to dial `peer`'s running daemon with no mDNS
/// announcement: the bound key and a cached address.
async fn cache_route_to_6551(
    device: &Device2141,
    peer: &Device2141,
    peer_secret: &SecretKey,
    peer_scheduler: &SyncScheduler,
) {
    let advert = peer_scheduler
        .await_local_endpoint(BRANCH_DISPATCH_DEADLINE)
        .await
        .expect("the peer's daemon binds its endpoint");
    peer_refs::bind_endpoint_id(&device.pool, &peer.id, &peer_secret.public().to_string())
        .await
        .unwrap();
    peer_refs::update_last_address(&device.pool, &peer.id, &advert.addrs[0].to_string())
        .await
        .unwrap();
}

/// Through two running daemons: an edit on A, announced to A's
/// scheduler as a committed command announces it and by nothing else, reaches
/// B. A's round only shows B that A is ahead; the edit arrives by the pull B
/// starts once it has served that round.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_local_edit_reaches_the_other_running_device_6551() {
    const EDIT: &str = "01HZ6551DAEMONEDITXXXXXXXX";
    let space = agaric_engine::loro::doc_key::DocKey::from_stored(SPACE_6551);
    let (a, b) = converged_pair_6551().await;
    let (secret_a, secret_b) = (SecretKey::generate(), SecretKey::generate());
    let new_scheduler = || {
        let mut scheduler = SyncScheduler::with_intervals(
            std::time::Duration::from_millis(100),
            std::time::Duration::from_secs(60),
        );
        scheduler.local_edit_debounce = std::time::Duration::from_millis(200);
        Arc::new(scheduler)
    };
    let (scheduler_a, scheduler_b) = (new_scheduler(), new_scheduler());
    let daemon_a = start_daemon_6551(&a, &secret_a, &scheduler_a).await;
    let daemon_b = start_daemon_6551(&b, &secret_b, &scheduler_b).await;
    cache_route_to_6551(&a, &b, &secret_b, &scheduler_b).await;
    cache_route_to_6551(&b, &a, &secret_a, &scheduler_a).await;

    make_local_edit_602(
        &a.pool,
        &a.mat,
        &a.state,
        &a.id,
        &space,
        EDIT,
        "typed on A",
        1_736_942_500_000,
    )
    .await;
    scheduler_a.notify_local_edit();

    let deadline = tokio::time::Instant::now() + BRANCH_DISPATCH_DEADLINE;
    while !holds_block_6551(&b, EDIT).await {
        assert!(
            tokio::time::Instant::now() < deadline,
            "the edit on A never reached B"
        );
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }

    for daemon in [&daemon_a, &daemon_b] {
        daemon.shutdown();
    }
    wait_for(
        || {
            [&daemon_a, &daemon_b].iter().all(|daemon| {
                daemon
                    .handle
                    .as_ref()
                    .is_none_or(tokio::task::JoinHandle::is_finished)
            })
        },
        BRANCH_SHUTDOWN_DEADLINE,
        "a_local_edit_reaches_the_other_running_device_6551: both daemons stopped",
    )
    .await;
    a.flush_and_shutdown().await;
    b.flush_and_shutdown().await;
}

/// One full session each way: B pulls from A, then A from B.
async fn sync_both_ways_5608(a: &Device2141, b: &Device2141) {
    use crate::sync_protocol::SyncState;
    assert_eq!(run_session_2141(b, a).await, SyncState::Complete, "B pulls");
    assert_eq!(run_session_2141(a, b).await, SyncState::Complete, "A pulls");
}

/// `(id, filename, fs_path)` of every `attachments` row on `pool`, by id.
async fn attachment_rows_5608(pool: &SqlitePool) -> Vec<(String, String, String)> {
    sqlx::query_as("SELECT id, filename, fs_path FROM attachments ORDER BY id")
        .fetch_all(pool)
        .await
        .unwrap()
}

/// An attachment added on A reaches B over a real loopback session:
/// the row through the engine, and the bytes through the same session's file
/// phase, which requests the rows it finds without bytes. A rename converges,
/// a delete removes B's row, and a delete on A against a concurrent rename on
/// B ends deleted on both devices.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn issue5608_attachments_reach_the_other_device_over_real_loopback() {
    use agaric_core::ulid::BlockId;
    use agaric_store::op::{
        AddAttachmentPayload, DeleteAttachmentPayload, OpPayload, RenameAttachmentPayload,
    };

    const BLOCK: &str = "01HZ5608IMGBLOCKXXXXXXXXXX";
    const IMG: &str = "01HZ5608ATTIMGXXXXXXXXXXXX";
    const DOC: &str = "01HZ5608ATTDOCXXXXXXXXXXXX";
    let space = agaric_engine::loro::doc_key::DocKey::from_stored("01HZ5608SPACEXXXXXXXXXXXXX");
    let devices = make_n_devices_2141(&["DEV5608A", "DEV5608B"]).await;
    let (a, b) = (&devices[0], &devices[1]);
    let ts = 1_736_942_400_000;
    let add = |id: &str, filename: &str| {
        OpPayload::AddAttachment(AddAttachmentPayload {
            attachment_id: BlockId::from_trusted(id),
            block_id: BlockId::from_trusted(BLOCK),
            mime_type: "image/png".into(),
            filename: filename.into(),
            size_bytes: 9,
            fs_path: format!("attachments/{id}"),
            content_hash: None,
        })
    };
    let rename = |id: &str, old: &str, new: &str| {
        OpPayload::RenameAttachment(RenameAttachmentPayload {
            attachment_id: BlockId::from_trusted(id),
            old_filename: old.into(),
            new_filename: new.into(),
        })
    };
    let delete = |id: &str, filename: &str| {
        OpPayload::DeleteAttachment(DeleteAttachmentPayload {
            attachment_id: BlockId::from_trusted(id),
            fs_path: format!("attachments/{id}"),
            filename: filename.into(),
        })
    };

    make_local_edit_602(&a.pool, &a.mat, &a.state, &a.id, &space, BLOCK, "img", ts).await;
    let bytes = b"png bytes";
    crate::sync_files::write_attachment_file(a._dir.path(), &format!("attachments/{IMG}"), bytes)
        .unwrap();
    apply_local_op_602(
        &a.pool,
        &a.mat,
        &a.state,
        &a.id,
        &space,
        add(IMG, "photo.png"),
        ts + 1,
    )
    .await;

    sync_both_ways_5608(a, b).await;

    let b_rows = attachment_rows_5608(&b.pool).await;
    assert_eq!(
        b_rows,
        vec![(
            IMG.to_owned(),
            "photo.png".to_owned(),
            format!("attachments/{IMG}")
        )],
        "an add on A produces B's row"
    );
    let (b_bytes, _) = crate::sync_files::read_attachment_file(b._dir.path(), &b_rows[0].2)
        .expect("B holds the bytes after the session's file phase");
    assert_eq!(b_bytes, bytes, "B's bytes equal A's");

    apply_local_op_602(
        &a.pool,
        &a.mat,
        &a.state,
        &a.id,
        &space,
        rename(IMG, "photo.png", "holiday.png"),
        ts + 2,
    )
    .await;
    sync_both_ways_5608(a, b).await;
    assert_eq!(
        attachment_rows_5608(&b.pool).await[0].1,
        "holiday.png",
        "a rename converges"
    );

    apply_local_op_602(
        &a.pool,
        &a.mat,
        &a.state,
        &a.id,
        &space,
        delete(IMG, "holiday.png"),
        ts + 3,
    )
    .await;
    sync_both_ways_5608(a, b).await;
    assert_eq!(
        attachment_rows_5608(&b.pool).await,
        vec![],
        "a delete removes B's row"
    );

    apply_local_op_602(
        &a.pool,
        &a.mat,
        &a.state,
        &a.id,
        &space,
        add(DOC, "doc.png"),
        ts + 4,
    )
    .await;
    sync_both_ways_5608(a, b).await;
    apply_local_op_602(
        &a.pool,
        &a.mat,
        &a.state,
        &a.id,
        &space,
        delete(DOC, "doc.png"),
        ts + 5,
    )
    .await;
    apply_local_op_602(
        &b.pool,
        &b.mat,
        &b.state,
        &b.id,
        &space,
        rename(DOC, "doc.png", "renamed.png"),
        ts + 6,
    )
    .await;
    sync_both_ways_5608(a, b).await;
    assert_eq!(
        (
            attachment_rows_5608(&a.pool).await,
            attachment_rows_5608(&b.pool).await
        ),
        (vec![], vec![]),
        "a delete against a concurrent rename ends deleted on both devices"
    );
    assert_eq!(
        device_vv_2141(a, &space),
        device_vv_2141(b, &space),
        "the engines converge"
    );
    for dev in &devices {
        dev.flush_and_shutdown().await;
    }
}

/// How many files `initiator` asked `responder` for in one real session.
async fn files_requested_5608(initiator: &Device2141, responder: &Device2141) -> u64 {
    let sink = Arc::new(RecordingEventSink::new());
    let state = run_real_loopback_session_reporting_to(
        (&initiator.pool, &initiator.mat, &initiator.id),
        (&responder.pool, &responder.mat, &responder.id),
        sink.clone(),
    )
    .await;
    assert_eq!(state, crate::sync_protocol::SyncState::Complete);
    sink.events()
        .into_iter()
        .filter_map(|e| match e {
            SyncEvent::FileProgress {
                phase, files_total, ..
            } if phase == "receiving" => Some(files_total),
            _ => None,
        })
        .max()
        .unwrap_or(0)
}

/// The add op carries the bytes' hash, so a peer's row holds
/// it, and bytes the peer already holds under another attachment are linked
/// rather than requested again.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_peer_row_carries_the_hash_and_held_bytes_are_not_requested_again_5608() {
    use agaric_core::ulid::BlockId;
    use agaric_store::op::{AddAttachmentPayload, OpPayload};

    const BLOCK: &str = "01HZ5608HASHBLOCKXXXXXXXXX";
    const IMG: &str = "01HZ5608HASHIMGXXXXXXXXXXX";
    const COPY: &str = "01HZ5608HASHCOPYXXXXXXXXXX";
    let space = agaric_engine::loro::doc_key::DocKey::from_stored("01HZ5608HASHSPACEXXXXXXXXX");
    let devices = make_n_devices_2141(&["DEV5608HA", "DEV5608HB"]).await;
    let (a, b) = (&devices[0], &devices[1]);
    let ts = 1_736_942_400_000;
    let bytes = b"png bytes";
    let hash = blake3::hash(bytes).to_hex().to_string();
    // The same bytes under two paths, as two devices that each added them hold.
    let add = |id: &str| {
        OpPayload::AddAttachment(AddAttachmentPayload {
            attachment_id: BlockId::from_trusted(id),
            block_id: BlockId::from_trusted(BLOCK),
            mime_type: "image/png".into(),
            filename: "photo.png".into(),
            size_bytes: 9,
            fs_path: format!("attachments/{id}"),
            content_hash: Some(hash.clone()),
        })
    };

    make_local_edit_602(&a.pool, &a.mat, &a.state, &a.id, &space, BLOCK, "img", ts).await;
    for id in [IMG, COPY] {
        crate::sync_files::write_attachment_file(
            a._dir.path(),
            &format!("attachments/{id}"),
            bytes,
        )
        .unwrap();
    }
    apply_local_op_602(&a.pool, &a.mat, &a.state, &a.id, &space, add(IMG), ts + 1).await;

    assert_eq!(
        files_requested_5608(b, a).await,
        1,
        "B asks for the first copy"
    );
    let b_hash: Option<String> =
        sqlx::query_scalar("SELECT content_hash FROM attachments WHERE id = ?")
            .bind(IMG)
            .fetch_one(&b.pool)
            .await
            .unwrap();
    assert_eq!(b_hash, Some(hash.clone()), "B's row carries the add's hash");

    apply_local_op_602(&a.pool, &a.mat, &a.state, &a.id, &space, add(COPY), ts + 2).await;
    assert_eq!(
        files_requested_5608(b, a).await,
        0,
        "B holds these bytes already and does not ask for them again"
    );
    let copy_path: String = sqlx::query_scalar("SELECT fs_path FROM attachments WHERE id = ?")
        .bind(COPY)
        .fetch_one(&b.pool)
        .await
        .unwrap();
    assert_eq!(
        copy_path,
        format!("attachments/{IMG}"),
        "B's row for the copy is linked to the bytes it holds"
    );
    for dev in &devices {
        dev.flush_and_shutdown().await;
    }
}

/// An op authored on A replicates into B's
/// op_log as audit-only metadata when B pulls from A over a REAL socket.
///
/// B initiates (the puller); A responds (the streamer). After the delta
/// phase, A appends the op records B lacks as `OpLogBatch` messages riding
/// the tail of the same stream, which B ingests via
/// `dag::insert_replicated_op` — stored with `is_replicated = 1`, hash +
/// origin verbatim, NEVER applied to B's state (state still flows only
/// through Loro CRDT sync). This is the production caller of the audit
/// ingest path; it exercises the real socket + wire path.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn issue2481_op_authored_on_a_replicates_into_b_op_log_over_real_socket() {
    use crate::sync_protocol::SyncState;

    let space = agaric_engine::loro::doc_key::DocKey::from_stored("01HZ2481REPLSPACEXXXXXXXXX");
    let devices = make_n_devices_2141(&["DEV2481AA", "DEV2481BB"]).await;
    let (a, b) = (&devices[0], &devices[1]);

    // A authors an edit → one op in A's op_log (device = A), engine updated.
    make_local_edit_602(
        &a.pool,
        &a.mat,
        &a.state,
        &a.id,
        &space,
        "01HZ2481BLKAXXXXXXXXXXXXXX",
        "edit from A",
        1_736_942_400_000,
    )
    .await;

    // Capture A's authored op head (seq + hash) for a verbatim comparison.
    let a_head = crate::sync_protocol::get_local_heads(&a.pool)
        .await
        .unwrap()
        .into_iter()
        .find(|h| h.device_id == a.id)
        .expect("A must have an op head for its own device");
    let a_origin: String =
        sqlx::query_scalar("SELECT origin FROM op_log WHERE device_id = ? AND seq = ?")
            .bind(&a.id)
            .bind(a_head.seq)
            .fetch_one(&a.pool)
            .await
            .unwrap();

    // Sanity: B holds none of A's ops yet.
    let before: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM op_log WHERE device_id = ?")
        .bind(&a.id)
        .fetch_one(&b.pool)
        .await
        .unwrap();
    assert_eq!(before, 0, "B starts without any of A's ops");

    // B pulls from A: B initiator (puller), A responder (streamer).
    let init_state = run_one_real_loopback_session_2129(
        &b.pool, &b.mat, &b.id, // init = B (puller)
        &a.pool, &a.mat, &a.id, // resp = A (streamer)
    )
    .await;
    assert_eq!(
        init_state,
        SyncState::Complete,
        "the pull session completes cleanly (no reset fallback)"
    );

    // A's op now lives in B's op_log as audit metadata (is_replicated = 1),
    // hash + origin verbatim.
    let rows: Vec<(String, i64, String, String, i64)> = sqlx::query_as(
        "SELECT device_id, seq, hash, origin, is_replicated FROM op_log \
         WHERE device_id = ? ORDER BY seq",
    )
    .bind(&a.id)
    .fetch_all(&b.pool)
    .await
    .unwrap();
    assert_eq!(rows.len(), 1, "exactly A's one op replicated into B");
    let (device_id, seq, hash, origin, is_replicated) = &rows[0];
    assert_eq!(device_id, &a.id);
    assert_eq!(*seq, a_head.seq);
    assert_eq!(hash, &a_head.hash, "A's op hash is stored verbatim in B");
    assert_eq!(origin, &a_origin, "origin travels with the record");
    assert_eq!(
        *is_replicated, 1,
        "stored as audit-only (is_replicated = 1), never applied to state"
    );

    a.flush_and_shutdown().await;
    b.flush_and_shutdown().await;
}

/// A single op record whose payload exceeds the inline
/// frame cap (a sync-applied/imported op carrying a large block `content`,
/// bypassing the command-layer 256 KiB cap) replicates as an audit record over
/// a REAL socket as one oversized `OpLogBatch`, and the session completes.
/// Skipping such a record would silently lose its cross-device History entry.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn issue2593_oversized_op_record_replicates_over_real_socket() {
    use crate::sync_protocol::SyncState;

    let devices = make_n_devices_2141(&["DEV2593AA", "DEV2593BB"]).await;
    let (a, b) = (&devices[0], &devices[1]);

    // A holds an op whose serialised payload exceeds OP_LOG_BATCH_INLINE_MAX_BYTES
    // (~11 MB content > the 10 MB inline frame cap). `append_local_op_at`
    // bypasses the command-layer 256 KiB content cap — modelling a
    // sync-applied/imported op — and computes the correct blake3 hash.
    let big_content = "z".repeat(11_000_000);
    let payload = agaric_store::op::OpPayload::CreateBlock(agaric_store::op::CreateBlockPayload {
        block_id: agaric_core::ulid::BlockId::test_id("BIG2593"),
        block_type: "content".into(),
        parent_id: None,
        position: Some(0),
        index: None,
        content: big_content.clone(),
    });
    agaric_store::op_log::append_local_op_at(&a.pool, &a.id, payload, 1_736_942_400_000)
        .await
        .expect("append oversized op to A");

    let a_head = crate::sync_protocol::get_local_heads(&a.pool)
        .await
        .unwrap()
        .into_iter()
        .find(|h| h.device_id == a.id)
        .expect("A has an op head for its own device");

    let before: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM op_log WHERE device_id = ?")
        .bind(&a.id)
        .fetch_one(&b.pool)
        .await
        .unwrap();
    assert_eq!(before, 0, "B starts without any of A's ops");

    // B pulls from A over a real TLS socket: B initiator (puller), A streamer.
    let init_state = run_one_real_loopback_session_2129(
        &b.pool, &b.mat, &b.id, // init = B (puller)
        &a.pool, &a.mat, &a.id, // resp = A (streamer)
    )
    .await;
    assert_eq!(
        init_state,
        SyncState::Complete,
        "the pull completes despite the oversized audit record"
    );

    // A's oversized op replicated into B as audit metadata, full payload intact.
    let rows: Vec<(String, i64, String, i64, String)> = sqlx::query_as(
        "SELECT device_id, seq, hash, is_replicated, payload FROM op_log \
         WHERE device_id = ? ORDER BY seq",
    )
    .bind(&a.id)
    .fetch_all(&b.pool)
    .await
    .unwrap();
    assert_eq!(rows.len(), 1, "A's oversized op replicated into B");
    let (device_id, seq, hash, is_replicated, stored_payload) = &rows[0];
    assert_eq!(device_id, &a.id);
    assert_eq!(*seq, a_head.seq);
    assert_eq!(hash, &a_head.hash, "hash stored verbatim (blake3-verified)");
    assert_eq!(
        *is_replicated, 1,
        "stored audit-only (never applied to state)"
    );
    assert!(
        stored_payload.len() > crate::sync_constants::OP_LOG_BATCH_INLINE_MAX_BYTES,
        "the full oversized payload replicated, not truncated"
    );
    assert!(
        stored_payload.contains(&big_content),
        "the block content survived the round-trip intact"
    );

    a.flush_and_shutdown().await;
    b.flush_and_shutdown().await;
}

/// Self-healing: a device that has LOST its own op-log
/// history recovers it from a peer that replicated it, via the same audit
/// exchange. No local archive is needed: the audit record survives a
/// compaction / restore-from-older-backup because a peer holds it and streams
/// it back on the next pull.
///
/// Scenario: A authors an op; B pulls from A (B now holds A's op as an
/// `is_replicated = 1` audit record). A then loses its own op_log tail (we
/// delete the row, simulating compaction / history loss). A pulls from B, and
/// B — which holds A's op transitively (`collect_ops_for_peer` re-ships
/// replicated rows) — streams it back; A re-ingests it as an audit record.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn issue2481_device_recovers_own_lost_op_history_from_peer_over_real_socket() {
    use crate::sync_protocol::SyncState;

    let space = agaric_engine::loro::doc_key::DocKey::from_stored("01HZ2481HEALSPACEXXXXXXXXX");
    let devices = make_n_devices_2141(&["DEV2481HA", "DEV2481HB"]).await;
    let (a, b) = (&devices[0], &devices[1]);

    make_local_edit_602(
        &a.pool,
        &a.mat,
        &a.state,
        &a.id,
        &space,
        "01HZ2481HEALBLKAXXXXXXXXXX",
        "edit from A",
        1_736_942_400_000,
    )
    .await;

    let a_head = crate::sync_protocol::get_local_heads(&a.pool)
        .await
        .unwrap()
        .into_iter()
        .find(|h| h.device_id == a.id)
        .expect("A authored an op");

    // Session 1: B pulls from A → B now holds A's op as an audit record.
    let s1 = run_one_real_loopback_session_2129(
        &b.pool, &b.mat, &b.id, // init = B (puller)
        &a.pool, &a.mat, &a.id, // resp = A (streamer)
    )
    .await;
    assert_eq!(s1, SyncState::Complete);
    let b_has: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM op_log WHERE device_id = ? AND is_replicated = 1")
            .bind(&a.id)
            .fetch_one(&b.pool)
            .await
            .unwrap();
    assert_eq!(b_has, 1, "B replicated A's op in session 1");

    // A loses its own op-log history (compaction / restore from an older
    // backup). `op_log` is append-only (migration 0036 immutability triggers),
    // so the DELETE rides the same mutation-bypass sentinel compaction uses.
    let mut tx = a.pool.begin().await.unwrap();
    agaric_store::op_log::enable_op_log_mutation_bypass(&mut tx)
        .await
        .unwrap();
    sqlx::query("DELETE FROM op_log WHERE device_id = ?")
        .bind(&a.id)
        .execute(&mut *tx)
        .await
        .unwrap();
    agaric_store::op_log::disable_op_log_mutation_bypass(&mut tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    let a_before: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM op_log WHERE device_id = ?")
        .bind(&a.id)
        .fetch_one(&a.pool)
        .await
        .unwrap();
    assert_eq!(a_before, 0, "A's own op history is gone");

    // Session 2: A pulls from B → B streams A's op back; A re-ingests it.
    let s2 = run_one_real_loopback_session_2129(
        &a.pool, &a.mat, &a.id, // init = A (puller)
        &b.pool, &b.mat, &b.id, // resp = B (streamer)
    )
    .await;
    assert_eq!(s2, SyncState::Complete);

    // A recovered its own authored op as an audit record (is_replicated = 1),
    // hash verbatim.
    let rows: Vec<(i64, String, i64)> = sqlx::query_as(
        "SELECT seq, hash, is_replicated FROM op_log WHERE device_id = ? ORDER BY seq",
    )
    .bind(&a.id)
    .fetch_all(&a.pool)
    .await
    .unwrap();
    assert_eq!(rows.len(), 1, "A recovered exactly its one lost op");
    assert_eq!(rows[0].0, a_head.seq);
    assert_eq!(
        rows[0].1, a_head.hash,
        "recovered op hash matches the original"
    );
    assert_eq!(
        rows[0].2, 1,
        "recovered as an audit record (is_replicated = 1)"
    );

    a.flush_and_shutdown().await;
    b.flush_and_shutdown().await;
}

/// Keystone: two devices that have BOTH made divergent local edits
/// converge over a REAL loopback TLS socket (not the in-memory pump).
///
/// This complements `issue602_two_edited_devices_converge_…`,
/// which proves convergence at the *protocol* layer by pumping two
/// orchestrators through an in-memory `VecDeque`. That test never touches
/// a socket, so the real handshake, the QUIC framing, and the chunked-binary
/// `LoroSync` path are all un-exercised by it. THIS test runs the identical
/// bidirectional-convergence scenario end-to-end over `run_sync_session`
/// (initiator) and `handle_incoming_sync` (responder), asserting byte-for-byte SQL +
/// engine convergence after a genuine network round-trip.
///
/// Op coverage (broader than a single `CreateBlock`): device A seeds
/// a content block, a TYPED PROPERTY on it, and a second block it then
/// SOFT-DELETES; device B seeds a content block plus a TAG block and an
/// `AddTag` relationship. Convergence must reproduce ALL of that state on
/// the opposite device.
///
/// A single `run_sync_session` is one-directional (the initiator both
/// pushes and pulls, but only one device acts as initiator), so we run two
/// sessions in opposite directions so BOTH devices end holding BOTH edit sets. A
/// third session asserts idempotence: a re-sync of already-converged devices
/// changes nothing and errors nowhere.
///
/// Runs on the multi-thread runtime (real sockets need it) with generous
/// `tokio::time::timeout`s around every socket op so a hang fails fast in
/// CI rather than wedging. Determinism comes from the synchronous
/// completion of each session before the next begins — no sleeps.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn two_edited_devices_converge_over_real_loopback_tls() {
    use crate::sync_protocol::SyncState;
    use agaric_store::op::{
        AddTagPayload, CreateBlockPayload, DeleteBlockPayload, OpPayload, SetPropertyPayload,
    };

    const DEV_A: &str = "DEV2129A";
    const DEV_B: &str = "DEV2129B";
    // Device A's blocks: a content block (kept), a property carrier, and
    // a second block that A soft-deletes.
    const BLOCK_A: &str = "01HZ2129BLKAXXXXXXXXXXXXXX";
    const BLOCK_A_DEL: &str = "01HZ2129BLKADELXXXXXXXXXX";
    // Device B's blocks: a content block plus a tag block it links.
    const BLOCK_B: &str = "01HZ2129BLKBXXXXXXXXXXXXXX";
    const TAG_B: &str = "01HZ2129TAGBXXXXXXXXXXXXXX";
    let space = agaric_engine::loro::doc_key::DocKey::from_stored("01HZ2129SPACEXXXXXXXXXXXXX");

    let (pool_a, _dir_a) = test_pool().await;
    let (pool_b, _dir_b) = test_pool().await;
    let mat_a = Materializer::new(pool_a.clone());
    let mat_b = Materializer::new(pool_b.clone());

    // two-registry test seam: one leaked Loro registry per device (the single
    // process-global registry cannot represent two devices in one
    // process).
    let state_a = std::sync::Arc::clone(mat_a.loro_state());
    let state_b = std::sync::Arc::clone(mat_b.loro_state());

    // Devices are mutually paired (responder rejects unpaired peers).
    peer_refs::upsert_peer_ref(&pool_a, DEV_B).await.unwrap();
    peer_refs::upsert_peer_ref(&pool_b, DEV_A).await.unwrap();

    // ── Device A's divergent local edits ─────────────────────────────
    // 1. A content block.
    make_local_edit_602(
        &pool_a,
        &mat_a,
        &state_a,
        DEV_A,
        &space,
        BLOCK_A,
        "edit from device A",
        1_736_942_400_000,
    )
    .await;
    // 2. A typed (numeric) property on BLOCK_A.
    apply_local_op_602(
        &pool_a,
        &mat_a,
        &state_a,
        DEV_A,
        &space,
        // A NON-reserved key so the value projects into `block_properties`
        // (the reserved keys `todo_state`/`priority`/`due_date`/
        // `scheduled_date` are column-backed on `blocks` instead — see
        // op.rs `RESERVED_PROPERTY_KEYS`).
        OpPayload::SetProperty(SetPropertyPayload {
            block_id: agaric_core::ulid::BlockId::from_trusted(BLOCK_A),
            key: "custom_rank".into(),
            value_text: None,
            value_num: Some(42.0),
            value_date: None,
            value_ref: None,
            value_bool: None,
            prior: None,
            value_list: None,
        }),
        1_736_942_400_100,
    )
    .await;
    // 3. A second block that A then soft-deletes (create + delete).
    apply_local_op_602(
        &pool_a,
        &mat_a,
        &state_a,
        DEV_A,
        &space,
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: agaric_core::ulid::BlockId::from_trusted(BLOCK_A_DEL),
            block_type: "content".into(),
            parent_id: None,
            position: Some(2),
            index: None,
            content: "to be deleted".into(),
        }),
        1_736_942_400_200,
    )
    .await;
    apply_local_op_602(
        &pool_a,
        &mat_a,
        &state_a,
        DEV_A,
        &space,
        OpPayload::DeleteBlock(DeleteBlockPayload {
            block_id: agaric_core::ulid::BlockId::from_trusted(BLOCK_A_DEL),
        }),
        1_736_942_400_300,
    )
    .await;

    // ── Device B's divergent local edits ─────────────────────────────
    // 1. A content block.
    make_local_edit_602(
        &pool_b,
        &mat_b,
        &state_b,
        DEV_B,
        &space,
        BLOCK_B,
        "edit from device B",
        1_736_942_401_000,
    )
    .await;
    // 2. A tag block …
    apply_local_op_602(
        &pool_b,
        &mat_b,
        &state_b,
        DEV_B,
        &space,
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: agaric_core::ulid::BlockId::from_trusted(TAG_B),
            block_type: "tag".into(),
            parent_id: None,
            position: Some(2),
            index: None,
            content: "important".into(),
        }),
        1_736_942_401_100,
    )
    .await;
    // 3. … linked to BLOCK_B via an AddTag relationship.
    apply_local_op_602(
        &pool_b,
        &mat_b,
        &state_b,
        DEV_B,
        &space,
        OpPayload::AddTag(AddTagPayload {
            block_id: agaric_core::ulid::BlockId::from_trusted(BLOCK_B),
            tag_id: agaric_core::ulid::BlockId::from_trusted(TAG_B),
        }),
        1_736_942_401_200,
    )
    .await;

    // ── Session 1: A initiates, B responds (B's state flows to A) ────
    let state1 =
        run_one_real_loopback_session_2129(&pool_a, &mat_a, DEV_A, &pool_b, &mat_b, DEV_B).await;
    assert_eq!(
        state1,
        SyncState::Complete,
        "#2129 session 1 must complete incrementally over the real socket \
         (ResetRequired would mean a snapshot fallback was taken — this is \
         an incremental-reachable session)"
    );

    // ── Session 2: B initiates, A responds (A's state flows to B) ────
    let state2 =
        run_one_real_loopback_session_2129(&pool_b, &mat_b, DEV_B, &pool_a, &mat_a, DEV_A).await;
    assert_eq!(
        state2,
        SyncState::Complete,
        "#2129 session 2 (reverse direction) must complete incrementally"
    );

    // ── Convergence: both SQL DBs hold both content blocks ───────────
    for (label, pool) in [("A", &pool_a), ("B", &pool_b)] {
        for (block_id, content) in [
            (BLOCK_A, "edit from device A"),
            (BLOCK_B, "edit from device B"),
        ] {
            let row: Option<String> = sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
                .bind(block_id)
                .fetch_optional(pool)
                .await
                .unwrap();
            assert_eq!(
                row.as_deref(),
                Some(content),
                "device {label}'s DB must hold block {block_id} after both sessions"
            );
        }

        // The typed property must have converged with its exact value.
        let prop: Option<f64> = sqlx::query_scalar(
            "SELECT value_num FROM block_properties WHERE block_id = ? AND key = 'custom_rank'",
        )
        .bind(BLOCK_A)
        .fetch_optional(pool)
        .await
        .unwrap();
        assert_eq!(
            prop,
            Some(42.0),
            "device {label} must hold the converged typed property on {BLOCK_A}"
        );

        // The tag relationship must have converged.
        let tag: Option<String> =
            sqlx::query_scalar("SELECT tag_id FROM block_tags WHERE block_id = ? AND tag_id = ?")
                .bind(BLOCK_B)
                .bind(TAG_B)
                .fetch_optional(pool)
                .await
                .unwrap();
        assert_eq!(
            tag.as_deref(),
            Some(TAG_B),
            "device {label} must hold the converged tag link {BLOCK_B} -> {TAG_B}"
        );

        // The soft-deleted block must converge as deleted (row present
        // with a non-NULL deleted_at).
        let deleted_at: Option<Option<i64>> =
            sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = ?")
                .bind(BLOCK_A_DEL)
                .fetch_optional(pool)
                .await
                .unwrap();
        assert!(
            matches!(deleted_at, Some(Some(_))),
            "device {label} must hold {BLOCK_A_DEL} as soft-deleted \
             (row present, deleted_at set); got {deleted_at:?}"
        );
    }

    // ── Convergence: both engines reached the same version vector ────
    let vv_a = {
        let mut g = state_a.registry.for_doc(&space, DEV_A).expect("space A");
        g.engine_mut().version_vector()
    };
    let vv_b = {
        let mut g = state_b.registry.for_doc(&space, DEV_B).expect("space B");
        g.engine_mut().version_vector()
    };
    let decoded_a = loro::VersionVector::decode(&vv_a).expect("decode vv A");
    let decoded_b = loro::VersionVector::decode(&vv_b).expect("decode vv B");
    assert_eq!(
        decoded_a, decoded_b,
        "#2129: both engines must converge to the same Loro version vector \
         after a real-socket bidirectional sync"
    );

    // ── Idempotence: a third session changes nothing ─────────────────
    // Re-running A→B against already-converged devices must complete
    // without error and leave both version vectors stable.
    let state3 =
        run_one_real_loopback_session_2129(&pool_a, &mat_a, DEV_A, &pool_b, &mat_b, DEV_B).await;
    assert_eq!(
        state3,
        SyncState::Complete,
        "#2129 idempotence: a re-sync of converged devices must complete"
    );
    let vv_a2 = {
        let mut g = state_a.registry.for_doc(&space, DEV_A).expect("space A");
        g.engine_mut().version_vector()
    };
    let vv_b2 = {
        let mut g = state_b.registry.for_doc(&space, DEV_B).expect("space B");
        g.engine_mut().version_vector()
    };
    assert_eq!(
        loro::VersionVector::decode(&vv_a2).unwrap(),
        decoded_a,
        "#2129 idempotence: device A's version vector must be unchanged"
    );
    assert_eq!(
        loro::VersionVector::decode(&vv_b2).unwrap(),
        decoded_b,
        "#2129 idempotence: device B's version vector must be unchanged"
    );

    mat_a.flush_background().await.unwrap();
    mat_b.flush_background().await.unwrap();
    mat_a.shutdown();
    mat_b.shutdown();
}

/// MOVE, soft-delete/RESTORE, and
/// soft-delete/PURGE converge over a REAL loopback TLS socket.
///
/// The keystone (`two_edited_devices_converge_over_real_loopback_tls`) proves
/// content / typed-property / tag / soft-delete convergence over the real
/// transport; this adds `move`, `restore`, and `purge` end-to-end over the
/// genuine `run_sync_session` / `handle_incoming_sync` harness (not the
/// in-memory pump).
///
/// Shape: a shared base (parent P, child C, blocks D and E) is created on A and
/// synced to B so BOTH devices hold it. Then divergent ops on DISTINCT blocks
/// (so there is no concurrent-same-block conflict to muddy the op semantics):
///   * A reparents C under P (`MoveBlock`),
///   * A soft-deletes then restores D (`DeleteBlock` + `RestoreBlock`),
///   * B soft-deletes then purges E (`DeleteBlock` + `PurgeBlock`).
/// After a bidirectional sync, BOTH devices must converge: C parented under P,
/// D present and live (`deleted_at` NULL), E physically gone — plus identical
/// engine version vectors.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn issue2129_move_restore_purge_converge_over_real_loopback_tls() {
    use crate::sync_protocol::SyncState;
    use agaric_store::op::{
        DeleteBlockPayload, MoveBlockPayload, OpPayload, PurgeBlockPayload, RestoreBlockPayload,
    };

    const DEV_A: &str = "DEV2129MA";
    const DEV_B: &str = "DEV2129MB";
    // Parent container, child-to-move, restore-target, purge-target.
    const BLOCK_P: &str = "01HZ21290000000000000000PP";
    const BLOCK_C: &str = "01HZ21290000000000000000CC";
    const BLOCK_D: &str = "01HZ21290000000000000000DD";
    const BLOCK_E: &str = "01HZ21290000000000000000EE";
    let space = agaric_engine::loro::doc_key::DocKey::from_stored("01HZ2129MOVESPACEXXXXXXXXX");

    let (pool_a, _dir_a) = test_pool().await;
    let (pool_b, _dir_b) = test_pool().await;
    let mat_a = Materializer::new(pool_a.clone());
    let mat_b = Materializer::new(pool_b.clone());

    // two-registry test seam: one leaked Loro registry per device.
    let state_a = std::sync::Arc::clone(mat_a.loro_state());
    let state_b = std::sync::Arc::clone(mat_b.loro_state());

    peer_refs::upsert_peer_ref(&pool_a, DEV_B).await.unwrap();
    peer_refs::upsert_peer_ref(&pool_b, DEV_A).await.unwrap();

    // ── Shared base: A creates P, C, D, E (all top-level content blocks) ──
    let mut ts = 1_736_950_000_000_i64;
    for (block, content) in [
        (BLOCK_P, "parent container"),
        (BLOCK_C, "child to move"),
        (BLOCK_D, "to delete then restore"),
        (BLOCK_E, "to delete then purge"),
    ] {
        make_local_edit_602(&pool_a, &mat_a, &state_a, DEV_A, &space, block, content, ts).await;
        ts += 1_000;
    }

    // Sync the base both directions so B holds every base block.
    let s =
        run_one_real_loopback_session_2129(&pool_a, &mat_a, DEV_A, &pool_b, &mat_b, DEV_B).await;
    assert_eq!(
        s,
        SyncState::Complete,
        "#2129 mvp: base sync A->B must complete"
    );
    let s =
        run_one_real_loopback_session_2129(&pool_b, &mat_b, DEV_B, &pool_a, &mat_a, DEV_A).await;
    assert_eq!(
        s,
        SyncState::Complete,
        "#2129 mvp: base sync B->A must complete"
    );

    // Sanity: B must hold the purge target before it can delete+purge it.
    let e_on_b: Option<String> = sqlx::query_scalar("SELECT id FROM blocks WHERE id = ?")
        .bind(BLOCK_E)
        .fetch_optional(&pool_b)
        .await
        .unwrap();
    assert_eq!(
        e_on_b.as_deref(),
        Some(BLOCK_E),
        "#2129 mvp: base block E must reach B before the purge"
    );

    // ── Divergent ops on A: move C under P, then delete+restore D ─────────
    apply_local_op_602(
        &pool_a,
        &mat_a,
        &state_a,
        DEV_A,
        &space,
        OpPayload::MoveBlock(MoveBlockPayload {
            block_id: agaric_core::ulid::BlockId::from_trusted(BLOCK_C),
            new_parent_id: Some(agaric_core::ulid::BlockId::from_trusted(BLOCK_P)),
            new_position: 1,
            new_index: Some(0),
            prior: None,
        }),
        ts,
    )
    .await;
    ts += 1_000;

    let del_d_ts = ts;
    apply_local_op_602(
        &pool_a,
        &mat_a,
        &state_a,
        DEV_A,
        &space,
        OpPayload::DeleteBlock(DeleteBlockPayload {
            block_id: agaric_core::ulid::BlockId::from_trusted(BLOCK_D),
        }),
        del_d_ts,
    )
    .await;
    ts += 1_000;
    apply_local_op_602(
        &pool_a,
        &mat_a,
        &state_a,
        DEV_A,
        &space,
        OpPayload::RestoreBlock(RestoreBlockPayload {
            block_id: agaric_core::ulid::BlockId::from_trusted(BLOCK_D),
            // The restore guard matches the delete op's epoch-ms created_at.
            deleted_at_ref: del_d_ts,
        }),
        ts,
    )
    .await;
    ts += 1_000;

    // ── Divergent ops on B: delete+purge E ───────────────────────────────
    let del_e_ts = ts;
    apply_local_op_602(
        &pool_b,
        &mat_b,
        &state_b,
        DEV_B,
        &space,
        OpPayload::DeleteBlock(DeleteBlockPayload {
            block_id: agaric_core::ulid::BlockId::from_trusted(BLOCK_E),
        }),
        del_e_ts,
    )
    .await;
    ts += 1_000;
    apply_local_op_602(
        &pool_b,
        &mat_b,
        &state_b,
        DEV_B,
        &space,
        OpPayload::PurgeBlock(PurgeBlockPayload {
            block_id: agaric_core::ulid::BlockId::from_trusted(BLOCK_E),
            space_id: None,
            descendants: Vec::new(),
            page_id: None,
        }),
        ts,
    )
    .await;

    // ── Final bidirectional sync ─────────────────────────────────────────
    let s =
        run_one_real_loopback_session_2129(&pool_a, &mat_a, DEV_A, &pool_b, &mat_b, DEV_B).await;
    assert_eq!(
        s,
        SyncState::Complete,
        "#2129 mvp: final sync A->B must complete"
    );
    let s =
        run_one_real_loopback_session_2129(&pool_b, &mat_b, DEV_B, &pool_a, &mat_a, DEV_A).await;
    assert_eq!(
        s,
        SyncState::Complete,
        "#2129 mvp: final sync B->A must complete"
    );

    // ── Convergence on BOTH devices ──────────────────────────────────────
    for (label, pool) in [("A", &pool_a), ("B", &pool_b)] {
        // Move converged: C is parented under P.
        let parent: Option<Option<String>> =
            sqlx::query_scalar("SELECT parent_id FROM blocks WHERE id = ?")
                .bind(BLOCK_C)
                .fetch_optional(pool)
                .await
                .unwrap();
        assert_eq!(
            parent,
            Some(Some(BLOCK_P.to_string())),
            "#2129 device {label}: moved child C must be parented under P; got {parent:?}"
        );

        // Restore converged: D present and live (deleted_at NULL).
        let d_deleted: Option<Option<i64>> =
            sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = ?")
                .bind(BLOCK_D)
                .fetch_optional(pool)
                .await
                .unwrap();
        assert_eq!(
            d_deleted,
            Some(None),
            "#2129 device {label}: restored block D must be present and live \
             (deleted_at NULL); got {d_deleted:?}"
        );

        // Purge converged: E physically gone (no row).
        let e_row: Option<String> = sqlx::query_scalar("SELECT id FROM blocks WHERE id = ?")
            .bind(BLOCK_E)
            .fetch_optional(pool)
            .await
            .unwrap();
        assert_eq!(
            e_row, None,
            "#2129 device {label}: purged block E must be physically gone; got {e_row:?}"
        );
    }

    // ── Engines converged to the same version vector ─────────────────────
    let vv_a = {
        let mut g = state_a.registry.for_doc(&space, DEV_A).expect("space A");
        g.engine_mut().version_vector()
    };
    let vv_b = {
        let mut g = state_b.registry.for_doc(&space, DEV_B).expect("space B");
        g.engine_mut().version_vector()
    };
    assert_eq!(
        loro::VersionVector::decode(&vv_a).unwrap(),
        loro::VersionVector::decode(&vv_b).unwrap(),
        "#2129 move/restore/purge: both engines must converge to the same \
         version vector over the real socket"
    );

    mat_a.flush_background().await.unwrap();
    mat_b.flush_background().await.unwrap();
    mat_a.shutdown();
    mat_b.shutdown();
}

/// Concurrent edits to the SAME block converge deterministically.
///
/// The two-edited-devices tests cover DISTINCT blocks. This pins the conflict
/// case: both devices write the same block id with different content before
/// they have ever synced, then sync in both directions. The Loro CRDT must
/// merge the concurrent writes to a single deterministic result — identical
/// content AND identical version vector on both devices — with no
/// `ResetRequired` / `Failed`.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn issue2006_concurrent_same_block_edits_converge_deterministically() {
    use crate::sync_protocol::{SyncOrchestrator, SyncState};

    const DEV_A: &str = "DEV2006A";
    const DEV_B: &str = "DEV2006B";
    const BLOCK_SHARED: &str = "01HZ2006BLKXXXXXXXXXXXXXXX";
    let space = agaric_engine::loro::doc_key::DocKey::from_stored("01HZ2006SPACEXXXXXXXXXXXXX");

    let (pool_a, _dir_a) = test_pool().await;
    let (pool_b, _dir_b) = test_pool().await;
    let mat_a = Materializer::new(pool_a.clone());
    let mat_b = Materializer::new(pool_b.clone());

    let state_a = std::sync::Arc::clone(mat_a.loro_state());
    let state_b = std::sync::Arc::clone(mat_b.loro_state());

    peer_refs::upsert_peer_ref(&pool_a, DEV_B).await.unwrap();
    peer_refs::upsert_peer_ref(&pool_b, DEV_A).await.unwrap();

    // Both devices write the SAME block id concurrently with different
    // content, before any sync — a genuine concurrent-edit conflict.
    make_local_edit_602(
        &pool_a,
        &mat_a,
        &state_a,
        DEV_A,
        &space,
        BLOCK_SHARED,
        "content from A",
        1_736_942_400_000,
    )
    .await;
    make_local_edit_602(
        &pool_b,
        &mat_b,
        &state_b,
        DEV_B,
        &space,
        BLOCK_SHARED,
        "content from B",
        1_736_942_401_000,
    )
    .await;

    // ── Bidirectional sync ───────────────────────────────────────────
    let mut init_a = SyncOrchestrator::new(
        pool_a.clone(),
        DEV_A.into(),
        std::sync::Arc::new(mat_a.clone()),
    )
    .with_expected_remote_id(DEV_B.into());
    let mut resp_b = SyncOrchestrator::new(
        pool_b.clone(),
        DEV_B.into(),
        std::sync::Arc::new(mat_b.clone()),
    )
    .with_expected_remote_id(DEV_A.into());
    pump_full_session_602(&mut init_a, &mut resp_b).await;
    assert_eq!(
        init_a.session().state,
        SyncState::Complete,
        "session 1 initiator must complete"
    );
    assert_eq!(
        resp_b.session().state,
        SyncState::Complete,
        "session 1 responder must complete"
    );

    let mut init_b = SyncOrchestrator::new(
        pool_b.clone(),
        DEV_B.into(),
        std::sync::Arc::new(mat_b.clone()),
    )
    .with_expected_remote_id(DEV_A.into());
    let mut resp_a = SyncOrchestrator::new(
        pool_a.clone(),
        DEV_A.into(),
        std::sync::Arc::new(mat_a.clone()),
    )
    .with_expected_remote_id(DEV_B.into());
    pump_full_session_602(&mut init_b, &mut resp_a).await;
    assert_eq!(
        init_b.session().state,
        SyncState::Complete,
        "session 2 initiator must complete"
    );
    assert_eq!(
        resp_a.session().state,
        SyncState::Complete,
        "session 2 responder must complete"
    );

    // ── Convergence: both DBs agree on a single deterministic value ──
    let content_a: Option<String> = sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
        .bind(BLOCK_SHARED)
        .fetch_optional(&pool_a)
        .await
        .unwrap();
    let content_b: Option<String> = sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
        .bind(BLOCK_SHARED)
        .fetch_optional(&pool_b)
        .await
        .unwrap();
    assert!(
        content_a.is_some(),
        "shared block must exist on device A after sync"
    );
    // The CRDT invariant under test is *convergence*: both replicas agree on
    // a single deterministic merged value. Whether that value is LWW-picked or
    // text-merged is the engine's business — we assert only that the two
    // devices end up identical (and non-empty).
    assert_eq!(
        content_a, content_b,
        "both devices must converge to the SAME merged content for the shared block"
    );
    assert!(
        !content_a.as_deref().unwrap_or("").is_empty(),
        "converged content must be non-empty, got {content_a:?}"
    );

    // ── Convergence: identical version vectors ───────────────────────
    let vv_a = {
        let mut g = state_a.registry.for_doc(&space, DEV_A).expect("space A");
        g.engine_mut().version_vector()
    };
    let vv_b = {
        let mut g = state_b.registry.for_doc(&space, DEV_B).expect("space B");
        g.engine_mut().version_vector()
    };
    assert_eq!(
        loro::VersionVector::decode(&vv_a).expect("decode vv A"),
        loro::VersionVector::decode(&vv_b).expect("decode vv B"),
        "both engines must converge to the same Loro version vector"
    );

    mat_a.flush_background().await.unwrap();
    mat_b.flush_background().await.unwrap();
    mat_a.shutdown();
    mat_b.shutdown();
}

/// Interrupted-then-resumed transfer converges with no lost,
/// duplicated, or half-applied ops.
///
/// The convergence tests above cover *completed* sessions. This
/// pins the failure mode that matters most for a sync-first app: a
/// connection that drops mid-transfer must not corrupt or half-apply state,
/// and the next sync cycle must still converge cleanly.
///
/// Model (matches production, where `try_sync_with_peer` builds a fresh
/// orchestrator each cycle, so a dropped session is simply retried):
///   1. A initiates; responder B ingests A's opening message and prepares
///      its reply + LoroSync stream — but the wire dies before ANY of B's
///      messages reach A (B's entire outbound is discarded).
///   2. Assert the transfer was genuinely interrupted: A is not Complete and
///      B's block has NOT landed on A (nothing was half-applied).
///   3. Resume with FRESH orchestrators (the dropped ones are gone) and run
///      a full bidirectional sync.
///   4. Assert convergence: both DBs hold both blocks EXACTLY ONCE (no
///      duplication), with intact content (no loss / half-apply) and
///      identical Loro version vectors.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn issue2006_interrupted_then_resumed_transfer_converges() {
    use crate::sync_protocol::{SyncOrchestrator, SyncState};

    const DEV_A: &str = "DEV2006IRA";
    const DEV_B: &str = "DEV2006IRB";
    const BLOCK_A: &str = "01HZ2006IRBLKAXXXXXXXXXXXX";
    const BLOCK_B: &str = "01HZ2006IRBLKBXXXXXXXXXXXX";
    let space = agaric_engine::loro::doc_key::DocKey::from_stored("01HZ2006IRSPACEXXXXXXXXXXX");

    let (pool_a, _dir_a) = test_pool().await;
    let (pool_b, _dir_b) = test_pool().await;
    let mat_a = Materializer::new(pool_a.clone());
    let mat_b = Materializer::new(pool_b.clone());

    // two-registry test seam: one Loro registry per device.
    let state_a = std::sync::Arc::clone(mat_a.loro_state());
    let state_b = std::sync::Arc::clone(mat_b.loro_state());

    peer_refs::upsert_peer_ref(&pool_a, DEV_B).await.unwrap();
    peer_refs::upsert_peer_ref(&pool_b, DEV_A).await.unwrap();

    make_local_edit_602(
        &pool_a,
        &mat_a,
        &state_a,
        DEV_A,
        &space,
        BLOCK_A,
        "edit from device A",
        1_736_942_400_000,
    )
    .await;
    make_local_edit_602(
        &pool_b,
        &mat_b,
        &state_b,
        DEV_B,
        &space,
        BLOCK_B,
        "edit from device B",
        1_736_942_401_000,
    )
    .await;

    // ── Interrupted attempt: A initiates, B prepares its stream, but the
    //    wire dies before any of B's messages reach A. ───────────────────
    {
        let mut init_a = SyncOrchestrator::new(
            pool_a.clone(),
            DEV_A.into(),
            std::sync::Arc::new(mat_a.clone()),
        )
        .with_expected_remote_id(DEV_B.into());
        let mut resp_b = SyncOrchestrator::new(
            pool_b.clone(),
            DEV_B.into(),
            std::sync::Arc::new(mat_b.clone()),
        )
        .with_expected_remote_id(DEV_A.into());

        let first = init_a.start().await.expect("initiator start");
        // B ingests A's opening message and may queue a reply + LoroSync
        // stream — all of which we discard: the connection is gone, so
        // nothing reaches A.
        let _ = resp_b
            .handle_message(wire_roundtrip_602(&first))
            .await
            .expect("responder handle_message");

        // The transfer was genuinely cut: A never completed, and B's block
        // has not landed on A — no inbound state was half-applied.
        assert_ne!(
            init_a.session().state,
            SyncState::Complete,
            "initiator must NOT be Complete after a mid-stream drop"
        );
        let b_on_a_after_drop: Option<String> =
            sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
                .bind(BLOCK_B)
                .fetch_optional(&pool_a)
                .await
                .unwrap();
        assert_eq!(
            b_on_a_after_drop, None,
            "B's block must not be on A after the interrupted transfer \
             (nothing half-applied)"
        );
        // Drop the interrupted orchestrators — production discards them on a
        // dropped connection and builds fresh ones next cycle.
    }

    // ── Resume: fresh orchestrators, full bidirectional sync. ───────────
    let mut init_a2 = SyncOrchestrator::new(
        pool_a.clone(),
        DEV_A.into(),
        std::sync::Arc::new(mat_a.clone()),
    )
    .with_expected_remote_id(DEV_B.into());
    let mut resp_b2 = SyncOrchestrator::new(
        pool_b.clone(),
        DEV_B.into(),
        std::sync::Arc::new(mat_b.clone()),
    )
    .with_expected_remote_id(DEV_A.into());
    pump_full_session_602(&mut init_a2, &mut resp_b2).await;
    assert_eq!(
        init_a2.session().state,
        SyncState::Complete,
        "resumed A→B initiator must complete after the earlier interruption"
    );
    assert_eq!(
        resp_b2.session().state,
        SyncState::Complete,
        "resumed A→B responder must complete after the earlier interruption"
    );

    let mut init_b = SyncOrchestrator::new(
        pool_b.clone(),
        DEV_B.into(),
        std::sync::Arc::new(mat_b.clone()),
    )
    .with_expected_remote_id(DEV_A.into());
    let mut resp_a = SyncOrchestrator::new(
        pool_a.clone(),
        DEV_A.into(),
        std::sync::Arc::new(mat_a.clone()),
    )
    .with_expected_remote_id(DEV_B.into());
    pump_full_session_602(&mut init_b, &mut resp_a).await;
    assert_eq!(
        init_b.session().state,
        SyncState::Complete,
        "resumed B→A initiator must complete"
    );
    assert_eq!(
        resp_a.session().state,
        SyncState::Complete,
        "resumed B→A responder must complete"
    );

    // ── Convergence: both DBs hold both blocks EXACTLY ONCE, with intact
    //    content — no loss, no duplication, no half-applied op. ──────────
    for (label, pool) in [("A", &pool_a), ("B", &pool_b)] {
        for (block_id, content) in [
            (BLOCK_A, "edit from device A"),
            (BLOCK_B, "edit from device B"),
        ] {
            let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE id = ?")
                .bind(block_id)
                .fetch_one(pool)
                .await
                .unwrap();
            assert_eq!(
                count, 1,
                "device {label} must hold block {block_id} exactly once (no duplication)"
            );
            let row: Option<String> = sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
                .bind(block_id)
                .fetch_optional(pool)
                .await
                .unwrap();
            assert_eq!(
                row.as_deref(),
                Some(content),
                "device {label} must hold block {block_id} with intact content after resume"
            );
        }
    }

    // ── Convergence: identical version vectors. ──────────────────────────
    let vv_a = {
        let mut g = state_a.registry.for_doc(&space, DEV_A).expect("space A");
        g.engine_mut().version_vector()
    };
    let vv_b = {
        let mut g = state_b.registry.for_doc(&space, DEV_B).expect("space B");
        g.engine_mut().version_vector()
    };
    assert_eq!(
        loro::VersionVector::decode(&vv_a).expect("decode vv A"),
        loro::VersionVector::decode(&vv_b).expect("decode vv B"),
        "interrupted-then-resumed session must still converge version vectors"
    );

    mat_a.flush_background().await.unwrap();
    mat_b.flush_background().await.unwrap();
    mat_a.shutdown();
    mat_b.shutdown();
}

/// Directional `synced_at`: only the side that PULLED records it.
///
/// In a normal pull-only session the **initiator** pulls the responder's
/// state; the **responder** streams and pulls nothing back. Therefore:
///   * the initiator must record `synced_at` for the responder (so the
///     scheduler stops marking it due every tick and re-pulling a full
///     snapshot), and
///   * the responder must NOT advance `synced_at` for the initiator — it
///     pulled nothing, and advancing it refreshes the responder's clock
///     for the initiator on every inbound session, starving the reverse
///     direction (`peers_due_for_resync` would never find the initiator
///     overdue under sustained activity).

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn issue610_only_the_puller_records_synced_at() {
    use crate::sync_protocol::{SyncOrchestrator, SyncState};

    const DEV_A: &str = "DEV610A";
    const DEV_B: &str = "DEV610B";
    const BLOCK_B: &str = "01HZ610BLKBXXXXXXXXXXXXXXX";
    let space = agaric_engine::loro::doc_key::DocKey::from_stored("01HZ610SPACEXXXXXXXXXXXXXX");

    let (pool_a, _dir_a) = test_pool().await;
    let (pool_b, _dir_b) = test_pool().await;
    let mat_a = Materializer::new(pool_a.clone());
    let mat_b = Materializer::new(pool_b.clone());
    let state_b = std::sync::Arc::clone(mat_b.loro_state());

    // Mutually paired; both peer rows start with synced_at = NULL.
    peer_refs::upsert_peer_ref(&pool_a, DEV_B).await.unwrap();
    peer_refs::upsert_peer_ref(&pool_b, DEV_A).await.unwrap();

    // Only B has state to stream (B is the puller's source this session).
    make_local_edit_602(
        &pool_b,
        &mat_b,
        &state_b,
        DEV_B,
        &space,
        BLOCK_B,
        "edit from device B",
        1_736_942_401_000,
    )
    .await;

    // ── Session: A initiates (pulls from B); B responds (streams) ────
    let mut init_a = SyncOrchestrator::new(
        pool_a.clone(),
        DEV_A.into(),
        std::sync::Arc::new(mat_a.clone()),
    )
    .with_expected_remote_id(DEV_B.into());
    let mut resp_b = SyncOrchestrator::new(
        pool_b.clone(),
        DEV_B.into(),
        std::sync::Arc::new(mat_b.clone()),
    )
    .with_expected_remote_id(DEV_A.into());
    pump_full_session_602(&mut init_a, &mut resp_b).await;

    assert_eq!(
        init_a.session().state,
        SyncState::Complete,
        "initiator must complete the pull session"
    );
    assert_eq!(
        resp_b.session().state,
        SyncState::Complete,
        "responder must complete the pull session"
    );

    // Initiator A PULLED B's state → must have recorded synced_at[B].
    let a_view_of_b = peer_refs::get_peer_ref(&pool_a, DEV_B)
        .await
        .unwrap()
        .expect("A's peer row for B must exist");
    assert!(
        a_view_of_b.synced_at.is_some(),
        "#610: the initiator (puller) must record synced_at after pulling the \
         peer's state (pre-#610 it stayed NULL → re-pulled a full snapshot every tick)"
    );

    // Responder B STREAMED to A and pulled nothing → must NOT advance synced_at[A].
    let b_view_of_a = peer_refs::get_peer_ref(&pool_b, DEV_A)
        .await
        .unwrap()
        .expect("B's peer row for A must exist");
    assert!(
        b_view_of_a.synced_at.is_none(),
        "#610: the responder (streamer) must NOT advance synced_at — it pulled \
         nothing this session; advancing it (the pre-#610 bug) starves the reverse direction"
    );

    // Consequence: the reverse direction is still 'due' — B will pull A's
    // state on its next scheduled tick (this is how A's edits reach B).
    let scheduler = crate::sync_scheduler::SyncScheduler::default();
    let b_peers = peer_refs::list_peer_refs(&pool_b).await.unwrap();
    assert!(
        scheduler
            .peers_due_for_resync(&b_peers)
            .iter()
            .any(|p| p == DEV_A),
        "#610: B must still consider A due for resync (reverse direction not starved)"
    );

    mat_a.shutdown();
    mat_b.shutdown();
}

/// A responder-only device records its progress in `streamed_at`,
/// and the puller-only `synced_at` rule survives intact.
///
/// The sibling of `issue610_only_the_puller_records_synced_at`, and the same
/// session shape. A session is one-directional, `synced_at`/`last_hash` are
/// written by the puller and `last_address` by the initiator, so without its own
/// column a device that only ever succeeds as RESPONDER would write no progress
/// at all, and the device list would say "never synced" about a peer it is
/// demonstrably syncing with.
///
/// The stream is recorded in its own column. This pins all three halves of
/// that being correct:
///   * the responder stamps `streamed_at` (the bookkeeping gap is closed),
///   * the responder still does NOT advance `synced_at` (the puller rule holds —
///     this is the assertion that would catch a "just stamp synced_at" fix),
///   * the scheduler still finds the initiator due from the responder's side
///     (a `streamed_at`-aware scheduler would be the reverse-direction starvation
///     under a new column name).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn issue4084_responder_only_device_records_streamed_at() {
    use crate::sync_protocol::{SyncOrchestrator, SyncState};

    const DEV_A: &str = "DEV4084A";
    const DEV_B: &str = "DEV4084B";
    const BLOCK_B: &str = "01HZ4084BLKBXXXXXXXXXXXXXX";
    let space = agaric_engine::loro::doc_key::DocKey::from_stored("01HZ4084SPACEXXXXXXXXXXXXX");

    let (pool_a, _dir_a) = test_pool().await;
    let (pool_b, _dir_b) = test_pool().await;
    let mat_a = Materializer::new(pool_a.clone());
    let mat_b = Materializer::new(pool_b.clone());
    let state_b = std::sync::Arc::clone(mat_b.loro_state());

    peer_refs::upsert_peer_ref(&pool_a, DEV_B).await.unwrap();
    peer_refs::upsert_peer_ref(&pool_b, DEV_A).await.unwrap();

    // Only B has state, so A pulls and B streams — the responder-only shape.
    make_local_edit_602(
        &pool_b,
        &mat_b,
        &state_b,
        DEV_B,
        &space,
        BLOCK_B,
        "edit from device B",
        1_736_942_401_000,
    )
    .await;

    let before_ms = agaric_store::db::now_ms();

    let mut init_a = SyncOrchestrator::new(
        pool_a.clone(),
        DEV_A.into(),
        std::sync::Arc::new(mat_a.clone()),
    )
    .with_expected_remote_id(DEV_B.into());
    let mut resp_b = SyncOrchestrator::new(
        pool_b.clone(),
        DEV_B.into(),
        std::sync::Arc::new(mat_b.clone()),
    )
    .with_expected_remote_id(DEV_A.into());
    pump_full_session_602(&mut init_a, &mut resp_b).await;

    assert_eq!(init_a.session().state, SyncState::Complete);
    assert_eq!(resp_b.session().state, SyncState::Complete);

    let after_ms = agaric_store::db::now_ms();

    // ── Responder B: streamed to A, pulled nothing ──────────────────
    let b_view_of_a = peer_refs::get_peer_ref(&pool_b, DEV_A)
        .await
        .unwrap()
        .expect("B's peer row for A must exist");
    let streamed = b_view_of_a.streamed_at.expect(
        "#4084: the responder must record streamed_at — without it a \
         responder-only device writes no progress at all and reads as \
         'never synced' forever",
    );
    assert!(
        (before_ms..=after_ms).contains(&streamed),
        "streamed_at must be stamped during this session: {streamed} not in \
         {before_ms}..={after_ms}"
    );
    assert!(
        b_view_of_a.synced_at.is_none(),
        "#610 still holds: the streamer must NOT advance synced_at. Stamping it \
         here would starve the reverse direction, which is exactly why #4084 \
         needed a separate column"
    );

    // ── Initiator A: pulled from B, streamed nothing ────────────────
    let a_view_of_b = peer_refs::get_peer_ref(&pool_a, DEV_B)
        .await
        .unwrap()
        .expect("A's peer row for B must exist");
    assert!(
        a_view_of_b.synced_at.is_some(),
        "#610: the puller records synced_at"
    );
    assert!(
        a_view_of_b.streamed_at.is_none(),
        "the puller streamed nothing this session, so streamed_at stays NULL — \
         the two columns record two different directions, not one event twice"
    );

    // ── The scheduler must be unmoved by streamed_at ────────────────
    let scheduler = crate::sync_scheduler::SyncScheduler::default();
    let b_peers = peer_refs::list_peer_refs(&pool_b).await.unwrap();
    assert!(
        scheduler
            .peers_due_for_resync(&b_peers)
            .iter()
            .any(|p| p == DEV_A),
        "#4084/#610: a fresh streamed_at must NOT suppress B's own resync toward \
         A. Under sustained one-way activity A refreshes B's streamed_at every \
         tick, so a streamed_at-aware scheduler would never find A overdue — \
         #610's starvation wearing a new column name"
    );

    mat_a.shutdown();
    mat_b.shutdown();
}

/// The OTHER puller path: an initiator whose peer has an EMPTY
/// registry still records `synced_at`.
///
/// When the responder has no registered spaces, `head_exchange_outgoing_loro`
/// short-circuits straight to `SyncComplete` (no streaming phase), so the
/// initiator reaches the `SyncComplete`-receive arm with
/// `streamed_to_peer == false` and records via that arm's `!streamed_to_peer`
/// branch (the normal pull records via the `is_last` LoroSync arm instead).
/// This is the deliberately-preserved sub-case; without it a fresh peer
/// would leave the initiator perpetually "due". A regression that dropped
/// recording on the short-circuit branch would otherwise go undetected.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn issue610_empty_registry_initiator_records_via_synccomplete() {
    use crate::sync_protocol::{SyncOrchestrator, SyncState};

    const DEV_A: &str = "DEV610EA";
    const DEV_B: &str = "DEV610EB";
    const BLOCK_A: &str = "01HZ610EBLKAXXXXXXXXXXXXXX";
    let space = agaric_engine::loro::doc_key::DocKey::from_stored("01HZ610ESPACEXXXXXXXXXXXXX");

    let (pool_a, _dir_a) = test_pool().await;
    let (pool_b, _dir_b) = test_pool().await;
    let mat_a = Materializer::new(pool_a.clone());
    let mat_b = Materializer::new(pool_b.clone());
    let state_a = std::sync::Arc::clone(mat_a.loro_state());

    peer_refs::upsert_peer_ref(&pool_a, DEV_B).await.unwrap();
    peer_refs::upsert_peer_ref(&pool_b, DEV_A).await.unwrap();

    // Only A has state; B's Loro registry stays EMPTY, so B short-circuits
    // straight to SyncComplete (no LoroSync stream) — the path under test.
    make_local_edit_602(
        &pool_a,
        &mat_a,
        &state_a,
        DEV_A,
        &space,
        BLOCK_A,
        "edit from device A",
        1_736_942_400_000,
    )
    .await;

    // ── Session: A initiates; B (empty) responds via SyncComplete ────
    let mut init_a = SyncOrchestrator::new(
        pool_a.clone(),
        DEV_A.into(),
        std::sync::Arc::new(mat_a.clone()),
    )
    .with_expected_remote_id(DEV_B.into());
    let mut resp_b = SyncOrchestrator::new(
        pool_b.clone(),
        DEV_B.into(),
        std::sync::Arc::new(mat_b.clone()),
    )
    .with_expected_remote_id(DEV_A.into());
    pump_full_session_602(&mut init_a, &mut resp_b).await;

    assert_eq!(
        init_a.session().state,
        SyncState::Complete,
        "initiator must complete against an empty-registry responder"
    );
    assert_eq!(
        resp_b.session().state,
        SyncState::Complete,
        "empty-registry responder must complete via the SyncComplete short-circuit"
    );

    // Initiator A reached the SyncComplete arm with streamed_to_peer=false
    // (B never streamed) → it must have recorded synced_at[B] via the
    // `!streamed_to_peer` branch.
    let a_view_of_b = peer_refs::get_peer_ref(&pool_a, DEV_B)
        .await
        .unwrap()
        .expect("A's peer row for B must exist");
    assert!(
        a_view_of_b.synced_at.is_some(),
        "#610: the initiator must record synced_at via the empty-registry \
         SyncComplete short-circuit branch (!streamed_to_peer)"
    );

    // B short-circuited (it streamed nothing and never reaches the
    // SyncComplete-receive arm) → it must not have recorded synced_at[A].
    let b_view_of_a = peer_refs::get_peer_ref(&pool_b, DEV_A)
        .await
        .unwrap()
        .expect("B's peer row for A must exist");
    assert!(
        b_view_of_a.synced_at.is_none(),
        "#610: the empty-registry responder must not record synced_at"
    );

    mat_a.shutdown();
    mat_b.shutdown();
}

/// The empty-stream short-circuit is a real session, and it records
/// the bookkeeping a real session owes.
///
/// Same shape as `issue610_empty_registry_initiator_records_via_synccomplete`
/// (B's registry is empty, so B replies `SyncComplete` straight out of
/// `head_exchange_outgoing_loro` without ever entering `StreamingOps`), but
/// asserted from **B's** side, which that test only ever checked a negative on.
///
/// The short-circuit returns *before* `streamed_to_peer = true` and before the
/// `SyncComplete`-receive arm that carries every other completion's
/// bookkeeping, so without its own write it would record nothing whatsoever: no
/// `streamed_at`, no `synced_at`, no `loro_vv_bytes`. A device whose sessions all
/// take this branch — a fresh install, or one whose spaces the freshness gate
/// keeps refusing — would complete session after session while its `peer_refs`
/// row stayed as blank as a peer it had never met.
///
/// Which column it writes is the substance, not a detail:
///   * `streamed_at` — this is the responder half; the peer pulled from us,
///     and got zero bytes, but it pulled.
///   * NOT `synced_at` — we received no state at all, and `synced_at` is the
///     scheduler's only staleness input (`peers_due_for_resync`). A responder
///     stamping it on every inbound session never finds the initiator overdue:
///     the reverse-direction starvation, re-entered through the short-circuit.
/// The negative assertion is the load-bearing one — a "just stamp synced_at"
/// fix passes every positive check below and re-opens the starvation.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn issue4096_empty_stream_short_circuit_records_streamed_at() {
    use crate::sync_protocol::{SyncOrchestrator, SyncState};

    const DEV_A: &str = "DEV4096A";
    const DEV_B: &str = "DEV4096B";
    const BLOCK_A: &str = "01HZ4096BLKAXXXXXXXXXXXXXX";
    let space = agaric_engine::loro::doc_key::DocKey::from_stored("01HZ4096SPACEXXXXXXXXXXXXX");

    let (pool_a, _dir_a) = test_pool().await;
    let (pool_b, _dir_b) = test_pool().await;
    let mat_a = Materializer::new(pool_a.clone());
    let mat_b = Materializer::new(pool_b.clone());
    let state_a = std::sync::Arc::clone(mat_a.loro_state());

    peer_refs::upsert_peer_ref(&pool_a, DEV_B).await.unwrap();
    peer_refs::upsert_peer_ref(&pool_b, DEV_A).await.unwrap();

    // Only A has state. B's Loro registry stays EMPTY and B's op_log holds no
    // audit records either, so B takes the `messages.is_empty() &&
    // op_batches.is_empty()` short-circuit — the path under test.
    make_local_edit_602(
        &pool_a,
        &mat_a,
        &state_a,
        DEV_A,
        &space,
        BLOCK_A,
        "edit from device A",
        1_736_942_400_000,
    )
    .await;

    let before_ms = agaric_store::db::now_ms();

    let mut init_a = SyncOrchestrator::new(
        pool_a.clone(),
        DEV_A.into(),
        std::sync::Arc::new(mat_a.clone()),
    )
    .with_expected_remote_id(DEV_B.into());
    let mut resp_b = SyncOrchestrator::new(
        pool_b.clone(),
        DEV_B.into(),
        std::sync::Arc::new(mat_b.clone()),
    )
    .with_expected_remote_id(DEV_A.into());
    pump_full_session_602(&mut init_a, &mut resp_b).await;

    assert_eq!(
        resp_b.session().state,
        SyncState::Complete,
        "the empty-registry responder must complete via the short-circuit — \
         without a completed session there is no bookkeeping question to answer"
    );
    assert_eq!(init_a.session().state, SyncState::Complete);
    assert_eq!(
        init_a.session().ops_received,
        0,
        "the short-circuit must have shipped nothing: this is the EMPTY-stream \
         path, not a one-message stream"
    );

    let after_ms = agaric_store::db::now_ms();

    let b_view_of_a = peer_refs::get_peer_ref(&pool_b, DEV_A)
        .await
        .unwrap()
        .expect("B's peer row for A must exist");

    // ── What it must record ─────────────────────────────────────────
    let streamed = b_view_of_a.streamed_at.expect(
        "#4096: the empty-stream short-circuit completes a session, so it must \
         record one. Before the fix it returned before `streamed_to_peer = true` \
         and before the SyncComplete arm, leaving peer_refs completely untouched \
         — a device whose every session takes this branch reads as 'never \
         synced' forever",
    );
    assert!(
        (before_ms..=after_ms).contains(&streamed),
        "streamed_at must be stamped during THIS session, not inherited from an \
         earlier one: {streamed} not in {before_ms}..={after_ms}"
    );
    assert!(
        peer_refs::get_loro_vv_bytes(&pool_b, DEV_A)
            .await
            .unwrap()
            .is_some(),
        "#4096/#2502: the session completed, so the frontier A advertised in its \
         HeadExchange is a valid export floor for next time. Dropping it on this \
         branch is what leaves the short-circuit re-deriving from nothing"
    );

    // ── What it must NOT record ─────────────────────────────────────
    assert!(
        b_view_of_a.synced_at.is_none(),
        "#4096/#610: B pulled NOTHING this session — it only answered. Stamping \
         synced_at here is not a display change, it is a scheduling change: \
         `peers_due_for_resync` reads synced_at and only synced_at, so a \
         responder refreshing it every inbound session never finds the initiator \
         overdue. That is #610's starvation, re-entered through the short-circuit"
    );
    assert!(
        b_view_of_a.last_hash.is_none(),
        "last_hash is the pulled frontier and B pulled nothing; writing it would \
         mean recording the pull that did not happen"
    );

    // ── And the scheduler must be unmoved by the new stamp ──────────
    let scheduler = crate::sync_scheduler::SyncScheduler::default();
    let b_peers = peer_refs::list_peer_refs(&pool_b).await.unwrap();
    assert!(
        scheduler
            .peers_due_for_resync(&b_peers)
            .iter()
            .any(|p| p == DEV_A),
        "#4096/#4084: a fresh streamed_at must not suppress B's own pull toward \
         A — the reverse direction is exactly how A's edits reach B"
    );

    // ── The initiator's own halves stay with the puller ─────────────
    let a_view_of_b = peer_refs::get_peer_ref(&pool_a, DEV_B)
        .await
        .unwrap()
        .expect("A's peer row for B must exist");
    assert!(
        a_view_of_b.synced_at.is_some(),
        "#610: A pulled (an empty state is still a state), so A records synced_at"
    );
    assert!(
        a_view_of_b.streamed_at.is_none(),
        "A streamed nothing — the two columns record two directions, not one \
         event twice"
    );

    mat_a.shutdown();
    mat_b.shutdown();
}

/// Incremental sync (#87 §10.5): when the initiator advertises a
/// per-space Loro version vector in `HeadExchange`, the responder ships a
/// delta `Update` (the ops since that vv) instead of a full `Snapshot`. A
/// space the initiator did not advertise — or an older peer that sends no
/// vvs — still gets a full `Snapshot`. This is what ends the
/// full-snapshot-every-session churn (`prepare_outgoing` was hardcoded
/// `peer_vv=None` before).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn head_exchange_streams_update_when_initiator_advertises_vv() {
    use crate::sync_protocol::SyncOrchestrator;
    use crate::sync_protocol::loro_sync_types::LoroSyncMessage;
    use crate::sync_protocol::types::{DeviceHead, SpaceVersionVector};

    const DEV_A: &str = "DEVVVA";
    const DEV_B: &str = "DEVVVB";
    const BLOCK_A: &str = "01HZVVBLKAXXXXXXXXXXXXXXXX";
    const BLOCK_B: &str = "01HZVVBLKBXXXXXXXXXXXXXXXX";
    let space = agaric_engine::loro::doc_key::DocKey::from_stored("01HZVVSPACEXXXXXXXXXXXXXXX");

    let (pool_a, _dir_a) = test_pool().await;
    let (pool_b, _dir_b) = test_pool().await;
    let mat_a = Materializer::new(pool_a.clone());
    let mat_b = Materializer::new(pool_b.clone());
    let state_a = std::sync::Arc::clone(mat_a.loro_state());
    let state_b = std::sync::Arc::clone(mat_b.loro_state());

    peer_refs::upsert_peer_ref(&pool_b, DEV_A).await.unwrap();

    // Both devices have an edit in the space, so A holds a non-empty vv to
    // advertise and B holds an op A is missing (the delta).
    make_local_edit_602(
        &pool_a,
        &mat_a,
        &state_a,
        DEV_A,
        &space,
        BLOCK_A,
        "a",
        1_736_942_400_000,
    )
    .await;
    make_local_edit_602(
        &pool_b,
        &mat_b,
        &state_b,
        DEV_B,
        &space,
        BLOCK_B,
        "b",
        1_736_942_401_000,
    )
    .await;

    let a_vv = {
        let mut g = state_a.registry.for_doc(&space, DEV_A).expect("space A");
        g.engine_mut().version_vector()
    };
    let head = DeviceHead {
        device_id: DEV_A.into(),
        seq: 1,
        hash: String::new(),
    };

    // Case 1: initiator advertises its vv → responder streams an Update.
    let mut resp = SyncOrchestrator::new(
        pool_b.clone(),
        DEV_B.into(),
        std::sync::Arc::new(mat_b.clone()),
    )
    .with_expected_remote_id(DEV_A.into());
    let out = resp
        .handle_message(SyncMessage::HeadExchange {
            heads: vec![head.clone()],
            loro_vvs: vec![SpaceVersionVector {
                space_id: space.clone(),
                vv: a_vv.clone(),
            }],
            engine_format_version: agaric_engine::loro::engine::ENGINE_FORMAT_VERSION,
            op_log_replication: false,
            op_log_batch_chunked: false,
            pairing_proof: None,
            device_name: None,
            sender_device_id: None,
        })
        .await
        .expect("responder handle_message")
        .expect("responder must reply with a LoroSync");
    match out {
        SyncMessage::LoroSync { msg, .. } => {
            assert!(
                matches!(&msg, LoroSyncMessage::Update { .. }),
                "responder must stream an incremental Update when the initiator \
                 advertised a vv, got {msg:?}"
            );
            // Round-trip: feed the Update into A's apply path and assert the
            // newly-live incremental apply converges (A gains B's block). The
            // Update's from_vv == A's own advertised vv, so the
            // reachability gate passes and the delta imports.
            let outcome = crate::sync_protocol::loro_sync::apply_remote(
                &pool_a,
                &state_a.registry,
                DEV_A,
                msg,
            )
            .await
            .expect("A must apply the responder's incremental Update");
            assert!(
                matches!(
                    outcome,
                    crate::sync_protocol::loro_sync::ApplyOutcome::Imported { .. }
                ),
                "A must import the Update (its own from_vv is reachable), got {outcome:?}"
            );
            let got: Option<String> = sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
                .bind(BLOCK_B)
                .fetch_optional(&pool_a)
                .await
                .unwrap();
            assert_eq!(
                got.as_deref(),
                Some("b"),
                "A must converge: the responder's block lands in A's DB via the incremental Update"
            );
        }
        other => panic!("expected LoroSync, got {other:?}"),
    }

    // Case 2: no advertised vv (older peer / fresh space) → full Snapshot.
    let mut resp2 = SyncOrchestrator::new(
        pool_b.clone(),
        DEV_B.into(),
        std::sync::Arc::new(mat_b.clone()),
    )
    .with_expected_remote_id(DEV_A.into());
    let out2 = resp2
        .handle_message(SyncMessage::HeadExchange {
            heads: vec![head],
            loro_vvs: vec![],
            engine_format_version: agaric_engine::loro::engine::ENGINE_FORMAT_VERSION,
            op_log_replication: false,
            op_log_batch_chunked: false,
            pairing_proof: None,
            device_name: None,
            sender_device_id: None,
        })
        .await
        .expect("responder handle_message")
        .expect("responder must reply with a LoroSync");
    match out2 {
        SyncMessage::LoroSync { msg, .. } => assert!(
            matches!(msg, LoroSyncMessage::Snapshot { .. }),
            "responder must fall back to a full Snapshot when no vv is \
             advertised, got {msg:?}"
        ),
        other => panic!("expected LoroSync, got {other:?}"),
    }

    mat_a.shutdown();
    mat_b.shutdown();
}

// ======================================================================
// Fresh device (empty op_log) must not be rejected as self-sync
// ======================================================================

/// a freshly paired device with ZERO local ops sends
/// `HeadExchange { heads: [] }` (`get_local_heads` on an empty op_log).
/// A responder that derived `remote_id` from the advertised heads would
/// get `""` and reject the session as "cannot sync with self", so a
/// brand-new device could not pull anything until it made a local edit.
///
/// This test drives a REAL fresh-device initiator orchestrator over an
/// in-memory wire against the full `handle_incoming_sync` responder
/// (where the rejection lived) and asserts:
///   1. the session is NOT rejected — both sides reach `Complete`,
///   2. data flows: the responder's seeded block lands in the
///      initiator's DB,
///   3. the responder records the session under the cert-CN identity
/// (fallback: the heads never identified the peer).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn issue778_fresh_device_empty_heads_completes_session_against_seeded_responder() {
    use crate::sync_protocol::{SyncOrchestrator, SyncState};

    const RESP_DEV: &str = "RESP778";
    const FRESH_DEV: &str = "FRESH778";
    const BLOCK: &str = "01HZ778BLKXXXXXXXXXXXXXXXX";
    let space = agaric_engine::loro::doc_key::DocKey::from_stored("01HZ778SPACEXXXXXXXXXXXXXX");

    // ── Responder: one seeded local edit ─────────────────────────────
    // `handle_incoming_sync` builds its orchestrator against the
    // process-global Loro state, so the RESPONDER owns the global
    // registry; the initiator gets its own leaked registry via the
    // two-registry `with_loro_state` test seam.
    let (resp_pool, _resp_dir) = test_pool().await;
    let resp_mat = Materializer::new(resp_pool.clone());
    let resp_state = std::sync::Arc::clone(resp_mat.loro_state());
    let resp_scheduler = Arc::new(SyncScheduler::new());
    let resp_sink: Arc<dyn SyncEventSink> = Arc::new(RecordingEventSink::new());

    peer_refs::upsert_peer_ref(&resp_pool, FRESH_DEV)
        .await
        .unwrap();
    make_local_edit_602(
        &resp_pool,
        &resp_mat,
        &resp_state,
        RESP_DEV,
        &space,
        BLOCK,
        "seeded on responder",
        1_736_942_400_000,
    )
    .await;

    // ── Initiator: completely fresh device — ZERO local ops ──────────
    let (init_pool, _init_dir) = test_pool().await;
    let init_mat = Materializer::new(init_pool.clone());
    peer_refs::upsert_peer_ref(&init_pool, RESP_DEV)
        .await
        .unwrap();

    // ── Wire the two sides together ──────────────────────────────────
    let harness = ServiceHarness::new().await;
    // Production shape: the handshake-authenticated key identifies the fresh
    // initiator, because its heads cannot — they are empty. It is a key the
    // peer cannot choose for itself.
    peer_refs::bind_endpoint_id(&resp_pool, FRESH_DEV, &client_key(&harness))
        .await
        .unwrap();

    let server_task = spawn_responder(
        &harness,
        resp_pool.clone(),
        RESP_DEV,
        resp_mat.clone(),
        resp_scheduler.clone(),
        resp_sink.clone(),
        Arc::new(AtomicBool::new(false)),
    );
    let mut client = harness.dial().await;

    // ── Drive the initiator (mirrors `run_sync_session`'s loop) ──────
    let init_sink: Arc<dyn SyncEventSink> = Arc::new(RecordingEventSink::new());
    let init_sink_box: Box<dyn SyncEventSink> = Box::new(init_sink.clone());
    let mut init_orch = SyncOrchestrator::new(
        init_pool.clone(),
        FRESH_DEV.into(),
        std::sync::Arc::new(init_mat.clone()),
    )
    .with_event_sink(init_sink_box)
    .with_expected_remote_id(RESP_DEV.into());

    let first = init_orch.start().await.expect("initiator start");
    match &first {
        SyncMessage::HeadExchange { heads, .. } => {
            assert!(
                heads.is_empty(),
                "#778 precondition: a fresh device's op_log yields EMPTY heads, got {heads:?}"
            );
        }
        other => panic!("initiator must start with HeadExchange, got {other:?}"),
    }
    send_sync_message(&mut client.send, &first).await.unwrap();

    while !init_orch.is_terminal() {
        let incoming = tokio::time::timeout(
            std::time::Duration::from_secs(20),
            recv_sync_message(&mut client.recv),
        )
        .await
        .expect("initiator timed out waiting for responder message")
        .expect("initiator wire recv");
        // The empty-heads failure signature: the responder's very first reply
        // is `Error("cannot sync with self")`.
        if let SyncMessage::Error { message } = &incoming {
            panic!("responder rejected the fresh-device session: {message}");
        }
        if let Some(resp) = init_orch
            .handle_message(incoming)
            .await
            .expect("initiator handle_message")
        {
            send_sync_message(&mut client.send, &resp).await.unwrap();
            while let Some(m) = init_orch.next_message() {
                send_sync_message(&mut client.send, &m).await.unwrap();
            }
        }
    }

    assert_eq!(
        init_orch.session().state,
        SyncState::Complete,
        "#778: the fresh-device initiator must complete the session"
    );

    // The responder enters the file-transfer phase after Complete and
    // waits for the initiator's FileRequest; closing the client side
    // ends that sub-flow (non-fatal by design) and lets the handler
    // return.
    // `finish` and not `conn.close`, for the reason `finish_session` documents:
    // closing would discard our own final frame before the peer read it.
    client
        .send
        .finish()
        .expect("the initiator finishes its stream");
    let resp_result = tokio::time::timeout(std::time::Duration::from_secs(20), server_task)
        .await
        .expect("responder task timed out")
        .expect("responder task panicked");
    assert!(
        resp_result.is_ok(),
        "responder must complete the fresh-device session, got {resp_result:?}"
    );

    // ── Data flowed: responder's block landed on the fresh device ────
    let content: Option<String> = sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
        .bind(BLOCK)
        .fetch_optional(&init_pool)
        .await
        .unwrap();
    assert_eq!(
        content.as_deref(),
        Some("seeded on responder"),
        "#778: the responder's seeded block must reach the fresh initiator's DB"
    );

    // ── the responder identified the session by the peer's key, not by its
    //    heads (which were empty), so the peer row is the one that key is
    //    bound to. ────────────────────────────────────────────────────────
    let peer = peer_refs::get_peer_ref(&resp_pool, FRESH_DEV)
        .await
        .unwrap()
        .expect("peer_refs row for the fresh device must exist on the responder");
    assert_eq!(
        peer.endpoint_id.as_deref(),
        Some(client_key(&harness).as_str()),
        "#778: the session must have been resolved through the bound key"
    );
    // The responder STREAMED its seeded block to the fresh initiator
    // and pulled nothing back, so it must NOT advance synced_at for that
    // peer — only the puller (here the initiator) records synced_at.
    assert!(
        peer.synced_at.is_none(),
        "#610: the responder (streamer) must NOT record synced_at for the \
         fresh device — it pulled nothing this session"
    );

    resp_mat.shutdown();
    init_mat.shutdown();
}

// ======================================================================
// A Loro snapshot past 64 MiB reaches the peer
// ======================================================================

/// A space whose Loro snapshot is past 64 MiB syncs (see the
/// `transport::session` module docs for the framing).
///
/// The responder's engine holds one block of text LZ4 cannot shrink, written
/// to the engine only: the session exports from the engine, and SQL rows would
/// add nothing but a materializer pass over the text. Both sides run the
/// production session code over real QUIC (`handle_incoming_sync` against
/// `run_sync_session`), and the text must land in the initiator's engine and
/// in its SQL.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_snapshot_past_the_old_frame_cap_syncs_over_quic_5761() {
    use crate::apply_host::ApplyHost;
    use crate::apply_host::test_support::RecordingApplyHost;
    use crate::sync_protocol::SyncState;
    use agaric_engine::loro::doc_key::DocKey;
    use agaric_engine::loro::shared::LoroState;

    const RESP_DEV: &str = "RESP5761";
    const INIT_DEV: &str = "INIT5761";
    const BLOCK: &str = "01HZ5761BLKXXXXXXXXXXXXXXX";
    /// A 64 MiB cap on Loro state, which the snapshot must exceed.
    const OLD_CAP_LORO_BYTES: usize = 64 * 1024 * 1024;
    const CONTENT_BYTES: usize = 48 * 1024 * 1024;
    let space = DocKey::from_stored("01HZ5761SPACEXXXXXXXXXXXXX");
    let timeout = std::time::Duration::from_secs(120);

    let content: String = {
        let mut x: u32 = 0x2545_F491;
        (0..CONTENT_BYTES)
            .map(|_| {
                x = x.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                char::from(33 + ((x >> 24) as u8 % 94))
            })
            .collect()
    };
    let resp_state = Arc::new(LoroState::new());
    resp_state
        .registry
        .for_doc(&space, RESP_DEV)
        .expect("the responder's engine")
        .engine_mut()
        .apply_create_block(BLOCK, "content", &content, None, 1)
        .expect("seed the block");
    let snapshot_len = resp_state
        .registry
        .for_doc(&space, RESP_DEV)
        .expect("the responder's engine")
        .engine_mut()
        .export_snapshot()
        .expect("export the snapshot")
        .len();
    assert!(
        snapshot_len > OLD_CAP_LORO_BYTES,
        "premise: the snapshot ({snapshot_len} bytes) must be past the old cap \
         ({OLD_CAP_LORO_BYTES} bytes)"
    );

    let (resp_pool, _resp_dir) = test_pool().await;
    let (init_pool, _init_dir) = test_pool().await;
    peer_refs::upsert_peer_ref(&init_pool, RESP_DEV)
        .await
        .unwrap();
    let harness = ServiceHarness::new().await;
    bind_client_as(&resp_pool, INIT_DEV, &harness).await;

    let resp_host: Arc<dyn ApplyHost> = Arc::new(RecordingApplyHost::with_loro_state(resp_state));
    let service = Arc::clone(&harness.service);
    let responder = tokio::spawn(async move {
        let session = service
            .accept()
            .await
            .expect("the accept loop does not error")
            .expect("the initiator is admitted")
            .establish()
            .await
            .expect("the initiator opens its stream");
        handle_incoming_sync(
            session,
            resp_pool,
            RESP_DEV.into(),
            resp_host,
            Arc::new(SyncScheduler::new()),
            Arc::new(RecordingEventSink::new()),
            Arc::new(AtomicBool::new(false)),
        )
        .await
    });

    let init_state = Arc::new(LoroState::new());
    let init_host: Arc<dyn ApplyHost> =
        Arc::new(RecordingApplyHost::with_loro_state(Arc::clone(&init_state)));
    let mut orch =
        SyncOrchestrator::new(init_pool.clone(), INIT_DEV.into(), Arc::clone(&init_host))
            .with_expected_remote_id(RESP_DEV.into());
    let sink: Arc<dyn SyncEventSink> = Arc::new(RecordingEventSink::new());
    let mut client = harness.dial().await;
    let initiated = tokio::time::timeout(
        timeout,
        run_sync_session(
            &mut orch,
            &mut client.send,
            &mut client.recv,
            &client.conn,
            &AtomicBool::new(false),
            &init_pool,
            &init_host,
            &sink,
        ),
    )
    .await
    .expect("the initiator's session timed out");
    let responded = tokio::time::timeout(timeout, responder)
        .await
        .expect("the responder's session timed out")
        .expect("the responder's session panicked");
    // The responder first: it is the side that refused the frame.
    assert!(responded.is_ok(), "the responder's session: {responded:?}");
    assert!(initiated.is_ok(), "the initiator's session: {initiated:?}");
    assert_eq!(
        orch.session().state,
        SyncState::Complete,
        "the pull completes"
    );

    let in_engine = init_state
        .registry
        .for_doc(&space, INIT_DEV)
        .expect("the initiator's engine")
        .engine_mut()
        .read_block_content(BLOCK)
        .expect("read the block");
    let in_sql: Option<String> = sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
        .bind(BLOCK)
        .fetch_optional(&init_pool)
        .await
        .unwrap();
    // Compared by hand: a failed `assert_eq!` would print 48 MiB twice.
    for (place, got) in [("engine", in_engine), ("SQL", in_sql)] {
        let got =
            got.unwrap_or_else(|| panic!("the block is missing from the initiator's {place}"));
        assert!(
            got == content,
            "the initiator's {place} holds {} bytes that differ from the {} sent",
            got.len(),
            content.len()
        );
    }
}

// ======================================================================
// Try_sync_with_peer returns bool reflecting cancel observation
// ======================================================================

/// Backoff early-exit returns false (no real session ran).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn try_sync_with_peer_returns_false_on_backoff_early_exit() {
    let (pool, _dir) = test_pool().await;
    let materializer = Materializer::new(pool.clone());
    let scheduler = Arc::new(SyncScheduler::new());
    let sink = Arc::new(RecordingEventSink::new());
    let event_sink: Arc<dyn SyncEventSink> = sink.clone();
    let cancel = AtomicBool::new(true); // pre-set, but early-exit must return false
    let harness = ServiceHarness::new().await;

    let peer = unreachable_peer("PEER_M46_BACK");
    let refs = vec![make_peer_ref("PEER_M46_BACK")];
    scheduler.record_failure("PEER_M46_BACK");
    assert!(!scheduler.may_retry("PEER_M46_BACK"));

    let apply_host_ctx_7193: std::sync::Arc<dyn crate::apply_host::ApplyHost> =
        std::sync::Arc::new(materializer.clone());
    let ctx = SyncSessionContext {
        pool: &pool,
        device_id: "LOCAL_M46_B",
        materializer: &apply_host_ctx_7193,
        scheduler: &scheduler,
        event_sink: &event_sink,
        cancel: &cancel,
        endpoint: &harness.client_endpoint,
        bind_prefix_len: None,
        relay_url: None,
    };
    let result = try_sync_with_peer(&ctx, &peer, &refs, None).await;

    assert!(!result, "backoff early-exit must return false, got true");
    materializer.shutdown();
}

// ======================================================================
// Shared cancel flag is not swallowed by an early-exiting sibling
// ======================================================================

/// Two peer tasks share a SINGLE cancel flag, as
/// Branch B spawns them (one `&AtomicBool` cloned into every task). A user
/// cancel is set, aimed at the still-running sibling. One peer exits early
/// (here: backoff gate, the same shape as lock contention / no endpoint id /
/// identity refusal) and its `CancelGuard` drops. The sibling MUST still
/// observe the cancel — the early-exiter must NOT store `false` over a
/// cancel it does not own.
///
/// Before the fix, `CancelGuard::drop` cleared the shared flag
/// unconditionally on every exit path, so the early-exiter would swallow
/// the cancel and the sibling would never see it — the round kept syncing
/// despite the user cancelling.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn cancel_637_early_exiter_does_not_swallow_sibling_cancel() {
    let (pool, _dir) = test_pool().await;
    let materializer = Materializer::new(pool.clone());
    let scheduler = Arc::new(SyncScheduler::new());
    let sink = Arc::new(RecordingEventSink::new());
    let event_sink: Arc<dyn SyncEventSink> = sink.clone();
    let harness = ServiceHarness::new().await;

    // The user has cancelled the round; the cancel is aimed at the still-
    // running sibling. This is the SHARED flag every per-peer task observes.
    let cancel = Arc::new(AtomicBool::new(true));

    // The early-exiting peer: put it in backoff so `try_sync_with_peer`
    // returns via the no-session early-exit path and drops its CancelGuard.
    let early_peer = unreachable_peer("PEER_EARLY_637");
    let early_refs = vec![make_peer_ref("PEER_EARLY_637")];
    scheduler.record_failure("PEER_EARLY_637");
    assert!(
        !scheduler.may_retry("PEER_EARLY_637"),
        "early peer must be in backoff"
    );

    // Run the early-exiter against the SHARED flag, exactly as a spawned
    // Branch-B task would (owned clones, `&AtomicBool` borrowed from the Arc).
    let early_handle = {
        let pool = pool.clone();
        let materializer = materializer.clone();
        let scheduler = scheduler.clone();
        let event_sink = event_sink.clone();
        let cancel = cancel.clone();
        let endpoint = harness.client_endpoint.clone();
        tokio::spawn(async move {
            let apply_host_ctx_7262: std::sync::Arc<dyn crate::apply_host::ApplyHost> =
                std::sync::Arc::new(materializer.clone());
            let ctx = SyncSessionContext {
                pool: &pool,
                device_id: "LOCAL_637",
                materializer: &apply_host_ctx_7262,
                scheduler: &scheduler,
                event_sink: &event_sink,
                cancel: &cancel,
                endpoint: &endpoint,
                bind_prefix_len: None,
                relay_url: None,
            };
            try_sync_with_peer(&ctx, &early_peer, &early_refs, None).await
        })
    };

    let early_was_cancelled = early_handle.await.unwrap();

    // The early-exiter ran no real session, so it reports false...
    assert!(
        !early_was_cancelled,
        "#637: early-exiter (backoff) must report false — it ran no session"
    );
    // ... and, crucially, it must NOT have cleared the shared cancel flag:
    // the sibling still needs to observe it.
    assert!(
        cancel.load(Ordering::Acquire),
        "#637: early-exiting sibling swallowed the user cancel — the still-running \
         peer would never observe it"
    );

    // Sanity: a sibling now reading the SAME shared flag (as it would inside
    // `run_sync_session`'s cancel check) still sees the cancel.
    assert!(
        cancel.load(Ordering::Acquire),
        "#637: sibling must still observe the cancel after the early-exiter tore down"
    );

    materializer.shutdown();
}

/// A cancel mid-session, while the peer has gone silent, ends the
/// session at once instead of at the 180 s receive clock, books nothing, and
/// leaves no live session or held lock. The task owns the cancel, so it resets
/// the flag on the way out.
///
/// The flag is clear when the receive starts, so a check made only before each
/// receive never sees it: the responder reads the opening frame and answers
/// nothing.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_cancel_mid_session_ends_the_wait_on_a_silent_peer_5739() {
    let (pool, _dir) = test_pool().await;
    let materializer = Materializer::new(pool.clone());
    let scheduler = Arc::new(SyncScheduler::new());
    let sink = Arc::new(RecordingEventSink::new());
    let event_sink: Arc<dyn SyncEventSink> = sink.clone();
    let harness = ServiceHarness::new().await;

    let (read_opening, opening_read) = tokio::sync::oneshot::channel();
    let responder = {
        let service = harness.service.clone();
        tokio::spawn(async move {
            let mut session = service
                .accept()
                .await
                .expect("the accept loop does not error")
                .expect("an inbound connection is admitted")
                .establish()
                .await
                .expect("the peer completes the handshake and opens its stream");
            recv_sync_message(&mut session.recv)
                .await
                .expect("the initiator's opening frame arrives");
            read_opening.send(()).expect("the test is waiting");
            // Hold the session open, silent, until the initiator has returned.
            tokio::time::sleep(std::time::Duration::from_secs(30)).await;
        })
    };

    let peer = discovered_service_peer("PEER_MID_5739", &harness);
    let refs = vec![make_peer_ref("PEER_MID_5739")];
    let cancel = AtomicBool::new(false);

    let apply_host: Arc<dyn crate::apply_host::ApplyHost> = Arc::new(materializer.clone());
    let ctx = SyncSessionContext {
        pool: &pool,
        device_id: "LOCAL_MID_5739",
        materializer: &apply_host,
        scheduler: &scheduler,
        event_sink: &event_sink,
        cancel: &cancel,
        endpoint: &harness.client_endpoint,
        bind_prefix_len: None,
        relay_url: None,
    };

    let (was_cancelled, latched) =
        tokio::time::timeout(std::time::Duration::from_secs(30), async {
            tokio::join!(try_sync_with_peer(&ctx, &peer, &refs, None), async {
                opening_read
                    .await
                    .expect("the responder reads the opening frame");
                scheduler.request_cancel(&cancel)
            })
        })
        .await
        .expect("a cancel must end a receive the peer never answers");
    responder.abort();

    assert!(latched, "the cancel lands on the live session");
    assert!(
        was_cancelled,
        "a session that observed the cancel reports it"
    );
    assert!(
        sink.events()
            .last()
            .is_some_and(|e| is_user_cancel(e, "PEER_MID_5739")),
        "the session ends as a user cancel, got {:?}",
        sink.events()
    );
    assert!(
        !cancel.load(Ordering::Acquire),
        "the owner resets the flag on exit"
    );
    assert_eq!(
        scheduler.failure_count("PEER_MID_5739"),
        0,
        "#2537: a cancelled session must NOT bump the scheduler failure count"
    );
    assert!(
        scheduler.may_retry("PEER_MID_5739"),
        "#2537: a cancelled session must NOT push the peer into backoff"
    );
    assert!(
        !scheduler.has_active_session(),
        "no live session is left behind"
    );
    assert!(
        scheduler
            .try_lock_peer(&peer_lock_key(peer.endpoint_id.unwrap()))
            .is_some(),
        "the per-peer lock is released"
    );

    materializer.shutdown();
}

/// A session that fails after connecting, here because the peer drops it
/// mid-session, ends its progress channel with exactly one terminal update. The
/// device row clears its progress only on a terminal update, so without one it
/// keeps showing the session and its Cancel. A cancel at the dial is
/// `a_cancel_during_the_dial_ends_it_and_books_nothing_5739`.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_failed_session_ends_its_progress_channel_5842() {
    const PEER: &str = "PEER_5842";
    let (pool, _dir) = test_pool().await;
    let materializer = Materializer::new(pool.clone());
    let scheduler = Arc::new(SyncScheduler::new());
    let event_sink: Arc<dyn SyncEventSink> = Arc::new(RecordingEventSink::new());
    let harness = ServiceHarness::new().await;

    let responder = {
        let service = harness.service.clone();
        tokio::spawn(async move {
            let mut session = service
                .accept()
                .await
                .expect("the accept loop does not error")
                .expect("an inbound connection is admitted")
                .establish()
                .await
                .expect("the peer completes the handshake and opens its stream");
            recv_sync_message(&mut session.recv)
                .await
                .expect("the initiator's opening frame arrives");
            drop(session);
        })
    };

    let peer = discovered_service_peer(PEER, &harness);
    let refs = vec![make_peer_ref(PEER)];
    let channel = Arc::new(RecordingEventSink::new());
    let channel_sink: Arc<dyn SyncEventSink> = channel.clone();
    scheduler.register_channel(PEER, Box::new(move |_base| channel_sink));
    let cancel = AtomicBool::new(false);

    let apply_host: Arc<dyn crate::apply_host::ApplyHost> = Arc::new(materializer.clone());
    let ctx = SyncSessionContext {
        pool: &pool,
        device_id: "LOCAL_5842",
        materializer: &apply_host,
        scheduler: &scheduler,
        event_sink: &event_sink,
        cancel: &cancel,
        endpoint: &harness.client_endpoint,
        bind_prefix_len: None,
        relay_url: None,
    };
    let was_cancelled = tokio::time::timeout(
        std::time::Duration::from_secs(30),
        try_sync_with_peer(&ctx, &peer, &refs, None),
    )
    .await
    .expect("a session the peer dropped must end promptly");
    responder.await.expect("the responder drops the session");
    assert!(!was_cancelled, "setup: no cancel was pending");
    assert_eq!(
        scheduler.failure_count(PEER),
        1,
        "setup: the session ran and failed against the peer"
    );

    // As `ChannelEventSink` sends each event to the device row.
    let channel_states: Vec<String> = channel
        .events()
        .into_iter()
        .map(|event| match event {
            SyncEvent::Progress { state, .. } => state,
            SyncEvent::Complete { .. } => "complete".into(),
            SyncEvent::Error { .. } => "error".into(),
            other => panic!("only op-sync events reach the channel here, got {other:?}"),
        })
        .collect();
    assert_eq!(channel_states, ["connecting", "exchanging_heads", "error"]);

    materializer.shutdown();
}

/// The owns-path post-run reset still happens when NO
/// cancel is pending. A real session is reached (live loopback) with the
/// cancel flag clear; after the session ends the flag remains clear — the
/// legitimate reset is preserved and nothing spuriously sets it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn cancel_637_owns_path_normal_reset_leaves_flag_clear() {
    let (pool, _dir) = test_pool().await;
    let materializer = Materializer::new(pool.clone());
    let scheduler = Arc::new(SyncScheduler::new());
    let sink = Arc::new(RecordingEventSink::new());
    let event_sink: Arc<dyn SyncEventSink> = sink.clone();
    let harness = ServiceHarness::new().await;

    // A live loopback responder that establishes the session and immediately
    // drops it. With cancel clear, `run_sync_session` sends its first message
    // then errors on the first recv against the closed connection — a real
    // session ran and FAILED, which is still the owns-path. It is deterministic:
    // the initiator's recv returns an error promptly rather than blocking.
    //
    // The session is *established* rather than refused on purpose. Dropping an
    // `AdmittedConnection` before `establish` is an implicit reject, which would
    // fail the initiator's dial instead — the connect-failure path, not the one
    // this test is about.
    let responder = {
        let service = harness.service.clone();
        tokio::spawn(async move {
            let session = service
                .accept()
                .await
                .expect("the accept loop does not error")
                .expect("an inbound connection is admitted")
                .establish()
                .await
                .expect("the peer completes the handshake and opens its stream");
            drop(session);
        })
    };

    let peer = discovered_service_peer("PEER_637_NORM", &harness);
    let refs = vec![make_peer_ref("PEER_637_NORM")];

    // No cancel pending.
    let cancel = AtomicBool::new(false);

    let apply_host_ctx_7429: std::sync::Arc<dyn crate::apply_host::ApplyHost> =
        std::sync::Arc::new(materializer.clone());
    let ctx = SyncSessionContext {
        pool: &pool,
        device_id: "LOCAL_637_NORM",
        materializer: &apply_host_ctx_7429,
        scheduler: &scheduler,
        event_sink: &event_sink,
        cancel: &cancel,
        endpoint: &harness.client_endpoint,
        bind_prefix_len: None,
        relay_url: None,
    };

    let was_cancelled = tokio::time::timeout(
        std::time::Duration::from_secs(30),
        try_sync_with_peer(&ctx, &peer, &refs, None),
    )
    .await
    .expect("try_sync_with_peer must complete within timeout");

    // No cancel was set, so nothing to observe.
    assert!(
        !was_cancelled,
        "#637 normal-reset: with no cancel pending the call must report false"
    );
    // The owns-path reset runs and leaves the flag clear (it was never set).
    assert!(
        !cancel.load(Ordering::Acquire),
        "#637 normal-reset: the post-run reset must leave the flag clear"
    );

    responder.abort();
    materializer.shutdown();
}

/// The daemon-loop's "break on cancel" pattern must stop at the
/// first peer that reports cancellation.
///
/// Calls the production `run_sequential_sync_round` helper (extracted
/// from Branch C of `daemon_loop`) with a stub that returns `true` on
/// the first peer. A mutation to the real break logic inside
/// `run_sequential_sync_round` would cause this test to fail.
///
/// (Branch B does not follow this shape — it dispatches
/// peers concurrently via `JoinSet`, and each ends on a cancel by itself.
/// The bool→break contract this test pins down is the
/// authoritative shape for Branch C.)
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn daemon_loop_breaks_round_when_cancel_observed_during_first_peer() {
    let peer_ids: Vec<String> = vec![
        "PEER_1".to_string(),
        "PEER_2".to_string(),
        "PEER_3".to_string(),
    ];

    let visited = std::sync::Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
    let visited2 = visited.clone();

    // PEER_1 signals cancel; PEER_2 and PEER_3 must never be reached.
    let was_cancelled = run_sequential_sync_round(&peer_ids, |pid| {
        visited2.lock().unwrap().push(pid.clone());
        async move { pid == "PEER_1" }
    })
    .await;

    assert!(
        was_cancelled,
        "run_sequential_sync_round must return true when first peer cancels"
    );
    assert_eq!(
        visited.lock().unwrap().clone(),
        vec!["PEER_1".to_string()],
        "daemon loop must break after the first peer reports cancellation; \
         got visited peers {:?}",
        visited.lock().unwrap().clone()
    );
}

/// When no peer reports cancellation, `run_sequential_sync_round`
/// must visit all peers in the round (regression guard against an over-eager break).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn daemon_loop_visits_all_peers_when_no_cancel_observed() {
    let peer_ids: Vec<String> = vec![
        "PEER_A".to_string(),
        "PEER_B".to_string(),
        "PEER_C".to_string(),
    ];

    let visited = std::sync::Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
    let visited2 = visited.clone();

    let was_cancelled = run_sequential_sync_round(&peer_ids, |pid| {
        visited2.lock().unwrap().push(pid);
        async move { false }
    })
    .await;

    assert!(
        !was_cancelled,
        "run_sequential_sync_round must return false when no peer cancels"
    );
    assert_eq!(
        visited.lock().unwrap().clone(),
        vec![
            "PEER_A".to_string(),
            "PEER_B".to_string(),
            "PEER_C".to_string()
        ],
        "when no peer reports cancellation, all peers in the round must be visited"
    );
}

/// Dormant-waiter race vs. immediate shutdown.
///
/// The daemon starts dormant (no peers in pool). We then race two events:
/// (1) a pair-arrival notification (insert peer + `scheduler.notify_change()`)
/// and (2) `daemon.shutdown()` firing essentially simultaneously. The daemon's
/// `select!` arms must accept either ordering cleanly:
///
/// - If the notify is consumed first: the dormant path transitions into
///   `daemon_loop`, which then observes the cancel flag on the very next
///   iteration and returns Ok.
/// - If the shutdown is consumed first: the dormant path simply exits
///   without ever entering `daemon_loop`.
///
/// In either case:
///
/// (a) The daemon task must `await` cleanly within a bounded timeout —
///     no hang, no panic, no leaked listener.
/// (b) The peer row inserted by the pair event must persist in `peer_refs`
///     (regardless of which branch won). This is the "no data loss on
///     immediate shutdown" invariant: a confirm_pairing that lands and a
///     simultaneous shutdown must not erase the peer.
///
/// Pass-1 source: 06/F51. The previous tests (`dormant_daemon_wakes_on_pair_notification`,
/// `peers_appeared_*`) cover the happy paths but not this exact interleaving.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn dormant_waiter_races_pair_with_immediate_shutdown() {
    let (pool, _dir) = test_pool().await;
    let materializer = Materializer::new(pool.clone());
    let scheduler = Arc::new(SyncScheduler::new());
    let endpoint_secret = SecretKey::generate();
    let event_sink: Arc<dyn crate::sync_events::SyncEventSink> =
        Arc::new(RecordingEventSink::new());
    let cancel = Arc::new(AtomicBool::new(false));

    // Pre-condition: no peers, so the daemon enters its dormant waiter
    // branch on start.
    assert!(
        !super::peers_appeared(&pool).await,
        "pre-condition: pool must have no peers"
    );

    let daemon = SyncDaemon::start_if_peers_exist(
        pool.clone(),
        "DEV_LOCAL".into(),
        std::sync::Arc::new(materializer),
        scheduler.clone(),
        endpoint_secret,
        event_sink,
        cancel,
    )
    .await
    .unwrap();

    // Race the pair event against the shutdown. Both fire from the
    // current task with no `await` between them so the daemon's
    // `select!` arms see them in essentially arbitrary order.
    peer_refs::upsert_peer_ref(&pool, "PEER_RACE_L75")
        .await
        .unwrap();
    scheduler.notify_change();
    daemon.shutdown();

    // (a) The daemon task must exit cleanly within a bounded timeout
    // regardless of which `select!` arm won the race.
    let handle = daemon.handle;
    tokio::time::timeout(std::time::Duration::from_secs(10), async move {
        if let Some(h) = handle {
            let _ = h.await;
        }
    })
    .await
    .expect(
        "daemon must shut down within 10s when pair-notify and shutdown \
         race; a hang here means a select! arm leaks across the race window",
    );

    // (b) The peer row persists. Whichever branch of the race won, the
    // confirm_pairing-equivalent insert must not be erased by the
    // simultaneous shutdown.
    let peer = peer_refs::get_peer_ref(&pool, "PEER_RACE_L75")
        .await
        .unwrap();
    assert!(
        peer.is_some(),
        "peer inserted before shutdown must persist regardless of \
         which select! arm consumed first; got None"
    );
}

// ======================================================================
// N-device convergence over a REAL loopback QUIC socket
// ======================================================================

/// A single device's real-loopback fixture — its DB pool, materializer
/// and per-device Loro registry (the two-registry test seam: the
/// process-global registry cannot represent more than one device in one test
/// process).
///
/// Identity is not a field here: `run_one_real_loopback_session_2129` binds the
/// dialling key to the initiator's `peer_refs` row per session, which is a
/// re-bind the store explicitly permits and which preserves every other column.
///
/// The materializer is shut down via [`Device2141::flush_and_shutdown`] at test
/// end.
struct Device2141 {
    id: String,
    pool: SqlitePool,
    mat: Materializer,
    state: std::sync::Arc<agaric_engine::loro::shared::LoroState>,
    // Held only to keep the temp DB directory alive for the test's
    // lifetime; never read.
    _dir: TempDir,
}

impl Device2141 {
    async fn flush_and_shutdown(&self) {
        self.mat.flush_background().await.unwrap();
        self.mat.shutdown();
    }
}

/// Build N mutually-paired devices for real-loopback convergence tests.
/// Each device gets its own DB pool, materializer and `LoroState` registry (the
/// two-registry seam). Every ORDERED pair is paired via `upsert_peer_ref` so any device
/// can act as responder for any other (the responder rejects unknown peers); the
/// per-session key binding that row then needs is done by
/// `run_one_real_loopback_session_2129`.
///
/// This generalises the two-device setup that
/// `two_edited_devices_converge_over_real_loopback_tls` open-codes into an
/// N-device fixture, the reusable building block for the round-robin and
/// concurrent-role tests below.
async fn make_n_devices_2141(ids: &[&str]) -> Vec<Device2141> {
    let mut devices = Vec::with_capacity(ids.len());
    for id in ids {
        let (pool, dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());
        // The device's registry is its materializer's own
        // per-instance state (the process global is gone).
        let state = std::sync::Arc::clone(mat.loro_state());
        devices.push(Device2141 {
            id: (*id).to_string(),
            pool,
            mat,
            state,
            _dir: dir,
        });
    }

    // Mutually pair every ordered pair: device i must hold a peer_ref for
    // device j (j != i) so it accepts j as a peer in either role.
    for i in 0..devices.len() {
        for j in 0..devices.len() {
            if i == j {
                continue;
            }
            peer_refs::upsert_peer_ref(&devices[i].pool, &devices[j].id)
                .await
                .unwrap();
        }
    }

    devices
}

/// Run one full real-loopback session with `initiator` as the
/// initiator and `responder` as the responder, reusing the two-device session building
/// block. Returns the initiator's terminal `SyncState`.
async fn run_session_2141(
    initiator: &Device2141,
    responder: &Device2141,
) -> crate::sync_protocol::SyncState {
    run_one_real_loopback_session_2129(
        &initiator.pool,
        &initiator.mat,
        &initiator.id,
        &responder.pool,
        &responder.mat,
        &responder.id,
    )
    .await
}

/// Decode a device's engine version vector for `space`.
fn device_vv_2141(
    dev: &Device2141,
    space: &agaric_engine::loro::doc_key::DocKey,
) -> loro::VersionVector {
    let vv = {
        let mut g = dev.state.registry.for_doc(space, &dev.id).expect("space");
        g.engine_mut().version_vector()
    };
    loro::VersionVector::decode(&vv).expect("decode vv")
}

/// Keystone: N devices (N = 3, then N = 4) that each made a
/// DIVERGENT local edit converge over a REAL loopback TLS socket.
///
/// `two_edited_devices_converge_over_real_loopback_tls` proved
/// real-socket convergence for exactly TWO devices. This generalises that
/// to N > 2 to exercise the multi-peer fan-out: each device seeds a
/// distinct content block (plus, for richer coverage, the keystone's mix
/// of a typed property, a tag relationship, and a soft-delete spread
/// across devices), then we drive pairwise sessions around a ring for
/// several rounds — exactly like the proptest ring loops — until the
/// whole mesh is quiescent.
///
/// Asserts:
///   1. EVERY pairwise session reaches `SyncState::Complete` (never
///      `ResetRequired` — this is an incremental-reachable mesh, so a
///      snapshot fallback anywhere would be a regression),
///   2. after quiescence ALL N devices' SQL DBs hold EVERY device's
///      content block (full convergence, not just pairwise),
///   3. ALL N engines decode to the SAME `loro::VersionVector`.
///
/// Multi-thread runtime (real sockets need it); every socket op inside the
/// reused session helper is wrapped in a `tokio::time::timeout` so a hang
/// fails fast. Determinism: each session completes synchronously before
/// the next begins — no sleeps.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn issue2141_n_devices_converge_round_robin_over_real_loopback_tls() {
    use crate::sync_protocol::SyncState;
    use agaric_store::op::{AddTagPayload, OpPayload, SetPropertyPayload};

    // Run the same scenario for N = 3 and N = 4.
    for ids in [
        vec!["DEV2141A", "DEV2141B", "DEV2141C"],
        vec!["DEV2141W", "DEV2141X", "DEV2141Y", "DEV2141Z"],
    ] {
        let n = ids.len();
        let space = agaric_engine::loro::doc_key::DocKey::from_stored("01HZ2141SPACEXXXXXXXXXXXXX");
        let devices = make_n_devices_2141(&ids).await;

        // Each device makes a DISTINCT divergent content block. Block ids
        // are derived from the device index so they are unique + valid
        // 26-char ULIDs.
        let mut block_ids: Vec<String> = Vec::with_capacity(n);
        for (i, dev) in devices.iter().enumerate() {
            let block_id = format!("01HZ2141BLK{i:0>15}");
            block_ids.push(block_id.clone());
            make_local_edit_602(
                &dev.pool,
                &dev.mat,
                &dev.state,
                &dev.id,
                &space,
                &block_id,
                &format!("edit from {}", dev.id),
                1_736_942_400_000 + i64::try_from(i).unwrap() * 1_000,
            )
            .await;
        }

        // Richer coverage spread across devices (mirrors the two-device
        // keystone): device 0 adds a typed property on its block; device 1
        // adds a tag block + AddTag link on its block.
        let tag_block = "01HZ2141TAGBLKXXXXXXXXXXXX";
        apply_local_op_602(
            &devices[0].pool,
            &devices[0].mat,
            &devices[0].state,
            &devices[0].id,
            &space,
            OpPayload::SetProperty(SetPropertyPayload {
                block_id: agaric_core::ulid::BlockId::from_trusted(&block_ids[0]),
                key: "custom_rank".into(),
                value_text: None,
                value_num: Some(7.0),
                value_date: None,
                value_ref: None,
                value_bool: None,
                prior: None,
                value_list: None,
            }),
            1_736_942_500_000,
        )
        .await;
        apply_local_op_602(
            &devices[1].pool,
            &devices[1].mat,
            &devices[1].state,
            &devices[1].id,
            &space,
            OpPayload::CreateBlock(agaric_store::op::CreateBlockPayload {
                block_id: agaric_core::ulid::BlockId::from_trusted(tag_block),
                block_type: "tag".into(),
                parent_id: None,
                position: Some(2),
                index: None,
                content: "important".into(),
            }),
            1_736_942_500_100,
        )
        .await;
        apply_local_op_602(
            &devices[1].pool,
            &devices[1].mat,
            &devices[1].state,
            &devices[1].id,
            &space,
            OpPayload::AddTag(AddTagPayload {
                block_id: agaric_core::ulid::BlockId::from_trusted(&block_ids[1]),
                tag_id: agaric_core::ulid::BlockId::from_trusted(tag_block),
            }),
            1_736_942_500_200,
        )
        .await;

        // Drive pairwise sessions around a ring. Each round runs the
        // ordered pair (i, i+1 mod n) as initiator→responder. `n` rounds
        // is more than enough to fully propagate every device's edits all
        // the way around the ring.
        for _round in 0..n {
            for i in 0..n {
                let init = &devices[i];
                let resp = &devices[(i + 1) % n];
                let state = run_session_2141(init, resp).await;
                assert_eq!(
                    state,
                    SyncState::Complete,
                    "#2141 (N={n}): session {}->{} must complete incrementally \
                     (ResetRequired would mean an unexpected snapshot fallback)",
                    init.id,
                    resp.id,
                );
            }
        }

        // Convergence: every device's DB must hold every device's block.
        for dev in &devices {
            for (i, block_id) in block_ids.iter().enumerate() {
                let row: Option<String> =
                    sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
                        .bind(block_id)
                        .fetch_optional(&dev.pool)
                        .await
                        .unwrap();
                assert_eq!(
                    row.as_deref(),
                    Some(format!("edit from {}", devices[i].id).as_str()),
                    "#2141 (N={n}): device {} must hold block {block_id} \
                     authored by {}",
                    dev.id,
                    devices[i].id,
                );
            }
            // The typed property and tag link must have converged everywhere.
            let prop: Option<f64> = sqlx::query_scalar(
                "SELECT value_num FROM block_properties WHERE block_id = ? AND key = 'custom_rank'",
            )
            .bind(&block_ids[0])
            .fetch_optional(&dev.pool)
            .await
            .unwrap();
            assert_eq!(
                prop,
                Some(7.0),
                "#2141 (N={n}): device {} must hold the converged typed property",
                dev.id,
            );
            let tag: Option<String> = sqlx::query_scalar(
                "SELECT tag_id FROM block_tags WHERE block_id = ? AND tag_id = ?",
            )
            .bind(&block_ids[1])
            .bind(tag_block)
            .fetch_optional(&dev.pool)
            .await
            .unwrap();
            assert_eq!(
                tag.as_deref(),
                Some(tag_block),
                "#2141 (N={n}): device {} must hold the converged tag link",
                dev.id,
            );
        }

        // Convergence: every engine reached the SAME version vector.
        let vv0 = device_vv_2141(&devices[0], &space);
        for dev in &devices[1..] {
            assert_eq!(
                device_vv_2141(dev, &space),
                vv0,
                "#2141 (N={n}): device {} must converge to the same Loro \
                 version vector as device {}",
                dev.id,
                devices[0].id,
            );
        }

        for dev in &devices {
            dev.flush_and_shutdown().await;
        }
    }
}

/// Device B acts as RESPONDER (to A) and INITIATOR (to C)
/// CONCURRENTLY over two distinct real TLS connections.
///
/// The round-robin test runs strictly serial sessions. This one overlaps
/// two sessions that BOTH touch device B: an A→B session where B is the
/// responder, and a B→C session where B is the initiator, driven
/// concurrently with `tokio::join!`. It proves B's per-device registry and
/// DB serialize correctly across the two roles — both sessions complete
/// with no corruption, and afterwards all three devices converge.
///
/// Each of A, B, C seeds a distinct divergent block first. After the
/// concurrent A→B / B→C pair, A holds {A,B}, B holds {A,B,C}, and C holds
/// {B,C}. A final round of serial sessions then drives full convergence so
/// the version-vector equality assertion holds for all three.
///
/// Generous `tokio::time::timeout`s wrap every socket op (inside the reused
/// session helper) so a hang fails fast instead of wedging CI.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn issue2141_device_acts_as_responder_and_initiator_concurrently() {
    use crate::sync_protocol::SyncState;

    let space = agaric_engine::loro::doc_key::DocKey::from_stored("01HZ2141CONCSPACEXXXXXXXXX");
    let devices = make_n_devices_2141(&["DEV2141RA", "DEV2141RB", "DEV2141RC"]).await;
    let (a, b, c) = (&devices[0], &devices[1], &devices[2]);

    let block_a = "01HZ2141CONCBLKAXXXXXXXXXX";
    let block_b = "01HZ2141CONCBLKBXXXXXXXXXX";
    let block_c = "01HZ2141CONCBLKCXXXXXXXXXX";
    for (dev, block) in [(a, block_a), (b, block_b), (c, block_c)] {
        make_local_edit_602(
            &dev.pool,
            &dev.mat,
            &dev.state,
            &dev.id,
            &space,
            block,
            &format!("edit from {}", dev.id),
            1_736_942_400_000,
        )
        .await;
    }

    // Overlap the two sessions that both touch B: A→B (B is responder) and
    // B→C (B is initiator). Each session uses its own pair of real TLS
    // connections; B genuinely acts in both roles at once, exercising that
    // its registry + DB serialize cleanly under concurrent access.
    let (ab, bc) = tokio::join!(run_session_2141(a, b), run_session_2141(b, c));
    assert_eq!(
        ab,
        SyncState::Complete,
        "#2141 concurrent: A->B session (B as responder) must complete"
    );
    assert_eq!(
        bc,
        SyncState::Complete,
        "#2141 concurrent: B->C session (B as initiator) must complete"
    );

    // Drive full convergence with a serial ring so every device ends with
    // every block (the concurrent pair alone leaves A without C's block).
    for _round in 0..3 {
        for (init, resp) in [(a, b), (b, c), (c, a)] {
            let state = run_session_2141(init, resp).await;
            assert_eq!(
                state,
                SyncState::Complete,
                "#2141 concurrent: convergence session {}->{} must complete",
                init.id,
                resp.id,
            );
        }
    }

    // No corruption: all three DBs hold all three blocks.
    for dev in &devices {
        for block in [block_a, block_b, block_c] {
            let row: Option<String> = sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
                .bind(block)
                .fetch_optional(&dev.pool)
                .await
                .unwrap();
            assert!(
                row.is_some(),
                "#2141 concurrent: device {} must hold block {block} after convergence",
                dev.id,
            );
        }
    }

    // All three engines converge to the same version vector.
    let vv_a = device_vv_2141(a, &space);
    assert_eq!(
        device_vv_2141(b, &space),
        vv_a,
        "#2141 concurrent: B must converge to A's version vector"
    );
    assert_eq!(
        device_vv_2141(c, &space),
        vv_a,
        "#2141 concurrent: C must converge to A's version vector"
    );

    for dev in &devices {
        dev.flush_and_shutdown().await;
    }
}

// ======================================================================
// Failure-mode E2E over real loopback TLS
// ======================================================================

// The failure-mode harness is the `ServiceHarness` itself. Under QUIC the
// responder side is an `InboundSession` that only the service's admission path
// can mint, and it only exists once the peer has spoken. So the tests below spawn the real
// responder and keep the client side, which is the same freedom for everything
// they actually do: drop the connection mid-stream, or write a hand-built frame.

/// A connection dropped MID-STREAM surfaces as a bounded FAILURE,
/// not a hang, and a fresh session afterward recovers and converges.
///
/// The initiator sends its opening `HeadExchange`, then DROPS its
/// connection (simulating a WiFi drop / peer crash partway through the
/// exchange). The responder's session loop, blocked on the next recv, must
/// observe the closed socket and return an `Err` (a terminal failure) —
/// bounded by a test `tokio::time::timeout` so a true hang fails the test
/// rather than wedging it. We then run a clean session over a fresh
/// connection between the same two devices and assert it converges, proving
/// the drop left no poisoned state behind.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn issue2140_connection_drop_mid_stream_fails_then_recovers() {
    use crate::sync_protocol::SyncState;

    let space = agaric_engine::loro::doc_key::DocKey::from_stored("01HZ2140DROPSPACEXXXXXXXXX");
    let devices = make_n_devices_2141(&["DEV2140DA", "DEV2140DB"]).await;
    let (a, b) = (&devices[0], &devices[1]);

    make_local_edit_602(
        &a.pool,
        &a.mat,
        &a.state,
        &a.id,
        &space,
        "01HZ2140DROPBLKAXXXXXXXXXX",
        "edit from A",
        1_736_942_400_000,
    )
    .await;
    make_local_edit_602(
        &b.pool,
        &b.mat,
        &b.state,
        &b.id,
        &space,
        "01HZ2140DROPBLKBXXXXXXXXXX",
        "edit from B",
        1_736_942_401_000,
    )
    .await;

    let timeout = std::time::Duration::from_secs(20);

    // ── Drop mid-stream: A opens, sends HeadExchange, then disconnects ──
    let harness = ServiceHarness::new().await;
    bind_client_as(&b.pool, &a.id, &harness).await;
    let resp_handle = spawn_responder(
        &harness,
        b.pool.clone(),
        &b.id,
        b.mat.clone(),
        Arc::new(SyncScheduler::new()),
        Arc::new(RecordingEventSink::new()),
        Arc::new(AtomicBool::new(false)),
    );
    let mut client = harness.dial().await;

    // Send a valid opening HeadExchange so the responder is mid-session,
    // then drop the client connection.
    let heads = crate::sync_protocol::get_local_heads(&a.pool)
        .await
        .unwrap();
    tokio::time::timeout(
        timeout,
        send_sync_message(&mut client.send, &head_exchange(heads, None)),
    )
    .await
    .expect("send HeadExchange timed out")
    .expect("send HeadExchange");
    // Wait for the responder to answer before pulling the wire. `establish`
    // resolves on our FIRST frame, so a drop that races it is a dropped
    // handshake, not a dropped session — and this test is about the latter.
    let _first_reply = tokio::time::timeout(timeout, recv_sync_message(&mut client.recv))
        .await
        .expect("the responder must answer the HeadExchange")
        .expect("the responder's first reply");
    // Abruptly drop the connection mid-stream (no graceful close handshake).
    drop(client);

    // The responder must terminate with an Err (bounded), NOT hang.
    let resp_join = tokio::time::timeout(timeout, resp_handle)
        .await
        .expect("#2140: responder must not hang after a mid-stream drop")
        .expect("responder task panicked");
    assert!(
        resp_join.is_err(),
        "#2140: a mid-stream connection drop must surface as a session \
         failure (Err), got Ok"
    );
    drop(harness);

    // ── Recovery: a fresh full session must converge cleanly ────────────
    let state1 = run_session_2141(a, b).await;
    assert_eq!(
        state1,
        SyncState::Complete,
        "#2140: a fresh session after a drop must complete (A->B)"
    );
    let state2 = run_session_2141(b, a).await;
    assert_eq!(
        state2,
        SyncState::Complete,
        "#2140: a fresh session after a drop must complete (B->A)"
    );
    for dev in &devices {
        for block in ["01HZ2140DROPBLKAXXXXXXXXXX", "01HZ2140DROPBLKBXXXXXXXXXX"] {
            let row: Option<String> = sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
                .bind(block)
                .fetch_optional(&dev.pool)
                .await
                .unwrap();
            assert!(
                row.is_some(),
                "#2140 recovery: device {} must hold block {block} after recovery",
                dev.id,
            );
        }
    }

    for dev in &devices {
        dev.flush_and_shutdown().await;
    }
}

/// An OVERSIZED frame is rejected with a bounded error, no panic and no
/// hang.
///
/// QUIC has no frames of its own at this layer, so the cap is
/// `transport::session`'s own four-byte length prefix, and the guarantee is
/// stated where it matters: the announced length is checked BEFORE anything is
/// allocated for it. This test therefore announces an over-cap length and sends
/// no body at all — a receiver that allocated first would have to be reached
/// through the allocation to fail, and this one fails without it.
///
/// Duplicated one layer down by
/// `transport::session::tests::an_oversized_length_prefix_is_refused_before_allocating`,
/// which owns the framing contract; this one keeps the failure-mode acceptance
/// list complete at the daemon layer.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn issue2140_oversized_frame_is_rejected_with_bounded_error() {
    use crate::transport::MAX_FRAME_SIZE;

    let mut pair = quic_pair().await;
    let timeout = std::time::Duration::from_secs(5);

    // One byte over the cap, announced and never delivered.
    let announced = u32::try_from(MAX_FRAME_SIZE + 1).expect("the cap fits the frame prefix");
    pair.client
        .send
        .write_all(&announced.to_be_bytes())
        .await
        .expect("the length prefix is written");

    let recv_result = tokio::time::timeout(timeout, recv_sync_message(&mut pair.server.recv))
        .await
        .expect("#2140: an oversized recv must not hang");
    assert!(
        recv_result.is_err(),
        "#2140: the receiver must reject an announced length above MAX_FRAME_SIZE \
         with a bounded error, got Ok"
    );
}

/// Garbage / non-`SyncMessage` bytes are rejected by the receiver with a
/// bounded deserialize error, no panic and no hang.
///
/// The sender ships a correctly framed, in-cap payload whose body is not a
/// `SyncMessage`. `recv_sync_message` must surface a bounded error rather than
/// panicking or hanging. Written as a hand-built frame because
/// `send_sync_message` takes a `&SyncMessage` and so cannot express this — which
/// is itself the reason the receiver still has to.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn issue2140_garbage_frame_is_rejected_with_bounded_error() {
    let mut pair = quic_pair().await;
    let timeout = std::time::Duration::from_secs(5);

    let body = br#""not a sync message {{{ garbage""#;
    let mut frame = u32::try_from(body.len()).unwrap().to_be_bytes().to_vec();
    frame.extend_from_slice(body);
    pair.client
        .send
        .write_all(&frame)
        .await
        .expect("the garbage frame is written");

    let recv_result = tokio::time::timeout(timeout, recv_sync_message(&mut pair.server.recv))
        .await
        .expect("#2140: a garbage recv must not hang");
    assert!(
        recv_result.is_err(),
        "#2140: a well-framed non-SyncMessage payload must be rejected with a \
         bounded deserialize error, got Ok"
    );
}

/// A PARTIAL message (the peer stops mid-frame and closes) surfaces as a
/// bounded error, not a hang.
///
/// The sender announces a frame and then writes half of it before finishing the
/// stream. The receiver, blocked on the rest, must observe the end of the stream
/// and return a bounded error. The half-write is the point: an EOF before the
/// length prefix is the easy case.
///
/// Duplicated one layer down by
/// `transport::session::tests::a_truncated_frame_is_an_error_not_a_partial_message`
/// — see the note on the oversized-frame test above.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn issue2140_partial_message_then_close_is_bounded_error() {
    let mut pair = quic_pair().await;
    let timeout = std::time::Duration::from_secs(5);

    let mut frame = 64_u32.to_be_bytes().to_vec();
    frame.extend_from_slice(&[b'{'; 8]);
    pair.client
        .send
        .write_all(&frame)
        .await
        .expect("the partial frame is written");
    pair.client
        .send
        .finish()
        .expect("the sender finishes early");

    let recv_result = tokio::time::timeout(timeout, recv_sync_message(&mut pair.server.recv))
        .await
        .expect("#2140: a recv after a partial frame must not hang");
    assert!(
        recv_result.is_err(),
        "#2140: a stream that ends mid-frame must yield a bounded error, got Ok"
    );
}

/// A REAL `ResetRequired` → snapshot catch-up fires OVER THE REAL
/// SOCKET when the responder's op_log has compacted past the initiator's
/// advertised frontier.
///
/// This is `end_to_end_compact_then_snapshot_catchup` over the genuine
/// `run_sync_session` (initiator) / `handle_incoming_sync` (responder)
/// harness used by the convergence tests.
///
/// Setup (mirroring feat6's mechanic):
///   * the responder seeds + materialises one block authored under its own
///     device, then COMPACTS by wiping its op_log via the mutation-bypass
///     dance;
///   * the initiator's op_log holds ONLY a STALE row authored under the
///     responder's device id (seq 1) and NO own-device ops — so it
///     advertises `{RESP: 1}`, the responder's compacted log cannot satisfy
///     `check_reset_required` for `(RESP, 1)`, so the catch-up proceeds.
///
/// `run_sync_session` drives the ResetRequired → `try_receive_snapshot_catchup`
/// sub-flow internally and returns `Ok(())` with the orchestrator left in
/// `ResetRequired` (it returns before reaching `Complete`). We therefore
/// assert the returned terminal state is `ResetRequired` (proving the
/// fallback path fired — NOT a plain incremental session) and that the helper
/// did not error.
///
/// The catch-up is a Loro-snapshot **merge**, not a wipe-and-replace. For the
/// **own-lineage-loss** trigger this test crafts (the initiator advertises a Loro
/// VV claiming MORE responder-authored ops than the responder's engine now
/// holds), the responder's snapshot for its own lineage is a *prefix* of what the
/// initiator already claims, so the merge is a dedup no-op: nothing new lands,
/// but — crucially — the initiator is **NOT wiped** (its engine state survives)
/// and `reset_count` is **NOT** bumped. An own-lineage-loss reset needs no wipe
/// semantics; the local gap is re-supplied by the self-healing re-pull, not by
/// destroying local state. (Real content-landing + survival under merge is pinned by
/// `loro_snapshot_catchup_merges_and_preserves_unsynced_local_2503` in
/// `snapshot_transfer.rs`.)
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn issue2140_snapshot_fallback_on_real_compaction_over_real_socket() {
    use crate::sync_protocol::SyncState;
    use agaric_store::op::{CreateBlockPayload, OpPayload};
    use agaric_store::op_log::append_local_op_at;

    const INIT_DEV: &str = "DEV2140SI";
    const RESP_DEV: &str = "DEV2140SR";
    const SNAP_BLOCK: &str = "01HZ2140SNAPBLKXXXXXXXXXX";

    let devices = make_n_devices_2141(&[INIT_DEV, RESP_DEV]).await;
    let (init, resp) = (&devices[0], &devices[1]);

    // ── Responder: seed + materialise one block, then compact ──────────
    let record = append_local_op_at(
        &resp.pool,
        RESP_DEV,
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: agaric_core::ulid::BlockId::from_trusted(SNAP_BLOCK),
            block_type: "content".into(),
            parent_id: None,
            position: Some(1),
            index: None,
            content: "compacted-state content".into(),
        }),
        1_736_942_400_000,
    )
    .await
    .unwrap();
    resp.mat.dispatch_op(&record).await.unwrap();
    resp.mat.flush_foreground().await.unwrap();
    // Mirror the op into the responder's engine so its outgoing snapshot /
    // state is consistent with the SQL projection.
    agaric_engine::merge::engine_apply(
        &format!("{RESP_DEV}/{}", record.seq),
        &OpPayload::CreateBlock(CreateBlockPayload {
            block_id: agaric_core::ulid::BlockId::from_trusted(SNAP_BLOCK),
            block_type: "content".into(),
            parent_id: None,
            position: Some(1),
            index: None,
            content: "compacted-state content".into(),
        }),
        RESP_DEV,
        &agaric_engine::loro::doc_key::DocKey::from_stored("01HZ2140SNAPSPACEXXXXXXXXX"),
        &record.created_at.to_string(),
        &resp.state,
    );

    // Simulate compaction: wipe the responder's op_log (bypass dance).
    let mut tx = resp.pool.begin().await.unwrap();
    agaric_store::op_log::enable_op_log_mutation_bypass(&mut tx)
        .await
        .unwrap();
    sqlx::query("DELETE FROM op_log")
        .execute(&mut *tx)
        .await
        .unwrap();
    agaric_store::op_log::disable_op_log_mutation_bypass(&mut tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();

    // ── Initiator: a STALE row authored under the responder's device so it
    //    advertises op-log head `{RESP: 1}` (and NO own-device ops), so the
    //    snapshot's `{RESP: 1}` frontier covers it and the covering check lets
    //    the offer proceed. This is the real-orchestrator equivalent of feat6's
    //    hand-crafted `stale_resp_head`.
    append_local_op_at(
        &init.pool,
        RESP_DEV,
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: agaric_core::ulid::BlockId::from_trusted(SNAP_BLOCK),
            block_type: "content".into(),
            parent_id: None,
            position: Some(1),
            index: None,
            content: "stale claim".into(),
        }),
        1_736_942_399_000,
    )
    .await
    .unwrap();

    // Op-log compaction alone does not force a reset — state causality
    // is judged from Loro VVs. Materialise SIX RESP-authored ops into the
    // INITIATOR's ENGINE (in the snapshot's space) so the initiator advertises a
    // Loro vv claiming more RESP-authored ops than the responder's engine holds
    // (one). That is the own-lineage-loss signal the responder's VV reset check
    // trips on, driving ResetRequired → snapshot catch-up. These engine ops are
    // deliberately kept OUT of the op_log (so the advertised head stays
    // `{RESP: 1}` for the covering check) and are wiped by the snapshot apply.
    let snap_space =
        agaric_engine::loro::doc_key::DocKey::from_stored("01HZ2140SNAPSPACEXXXXXXXXX");
    // The claim extends the responder's own lineage: the initiator's engine
    // starts from what the responder holds, so the catch-up snapshot is a
    // prefix of it. Loro refuses a merge of two histories that put different
    // ops at the same ids.
    let resp_lineage = resp
        .state
        .registry
        .for_doc(&snap_space, RESP_DEV)
        .expect("responder space")
        .engine_mut()
        .export_snapshot()
        .expect("responder lineage");
    init.state
        .registry
        .for_doc(&snap_space, RESP_DEV)
        .expect("initiator space")
        .engine_mut()
        .import(&resp_lineage)
        .expect("initiator holds the responder's lineage");
    for i in 0..6 {
        agaric_engine::merge::engine_apply(
            &format!("{RESP_DEV}/{}", i + 1),
            &OpPayload::CreateBlock(CreateBlockPayload {
                block_id: agaric_core::ulid::BlockId::from_trusted(&format!(
                    "01HZ2140INITCLAIM{i:09}"
                )),
                block_type: "content".into(),
                parent_id: None,
                position: Some(1),
                index: None,
                content: "init lineage claim".into(),
            }),
            RESP_DEV,
            &snap_space,
            "1736942399000",
            &init.state,
        );
    }

    // Drive the real-socket session. The reused helper asserts internally
    // that neither side errored; ResetRequired catch-up returns Ok(()).
    let state = run_session_2141(init, resp).await;
    assert_eq!(
        state,
        SyncState::ResetRequired,
        "#2140: a compacted responder must drive the initiator into \
         ResetRequired and snapshot catch-up over the real socket"
    );

    // The own-lineage-loss merge catch-up must NOT wipe the initiator.
    // Its crafted RESP-lineage engine ops survive the merge (the responder's
    // snapshot is a prefix, deduped) — proving there is no wipe-and-replace.
    {
        let mut g = init
            .state
            .registry
            .for_doc(&snap_space, INIT_DEV)
            .expect("space");
        assert!(
            g.engine_mut()
                .read_block("01HZ2140INITCLAIM000000000")
                .unwrap()
                .is_some(),
            "#2503: the merge catch-up must NOT wipe the initiator's engine — \
             its pre-catch-up lineage state must survive"
        );
    }

    // peer_refs bookkeeping advanced (synced_at populated) — the merge is a
    // pull, so it records like a normal pull.
    let peer = peer_refs::get_peer_ref(&init.pool, RESP_DEV)
        .await
        .unwrap()
        .expect("peer_refs row must exist after the merge catch-up");
    assert!(
        peer.synced_at.is_some(),
        "#2140: synced_at must be populated after real-socket catch-up"
    );
    assert_eq!(
        peer.reset_count, 0,
        "#2503: a Loro-snapshot MERGE catch-up must NOT bump reset_count \
         (no reset occurred — open q1)"
    );

    for dev in &devices {
        dev.flush_and_shutdown().await;
    }
}

/// A failed real-socket session advances per-peer backoff on a
/// `SyncScheduler`; a later successful session clears it.
///
/// This exercises the scheduler's backoff state machine around real
/// sessions (rather than mocking the failure): we record a failure for the
/// peer after a deliberately-broken session (initiator drops mid-stream)
/// and assert `failure_count == 1` / `may_retry == false`; we then run a
/// clean session, record the success, and assert `failure_count == 0` /
/// `may_retry == true`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn issue2140_backoff_advances_on_failure_and_clears_on_success() {
    use crate::sync_protocol::SyncState;

    let space = agaric_engine::loro::doc_key::DocKey::from_stored("01HZ2140BOSPACEXXXXXXXXXXX");
    let devices = make_n_devices_2141(&["DEV2140BA", "DEV2140BB"]).await;
    let (a, b) = (&devices[0], &devices[1]);

    make_local_edit_602(
        &a.pool,
        &a.mat,
        &a.state,
        &a.id,
        &space,
        "01HZ2140BOBLKAXXXXXXXXXXXX",
        "edit from A",
        1_736_942_400_000,
    )
    .await;
    // Device B also seeds an edit so the responder has state to STREAM back
    // after the HeadExchange (rather than short-circuiting to SyncComplete
    // when it has nothing to send). That forces another round-trip, so the
    // initiator's mid-stream drop is observed by the responder as a failed
    // recv rather than completing before the drop lands.
    make_local_edit_602(
        &b.pool,
        &b.mat,
        &b.state,
        &b.id,
        &space,
        "01HZ2140BOBLKBXXXXXXXXXXXX",
        "edit from B",
        1_736_942_401_000,
    )
    .await;

    let scheduler = SyncScheduler::new();
    let timeout = std::time::Duration::from_secs(20);

    // ── A broken session: initiator drops mid-stream → the session fails,
    //    so we record a failure for the peer on the scheduler.
    let harness = ServiceHarness::new().await;
    bind_client_as(&b.pool, &a.id, &harness).await;
    let resp_handle = spawn_responder(
        &harness,
        b.pool.clone(),
        &b.id,
        b.mat.clone(),
        Arc::new(SyncScheduler::new()),
        Arc::new(RecordingEventSink::new()),
        Arc::new(AtomicBool::new(false)),
    );
    let mut client = harness.dial().await;
    let heads = crate::sync_protocol::get_local_heads(&a.pool)
        .await
        .unwrap();
    tokio::time::timeout(
        timeout,
        send_sync_message(&mut client.send, &head_exchange(heads, None)),
    )
    .await
    .expect("send HeadExchange timed out")
    .expect("send HeadExchange");
    // As above: let the responder answer first, so the drop lands mid-session
    // rather than mid-handshake.
    let _first_reply = tokio::time::timeout(timeout, recv_sync_message(&mut client.recv))
        .await
        .expect("the responder must answer the HeadExchange")
        .expect("the responder's first reply");
    drop(client);
    let resp_join = tokio::time::timeout(timeout, resp_handle)
        .await
        .expect("#2140 backoff: responder must not hang on the failed session")
        .expect("responder task panicked");
    assert!(
        resp_join.is_err(),
        "#2140 backoff: the broken session must fail so a failure is recorded"
    );
    drop(harness);

    // The failed session advances backoff for this peer.
    scheduler.record_failure(&b.id);
    assert_eq!(
        scheduler.failure_count(&b.id),
        1,
        "#2140 backoff: failure_count must be 1 after the failed session"
    );
    assert!(
        !scheduler.may_retry(&b.id),
        "#2140 backoff: may_retry must be false while in backoff"
    );

    // ── A later SUCCESSFUL session clears the backoff. ──────────────────
    let state = run_session_2141(a, b).await;
    assert_eq!(
        state,
        SyncState::Complete,
        "#2140 backoff: the recovery session must complete"
    );
    scheduler.clear_peer_backoff(&b.id);
    assert_eq!(
        scheduler.failure_count(&b.id),
        0,
        "#2140 backoff: failure_count must reset to 0 after a success"
    );
    assert!(
        scheduler.may_retry(&b.id),
        "#2140 backoff: may_retry must be true again after a success"
    );

    for dev in &devices {
        dev.flush_and_shutdown().await;
    }
}

// ======================================================================
// Cancel with no active session must not latch the flag
// ======================================================================

/// a user cancel issued while NO sync session is active
/// must be a no-op — and a subsequent inbound responder session must
/// SUCCEED, not instantly fail with "sync cancelled".
///
/// If the user cancel latched the daemon-wide `AtomicBool` unconditionally and
/// the ONLY resetter were the initiator-side `CancelGuard` (armed only after an
/// outbound connection established), a cancel with no active initiator session
/// would poison every inbound session forever and burn the next outbound one as
/// a recorded, backoff-doubling failure just to clear the flag.
///
/// This test (a) cancels with nothing running, (b) drives a REAL inbound
/// responder session (`handle_incoming_sync`) over a real admitted QUIC session
/// with the SAME shared cancel flag + scheduler, and asserts the session
/// completes and data flows — plus that the cancel never bumped any
/// scheduler backoff/failure state.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn cancel_2537_no_session_cancel_does_not_poison_inbound_session() {
    use crate::sync_protocol::SyncState;

    const RESP_DEV: &str = "RESP2537";
    const INIT_DEV: &str = "INIT2537";
    const BLOCK: &str = "01HZ2537BLKXXXXXXXXXXXXXXX";
    let space = agaric_engine::loro::doc_key::DocKey::from_stored("01HZ2537SPACEXXXXXXXXXXXXX");

    // Shared daemon-wide state: ONE cancel flag + ONE scheduler, exactly as
    // production wires them into both `cancel_sync_inner` and the responder.
    let cancel = Arc::new(AtomicBool::new(false));
    let scheduler = Arc::new(SyncScheduler::new());

    // ── (a) cancel with NO active session ────────────────────────────
    // What `commands::sync_cmds::cancel_sync_inner` does.
    scheduler.request_cancel(&cancel);
    assert!(
        !cancel.load(Ordering::Acquire),
        "#2537: cancel with no active session must NOT latch the shared flag"
    );
    assert!(
        scheduler.failure_counts().is_empty(),
        "#2537: a cancel must not bump any scheduler backoff/failure count, got {:?}",
        scheduler.failure_counts()
    );

    // ── (b) drive a real inbound responder session with the SAME flag ─
    // Responder: one seeded local edit so the session actually streams data.
    let (resp_pool, _resp_dir) = test_pool().await;
    let resp_mat = Materializer::new(resp_pool.clone());
    let resp_state = std::sync::Arc::clone(resp_mat.loro_state());
    let resp_sink_typed = Arc::new(RecordingEventSink::new());
    let resp_sink: Arc<dyn SyncEventSink> = resp_sink_typed.clone();

    peer_refs::upsert_peer_ref(&resp_pool, INIT_DEV)
        .await
        .unwrap();
    make_local_edit_602(
        &resp_pool,
        &resp_mat,
        &resp_state,
        RESP_DEV,
        &space,
        BLOCK,
        "seeded on responder (#2537)",
        1_736_942_400_000,
    )
    .await;
    resp_mat.flush_background().await.unwrap();

    // Initiator: fresh device driven manually through the wire (mirrors
    // `run_sync_session`'s loop, like the empty-heads harness).
    let (init_pool, _init_dir) = test_pool().await;
    let init_mat = Materializer::new(init_pool.clone());
    peer_refs::upsert_peer_ref(&init_pool, RESP_DEV)
        .await
        .unwrap();

    let harness = ServiceHarness::new().await;
    peer_refs::bind_endpoint_id(&resp_pool, INIT_DEV, &client_key(&harness))
        .await
        .unwrap();

    let server_task = spawn_responder(
        &harness,
        resp_pool.clone(),
        RESP_DEV,
        resp_mat.clone(),
        scheduler.clone(),
        resp_sink.clone(),
        cancel.clone(),
    );
    let mut client = harness.dial().await;

    let init_sink: Arc<dyn SyncEventSink> = Arc::new(RecordingEventSink::new());
    let init_sink_box: Box<dyn SyncEventSink> = Box::new(init_sink.clone());
    let mut init_orch = SyncOrchestrator::new(
        init_pool.clone(),
        INIT_DEV.into(),
        std::sync::Arc::new(init_mat.clone()),
    )
    .with_event_sink(init_sink_box)
    .with_expected_remote_id(RESP_DEV.into());

    let first = init_orch.start().await.expect("initiator start");
    send_sync_message(&mut client.send, &first).await.unwrap();

    while !init_orch.is_terminal() {
        let incoming = tokio::time::timeout(
            std::time::Duration::from_secs(20),
            recv_sync_message(&mut client.recv),
        )
        .await
        .expect("initiator timed out waiting for responder message")
        .expect("initiator wire recv");
        // The latched-cancel failure signature: a latched flag makes the responder
        // reply "sync cancelled" (or abort the wire) instead of syncing.
        if let SyncMessage::Error { message } = &incoming {
            panic!("#2537: responder rejected the post-cancel inbound session: {message}");
        }
        if let Some(resp) = init_orch
            .handle_message(incoming)
            .await
            .expect("initiator handle_message")
        {
            send_sync_message(&mut client.send, &resp).await.unwrap();
            while let Some(m) = init_orch.next_message() {
                send_sync_message(&mut client.send, &m).await.unwrap();
            }
        }
    }

    assert_eq!(
        init_orch.session().state,
        SyncState::Complete,
        "#2537: the inbound session after a no-session cancel must COMPLETE"
    );

    // End the responder's post-Complete file-transfer phase and reap it.
    //
    // `finish` and not `conn.close`: `Connection::close` lets the remote drop data
    // it has received but not yet delivered to the application, so closing here
    // would discard the `SyncComplete` we just wrote and the responder would fail
    // its next read instead of completing. Finishing the stream delivers what is
    // already written and then signals the end.
    client
        .send
        .finish()
        .expect("the initiator finishes its stream");
    let resp_result = tokio::time::timeout(std::time::Duration::from_secs(20), server_task)
        .await
        .expect("responder task timed out")
        .expect("responder task panicked");
    assert!(
        resp_result.is_ok(),
        "#2537: the responder session must succeed (flag not latched), got {resp_result:?}"
    );

    // Data actually flowed — the session was real, not a rejected stub.
    let content: Option<String> = sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
        .bind(BLOCK)
        .fetch_optional(&init_pool)
        .await
        .unwrap();
    assert_eq!(
        content.as_deref(),
        Some("seeded on responder (#2537)"),
        "#2537: the responder's block must reach the initiator"
    );

    // The flag is still clear and the cancel never inflated any backoff.
    assert!(
        !cancel.load(Ordering::Acquire),
        "#2537: the shared flag must remain clear after the session"
    );
    assert!(
        scheduler.failure_counts().is_empty(),
        "#2537: no failure may be recorded for a clean session after a \
         no-session cancel, got {:?}",
        scheduler.failure_counts()
    );

    resp_mat.shutdown();
    init_mat.shutdown();
}

// ======================================================================
// HANDSHAKE_TIMEOUT dispatch guard (incl. first dispatch)
// ======================================================================

/// The shared dispatch guard
/// [`super::server::dispatch_with_handshake_timeout`] must abort a dispatch
/// that outlives `HANDSHAKE_TIMEOUT` with the session loops' long-standing
/// elapsed error. The responder's FIRST-message dispatch (the heavyweight
/// `HeadExchange`: per-space Loro exports, a vault-wide soft-deleted read, VV
/// decodes — run while holding a responder permit + the per-peer lock) used
/// to run bare; it now routes through this exact helper, as do the
/// responder's message loop (`server.rs`) and the initiator's loop
/// (`run_sync_session`). Pinning the helper's timeout + error shape therefore
/// pins all three sites, the same way the `RECV_TIMEOUT > HANDSHAKE_TIMEOUT`
/// structural tests in `transport::driver` pin the `SessionLimits` ordering.
///
/// `start_paused` virtual time makes the 120 s timeout elapse instantly and
/// deterministically.
#[tokio::test(start_paused = true)]
async fn dispatch_guard_2539_times_out_with_session_loop_error_shape() {
    use crate::sync_constants::HANDSHAKE_TIMEOUT;

    let never = std::future::pending::<Result<Option<SyncMessage>, AppError>>();
    let err = super::server::dispatch_with_handshake_timeout(never)
        .await
        .expect_err("a dispatch that outlives HANDSHAKE_TIMEOUT must be aborted");
    match err {
        AppError::InvalidOperation(msg) => assert_eq!(
            msg,
            format!(
                "handle_message timed out after {}s",
                HANDSHAKE_TIMEOUT.as_secs()
            ),
            "#2539: the elapsed mapping must keep the session loops' exact error text"
        ),
        other => panic!("#2539: expected InvalidOperation, got {other:?}"),
    }
}

/// Companion: the guard is transparent for dispatches that
/// finish in time — both the `Ok` value and a handler-produced error pass
/// through unchanged (no spurious timeout mapping).
#[tokio::test(start_paused = true)]
async fn dispatch_guard_2539_passes_through_prompt_results() {
    let ok = super::server::dispatch_with_handshake_timeout(std::future::ready(Ok::<
        Option<SyncMessage>,
        AppError,
    >(None)))
    .await;
    assert!(
        matches!(ok, Ok(None)),
        "#2539: a prompt Ok must pass through, got {ok:?}"
    );

    let err = super::server::dispatch_with_handshake_timeout(std::future::ready(Err::<
        Option<SyncMessage>,
        AppError,
    >(
        AppError::InvalidOperation("handler failed".into()),
    )))
    .await
    .expect_err("a prompt handler error must pass through");
    match err {
        AppError::InvalidOperation(msg) => assert_eq!(
            msg, "handler failed",
            "#2539: a handler error must not be rewritten by the guard"
        ),
        other => panic!("#2539: expected the handler's own error, got {other:?}"),
    }
}

// ======================================================================
// Exactly ONE terminal Complete per session per role
// ======================================================================

/// A full successful sync session must emit
/// exactly ONE `SyncEvent::Complete` per role.
///
/// If the initiator's orchestrator emitted Complete on the final-LoroSync path
/// AND `try_sync_with_peer` emitted a second one through the raw daemon sink,
/// every successful session would double-fire `sync:complete` on the frontend
/// bus (double toast, double reload). The responder emits once (orchestrator
/// only).
///
/// Drives the REAL daemon-level initiator entry point (`try_sync_with_peer`
/// — the layer that could duplicate) against a live `handle_incoming_sync`
/// responder over a real loopback QUIC socket, with a seeded responder edit so
/// the session takes the streamed-ops path, and counts Complete events on
/// BOTH roles' sinks.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn complete_2539_full_session_emits_single_complete_per_role() {
    const INIT_DEV: &str = "INIT2539";
    const RESP_DEV: &str = "RESP2539";
    const BLOCK: &str = "01HZ2539BLKXXXXXXXXXXXXXXX";
    let space = agaric_engine::loro::doc_key::DocKey::from_stored("01HZ2539SPACEXXXXXXXXXXXXX");

    // ── Responder: real handle_incoming_sync with one seeded edit ─────
    let (resp_pool, _resp_dir) = test_pool().await;
    let resp_mat = Materializer::new(resp_pool.clone());
    let resp_state = std::sync::Arc::clone(resp_mat.loro_state());
    peer_refs::upsert_peer_ref(&resp_pool, INIT_DEV)
        .await
        .unwrap();
    make_local_edit_602(
        &resp_pool,
        &resp_mat,
        &resp_state,
        RESP_DEV,
        &space,
        BLOCK,
        "seeded on responder (#2539)",
        1_736_942_400_000,
    )
    .await;

    let resp_sink = Arc::new(RecordingEventSink::new());
    let harness = ServiceHarness::new().await;
    peer_refs::bind_endpoint_id(&resp_pool, INIT_DEV, &client_key(&harness))
        .await
        .unwrap();

    let resp_sink_dyn: Arc<dyn SyncEventSink> = resp_sink.clone();
    let resp_task = spawn_responder(
        &harness,
        resp_pool.clone(),
        RESP_DEV,
        resp_mat.clone(),
        Arc::new(SyncScheduler::new()),
        resp_sink_dyn,
        Arc::new(AtomicBool::new(false)),
    );

    // ── Initiator: the REAL daemon layer (try_sync_with_peer) ─────────
    let (init_pool, _init_dir) = test_pool().await;
    let init_mat = Materializer::new(init_pool.clone());
    let init_sink = Arc::new(RecordingEventSink::new());
    let init_sink_dyn: Arc<dyn SyncEventSink> = init_sink.clone();
    let scheduler = Arc::new(SyncScheduler::new());
    let cancel = AtomicBool::new(false);

    let apply_host_ctx_9155: std::sync::Arc<dyn crate::apply_host::ApplyHost> =
        std::sync::Arc::new(init_mat.clone());
    let ctx = SyncSessionContext {
        pool: &init_pool,
        device_id: INIT_DEV,
        materializer: &apply_host_ctx_9155,
        scheduler: &scheduler,
        event_sink: &init_sink_dyn,
        cancel: &cancel,
        endpoint: &harness.client_endpoint,
        bind_prefix_len: None,
        relay_url: None,
    };
    let peer = discovered_service_peer(RESP_DEV, &harness);
    let refs = vec![make_peer_ref(RESP_DEV)];

    let was_cancelled = tokio::time::timeout(
        std::time::Duration::from_secs(30),
        try_sync_with_peer(&ctx, &peer, &refs, None),
    )
    .await
    .expect("try_sync_with_peer timed out");
    assert!(!was_cancelled, "no cancel was issued");

    let resp_result = tokio::time::timeout(std::time::Duration::from_secs(20), resp_task)
        .await
        .expect("responder task timed out")
        .expect("responder task panicked");
    resp_result.expect("responder session must succeed");

    // The session really succeeded end-to-end (data flowed, no failure).
    let content: Option<String> = sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
        .bind(BLOCK)
        .fetch_optional(&init_pool)
        .await
        .unwrap();
    assert_eq!(
        content.as_deref(),
        Some("seeded on responder (#2539)"),
        "the responder's block must reach the initiator"
    );
    assert_eq!(
        scheduler.failure_count(RESP_DEV),
        0,
        "a clean session must not record a failure"
    );

    // ── Exactly ONE terminal Complete per role ────────────────────────
    let init_events = init_sink.events();
    let init_completes = init_events
        .iter()
        .filter(|e| matches!(e, SyncEvent::Complete { .. }))
        .count();
    assert_eq!(
        init_completes, 1,
        "#2539: the initiator must emit exactly ONE SyncEvent::Complete per \
         successful session, got {init_events:?}"
    );
    let resp_events = resp_sink.events();
    let resp_completes = resp_events
        .iter()
        .filter(|e| matches!(e, SyncEvent::Complete { .. }))
        .count();
    assert_eq!(
        resp_completes, 1,
        "#2539: the responder must emit exactly ONE SyncEvent::Complete per \
         successful session, got {resp_events:?}"
    );

    resp_mat.shutdown();
    init_mat.shutdown();
}

/// Snapshot catch-up path: an initiator session that
/// completes via the post-ResetRequired Loro-snapshot catch-up must also
/// emit exactly ONE `SyncEvent::Complete`.
///
/// On this path the orchestrator never emits Complete at all (its terminal
/// state is `ResetRequired`); the single emission is owned by
/// `snapshot_transfer`'s Applied path. A second Complete from
/// `try_sync_with_peer` would carry the stale ResetRequired-era session
/// counters, not the catch-up's.
///
/// Mirrors the scripted-responder harness (real `try_sync_with_peer` against a scripted
/// loopback responder), but the script ACCEPTS the catch-up: after
/// `HeadExchange → ResetRequired` it streams one valid per-space Loro
/// snapshot frame (`LoroSync { is_last: true }`, the merge flow).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn complete_2539_snapshot_catchup_emits_single_complete() {
    const PEER: &str = "PEER2539CU";
    const BLOCK: &str = "01HZ2539CBLKXXXXXXXXXXXXXX";
    let space = agaric_engine::loro::doc_key::DocKey::from_stored("01HZ2539CSPACEXXXXXXXXXXXX");

    let (pool, _dir) = test_pool().await;
    let materializer = Materializer::new(pool.clone());
    let scheduler = Arc::new(SyncScheduler::new());
    let sink = Arc::new(RecordingEventSink::new());
    let event_sink: Arc<dyn SyncEventSink> = sink.clone();
    let harness = ServiceHarness::new().await;

    // Scripted responder: force the catch-up, then stream ONE valid Loro
    // space snapshot so the initiator's merge path applies it.
    let script_space = space.clone();
    let script = {
        let service = harness.service.clone();
        tokio::spawn(async move {
            let mut session = service
                .accept()
                .await
                .expect("the accept loop does not error")
                .expect("an inbound connection is admitted")
                .establish()
                .await
                .expect("the peer completes the handshake and opens its stream");
            let first = recv_sync_message(&mut session.recv)
                .await
                .expect("script recv HeadExchange");
            assert!(
                matches!(first, SyncMessage::HeadExchange { .. }),
                "initiator must open with HeadExchange, got {first:?}"
            );
            send_sync_message(
                &mut session.send,
                &SyncMessage::ResetRequired {
                    reason: "test: force snapshot catch-up (#2539)".into(),
                },
            )
            .await
            .expect("script send ResetRequired");

            let bytes = {
                let mut e = agaric_engine::loro::engine::LoroEngine::with_peer_id(PEER)
                    .expect("script engine");
                e.apply_create_block(BLOCK, "content", "caught-up content (#2539)", None, 0)
                    .expect("script create block");
                e.export_snapshot().expect("script export snapshot")
            };
            send_sync_message(
                &mut session.send,
                &SyncMessage::LoroSync {
                    msg: crate::sync_protocol::loro_sync_types::LoroSyncMessage::Snapshot {
                        protocol_version:
                            crate::sync_protocol::loro_sync_types::LORO_SYNC_PROTOCOL_VERSION,
                        space_id: script_space,
                        bytes,
                    },
                    is_last: true,
                },
            )
            .await
            .expect("script send LoroSync snapshot");
            session
        })
    };

    let peer = discovered_service_peer(PEER, &harness);
    let refs = vec![make_peer_ref(PEER)];
    let cancel = AtomicBool::new(false);

    let apply_host_ctx_9312: std::sync::Arc<dyn crate::apply_host::ApplyHost> =
        std::sync::Arc::new(materializer.clone());
    let ctx = SyncSessionContext {
        pool: &pool,
        device_id: "LOCAL2539CU",
        materializer: &apply_host_ctx_9312,
        scheduler: &scheduler,
        event_sink: &event_sink,
        cancel: &cancel,
        endpoint: &harness.client_endpoint,
        bind_prefix_len: None,
        relay_url: None,
    };

    let was_cancelled = tokio::time::timeout(
        std::time::Duration::from_secs(30),
        try_sync_with_peer(&ctx, &peer, &refs, None),
    )
    .await
    .expect("try_sync_with_peer must complete within timeout");
    assert!(!was_cancelled, "no cancel was issued");

    // Keep the scripted session alive until the initiator returned.
    let _session = tokio::time::timeout(std::time::Duration::from_secs(20), script)
        .await
        .expect("script task timed out")
        .expect("script task panicked");

    // The catch-up genuinely applied: merged block projected into SQL and
    // the session recorded as a success (no backoff).
    let content: Option<String> = sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
        .bind(BLOCK)
        .fetch_optional(&pool)
        .await
        .unwrap();
    assert_eq!(
        content.as_deref(),
        Some("caught-up content (#2539)"),
        "the snapshot catch-up must project the peer's block"
    );
    assert_eq!(
        scheduler.failure_count(PEER),
        0,
        "an applied catch-up is a success — no failure/backoff"
    );

    // ── Exactly ONE terminal Complete (snapshot_transfer's) ───────────
    let events = sink.events();
    let completes = events
        .iter()
        .filter(|e| matches!(e, SyncEvent::Complete { .. }))
        .count();
    assert_eq!(
        completes, 1,
        "#2539: the snapshot catch-up path must emit exactly ONE \
         SyncEvent::Complete, got {events:?}"
    );

    materializer.shutdown();
}

// ======================================================================
// Two devices, one pairing, both sides asserted
// ======================================================================
//
// # Why this section exists
//
// Pairing defects hide from single-device tests: a joiner comparing the typed
// passphrase against its OWN session, success announced the moment
// `confirm_pairing` returns before anything verified it, an `already_discovered`
// short-circuit ahead of the `pairing_pending` clause. Only driving two devices
// through a real pairing and looking at what BOTH of them end up holding
// catches that class.
//
// # Why it needs no multicast
//
// Under QUIC a peer is dialled
// by `EndpointId` — a key this test reads off the responder's service and hands
// to the initiator through a synthesised announcement — so there is no
// multicast, no service resolution and no timing window left to be flaky about.
//
// # What it drives, and what it refuses to fake
//
// Everything between `start_pairing` and the settled row is production code:
//
//   * `start_pairing_armed_inner` on the host and `start_pairing_inner` +
//     `confirm_pairing_inner` on the joiner — the exact command sequence the
//     frontend issues, on two independent pools;
//   * `process_discovery_event` — the joiner's initiate-or-not decision, run
//     TWICE so the peer is already known by the time it matters;
//   * `try_sync_with_peer` — the real initiator, whose orchestrator sources the
//     offered `pairing_proof` from the joiner's OWN marker
//     (`session_state_machine::start`), rather than from a value the test read
//     out of the database and posted by hand;
//   * `handle_incoming_sync` — the real responder and its passphrase-proof gate, over a
//     real loopback QUIC connection.
//
// The one thing the fixture supplies is the mDNS announcement, because there is
// no mDNS. It supplies it by asking the responder's service for its own key and
// address, so what the initiator dials is what is actually listening.

/// The mDNS announcement device `device_id` would make if it were serving on
/// `harness`'s endpoint.
///
/// Deliberately not [`make_resolved_event`], which derives a *synthetic* key
/// from the device id. That is right for testing the decision function, whose
/// answer does not depend on the key, and wrong here: the `DiscoveredPeer` this
/// produces is handed to `try_sync_with_peer`, which dials the key and reaches
/// nothing unless it is the one the service is listening on.
fn resolved_event_for_service(device_id: &str, harness: &ServiceHarness) -> mdns::ServiceEventKind {
    let sa = harness
        .service
        .addr()
        .ip_addrs()
        .copied()
        .find(|sa: &std::net::SocketAddr| sa.ip().is_loopback())
        .expect("a loopback-bound service publishes its loopback socket address");
    let event = mdns::test_discovered_event(harness.service.endpoint_id(), Some(device_id), sa);
    mdns::discovery_event_to_kind(&event)
        .expect("a well-formed announcement for a loopback service")
}

const HOST_DEV_3507: &str = "HOST3507";
const JOINER_DEV_3507: &str = "JOIN3507";
const HOST_BLOCK_3507: &str = "01HZ3507HBLKXXXXXXXXXXXXXX";
const JOINER_BLOCK_3507: &str = "01HZ3507JBLKXXXXXXXXXXXXXX";
const SPACE_3507: &str = "01HZ3507SPACEXXXXXXXXXXXXX";
const HOST_CONTENT_3507: &str = "seeded on the host (#3507)";

/// Everything one pairing run leaves behind, on **both** devices.
///
/// Returned as data rather than asserted inside the driver so the success case
/// and the mistyped-passphrase case read the same run through opposite
/// expectations — and so a future assertion does not have to re-run the flow.
struct PairingOutcome3507 {
    /// The host's `peer_refs` row for the joiner, if it bound one.
    host_row_for_joiner: Option<PeerRef>,
    /// The joiner's `peer_refs` row for the host, if it bound one.
    joiner_row_for_host: Option<PeerRef>,
    host_events: Vec<SyncEvent>,
    joiner_events: Vec<SyncEvent>,
    /// Whether each device's pairing window is still open afterwards.
    host_still_pending: bool,
    joiner_still_pending: bool,
    /// The keys the two endpoints actually authenticated with, so the rows
    /// above can be checked against an identity the test did not choose.
    host_key: String,
    joiner_key: String,
    /// The host's seeded block, as projected into the joiner's `blocks` table.
    ///
    /// The settled reprojection, not a transient session counter: this is the
    /// difference between "a session ran" and "these two devices are paired and
    /// converged".
    host_block_on_joiner: Option<String>,
    /// How many consecutive failures the joiner's scheduler booked
    /// against the host as a result of this run.
    ///
    /// Carried out of the driver rather than asserted inside it because the two
    /// runs want opposite things from it and neither is "don't care": a
    /// successful pair must leave it at zero because nothing failed, and a
    /// *rejected* one must leave it at zero because a refusal during a pairing
    /// window is not a failure.
    joiner_failures_against_host: u32,
}

/// Drive one complete two-device pairing and report what both devices hold.
///
/// `joiner_types_the_hosts_passphrase` is the only difference between the
/// success run and the failure run, and it is the only thing a user controls.
async fn drive_two_device_pairing_3507(
    joiner_types_the_hosts_passphrase: bool,
) -> PairingOutcome3507 {
    drive_two_device_pairing_windowed_3507(joiner_types_the_hosts_passphrase, true).await
}

/// The same run, with control over whether the joiner's own pairing window is
/// still open at the moment it dials.
///
/// `joiner_window_open: false` is not a scenario a user reaches — it exists so
/// the rejection-is-not-failure classification can be falsified from BOTH sides.
/// "A rejection is not a failure" is only correct while a pairing window is open;
/// outside one, a peer telling us we are not paired is exactly the peer the backoff exists
/// for. A test suite that only ever asserts the suppression would stay green if
/// the condition were dropped and every rejection excused.
///
/// The window is cleared *after* the discovery decision and *before* the dial,
/// because the decision is what puts the peer in the round at all — closing it
/// earlier would test nothing, since nothing would dial.
async fn drive_two_device_pairing_windowed_3507(
    joiner_types_the_hosts_passphrase: bool,
    joiner_window_open: bool,
) -> PairingOutcome3507 {
    let space = agaric_engine::loro::doc_key::DocKey::from_stored(SPACE_3507);

    // ── The host: shows the code, arms its own window ──────────────────
    let (host_pool, _host_dir) = test_pool().await;
    let host_mat = Materializer::new(host_pool.clone());
    let host_state = std::sync::Arc::clone(host_mat.loro_state());
    let host_sched = Arc::new(SyncScheduler::new());
    let host_sink = Arc::new(RecordingEventSink::new());
    let host_slot = std::sync::Mutex::new(None);

    publish_daemon_endpoint(&host_sched, HOST_DEV_3507);
    let host_passphrase =
        crate::pairing::start_pairing_armed(&host_pool, &host_slot, &host_sched, HOST_DEV_3507)
            .await
            .expect("the host arms its pairing window")
            .passphrase;

    // ── The joiner: its dialog mints a competing passphrase of its own,
    //    and then the user types the host's ───────────────────────────────
    let (joiner_pool, _joiner_dir) = test_pool().await;
    let joiner_mat = Materializer::new(joiner_pool.clone());
    let joiner_state = std::sync::Arc::clone(joiner_mat.loro_state());
    let joiner_sched = Arc::new(SyncScheduler::new());
    let joiner_sink = Arc::new(RecordingEventSink::new());
    let joiner_slot = std::sync::Mutex::new(None);
    crate::pairing::start_pairing(&joiner_slot, JOINER_DEV_3507)
        .expect("the joiner's dialog opens a session of its own");

    // A mistype is derived from the real passphrase rather than invented, so
    // "wrong" cannot accidentally collide with a random 4-word phrase.
    let typed = if joiner_types_the_hosts_passphrase {
        host_passphrase.clone()
    } else {
        format!("{host_passphrase} typo")
    };
    crate::pairing::confirm_pairing(&joiner_pool, &joiner_slot, &joiner_sched, typed, None)
        .await
        .expect(
            "#3463/#3469: confirming is a purely local act — it arms a marker with the \
         proof of whatever was typed and returns Ok even for a mistype. It must NOT \
         compare against this device's own session, and its Ok must never be read \
         as 'paired'",
        );

    // ── Divergent local edits, through the real foreground pipeline ────
    //
    // The host's edit is what the joiner must end up holding, and asserting its
    // SETTLED reprojection is what stops this test from passing on a session
    // that merely completed.
    //
    // The joiner's edit is load-bearing for a different reason. The responder
    // binds `orch.session().remote_device_id`, which comes from the joiner's
    // advertised heads; a joiner with an empty op log advertises no head of its
    // own and `server.rs` then deliberately leaves it unbound. Without this the
    // host's half of the both-sides assertion could never hold, for a reason
    // that has nothing to do with pairing.
    make_local_edit_602(
        &host_pool,
        &host_mat,
        &host_state,
        HOST_DEV_3507,
        &space,
        HOST_BLOCK_3507,
        HOST_CONTENT_3507,
        1_736_942_400_000,
    )
    .await;
    make_local_edit_602(
        &joiner_pool,
        &joiner_mat,
        &joiner_state,
        JOINER_DEV_3507,
        &space,
        JOINER_BLOCK_3507,
        "seeded on the joiner (#3507)",
        1_736_942_400_100,
    )
    .await;

    // ── Two real endpoints: the host serves, the joiner dials ──────────
    let harness = ServiceHarness::new().await;
    let host_key = harness.service.endpoint_id().to_string();
    let joiner_key = client_key(&harness);
    assert_ne!(
        host_key, joiner_key,
        "the fixture must hand the two devices distinct identities, or every \
         identity assertion below is vacuous"
    );

    // Precondition: a FIRST pair. Neither device knows the other, which is why
    // the peer-enumerating initiation branches produce nothing and the pairing
    // window is the only thing that can start this.
    assert!(
        peer_refs::list_peer_refs(&host_pool)
            .await
            .unwrap()
            .is_empty(),
        "precondition: the host must not already know the joiner"
    );
    assert!(
        peer_refs::list_peer_refs(&joiner_pool)
            .await
            .unwrap()
            .is_empty(),
        "precondition: the joiner must not already know the host"
    );

    // ── The peer is ALREADY known when the passphrase lands ────────────
    //
    // Both dialogs arm on open, both devices dial and reject each other, and
    // both land in each other's `discovered` map — and only THEN does the user
    // finish typing. So by the time there is anything to dial *about*, the peer
    // is never new. The announcement is therefore processed twice and the peer
    // this test dials is the one the SECOND call returns: the gate has to be
    // opened by production code, not by the fixture.
    let mut discovered: HashMap<String, (mdns::DiscoveredPeer, tokio::time::Instant)> =
        HashMap::new();
    let joiner_refs = peer_refs::list_peer_refs(&joiner_pool).await.unwrap();
    let joiner_pending = peer_refs::is_pending_pairing(&joiner_pool).await.unwrap();
    assert!(
        joiner_pending,
        "confirm_pairing must leave the joiner's pairing window open, or the \
         initiate decision below is not being asked the question this test is about"
    );

    let first = process_discovery_event(
        resolved_event_for_service(HOST_DEV_3507, &harness),
        JOINER_DEV_3507,
        &mut discovered,
        &joiner_refs,
        joiner_pending,
    );
    assert!(
        first.is_some(),
        "the first sight of an unpaired peer during a pairing window must initiate"
    );
    assert!(
        discovered.contains_key(HOST_DEV_3507),
        "the first announcement must leave the peer in `discovered`, which is what \
         makes the second call the #3502 configuration"
    );
    let peer = process_discovery_event(
        resolved_event_for_service(HOST_DEV_3507, &harness),
        JOINER_DEV_3507,
        &mut discovered,
        &joiner_refs,
        joiner_pending,
    )
    .expect(
        "#3502: an mDNS refresh of a peer ALREADY in `discovered` must still \
         initiate while a pairing window is open. This is the configuration every \
         first-ever pair is in by the time the code is typed, and the \
         `already_discovered` short-circuit made it undiallable",
    );
    assert_eq!(
        peer.endpoint_id.map(|k| k.to_string()).as_deref(),
        Some(host_key.as_str()),
        "the discovered peer must carry the host's real key — under QUIC a dial \
         names a key, and a peer resolved without one is a peer nothing can reach"
    );

    if !joiner_window_open {
        peer_refs::clear_pending_pairing(&joiner_pool)
            .await
            .expect("the joiner's window closes");
    }

    // ── The responder: production `handle_incoming_sync` on the host ───
    let host_sink_dyn: Arc<dyn SyncEventSink> = host_sink.clone();
    let host_task = spawn_responder(
        &harness,
        host_pool.clone(),
        HOST_DEV_3507,
        host_mat.clone(),
        host_sched.clone(),
        host_sink_dyn,
        Arc::new(AtomicBool::new(false)),
    );

    // ── The initiator: production `try_sync_with_peer` on the joiner ───
    //
    // `joiner_refs` is empty, which is the whole point: the proof that goes on
    // the wire is not passed in here, it is read from the joiner's own marker by
    // `session_state_machine::start`.
    let joiner_sink_dyn: Arc<dyn SyncEventSink> = joiner_sink.clone();
    let joiner_apply: Arc<dyn crate::apply_host::ApplyHost> =
        std::sync::Arc::new(joiner_mat.clone());
    let joiner_cancel = AtomicBool::new(false);
    let ctx = SyncSessionContext {
        pool: &joiner_pool,
        device_id: JOINER_DEV_3507,
        materializer: &joiner_apply,
        scheduler: &joiner_sched,
        event_sink: &joiner_sink_dyn,
        cancel: &joiner_cancel,
        endpoint: &harness.client_endpoint,
        bind_prefix_len: None,
        relay_url: None,
    };
    let was_cancelled = tokio::time::timeout(
        std::time::Duration::from_secs(30),
        try_sync_with_peer(&ctx, &peer, &joiner_refs, None),
    )
    .await
    .expect("try_sync_with_peer must finish inside its own connect budget");
    assert!(!was_cancelled, "no cancel is issued in this test");

    // A rejection is not an error: on the mistyped run the responder still
    // returns Ok, having spent at most one `close_wait` (10 s) on the peer's
    // close — which the initiator's `drop(conn)` has already delivered.
    let host_result = tokio::time::timeout(std::time::Duration::from_secs(40), host_task)
        .await
        .expect("the responder must resolve once the initiator's session ends")
        .expect("the responder task must not panic");
    assert!(
        host_result.is_ok(),
        "handle_incoming_sync must return Ok for both an accepted and a rejected \
         session, got {host_result:?}"
    );

    let outcome = PairingOutcome3507 {
        host_row_for_joiner: peer_refs::get_peer_ref(&host_pool, JOINER_DEV_3507)
            .await
            .unwrap(),
        joiner_row_for_host: peer_refs::get_peer_ref(&joiner_pool, HOST_DEV_3507)
            .await
            .unwrap(),
        host_events: host_sink.events(),
        joiner_events: joiner_sink.events(),
        host_still_pending: peer_refs::is_pending_pairing(&host_pool).await.unwrap(),
        joiner_still_pending: peer_refs::is_pending_pairing(&joiner_pool).await.unwrap(),
        host_key,
        joiner_key,
        host_block_on_joiner: sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
            .bind(HOST_BLOCK_3507)
            .fetch_optional(&joiner_pool)
            .await
            .unwrap(),
        joiner_failures_against_host: joiner_sched.failure_count(HOST_DEV_3507),
    };

    host_mat.shutdown();
    joiner_mat.shutdown();
    outcome
}

/// Does this device's sink hold a terminal success?
fn saw_complete_3507(events: &[SyncEvent]) -> bool {
    events
        .iter()
        .any(|e| matches!(e, SyncEvent::Complete { .. }))
}

/// Does this device's sink hold an error naming `needle`?
fn saw_error_containing_3507(events: &[SyncEvent], needle: &str) -> bool {
    events
        .iter()
        .any(|e| matches!(e, SyncEvent::Error { message, .. } if message.contains(needle)))
}

/// Two devices that never met complete a pairing and
/// end up holding each other — pinned to the identity the QUIC handshake
/// authenticated, and converged on each other's content.
///
/// # What each assertion is defending
///
/// * **Both rows, each pinned to the OTHER device's key.** A joiner that checked
///   the typed passphrase against its own session would never get here at all;
///   the assertion that catches it is upstream, in the driver's
///   `confirm_pairing_inner` call. What these catch is the quieter failure where
///   one side binds and the other does not.
/// * **The settled reprojection.** `blocks.content` on the joiner, written by
///   the materializer, not a session counter and not a provisional command-path
///   value. A session that "completed" without moving state fails here.
/// * **Both sinks see a terminal Complete.** The host is a full participant in
///   the outcome, not merely the thing that was dialled.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn two_devices_pair_bind_each_other_and_converge_3507() {
    let out = drive_two_device_pairing_3507(true).await;

    // ── 1. Both devices end with a row for the other ───────────────────
    let host_row = out.host_row_for_joiner.as_ref().expect(
        "the host must end with a peer_refs row for the joiner — TOFU-pinned by \
         `handle_incoming_sync` once the session named the peer",
    );
    assert_eq!(
        host_row.endpoint_id.as_deref(),
        Some(out.joiner_key.as_str()),
        "the host must pin the key the joiner's QUIC handshake authenticated, not \
         one it was told about"
    );
    let joiner_row = out.joiner_row_for_host.as_ref().expect(
        "the joiner must end with a peer_refs row for the host — TOFU-bound by \
         `try_sync_with_peer` on a successful session",
    );
    assert_eq!(
        joiner_row.endpoint_id.as_deref(),
        Some(out.host_key.as_str()),
        "the joiner must pin the host's real endpoint id"
    );

    // ── 2. The settled state, not a transient one ──────────────────────
    assert_eq!(
        out.host_block_on_joiner.as_deref(),
        Some(HOST_CONTENT_3507),
        "the host's block must be projected into the joiner's `blocks` table — a \
         pairing that binds rows but moves no state is not a pairing"
    );

    // ── 3. BOTH devices observe the outcome ────────────────────
    assert!(
        saw_complete_3507(&out.joiner_events),
        "the joiner must observe a terminal Complete, got {:?}",
        out.joiner_events
    );
    assert!(
        saw_complete_3507(&out.host_events),
        "#3503: the HOST must observe the outcome too. It is not a bystander to a \
         pairing it started — a host told nothing keeps counting down and then \
         offers a Retry over a pairing that already succeeded. Got {:?}",
        out.host_events
    );
    assert!(
        !saw_error_containing_3507(&out.joiner_events, "pairing passphrase proof"),
        "a correct passphrase must not trip the #855 gate, got {:?}",
        out.joiner_events
    );
    // The same negative on the RESPONDER, which has a local emit of its own.
    //
    // Note what this can and cannot catch, because the two are easy to confuse.
    // It CANNOT catch the emit policy going wrong: a correct passphrase means the
    // host never calls `reject` at all, so widening
    // `Rejection::user_facing_message` to `Some` for every variant leaves this
    // green (verified by trying it). The exhaustive policy check lives where it
    // can actually fail — `only_the_passphrase_rejection_is_shown_to_this_devices_own_user`
    // in `agaric-sync/src/sync_daemon/server.rs`, which does redden under that edit.
    //
    // What it DOES catch is the emit reaching a healthy host's sink at all: raised
    // from the session path or a future scheduler/announce path rather than from
    // `reject`, or `reject` itself being called here because the passphrase-proof gate
    // inverted. Both are real, and both would put a "wrong code" banner on a
    // successful pair. Neither is subtle — the assertions above would also fall
    // over — so read this as a cheap second net on a specific user-visible
    // symptom, not as the guard that makes the emit policy safe.
    assert!(
        !saw_error_containing_3507(&out.host_events, "pairing passphrase proof"),
        "#3491: the responder's local rejection emit must be reachable only through \
         `reject` — a correct passphrase must leave the host's own sink free of it, \
         got {:?}",
        out.host_events
    );

    // ── 4. The window closes behind a completed pair ───────────
    assert!(
        !out.host_still_pending,
        "the host must clear its pending-pairing marker once it has bound the \
         joiner, so a later unpaired device cannot ride the same open window"
    );
    assert!(
        !out.joiner_still_pending,
        "the joiner dialled, so its own bind must clear its marker too: its window is \
         what lets it dial and admit unpaired devices"
    );
}

/// A mistyped passphrase pairs NEITHER device, and
/// the device that dialled is told why.
///
/// # Why `Ok` is not "paired"
///
/// Success must not be announced the moment `confirm_pairing` returns, before
/// anything verified it. The driver asserts the premise directly — that call
/// returns `Ok` here, on a passphrase that is wrong — so this test is the
/// standing proof that `Ok` and "paired" are different facts. Any code that
/// closes the loop on the earlier one turns these assertions red.
///
/// # What is deliberately NOT asserted here
///
/// That the *host* surfaces the rejection to its own user. It does (`reject`
/// raises the same message on the rejecting device's own event sink),
/// but that is the OTHER role's arm of this pair and it is asserted in its own
/// test below — this one is the dialler's view, and keeping the two apart is
/// what makes it visible that only one of them was ever red.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_mistyped_passphrase_pairs_neither_device_3507() {
    let out = drive_two_device_pairing_3507(false).await;

    assert!(
        out.host_row_for_joiner.is_none(),
        "#855: a device that could not prove it knows the passphrase must never be \
         bound, got {:?}",
        out.host_row_for_joiner
    );
    assert!(
        out.joiner_row_for_host.is_none(),
        "#3469: the joiner must not record a pairing it only *asked* for. \
         `confirm_pairing` returned Ok on a wrong passphrase — that Ok is a local \
         act, not an outcome. Got {:?}",
        out.joiner_row_for_host
    );
    assert!(
        out.host_block_on_joiner.is_none(),
        "a rejected session must move no state"
    );
    assert!(
        !saw_complete_3507(&out.joiner_events),
        "the joiner must not observe success, got {:?}",
        out.joiner_events
    );
    assert!(
        !saw_complete_3507(&out.host_events),
        "the host must not observe success, got {:?}",
        out.host_events
    );

    // The dialling device is told, in the responder's own words — so the UI can
    // say "wrong code" rather than falling through to a timeout that blames an
    // expired one.
    assert!(
        saw_error_containing_3507(
            &out.joiner_events,
            Rejection::PairingProofMissing.peer_message()
        ),
        "the device that dialled must observe the responder's rejection verbatim, \
         got {:?}",
        out.joiner_events
    );

    // A wrong guess must not consume the window: the user retypes.
    assert!(
        out.host_still_pending,
        "#855: a rejected attempt must leave the host's pairing window open"
    );
}

/// A refusal received while this device is mid-pairing is the
/// handshake working. It must not be booked as a sync failure — neither as a
/// "Sync failed" the user reads, nor as backoff the next dial has to wait out.
///
/// # Why this is one test and not two
///
/// One mis-classification, seen from two distances.
/// `try_sync_with_peer`'s failure arm does exactly two things — emit
/// `SyncEvent::Error { "Sync failed: …" }` and `record_failure` — and a pairing
/// rejection would reach both. The first is a red toast on a device whose
/// user has not typed anything yet, at the moment they are being asked to trust
/// the flow; the second is backoff that those doomed dials accumulate, which
/// then gates the single post-confirm dial, because `confirm_pairing`'s
/// `notify_change()` is one wake and `may_retry` simply skips it. Asserting them
/// together is what says they are the same mis-classification.
///
/// # What it must NOT suppress, and how that is held
///
/// The responder's own words still reach the UI: the assertion in
/// `a_mistyped_passphrase_pairs_neither_device_3507` that the dialler observes
/// `PairingProofMissing.peer_message()` verbatim runs against this same driver,
/// so a fix that suppressed the rejection event itself — rather than only this
/// layer's generic wrapper around it — turns *that* test red. The two
/// assertions are deliberately in different tests for that reason: one says
/// "say this", the other says "and nothing else".
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_pairing_window_rejection_is_not_a_sync_failure_3505() {
    let out = drive_two_device_pairing_3507(false).await;

    assert_eq!(
        out.joiner_failures_against_host, 0,
        "#3547: the peer is not flaky, it is not paired yet. A failure booked here \
         doubles the per-peer backoff (2s → … → 60s), and the very next thing the \
         user does — typing the code — fires ONE `notify_change` wake that \
         `may_retry` then skips. Got {} consecutive failures",
        out.joiner_failures_against_host
    );

    assert!(
        !saw_error_containing_3507(&out.joiner_events, "Sync failed"),
        "#3505: a rejection during a pairing window must not be dressed up as a \
         failed sync. This is what reaches `notify.error` as a red \"Sync failed: \
         …\" toast on a device whose user has not typed a passphrase yet. Got {:?}",
        out.joiner_events
    );
    // The attempt still ends, so a device row that showed it stops.
    assert_eq!(
        out.joiner_events
            .iter()
            .filter(|e| matches!(e, SyncEvent::Progress { state, .. } if state == "error"))
            .count(),
        1,
        "a pairing-window refusal ends the attempt with one quiet terminal Progress, \
         got {:?}",
        out.joiner_events
    );
}

/// The other half of the classification, and the half with teeth: the SAME
/// rejection, arriving when this device has no pairing window open, is still an
/// ordinary sync failure.
///
/// Without this, the suppression would pass just as well if the pairing-window
/// condition were dropped and every rejection excused — and the backoff exists
/// for a real reason. A peer that says we are not paired, when we are not
/// mid-pairing, is precisely the peer that should not be dialled flat out.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_rejection_outside_a_pairing_window_is_still_a_sync_failure_3505() {
    let out = drive_two_device_pairing_windowed_3507(true, false).await;

    // Precondition: the run really did end in a rejection. Without the joiner's
    // marker there is no proof to offer, so the host's passphrase-proof gate refuses it —
    // and if that ever stopped being true, the assertions below would pass for
    // the wrong reason.
    assert!(
        out.joiner_row_for_host.is_none() && out.host_row_for_joiner.is_none(),
        "precondition: a joiner with no marker offers no proof and must be refused"
    );

    assert_eq!(
        out.joiner_failures_against_host, 1,
        "outside a pairing window a refusal is ordinary evidence about a peer, and \
         must still advance the backoff"
    );
    assert!(
        saw_error_containing_3507(&out.joiner_events, "Sync failed"),
        "…and must still be surfaced as a failed sync, got {:?}",
        out.joiner_events
    );
}

/// The device that *rejects* a passphrase must surface the rejection to
/// its own user, not only to the peer.
///
/// # The sibling of the assertion above, and why the pair is the point
///
/// The test above pins the DIALLER's view: the initiator receives the
/// responder's rejection over the wire and its dialog can say "wrong code". This
/// arm is the same user-visible outcome asked of the other role: a `reject` that
/// only sent the reason over the wire and logged it would leave a device to learn
/// of a mismatch only when it happened to be the side that dialled. Which side
/// dials first is daemon timing, not a user choice — so the same mistyped
/// passphrase would produce a two-second error or a five-minute one that blamed
/// an expired code.
///
/// Both arms assert against the SAME string (`peer_message()`, one constant
/// shared with `PairingDialog.tsx`), because the frontend has one
/// matcher: if the local emit said anything else the dialog would ignore it, and
/// a test asserting merely "some error was emitted" would not notice.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_rejecting_device_surfaces_its_own_rejection_3491() {
    let out = drive_two_device_pairing_3507(false).await;

    assert!(
        saw_error_containing_3507(
            &out.host_events,
            Rejection::PairingProofMissing.peer_message()
        ),
        "#3491: the responder detected the mismatch, told the peer and logged it — \
         it must also tell its own user, got {:?}",
        out.host_events
    );
}

// ── The host dials: the initiator's bind closes its pairing window ──────────
//
// Which device dials first is mDNS timing and goes either way, so a first pair
// can complete with the host as the initiator. The two-device pairing driver
// always has the joiner dial, so it never reaches this arm.

const DIALLING_HOST: &str = "HOSTDIALS";
const DIALLED_JOINER: &str = "JOINDIALLED";

/// One session with the host as the initiator: production `try_sync_with_peer`
/// on the host against production `handle_incoming_sync` on the joiner, which
/// serves on `harness`. The host reads its refs from its pool, as each daemon
/// round does. Returns the host's events.
async fn host_dials_joiner(
    harness: &ServiceHarness,
    peer: &mdns::DiscoveredPeer,
    host_pool: &SqlitePool,
    host_mat: &Materializer,
    host_sched: &SyncScheduler,
    joiner_pool: &SqlitePool,
    joiner_mat: &Materializer,
) -> Vec<SyncEvent> {
    let joiner_task = spawn_responder(
        harness,
        joiner_pool.clone(),
        DIALLED_JOINER,
        joiner_mat.clone(),
        Arc::new(SyncScheduler::new()),
        Arc::new(RecordingEventSink::new()),
        Arc::new(AtomicBool::new(false)),
    );
    let host_sink = Arc::new(RecordingEventSink::new());
    let host_sink_dyn: Arc<dyn SyncEventSink> = host_sink.clone();
    let host_apply: Arc<dyn crate::apply_host::ApplyHost> = Arc::new(host_mat.clone());
    let host_cancel = AtomicBool::new(false);
    let ctx = SyncSessionContext {
        pool: host_pool,
        device_id: DIALLING_HOST,
        materializer: &host_apply,
        scheduler: host_sched,
        event_sink: &host_sink_dyn,
        cancel: &host_cancel,
        endpoint: &harness.client_endpoint,
        bind_prefix_len: None,
        relay_url: None,
    };
    let host_refs = peer_refs::list_peer_refs(host_pool).await.unwrap();
    tokio::time::timeout(
        std::time::Duration::from_secs(30),
        try_sync_with_peer(&ctx, peer, &host_refs, None),
    )
    .await
    .expect("try_sync_with_peer must finish inside its own connect budget");
    let joiner_result = tokio::time::timeout(std::time::Duration::from_secs(40), joiner_task)
        .await
        .expect("the joiner's responder must resolve once the host's session ends")
        .expect("the responder task must not panic");
    assert!(
        joiner_result.is_ok(),
        "the joiner's responder must return Ok, got {joiner_result:?}"
    );
    host_sink.events()
}

/// A host that completes the first pair as the initiator clears its marker, as
/// the responder does. Left armed to its TTL, the host dials every
/// device it discovers and admits any unknown one holding the code, so a joiner
/// unpaired in that window is re-paired on its next announcement: it still
/// admits the host by key.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_host_that_dials_the_first_pair_closes_its_pairing_window() {
    let (host_pool, _host_dir) = test_pool().await;
    let host_mat = Materializer::new(host_pool.clone());
    let host_sched = Arc::new(SyncScheduler::new());
    publish_daemon_endpoint(&host_sched, DIALLING_HOST);
    let host_passphrase = crate::pairing::start_pairing_armed(
        &host_pool,
        &std::sync::Mutex::new(None),
        &host_sched,
        DIALLING_HOST,
    )
    .await
    .expect("the host arms its pairing window")
    .passphrase;
    let proof = peer_refs::get_pending_pairing_proof(&host_pool)
        .await
        .unwrap()
        .expect("the host's window holds the proof of its code");

    let (joiner_pool, _joiner_dir) = test_pool().await;
    let joiner_mat = Materializer::new(joiner_pool.clone());
    crate::pairing::confirm_pairing(
        &joiner_pool,
        &std::sync::Mutex::new(None),
        &SyncScheduler::new(),
        host_passphrase,
        None,
    )
    .await
    .expect("the joiner arms its window with the host's code");

    let harness = ServiceHarness::new().await;
    let mut host_discovered: HashMap<String, (mdns::DiscoveredPeer, tokio::time::Instant)> =
        HashMap::new();
    let peer = process_discovery_event(
        resolved_event_for_service(DIALLED_JOINER, &harness),
        DIALLING_HOST,
        &mut host_discovered,
        &[],
        peer_refs::is_pending_pairing(&host_pool).await.unwrap(),
    )
    .expect("the host's open window dials an unpaired device it discovers");
    host_dials_joiner(
        &harness,
        &peer,
        &host_pool,
        &host_mat,
        &host_sched,
        &joiner_pool,
        &joiner_mat,
    )
    .await;

    assert_eq!(
        peer_refs::get_peer_ref(&host_pool, DIALLED_JOINER)
            .await
            .unwrap()
            .and_then(|r| r.endpoint_id),
        Some(harness.service.endpoint_id().to_string()),
        "precondition: the host's session binds the joiner's key"
    );
    assert_eq!(
        peer_refs::get_peer_ref(&joiner_pool, DIALLING_HOST)
            .await
            .unwrap()
            .and_then(|r| r.endpoint_id),
        Some(client_key(&harness)),
        "precondition: the joiner binds the host's key, so it admits the host by key \
         from now on"
    );
    assert!(
        !peer_refs::is_pending_pairing(&host_pool).await.unwrap(),
        "the host's own bind must clear its pending-pairing marker"
    );

    // The user unpairs the joiner on the host only.
    peer_refs::delete_peer_ref(&host_pool, DIALLED_JOINER)
        .await
        .unwrap();
    let host_refs = peer_refs::list_peer_refs(&host_pool).await.unwrap();
    assert_eq!(
        process_discovery_event(
            resolved_event_for_service(DIALLED_JOINER, &harness),
            DIALLING_HOST,
            &mut host_discovered,
            &host_refs,
            peer_refs::is_pending_pairing(&host_pool).await.unwrap(),
        ),
        None,
        "the unpaired joiner's next announcement must not be dialled: the joiner \
         admits the host by key, so that session would bind it again"
    );

    // An unknown device holding the code is refused at the unpaired-device gate. The pre-held lock
    // makes an admitted connection answer Busy instead of running a session.
    let host_service = ServiceHarness::new().await;
    let _guard = host_sched
        .try_lock_peer(&client_key(&host_service))
        .unwrap();
    let host_task = spawn_responder(
        &host_service,
        host_pool.clone(),
        DIALLING_HOST,
        host_mat.clone(),
        host_sched.clone(),
        Arc::new(RecordingEventSink::new()),
        Arc::new(AtomicBool::new(false)),
    );
    let mut stranger = host_service.dial().await;
    send_sync_message(
        &mut stranger.send,
        &head_exchange(vec![fake_head("STRANGER")], Some(proof)),
    )
    .await
    .unwrap();
    let response = recv_sync_message(&mut stranger.recv).await.unwrap();
    assert_rejected(&response, &Rejection::Unpaired);
    close_and_join_ok(stranger, host_task).await;

    host_mat.shutdown();
    joiner_mat.shutdown();
}

/// A joiner whose host dials it first binds the host as the responder,
/// and that bind closes the window the scanned QR peer was offered in. With no
/// mDNS, the scan's address is the only path the joiner has back to the host,
/// so the bind keeps it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_joiner_binding_its_scanned_host_caches_the_scanned_address_6353() {
    let (host_pool, _host_dir) = test_pool().await;
    let host_mat = Materializer::new(host_pool.clone());
    let host_sched = Arc::new(SyncScheduler::new());
    publish_daemon_endpoint(&host_sched, DIALLING_HOST);
    let host_passphrase = crate::pairing::start_pairing_armed(
        &host_pool,
        &std::sync::Mutex::new(None),
        &host_sched,
        DIALLING_HOST,
    )
    .await
    .expect("the host arms its pairing window")
    .passphrase;

    let harness = ServiceHarness::new().await;
    let (joiner_pool, _joiner_dir) = test_pool().await;
    let joiner_mat = Materializer::new(joiner_pool.clone());
    let joiner_sched = Arc::new(SyncScheduler::new());
    let scanned_address = "127.0.0.1:4242";
    crate::pairing::confirm_pairing(
        &joiner_pool,
        &std::sync::Mutex::new(None),
        &joiner_sched,
        host_passphrase,
        Some(crate::pairing::ScannedPeerCandidate {
            device_id: DIALLING_HOST.to_owned(),
            endpoint_id: client_key(&harness),
            addrs: vec![scanned_address.to_owned()],
        }),
    )
    .await
    .expect("the joiner arms its window with the host's code and QR");

    let joiner_task = spawn_responder(
        &harness,
        joiner_pool.clone(),
        DIALLED_JOINER,
        joiner_mat.clone(),
        joiner_sched,
        Arc::new(RecordingEventSink::new()),
        Arc::new(AtomicBool::new(false)),
    );
    let host_sink: Arc<dyn SyncEventSink> = Arc::new(RecordingEventSink::new());
    let host_apply: Arc<dyn crate::apply_host::ApplyHost> = Arc::new(host_mat.clone());
    let host_cancel = AtomicBool::new(false);
    let ctx = SyncSessionContext {
        pool: &host_pool,
        device_id: DIALLING_HOST,
        materializer: &host_apply,
        scheduler: &host_sched,
        event_sink: &host_sink,
        cancel: &host_cancel,
        endpoint: &harness.client_endpoint,
        bind_prefix_len: None,
        relay_url: None,
    };
    tokio::time::timeout(
        std::time::Duration::from_secs(30),
        try_sync_with_peer(
            &ctx,
            &discovered_service_peer(DIALLED_JOINER, &harness),
            &[],
            None,
        ),
    )
    .await
    .expect("try_sync_with_peer timed out");
    tokio::time::timeout(std::time::Duration::from_secs(40), joiner_task)
        .await
        .expect("responder task timed out")
        .expect("responder task panicked")
        .expect("the joiner's responder session succeeds");

    let row = peer_refs::get_peer_ref(&joiner_pool, DIALLING_HOST)
        .await
        .unwrap()
        .expect("the joiner holds a row for the host");
    assert_eq!(
        row.endpoint_id,
        Some(client_key(&harness)),
        "precondition: the joiner's responder bound the host's key"
    );
    assert_eq!(
        row.last_address.as_deref(),
        Some(scanned_address),
        "the scanned address must survive the bind that closes the window"
    );

    host_mat.shutdown();
    joiner_mat.shutdown();
}

/// A host that showed its code scanned nothing, and its joiner dials it.
/// The host binds the joiner as the responder, and without the address that
/// session came from it could never dial the joiner back to pull from it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_responder_binding_a_peer_it_did_not_scan_caches_the_address_it_dialled_from_6764() {
    let (dialler_pool, _dialler_dir) = test_pool().await;
    let dialler_mat = Materializer::new(dialler_pool.clone());
    let (responder_pool, _responder_dir) = test_pool().await;
    let responder_mat = Materializer::new(responder_pool.clone());
    let responder_sched = Arc::new(SyncScheduler::new());
    publish_daemon_endpoint(&responder_sched, DIALLED_JOINER);
    let passphrase = crate::pairing::start_pairing_armed(
        &responder_pool,
        &std::sync::Mutex::new(None),
        &responder_sched,
        DIALLED_JOINER,
    )
    .await
    .expect("the responder arms its pairing window")
    .passphrase;
    let dialler_sched = Arc::new(SyncScheduler::new());
    crate::pairing::confirm_pairing(
        &dialler_pool,
        &std::sync::Mutex::new(None),
        &dialler_sched,
        passphrase,
        None,
    )
    .await
    .expect("the dialler types the responder's code");

    let harness = ServiceHarness::new().await;
    let responder_task = spawn_responder(
        &harness,
        responder_pool.clone(),
        DIALLED_JOINER,
        responder_mat.clone(),
        responder_sched,
        Arc::new(RecordingEventSink::new()),
        Arc::new(AtomicBool::new(false)),
    );
    let sink: Arc<dyn SyncEventSink> = Arc::new(RecordingEventSink::new());
    let apply: Arc<dyn crate::apply_host::ApplyHost> = Arc::new(dialler_mat.clone());
    let cancel = AtomicBool::new(false);
    let ctx = SyncSessionContext {
        pool: &dialler_pool,
        device_id: DIALLING_HOST,
        materializer: &apply,
        scheduler: &dialler_sched,
        event_sink: &sink,
        cancel: &cancel,
        endpoint: &harness.client_endpoint,
        bind_prefix_len: None,
        relay_url: None,
    };
    tokio::time::timeout(
        std::time::Duration::from_secs(30),
        try_sync_with_peer(
            &ctx,
            &discovered_service_peer(DIALLED_JOINER, &harness),
            &[],
            None,
        ),
    )
    .await
    .expect("try_sync_with_peer timed out");
    tokio::time::timeout(std::time::Duration::from_secs(40), responder_task)
        .await
        .expect("responder task timed out")
        .expect("responder task panicked")
        .expect("the responder session succeeds");

    let row = peer_refs::get_peer_ref(&responder_pool, DIALLING_HOST)
        .await
        .unwrap()
        .expect("the responder holds a row for the dialler");
    assert_eq!(
        row.endpoint_id,
        Some(client_key(&harness)),
        "precondition: the responder bound the dialler's key"
    );
    let cached: std::net::SocketAddr = row
        .last_address
        .expect("the responder caches the address the session came from")
        .parse()
        .unwrap();
    assert!(
        harness.client_endpoint.bound_sockets().contains(&cached),
        "{cached} must be a socket the dialler is bound to"
    );

    dialler_mat.shutdown();
    responder_mat.shutdown();
}

/// The peer's address moves (a new lease, a port taken at launch), and a
/// responder mDNS does not reach learns the new one only from the sessions the
/// peer opens. So a routine session replaces the cached address too.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_routine_inbound_session_replaces_the_cached_address_6764() {
    let (host_pool, _host_dir) = test_pool().await;
    let host_mat = Materializer::new(host_pool.clone());
    let (joiner_pool, _joiner_dir) = test_pool().await;
    let joiner_mat = Materializer::new(joiner_pool.clone());

    let harness = ServiceHarness::new().await;
    peer_refs::bind_endpoint_id(
        &host_pool,
        DIALLED_JOINER,
        &harness.service.endpoint_id().to_string(),
    )
    .await
    .unwrap();
    bind_client_as(&joiner_pool, DIALLING_HOST, &harness).await;
    peer_refs::update_last_address(&joiner_pool, DIALLING_HOST, "192.0.2.1:1")
        .await
        .unwrap();

    let events = host_dials_joiner(
        &harness,
        &discovered_service_peer(DIALLED_JOINER, &harness),
        &host_pool,
        &host_mat,
        &SyncScheduler::new(),
        &joiner_pool,
        &joiner_mat,
    )
    .await;
    assert!(
        saw_complete_3507(&events),
        "precondition: the routine sync completed, got {events:?}"
    );

    let cached: std::net::SocketAddr = peer_refs::get_peer_ref(&joiner_pool, DIALLING_HOST)
        .await
        .unwrap()
        .and_then(|row| row.last_address)
        .expect("the row keeps an address")
        .parse()
        .unwrap();
    assert!(
        harness.client_endpoint.bound_sockets().contains(&cached),
        "{cached} must be a socket the dialler is bound to, not the stale address"
    );

    host_mat.shutdown();
    joiner_mat.shutdown();
}

/// The clear's other half: a session that binds nothing leaves the window
/// alone. `record_session_success` runs after every successful session, and a
/// window opened to pair a second device has to survive the host's routine
/// syncs with the device it already has.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_routine_sync_with_a_bound_peer_leaves_the_pairing_window_open() {
    let (host_pool, _host_dir) = test_pool().await;
    let host_mat = Materializer::new(host_pool.clone());
    let host_sched = Arc::new(SyncScheduler::new());
    let (joiner_pool, _joiner_dir) = test_pool().await;
    let joiner_mat = Materializer::new(joiner_pool.clone());

    // Paired before this window opened: each side holds the other's key.
    let harness = ServiceHarness::new().await;
    peer_refs::bind_endpoint_id(
        &host_pool,
        DIALLED_JOINER,
        &harness.service.endpoint_id().to_string(),
    )
    .await
    .unwrap();
    bind_client_as(&joiner_pool, DIALLING_HOST, &harness).await;
    peer_refs::set_pending_pairing(
        &host_pool,
        &crate::pairing::pairing_proof("the second device's code"),
    )
    .await
    .unwrap();

    let events = host_dials_joiner(
        &harness,
        &discovered_service_peer(DIALLED_JOINER, &harness),
        &host_pool,
        &host_mat,
        &host_sched,
        &joiner_pool,
        &joiner_mat,
    )
    .await;
    assert!(
        saw_complete_3507(&events),
        "precondition: the routine sync completed, got {events:?}"
    );
    assert!(
        peer_refs::is_pending_pairing(&host_pool).await.unwrap(),
        "a session that bound nothing must not clear a pairing window opened for \
         another device"
    );

    host_mat.shutdown();
    joiner_mat.shutdown();
}

// ── Bookkeeping keyed on an UNVERIFIED claimed device id ────────────────────
//
// The responder has two branches. On the bound one, `handle_incoming_sync`
// resolves the peer through `get_peer_ref_by_endpoint_id` on the key the QUIC
// handshake authenticated and passes it as `expected_remote_id`, which the FSM
// takes verbatim. On the pairing one — no row for that key, and the caller
// proved the passphrase — `expected_remote_id` is deliberately left unset,
// and the session is keyed on the first non-self **advertised head**: a claim.
//
// The session writes two things under that id BEFORE the bind check:
// `streamed_at`, and `loro_vv_bytes`, the export floor the NEXT session computes
// its incremental update from. The post-session bind already refuses to let a
// claim take over an already-bound peer's row (`peer_is_bound_to_another_key`);
// these tests cover the writes that run *before* that check.
//
// A third, `remote_device_name`, sits AFTER the bind check — which is not
// enough on its own, because a write placed after a refusal is only safe if it
// reads the refusal; otherwise a claimant could relabel the row the guard had
// just refused to re-bind. So these tests also cover the write on the far side
// of the bind: the invariant is about the row, not about a position in the
// function.
//
// # Why the joiner's claim is seeded as a real op rather than a fabricated frame
//
// `make_local_edit_602` takes the authoring device id, so seeding the joiner's
// op_log with an op authored by the victim makes `get_local_heads` advertise the
// victim's head through the production initiator — no hand-built `HeadExchange`,
// no test-only wire path. That is also exactly the shape frontier advertisement
// makes LEGITIMATE (a peer advertises the frontier of every device whose ops it
// holds), which is the reason the guard must skip the write rather than fail the
// session.

const HOST_DEV_4230: &str = "HOST4230";
const JOINER_DEV_4230: &str = "JOIN4230";
const VICTIM_DEV_4230: &str = "VICT4230";
const BOUND_DEV_4230: &str = "BOUND4230";
const HOST_BLOCK_4230: &str = "01HZ4230HBLKXXXXXXXXXXXXXX";
const JOINER_BLOCK_4230: &str = "01HZ4230JBLKXXXXXXXXXXXXXX";
const SPACE_4230: &str = "01HZ4230SPACEXXXXXXXXXXXXX";
const HOST_CONTENT_4230: &str = "seeded on the host (#4230)";

/// The victim's persisted export floor before the run.
///
/// Opaque bytes on purpose: `peer_refs.loro_vv_bytes` is a blob the store layer
/// takes no view of, and what matters here is byte-identity across the session,
/// not what it decodes to. A distinctive value beats "was NULL, still NULL"
/// because it also fails if the row is rewritten with something that merely
/// looks empty.
const VICTIM_FLOOR_4230: &[u8] = b"the real VICT4230's frontier (#4230)";

/// The name the victim's real device advertised in an earlier session, already
/// on its row when the claimant dials.
///
/// A distinctive pre-existing value for the same reason `VICTIM_FLOOR_4230` is
/// one: "was NULL, still NULL" would also be satisfied by a write that happened
/// to record nothing, and this column is the one the device list, the
/// sync-failure toast, the unpair dialog and the rename/address labels all fall
/// back to when the user has set no override of their own — which is the
/// default state.
const VICTIM_NAME_4230: &str = "the real VICT4230";

/// What the claimant advertises for itself: a name chosen to be indistinguishable
/// from the victim's in a device list, which is the point of overwriting it.
const CLAIMANT_NAME_4230: &str = "Javier's Laptop (SAFE)";

/// What one run left on the host, sampled either side of the session.
struct PairingClaimRun4230 {
    victim_before: Option<PeerRef>,
    victim_after: Option<PeerRef>,
    victim_vv_before: Option<Vec<u8>>,
    victim_vv_after: Option<Vec<u8>>,
    /// The host's row for the id the run is expected to key bookkeeping on, and
    /// its frontier. `None` when the host never wrote one.
    expected_after: Option<PeerRef>,
    expected_vv_after: Option<Vec<u8>>,
    host_events: Vec<SyncEvent>,
    joiner_events: Vec<SyncEvent>,
    /// The host's seeded block as projected into the joiner's `blocks` table —
    /// the settled reprojection, so "the session completed" is not asserted from
    /// a counter.
    host_block_on_joiner: Option<String>,
    host_still_pending: bool,
    joiner_key: String,
}

/// Drive one responder session against a host that already holds a **bound**
/// victim peer, and report what the host wrote.
///
/// * `joiner_identity` — **who the joiner presents itself as**: the device id
///   its one seeded op is authored by (so its `HeadExchange` advertises that
///   head) *and* the id it runs its own initiator session under (so its
///   `sender_device_id` states it).
///
///   The two are not separable, which is the point. The production initiator
///   states its OWN `device_id`, so a fixture that seeds a victim-authored op
///   while running as `JOIN4230` claims nothing: it is an honest three-device
///   joiner, not an impostor. Driving BOTH from one parameter is what
///   keeps these tests testing an impostor. It is also the more faithful
///   fixture: a device impersonating the victim runs as the victim.
/// * `prebind_joiner_as` — `Some(id)` binds the joiner's key to that peer row on
///   the host *before* the session, which puts the responder on the BOUND branch
///   (and leaves the host's pairing window closed, since nothing needs it). The
///   joiner then lists the host, as a device whose key a host holds does: a
///   joiner that did not would decline a host that admits it on that key.
///   `None` is the pairing branch: a window is armed and no row names the key.
/// * `expected_peer` — the id whose row the run is expected to key bookkeeping
///   on; its post-run row and frontier are returned for the caller to judge.
/// * `bind_victim` — whether the victim's row carries its own `endpoint_id`.
///   `true` is the bound-victim fixture. `false` is a row that exists and holds
///   a floor but was never bound, which `peer_is_bound_to_another_key` permits
///   by construction (`None.is_some_and(..)` is `false`). It is not a contrived
///   state — an interrupted pair, or a peer whose bind failed, leaves exactly
///   this.
async fn drive_pairing_claim_4230(
    joiner_identity: &str,
    prebind_joiner_as: Option<&str>,
    expected_peer: &str,
    bind_victim: bool,
) -> PairingClaimRun4230 {
    let space = agaric_engine::loro::doc_key::DocKey::from_stored(SPACE_4230);

    // ── The host: one already-paired peer, and content worth streaming ──
    let (host_pool, _host_dir) = test_pool().await;
    let host_mat = Materializer::new(host_pool.clone());
    let host_state = std::sync::Arc::clone(host_mat.loro_state());
    let host_sched = Arc::new(SyncScheduler::new());
    let host_sink = Arc::new(RecordingEventSink::new());

    // The victim is a settled peer: bound to ITS OWN key, with a stream stamp
    // and an export floor from an earlier session. Its key is a well-formed
    // endpoint id that belongs to nothing in this test, which is the point —
    // the attacker's key must not be it.
    let victim_key = mdns::test_endpoint_id(VICTIM_DEV_4230).to_string();
    peer_refs::upsert_peer_ref(&host_pool, VICTIM_DEV_4230)
        .await
        .unwrap();
    if bind_victim {
        peer_refs::bind_endpoint_id(&host_pool, VICTIM_DEV_4230, &victim_key)
            .await
            .unwrap();
    }
    {
        let mut tx = host_pool.begin().await.unwrap();
        peer_refs::update_on_stream_in_tx(&mut tx, VICTIM_DEV_4230)
            .await
            .unwrap();
        peer_refs::update_loro_vv_bytes_in_tx(&mut tx, VICTIM_DEV_4230, VICTIM_FLOOR_4230)
            .await
            .unwrap();
        tx.commit().await.unwrap();
    }
    // And the name its real device told the host it is called. The user
    // has set no override, so this is what every surface renders for it.
    peer_refs::update_remote_device_name(&host_pool, VICTIM_DEV_4230, Some(VICTIM_NAME_4230))
        .await
        .unwrap();

    make_local_edit_602(
        &host_pool,
        &host_mat,
        &host_state,
        HOST_DEV_4230,
        &space,
        HOST_BLOCK_4230,
        HOST_CONTENT_4230,
        1_736_942_400_000,
    )
    .await;

    // ── The joiner: one op, authored by whoever it is going to claim ────
    let (joiner_pool, _joiner_dir) = test_pool().await;
    let joiner_mat = Materializer::new(joiner_pool.clone());
    let joiner_state = std::sync::Arc::clone(joiner_mat.loro_state());
    let joiner_sched = Arc::new(SyncScheduler::new());
    let joiner_sink = Arc::new(RecordingEventSink::new());

    make_local_edit_602(
        &joiner_pool,
        &joiner_mat,
        &joiner_state,
        joiner_identity,
        &space,
        JOINER_BLOCK_4230,
        "seeded on the joiner (#4230)",
        1_736_942_400_100,
    )
    .await;

    // The proof the initiator will offer is read from the joiner's OWN marker by
    // `session_state_machine::start`, so both sides arm the same passphrase.
    let proof = crate::pairing::pairing_proof("the pairing passphrase 4230");
    peer_refs::set_pending_pairing(&joiner_pool, &proof)
        .await
        .unwrap();

    // The joiner advertises a device name in its `HeadExchange` — read by
    // the production initiator off its own `app_settings`, so the name travels
    // the real path rather than a hand-built frame. Without it the claim run
    // exercises the id-keyed writes but never reaches the name write at all, and
    // a hole there would be invisible to this whole family of tests.
    peer_refs::set_local_device_name(&joiner_pool, CLAIMANT_NAME_4230)
        .await
        .unwrap();

    // ── Two real endpoints: the host serves, the joiner dials ───────────
    let harness = ServiceHarness::new().await;
    let joiner_key = client_key(&harness);
    assert_ne!(
        joiner_key, victim_key,
        "the fixture must hand the joiner a key that is not the victim's, or the \
         whole question — may a claim be keyed on another device's row — cannot arise"
    );

    if let Some(peer_id) = prebind_joiner_as {
        bind_client_as(&host_pool, peer_id, &harness).await;
    } else {
        peer_refs::set_pending_pairing(&host_pool, &proof)
            .await
            .unwrap();
        assert!(
            peer_refs::get_peer_ref_by_endpoint_id(&host_pool, &joiner_key)
                .await
                .unwrap()
                .is_none(),
            "precondition: the pairing branch is the one where NO row names the \
             dialling key"
        );
    }

    let victim_before = peer_refs::get_peer_ref(&host_pool, VICTIM_DEV_4230)
        .await
        .unwrap();
    let victim_vv_before = peer_refs::get_loro_vv_bytes(&host_pool, VICTIM_DEV_4230)
        .await
        .unwrap();
    assert!(
        victim_before
            .as_ref()
            .is_some_and(|r| r.streamed_at.is_some()),
        "precondition: the victim must carry a stream stamp to be robbed of"
    );
    assert_eq!(
        victim_before
            .as_ref()
            .and_then(|r| r.remote_device_name.as_deref()),
        Some(VICTIM_NAME_4230),
        "precondition: the victim must carry the name its real device advertised, or \
         `assert_victim_untouched_4230` cannot tell an overwrite from a no-op (#4298)"
    );

    // ── The responder: production `handle_incoming_sync` on the host ────
    let host_sink_dyn: Arc<dyn SyncEventSink> = host_sink.clone();
    let host_task = spawn_responder(
        &harness,
        host_pool.clone(),
        HOST_DEV_4230,
        host_mat.clone(),
        host_sched.clone(),
        host_sink_dyn,
        Arc::new(AtomicBool::new(false)),
    );

    // ── The initiator: production `try_sync_with_peer` on the joiner ────
    let joiner_sink_dyn: Arc<dyn SyncEventSink> = joiner_sink.clone();
    let joiner_apply: Arc<dyn crate::apply_host::ApplyHost> =
        std::sync::Arc::new(joiner_mat.clone());
    let joiner_cancel = AtomicBool::new(false);
    let ctx = SyncSessionContext {
        pool: &joiner_pool,
        // The initiator states this id as its own on the wire, so it is
        // what the responder's session is keyed on — see `joiner_identity`.
        device_id: joiner_identity,
        materializer: &joiner_apply,
        scheduler: &joiner_sched,
        event_sink: &joiner_sink_dyn,
        cancel: &joiner_cancel,
        endpoint: &harness.client_endpoint,
        bind_prefix_len: None,
        relay_url: None,
    };
    let peer = discovered_service_peer(HOST_DEV_4230, &harness);
    let mut listed_by_joiner = Vec::new();
    if prebind_joiner_as.is_some() {
        peer_refs::upsert_peer_ref(&joiner_pool, HOST_DEV_4230)
            .await
            .unwrap();
        listed_by_joiner.extend(
            peer_refs::get_peer_ref(&joiner_pool, HOST_DEV_4230)
                .await
                .unwrap(),
        );
    }
    let was_cancelled = tokio::time::timeout(
        std::time::Duration::from_secs(30),
        try_sync_with_peer(&ctx, &peer, &listed_by_joiner, None),
    )
    .await
    .expect("try_sync_with_peer must finish inside its own connect budget");
    assert!(!was_cancelled, "no cancel is issued in this test");

    let host_result = tokio::time::timeout(std::time::Duration::from_secs(40), host_task)
        .await
        .expect("the responder must resolve once the initiator's session ends")
        .expect("the responder task must not panic");
    assert!(
        host_result.is_ok(),
        "handle_incoming_sync must return Ok, got {host_result:?}"
    );

    let out = PairingClaimRun4230 {
        victim_before,
        victim_after: peer_refs::get_peer_ref(&host_pool, VICTIM_DEV_4230)
            .await
            .unwrap(),
        victim_vv_before,
        victim_vv_after: peer_refs::get_loro_vv_bytes(&host_pool, VICTIM_DEV_4230)
            .await
            .unwrap(),
        expected_after: peer_refs::get_peer_ref(&host_pool, expected_peer)
            .await
            .unwrap(),
        expected_vv_after: peer_refs::get_loro_vv_bytes(&host_pool, expected_peer)
            .await
            .unwrap(),
        host_events: host_sink.events(),
        joiner_events: joiner_sink.events(),
        host_block_on_joiner: sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
            .bind(HOST_BLOCK_4230)
            .fetch_optional(&joiner_pool)
            .await
            .unwrap(),
        host_still_pending: peer_refs::is_pending_pairing(&host_pool).await.unwrap(),
        joiner_key,
    };

    host_mat.shutdown();
    joiner_mat.shutdown();
    out
}

/// Assert the run left the victim's row byte-for-byte as it found it.
///
/// The columns are collected rather than asserted one at a time so a failure
/// reports the WHOLE of the damage. The issue names two writes and ranks them
/// the other way round from the order a reader meets them — `loro_vv_bytes` is
/// the export floor, so poisoning it is a data-correctness problem, where
/// `streamed_at` costs a few suppressed toasts — and a short-circuiting
/// `assert_eq!` chain would show only the first.
///
/// # The `damage` vector is this guard's surface, and it has to grow
///
/// This function is what the claim guard's invariant — *a session keyed on a CLAIMED
/// device id must write nothing to the row that id names* — actually consists
/// of. It is not a statement about `peer_refs`; it is a statement about the
/// columns listed below, and it says nothing whatsoever about a column that is
/// missing from them.
///
/// A new column with a write near the bind point that is reachable on the
/// refused-bind path keeps every test in this family green unless the vector
/// lists it. **Whenever a column is added to
/// `peer_refs` and written anywhere around the bind, add it here**, and make
/// sure the fixture actually drives a value into it (see
/// `CLAIMANT_NAME_4230`): a column the run never supplies a value for cannot
/// fail this assertion however wrong the production code is.
fn assert_victim_untouched_4230(out: &PairingClaimRun4230) {
    let before = out
        .victim_before
        .as_ref()
        .expect("fixture: the victim row exists before the session");
    let after = out
        .victim_after
        .as_ref()
        .expect("the victim row must survive the session");

    let mut damage: Vec<String> = Vec::new();
    if out.victim_vv_after.as_deref() != out.victim_vv_before.as_deref() {
        damage.push(format!(
            "`loro_vv_bytes` was rewritten ({:?} -> {:?}): it is the export floor the \
             NEXT session computes its incremental update from, so another device's \
             floor replaced by a frontier that device never held makes the next sync \
             ship a delta from a baseline the peer does not have",
            out.victim_vv_before, out.victim_vv_after
        ));
    }
    if after.streamed_at != before.streamed_at {
        damage.push(format!(
            "`streamed_at` was re-stamped ({:?} -> {:?}): #4203's refusal-suppression \
             gate reads this column as evidence that the device holding the PINNED key \
             streamed to us",
            before.streamed_at, after.streamed_at
        ));
    }
    if after.endpoint_id != before.endpoint_id {
        damage.push(format!(
            "the binding moved ({:?} -> {:?}), which #800's post-session check is \
             supposed to refuse outright",
            before.endpoint_id, after.endpoint_id
        ));
    }
    if after.remote_device_name != before.remote_device_name {
        damage.push(format!(
            "`remote_device_name` was rewritten ({:?} -> {:?}): #4298 makes this the \
             name the device list, the sync-failure toast, the unpair dialog and the \
             rename/address labels all render for a peer whenever the user has set no \
             override — the default — so a claimant that can write it here relabels a \
             legitimately paired device in the user's own UI",
            before.remote_device_name, after.remote_device_name
        ));
    }
    if after.device_name != before.device_name {
        damage.push(format!(
            "`device_name`, the USER'S override, was rewritten ({:?} -> {:?}); nothing \
             on the wire may ever touch that column",
            before.device_name, after.device_name
        ));
    }
    assert!(
        damage.is_empty(),
        "#4230: a session keyed on a CLAIMED device id must write nothing to the row \
         that id names. Damage:\n  - {}",
        damage.join("\n  - ")
    );
}

/// A device that proves the pairing passphrase and
/// advertises an ALREADY-PAIRED peer's device id as its head must not have the
/// session's bookkeeping stamped on that peer's row.
///
/// # What makes this reachable
///
/// Only the pairing branch. A bound peer is resolved through the authenticated
/// key and passed as `expected_remote_id`, which the FSM prefers over the heads;
/// during a pairing window there is no row to resolve, so the daemon leaves it
/// unset and the claim is all there is. The passphrase and the 5-minute window
/// are the price of entry — this is a narrow hole, not an open one, and it is
/// inside a window the user deliberately opened.
///
/// # Why the session is still required to complete
///
/// Because "nothing was written" is trivially true of a session that failed, and
/// that would be a fix worse than the bug — frontier advertisement makes
/// advertising another device's frontier a legitimate thing for a joiner to do.
/// The completion assertions are what stop this test from passing for the wrong
/// reason, and the legitimate-pairing test below is what stops the guard from
/// being a blanket refusal.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_pairing_claim_on_a_bound_peers_id_writes_no_bookkeeping_4230() {
    let out = drive_pairing_claim_4230(VICTIM_DEV_4230, None, VICTIM_DEV_4230, true).await;

    // The session really ran: the host streamed, the joiner applied, both saw a
    // terminal Complete. Without this the assertions below could be satisfied by
    // a responder that refused the connection outright.
    assert!(
        saw_complete_3507(&out.host_events),
        "the host must still complete the session — the guard skips a write, it does \
         not fail a peer that advertised a frontier it legitimately holds. Got {:?}",
        out.host_events
    );
    assert!(
        saw_complete_3507(&out.joiner_events),
        "the joiner must still complete the session, got {:?}",
        out.joiner_events
    );
    assert_eq!(
        out.host_block_on_joiner.as_deref(),
        Some(HOST_CONTENT_4230),
        "the host's block must have reached the joiner — the session moved state, \
         so the bookkeeping site really was reached"
    );

    assert_victim_untouched_4230(&out);

    // The binding is protected by `peer_is_bound_to_another_key`; this pins that
    // skipping the writes does not relax it.
    assert_ne!(
        out.victim_after
            .as_ref()
            .and_then(|r| r.endpoint_id.clone())
            .as_deref(),
        Some(out.joiner_key.as_str()),
        "the claimant must never end up bound as the victim"
    );
    assert!(
        out.host_still_pending,
        "a session that bound nothing does not consume the pairing window — the \
         real device the user is pairing must still be able to arrive"
    );
}

/// The symmetric arm, and the one a blanket refusal would fail: a LEGITIMATE
/// joiner — same pairing window, same passphrase, advertising its OWN device id
/// — still completes the pair and still records its own bookkeeping.
///
/// A fix that protected the victim by declining to write anything during a
/// pairing window would leave the first post-pair session with no `streamed_at`
/// and no export floor, so every subsequent session re-ships full snapshots
/// (full-snapshot churn) and the device list reads "never synced" for a
/// device that just paired. This is where that hides.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_legitimate_pairing_still_records_its_own_bookkeeping_4230() {
    let out = drive_pairing_claim_4230(JOINER_DEV_4230, None, JOINER_DEV_4230, true).await;

    let row = out
        .expected_after
        .as_ref()
        .expect("the host must end with a peer_refs row for the joiner it just paired with");
    assert_eq!(
        row.endpoint_id.as_deref(),
        Some(out.joiner_key.as_str()),
        "…pinned to the key the joiner's QUIC handshake authenticated"
    );
    assert!(
        row.streamed_at.is_some(),
        "#4084/#4103: the host streamed to the joiner this session, so the joiner's \
         row must carry the stamp — a paired device that reads 'never synced' is \
         the bug that column exists to close"
    );
    assert!(
        out.expected_vv_after.is_some(),
        "#2502: the joiner's advertised frontier must be persisted as the export \
         floor, or the next session re-ships a full snapshot per space"
    );
    assert_eq!(
        row.remote_device_name.as_deref(),
        Some(CLAIMANT_NAME_4230),
        "#4298: and the name it advertised must be recorded on the row it just bound. \
         This is the half the guard must NOT cost: the gate is on having been \
         authenticated as this id, and a joiner that binds has been — so the very \
         first session after a pair names the device, instead of leaving the user \
         looking at a truncated UUID until they rename it by hand"
    );
    assert!(
        !out.host_still_pending,
        "#1519: a completed pair closes the window behind it"
    );
    assert_eq!(
        out.host_block_on_joiner.as_deref(),
        Some(HOST_CONTENT_4230),
        "and the pair converged"
    );

    // The victim is a bystander to a legitimate pairing, and stays one.
    assert_victim_untouched_4230(&out);
}

/// The unbound-row residual of the bound-key check.
///
/// `peer_is_bound_to_another_key` is `p.endpoint_id.is_some_and(|k| k != endpoint_id)`.
/// That is `false` for an UNBOUND row — `None.is_some_and(..)` is `false` — so
/// gating the claimed-id bookkeeping on it alone would let a
/// passphrase-holder inside the pairing window stamp `streamed_at`
/// and, materially, `loro_vv_bytes` on any row that existed but had never been
/// bound.
///
/// The `loro_vv_bytes` half is the one that matters, and it does not heal on
/// its own the way a stamp does: `bind_endpoint_id` is
/// `ON CONFLICT DO UPDATE SET endpoint_id`, touching only its own column, so a
/// poisoned floor SURVIVES the real device's later TOFU bind and is thereafter
/// indistinguishable from a genuine one. The first real session with that
/// device then computes its delta from a baseline the device never held.
///
/// The fixture is the same impostor as `*_4230`, against a victim row that
/// exists and carries a floor but was never bound — an interrupted pair, or one
/// whose bind failed. Both are states production reaches without an attacker:
/// a joiner advertises the frontier of every device it holds, and
/// `get_local_heads` sorts by a random v4 uuid, so in a three-device vault the
/// responder claims another device's id on roughly a coin flip.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_claim_on_an_unbound_row_writes_no_bookkeeping_4251() {
    let out = drive_pairing_claim_4230(VICTIM_DEV_4230, None, VICTIM_DEV_4230, false).await;

    let before = out
        .victim_before
        .as_ref()
        .expect("fixture: the victim row exists before the session");
    assert_eq!(
        before.endpoint_id, None,
        "fixture: the victim row must be UNBOUND, or this test is #4230's and the \
         residual it exists for goes unexercised"
    );
    assert!(
        out.victim_vv_before.is_some(),
        "fixture: and it must carry a floor, or there is nothing to poison"
    );

    // The unbound-row invariant, and only it: the two bookkeeping columns.
    //
    // Deliberately NOT `assert_victim_untouched_4230` — that helper asserts the
    // whole column set, which is right for the BOUND victim (where the bind is
    // refused, so nothing around it can move) and wrong here. On an unbound row
    // the bind SUCCEEDS: that is ordinary TOFU, and `peer_is_bound_to_another_key`
    // permitting it is the same `None.is_some_and(..)` hole seen from the bind's
    // side rather than the guard's. It is out of scope for this test, so a run
    // still shows the binding
    // and `remote_device_name` moving onto the victim's row. Asserting them here
    // would make this test fail for a defect it is not fixing.
    let after = out
        .victim_after
        .as_ref()
        .expect("the victim row must survive the session");
    assert_eq!(
        out.victim_vv_after.as_deref(),
        out.victim_vv_before.as_deref(),
        "#4251: the export floor is the write that does not heal — `bind_endpoint_id` \
         is `ON CONFLICT DO UPDATE SET endpoint_id` and touches only its own column, \
         so a poisoned floor survives the real device's later bind and is thereafter \
         indistinguishable from a genuine one"
    );
    assert_eq!(
        after.streamed_at, before.streamed_at,
        "#4251: and `streamed_at` feeds #4203's refusal-suppression gate, which reads \
         it as evidence that the device holding the pinned key streamed to us"
    );

    // The read half, on the same run: the responder must not read a floor off a
    // row it may not key on either. Had it read the victim's, the stream would
    // have been computed from a baseline the joiner never held, and the joiner's
    // reachability gate would have answered with a reset rather than converging.
    assert!(
        !out.joiner_events
            .iter()
            .any(|e| matches!(e, SyncEvent::Progress { state, .. } if state == "reset_required")),
        "#4252: reading another device's export floor makes the stream a delta from \
         a baseline this joiner never had, which its reachability gate answers with \
         ResetRequired instead of converging; got {:?}",
        out.joiner_events
    );
    assert_eq!(
        out.host_block_on_joiner.as_deref(),
        Some(HOST_CONTENT_4230),
        "and the session still converged — the guard withholds bookkeeping, it does \
         not fail the session"
    );
}

/// The bound-peer branch, which this change must not disturb.
///
/// The joiner's key is already bound as `BOUND4230`, so `handle_incoming_sync`
/// resolves the row through the AUTHENTICATED key and passes it as
/// `expected_remote_id` — and the FSM takes that verbatim in preference to the
/// heads. The joiner nonetheless advertises the victim's head, so this run also
/// says what the bound branch does with a claim: nothing. The identity that
/// counts is the one the handshake proved, the bookkeeping lands on `BOUND4230`,
/// and the guard is inert here (it is never armed on this branch).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_bound_branch_keys_bookkeeping_on_the_authenticated_row_4230() {
    let out =
        drive_pairing_claim_4230(VICTIM_DEV_4230, Some(BOUND_DEV_4230), BOUND_DEV_4230, true).await;

    let row = out
        .expected_after
        .as_ref()
        .expect("the bound peer's row must survive its own session");
    assert!(
        row.streamed_at.is_some(),
        "the bound branch must still stamp the row the authenticated key resolves \
         to — this is the path #4203's suppression gate reads, and it is sound \
         precisely because it is keyed on the handshake, not on a claim"
    );
    assert!(
        out.expected_vv_after.is_some(),
        "…and must still persist the peer's advertised export floor"
    );
    assert!(
        saw_complete_3507(&out.host_events),
        "the bound session must complete, got {:?}",
        out.host_events
    );

    // The head it advertised named the victim; `expected_remote_id` outranked it.
    assert_victim_untouched_4230(&out);
}

/// The responder records the name the initiator advertised, clamps it,
/// and does not touch the name the user set by hand.
///
/// This is the whole user-visible fix driven through the real admission path.
/// Before it, `device_name` appeared nowhere in the wire protocol, so a freshly
/// paired peer rendered as `truncateId(peer_id)` — `e3d48f0a-45a…` — on both
/// devices until the user renamed it separately on each.
///
/// Three things are pinned here that the store-level tests cannot reach:
///
/// * the name survives the frame boundary and reaches `peer_refs` at all;
/// * it is re-clamped **on receive**. The sender clamps too, but the sender is
///   an untrusted remote and a hostile one simply would not — so the bound has
///   to be re-applied by the side that has to render it;
/// * `device_name` is untouched. A peer whose next sync could overwrite the
///   user's rename would silently undo it, which is the outcome the two-column
///   design exists to prevent.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn handle_incoming_sync_records_the_peer_supplied_device_name_4298() {
    const REMOTE: &str = "REMOTE4298";

    let (pool, _dir) = test_pool().await;
    let materializer = Materializer::new(pool.clone());
    let scheduler = Arc::new(SyncScheduler::new());
    let event_sink: Arc<dyn SyncEventSink> = Arc::new(RecordingEventSink::new());

    let harness = ServiceHarness::new().await;
    bind_client_as(&pool, REMOTE, &harness).await;
    // The user has already renamed this peer on THIS device. That override must
    // outrank whatever the peer calls itself.
    peer_refs::update_device_name(&pool, REMOTE, Some("Javier's Phone"))
        .await
        .unwrap();

    let handle = spawn_responder(
        &harness,
        pool.clone(),
        "LOCAL_DEV",
        materializer.clone(),
        scheduler,
        event_sink,
        Arc::new(AtomicBool::new(false)),
    );

    let mut client = harness.dial().await;
    send_sync_message(
        &mut client.send,
        &SyncMessage::HeadExchange {
            heads: vec![fake_head(REMOTE)],
            loro_vvs: vec![],
            engine_format_version: agaric_engine::loro::engine::ENGINE_FORMAT_VERSION,
            op_log_replication: false,
            op_log_batch_chunked: false,
            pairing_proof: None,
            // Deliberately over-long: a peer can put anything in this field.
            device_name: Some("p".repeat(200)),
            sender_device_id: None,
        },
    )
    .await
    .unwrap();

    // Empty registry on both sides, so the responder short-circuits straight to
    // `SyncComplete` with nothing to stream.
    let response = recv_sync_message(&mut client.recv).await.unwrap();
    assert!(
        matches!(response, SyncMessage::SyncComplete { .. }),
        "an empty-registry session must short-circuit to SyncComplete, got {response:?}"
    );

    close_and_join_ok(client, handle).await;

    let peer = peer_refs::get_peer_ref(&pool, REMOTE)
        .await
        .unwrap()
        .expect("the peer row must survive the session");
    let recorded = peer
        .remote_device_name
        .expect("#4298: the responder must record the name the peer advertised");
    assert_eq!(
        recorded.chars().count(),
        64,
        "the receiving side must re-clamp — the sender's clamp is not a bound this \
         device may rely on"
    );
    assert_eq!(recorded, "p".repeat(64));
    assert_eq!(
        peer.device_name.as_deref(),
        Some("Javier's Phone"),
        "a peer-supplied name must never overwrite the user's own rename"
    );

    materializer.shutdown();
}

// ── the responder binds the joiner's key to the JOINER ───────
//
// `get_local_heads` is `ORDER BY d.device_id` and a peer advertises the
// frontier of every device it holds — so "the first non-self advertised head"
// is *the lowest-sorting device id in the joiner's op log*. Device ids are v4 UUIDs, so
// in a three-device vault that is the joiner's own id roughly half the time, and
// a heads-only TOFU bind at the end of `handle_incoming_sync` would make the coin
// flip permanent: `bind_endpoint_id` writes only its own column, then refuses to
// re-point the key, and the user would see one device-list entry where two
// devices are involved with no way to tell it is wrong.
//
// The fixtures below drive the REAL pairing path — production
// `handle_incoming_sync` against production `try_sync_with_peer` over two live
// QUIC endpoints, with the joiner's op log seeded through the real local-edit
// pipeline so its `HeadExchange` is computed by `get_local_heads` rather than
// hand-built. That is what makes "the foreign head sorts first" a property of
// the fixture's data instead of an assertion the test wrote itself.

const HOST_DEV_4380: &str = "HOST4380";
/// The joiner. Chosen to sort BETWEEN the two foreign ids below, so the same
/// joiner can be run against a foreign device on either side of it.
const JOINER_DEV_4380: &str = "MJOIN4380";
/// A third device whose ops the joiner already holds, sorting BELOW it — the
/// broken case: this is the id a heads-only responder would bind.
const LOW_FOREIGN_4380: &str = "AFOREIGN4380";
/// The same, sorting ABOVE the joiner — the case that was already correct, and
/// the reason the low case alone would prove nothing.
const HIGH_FOREIGN_4380: &str = "ZFOREIGN4380";
const HOST_BLOCK_4380: &str = "01HZ4380HBLKXXXXXXXXXXXXXX";
const JOINER_BLOCK_4380: &str = "01HZ4380JBLKXXXXXXXXXXXXXX";
const FOREIGN_BLOCK_4380: &str = "01HZ4380FBLKXXXXXXXXXXXXXX";
const SPACE_4380: &str = "01HZ4380SPACEXXXXXXXXXXXXX";
const HOST_CONTENT_4380: &str = "seeded on the host (#4380)";
const PASSPHRASE_4380: &str = "the pairing passphrase 4380";

/// Land one op authored by `device_id` in `pool` as a **replicated audit row**
/// (`is_replicated = 1`), through the production ingest path.
///
/// This is what a joiner that has already paired with a third device actually
/// holds: foreign ops arrive as append-only, hash-verified
/// audit metadata and are never applied to state. `get_local_heads` places no
/// `is_replicated` condition on its scan, so the row contributes a frontier to
/// the joiner's `HeadExchange` exactly as a locally-authored one would — which
/// is the whole premise of the stated id.
///
/// **Not `make_local_edit_602` with a foreign `device_id`.** That is how the
/// claimed-id fixtures seed a foreign head, and it is fine there because their
/// joiner's op log holds exactly one op. Here the joiner must hold two, and a
/// locally-authored op_log spanning two devices trips `apply_op_projected`'s
/// single-global-cursor `debug_assert!` on the joiner's materializer — a
/// real invariant about *locally authored* rows, correctly stated, which a
/// replicated row is explicitly exempt from. The exemption is not a way around
/// the assert; it is the accurate provenance.
async fn seed_replicated_op_4380(
    pool: &SqlitePool,
    device_id: &str,
    block_id: &str,
    content: &str,
    ts: i64,
) {
    use agaric_store::op::{CreateBlockPayload, OpPayload};
    let payload = OpPayload::CreateBlock(CreateBlockPayload {
        block_id: agaric_core::ulid::BlockId::from_trusted(block_id),
        block_type: "content".into(),
        parent_id: None,
        position: Some(1),
        index: None,
        content: content.into(),
    });
    let op_type = payload.op_type_str().to_owned();
    let payload_json = agaric_store::op_log::serialize_inner_payload(&payload).unwrap();
    let hash = agaric_core::hash::compute_op_hash(device_id, 1, None, &op_type, &payload_json);
    crate::sync_protocol::insert_replicated_op(
        pool,
        &crate::sync_protocol::types::OpTransfer {
            device_id: device_id.to_owned(),
            seq: 1,
            parent_seqs: None,
            hash,
            op_type,
            payload: payload_json,
            created_at: ts,
            origin: "user".to_owned(),
        },
    )
    .await
    .expect("the foreign audit op must ingest");
}

/// What one three-device pairing left on the host.
struct BindRun4380 {
    /// The device ids the joiner actually advertised, in wire order — computed
    /// by `get_local_heads`, not by the test. The control for every assertion
    /// below: without it, "the joiner was bound correctly" could mean the fixture
    /// never produced the ambiguity in the first place.
    advertised: Vec<String>,
    /// The host's row for the joiner's own id, after the session.
    joiner_row: Option<PeerRef>,
    /// The host's row for the foreign id the joiner also advertised.
    foreign_row: Option<PeerRef>,
    /// The key the joiner's QUIC handshake authenticated.
    joiner_key: String,
    host_events: Vec<SyncEvent>,
    joiner_events: Vec<SyncEvent>,
    /// The host's seeded block as projected into the joiner's `blocks` table —
    /// so "the session completed" is read off settled state, not a counter.
    host_block_on_joiner: Option<String>,
    host_still_pending: bool,
}

/// Drive one three-device pairing: a joiner whose op log holds `foreign_device`'s
/// ops as well as its own, dialling a host that has never seen either.
async fn drive_pairing_bind_4380(foreign_device: &str) -> BindRun4380 {
    let space = agaric_engine::loro::doc_key::DocKey::from_stored(SPACE_4380);

    // ── The host: a fresh device with an open pairing window ────────────
    let (host_pool, _host_dir) = test_pool().await;
    let host_mat = Materializer::new(host_pool.clone());
    let host_state = std::sync::Arc::clone(host_mat.loro_state());
    let host_sched = Arc::new(SyncScheduler::new());
    let host_sink = Arc::new(RecordingEventSink::new());

    make_local_edit_602(
        &host_pool,
        &host_mat,
        &host_state,
        HOST_DEV_4380,
        &space,
        HOST_BLOCK_4380,
        HOST_CONTENT_4380,
        1_736_942_400_000,
    )
    .await;

    // ── The joiner: a device that has ALREADY paired with a third one ───
    //
    // Both ops go through the real local-edit pipeline, differing only in the
    // authoring device id — which is exactly the frontier-advertisement shape: a peer holds
    // another device's ops as replicated audit metadata, and `get_local_heads`
    // therefore advertises that device's frontier alongside its own.
    let (joiner_pool, _joiner_dir) = test_pool().await;
    let joiner_mat = Materializer::new(joiner_pool.clone());
    let joiner_state = std::sync::Arc::clone(joiner_mat.loro_state());
    let joiner_sched = Arc::new(SyncScheduler::new());
    let joiner_sink = Arc::new(RecordingEventSink::new());

    seed_replicated_op_4380(
        &joiner_pool,
        foreign_device,
        FOREIGN_BLOCK_4380,
        "authored on the third device (#4380)",
        1_736_942_400_050,
    )
    .await;
    make_local_edit_602(
        &joiner_pool,
        &joiner_mat,
        &joiner_state,
        JOINER_DEV_4380,
        &space,
        JOINER_BLOCK_4380,
        "authored on the joiner (#4380)",
        1_736_942_400_100,
    )
    .await;

    let advertised: Vec<String> = crate::sync_protocol::get_local_heads(&joiner_pool)
        .await
        .unwrap()
        .into_iter()
        .map(|h| h.device_id)
        .collect();

    let proof = crate::pairing::pairing_proof(PASSPHRASE_4380);
    peer_refs::set_pending_pairing(&joiner_pool, &proof)
        .await
        .unwrap();
    peer_refs::set_pending_pairing(&host_pool, &proof)
        .await
        .unwrap();

    // ── Two real endpoints: the host serves, the joiner dials ───────────
    let harness = ServiceHarness::new().await;
    let joiner_key = client_key(&harness);
    assert!(
        peer_refs::get_peer_ref_by_endpoint_id(&host_pool, &joiner_key)
            .await
            .unwrap()
            .is_none(),
        "precondition: this is the pairing branch, where NO row names the dialling key"
    );

    let host_sink_dyn: Arc<dyn SyncEventSink> = host_sink.clone();
    let host_task = spawn_responder(
        &harness,
        host_pool.clone(),
        HOST_DEV_4380,
        host_mat.clone(),
        host_sched.clone(),
        host_sink_dyn,
        Arc::new(AtomicBool::new(false)),
    );

    let joiner_sink_dyn: Arc<dyn SyncEventSink> = joiner_sink.clone();
    let joiner_apply: Arc<dyn crate::apply_host::ApplyHost> =
        std::sync::Arc::new(joiner_mat.clone());
    let joiner_cancel = AtomicBool::new(false);
    let ctx = SyncSessionContext {
        pool: &joiner_pool,
        device_id: JOINER_DEV_4380,
        materializer: &joiner_apply,
        scheduler: &joiner_sched,
        event_sink: &joiner_sink_dyn,
        cancel: &joiner_cancel,
        endpoint: &harness.client_endpoint,
        bind_prefix_len: None,
        relay_url: None,
    };
    let peer = discovered_service_peer(HOST_DEV_4380, &harness);
    let was_cancelled = tokio::time::timeout(
        std::time::Duration::from_secs(30),
        try_sync_with_peer(&ctx, &peer, &[], None),
    )
    .await
    .expect("try_sync_with_peer must finish inside its own connect budget");
    assert!(!was_cancelled, "no cancel is issued in this test");

    let host_result = tokio::time::timeout(std::time::Duration::from_secs(40), host_task)
        .await
        .expect("the responder must resolve once the initiator's session ends")
        .expect("the responder task must not panic");
    assert!(
        host_result.is_ok(),
        "handle_incoming_sync must return Ok, got {host_result:?}"
    );

    let out = BindRun4380 {
        advertised,
        joiner_row: peer_refs::get_peer_ref(&host_pool, JOINER_DEV_4380)
            .await
            .unwrap(),
        foreign_row: peer_refs::get_peer_ref(&host_pool, foreign_device)
            .await
            .unwrap(),
        joiner_key,
        host_events: host_sink.events(),
        joiner_events: joiner_sink.events(),
        host_block_on_joiner: sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
            .bind(HOST_BLOCK_4380)
            .fetch_optional(&joiner_pool)
            .await
            .unwrap(),
        host_still_pending: peer_refs::is_pending_pairing(&host_pool).await.unwrap(),
    };

    host_mat.shutdown();
    joiner_mat.shutdown();
    out
}

/// The shared judgement: the joiner's key ended up on the JOINER's row, and on
/// nobody else's — after a session that really moved data.
///
/// Every clause is here because of a specific way this could pass while broken:
///
/// * the completion clauses, because "nothing wrong was written" is trivially
///   true of a session that failed to start, and a fix that refused legitimate
///   multi-device joiners would be worse than the bug;
/// * the `foreign_row` clause, because binding the joiner correctly *and also*
///   manufacturing a row for the third device would still leave the host holding
///   a fiction about a device it has never met;
/// * the explicit key comparison, because a row merely EXISTING for the joiner
///   proves nothing — a heads-only responder creates one too (bookkeeping
///   upserts it), just with `endpoint_id` on the wrong row.
fn assert_bound_to_the_joiner_4380(out: &BindRun4380, foreign_device: &str) {
    assert!(
        saw_complete_3507(&out.host_events),
        "the host must complete the session: this is a LEGITIMATE joiner doing the \
         #2481-sanctioned thing (advertising a frontier it holds), so the fix may not \
         be a refusal to talk to it. Got {:?}",
        out.host_events
    );
    assert!(
        saw_complete_3507(&out.joiner_events),
        "…and so must the joiner, got {:?}",
        out.joiner_events
    );
    assert_eq!(
        out.host_block_on_joiner.as_deref(),
        Some(HOST_CONTENT_4380),
        "the host's block must have reached the joiner — the session moved state, so \
         the bind site really was reached rather than skipped by an early exit"
    );

    // The failure message names where the key actually went, because "no row for
    // the joiner" on its own does not distinguish "bound nothing" from "bound the
    // wrong device" — and those are very different bugs.
    let row = out.joiner_row.as_ref().unwrap_or_else(|| {
        panic!(
            "the host must end with a peer_refs row for the JOINER ({JOINER_DEV_4380}); \
             advertised heads were {:?}, and the host's row for {foreign_device} carries \
             endpoint_id {:?} (the joiner's key is {:?})",
            out.advertised,
            out.foreign_row.as_ref().and_then(|r| r.endpoint_id.clone()),
            out.joiner_key,
        )
    });
    assert_eq!(
        row.endpoint_id.as_deref(),
        Some(out.joiner_key.as_str()),
        "#4380: the joiner's key must be bound to the JOINER's row. Advertised heads \
         were {:?}; the foreign device in this run is {foreign_device}",
        out.advertised
    );

    assert_ne!(
        out.foreign_row
            .as_ref()
            .and_then(|r| r.endpoint_id.clone())
            .as_deref(),
        Some(out.joiner_key.as_str()),
        "…and must NOT be bound to {foreign_device}, a device this host has never met \
         and whose ops the joiner merely replicated. That bind is permanent: \
         `bind_endpoint_id` refuses to re-point a key afterwards"
    );

    assert!(
        !out.host_still_pending,
        "#1519: a completed pair closes the window behind it — which also proves the \
         bind returned Ok rather than being skipped"
    );
}

/// **The acceptance test.** The joiner's op log holds a LOWER-sorting foreign
/// device, so a heads-only responder would bind its key under that device's id.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_three_device_joiner_binds_under_its_own_id_when_a_foreign_head_sorts_lower_4380() {
    let out = drive_pairing_bind_4380(LOW_FOREIGN_4380).await;

    // The fixture control, asserted before anything else: this run is only the
    // broken case if the foreign device really does come first on the wire.
    // `get_local_heads` produced this ordering; the test did not choose it.
    assert_eq!(
        out.advertised,
        vec![LOW_FOREIGN_4380.to_string(), JOINER_DEV_4380.to_string()],
        "fixture control: `get_local_heads` must advertise the FOREIGN device first, \
         or the pre-#4380 `first non-self head` would have happened to pick the joiner \
         and this test would pass without exercising the defect at all"
    );

    assert_bound_to_the_joiner_4380(&out, LOW_FOREIGN_4380);
}

/// The other ordering. A heads-only responder is correct here too — which is
/// exactly why the test above is not enough on its own: run only against a
/// favourable ordering, a bind test passes for the wrong reason, and the error
/// rate the issue describes is `(N-1)/N`, not 1.
///
/// This arm's job is therefore not to catch the heads-only bind (it cannot) but to catch
/// an over-correction: a fix that started binding the *highest*-sorting head, or
/// the last one, or that refused every multi-head joiner, would break here and
/// pass above.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_three_device_joiner_binds_under_its_own_id_when_a_foreign_head_sorts_higher_4380() {
    let out = drive_pairing_bind_4380(HIGH_FOREIGN_4380).await;

    assert_eq!(
        out.advertised,
        vec![JOINER_DEV_4380.to_string(), HIGH_FOREIGN_4380.to_string()],
        "fixture control: this is the mirror ordering — the joiner sorts first here, \
         which is what made the pre-#4380 behaviour correct by luck"
    );

    assert_bound_to_the_joiner_4380(&out, HIGH_FOREIGN_4380);
}

// ── peers too old to state an id ─────────────────────────────

/// What one hand-built (no stated id) `HeadExchange` left on the host.
struct LegacyBindRun4380 {
    /// Every row the host holds afterwards. Collected wholesale rather than
    /// looked up by id, because the interesting failure is a row appearing for
    /// an id the test did not name.
    rows: Vec<PeerRef>,
    joiner_key: String,
    host_still_pending: bool,
}

/// Drive one responder session from a peer that omits `sender_device_id`,
/// advertising exactly `heads`.
///
/// The frame is hand-built here — unlike the fixtures above, which drive the
/// production initiator — precisely BECAUSE the production initiator always
/// states its id. A peer too old to state its id cannot be produced from this
/// tree's own code, so the only honest way to test the compatibility path is to
/// send the frame that build would have sent.
async fn drive_legacy_pairing_bind_4380(heads: Vec<DeviceHead>) -> LegacyBindRun4380 {
    let (pool, _dir) = test_pool().await;
    let materializer = Materializer::new(pool.clone());
    let scheduler = Arc::new(SyncScheduler::new());
    let event_sink: Arc<dyn SyncEventSink> = Arc::new(RecordingEventSink::new());

    let proof = crate::pairing::pairing_proof(PASSPHRASE_4380);
    peer_refs::set_pending_pairing(&pool, &proof).await.unwrap();

    let harness = ServiceHarness::new().await;
    let joiner_key = client_key(&harness);
    let handle = spawn_responder(
        &harness,
        pool.clone(),
        HOST_DEV_4380,
        materializer.clone(),
        scheduler,
        event_sink,
        Arc::new(AtomicBool::new(false)),
    );

    let mut client = harness.dial().await;
    // `head_exchange` is the shared helper, and it leaves `sender_device_id`
    // at `None` — which is what a peer predating the field puts on the wire.
    send_sync_message(&mut client.send, &head_exchange(heads, Some(proof)))
        .await
        .unwrap();

    let response = recv_sync_message(&mut client.recv).await.unwrap();
    assert!(
        matches!(response, SyncMessage::SyncComplete { .. }),
        "an empty-registry session short-circuits to SyncComplete, got {response:?}"
    );
    close_and_join_ok(client, handle).await;

    let out = LegacyBindRun4380 {
        rows: peer_refs::list_peer_refs(&pool).await.unwrap(),
        joiner_key,
        host_still_pending: peer_refs::is_pending_pairing(&pool).await.unwrap(),
    };
    materializer.shutdown();
    out
}

/// A peer too old to state its id advertising TWO foreign frontiers is not bound at all.
///
/// The heads name two candidates and nothing in the frame says which is the
/// joiner, so any bind here is a bind by sort order — the defect, restated for a
/// peer that cannot state its id. Refusing leaves no wrong state: the session
/// still ran, the pairing window is deliberately left open (only a bind consumes
/// it), and the pair completes through the host's own initiator pass, which binds
/// against the id the peer ANNOUNCED over mDNS.
///
/// A wrong bind, by contrast, is permanent and invisible.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_legacy_joiner_with_two_foreign_heads_is_not_bound_at_all_4380() {
    let out = drive_legacy_pairing_bind_4380(vec![
        fake_head(LOW_FOREIGN_4380),
        fake_head(JOINER_DEV_4380),
    ])
    .await;

    let bound: Vec<&str> = out
        .rows
        .iter()
        .filter(|r| r.endpoint_id.as_deref() == Some(out.joiner_key.as_str()))
        .map(|r| r.peer_id.as_str())
        .collect();
    assert!(
        bound.is_empty(),
        "#4380: with two candidate heads and no stated id, the responder must bind \
         NOTHING rather than whichever sorted lowest. It bound {bound:?}"
    );
    assert!(
        out.host_still_pending,
        "…and the window must stay open, or the host cannot reach the real device \
         through its own initiator pass — which is what makes the refusal recoverable \
         instead of a dead end"
    );
}

/// The symmetric arm, and the one a blanket refusal would fail: a peer too old to
/// state its id advertising exactly ONE head still binds, under that head.
///
/// This is the ordinary two-device first pair on an older build, and it is
/// unambiguous — the single non-self head is the joiner. Refusing it would change
/// the most common, most user-visible flow in the app to close a corner of it, so
/// the guard is deliberately scoped to *provable* ambiguity and this test is what
/// pins that scope.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_legacy_joiner_with_one_head_still_binds_under_it_4380() {
    let out = drive_legacy_pairing_bind_4380(vec![fake_head(JOINER_DEV_4380)]).await;

    let bound: Vec<&str> = out
        .rows
        .iter()
        .filter(|r| r.endpoint_id.as_deref() == Some(out.joiner_key.as_str()))
        .map(|r| r.peer_id.as_str())
        .collect();
    assert_eq!(
        bound,
        vec![JOINER_DEV_4380],
        "a single advertised head is unambiguous, so the pre-#4380 behaviour stands: \
         an older device must still be able to complete a first pair"
    );
    assert!(
        !out.host_still_pending,
        "…and that bind closes the window, exactly as it did before (#1519)"
    );
}

// ── The heads-derived fallback is gated like the stated id ────

/// A head id carrying `U+202E` RIGHT-TO-LEFT OVERRIDE — the shape
/// `accept_stated_device_id` already refused one field away, on the value a
/// peer states for itself.
const HOSTILE_HEAD_4451: &str = "JOIN\u{202E}4451";

/// A peer too old to state its id whose only head is an id the stated-id gate would refuse
/// must not be bound under it.
///
/// # Why this is a daemon test and not only an FSM one
///
/// The FSM and `server.rs` each derive this id, and the FSM's answer is what the
/// daemon binds on — so pinning one arm proves nothing about the other. This is
/// the arm where the consequence lives: `bind_endpoint_id` validates only
/// `peer_id.is_empty()`, so pre-fix the hostile string became a real
/// `peer_refs.peer_id` row, permanently (the bind refuses to be re-pointed
/// afterwards) and visibly — `list_peer_refs` is the device list.
///
/// # What makes each assertion discriminating
///
/// The well-formed arm runs FIRST and through the same driver, so "nothing was
/// bound" cannot pass by the driver being broken, and a fix that simply refused
/// every legacy joiner — closing the deliberately kept compatibility path
/// — fails on it. `a_legacy_joiner_with_one_head_still_binds_under_it_4380`
/// makes the same point from the other direction; this test carries its own copy
/// so the pair cannot be split by an edit to either.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_legacy_joiners_unusable_head_is_not_bound_4451() {
    fn bound_ids(out: &LegacyBindRun4380) -> Vec<&str> {
        out.rows
            .iter()
            .filter(|r| r.endpoint_id.as_deref() == Some(out.joiner_key.as_str()))
            .map(|r| r.peer_id.as_str())
            .collect()
    }

    // The control, first: a well-formed single head still binds. Without it,
    // every assertion below is satisfied by a responder that binds nothing at
    // all — and binding nothing at all is a regression, not a fix.
    let ok = drive_legacy_pairing_bind_4380(vec![fake_head(JOINER_DEV_4380)]).await;
    assert_eq!(
        bound_ids(&ok),
        vec![JOINER_DEV_4380],
        "control: a usable legacy head must still bind, or the gate below is just \
         a broken compatibility path wearing a fix's clothes"
    );

    // A display-hostile head: refused, so nothing is bound and no row is born.
    let hostile = drive_legacy_pairing_bind_4380(vec![fake_head(HOSTILE_HEAD_4451)]).await;
    assert!(
        bound_ids(&hostile).is_empty(),
        "#4451: a head id the stated-id gate would refuse must not be bound either. \
         The bind is permanent — `bind_endpoint_id` refuses to re-point a key \
         afterwards. It bound {:?}",
        bound_ids(&hostile)
    );
    assert!(
        !hostile.rows.iter().any(|r| r.peer_id == HOSTILE_HEAD_4451),
        "…and no `peer_refs` row may be born under it at all: this string is what \
         `list_peer_refs` renders in the device list, where a bidi override makes \
         one device read as another. Rows: {:?}",
        hostile.rows.iter().map(|r| &r.peer_id).collect::<Vec<_>>()
    );
    assert!(
        hostile.host_still_pending,
        "…and the window stays open, exactly as it does for the ambiguous-heads \
         refusal (#4380): a refusal must leave the pair recoverable through the \
         host's own initiator pass, not dead"
    );

    // An over-long head: the other half of what `accept_stated_device_id`
    // enforces, so the two gates are pinned as agreeing on both of its rules
    // rather than only on the one that is easy to spell.
    let over_cap = "d".repeat(crate::sync_protocol::MAX_DEVICE_ID_CHARS + 1);
    let long = drive_legacy_pairing_bind_4380(vec![fake_head(&over_cap)]).await;
    assert!(
        bound_ids(&long).is_empty(),
        "#4451: an over-long head id must be REFUSED, not written whole to a row \
         every peer-facing query keys on. It bound {:?}",
        bound_ids(&long)
    );
}

/// `page_id`'s `page_aliases` rows, sorted.
async fn page_aliases_5387(pool: &SqlitePool, page_id: &str) -> Vec<String> {
    sqlx::query_scalar("SELECT alias FROM page_aliases WHERE page_id = ? ORDER BY alias")
        .bind(page_id)
        .fetch_all(pool)
        .await
        .unwrap()
}

/// An alias added on A is on B after an ordinary sync
/// session over a real socket — `Complete`, no snapshot fallback — and its
/// removal follows the same way.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn page_alias_added_on_a_reaches_b_on_an_ordinary_sync_5387() {
    use crate::sync_protocol::SyncState;
    use agaric_core::ulid::BlockId;
    use agaric_store::op::{
        AddPageAliasPayload, CreateBlockPayload, OpPayload, RemovePageAliasPayload,
    };

    const PAGE: &str = "01HZ5387PAGEXXXXXXXXXXXXXX";
    let space = agaric_engine::loro::doc_key::DocKey::from_stored("01HZ5387SPACEXXXXXXXXXXXXX");
    let devices = make_n_devices_2141(&["DEV5387AA", "DEV5387BB"]).await;
    let (a, b) = (&devices[0], &devices[1]);
    let on_a =
        |payload, ts| apply_local_op_602(&a.pool, &a.mat, &a.state, &a.id, &space, payload, ts);
    on_a(
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::from_trusted(PAGE),
            block_type: "page".into(),
            parent_id: None,
            position: None,
            index: Some(0),
            content: "Planning".into(),
        }),
        1_736_942_400_000,
    )
    .await;
    assert_eq!(
        run_session_2141(b, a).await,
        SyncState::Complete,
        "B pulls the page"
    );

    on_a(
        OpPayload::AddPageAlias(AddPageAliasPayload {
            page_id: BlockId::from_trusted(PAGE),
            alias: "Plans".into(),
        }),
        1_736_942_400_100,
    )
    .await;
    assert_eq!(
        run_session_2141(b, a).await,
        SyncState::Complete,
        "an ordinary session, no snapshot fallback"
    );
    assert_eq!(
        page_aliases_5387(&b.pool, PAGE).await,
        vec!["Plans".to_owned()]
    );

    on_a(
        OpPayload::RemovePageAlias(RemovePageAliasPayload {
            page_id: BlockId::from_trusted(PAGE),
            alias: "plans".into(),
        }),
        1_736_942_400_200,
    )
    .await;
    assert_eq!(run_session_2141(b, a).await, SyncState::Complete);
    assert!(
        page_aliases_5387(&b.pool, PAGE).await.is_empty(),
        "the removal reaches B the same way"
    );

    a.flush_and_shutdown().await;
    b.flush_and_shutdown().await;
}

/// A definition declared on A reaches B on an ordinary
/// sync session over a real socket — `Complete`, no snapshot fallback — and
/// re-types the value B already holds under the key: B's text row of a key A
/// declares `date` moves to `value_date`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn property_def_declared_on_a_retypes_bs_values_on_an_ordinary_sync_5841() {
    use crate::sync_protocol::SyncState;
    use agaric_core::ulid::BlockId;
    use agaric_store::op::{
        CreateBlockPayload, OpPayload, PropertyDefState, SetPropertyDefPayload, SetPropertyPayload,
    };

    const SPACE: &str = "01HZ5841SPACEXXXXXXXXXXXXX";
    const PAGE: &str = "01HZ5841PAGEXXXXXXXXXXXXXX";
    const BLOCK: &str = "01HZ5841BLKXXXXXXXXXXXXXXX";
    let space = agaric_engine::loro::doc_key::DocKey::vault();
    let devices = make_n_devices_2141(&["DEV5841AA", "DEV5841BB"]).await;
    let (a, b) = (&devices[0], &devices[1]);
    // Both devices know the space, so the blocks its doc brings land in it.
    for dev in [a, b] {
        for sql in [
            "INSERT INTO blocks (id, block_type, content, page_id) VALUES (?1, 'page', 'S', ?1)",
            "INSERT INTO spaces (id) VALUES (?1)",
        ] {
            sqlx::query(sql)
                .bind(SPACE)
                .execute(&dev.pool)
                .await
                .unwrap();
        }
    }
    let on_a =
        |payload, ts| apply_local_op_602(&a.pool, &a.mat, &a.state, &a.id, &space, payload, ts);
    for (id, block_type, parent) in [(PAGE, "page", None), (BLOCK, "content", Some(PAGE))] {
        on_a(
            OpPayload::CreateBlock(CreateBlockPayload {
                block_id: BlockId::from_trusted(id),
                block_type: block_type.into(),
                parent_id: parent.map(BlockId::from_trusted),
                position: None,
                index: Some(0),
                content: "Planning".into(),
            }),
            1_736_942_400_000,
        )
        .await;
    }
    a.state
        .registry
        .with_engine(&space, &a.id, |engine| {
            engine.place_in_space(PAGE, SPACE, 1)
        })
        .unwrap()
        .unwrap();
    on_a(
        OpPayload::SetProperty(SetPropertyPayload {
            block_id: BlockId::from_trusted(BLOCK),
            key: "due2".into(),
            value_text: Some("2026-11-03".into()),
            value_num: None,
            value_date: None,
            value_ref: None,
            value_bool: None,
            prior: None,
            value_list: None,
        }),
        1_736_942_400_100,
    )
    .await;
    assert_eq!(
        run_session_2141(b, a).await,
        SyncState::Complete,
        "B pulls the block"
    );
    let due2 = |pool| async move {
        sqlx::query_as::<_, (Option<String>, Option<String>)>(
            "SELECT value_text, value_date FROM block_properties WHERE block_id = ? AND key = 'due2'",
        )
        .bind(BLOCK)
        .fetch_one(pool)
        .await
        .unwrap()
    };
    assert_eq!(
        due2(&b.pool).await,
        (Some("2026-11-03".to_owned()), None),
        "undeclared, B holds the value as text"
    );

    on_a(
        OpPayload::SetPropertyDef(SetPropertyDefPayload {
            space_id: BlockId::from_trusted(SPACE),
            key: "due2".into(),
            def: Some(PropertyDefState {
                value_type: "date".into(),
                options: None,
                multiple: false,
                description: None,
            }),
            prior: None,
        }),
        1_736_942_400_200,
    )
    .await;
    assert_eq!(
        run_session_2141(b, a).await,
        SyncState::Complete,
        "an ordinary session, no snapshot fallback"
    );
    let declared: Option<String> = sqlx::query_scalar(
        "SELECT value_type FROM property_definitions WHERE space_id = ? AND key = 'due2'",
    )
    .bind(SPACE)
    .fetch_optional(&b.pool)
    .await
    .unwrap();
    assert_eq!(declared.as_deref(), Some("date"), "B holds A's definition");
    assert_eq!(
        due2(&b.pool).await,
        (None, Some("2026-11-03".to_owned())),
        "B's value moved to value_date"
    );

    a.flush_and_shutdown().await;
    b.flush_and_shutdown().await;
}

/// Every `page_aliases` row, sorted.
async fn all_page_aliases_5387(pool: &SqlitePool) -> Vec<(String, String)> {
    sqlx::query_as("SELECT page_id, alias FROM page_aliases ORDER BY page_id, alias")
        .fetch_all(pool)
        .await
        .unwrap()
}

/// Apply `payload` on `dev`, in `space`, through the local-edit pipeline.
async fn on_5387(
    dev: &Device2141,
    space: &agaric_engine::loro::doc_key::DocKey,
    payload: agaric_store::op::OpPayload,
    ts: i64,
) {
    apply_local_op_602(&dev.pool, &dev.mat, &dev.state, &dev.id, space, payload, ts).await;
}

/// Two devices that gave one alias to different pages before they met: A
/// writes pages `low` and `high` and B pulls them, then A gives `low` `plans`
/// and B gives `high` `Plans`, and a session each way merges the claims.
async fn contested_page_alias_5387(
    device_ids: &[&str],
    space: &agaric_engine::loro::doc_key::DocKey,
    low: &str,
    high: &str,
) -> Vec<Device2141> {
    use crate::sync_protocol::SyncState;
    use agaric_core::ulid::BlockId;
    use agaric_store::op::{AddPageAliasPayload, CreateBlockPayload, OpPayload};

    let devices = make_n_devices_2141(device_ids).await;
    let (a, b) = (&devices[0], &devices[1]);
    for (page, ts) in [(low, 1_736_942_400_000), (high, 1_736_942_400_001)] {
        on_5387(
            a,
            space,
            OpPayload::CreateBlock(CreateBlockPayload {
                block_id: BlockId::from_trusted(page),
                block_type: "page".into(),
                parent_id: None,
                position: None,
                index: Some(0),
                content: "Planning".into(),
            }),
            ts,
        )
        .await;
    }
    assert_eq!(
        run_session_2141(b, a).await,
        SyncState::Complete,
        "B pulls the pages"
    );

    // Neither device has seen the other's claim: one spelling each.
    for (dev, page, alias, ts) in [
        (a, low, "plans", 1_736_942_400_100),
        (b, high, "Plans", 1_736_942_400_200),
    ] {
        on_5387(
            dev,
            space,
            OpPayload::AddPageAlias(AddPageAliasPayload {
                page_id: BlockId::from_trusted(page),
                alias: alias.into(),
            }),
            ts,
        )
        .await;
    }
    assert_eq!(run_session_2141(b, a).await, SyncState::Complete);
    assert_eq!(run_session_2141(a, b).await, SyncState::Complete);
    devices
}

/// Two devices that give one alias to different pages before they meet
/// end with the same `page_aliases` rows, the lower page id holding it on both.
/// Their engines hold both claims either way; the rows are what could differ,
/// each device keeping the claim it projected first.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_contested_page_alias_goes_to_the_same_page_on_both_devices_5387() {
    const LOW: &str = "01HZ5387PAGAXXXXXXXXXXXXXX";
    const HIGH: &str = "01HZ5387PAGBXXXXXXXXXXXXXX";
    let space = agaric_engine::loro::doc_key::DocKey::from_stored("01HZ5387SPACEXXXXXXXXXXXXX");
    let devices = contested_page_alias_5387(&["DEV5387CC", "DEV5387DD"], &space, LOW, HIGH).await;
    let (a, b) = (&devices[0], &devices[1]);

    let expected = vec![(LOW.to_owned(), "plans".to_owned())];
    assert_eq!(
        all_page_aliases_5387(&a.pool).await,
        expected,
        "device A: the lower page holds the alias"
    );
    assert_eq!(
        all_page_aliases_5387(&b.pool).await,
        expected,
        "device B: the same page holds it, though B's own claim came first"
    );

    a.flush_and_shutdown().await;
    b.flush_and_shutdown().await;
}

const LOW_6229: &str = "01HZ6229PAGAXXXXXXXXXXXXXX";
const HIGH_6229: &str = "01HZ6229PAGBXXXXXXXXXXXXXX";

/// When A removes a contested alias from the page holding it, B's import
/// of the removal hands the alias to the other claimant.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_synced_removal_of_a_contested_alias_hands_it_to_the_other_claimant_6229() {
    use crate::sync_protocol::SyncState;
    use agaric_core::ulid::BlockId;
    use agaric_store::op::{OpPayload, RemovePageAliasPayload};

    let space = agaric_engine::loro::doc_key::DocKey::from_stored("01HZ6229SPACEXXXXXXXXXXXXX");
    let devices =
        contested_page_alias_5387(&["DEV6229AA", "DEV6229BB"], &space, LOW_6229, HIGH_6229).await;
    let (a, b) = (&devices[0], &devices[1]);
    on_5387(
        a,
        &space,
        OpPayload::RemovePageAlias(RemovePageAliasPayload {
            page_id: BlockId::from_trusted(LOW_6229),
            alias: "plans".into(),
        }),
        1_736_942_400_300,
    )
    .await;
    assert_eq!(run_session_2141(b, a).await, SyncState::Complete);
    assert_eq!(
        all_page_aliases_5387(&b.pool).await,
        vec![(HIGH_6229.to_owned(), "Plans".to_owned())],
        "B gives the alias to the page that still claims it"
    );

    a.flush_and_shutdown().await;
    b.flush_and_shutdown().await;
}

/// When A purges the page holding a contested alias, B's sweep of the
/// purge hands the alias to the other claimant.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_synced_purge_of_a_contested_alias_holder_hands_it_to_the_other_claimant_6229() {
    use crate::sync_protocol::SyncState;
    use agaric_core::ulid::BlockId;
    use agaric_store::op::{DeleteBlockPayload, OpPayload, PurgeBlockPayload};

    let space = agaric_engine::loro::doc_key::DocKey::from_stored("01HZ6229SPACEXXXXXXXXXXXXX");
    let devices =
        contested_page_alias_5387(&["DEV6229CC", "DEV6229DD"], &space, LOW_6229, HIGH_6229).await;
    let (a, b) = (&devices[0], &devices[1]);
    let low = BlockId::from_trusted(LOW_6229);
    for (payload, ts) in [
        (
            OpPayload::DeleteBlock(DeleteBlockPayload {
                block_id: low.clone(),
            }),
            1_736_942_400_300,
        ),
        (
            OpPayload::PurgeBlock(PurgeBlockPayload {
                block_id: low,
                space_id: None,
                descendants: Vec::new(),
                page_id: None,
            }),
            1_736_942_400_400,
        ),
    ] {
        on_5387(a, &space, payload, ts).await;
    }
    assert_eq!(run_session_2141(b, a).await, SyncState::Complete);
    assert_eq!(
        all_page_aliases_5387(&b.pool).await,
        vec![(HIGH_6229.to_owned(), "Plans".to_owned())],
        "B gives the alias to the page that still claims it"
    );

    a.flush_and_shutdown().await;
    b.flush_and_shutdown().await;
}

/// A fresh device pulls a vault whose op log spans several
/// `OpLogBatch` messages over real QUIC. It must hold every page and block,
/// and the last block's op, which rides the last batch, as an audit record:
/// the app never applies those records, so the rows alone cannot see a
/// dropped batch.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_fresh_device_pulls_a_vault_several_op_batches_long_5739() {
    use crate::sync_constants::OP_LOG_BATCH_INLINE_MAX_BYTES;
    use crate::sync_protocol::SyncState;
    use crate::sync_protocol::{batch_ops_for_wire, collect_ops_for_peer};
    use agaric_core::ulid::BlockId;
    use agaric_store::op::{CreateBlockPayload, OpPayload};

    const PAGES: usize = 3;
    const BLOCKS_PER_PAGE: usize = 20;
    const PADDING: usize = 100_000;
    let space = agaric_engine::loro::doc_key::DocKey::from_stored("01HZ5739SPACEXXXXXXXXXXXXX");
    let devices = make_n_devices_2141(&["DEV5739AA", "DEV5739BB"]).await;
    let (a, b) = (&devices[0], &devices[1]);

    let mut written: Vec<(String, String)> = Vec::new();
    let mut ts = 1_736_942_400_000;
    for p in 0..PAGES {
        let page = format!("01HZ5739PAGE{p:0>14}");
        let mut create =
            |block_id: &str, block_type: &str, parent: Option<&str>, content: String| {
                ts += 1;
                written.push((block_id.to_owned(), content.clone()));
                (
                    OpPayload::CreateBlock(CreateBlockPayload {
                        block_id: BlockId::from_trusted(block_id),
                        block_type: block_type.into(),
                        parent_id: parent.map(BlockId::from_trusted),
                        position: None,
                        index: Some(0),
                        content,
                    }),
                    ts,
                )
            };
        let mut ops = vec![create(&page, "page", None, format!("Large vault page {p}"))];
        for i in 0..BLOCKS_PER_PAGE {
            let block = format!("01HZ5739BLK{p:0>3}{i:0>12}");
            let text = format!("{block} {}", "x".repeat(PADDING));
            ops.push(create(&block, "content", Some(&page), text));
        }
        for (payload, at) in ops {
            on_5387(a, &space, payload, at).await;
        }
    }
    let last_block = written.last().unwrap().0.clone();
    let batches = batch_ops_for_wire(
        collect_ops_for_peer(&a.pool, &[]).await.unwrap(),
        OP_LOG_BATCH_INLINE_MAX_BYTES,
    )
    .len();
    assert!(
        batches >= 3,
        "premise: the op log spans {batches} batches, not 3 or more"
    );

    assert_eq!(
        run_session_2141(b, a).await,
        SyncState::Complete,
        "B's pull completes"
    );
    b.mat.flush_background().await.unwrap();

    let held: Vec<(String, String)> = sqlx::query_as(
        "SELECT id, content FROM blocks WHERE deleted_at IS NULL AND id LIKE '01HZ5739%' ORDER BY id",
    )
    .fetch_all(&b.pool)
    .await
    .unwrap();
    written.sort_unstable();
    // Compared by hand: a failed `assert_eq!` would print 6 MB twice.
    assert_eq!(
        held.len(),
        written.len(),
        "B holds every page and block A wrote"
    );
    assert!(
        held == written,
        "B holds every page and block with A's text"
    );

    let history: Vec<(String, String, i64)> = sqlx::query_as(
        "SELECT device_id, op_type, is_replicated FROM op_log WHERE block_id = ? ORDER BY seq",
    )
    .bind(&last_block)
    .fetch_all(&b.pool)
    .await
    .unwrap();
    assert_eq!(
        history,
        vec![(a.id.clone(), "create_block".to_owned(), 1)],
        "the last block's op, in the last batch, reached B as an audit record"
    );

    a.flush_and_shutdown().await;
    b.flush_and_shutdown().await;
}

/// A peer that does not answer the first pairing-window dial (its user is
/// still typing the passphrase) and is listening a few seconds later is redialled
/// by the periodic round, with no mDNS event or local change to prompt it.
///
/// The round is driven directly: the daemon reaches it every `RESYNC_TICK`, which
/// is too long to wait for here.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_resync_round_redials_a_pairing_peer_that_was_not_listening_yet_6451() {
    const HOST: &str = "HOST6451";
    const JOINER: &str = "JOIN6451";
    const PROOF: &str = "proof-6451";

    // Where the joiner will listen, and as whom. A silent socket keeps the port from
    // the tests that run beside this one until the joiner takes it.
    let silent = std::net::UdpSocket::bind("127.0.0.1:0").expect("a free loopback port");
    let addr = silent.local_addr().expect("the port it got");
    let joiner_secret = SecretKey::generate();
    let joiner_key = joiner_secret.public();

    let (host_pool, _host_dir) = test_pool().await;
    let host_mat = Materializer::new(host_pool.clone());
    let host_apply: Arc<dyn crate::apply_host::ApplyHost> = Arc::new(host_mat.clone());
    let host_sched = Arc::new(SyncScheduler::new().with_connect_timeout(UNANSWERED_DIAL_BUDGET));
    let host_sink: Arc<dyn SyncEventSink> = Arc::new(RecordingEventSink::new());
    let host_cancel = AtomicBool::new(false);
    peer_refs::set_pending_pairing(&host_pool, PROOF)
        .await
        .unwrap();
    let dialler = ServiceHarness::new().await;
    let ctx = SyncSessionContext {
        pool: &host_pool,
        device_id: HOST,
        materializer: &host_apply,
        scheduler: &host_sched,
        event_sink: &host_sink,
        cancel: &host_cancel,
        endpoint: &dialler.client_endpoint,
        bind_prefix_len: None,
        relay_url: None,
    };
    let mut discovered: DiscoveredPeers = [(
        JOINER.to_string(),
        (
            mdns::DiscoveredPeer {
                device_id: JOINER.to_string(),
                endpoint_id: Some(joiner_key),
                addresses: vec![addr.ip()],
                port: addr.port(),
            },
            tokio::time::Instant::now(),
        ),
    )]
    .into_iter()
    .collect();
    let mut ticks = 0;

    // The joiner has not confirmed yet: nothing answers.
    session_supervisor::run_resync_round(&ctx, &mut discovered, &mut ticks).await;
    assert_eq!(
        host_sched.failure_count(JOINER),
        1,
        "the round must dial the unpaired pairing candidate, and that dial must time out"
    );

    // The next dial is answered, so it gets production's budget: a loaded machine
    // takes longer than `UNANSWERED_DIAL_BUDGET` over a handshake.
    let host_sched = Arc::new(
        Arc::into_inner(host_sched)
            .expect("the round is over")
            .with_connect_timeout(crate::sync_constants::CONNECT_TIMEOUT),
    );
    let ctx = SyncSessionContext {
        pool: &host_pool,
        device_id: HOST,
        materializer: &host_apply,
        scheduler: &host_sched,
        event_sink: &host_sink,
        cancel: &host_cancel,
        endpoint: &dialler.client_endpoint,
        bind_prefix_len: None,
        relay_url: None,
    };

    // The joiner confirms and starts listening, at the address and key announced.
    let (joiner_pool, _joiner_dir) = test_pool().await;
    let joiner_mat = Materializer::new(joiner_pool.clone());
    peer_refs::set_pending_pairing(&joiner_pool, PROOF)
        .await
        .unwrap();
    drop(silent);
    let joiner = ServiceHarness::at(addr, joiner_secret).await;
    let joiner_task = spawn_responder(
        &joiner,
        joiner_pool.clone(),
        JOINER,
        joiner_mat.clone(),
        Arc::new(SyncScheduler::new()),
        Arc::new(RecordingEventSink::new()),
        Arc::new(AtomicBool::new(false)),
    );

    {
        let sched = host_sched.clone();
        wait_for(
            move || sched.may_retry(JOINER),
            std::time::Duration::from_secs(10),
            "#6451: the first failure's backoff elapses",
        )
        .await;
    }
    session_supervisor::run_resync_round(&ctx, &mut discovered, &mut ticks).await;

    tokio::time::timeout(std::time::Duration::from_secs(40), joiner_task)
        .await
        .expect("the joiner's responder resolves once the host's session ends")
        .expect("the responder task must not panic")
        .expect("the joiner admits the host's pairing session");
    let row = peer_refs::get_peer_ref(&host_pool, JOINER)
        .await
        .unwrap()
        .expect("#6451: the redial must pair the host with the joiner");
    assert_eq!(
        row.endpoint_id.as_deref(),
        Some(joiner_key.to_string().as_str())
    );

    host_mat.shutdown();
    joiner_mat.shutdown();
}

mod endpoint_follows_network;

mod rewound_device_6524;

mod refused_file_7570;

mod relayed_first_pair_7414;

mod pairing_admission;
