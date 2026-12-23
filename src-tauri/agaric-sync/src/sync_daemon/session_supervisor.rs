//! # `sync_daemon` orchestrator
//!
//! Per-process daemon that owns everything *around* a single sync
//! session. Concretely:
//!
//! * **Peer discovery** — mDNS browse + announce, including the
//!   Android `WifiManager.MulticastLock` workaround and the
//!   graceful-fallback path when raw multicast UDP is unavailable.
//! * **Per-peer scheduling** — exponential backoff, "due for resync"
//!   tick, foreground/background gating, and a dormant-mode
//!   waiter that defers mDNS / QUIC endpoint startup until the user
//!   pairs a device.
//! * **Per-peer mutual exclusion** — a `try_lock_peer` mutex prevents
//!   two concurrent sessions with the same peer, in either role. The key
//!   is [`super::peer_lock_key`]'s, shared with the responder, because
//!   "no two overlapping sessions" is a property of the two roles
//!   agreeing on a spelling.
//! * **Connection setup** — dial with TOFU endpoint-id pinning and address
//!   persistence to `peer_refs`.
//! * **Snapshot catch-up orchestration** — when the per-session state
//!   machine reaches [`SyncState::ResetRequired`], this layer hands
//!   control to [`super::snapshot_transfer`] for a snapshot-driven
//!   recovery.
//! * **File-transfer orchestration** — after the per-session state
//!   machine reaches [`SyncState::Complete`], this layer hands control
//!   to [`crate::sync_files`] for the bidirectional attachment
//!   transfer phase.
//! * **Event emission** — bridges [`crate::sync_events::SyncEventSink`]
//!   into the per-session [`SyncOrchestrator`] and surfaces
//!   daemon-level lifecycle events (mDNS disabled, connection
//!   failure, sync complete) directly.
//! * **Cancellation** — owns the [`AtomicBool`] cancel flag observed
//!   by `run_sync_session` and threaded into `sync_files` so the user
//!   can abort multi-gigabyte attachment transfers.
//!
//! ## What this module does **not** own
//!
//! The per-session HeadExchange → OpBatch → ApplyingOps → Merging →
//! Complete state machine lives in
//! [`crate::sync_protocol::session_state_machine`]. This module instantiates a
//! [`SyncOrchestrator`] per session, feeds it messages received from
//! the wire, and forwards the orchestrator's responses back — but the
//! state-machine semantics (which message is valid in which state, how
//! `received_ops` accumulates, when to enter terminal states) are the
//! protocol layer's concern, not this layer's.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use sqlx::SqlitePool;
use tokio::sync::Notify;
use tracing::instrument;

use crate::apply_host::ApplyHost;
use crate::foreground::LifecycleHooks;
use crate::mdns::DiscoveredPeer;
use crate::sync_constants::CONNECT_TIMEOUT;
use crate::sync_daemon::lan_interface::BindDecision;
use crate::sync_events::{SyncErrorCode, SyncEvent, SyncEventSink};
use iroh::endpoint::{Connection, RecvStream, SendStream};
use iroh::{Endpoint, EndpointAddr, RelayUrl, SecretKey};
use iroh_dns::dns::DnsResolver;
use iroh_mdns_address_lookup::{DiscoveryEvent, MdnsAddressLookup};
use n0_future::StreamExt;

use crate::sync_protocol::{SyncOrchestrator, SyncState};
use crate::sync_scheduler::{
    MAX_BACKOFF, MIN_BACKOFF, PeerMembership, PeerSyncGuard, SessionSinkWrapper, SyncScheduler,
};
use crate::transport::driver::{
    Role, SessionLimits, finish_session, run_session, unless_cancelled,
};
use crate::transport::egress_probe::{
    BoundSocket, EgressReport, EgressVerdict, probe_peer_egress_with, system_source_address_for,
};
use crate::transport::service::{SYNC_ALPN, SyncService};
use agaric_core::error::AppError;
use agaric_store::peer_refs::{self, PeerRef};

use super::discovery::{
    DiscoveredPeers, MDNS_STALE_AFTER, mdns_is_reaching_us, mdns_last_seen, peers_for_change_round,
    process_discovery_event, resolve_peer_address,
};
use super::server::{Rejection, handle_incoming_sync};
use super::snapshot_transfer;

// ---------------------------------------------------------------------------
// RESYNC_TICK — the daemon's periodic-resync cadence
// ---------------------------------------------------------------------------

/// How often [`daemon_loop`]'s periodic-resync branch wakes up and asks
/// [`SyncScheduler::peers_due_for_resync`] who is due.
///
/// This is a *tick*, not an interval: a peer becomes due after
/// `SyncScheduler::resync_interval` (60 s by default) and is noticed up to one
/// tick later, so a healthy peer's real period is
/// `(resync_interval, resync_interval + RESYNC_TICK]`.
///
/// It is a named constant because a second site depends on it:
/// [`peer_pulled_from_us_recently`]'s freshness window must stay strictly
/// wider than that period, or the suppressed toast returns intermittently on a
/// pair that is working. That site `debug_assert!`s the invariant against
/// this constant.
const RESYNC_TICK: std::time::Duration = std::time::Duration::from_secs(30);

// ---------------------------------------------------------------------------
// SyncDaemonContext — owned bundle of daemon-wide startup state
// ---------------------------------------------------------------------------

/// Owned bundle of the daemon-wide startup state threaded through the
/// `start` / dormant-waiter / `daemon_loop` chain.
///
/// This is the owned counterpart of [`SyncSessionContext`] (which holds
/// borrowed references for the per-session hot path) plus the `lifecycle`
/// hooks. Bundling the values keeps the startup call sites in lockstep.
///
/// `shutdown_notify` is deliberately *not* part of this bundle: it is minted
/// per spawn (each `start*` entry point creates its own `Notify` and keeps a
/// clone in the returned `SyncDaemon` handle), so it stays a separate
/// positional argument on `daemon_loop`.
pub struct SyncDaemonContext {
    pub pool: SqlitePool,
    pub device_id: String,
    // `Arc<dyn ApplyHost>`, not the concrete `Materializer`, so this sync-layer
    // context depends DOWN on the trait. Production wraps the real coordinator
    // (`Arc::new(materializer)`).
    pub materializer: Arc<dyn ApplyHost>,
    pub scheduler: Arc<SyncScheduler>,
    /// This device's long-lived iroh identity, loaded from disk by
    /// [`get_or_create_endpoint_secret`](crate::transport::identity::get_or_create_endpoint_secret).
    ///
    /// This key **is** the identity a peer pins in `peer_refs.endpoint_id`. It must be
    /// the same key across restarts or every paired peer stops recognising this device.
    pub endpoint_secret: SecretKey,
    pub event_sink: Arc<dyn SyncEventSink>,
    pub cancel: Arc<AtomicBool>,
    pub lifecycle: LifecycleHooks,
    /// The opt-in internet fallback: `true` binds the endpoint with iroh's
    /// relay transport against
    /// [`internet_relay_url`](crate::transport::endpoint::internet_relay_url) and
    /// names that relay in every
    /// dial. Read from `app_settings` once, when the daemon is started, so a change
    /// takes effect at the next app launch.
    pub internet_relay: bool,
}

// ---------------------------------------------------------------------------
// Endpoint bring-up — bind, accept, discover
// ---------------------------------------------------------------------------

/// Spawn the responder accept loop on the bound endpoint.
///
/// Clone the daemon's shared cancel flag into the accept loop so every
/// spawned responder session observes the SAME shutdown/user-cancel signal the
/// initiator path uses. A flipped flag aborts an in-progress responder at its next
/// receive of the message loop, freeing its per-peer lock and its concurrency
/// permit.
fn spawn_accept_loop(
    service: &Arc<SyncService>,
    pool: &SqlitePool,
    device_id: &str,
    materializer: &Arc<dyn ApplyHost>,
    scheduler: &Arc<SyncScheduler>,
    event_sink: &Arc<dyn SyncEventSink>,
    cancel: &Arc<AtomicBool>,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn({
        let service = Arc::clone(service);
        let pool = pool.clone();
        let device_id = device_id.to_owned();
        let materializer = materializer.clone();
        let scheduler = scheduler.clone();
        let event_sink = event_sink.clone();
        let cancel = cancel.clone();
        async move {
            // `accept` returns as soon as a peer is *admitted* — a permit taken, before
            // the handshake, nothing waited on. The handshake and the first-frame wait
            // happen in the task spawned below: doing them inline would let one
            // stalled peer park the accept loop for the longer of the two budgets,
            // so the 16-slot cap would be reachable only in theory.
            while let Ok(Some(admitted)) = service.accept().await {
                let pool = pool.clone();
                let device_id = device_id.clone();
                let mat = materializer.clone();
                let sched = scheduler.clone();
                let sink = event_sink.clone();
                let cancel = cancel.clone();

                // Spawn the session, then spawn a lightweight watcher that awaits the
                // handle. The watcher surfaces both graceful `AppError` failures and
                // fatal `JoinError` (panic / cancel) outcomes — without it a responder
                // task could vanish silently.
                //
                // The concurrency permit needs no handling here, unlike the loop this
                // replaces. It lives inside `AdmittedConnection` and moves into the
                // `InboundSession`, so it is released by a `Drop` on every path: a setup
                // that times out, a session that fails, a task that panics, and a task
                // aborted at shutdown. There is no `drop(permit)` to forget.
                let handle: tokio::task::JoinHandle<Result<(), AppError>> =
                    tokio::spawn(async move {
                        let Some(session) = admitted.establish().await else {
                            // `establish` has already logged which phase failed.
                            return Ok(());
                        };
                        handle_incoming_sync(session, pool, device_id, mat, sched, sink, cancel)
                            .await
                    });
                tokio::spawn(async move {
                    match handle.await {
                        Ok(Ok(())) => {}
                        Ok(Err(e)) => {
                            tracing::warn!(error = %e, "responder sync session failed");
                        }
                        Err(join_err) => {
                            if join_err.is_panic() {
                                tracing::error!(
                                    error = %join_err,
                                    "responder sync session panicked"
                                );
                            } else {
                                tracing::error!(
                                    error = %join_err,
                                    "responder sync session was cancelled unexpectedly"
                                );
                            }
                        }
                    }
                });
            }
        }
    })
}

/// What the endpoint bring-up leaves for [`run_daemon`]: what the select loop reads,
/// and what closing the endpoint has to release.
struct BoundEndpoint {
    service: Arc<SyncService>,
    /// The address the bind decision named, which a later decision is compared with.
    bound_ip: std::net::IpAddr,
    /// `lan_interface::BindDecision::prefix_len`, as [`SyncSessionContext::bind_prefix_len`]
    /// carries it.
    prefix_len: u8,
    accept_task: tokio::task::JoinHandle<()>,
    mdns: Option<MdnsAddressLookup>,
    mdns_events: n0_future::boxed::BoxStream<DiscoveryEvent>,
}

/// Bind the endpoint `decision` names on the port the last bind got, so a peer's cached
/// address and a firewall rule stay good across launches; when that port cannot
/// be had, on the one the OS picks. The port bound is stored for the next bind.
async fn bind_keeping_port(
    ctx: &SyncDaemonContext,
    decision: &BindDecision,
) -> Result<SyncService, AppError> {
    // The addresses that decision was made from, handed to the bind's locality gate
    // rather than letting it enumerate the host a second time. The second sweep
    // could disagree with the first — an address lost to a DHCP renewal or a Wi-Fi roam
    // between them — and `lan_only` would then refuse, on locality grounds, a bind this
    // code had just chosen.
    //
    // This **narrows** that race, it does not close it. What it removes is the locality
    // refusal: the gate is now answered from the same sweep that picked the address, so
    // `BindAddressNotPrivate` is unreachable from here. The address can still go away
    // between the sweep and the `bind` below, and when it does the kernel refuses with
    // EADDRNOTAVAIL, `SyncService::bind` returns `ServiceBindError::Socket`, and the `?`
    // on the next statement fails this bring-up, which `daemon_loop` retries from a
    // fresh sweep. The gain is that the failure is now the operating system reporting a
    // fact rather than our own configuration layer rejecting an address it had itself
    // selected a moment earlier.
    //
    // The list is **not** read on every start. `bind_locality_ok` short-circuits
    // on `!is_publicly_routable(bind)`, so an RFC 1918 bind — and the loopback fallback,
    // which is the case worth naming — never consults it and this `Vec` is built for
    // nothing. It is built unconditionally anyway: skipping it would mean predicting the
    // gate's short-circuit from out here, and a later widening of the gate would then be
    // handed an empty list and refuse a bind this code had already chosen. One
    // allocation per daemon start is the price.
    let host_addrs = decision.host_addrs();
    let bind_port = |port: u16| {
        SyncService::bind(
            std::net::SocketAddr::new(decision.bind.ip(), port),
            decision.prefix_len,
            &host_addrs,
            DnsResolver::default(),
            ctx.endpoint_secret.clone(),
            ctx.internet_relay
                .then(crate::transport::endpoint::internet_relay_url),
        )
    };
    let kept_port = peer_refs::get_sync_port(&ctx.pool)
        .await
        .unwrap_or_else(|e| {
            tracing::warn!(error = %e, "could not read the kept sync port");
            None
        });
    let kept = match kept_port {
        Some(port) => bind_port(port)
            .await
            .inspect_err(|e| tracing::info!(port, error = %e, "the kept sync port did not bind"))
            .ok(),
        None => None,
    };
    let service = match kept {
        Some(service) => service,
        None => bind_port(0)
            .await
            .map_err(|e| AppError::InvalidOperation(format!("[sync_daemon] sync endpoint: {e}")))?,
    };
    let port = service
        .addr()
        .ip_addrs()
        .next()
        .map_or(0, std::net::SocketAddr::port);
    if kept_port != Some(port)
        && let Err(e) = peer_refs::set_sync_port(&ctx.pool, port).await
    {
        tracing::warn!(error = %e, port, "could not keep the sync port for the next launch");
    }
    Ok(service)
}

/// Bind the LAN-only QUIC endpoint, start accepting on it, and attach mDNS discovery.
async fn bring_up_endpoint(
    ctx: &SyncDaemonContext,
    bind_policy: &dyn BindPolicy,
) -> Result<BoundEndpoint, AppError> {
    // Before the bind, so a bring-up that fails stops describing the endpoint it replaces.
    ctx.event_sink.on_sync_event(SyncEvent::EndpointBinding);

    // 1. Bind the LAN-only QUIC endpoint (responder mode).
    //
    // One endpoint serves both roles: it accepts here and `try_sync_with_peer` dials
    // from it. Two endpoints would mean two identities, and `peer_refs.endpoint_id`
    // pins exactly one.
    let bind_decision = bind_policy.target();
    bind_decision.log();
    let (bind_addr, prefix_len, lan_ip) = (
        bind_decision.bind,
        bind_decision.prefix_len,
        bind_decision.lan_ip,
    );
    let service = Arc::new(bind_keeping_port(ctx, &bind_decision).await?);
    #[cfg(test)]
    bind_policy.bound(&service);
    let endpoint_id = service.endpoint_id();
    let port = service
        .addr()
        .ip_addrs()
        .next()
        .map_or(0, std::net::SocketAddr::port);
    // 1b. Tell the user, not just the log, when that bind is internet-facing.
    // Emitted here rather than beside the decision because the port
    //     is only known once the endpoint is up.
    handle_internet_facing_bind(&bind_decision, port, &ctx.event_sink);

    // 1c. Publish where a peer can dial us, so the pairing QR can carry it and a
    //     first-ever pair stops depending on multicast.
    //
    //     Same sourcing rule as the mDNS announce below, for the same reason:
    //     both fields are read back from the service that is actually accepting.
    //     Every bound socket goes in, not just `lan_ip` — iroh races candidate
    //     paths, and unlike the mDNS record (narrowed to the one
    //     address the endpoint bound, because a record naming an unbound address
    //     is indistinguishable from a sleeping device) a QR candidate that leads
    //     nowhere is refused in under a millisecond, not a dial budget.
    ctx.scheduler
        .publish_local_endpoint(crate::sync_scheduler::LocalEndpointAdvert {
            device_id: ctx.device_id.clone(),
            endpoint_id: endpoint_id.to_string(),
            addrs: service.addr().ip_addrs().copied().collect(),
        });

    let accept_task = spawn_accept_loop(
        &service,
        &ctx.pool,
        &ctx.device_id,
        &ctx.materializer,
        &ctx.scheduler,
        &ctx.event_sink,
        &ctx.cancel,
    );

    // 2. LAN discovery over mDNS (graceful fallback).
    //
    // Installed on the bound endpoint, not in the builder, so `lan_only`'s
    // `clear_address_lookup()` keeps meaning "nothing a preset installed"; the `mdns`
    // module docs carry the argument. The record it publishes is the endpoint's own:
    // `service.endpoint_id()` as the instance name — the key that is actually
    // accepting, so a peer never dials a key nobody listens on — and the one bound
    // socket as the address, never an interface enumerated independently of the
    // bind, which could advertise addresses nothing is listening on. `device_id`
    // rides as iroh `UserData`.
    //
    // mDNS may fail where raw UDP multicast sockets are refused (iOS) or the Android
    // multicast lock is missing. Then `handle_mdns_init_result` warns, emits
    // `SyncEvent::MdnsDisabled` so the frontend can surface the reason, and the daemon
    // continues without LAN discovery: a first-ever pair still has the QR path
    // and already-paired peers their cached `peer_refs.last_address`. The event stream
    // is then one that never yields, so Branch A simply never fires.
    //
    // Nothing here claims "announced". `swarm-discovery` has no send-side
    // event, so the only signals are its own `tracing` output and Android's
    // `onBlockedStatusChanged` monitor `daemon_loop` installs before this call.
    let mdns = handle_mdns_init_result(
        crate::mdns::attach(service.endpoint(), &ctx.device_id),
        &ctx.event_sink,
    );
    let mdns_events: n0_future::boxed::BoxStream<DiscoveryEvent> = match &mdns {
        Some(lookup) => {
            tracing::debug!(port, %endpoint_id, bind = ?lan_ip, "mDNS discovery attached");
            Box::pin(lookup.subscribe().await)
        }
        None => {
            tracing::info!(
                port,
                "SyncDaemon started (mDNS unavailable, no announcement)"
            );
            Box::pin(n0_future::stream::pending())
        }
    };

    Ok(BoundEndpoint {
        service,
        bound_ip: bind_addr.ip(),
        prefix_len,
        accept_task,
        mdns,
        mdns_events,
    })
}

// ---------------------------------------------------------------------------
// The select loop and its two extracted rounds
// ---------------------------------------------------------------------------

/// Branch B's round: one concurrent sync attempt per peer, then drain the set.
///
/// `scheduler` and `cancel` arrive as the daemon's owned `Arc`s beside `ctx`
/// because each spawned task is `'static` and rebuilds its own
/// [`SyncSessionContext`] from clones: the borrowed `&SyncScheduler` /
/// `&AtomicBool` that `ctx` carries (so the struct stays `Copy`) cannot be
/// cloned into one.
async fn run_change_round(
    ctx: &SyncSessionContext<'_>,
    scheduler: &Arc<SyncScheduler>,
    cancel: &Arc<AtomicBool>,
    discovered: &DiscoveredPeers,
) {
    let bind_prefix_len = ctx.bind_prefix_len;
    let refs = list_peer_refs_or_empty(ctx.pool, "debounced_change").await;
    // Fail open to `false` exactly as Branch A does: a transient DB
    // error falls back to the stricter paired-only round.
    let pairing_pending = peer_refs::is_pending_pairing(ctx.pool)
        .await
        .unwrap_or(false);
    // The QR the user scanned is a discovery source of its
    // own, and on a LAN where multicast never arrives it is the
    // only one — `discovered` is empty there by construction.
    let scanned = scheduler.scanned_peer();
    let round = peers_for_change_round(
        &refs,
        discovered,
        pairing_pending,
        scanned.as_ref(),
        ctx.relay_url.is_some(),
    );
    for peer_ref in &refs {
        if !round.iter().any(|p| p.device_id == peer_ref.peer_id) {
            answer_if_not_found(scheduler, ctx.event_sink, &peer_ref.peer_id);
        }
    }
    let mut join_set = tokio::task::JoinSet::new();
    for peer in round {
        // Each spawned task owns clones of the shared state. The handles are
        // Arc-backed; `Vec<PeerRef>` clones once per peer per round but the list is
        // small.
        let pool = ctx.pool.clone();
        let device_id = ctx.device_id.to_owned();
        let materializer = ctx.materializer.clone();
        let scheduler = scheduler.clone();
        let event_sink = ctx.event_sink.clone();
        let cancel = cancel.clone();
        let task_endpoint = ctx.endpoint.clone();
        let task_relay_url = ctx.relay_url.cloned();
        let refs_for_task = refs.clone();
        // Read before the spawn: `discovered` is the loop's, and the
        // task takes ownership of `peer`. A round member resolved
        // from `peer_refs.last_address` rather than from mDNS has no
        // stamp, which is the correct `None`.
        let seen_at = mdns_last_seen(discovered, &peer.device_id);
        join_set.spawn(async move {
            let ctx = SyncSessionContext {
                pool: &pool,
                device_id: &device_id,
                materializer: &materializer,
                scheduler: &scheduler,
                event_sink: &event_sink,
                cancel: &cancel,
                endpoint: &task_endpoint,
                bind_prefix_len,
                relay_url: task_relay_url.as_ref(),
            };
            try_sync_with_peer(&ctx, &peer, &refs_for_task, seen_at).await;
        });
    }
    // A cancel aborts no task: the flag stays set until the last live session
    // ends (`CancelGuard`), so every peer here ends at its own next wait on the
    // peer and reports its own outcome. An abort would drop a task mid-await, so
    // its device row never hears the session ended, and one mid-apply would stop
    // half done.
    while let Some(result) = join_set.join_next().await {
        if let Err(e) = result {
            tracing::warn!(error = %e, "debounced-change peer task panicked");
        }
    }
}

/// Tell a `start_sync` waiting on a peer this round has no address for that the
/// peer was not found, once it has waited as long as a dial would take.
///
/// Until then the channel stays, so a peer that announces itself meanwhile is
/// dialled and reports its session there. A channel registered since the round is
/// too young to take: the round its own wake starts answers it.
fn answer_if_not_found(
    scheduler: &Arc<SyncScheduler>,
    event_sink: &Arc<dyn SyncEventSink>,
    peer_id: &str,
) {
    let scheduler = Arc::clone(scheduler);
    let event_sink = Arc::clone(event_sink);
    let peer_id = peer_id.to_owned();
    tokio::spawn(async move {
        let wait = scheduler.connect_timeout;
        tokio::time::sleep(wait).await;
        if let Some(channel) = scheduler.take_channel_waiting(&peer_id, wait) {
            answer_on_channel(channel, &event_sink, &peer_id, "not_found");
        }
    });
}

/// Give a `start_sync` whose dial is not made `state` as its one update, on its
/// own channel and nowhere else.
fn answer_on_channel(
    channel: SessionSinkWrapper,
    event_sink: &Arc<dyn SyncEventSink>,
    peer_id: &str,
    state: &str,
) {
    channel(Arc::clone(event_sink)).on_sync_event(SyncEvent::Progress {
        state: state.into(),
        remote_device_id: peer_id.to_owned(),
        ops_received: 0,
        ops_sent: 0,
    });
}

/// Branch C's round: GC the peer-lock map, evict stale mDNS peers, sync every
/// peer the scheduler reports due, then, while a pairing window is open, redial
/// its unpaired candidates — all sequentially.
///
/// The pairing tail is the window's only retry. Branch A dials an unpaired
/// peer on an mDNS event and Branch B on a local change; a peer that did not
/// answer that dial (its user still typing the passphrase) produces neither
/// again, so without this tick the window ran out with nothing redialling.
/// Ordinary sync keeps its connect budget; the scheduler's backoff paces these
/// retries like any other failed dial.
pub(super) async fn run_resync_round(
    ctx: &SyncSessionContext<'_>,
    discovered: &mut DiscoveredPeers,
    resync_ticks_since_gc: &mut u64,
) {
    // Prune the scheduler's monotonically-growing
    // `peer_locks` map on a coarse (~hourly) cadence.
    maybe_gc_peer_locks(ctx.scheduler, resync_ticks_since_gc);

    // Evict stale mDNS peers not seen for `MDNS_STALE_AFTER`. The
    // constant is shared with `mdns_is_reaching_us`, which gates
    // the egress probe on "still in the map" meaning "still
    // announcing"; the two must not drift apart.
    let stale_threshold = tokio::time::Instant::now() - MDNS_STALE_AFTER;
    discovered.retain(|_, (_, last_seen)| *last_seen > stale_threshold);
    // Last write to the map this round; the sequential round below only reads it,
    // and the `FnMut` closure it takes can capture a shared reference by copy.
    let discovered: &DiscoveredPeers = discovered;

    let refs = list_peer_refs_or_empty(ctx.pool, "periodic_resync").await;
    // The scheduler projects `peer_id` / `synced_at` itself, so pass `&refs` directly.
    let due = ctx.scheduler.peers_due_for_resync(&refs);
    let refs_by_id: std::collections::HashMap<&str, &peer_refs::PeerRef> =
        refs.iter().map(|r| (r.peer_id.as_str(), r)).collect();
    // KNOWN: peers sync one after another, each session awaited inline. A session
    // runs the whole of `run_sync_session`, including snapshot catch-up and attachment
    // transfer, which are bounded only by per-read idle timeouts, not wall-clock; so
    // later peers and the rest of the daemon loop wait for it. `run_change_round`
    // dispatches concurrently through a `JoinSet`.
    //
    // `run_sequential_sync_round` breaks as soon as any peer reports cancellation, so
    // a "stop this round" cancel is honoured for every subsequent peer, not just the
    // one currently syncing.
    let cancelled = run_sequential_sync_round(&due, |pid| {
        // Rebind environment borrows as shared references so
        // the async block can capture them without moving the
        // underlying data (references are Copy).
        let refs_by_id = &refs_by_id;
        let refs = &refs;
        let relay = ctx.relay_url.is_some();
        async move {
            let stored = refs_by_id.get(pid.as_str());
            let last_addr = stored.and_then(|r| r.last_address.as_deref());
            let bound_key = stored.and_then(|r| r.endpoint_id.as_deref());
            if let Some(peer) = resolve_peer_address(&pid, last_addr, bound_key, discovered, relay)
            {
                let seen_at = mdns_last_seen(discovered, &pid);
                let cancelled = try_sync_with_peer(ctx, &peer, refs, seen_at).await;
                if cancelled {
                    tracing::info!(
                        peer_id = %pid,
                        "cancel observed mid-round; aborting remaining periodic-resync peers"
                    );
                    return true;
                }
            }
            false
        }
    })
    .await;
    if cancelled
        || !peer_refs::is_pending_pairing(ctx.pool)
            .await
            .unwrap_or(false)
    {
        return;
    }
    // Empty `peer_refs`, so the composition yields only the window's tail
    // (discovered peers plus the scanned host); the paired ones were the round above.
    let scanned = ctx.scheduler.scanned_peer();
    for peer in peers_for_change_round(&[], discovered, true, scanned.as_ref(), false) {
        if refs.iter().any(|r| r.peer_id == peer.device_id) {
            continue;
        }
        let seen_at = mdns_last_seen(discovered, &peer.device_id);
        if try_sync_with_peer(ctx, &peer, &refs, seen_at).await {
            return;
        }
    }
}

/// How [`run_select_loop`] ended.
enum LoopExit {
    Shutdown,
    /// The endpoint stopped, or the bind decision names another address than its own.
    Rebind,
}

/// What [`run_select_loop`] watches of the endpoint it runs on.
struct EndpointWatch<'a> {
    /// Ends when the endpoint stops accepting.
    accept_task: &'a mut tokio::task::JoinHandle<()>,
    bound_ip: std::net::IpAddr,
    bind_policy: &'a dyn BindPolicy,
}

impl EndpointWatch<'_> {
    /// The bind policy picks a LAN address other than the bound one: Wi-Fi came up
    /// after a launch on the loopback fallback, or a better interface appeared.
    ///
    /// A decision with no LAN moves nothing. An endpoint whose address is gone stops by
    /// itself, and an interface that reads as down for a moment (Wi-Fi re-authenticating)
    /// must not take a working endpoint to loopback.
    fn bind_moved(&self) -> bool {
        let target = self.bind_policy.target();
        target.lan_ip.is_some() && target.bind.ip() != self.bound_ip
    }
}

/// The daemon's `tokio::select!` loop on one bound endpoint.
async fn run_select_loop(
    ctx: &SyncSessionContext<'_>,
    daemon: &SyncDaemonContext,
    shutdown_notify: &Notify,
    endpoint: EndpointWatch<'_>,
    mdns_events: &mut n0_future::boxed::BoxStream<DiscoveryEvent>,
    discovered: &mut DiscoveredPeers,
) -> LoopExit {
    let SyncDaemonContext {
        scheduler,
        cancel,
        lifecycle,
        ..
    } = daemon;
    // 3. Discovered peers (device_id → (DiscoveredPeer, last_seen)) arrive as a
    //    parameter; see [`daemon_loop`]'s docs for why. Branch A still owns every
    //    write to it.

    // 4. Periodic resync interval (replaces the former 500ms poll cadence).
    //    `RESYNC_TICK`, not a literal: `peer_pulled_from_us_recently` derives
    //    its freshness window from this cadence and asserts against it.
    let mut resync_interval = tokio::time::interval(RESYNC_TICK);
    resync_interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

    // Counter driving the coarse (~hourly) peer-lock GC cadence; see
    // `maybe_gc_peer_locks` and `RESYNC_TICKS_PER_GC`.
    let mut resync_ticks_since_gc: u64 = 0;

    // 5. Main event-driven loop
    loop {
        tokio::select! {
            // Branch A: mDNS peer-discovery event (event-driven, no polling)
            Some(event) = mdns_events.next() => {
                let Some(event) = crate::mdns::discovery_event_to_kind(&event) else {
                    continue;
                };
                let refs = list_peer_refs_or_empty(ctx.pool, "mdns_discovery").await;
                // While a pairing is pending, an unpaired discovered
                // peer is a valid initiation target (initiator-side TOFU pins
                // it on success). Fail open to `false` so a transient DB error
                // only falls back to the stricter paired-only behaviour.
                let pairing_pending = peer_refs::is_pending_pairing(ctx.pool)
                    .await
                    .unwrap_or(false);
                if let Some(peer) = process_discovery_event(
                    event, ctx.device_id, discovered, &refs, pairing_pending,
                ) {
                    tracing::info!(peer_id = %peer.device_id, "discovered new peer via mDNS");
                    // KNOWN: the session is awaited inline, and it is not bounded by
                    // HANDSHAKE_TIMEOUT: `run_sync_session` also runs snapshot catch-up
                    // and attachment transfer, bounded only by per-read idle timeouts.
                    // Branch B (local-edit rounds) and the other arms of this select
                    // wait until it returns. `run_change_round`'s `JoinSet` is the
                    // spawned alternative; the per-peer lock already makes concurrent
                    // dispatch safe.
                    //
                    // Branch A is single-shot (one peer per discovery event), so the
                    // bool return is informational only. Discard explicitly.
                    // Branch A only fires on a live mDNS resolve, so the
                    // stamp `process_discovery_event` just wrote is this
                    // peer's — read it back rather than assuming "now", so
                    // the freshness the probe gates on has exactly one source.
                    let seen_at = mdns_last_seen(discovered, &peer.device_id);
                    let _cancelled = try_sync_with_peer(ctx, &peer, &refs, seen_at).await;
                }
            }

            // Branch B: debounced local-change notification
            //
            // Peers are dispatched concurrently via `JoinSet` so a
            // flaky peer's protocol timeout doesn't hold up the rest of
            // the round. Per-peer mutual exclusion is still enforced
            // inside `try_sync_with_peer` via `scheduler.try_lock_peer`,
            // so simultaneous dispatch is safe — any contender returns
            // immediately without running a session.
            //
            // This branch is also the pairing-window initiation
            // path. Both pairing commands end in `scheduler.notify_change()`,
            // so this is the branch that wakes the instant the local pairing
            // marker is written — including the `confirm_pairing` overwrite
            // that finally makes the two devices' proofs agree. Branch A can
            // only fire if the peer re-announces afterwards, which a quiet
            // network need never do. See `peers_for_change_round` for why the
            // round is composed the way it is (and why it is not gated on a
            // `pairing_pending` false→true edge).
            () = scheduler.wait_for_debounced_change() => {
                run_change_round(ctx, scheduler, cancel, discovered).await;
            }

            // Branch C: periodic resync check (30s interval)
            //
            // When the app is backgrounded (`lifecycle.is_foreground`
            // == false), short-circuit the body so we don't spin up DB
            // queries and network connections while the user isn't looking.
            // We still drain the tick so the interval timer's internal
            // cursor doesn't fall behind, but skip the expensive parts.
            _ = resync_interval.tick() => {
                // Asked before the foreground gate, since a minimized app has
                // to follow the network too. A session in flight keeps its endpoint,
                // and the next tick asks again. A connection not yet counted as a
                // session (in its handshake, or awaiting its first frame) closes with
                // the endpoint, and its dialler retries.
                if endpoint.bind_moved() && !scheduler.has_active_session() {
                    return LoopExit::Rebind;
                }
                if lifecycle.is_backgrounded() {
                    continue;
                }

                run_resync_round(ctx, discovered, &mut resync_ticks_since_gc).await;
            }

            // Branch D: foreground transition
            //
            // When the app returns to foreground we may have missed one
            // or more resync ticks. Reset the interval timer so the
            // first tick after resume fires immediately and catches up
            // on any peers that became due while backgrounded. The body
            // itself runs on the next tick iteration — we don't inline
            // the work here because Branch C already handles it.
            () = lifecycle.wake.notified() => {
                resync_interval.reset_immediately();
            }

            // Branch E: shutdown signal
            () = shutdown_notify.notified() => {
                return LoopExit::Shutdown;
            }

            // Branch F: the endpoint stopped
            //
            // iroh stops an endpoint whose bound address leaves the host: `accept`
            // returns `None`, every dial fails, and the address coming back revives
            // nothing. Its sessions are already lost, so there is none to wait for.
            _ = &mut *endpoint.accept_task => {
                return LoopExit::Rebind;
            }
        }
    }
}

// ---------------------------------------------------------------------------
// run_daemon and daemon_loop — one endpoint, and the loop that keeps one bound
// ---------------------------------------------------------------------------

/// One endpoint's life: bring it up, run the select loop on it, release it.
async fn run_daemon(
    daemon: &SyncDaemonContext,
    shutdown_notify: &Notify,
    discovered: &mut DiscoveredPeers,
    bind_policy: &dyn BindPolicy,
) -> Result<LoopExit, AppError> {
    let BoundEndpoint {
        service,
        bound_ip,
        prefix_len,
        mut accept_task,
        mdns,
        mut mdns_events,
    } = bring_up_endpoint(daemon, bind_policy).await?;

    let ctx = SyncSessionContext {
        pool: &daemon.pool,
        device_id: &daemon.device_id,
        materializer: &daemon.materializer,
        scheduler: &daemon.scheduler,
        event_sink: &daemon.event_sink,
        cancel: &daemon.cancel,
        endpoint: service.endpoint(),
        bind_prefix_len: Some(prefix_len),
        relay_url: service.relay_url(),
    };
    let exit = run_select_loop(
        &ctx,
        daemon,
        shutdown_notify,
        EndpointWatch {
            accept_task: &mut accept_task,
            bound_ip,
            bind_policy,
        },
        &mut mdns_events,
        discovered,
    )
    .await;

    // Dropping the lookup (here and with the closed endpoint's services) stops the
    // discoverer; there is no shutdown call.
    accept_task.abort();
    service.close().await;
    drop(mdns);
    Ok(exit)
}

/// The sync daemon.
///
/// [`run_select_loop`] uses `tokio::select!` to react to mDNS peer-discovery events,
/// debounced local-change notifications, periodic resync checks, and
/// shutdown signals — without polling. The shutdown branch is reached
/// only by tests today: production never calls `SyncDaemon::shutdown`.
///
/// The `lifecycle` hooks gate the periodic 30 s resync tick body on the
/// foreground flag, and the `wake` notify lets foreground transitions
/// re-run the loop body immediately without waiting out the remaining
/// tick interval. Event-driven branches (mDNS, debounced change) are
/// NOT gated — they only fire when there is real work to do.
///
/// `discovered` is the loop's live view of peers seen on the network. It is
/// a *parameter* rather than a local because Branch A — a real
/// `mdns_events.next()` — is its only writer, and Branch B's pairing-window round
/// is a reader: with no way to seed the map, the one production call site of
/// [`peers_for_change_round`] could not be reached from a test at all, so
/// deleting it turned nothing red. Production always passes an empty map; the
/// only caller that passes a non-empty one is `SyncDaemon::start_with_lifecycle_seeded`,
/// which is gated behind the `test-util` feature.
///
/// The endpoint is not bound for the daemon's life. [`run_daemon`] is one
/// endpoint: when it stops, or the bind policy picks another address (a laptop that
/// changed network, Wi-Fi that came up after launch), this loop closes it and binds
/// again, with the same identity and, when the internet fallback is on, the same relay.
/// A bring-up that fails is retried within the scheduler's backoff bounds.
pub(crate) async fn daemon_loop(
    ctx: SyncDaemonContext,
    shutdown_notify: Arc<Notify>,
    mut discovered: DiscoveredPeers,
    bind_policy: Arc<dyn BindPolicy>,
) {
    // The first thing the daemon does on Android is state whether
    // `JNI_OnLoad` recorded the JavaVM + Application context that the
    // multicast lock and network-block monitor need
    // (`adb logcat | grep android_context_installed`).
    #[cfg(target_os = "android")]
    tracing::info!(
        android_context_installed = crate::android_context::is_installed(),
        "sync daemon starting"
    );
    // The discovery crate's UDP multicast sockets receive packets on Android
    // only under a WifiManager.MulticastLock. The daemon wants it until this
    // binding drops on function exit; the app's suspend handler releases it
    // meanwhile.
    #[cfg(target_os = "android")]
    let _multicast_hold = super::android_multicast::hold_for_daemon();

    // Register for the OS's own statement about this uid's firewall
    // status before anything tries to use the network, so a block that is
    // already in force is reported rather than inferred from the silence that
    // follows. Off Android `start_monitor` is a no-op; the sink installation is
    // unconditional so the reporting path is identical on every platform.
    super::android_network_block::install_event_sink(ctx.event_sink.clone());
    super::android_network_block::start_monitor();

    let mut retry_in = MIN_BACKOFF;
    loop {
        let pause = match run_daemon(
            &ctx,
            &shutdown_notify,
            &mut discovered,
            bind_policy.as_ref(),
        )
        .await
        {
            Ok(LoopExit::Shutdown) => break,
            Ok(LoopExit::Rebind) => {
                tracing::info!("binding the sync endpoint again");
                ctx.scheduler.clear_backoff_for_new_network();
                retry_in = MIN_BACKOFF;
                MIN_BACKOFF
            }
            Err(e) => {
                tracing::error!(error = %e, ?retry_in, "the sync endpoint did not come up");
                let pause = retry_in;
                retry_in = (retry_in * 2).min(MAX_BACKOFF);
                pause
            }
        };
        // Endpoints that stop as soon as they are bound must not spin this loop.
        tokio::select! {
            () = tokio::time::sleep(pause) => {}
            () = shutdown_notify.notified() => break,
        }
    }
    tracing::info!("SyncDaemon shut down cleanly");
}

// ---------------------------------------------------------------------------
// lan_bind_target — where the QUIC endpoint binds
// ---------------------------------------------------------------------------

/// The bind policy's decision: where the sync endpoint binds, and why.
///
/// [`lan_only`] confines egress by binding one
/// subnet with `is_default_route(false)`, so it needs a real interface address and that
/// interface's prefix length — not a wildcard. A `0.0.0.0` bind with an invented prefix
/// would satisfy every check in `lan_only` and install a route for a block that does not
/// exist, turning the layer-3 confinement into a no-op while all four of its guards
/// stayed green.
///
/// The prefix comes from the interface's own netmask rather than being guessed per RFC
/// 1918 range, because a /24 subnet inside `10.0.0.0/8` is the common home-network shape
/// and binding it as a /8 would confine nothing useful.
///
/// # Which interface
///
/// The selection is [`super::lan_interface::decide`]'s, not this function's. "The
/// first interface whose address is `is_private()`" would bind a Docker bridge and skip
/// a real LAN numbered out of public space. That module carries the policy, the
/// rationale and the table of cases; this function only turns its answer into
/// `lan_only`'s arguments.
///
/// The returned `lan_ip` is `None` for the loopback fallback. The address mDNS
/// advertises is iroh's own bound socket, so it is by construction the address we bound
/// — advertising a different one would make the device invisible to its peers.
///
/// # The narrowing this leaves
///
/// It returns **one** interface. A device on both WiFi and Ethernet accepts on only one
/// of them, which is the very multi-homed case the initiator's dial-racing serves. The
/// inbound half stays single because `lan_only` takes a single bind address.
/// Widening it means letting `lan_only` take a set, and its four LAN-posture
/// guards are written against a single bind — so that is a change with its own
/// test story, not a line here.
///
/// The loopback fallback is what a machine with no usable IPv4 interface gets. It binds
/// and accepts nothing from outside, which is the honest answer to "there is no LAN":
/// failing to start the daemon would take the rest of it (scheduler, discovery,
/// dormancy) down with it. It is logged at WARN naming every rejected candidate.
///
/// # The surface this widens
///
/// `lan_only`'s locality gate accepts a globally-routable address the host actually
/// holds, because a home LAN can be numbered out of public space. On a
/// host that is genuinely internet-facing — a VPS, a cloud box, a non-NAT ISP link —
/// that starts a listener on a public address, which is
/// the "opens a listening port the user didn't ask for" case in SECURITY.md § In scope.
/// No address-shaped rule separates the two situations, so the mitigation is loudness:
/// [`super::lan_interface::BindDecision::internet_facing`] is set and a dedicated WARN
/// names the risk. Turning it into a refusal, or an opt-in, is a product decision and
/// is deliberately not made here.
///
/// The whole [`BindDecision`] is returned rather than the fields `SyncService::bind`
/// needs, because `internet_facing` is what [`handle_internet_facing_bind`] turns into
/// the user-visible signal; a log line the daemon writes to a file nobody opens
/// is not one. It also carries the interface enumeration itself, which `SyncService::bind`
/// now takes so that `lan_only`'s locality gate answers from the *same* sweep that chose
/// the address rather than a second one taken moments later.
fn lan_bind_target() -> BindDecision {
    super::lan_interface::select_bind_target()
}

/// Where the endpoint binds. A parameter of [`daemon_loop`] so a test can move the
/// answer under a running daemon, and stop an endpoint as a lost address does.
pub(crate) trait BindPolicy: Send + Sync {
    fn target(&self) -> BindDecision;

    /// Each endpoint the daemon brings up.
    #[cfg(test)]
    fn bound(&self, _service: &Arc<SyncService>) {}
}

/// [`lan_bind_target`], the production policy.
pub(super) struct HostBindPolicy;

impl BindPolicy for HostBindPolicy {
    fn target(&self) -> BindDecision {
        lan_bind_target()
    }
}

// ---------------------------------------------------------------------------
// handle_internet_facing_bind — emit SyncEvent on an off-LAN-reachable bind
// ---------------------------------------------------------------------------

/// Emit [`SyncEvent::InternetFacingBind`] when the endpoint bound a
/// globally-routable address; do nothing otherwise.
///
/// `BindDecision::log` already logs a dedicated WARN for this case, but a log line is
/// not a signal a user receives: the file it
/// lands in is opened by developers, after the fact, and never by the VPS operator who
/// is the person this concerns. This turns the same fact into an event the frontend can
/// render, and — via the `BindExposureStatus` the app-side sink writes — into a state a
/// frontend that mounted *after* the bind can still query. The bind happens in the first
/// moments of `daemon_loop`, so that second half is not a nicety; it is how the signal
/// reaches the screen at all.
///
/// Extracted for the same reason [`handle_mdns_init_result`] is: a unit test can drive
/// both outcomes against a recording sink without binding a real endpoint.
///
/// `lan_ip` is destructured, not tested: `decide` sets `internet_facing` from the
/// address it chose, and the loopback fallback — the only `lan_ip: None` decision —
/// hardcodes `internet_facing: false`. `Some` is therefore guaranteed here, and there is
/// no "internet-facing with no address" case for a test to cover.
pub(crate) fn handle_internet_facing_bind(
    decision: &BindDecision,
    port: u16,
    event_sink: &Arc<dyn SyncEventSink>,
) {
    let (true, Some(ip)) = (decision.internet_facing, decision.lan_ip) else {
        return;
    };
    event_sink.on_sync_event(SyncEvent::InternetFacingBind {
        address: ip.to_string(),
        port,
    });
}

// ---------------------------------------------------------------------------
// Maybe_gc_peer_locks — coarse-cadence peer-lock garbage collection
// ---------------------------------------------------------------------------

/// Number of resync ticks between [`SyncScheduler::gc_unused_peer_locks`]
/// sweeps. The resync interval fires every 30 s, so 120 ticks ≈ 1 h — the
/// "hourly is more than sufficient" cadence the scheduler's GC doc asks for.
const RESYNC_TICKS_PER_GC: u64 = 120;

/// Advance the resync-tick counter and, once it reaches
/// [`RESYNC_TICKS_PER_GC`], prune the scheduler's monotonically-growing
/// `peer_locks` map.
///
/// `peer_locks` only ever grows in `try_lock_peer` (one entry per peer ever
/// seen). The sweep is a single brief lock + `retain` over a tiny map and
/// only removes entries with no live `PeerSyncGuard`, so it never changes
/// locking semantics. Factored out of the daemon loop so the cadence gate is
/// directly unit-testable without driving the full async loop.
fn maybe_gc_peer_locks(scheduler: &SyncScheduler, ticks_since_gc: &mut u64) {
    *ticks_since_gc += 1;
    if *ticks_since_gc >= RESYNC_TICKS_PER_GC {
        *ticks_since_gc = 0;
        let removed = scheduler.gc_unused_peer_locks();
        if removed > 0 {
            tracing::debug!(removed, "gc_unused_peer_locks pruned idle peer locks");
        }
    }
}

// ---------------------------------------------------------------------------
// handle_mdns_init_result — emit SyncEvent on mDNS init failure
// ---------------------------------------------------------------------------

/// Translate the outcome of [`crate::mdns::attach`] into an optional lookup, emitting
/// [`SyncEvent::MdnsDisabled`] on failure.
///
/// `MdnsDisabled` holds until the next bind: `TauriEventSink` writes
/// `MdnsStatus { disabled: true }` and only [`SyncEvent::EndpointBinding`] writes it
/// back, so only a failure that proves discovery is dead on this endpoint may emit it.
/// `attach` failing proves it: there is no discoverer at all.
///
/// Extracted so a unit test can exercise the failure path without opening multicast
/// sockets.
pub(crate) fn handle_mdns_init_result(
    result: Result<MdnsAddressLookup, AppError>,
    event_sink: &Arc<dyn SyncEventSink>,
) -> Option<MdnsAddressLookup> {
    match result {
        Ok(m) => Some(m),
        Err(e) => {
            let reason = e.to_string();
            tracing::warn!(error = %e, "mDNS initialization failed (peer discovery disabled)");
            // Kept on ONE line and byte-identical to its `STABLE_MESSAGES` entry in
            // `commands::bug_report`: the drift guard scans concatenated source text
            // for the quoted literal, so a `\`-continued literal would not match and the
            // message would be silently redacted out of every bug report.
            tracing::info!(
                "mDNS disabled: automatic discovery is off; a first-ever pair needs the QR payload, and already-paired peers may still use a cached address"
            );
            event_sink.on_sync_event(SyncEvent::MdnsDisabled {
                reason: reason.clone(),
            });
            None
        }
    }
}

// ---------------------------------------------------------------------------
// list_peer_refs_or_empty — shared error-handling wrapper
// ---------------------------------------------------------------------------

/// Load all known peer refs for the current daemon cycle.
///
/// On failure, log at `error!` (not `warn!`) with the cycle label so
/// on-call/devs can see *which* cycle degraded to "no peers". Each of the
/// three daemon-loop branches (mDNS discovery, debounced change, periodic
/// resync) passes its own `cycle` tag so logs are distinguishable.
///
/// Returning `vec![]` preserves the prior liveness behaviour: one bad
/// query cannot crash the daemon, but the now-structured error log makes
/// the degradation observable.
async fn list_peer_refs_or_empty(pool: &SqlitePool, cycle: &'static str) -> Vec<PeerRef> {
    peer_refs::list_peer_refs(pool).await.unwrap_or_else(|e| {
        tracing::error!(
            error = %e,
            cycle,
            "list_peer_refs failed; sync degraded for this cycle"
        );
        vec![]
    })
}

// ---------------------------------------------------------------------------
// SyncSessionContext — bundle of session-wide state shared across calls
// ---------------------------------------------------------------------------

/// Bundle of references to the session-wide state threaded through every
/// [`try_sync_with_peer`] invocation.
///
/// `daemon_loop` calls `try_sync_with_peer` from three branches (mDNS
/// discovery, debounced change, periodic resync) with identical
/// references for everything *except* the peer and the per-cycle
/// `peer_refs` snapshot. Lifting the shared state into a single struct
/// keeps the call sites in lockstep, where a long positional signature
/// drifts between them.
///
/// Per-peer / per-cycle inputs (`peer`, `peer_refs`) stay positional on
/// the function — they are not session-wide.
///
/// All fields are plain references, so the struct is `Copy`:
/// `run_resync_round` can copy it into an owned `async move` closure without
/// cloning the underlying state.
#[derive(Clone, Copy)]
pub struct SyncSessionContext<'a> {
    pub pool: &'a SqlitePool,
    pub device_id: &'a str,
    // Borrow of the daemon's `Arc<dyn ApplyHost>` (kept a reference so
    // the struct stays `Copy`); `try_sync_with_peer` clones the `Arc` to build
    // the session orchestrator.
    pub materializer: &'a Arc<dyn ApplyHost>,
    pub scheduler: &'a SyncScheduler,
    pub event_sink: &'a Arc<dyn SyncEventSink>,
    pub cancel: &'a AtomicBool,
    /// The endpoint the daemon accepts on, dialled from for outbound sessions too.
    ///
    /// Deliberately the *same* endpoint rather than a second one: iroh keeps per-peer
    /// path state on it, and a second endpoint would carry a second identity — which is
    /// exactly what `peer_refs.endpoint_id` pins. Two identities for one device would
    /// make our inbound connection unrecognisable to the peer we just synced with
    /// outbound.
    pub endpoint: &'a Endpoint,
    /// The prefix that endpoint's IPv4 bind is confined to —
    /// `lan_interface::BindDecision::prefix_len`, the same number `SyncService::bind`
    /// hands `BindOpts::set_prefix_len`.
    ///
    /// Carried here because it is the only thing that says **where our link ends**,
    /// and the egress probe's verdict is about links rather than addresses: a source
    /// address the kernel picked inside this prefix still reaches the peer over the
    /// interface we bound, and calling that a captured LAN is the one false positive
    /// the diagnosis cannot afford. See `transport::egress_probe::compare`.
    ///
    /// A plain `u8` rather than a reference so the struct stays `Copy`, and
    /// `Option<u8>` rather than `u8` because a context built without a bind decision
    /// — every test harness in this tree, which binds loopback directly — has no
    /// prefix to give and must not be made to invent one. `None` makes the probe
    /// `Inconclusive`, never a guess.
    pub bind_prefix_len: Option<u8>,
    /// The relay the endpoint was bound with, named in every dial so iroh has
    /// a path when the peer's direct addresses are unreachable. `None` is LAN-only.
    pub relay_url: Option<&'a RelayUrl>,
}

// ---------------------------------------------------------------------------
// CancelGuard — cancel-flag ownership scope guard
// ---------------------------------------------------------------------------

/// Scope guard that clears the shared cancel flag on Drop, but ONLY when the
/// holding task actually *owns* the cancel — i.e. it committed to a real
/// sync session and is therefore the legitimate consumer of (and resetter
/// for) a user cancel — and no other owner is still live.
///
/// The cancel flag is a single `&AtomicBool` SHARED by every per-peer
/// task in a round (`run_change_round` spawns one task per peer
/// against the same flag) and by responder sessions too.
/// It is set `true` only by the user via `cancel_sync`. Clearing it
/// unconditionally on every exit path would let an early-exiting
/// task (backoff gate, lock contention, undiallable peer, responder identity
/// rejection) store `false` and *swallow* a user cancel aimed at
/// a still-running sibling before that sibling ever observed it.
///
/// Invariant: a user cancel MUST reach every session live when it was
/// issued, while the post-run reset still happens. Two conditions enforce it:
///
/// * `owns`, set exactly once per session — the initiator before it dials
///   (`try_sync_with_peer`), the responder once identity checks pass
///   and the per-peer lock is held (`handle_incoming_sync`). Every
///   early-exit path before that drops with `owns == false`.
/// * the live-session count: an owner that ends while a sibling owner is
///   still live leaves the flag for that sibling, which polls it at its next
///   wait on the peer and resets it if it is the last one out.
///   Without this the first of two owners to notice a cancel cleared it under
///   the other, whose session then ran on.
pub(super) struct CancelGuard<'a> {
    pub(super) cancel: &'a AtomicBool,
    pub(super) scheduler: &'a SyncScheduler,
    pub(super) owns: bool,
}

impl Drop for CancelGuard<'_> {
    fn drop(&mut self) {
        if self.owns && !self.scheduler.has_active_session() {
            // `SeqCst` (not `Release`) is load-bearing for the
            // teardown race: this store must be ordered AFTER the session's
            // activity-count decrement (`SessionActivityGuard`'s SeqCst
            // `fetch_sub`, which drops first) in the flag's modification
            // order, so that `SyncScheduler::request_cancel`'s SeqCst
            // store→re-check pair can rely on "re-check saw a live count ⇒
            // the last owner out, whose count check follows its own
            // decrement, lands its `false` after our `true`". A release store
            // does not join the SC total order, which would let a racing
            // cancel's buffered `true` become visible after this `false` —
            // latching the flag with no owner left to reset it.
            self.cancel.store(false, Ordering::SeqCst);
        }
    }
}

/// Did this session end because the peer *turned it away*, and with which
/// refusal?
///
/// The verbatim text the responder sent, taken from the orchestrator rather
/// than from the `AppError` the caller holds: `run_sync_session` wraps a
/// terminal state as `"sync ended in terminal state: {reason:?}"`, and
/// re-parsing prose out of that wrapper would be a third copy of the rejection
/// strings. `Rejection::from_peer_message` compares against the same `match`
/// that produced the text, so the recognition cannot drift from the emission.
///
/// `None` for a session that failed for any other reason (a torn stream, a
/// timeout) and for one that did not fail at all.
fn session_rejection(orch: &SyncOrchestrator) -> Option<Rejection> {
    let SyncState::Failed(ref reason) = orch.session().state else {
        return None;
    };
    Rejection::from_peer_message(reason)
}

/// Persist the evidence that the device on the other end has unpaired us.
///
/// # What this is reacting to
///
/// Unpairing is one-sided: `delete_peer_ref` drops a local row and sends
/// nothing. The abandoned device therefore keeps its row, keeps dialling on
/// every resync tick, and is refused every time with [`Rejection::Unpaired`] —
/// which [`Rejection::user_facing_message`] deliberately declines to surface,
/// because on a healthy LAN that refusal is what every *stranger's* probe
/// answers with. Nothing was wrong with that decision; what was missing is that
/// a refusal from a peer **we still hold a row for** is not a stranger's probe.
/// It is the only notice we will ever get that the pairing is dead.
///
/// Nothing new is detected here. The initiator already received the refusal and
/// already classified it correctly; this is the last hop — turning a terminal
/// state that was becoming a log line into row state the device list can
/// render.
///
/// # The two guards, and why both
///
/// The peer must be in `peer_refs` (the list this round was planned from) *and*
/// the store's `UPDATE … WHERE peer_id = ?` must match a row. The first keeps
/// the write off the path entirely for the case that produces most of these
/// refusals — a joiner mid-pairing dials every discovered device and is turned
/// away by each — and gives the log line something true to say.
/// The second is what makes the rule hold even if a caller is later wired up
/// with a stale list, since `delete_peer_ref` can land between the plan and the
/// refusal.
///
/// # What it deliberately does not do
///
/// It does not emit a [`SyncEvent`] and it does not change what
/// `record_initiator_failure` books or reports. The condition is permanent
/// until the user acts and must survive a restart, which is precisely what a
/// toast is not; the row is the durable surface, and the caller still books the
/// backoff on the ordinary path immediately after this returns.
async fn record_peer_unpaired_us(pool: &SqlitePool, peer_refs: &[PeerRef], peer_id: &str) {
    if !peer_refs.iter().any(|p| p.peer_id == peer_id) {
        // A refusal from a device we hold no row for is a stranger turning us
        // away, which is the protocol working. Not an error, not an event, and
        // explicitly not a row to mark — there is none.
        return;
    }
    match peer_refs::mark_unpaired_by_peer(pool, peer_id).await {
        // Only the transition is logged. The refusal itself repeats every
        // resync tick for as long as the user leaves the pairing half-dead, and
        // `run_sync_session`'s own `warn!` already covers every cycle.
        Ok(true) => tracing::warn!(
            peer_id,
            "peer refused our sync because it holds no pairing with this device; it has \
             unpaired us and we were never told. Marking the peer row so the device list \
             stops reporting it as healthy (#4297)"
        ),
        Ok(false) => {}
        Err(e) => tracing::warn!(
            peer_id,
            error = %e,
            "could not record that this peer has unpaired us (#4297); the device list will \
             keep rendering the peer as healthy until a later attempt records it"
        ),
    }
}

/// Did this session end because the peer *turned it away while this device was
/// mid-pairing*?
///
/// # Why this is not "a sync failure"
///
/// A pairing window is the one period in which a refusal is the protocol
/// working. Both dialogs arm their marker on open and each device dials the
/// other before either user has typed anything, so the passphrase-proof gate refuses
/// both dials by construction; a joiner dials *every* discovered
/// unpaired peer, so every third device on the LAN refuses it as `Unpaired`;
/// and a joiner whose window outlives its host's gets the same `Unpaired` back
/// from the host. None of these is evidence that the peer is flaky, and
/// none of them is a sentence for a user.
///
/// Booking them as failures costs two distinct things:
///
/// * a red "Sync failed: …" toast on both devices before either had typed a
///   passphrase, at the exact moment the user is being asked to trust
///   the pairing flow;
/// * per-peer exponential backoff (2 s → 4 s → … → 60 s) accumulated by dials
///   that could not have succeeded — which then gates the *one* post-confirm
///   dial that pairing depends on, because `confirm_pairing`'s
///   `notify_change()` is a single wake and `may_retry` simply skips it.
///
/// # Why both conditions, and not either
///
/// The message alone is not enough: `Unpaired` is the ordinary answer to every
/// stranger's probe on a healthy LAN, and outside a pairing window a peer that
/// says we are not paired is exactly the peer we should stop hammering. The
/// pairing window alone is not enough either: a connect timeout or a torn
/// stream during a pairing window is a real failure and must still back off, or
/// a device that cannot be reached at all would be dialled flat out for the
/// full five minutes.
///
/// The read is on the failure path only, so the extra query costs nothing on
/// the success path. A read *error* answers "no" — the conservative direction,
/// because the fallback is today's behaviour rather than a silently unbounded
/// retry.
async fn peer_rejection_during_pairing_window(
    pool: &SqlitePool,
    orch: &SyncOrchestrator,
) -> Option<Rejection> {
    let rejection = session_rejection(orch)?;
    match peer_refs::is_pending_pairing(pool).await {
        Ok(true) => Some(rejection),
        Ok(false) => None,
        Err(e) => {
            tracing::warn!(
                error = %e,
                "could not read the pending-pairing marker while classifying a peer \
                 rejection; treating it as an ordinary sync failure (#3505)"
            );
            None
        }
    }
}

// ---------------------------------------------------------------------------
// The suppressible failure texts of the initiator path
// ---------------------------------------------------------------------------
//
// Four texts across the five sites of `try_sync_with_peer` that reach
// `record_initiator_failure` — `connect_failure_message` serves two of them
// (the dial and the stream open on top of it). The one user-facing text the
// initiator emits that is NOT here is `Sync cancelled: …`, which bypasses the
// gate on purpose: a user cancel is not a peer failure and books nothing.
//
// Named rather than inlined at their sites because the text *is* the
// suppression key: `record_initiator_failure` withholds a repeat only when the
// incoming bytes equal a text already reported for this peer this streak. That
// makes the mechanism's real-world effectiveness a property of these four
// texts and of the `Display` impls two of them interpolate — and a property
// with no name is a property no test can pin. `the_*_failure_text_*` tests in
// this module's `tests` are that pin.

/// The dial that ran out of budget. Fully deterministic: no error is
/// interpolated, only the [`CONNECT_TIMEOUT`] constant.
fn connect_timeout_message() -> String {
    format!(
        "Connection failed: peer did not answer within {}s",
        CONNECT_TIMEOUT.as_secs()
    )
}

/// The dial, or the stream open on top of it, that failed outright.
///
/// Interpolates an error the sync layer does not own (iroh's), so the
/// suppression key is only as stable as that `Display`. Pinned by
/// `a_real_iroh_connect_error_formats_identically_on_two_independent_dials_4201`,
/// which drives two real failing dials from two independently bound endpoints
/// and requires the two texts to be byte-equal — so an iroh upgrade that starts
/// embedding a varying detail fails a test rather than silently un-suppressing
/// the toast.
fn connect_failure_message(e: &impl std::fmt::Display) -> String {
    format!("Connection failed: {e}")
}

/// A session that was established and then died.
fn session_failure_message(e: &impl std::fmt::Display) -> String {
    format!("Sync failed: {e}")
}

/// The log text of a session whose catch-up snapshot forks this device's own
/// history. The frontend words it from
/// [`SyncErrorCode::OwnHistoryFork`].
///
/// A constant, not the error's own text: that text carries this device's
/// operation counter, which moves with every edit, and the text is the
/// suppression key, so each edit would report the same dead end again.
pub(super) const OWN_HISTORY_FORK_MESSAGE: &str = "Sync failed: the peer holds more of this device's own history than this device does, \
     and a snapshot cannot merge that";

/// The log text of a session whose catch-up snapshot comes from a peer that
/// forked its own history. The frontend words it from
/// [`SyncErrorCode::PeerHistoryFork`].
///
/// A constant, like [`OWN_HISTORY_FORK_MESSAGE`]: the text is the suppression
/// key, and the error's own text names the first reused operation id.
pub(super) const PEER_HISTORY_FORK_MESSAGE: &str = "Sync failed: the peer's snapshot reuses operation ids this device holds with other content, \
     and a snapshot cannot merge that";

/// The refusal to sync at all because a different key is announcing this peer's
/// name. A constant, so it is exactly stable as a suppression key.
const IDENTITY_MISMATCH_MESSAGE: &str =
    "peer identity does not match the one paired with this device";

/// The dial that ran out of budget against a peer mDNS is still announcing,
/// *and* whose egress probe found the system would route it somewhere other than
/// the address this endpoint bound.
///
/// A constant — no interface name, no source address, no candidate — and that is
/// not an oversight. This text is a suppression key exactly as the four above
/// are, so interpolating the probe's findings would make every cycle a fresh key
/// and re-raise a toast that never goes away. The varying detail is a `tracing::warn!`
/// field on the same failure, where it costs nothing and can be read off the
/// device's own `agaric.log`; see [`dial_timeout_text`].
///
/// Because it is a different constant from [`connect_timeout_message`]'s text, a
/// peer that goes from "asleep" to "captured" reports exactly once on the
/// transition and is then silent again — which is the whole behaviour asked for:
/// a diagnosis the user is told once, not a new toast every sixty seconds.
///
/// # What the wording is allowed to claim
///
/// The probe proves that traffic to this peer would leave this host by a link
/// outside the prefix we bound. It does **not** prove a VPN: a split-tunnel
/// client, a corporate agent, a second link on a different subnet and a mis-scoped
/// default route all produce it. (A second link on the *same* subnet does not, and
/// deliberately so — see `transport::egress_probe::compare`.) So the sentence
/// states the measurement flatly and names the likely cause as a hedge, not a
/// finding.
const ROUTED_ELSEWHERE_MESSAGE: &str = "Connection failed: discovered on the network, but traffic to this device is being \
     routed elsewhere - a VPN or firewall may be capturing your LAN";

/// The log text of a dial that timed out against a peer that is away: mDNS is
/// not announcing it and it has not pulled from us lately. The frontend
/// words it from [`SyncErrorCode::PeerAway`].
///
/// A text of its own, not [`connect_timeout_message`]'s, because the text is the
/// suppression key: sharing it would let the away reports withhold the first
/// report of a real timeout once the peer is back on the network.
const PEER_AWAY_MESSAGE: &str =
    "Waiting for the peer: it did not answer, and it is not announcing itself on the network";

/// Did this dial time out because the LAN is captured, rather than because the
/// peer is asleep?
///
/// Returns the probe's report only when it is a *diagnosis*; `None` means "say
/// what we said before", which is the timeout.
///
/// # The gate, and why both terms
///
/// Two things must hold. The dial has already failed — this is only ever called
/// from the timeout arm. And mDNS must currently be reaching us from this peer,
/// which is [`mdns_is_reaching_us`] over the discovered map's own last-seen
/// stamp.
///
/// The mDNS term is what keeps the probe off the common path. Multicast arriving
/// while unicast dies is the distinctive shape of a tunnel that swallowed the LAN
/// — link-local multicast escapes a tunnel and unicast does not — and a peer we
/// have heard nothing from is simply a peer that is not there, which a timeout
/// already describes correctly. Without this term every sleeping peer on the
/// network would be probed for a condition it cannot have.
///
/// Neither term alone is a diagnosis and the pair still is not: mDNS freshness
/// says the peer is on the link, the probe says our packets would not reach it
/// from where we are speaking. Only both together, plus a `RoutedElsewhere`
/// verdict, produce [`ROUTED_ELSEWHERE_MESSAGE`]. Every other outcome —
/// `SameEgress`, `Inconclusive`, a stale peer, an endpoint with no usable bound
/// address — falls through to the unchanged timeout text.
///
/// Synchronous inside an async fn on purpose: the probe is two non-blocking
/// syscalls that send nothing (see [`crate::transport::egress_probe`]), so there
/// is nothing here to await and no reason to pay a `spawn_blocking`.
///
/// This half is only the production wiring; the gate and the composition it
/// describes live in [`diagnose_dial_timeout_with`], which is where they are
/// tested.
fn diagnose_dial_timeout(
    endpoint: &Endpoint,
    bind_prefix_len: Option<u8>,
    peer: &DiscoveredPeer,
    mdns_seen_at: Option<tokio::time::Instant>,
) -> Option<EgressReport> {
    diagnose_dial_timeout_with(
        &endpoint.bound_sockets(),
        bind_prefix_len,
        peer,
        mdns_seen_at,
        system_source_address_for,
    )
}

/// [`diagnose_dial_timeout`] with the endpoint's bound sockets supplied and the
/// route lookup injected — the seam the composition above is actually tested
/// through.
///
/// # Why the seam has to reach this far up
///
/// `transport::egress_probe` tests its rules and its aggregation with a route table
/// it writes. What no test there can reach is the *assembly* done here: turning
/// `peer.addresses` plus `peer.port` into candidate sockets, and pairing the one
/// prefix the bind policy measured with the bound socket it was measured on. Every
/// test that drove [`diagnose_dial_timeout`] did so against the loopback endpoint
/// every harness in this tree builds, where `compare`'s loopback rule answers
/// `Inconclusive` before either of those compositions can matter — so two mutations
/// of this function left the whole suite green, and the second of them,
/// `bind_prefix_len.filter(|_| addr.is_ipv4())` reading `is_ipv6()`, would have
/// silenced the diagnosis in production permanently. The feature would have shipped
/// doing nothing.
///
/// Taking `bound_sockets` as a slice rather than an [`Endpoint`] is the other half:
/// a test can hand this a *LAN* bind, which an endpoint bound in CI cannot be.
///
/// The gate and the composition live here, so [`diagnose_dial_timeout`] is nothing
/// but the production wiring — the real bound sockets and the real
/// [`system_source_address_for`] — and there is no second code path to keep honest.
fn diagnose_dial_timeout_with<F>(
    bound_sockets: &[std::net::SocketAddr],
    bind_prefix_len: Option<u8>,
    peer: &DiscoveredPeer,
    mdns_seen_at: Option<tokio::time::Instant>,
    source_for: F,
) -> Option<EgressReport>
where
    F: Fn(std::net::SocketAddr) -> Option<std::net::IpAddr>,
{
    if !mdns_is_reaching_us(mdns_seen_at) {
        return None;
    }
    // The peer's advertised addresses are dialled on the port it advertised, so that
    // is the destination the route lookup must be asked about: a route is selected
    // per destination address, and the socket the probe opens is a real one.
    let candidates: Vec<std::net::SocketAddr> = peer
        .addresses
        .iter()
        .map(|ip| std::net::SocketAddr::new(*ip, peer.port))
        .collect();
    // The prefix rides along with the address it describes. `BindDecision` ranks and
    // binds IPv4 only, so it has no v6 counterpart to give — an IPv6 bound socket
    // therefore carries `None` and can only ever be `Inconclusive`, rather than
    // silently borrowing a length measured on the other family. Production has no
    // such socket in any case: `lan_only` calls `clear_ip_transports()` before adding
    // its single IPv4 bind, so `bound_sockets()` returns exactly that one.
    let bound: Vec<BoundSocket> = bound_sockets
        .iter()
        .map(|addr| BoundSocket {
            addr: *addr,
            prefix_len: bind_prefix_len.filter(|_| addr.is_ipv4()),
        })
        .collect();
    let report = probe_peer_egress_with(&bound, &candidates, source_for);
    (report.verdict == EgressVerdict::RoutedElsewhere).then_some(report)
}

/// The text the dial-timeout arm reports: [`ROUTED_ELSEWHERE_MESSAGE`] when the
/// egress probe diagnosed a captured LAN, and the unchanged
/// [`connect_timeout_message`] in every other case.
///
/// Named rather than inlined at its one call site for the same reason the four
/// message builders above it are: this function decides which suppression key a
/// dial timeout carries, and "a peer we have heard no announcement from still
/// gets the ordinary timeout text" is a property worth a test rather than a
/// property worth a comment.
///
/// It also owns the single `tracing::warn!` that names the hypothesis, through
/// [`dial_timeout_text`]. That line carries every varying detail the message
/// deliberately does not — the bound address, the prefix it is confined to, the
/// source address the system selected, and the candidate it selected it for — so
/// the local `agaric.log` has the numbers while the user-facing text stays
/// byte-stable across cycles.
/// (A *submitted* bug report does not: the line is not in `bug_report`'s
/// `STABLE_MESSAGES` and an IP address matches no `SAFE_TOKEN_PATTERNS` entry,
/// so both are redacted there. That is the sanitizer working as
/// designed; the claim is about the log on the device.)
fn dial_timeout_message(
    peer_id: &str,
    endpoint: &Endpoint,
    bind_prefix_len: Option<u8>,
    peer: &DiscoveredPeer,
    mdns_seen_at: Option<tokio::time::Instant>,
) -> String {
    dial_timeout_text(
        peer_id,
        diagnose_dial_timeout(endpoint, bind_prefix_len, peer, mdns_seen_at),
    )
}

/// [`dial_timeout_message`] once the probe has answered: the half that turns a
/// verdict into the bytes `record_initiator_failure` keys on.
///
/// Split out because it is the half with a *property* to pin — the diagnosis
/// text must not vary with the report it was produced from — and the half above
/// it cannot be driven to a `RoutedElsewhere` without the machine that ran the
/// suite happening to have a captured LAN. Without this seam the whole
/// diagnosis arm is unreachable from a test: a mutant returning
/// [`connect_timeout_message`] here left the entire suite green.
fn dial_timeout_text(peer_id: &str, diagnosis: Option<EgressReport>) -> String {
    let Some(report) = diagnosis else {
        return connect_timeout_message();
    };
    tracing::warn!(
        peer_id,
        bound = ?report.bound,
        bound_prefix_len = ?report.bound_prefix_len,
        probe_source = ?report.probed,
        candidate = ?report.candidate,
        "mDNS still reaches this peer, but the system would send unicast traffic to it \
         from a source address outside the prefix this endpoint bound: our packets are \
         leaving this host by another link and dying there. A VPN or firewall may be \
         capturing the LAN — see docs/features/sync.md (#4299)"
    );
    ROUTED_ELSEWHERE_MESSAGE.to_string()
}

// ---------------------------------------------------------------------------
// record_initiator_failure — book the failure, report it once per streak
// ---------------------------------------------------------------------------

/// Book an initiator-side failure: **always** the backoff, **always** the
/// log, but the user-facing `Sync failed: …` / `Connection failed: …` /
/// identity-mismatch event only once per `(failure text, still serving)` pair
/// per streak.
///
/// A device whose outbound dial keeps failing while its peer still pulls from
/// it would otherwise toast the same unchanged failure every retry, forever;
/// a toast the user cannot act on again teaches them to dismiss toasts unread.
/// The retry itself is owed and is not touched: the backoff ladder already caps
/// at the resync cadence, and [`SyncScheduler::peers_due_for_resync`] reads
/// `synced_at` only. A history fork is the exception: no retry heals it, so the
/// booking holds the peer ([`SyncScheduler::record_failure_and_take_report`]).
///
/// `still_serving` ([`peer_pulled_from_us_recently`]: has this peer streamed to
/// us inside two resync intervals) is part of the key, not a switch: "our pull
/// fails while the peer still serves us" and "the peer stopped talking to us"
/// are different facts, so the same text reports once in each state and then
/// stops. What stays true after that belongs on the peer row, not in a toast.
///
/// The memory is a bounded set of the streak's reported texts (see
/// [`SyncScheduler::record_failure_and_take_report`]), so alternating causes
/// stay suppressed. It rides on the scheduler's backoff entry, which
/// [`SyncScheduler::clear_peer_backoff`] drops on the next successful pull and
/// [`SyncScheduler::clear_backoff`] drops on a pairing act and
/// [`SyncScheduler::clear_backoff_for_new_network`] when the daemon binds its
/// endpoint again, so the next failure after any of them is reported again.
///
/// The identity refusal routes here too: its text is the constant
/// [`IDENTITY_MISMATCH_MESSAGE`], and `streamed_at` is stamped only for the row
/// the QUIC handshake authenticated (a claimed id is refused for a bound row by
/// [`SyncOrchestrator::with_unverified_claim_guard`](crate::sync_protocol::SyncOrchestrator::with_unverified_claim_guard)),
/// so an impostor cannot keep the real peer's report quiet. A proof-bearing
/// device claiming an *unbound* id can still freshen its `streamed_at`, which
/// at most withholds repeats of a text already reported once.
///
/// `report_as` is `None` for a failure reported as its own text.
fn record_initiator_failure(
    scheduler: &SyncScheduler,
    event_sink: &Arc<dyn SyncEventSink>,
    peer_refs: &[PeerRef],
    peer_id: &str,
    message: String,
    report_as: Option<ReportAs>,
) {
    // Computed before the scheduler call so the one acquisition below covers
    // exactly the check-and-record.
    let still_serving_this_peer = peer_pulled_from_us_recently(scheduler, peer_refs, peer_id);

    // Computed here because `evict_for_new_peer` runs under a sync mutex where
    // a DB read would block the runtime. Row presence, not
    // `endpoint_id.is_some()`: a migrated or refused pair stays unbound, and
    // those are the peers the eviction policy protects. See `PeerMembership`.
    let membership = PeerMembership::of(peer_refs, peer_id);

    let code = match report_as {
        Some(ReportAs::Code(code)) => Some(code),
        Some(ReportAs::Nothing) | None => None,
    };
    // One acquisition books the failure and decides the report together.
    // Keyed on the message, not the streak count: a failure whose cause changes
    // mid-streak is news. A churning text degrades to reporting every cycle,
    // never to silence.
    let booking = scheduler.record_failure_and_take_report(
        peer_id,
        &message,
        still_serving_this_peer,
        membership,
        code,
    );

    // An away peer is a state the frontend shows without a toast, so
    // every attempt restates it. A withheld repeat would end the attempt's
    // progress channel in a bare error, which the frontend reads as a failure.
    let report = booking.report || code == Some(SyncErrorCode::PeerAway);
    let quiet = report_as == Some(ReportAs::Nothing);
    if !report || quiet {
        // `reason`, not `message`: `message` is tracing's own implicit field
        // for the format string, and a second one would be dropped silently —
        // taking the only surviving copy of the failure text with it.
        tracing::info!(
            peer_id,
            reason = %message,
            failures = booking.consecutive_failures,
            still_serving = still_serving_this_peer,
            quiet,
            "sync failed against this peer with a cause the user has already been shown, \
             or that is no failure to show; backoff recorded, report suppressed \
             (#4084/#4120/#4203/#4305/#6051/#6523)"
        );
        // The report is withheld, not the outcome: over a progress channel this
        // sends what a reported failure sends there. Otherwise the device row
        // keeps showing the attempt, and its Cancel, until the peer's next
        // session.
        event_sink.on_sync_event(SyncEvent::Progress {
            state: "error".into(),
            remote_device_id: peer_id.to_string(),
            ops_received: 0,
            ops_sent: 0,
        });
        return;
    }

    event_sink.on_sync_event(SyncEvent::Error {
        message,
        remote_device_id: peer_id.to_string(),
        code,
        peer_is_older: None,
    });
}

/// How [`record_initiator_failure`] reports a failure other than as its text.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ReportAs {
    /// Not at all: a `Busy` refusal, the scheduler working, or an
    /// engine-format refusal the orchestrator already reported. The
    /// failure is still booked, as the backoff paces the next dial.
    Nothing,
    /// In the frontend's words for the code, once per streak like a text,
    /// except [`SyncErrorCode::PeerAway`], restated on every attempt.
    Code(SyncErrorCode),
}

/// Has this peer pulled from *us* recently enough that a second "sync failed"
/// would be a claim about the pair rather than a fact about our own pull?
///
/// The window is **two** resync intervals, and the multiple is derived from the
/// peer's own achievable cadence rather than picked:
///
/// * A device pulls a peer when [`SyncScheduler::peers_due_for_resync`] finds
///   it strictly older than `resync_interval` (60 s by default), and that check
///   runs on the daemon's periodic-resync tick, which is [`RESYNC_TICK`] (30 s)
///   — the same constant `daemon_loop` builds its `tokio::time::interval` from.
/// * So a *healthy* peer stamps our `streamed_at` every `(60 s, 90 s]` —
///   one interval to become due, then up to one tick to be noticed.
///
/// One interval (60 s) is therefore provably too short: it is below the lower
/// bound of a working peer's own period, so it would go false on a pair that is
/// working perfectly and the toast would reappear at random depending on which
/// device's tick landed first. Two intervals (120 s) clears the 90 s worst case
/// with 30 s — half an interval — of slack, and still goes false about two
/// minutes after a peer genuinely stops pulling. If either constant moves, this
/// multiple is what has to be rechecked: the invariant is
/// `window > resync_interval + RESYNC_TICK`, not the literal `2`.
///
/// That recheck is not advisory: the body asserts
/// the invariant against the same [`RESYNC_TICK`] the daemon ticks on, so a
/// `resync_interval` at or below the tick — where `resync_interval * 2` stops
/// clearing a healthy peer's own period — fails a test instead of intermittently
/// re-raising the toast on a working pair.
///
/// A peer with no row here, or a row with no `streamed_at`, answers `false` —
/// the conservative direction, because the fallback is the unsuppressed report.
/// A `streamed_at` in the future (the peer's clock ahead of ours) answers
/// `true`: the stream still happened, and the skew is not the user's problem.
fn peer_pulled_from_us_recently(
    scheduler: &SyncScheduler,
    peer_refs: &[PeerRef],
    peer_id: &str,
) -> bool {
    let Some(streamed_ms) = peer_refs
        .iter()
        .find(|p| p.peer_id == peer_id)
        .and_then(|p| p.streamed_at)
    else {
        return false;
    };
    let window = scheduler.resync_interval.saturating_mul(2);
    // The doc above derives the multiple `2` from the daemon's own cadence;
    // this is that derivation made executable. Both operands are constants,
    // so it can only fire on a constant edit, which a test run catches first.
    assert!(
        window > scheduler.resync_interval + RESYNC_TICK,
        "the freshness window ({window:?}) must stay strictly wider than a healthy \
         peer's own stamping period (resync_interval {:?} + RESYNC_TICK {RESYNC_TICK:?}); \
         raise the multiple or the interval",
        scheduler.resync_interval,
    );
    let window_ms = i64::try_from(window.as_millis()).unwrap_or(i64::MAX);
    agaric_store::db::now_ms() - streamed_ms <= window_ms
}

// ---------------------------------------------------------------------------
// try_sync_with_peer's phases
// ---------------------------------------------------------------------------

/// The refusal half of `try_sync_with_peer`'s step 4, whose comment carries the
/// reasoning: `true` means the announced key disagreed with the pinned one and the
/// session was refused and booked.
fn refuse_on_identity_mismatch(
    ctx: &SyncSessionContext<'_>,
    peer_refs: &[PeerRef],
    peer_id: &str,
    announced_key: &str,
    pinned: Option<&str>,
) -> bool {
    if let Some(pinned_key) = pinned
        && pinned_key != announced_key
    {
        tracing::warn!(
            peer_id,
            pinned = %pinned_key,
            announced = %announced_key,
            "refusing to sync: the announced endpoint id does not match the one bound \
             to this peer"
        );
        // Books the backoff unconditionally and refuses the session
        // either way; only the *repeat* toast is withheld, and only while the
        // real peer is still pulling from us. See `record_initiator_failure`
        // for why a security-relevant condition can still stop shouting once
        // the user has been told and the pair is visibly working.
        record_initiator_failure(
            ctx.scheduler,
            ctx.event_sink,
            peer_refs,
            peer_id,
            IDENTITY_MISMATCH_MESSAGE.to_string(),
            None,
        );
        return true;
    }
    false
}

/// What step 6 dials: the peer's key, with every advertised address as a candidate
/// path.
///
/// Every advertised address goes in at once and iroh races them. The sequential
/// loop this replaces paid a full connect timeout on a dead path before trying a
/// live one, which is exactly the multi-homed LAN case — a device on both WiFi and
/// Ethernet — that the address list exists for.
pub(super) fn dial_addr(
    ctx: &SyncSessionContext<'_>,
    peer: &DiscoveredPeer,
    endpoint_id: iroh::EndpointId,
) -> EndpointAddr {
    let mut addr = EndpointAddr::new(endpoint_id);
    for ip in &peer.addresses {
        addr = addr.with_ip_addr(std::net::SocketAddr::new(*ip, peer.port));
    }
    // With address lookup cleared, the relay goes in here or nowhere — iroh's
    // `connect` contract is that a dial with unreachable direct addresses and no
    // relay URL fails. The direct path is still preferred whenever it completes; the
    // relay is classified a backup path and carries the connection only when no IP
    // path does.
    if let Some(relay) = ctx.relay_url {
        addr = addr.with_relay_url(relay.clone());
    }
    addr
}

/// What a dial that ran out of its budget reports, and how loudly it logs.
///
/// A timeout is ambiguous by construction — a sleeping peer and a LAN
/// swallowed by a tunnel produce the same silence, and `dial_timeout_message`
/// is the one thing that tells them apart. A paired peer that is neither
/// announcing itself nor pulling from us is simply away, which is no failure. A
/// peer with no row, such as the host a pairing window scanned, is no device to
/// wait for: its timeout is the failure the user standing at the dialog needs.
fn dial_timeout_report(
    ctx: &SyncSessionContext<'_>,
    peer: &DiscoveredPeer,
    peer_refs: &[PeerRef],
    mdns_seen_at: Option<tokio::time::Instant>,
) -> (String, Option<ReportAs>) {
    let peer_id = peer.device_id.as_str();
    let away = PeerMembership::of(peer_refs, peer_id) == PeerMembership::Known
        && !mdns_is_reaching_us(mdns_seen_at)
        && !peer_pulled_from_us_recently(ctx.scheduler, peer_refs, peer_id);
    if away {
        // Retried every backoff cycle for as long as the peer is away: a warning
        // per retry buried every other warning in the log.
        tracing::debug!(peer_id, "away peer did not answer the dial");
        return (
            PEER_AWAY_MESSAGE.to_owned(),
            Some(ReportAs::Code(SyncErrorCode::PeerAway)),
        );
    }
    tracing::warn!(
        peer_id,
        candidates = peer.addresses.len(),
        timeout_ms = ctx.scheduler.connect_timeout.as_millis(),
        "peer did not answer the dial within the connect budget"
    );
    let message = dial_timeout_message(
        peer_id,
        ctx.endpoint,
        ctx.bind_prefix_len,
        peer,
        mdns_seen_at,
    );
    (message, None)
}

/// Dial the peer and open the session's bi-stream; `None` once the failure, or
/// the user's cancel, has been recorded and reported.
async fn connect_to_peer(
    ctx: &SyncSessionContext<'_>,
    peer: &DiscoveredPeer,
    peer_refs: &[PeerRef],
    endpoint_id: iroh::EndpointId,
    mdns_seen_at: Option<tokio::time::Instant>,
) -> Option<(Connection, SendStream, RecvStream)> {
    let peer_id = &peer.device_id;
    // 6. Dial.
    //
    // Bounded, because iroh's own dial budget is ~30 s and this runs while holding the
    // per-peer lock and a slot in the round's `JoinSet`.
    //
    // The value is `sync_constants::CONNECT_TIMEOUT`'s (carried on the scheduler so a
    // test whose peer never answers can shorten it). It bounds the whole dial, because
    // iroh races every candidate path itself: one budget covers all of them.
    //
    // Raced against a user cancel, so a peer that never answers costs the user a press
    // of Cancel rather than the whole budget. Nothing local is in flight yet.
    let dial = ctx
        .endpoint
        .connect(dial_addr(ctx, peer, endpoint_id), SYNC_ALPN);
    let dial = tokio::time::timeout(ctx.scheduler.connect_timeout, dial);
    let Some(dialed) = unless_cancelled(Some(ctx.cancel), dial).await else {
        report_user_cancel(ctx, peer_id, "the peer had not answered the dial");
        return None;
    };
    let conn = match dialed {
        Err(_elapsed) => {
            let (message, report_as) = dial_timeout_report(ctx, peer, peer_refs, mdns_seen_at);
            record_initiator_failure(
                ctx.scheduler,
                ctx.event_sink,
                peer_refs,
                peer_id,
                message,
                report_as,
            );
            return None;
        }
        Ok(Ok(conn)) => conn,
        Ok(Err(e)) => {
            tracing::warn!(
                peer_id,
                candidates = peer.addresses.len(),
                error = %e,
                "failed to connect to peer"
            );
            record_initiator_failure(
                ctx.scheduler,
                ctx.event_sink,
                peer_refs,
                peer_id,
                connect_failure_message(&e),
                None,
            );
            return None;
        }
    };

    // The initiator opens the bi-stream. Note a locally-opened QUIC stream is invisible
    // to the peer until something is written on it, so it is `run_session`'s opening
    // `HeadExchange` — not this call — that makes the responder's `accept_bi` resolve.
    let (send, recv) = match conn.open_bi().await {
        Ok(halves) => halves,
        Err(e) => {
            tracing::warn!(peer_id, error = %e, "failed to open a sync stream to peer");
            record_initiator_failure(
                ctx.scheduler,
                ctx.event_sink,
                peer_refs,
                peer_id,
                connect_failure_message(&e),
                None,
            );
            return None;
        }
    };

    Some((conn, send, recv))
}

/// Build this session's orchestrator and drive it to a terminal state.
///
/// The orchestrator comes back beside the outcome because the caller reads it
/// either way: its session counters on success, its rejection on failure.
/// A peer missing from the round's `peer_refs` is being paired, and only its
/// session may create the peer's row.
async fn run_initiator_session(
    ctx: &SyncSessionContext<'_>,
    peer_id: &str,
    peer_refs: &[PeerRef],
    send: &mut SendStream,
    recv: &mut RecvStream,
    conn: &Connection,
) -> (SyncOrchestrator, Result<(), AppError>) {
    let event_sink_box: Box<dyn SyncEventSink> = Box::new(Arc::clone(ctx.event_sink));
    let mut orch = SyncOrchestrator::new(
        ctx.pool.clone(),
        ctx.device_id.to_string(),
        ctx.materializer.clone(),
    )
    .with_event_sink(event_sink_box)
    .with_expected_remote_id(peer_id.to_owned());
    orch = if peer_refs.iter().any(|p| p.peer_id == peer_id) {
        orch.with_paired_peer()
    } else {
        orch.with_unlisted_peer()
    };

    let outcome = run_sync_session(
        &mut orch,
        send,
        recv,
        conn,
        ctx.cancel,
        ctx.pool,
        ctx.materializer,
        ctx.event_sink,
    )
    .await;

    (orch, outcome)
}

/// Remember one address that reached the peer, alongside the key.
///
/// iroh keeps its own per-`EndpointId` path state, but only *within a
/// process*. It does not survive a restart, and the LAN-only endpoint calls
/// `clear_address_lookup()`, so mDNS is the only discovery there is — which
/// makes this the only way a fresh start reaches a paired peer that has not
/// announced yet. It is not a dial *order* (iroh races candidates); it is a
/// cached candidate path, and it is only usable in company
/// with the bound key. See `discovery::resolve_peer_address`.
pub(super) async fn cache_peer_address(ctx: &SyncSessionContext<'_>, peer: &DiscoveredPeer) {
    // A peer resolved for the relay alone has no address to remember.
    if peer.addresses.is_empty() {
        return;
    }
    let peer_id = &peer.device_id;
    if let Err(e) = peer_refs::update_last_address(ctx.pool, peer_id, &last_address_of(peer)).await
    {
        tracing::warn!(peer_id, error = %e, "failed to save peer address");
    }
}

/// `peer_refs.last_address`'s form of a peer's first address.
pub(super) fn last_address_of(peer: &DiscoveredPeer) -> String {
    format!(
        "{}:{}",
        peer.addresses
            .first()
            .map_or_else(|| std::net::IpAddr::from([0, 0, 0, 0]), |ip| *ip),
        peer.port
    )
}

/// Post-session bookkeeping for a session that completed: reset the backoff,
/// cache the address that worked, and TOFU-bind an unbound peer's announced key,
/// which closes the pairing window.
async fn record_session_success(
    ctx: &SyncSessionContext<'_>,
    peer: &DiscoveredPeer,
    orch: &SyncOrchestrator,
    pinned: Option<&str>,
    announced_key: &str,
) {
    let peer_id = &peer.device_id;
    ctx.scheduler.clear_peer_backoff(peer_id);
    cache_peer_address(ctx, peer).await;
    // `bind_endpoint_id` touches only its own column, so re-binding preserves
    // this peer's version vectors and sync state — a device that merely
    // re-paired must not be reset. A peer paired before the session only has
    // its row bound, never created, so one the user unpaired while the session
    // ran stays unpaired.
    let mut bound_now = false;
    if pinned.is_none() {
        let bound = if orch.peer_paired_at_start() {
            peer_refs::bind_endpoint_id_if_paired(ctx.pool, peer_id, announced_key).await
        } else {
            peer_refs::bind_endpoint_id(ctx.pool, peer_id, announced_key)
                .await
                .map(|()| true)
        };
        match bound {
            Ok(false) => tracing::info!(
                peer_id,
                "the peer was unpaired during this session; not binding its key"
            ),
            Ok(true) => bound_now = true,
            Err(e) => tracing::warn!(
                peer_id,
                endpoint_id = %announced_key,
                error = %e,
                "failed to bind the peer's endpoint id (TOFU)"
            ),
        }
    }
    // The pairing window closes on the pairing it was opened for, which the
    // peer's word decides: it took this device's passphrase proof, or it
    // admitted it on a key it already held, as a listed device does while the
    // window is open for another. A peer that predates the word closes the
    // window by the bind, as it always did.
    //
    // Left armed until its TTL, the window keeps this device dialling and
    // admitting unknown peers. Clearing with no pairing pending is a no-op; a
    // failed clear leaves the marker to its TTL.
    if orch.admitted_by_proof().unwrap_or(bound_now)
        && let Err(e) = peer_refs::clear_pending_pairing(ctx.pool).await
    {
        tracing::warn!(
            peer_id,
            error = %e,
            "failed to clear the pending-pairing marker (#1519)"
        );
    }
    // NO daemon-level `SyncEvent::Complete` here —
    // exactly ONE terminal Complete is emitted per session per role,
    // and every initiator success path already emits it closer to the
    // completion itself:
    // * streamed ops → the orchestrator's final-LoroSync arm,
    // * empty stream → the orchestrator's SyncComplete arm,
    //   * snapshot catch-up → `snapshot_transfer`'s Applied paths
    //     (the orchestrator ends that session in `ResetRequired` and
    //     never emits Complete itself).
    // The orchestrator is wired, in `run_initiator_session`, with that same
    // sink (`ChannelEventSink`-wrapped when a command channel is
    // attached), so this function emits no Complete of its own: a second
    // one would double the event on every success, and on the catch-up path
    // carry stale ResetRequired-era session counters.
    let session = orch.session();
    tracing::info!(
        peer_id,
        ops_rx = session.ops_received,
        ops_tx = session.ops_sent,
        "sync complete"
    );
}

/// End an attempt that is not reported as a failure, as
/// `record_initiator_failure` ends one it does not report: the device row
/// would otherwise keep showing the attempt.
fn end_attempt_quietly(ctx: &SyncSessionContext<'_>, peer_id: &str) {
    ctx.event_sink.on_sync_event(SyncEvent::Progress {
        state: "error".into(),
        remote_device_id: peer_id.to_owned(),
        ops_received: 0,
        ops_sent: 0,
    });
}

/// End a session the user cancelled, at the dial or mid-session.
///
/// A user cancel is NOT a peer failure, so it books nothing: recording it
/// doubled the peer's backoff for something the peer did not do. The terminal
/// state still goes out as a `SyncEvent::Error`, so the session's progress
/// resolves, coded so the UI reads it as idle rather than failed.
fn report_user_cancel(ctx: &SyncSessionContext<'_>, peer_id: &str, reason: impl std::fmt::Display) {
    ctx.event_sink.on_sync_event(SyncEvent::Error {
        message: format!("Sync cancelled: {reason}"),
        remote_device_id: peer_id.to_owned(),
        code: Some(SyncErrorCode::Cancelled),
        peer_is_older: None,
    });
    tracing::info!(peer_id, %reason, "sync session cancelled by user");
}

/// Whether this device dials again after a `Busy` refusal inside a pairing
/// window.
///
/// `Busy` there is glare: both devices dialled at once, each holds its own lock
/// for the other, so each responder refused the other's dial. Nothing else
/// re-dials: the pairing window books no backoff, and the resync round reaches
/// only paired peers. If both sides asked for another round they would collide
/// again, so only the side whose key sorts lower does; the other's lock is free
/// by then and its responder takes the dial.
fn redials_after_glare(local: &iroh::EndpointId, remote: &iroh::EndpointId) -> bool {
    local.as_bytes() < remote.as_bytes()
}

/// Post-session bookkeeping for a session that ended in an error: a user cancel,
/// a refusal received mid-pairing, or a real failure to book against the peer.
async fn record_session_failure(
    ctx: &SyncSessionContext<'_>,
    peer_refs: &[PeerRef],
    peer: &DiscoveredPeer,
    orch: &SyncOrchestrator,
    e: AppError,
) {
    let peer_id = peer.device_id.as_str();
    // A `Busy` refusal came over this dial from the bound key, so the
    // address worked even though the session did not. Uncached, a peer mDNS
    // never shows has no path left for the next attempt. Ahead of every branch
    // below, the pairing window's included, and changing none of them.
    if session_rejection(orch) == Some(Rejection::Busy) {
        cache_peer_address(ctx, peer).await;
    }
    // A cancel is told apart by the live flag, still set here: the owning
    // guard clears it on Drop, after this call, and only once no other owner
    // is live.
    if ctx.cancel.load(Ordering::Acquire) {
        report_user_cancel(ctx, peer_id, &e);
    } else if orch.declined_unproven_admission() {
        // Not a failed sync: this device walked away from a device it does not
        // list. Nothing is booked or reported, and the pairing window stays
        // open for the device it was opened for.
        tracing::info!(
            peer_id,
            "the peer admitted this device on a key it already holds, not by the \
             pairing passphrase; this device does not list it and did not pair with it"
        );
        end_attempt_quietly(ctx, peer_id);
    } else if let Some(rejection) = peer_rejection_during_pairing_window(ctx.pool, orch).await {
        // A refusal received while this device is mid-pairing
        // is the handshake working, not a failed sync — see the helper for
        // the full reasoning. Neither the backoff nor the generic
        // `Sync failed: …` event is right for it.
        //
        // Every rejection but `Busy` has ALREADY reached the UI, verbatim:
        // `session_state_machine`'s `SyncMessage::Error` arm emits a
        // `SyncEvent::Error` carrying the responder's own words, which is
        // the signal `PairingDialog` matches to say "wrong code". What is
        // suppressed here is only this layer's second, generic wrapper
        // around the same event — a wrapper that says "Sync failed" about
        // something that did not fail.
        tracing::info!(
            peer_id,
            ?rejection,
            "peer refused a connection made during a pairing window; not \
             recording it as a sync failure (#3505)"
        );
        // A `Busy` refusal reaches the UI by no other route.
        end_attempt_quietly(ctx, peer_id);
        if rejection == Rejection::Busy
            && peer
                .endpoint_id
                .is_some_and(|remote| redials_after_glare(&ctx.endpoint.id(), &remote))
        {
            ctx.scheduler.notify_change();
        }
    } else {
        // The one refusal that is durable state rather than an
        // event. Checked BEFORE the failure is booked because the two
        // are independent and both correct: the backoff and the log
        // below are about *this attempt*, the row mark is about the
        // relationship, and it must be recorded even on the ticks
        // whose report `record_initiator_failure` suppresses.
        //
        // Guarded on the variant, not on "any rejection": only
        // `Unpaired` means the peer holds no row for us. See
        // `record_peer_unpaired_us`.
        let rejection = session_rejection(orch);
        if rejection == Some(Rejection::Unpaired) {
            record_peer_unpaired_us(ctx.pool, peer_refs, peer_id).await;
        }
        // Books the backoff unconditionally; emits the generic
        // wrapper only on the first failure of a streak while the peer
        // is still pulling from us. See `record_initiator_failure`.
        let (message, report_as) = if snapshot_transfer::is_own_history_fork(&e) {
            (
                OWN_HISTORY_FORK_MESSAGE.to_owned(),
                Some(ReportAs::Code(SyncErrorCode::OwnHistoryFork)),
            )
        } else if snapshot_transfer::is_peer_history_fork(&e) {
            (
                PEER_HISTORY_FORK_MESSAGE.to_owned(),
                Some(ReportAs::Code(SyncErrorCode::PeerHistoryFork)),
            )
        } else {
            (
                session_failure_message(&e),
                session_failure_report(orch, rejection.as_ref(), peer_refs, peer_id),
            )
        };
        record_initiator_failure(
            ctx.scheduler,
            ctx.event_sink,
            peer_refs,
            peer_id,
            message,
            report_as,
        );
        tracing::warn!(peer_id, error = %e, "sync session failed");
    }
}

/// How a failed session is reported, when not as the generic `Sync failed: …`.
///
/// A peer that has synced with us before and ended the session without
/// answering our `HeadExchange` most likely predates the engine-format refusal
/// frame, which is how such a build ends a format mismatch. A same-version
/// peer that quits or loses its network mid-handshake ends it the same way, so
/// the frontend only suggests checking the versions if it repeats.
fn session_failure_report(
    orch: &SyncOrchestrator,
    rejection: Option<&Rejection>,
    peer_refs: &[PeerRef],
    peer_id: &str,
) -> Option<ReportAs> {
    if rejection == Some(&Rejection::Busy) || orch.peer_refused_engine_format() {
        return Some(ReportAs::Nothing);
    }
    let synced_before = peer_refs
        .iter()
        .any(|p| p.peer_id == peer_id && (p.synced_at.is_some() || p.streamed_at.is_some()));
    let unanswered = matches!(orch.session().state, SyncState::ExchangingHeads);
    (synced_before && unanswered).then_some(ReportAs::Code(SyncErrorCode::HandshakeUnanswered))
}

// ---------------------------------------------------------------------------
// try_sync_with_peer — single sync session with backoff
// ---------------------------------------------------------------------------

/// Take the peer's session lock for a dial, or `None` when a session with the
/// peer already holds it.
///
/// A `start_sync` answered "queued" may be waiting on this dial: the session
/// that holds the lock took it after `start_sync` probed it. That press hears
/// now what the probe would have answered, `"in_progress"`.
fn lock_peer_for_dial(
    ctx: &SyncSessionContext<'_>,
    peer_id: &str,
    endpoint_id: iroh::EndpointId,
) -> Option<PeerSyncGuard> {
    let guard = ctx
        .scheduler
        .try_lock_peer(&super::peer_lock_key(endpoint_id));
    if guard.is_none()
        && let Some(channel) = ctx.scheduler.take_channel(peer_id)
    {
        answer_on_channel(channel, ctx.event_sink, peer_id, "in_progress");
    }
    guard
}

/// Attempt to sync with a single discovered peer.
///
/// Respects the scheduler's per-peer backoff and mutual-exclusion
/// lock.  On success the backoff is reset; on failure a failure is recorded
/// which doubles the next retry delay.
///
/// Wrapped in a `sync` span so every log line emitted during the
/// session (including those from nested `run_sync_session`,
/// `SyncOrchestrator::handle_message`, and file-transfer helpers) shares a
/// `sync{peer=ULID}` prefix when the tracing subscriber includes span info.
///
/// # Return value
///
/// Returns `true` iff the cancel flag was observed set when the sync
/// session ended — i.e., the user invoked `cancel_sync` while this peer's
/// session was dialling or running. The sequential daemon-loop branch
/// uses this to **break out of the round** so a "stop this round" cancel
/// is honoured for every peer in the iteration, not just the one that
/// happened to be syncing when the user clicked.
///
/// Early-exit paths (backoff gate, per-peer lock contention, no endpoint
/// id, identity mismatch) return `false`: they never dialled, so
/// cancellation is moot and the daemon's next peer in the round should
/// still be attempted on its own merits. From the dial on the
/// return is the flag's state at the end of the attempt.
///
/// # `mdns_seen_at`
///
/// When mDNS last resolved this peer, taken from the daemon's discovered map
/// (`mdns_last_seen`). `None` means "no announcement on record" — a peer
/// resolved from a stored `peer_refs.last_address` rather than from the network,
/// and every direct caller in the tests.
///
/// It is used for exactly one thing: gating the egress probe on the dial-
/// timeout path, where a peer that is *still announcing itself* while every
/// unicast dial dies is the distinctive shape of a captured LAN. It is a
/// parameter rather than state read off `ctx` because it is per-peer and
/// per-cycle, like `peer` and `peer_refs`, and because a `None` at a call site
/// should read as "this path knows nothing about mDNS" rather than silently
/// meaning it. See `diagnose_dial_timeout`.
///
/// The `_cancel_guard` (a Drop scope guard) clears the flag on
/// Drop — but only when this task dialled and thus *owns* the cancel,
/// and no sibling owner is still live. Early-exit paths
/// return with `owns == false` and deliberately leave the shared flag
/// untouched, so an early-exiting peer can never swallow a user cancel
/// aimed at a still-running sibling. The returned bool is read *before*
/// the guard's Drop fires, so it reflects the live state at session end.
#[tracing::instrument(
    skip_all,
    fields(peer = %peer.device_id),
    name = "sync",
)]
// A sync attempt against one peer — backoff gate, lease, connect,
// session. The device_id is the key correlation field when diagnosing a
// stuck/looping peer; it is a non-sensitive opaque id. `skip_all` keeps the
// `SyncSessionContext` / `PeerRef` slices (which can reference op data) out
// of the span.
#[instrument(
    name = "sync.try_sync_with_peer",
    skip_all,
    fields(peer = %peer.device_id)
)]
pub async fn try_sync_with_peer(
    ctx: &SyncSessionContext<'_>,
    peer: &DiscoveredPeer,
    peer_refs: &[PeerRef],
    mdns_seen_at: Option<tokio::time::Instant>,
) -> bool {
    let peer_id = &peer.device_id;

    // 0. A peer with no name is not a peer.
    //
    // `mdns::discovery_event_to_kind` refuses an empty `device_id` where announcements
    // enter, and this is a second, independent refusal because an announcement is not
    // the only way a `DiscoveredPeer` is built: `build_fallback_peer` synthesises one
    // from a `peer_refs` row, and nothing stops a future caller synthesising another.
    // An empty id carried through a session ends up as the `peer_id` of a row that
    // `list_peer_refs` filters out (`WHERE peer_id != ''`) — present enough to
    // authorize an inbound session at the unpaired-device gate, absent from the device list and
    // from unpair.
    //
    // Placed before the backoff gate, the per-peer lock and the "connecting" event, so
    // nothing is recorded against a name that does not exist; and before
    // `_cancel_guard` exists, so it cannot swallow a sibling's cancel.
    if peer_id.is_empty() {
        tracing::warn!("skipping sync: the discovered peer announced an empty device id");
        return false;
    }

    // Scope guard: clear the shared cancel flag on Drop, but ONLY when this
    // task actually *owns* the cancel — i.e. it committed to a session and is
    // therefore the legitimate consumer of (and resetter for) a user cancel.
    // See [`CancelGuard`] for the full ownership invariant;
    // `owns` is set exactly once, immediately before the dial (step 5). Every
    // early-exit path returns with `owns == false` and therefore leaves the
    // shared flag untouched: a pending user cancel stays set for the sibling /
    // next attempt to observe, and a stale un-set flag stays un-set.
    let mut _cancel_guard = CancelGuard {
        cancel: ctx.cancel,
        scheduler: ctx.scheduler,
        owns: false,
    };

    // 1. Backoff gate
    if !ctx.scheduler.may_retry(peer_id) {
        // No real session ran, cancellation is moot for this peer.
        // Guard.owns is still false, so we leave the shared cancel
        // flag untouched — a user cancel aimed at a sibling survives.
        return false;
    }

    // 2. The peer's key. Under iroh this is what a dial names; addresses are only
    //    candidate paths to an already-named endpoint.
    //
    //    A discovered peer without one cannot be dialled at all, which is why the mDNS
    //    instance name *is* the key and the discovery crate drops a record whose name
    //    does not parse as one: "we discovered a peer" and "we can attempt a session"
    //    have to stay the same statement.
    //
    //    This resolution comes *before* the per-peer lock. It reads a field off an
    //    already-discovered peer — no network, no DB round-trip, nothing that needs the
    //    lock held — and the lock's key is derived from it (step 3). A peer we cannot
    //    dial at all also never takes and releases a peer lock on its way to being
    //    skipped.
    let Some(endpoint_id) = peer.endpoint_id else {
        tracing::warn!(
            peer_id,
            "peer announced no endpoint id, skipping sync (nothing to dial)"
        );
        // No real session ran, cancellation is moot for this peer.
        // Guard.owns is still false → don't clear a sibling's cancel.
        return false;
    };

    // 3. Per-peer mutex (prevents concurrent syncs to the same peer)
    //
    //    Keyed on the endpoint id, not on `peer_id`, because the responder in
    //    `server::handle_incoming_sync` cannot key on a device id it has not been told
    //    yet — see [`peer_lock_key`](super::peer_lock_key). Mutual exclusion is a
    //    property of the two roles agreeing on a spelling, so both derive it there and
    //    nowhere else. `peer_id` remains the key for backoff, events and `peer_refs`;
    //    it is only the lock that moved.
    let Some(_guard) = lock_peer_for_dial(ctx, peer_id, endpoint_id) else {
        // Already syncing with this peer; no real session ran here.
        // Guard.owns is still false → don't clear a sibling's cancel.
        return false;
    };

    // 4. The pinned-identity check.
    //
    //    If we have already bound a key to this peer and the announcement carries a
    //    different one, refuse: the key *is* the identity, so a mismatch is "a
    //    different device using this device's name" — an mDNS TXT record is a claim
    //    like any other.
    //
    //    An unbound peer falls through to `record_session_success`, which binds on
    //    success. That is the path by which every pair migrated before `0107` acquires
    //    a binding, since the migration could not backfill a key.
    let announced_key = endpoint_id.to_string();
    let pinned = peer_refs
        .iter()
        .find(|p| p.peer_id == *peer_id)
        .and_then(|p| p.endpoint_id.clone());
    if refuse_on_identity_mismatch(ctx, peer_refs, peer_id, &announced_key, pinned.as_deref()) {
        return false;
    }

    // 5. Commit to the session. From here this task OWNS the cancel: it
    //    is where a user cancel lands, and so the legitimate resetter of the flag.
    //    From the dial, not from the connection: a cancel while the peer
    //    had not answered was dropped as "no session is active", and the dial then
    //    ran out its budget into a failure toast.
    _cancel_guard.owns = true;
    // Register this session as live so `cancel_sync` actually latches
    // the shared flag (it is a no-op with no live session — see
    // `SyncScheduler::request_cancel`). Declared AFTER `_cancel_guard`, so on
    // exit the activity count drops before the guard reads it.
    let _session_activity = ctx.scheduler.begin_session_activity();

    // The progress channel a `start_sync` left for this peer: an opaque wrapper
    // that keeps the Tauri channel type out of `agaric-sync` (see
    // `SyncScheduler::register_channel`). Taken before "connecting", so the dial
    // shows in the device row, and with it the row's Cancel.
    let mut session_sink = Arc::clone(ctx.event_sink);
    if let Some(wrap_with_channel) = ctx.scheduler.take_channel(peer_id) {
        session_sink = wrap_with_channel(session_sink);
    }
    let ctx = &SyncSessionContext {
        event_sink: &session_sink,
        ..*ctx
    };
    ctx.event_sink.on_sync_event(SyncEvent::Progress {
        state: "connecting".into(),
        remote_device_id: peer_id.clone(),
        ops_received: 0,
        ops_sent: 0,
    });

    let Some((conn, mut send, mut recv)) =
        connect_to_peer(ctx, peer, peer_refs, endpoint_id, mdns_seen_at).await
    else {
        // A dial the user cancelled reports it, as a cancelled session does below.
        return ctx.cancel.load(Ordering::Acquire);
    };

    // 7. Run sync protocol through the orchestrator
    let (orch, outcome) =
        run_initiator_session(ctx, peer_id, peer_refs, &mut send, &mut recv, &conn).await;
    match outcome {
        Ok(()) => {
            record_session_success(ctx, peer, &orch, pinned.as_deref(), &announced_key).await;
        }
        Err(e) => {
            record_session_failure(ctx, peer_refs, peer, &orch, e).await;
        }
    }

    // Capture the cancel flag's live state BEFORE `_cancel_guard`
    // clears it on Drop. The guard is the *first* local declared in this
    // function so it drops *last* (Rust drops locals in reverse declaration
    // order); this read therefore observes the still-set flag. The returned bool
    // tells the daemon-loop caller whether the user cancelled mid-session so it
    // can break out of the current peer round (see `run_resync_round`).
    let was_cancelled = ctx.cancel.load(Ordering::Acquire);

    // The connection is closed by `run_sync_session`, which owns the shutdown wait —
    // the side that spoke last has to hear the peer's close before dropping, or its
    // final frame is discarded. Dropping `conn` here is the backstop for the paths that
    // returned before that (a dial that succeeded and a session that never started).
    drop(conn);

    was_cancelled
}

// ---------------------------------------------------------------------------
// Run_sequential_sync_round — break-on-cancel iteration helper
// ---------------------------------------------------------------------------

/// Iterate over `peer_ids` calling `sync_fn` for each one in order,
/// stopping early if any call returns `true` (cancel was observed).
///
/// Extracted from Branch C of `daemon_loop` so that tests can drive
/// the break-on-cancel logic through this function rather than replicating
/// the loop inline. Returns `true` if the round was cancelled early, `false`
/// if all peers were visited without cancellation.
///
/// The callback receives each peer ID as an owned `String` so that the
/// returned future may freely borrow from or move into the closure's
/// captured environment without triggering higher-ranked trait bound
/// (HRTB) lifetime conflicts.
pub async fn run_sequential_sync_round<F, Fut>(peer_ids: &[String], mut sync_fn: F) -> bool
where
    F: FnMut(String) -> Fut,
    Fut: std::future::Future<Output = bool>,
{
    for pid in peer_ids {
        if sync_fn(pid.clone()).await {
            return true;
        }
    }
    false
}

// ---------------------------------------------------------------------------
// run_sync_session's two post-loop phases
// ---------------------------------------------------------------------------

/// Snapshot-driven catch-up (post-ResetRequired).
///
/// When the responder signalled `ResetRequired`, its op log has
/// compacted past our advertised heads so we cannot resume via
/// delta replay. Ask the responder for a snapshot covering its
/// current state; if one is offered (and within the local size
/// cap), receive + apply it, advance `peer_refs` to the snapshot's
/// `up_to_hash`, and return `Ok(())` so the caller records the
/// session as successful. The next scheduled sync picks up any
/// post-snapshot deltas via a normal `HeadExchange`.
// As `run_sync_session`, which hands it its own arguments.
#[allow(clippy::too_many_arguments)]
async fn run_snapshot_catchup(
    orch: &mut SyncOrchestrator,
    send: &mut SendStream,
    recv: &mut RecvStream,
    conn: &Connection,
    cancel: &AtomicBool,
    pool: &SqlitePool,
    materializer: &Arc<dyn ApplyHost>,
    event_sink: &Arc<dyn SyncEventSink>,
) -> Result<(), AppError> {
    // Pass the orchestrator's daemon-provided `expected_remote_id` so the
    // catch-up can fall back to it when the session id is empty
    // (HeadExchange carried only our own heads).
    let expected_remote_id = orch.expected_remote_id().map(str::to_owned);
    let remote_device_id = orch.session().remote_device_id.clone();
    // Thread the session's engine state (override-aware in tests,
    // process-global in production) plus our own device id into the
    // catch-up so the Loro merge runs against the live registry under
    // our own device id.
    let local_device_id = orch.session().local_device_id.clone();
    let loro_state = orch.loro_state();
    let engine_reload = Some(snapshot_transfer::EngineReloadCtx {
        registry: &loro_state.registry,
        device_id: &local_device_id,
        inbound: orch.take_inbound_sync(),
        paired_peer: orch.peer_paired_at_start(),
    });
    match snapshot_transfer::try_receive_snapshot_catchup(
        recv,
        cancel,
        pool,
        materializer.as_ref(),
        event_sink,
        &remote_device_id,
        expected_remote_id.as_deref(),
        engine_reload,
    )
    .await
    {
        Ok(()) => {
            tracing::info!("snapshot-driven catch-up complete");
            // The offering side writes last on the Loro catch-up (it ends with
            // `LoroSync { is_last: true }` and we answer nothing), so it is a
            // round trip ahead of us and nothing of ours is left in flight.
            if let Err(e) = finish_session(false, send, conn, SessionLimits::default()).await {
                tracing::debug!(error = %e, "failed to close after snapshot catch-up");
            }
            Ok(())
        }
        Err(e) => {
            // The catch-up sub-flow had its own error handling
            // (decode/apply failure, unexpected message). Surface the
            // error here so the scheduler records the failure and backs
            // off instead of re-selecting the peer every 30 s while the
            // UI says "complete".
            if let Err(close_err) =
                finish_session(false, send, conn, SessionLimits::default()).await
            {
                tracing::debug!(error = %close_err, "failed to close after a failed catch-up");
            }
            Err(e)
        }
    }
}

/// The file transfer phase.
///
/// After the op-sync completes, transfer missing attachment files.
/// The initiator requests first, then responds to the responder's request.
///
/// Thread the same `cancel` flag through so a multi-gigabyte
/// attachment transfer can be aborted between files when the user
/// hits "cancel sync" (otherwise `run_sync_session`'s cancel check is dead
/// code once we reach this phase).
///
/// Returns `true` when the phase ran to the point of sending, which is what makes
/// the initiator the side that spoke last.
async fn run_initiator_file_transfer(
    orch: &SyncOrchestrator,
    send: &mut SendStream,
    recv: &mut RecvStream,
    pool: &SqlitePool,
    materializer: &Arc<dyn ApplyHost>,
    cancel: &AtomicBool,
    event_sink: &Arc<dyn SyncEventSink>,
) -> bool {
    let mut spoke_last = false;
    if orch.is_succeeded() {
        // The attachment root comes from the app-side host, with the
        // DB-path derivation only as a fallback — so files received here land
        // in the same tree the app's attachment GC reconciles.
        match crate::sync_files::attachment_root(materializer.as_ref(), pool).await {
            Ok(app_data_dir) => {
                // Wire the active sync's event sink into
                // file transfer so per-frame progress lands on the same
                // `Channel<SyncProgressUpdate>` that streamed op-sync
                // transitions. `expected_remote_id` is the device id we
                // told the orchestrator at session start; the session's
                // `remote_device_id` is the same value once HeadExchange
                // populates it.
                let remote_device_id = orch.expected_remote_id().unwrap_or("").to_string();
                let progress = crate::sync_files::FileTransferProgress {
                    event_sink,
                    remote_device_id: &remote_device_id,
                };
                match crate::sync_files::run_file_transfer_initiator(
                    send,
                    recv,
                    pool,
                    &app_data_dir,
                    cancel,
                    Some(&progress),
                )
                .await
                {
                    Ok(stats) => {
                        if stats.files_received > 0 || stats.files_sent > 0 {
                            tracing::info!(
                                files_rx = stats.files_received,
                                files_tx = stats.files_sent,
                                "initiator file transfer complete"
                            );
                        }
                    }
                    Err(e) => {
                        // File transfer failure should not abort the sync
                        tracing::warn!(error = %e, "initiator file transfer failed (non-fatal)");
                    }
                }
                // The initiator's second file-transfer phase ends by *sending*
                // `FileTransferComplete` (`receive_request_and_send_files`), so it is a
                // round trip ahead of the responder's read whether the phase succeeded
                // or failed part-way. The responder's mirror image ends by receiving
                // one, which is why `server.rs` sets this the other way.
                spoke_last = true;
            }
            _ => {
                tracing::warn!("could not determine app_data_dir, skipping file transfer");
            }
        }
    }
    spoke_last
}

// ---------------------------------------------------------------------------
// run_sync_session — message exchange loop
// ---------------------------------------------------------------------------

/// Drive a complete initiator-side sync session over an established
/// connection.
///
/// 1. The orchestrator generates the initial `HeadExchange` message.
/// 2. Messages are exchanged until the orchestrator reaches a terminal state.
/// 3. Returns `Ok(())` on `SyncState::Complete`, or `Err` on failure /
///    timeout.
///
/// If the main loop exits with `state == ResetRequired` (the
/// responder signalled that its op log has compacted past our heads),
/// attempt a snapshot-driven catch-up via
/// [`snapshot_transfer::try_receive_snapshot_catchup`]. On success the
/// initiator's state matches the snapshot and `peer_refs` is advanced
/// to its `up_to_hash`; the next scheduled sync picks up post-snapshot
/// deltas via a normal `HeadExchange`. On failure (no offer arrives,
/// offer over size cap, decode/apply failure) the sync returns `Err`
/// so the caller records the failure and backs off.
// The message-exchange session loop — the path to instrument for a
// hung handshake or a session that never reaches a terminal state. `err`
// records the terminating error at info: `record_session_failure` tells a
// cancel or a pairing handshake from a failure and logs the failure at WARN;
// `skip_all` because the orchestrator + connection carry sync payloads
// (op/note content).
#[instrument(name = "sync.run_session", skip_all, err(level = "info"))]
// Splitting the bi-stream into its two halves is what pushed this past the 7-argument
// lint, and bundling them back into a struct would undo exactly the thing that makes the
// borrows work: `&mut side.send` and `&mut side.recv` are disjoint *field* borrows, which
// a wrapper with two accessors could not hand out simultaneously.
#[allow(clippy::too_many_arguments)]
pub async fn run_sync_session(
    orch: &mut SyncOrchestrator,
    send: &mut SendStream,
    recv: &mut RecvStream,
    conn: &Connection,
    cancel: &AtomicBool,
    pool: &SqlitePool,
    materializer: &Arc<dyn ApplyHost>,
    event_sink: &Arc<dyn SyncEventSink>,
) -> Result<(), AppError> {
    // Initiator sends first message
    //
    // One driver, both roles. The loop this replaces was written twice — here and in
    // `server.rs` — and the only thing the two shared was the dispatch guard, whose own
    // doc called itself "the ONE guard shared by all three dispatch sites": an admission
    // that they had already drifted far enough to need a named remedy.
    //
    // `run_session` returns `Ok(SessionEnd { state: Failed(..) })` where this loop
    // returned `Err`, because a peer-reported failure is a completed session rather than
    // a transport error. Written out rather than `?`-ed for exactly that reason: a
    // cutover call site that wrote `run_session(..).await?` would book a failed sync as
    // a clean one, and the `?` would look right.
    let end = match run_session(
        Role::Initiator,
        orch,
        send,
        recv,
        Some(cancel),
        SessionLimits::default(),
    )
    .await
    {
        Ok(end) => end,
        Err(e) => {
            // Every failure path out of `run_session` leaves the connection open and
            // `send` unfinished, which hands it to QUIC's idle timeout. Close it here so
            // the peer's responder permit and per-peer lock come back promptly.
            if let Err(close_err) =
                finish_session(false, send, conn, SessionLimits::default()).await
            {
                tracing::debug!(error = %close_err, "failed to close a failed sync session");
            }
            return Err(e);
        }
    };
    if let SyncState::Failed(ref reason) = end.state {
        if let Err(e) = finish_session(false, send, conn, SessionLimits::default()).await {
            tracing::debug!(error = %e, "failed to close a failed sync session");
        }
        return Err(AppError::InvalidOperation(format!(
            "sync ended in terminal state: {reason:?}"
        )));
    }

    // Who owes the shutdown wait, tracked across the two post-loop phases.
    //
    // Keyed on who spoke last, never on the role — the protocol says `SyncComplete` is
    // "sent once by the puller … in the normal flow that is the initiator; in the
    // empty-registry short-circuit the responder sends it directly because it had
    // nothing to stream", so both sides are the terminal sender in some sessions. The
    // phases below move the answer, which is why it is a variable rather than a field
    // read at the end.
    let mut spoke_last = end.spoke_last;

    if matches!(orch.session().state, SyncState::ResetRequired) {
        return run_snapshot_catchup(
            orch,
            send,
            recv,
            conn,
            cancel,
            pool,
            materializer,
            event_sink,
        )
        .await;
    }

    if run_initiator_file_transfer(orch, send, recv, pool, materializer, cancel, event_sink).await {
        spoke_last = true;
    }

    match finish_session(spoke_last, send, conn, SessionLimits::default()).await {
        Ok(shutdown) => tracing::debug!(?shutdown, "initiator connection shut down"),
        Err(e) => tracing::debug!(error = %e, "failed to close initiator connection"),
    }

    Ok(())
}

// ===========================================================================
// Tests
// ===========================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sync_events::RecordingEventSink;

    /// When mDNS init returns `Err`, a `SyncEvent::MdnsDisabled`
    /// must be emitted so the frontend can surface the reason to the user.
    #[test]
    fn handle_mdns_init_result_emits_event_on_err() {
        let typed = Arc::new(RecordingEventSink::new());
        let sink: Arc<dyn SyncEventSink> = typed.clone();
        let simulated_err: Result<MdnsAddressLookup, AppError> = Err(AppError::InvalidOperation(
            "simulated multicast blocked".into(),
        ));

        let result = handle_mdns_init_result(simulated_err, &sink);
        assert!(
            result.is_none(),
            "helper must return None when mDNS init fails"
        );

        let events = typed.events();
        assert_eq!(
            events.len(),
            1,
            "exactly one SyncEvent must be emitted on mDNS init failure"
        );
        match &events[0] {
            SyncEvent::MdnsDisabled { reason } => {
                assert!(
                    reason.contains("simulated multicast blocked"),
                    "reason must include the underlying error string, got {reason:?}"
                );
            }
            other => panic!("expected MdnsDisabled, got {other:?}"),
        }
    }

    /// Different `AppError` variants surface different strings in the event
    /// — use an IO-shaped error to guard against the reason being
    /// accidentally truncated to a single variant name.
    #[test]
    fn handle_mdns_init_result_event_reason_captures_error_details() {
        let typed = Arc::new(RecordingEventSink::new());
        let sink: Arc<dyn SyncEventSink> = typed.clone();
        let simulated_err: Result<MdnsAddressLookup, AppError> =
            Err(AppError::Io(std::io::Error::new(
                std::io::ErrorKind::PermissionDenied,
                "raw socket blocked by sandbox",
            )));

        let _ = handle_mdns_init_result(simulated_err, &sink);
        let events = typed.events();
        assert_eq!(events.len(), 1);
        match &events[0] {
            SyncEvent::MdnsDisabled { reason } => {
                assert!(
                    reason.contains("raw socket blocked"),
                    "reason must include underlying io message, got {reason:?}"
                );
            }
            other => panic!("expected MdnsDisabled, got {other:?}"),
        }
    }

    /// The production cadence gate (`maybe_gc_peer_locks`, the exact
    /// function the daemon resync tick calls) must NOT sweep before
    /// `RESYNC_TICKS_PER_GC` ticks, and MUST sweep the idle peer lock once
    /// the threshold is reached. This proves GC actually runs in the
    /// production path on the coarse cadence, not just in isolation.
    #[test]
    fn maybe_gc_peer_locks_sweeps_on_cadence() {
        let scheduler = SyncScheduler::new();

        // Seed one idle entry the way production does: take and immediately
        // drop a per-peer guard so the Arc strong-count falls back to 1.
        drop(scheduler.try_lock_peer("peer-a"));
        assert_eq!(
            scheduler.peer_locks_len(),
            1,
            "try_lock_peer must leave one (now-idle) entry behind"
        );

        let mut ticks_since_gc: u64 = 0;

        // Below the threshold: every tick advances the counter but no sweep.
        for _ in 0..(RESYNC_TICKS_PER_GC - 1) {
            maybe_gc_peer_locks(&scheduler, &mut ticks_since_gc);
        }
        assert_eq!(
            scheduler.peer_locks_len(),
            1,
            "no GC should run before RESYNC_TICKS_PER_GC ticks"
        );
        assert_eq!(ticks_since_gc, RESYNC_TICKS_PER_GC - 1);

        // The threshold tick sweeps the idle entry and resets the counter.
        maybe_gc_peer_locks(&scheduler, &mut ticks_since_gc);
        assert_eq!(
            scheduler.peer_locks_len(),
            0,
            "GC must prune the idle peer lock on the cadence tick"
        );
        assert_eq!(ticks_since_gc, 0, "counter resets after a sweep");
    }

    /// A live `PeerSyncGuard` must survive the cadence sweep — GC only
    /// reclaims idle entries, so an in-progress sync is never disturbed.
    #[test]
    fn maybe_gc_peer_locks_keeps_held_entry() {
        let scheduler = SyncScheduler::new();
        let _held = scheduler.try_lock_peer("peer-busy");
        assert_eq!(scheduler.peer_locks_len(), 1);

        let mut ticks_since_gc: u64 = RESYNC_TICKS_PER_GC - 1;
        maybe_gc_peer_locks(&scheduler, &mut ticks_since_gc); // triggers a sweep
        assert_eq!(
            scheduler.peer_locks_len(),
            1,
            "a held peer lock must NOT be reclaimed by GC"
        );
        assert_eq!(ticks_since_gc, 0);
    }

    // ── handle_internet_facing_bind ──────────────────────────────────
    //
    // The pair below is the whole contract: fires on a globally-routable bind, silent
    // on an ordinary one. Pinning only the first would pass a helper that emitted
    // unconditionally — which is the failure that matters here, because a banner every
    // user sees on every boot is a banner every user learns to ignore.
    //
    // Both drive `lan_interface::decide` rather than hand-building a `BindDecision`, so
    // the fixture cannot claim an `internet_facing` value the real policy would not
    // produce for that address.

    /// Build a candidate the way `host_candidates` would for an up, non-p2p NIC.
    /// (`LanInterface::new` is private to `lan_interface`'s own test module.)
    fn iface(
        name: &str,
        ip: &str,
        prefix_len: u8,
    ) -> crate::sync_daemon::lan_interface::LanInterface {
        crate::sync_daemon::lan_interface::LanInterface {
            name: name.to_owned(),
            ip: ip.parse().expect("test literal is a valid IPv4 address"),
            prefix_len,
            // The contiguous mask that prefix names — what `getifaddrs(3)` reports for
            // an ordinary NIC, and what `prefix_len` is derived from there.
            netmask: crate::sync_daemon::lan_interface::netmask_for_prefix(prefix_len),
            is_up: true,
            is_p2p: false,
        }
    }

    /// A globally-routable bind must reach the user, carrying the address it bound and
    /// the port the OS actually handed out.
    ///
    /// The port matters as much as the address: the bind requests port 0, so anything
    /// that forwarded the *requested* port would emit `0` and tell the user nothing
    /// about what is listening.
    #[test]
    fn handle_internet_facing_bind_emits_the_bound_address_and_port() {
        let typed = Arc::new(RecordingEventSink::new());
        let sink: Arc<dyn SyncEventSink> = typed.clone();
        // A home LAN numbered out of real public space: the bind must accept it,
        // and the event must say so.
        let decision = crate::sync_daemon::lan_interface::decide(
            vec![iface("wlp2s0", "192.160.160.80", 24)],
            None,
        );
        assert!(
            decision.internet_facing,
            "precondition: the policy must flag 192.160.160.80 as globally routable, \
             or this test asserts nothing about the emitting branch"
        );

        handle_internet_facing_bind(&decision, 54321, &sink);

        let events = typed.events();
        assert_eq!(
            events.len(),
            1,
            "exactly one SyncEvent must reach the frontend for an internet-facing bind"
        );
        match &events[0] {
            SyncEvent::InternetFacingBind { address, port } => {
                assert_eq!(
                    address, "192.160.160.80",
                    "the event must name the address the endpoint actually bound"
                );
                assert_eq!(
                    *port, 54321,
                    "…and the port the endpoint actually got, not the 0 the bind asked for"
                );
            }
            other => panic!("expected InternetFacingBind, got {other:?}"),
        }
    }

    /// An ordinary RFC 1918 LAN — the overwhelmingly common case — must stay silent.
    ///
    /// This is the half of the pair that a helper emitting unconditionally would fail,
    /// and the reason the banner is worth showing at all: it means something because it
    /// is not always there.
    #[test]
    fn handle_internet_facing_bind_is_silent_on_an_ordinary_private_lan() {
        let typed = Arc::new(RecordingEventSink::new());
        let sink: Arc<dyn SyncEventSink> = typed.clone();
        let decision = crate::sync_daemon::lan_interface::decide(
            vec![iface("wlan0", "192.168.1.50", 24)],
            None,
        );
        assert!(
            !decision.internet_facing,
            "precondition: 192.168.0.0/16 is RFC 1918 and is not reachable off-LAN"
        );

        handle_internet_facing_bind(&decision, 54321, &sink);

        assert!(
            typed.events().is_empty(),
            "a private-LAN bind must emit nothing; a warning shown to every user on \
             every boot is a warning every user stops reading, got {:?}",
            typed.events()
        );
    }

    /// `lan_bind_target` is the delegation to the bind policy, and nothing else.
    ///
    /// The policy itself is pinned by `lan_interface`'s fixture table. What that table
    /// cannot say is that *this* function consults it: replacing the whole body with
    /// `(127.0.0.1:0, MIN_IPV4_PREFIX_LEN, None)` — the loopback fallback,
    /// with the LAN selection deleted — would compile and leave the rest of the suite
    /// green, on a machine whose sync would then never be reachable by any peer.
    /// This is the only assertion in the crate that touches
    /// `session_supervisor`'s half of the change.
    ///
    /// Asserted as equality with the policy's own answer rather than against a literal
    /// address, because which interface this machine should pick is the policy's
    /// business, not this test's — and a literal would pin the machine instead of the
    /// wiring. `select_bind_target` reads the host, so the equality is exact only while
    /// the interface list is stable across the two calls; a link flapping mid-test would
    /// be the one way this goes red without a code change.
    ///
    /// On a host with no usable LAN interface at all the policy itself answers with the
    /// loopback fallback, so the mutation above becomes *equivalent* there and this test
    /// is green for both. It is red on any machine that has a LAN — including this one
    /// and the reporter's.
    #[test]
    fn lan_bind_target_returns_the_bind_policy_decision_not_a_fallback() {
        let decision = super::super::lan_interface::select_bind_target();
        let got = lan_bind_target();
        let (bind_addr, prefix_len, lan_ip) = (got.bind, got.prefix_len, got.lan_ip);

        assert_eq!(
            (bind_addr, prefix_len, lan_ip),
            (decision.bind, decision.prefix_len, decision.lan_ip),
            "the daemon must bind and announce what `lan_interface::decide` selected; \
             anything else silently reintroduces #3853. Passed over: {}",
            decision.passed_over()
        );

        // …and the announced address is by construction the bound one, which is
        // what the mDNS record carries.
        match lan_ip {
            Some(ip) => assert_eq!(
                bind_addr.ip(),
                std::net::IpAddr::V4(ip),
                "the address handed to the mDNS announce must be the address bound"
            ),
            None => assert!(
                bind_addr.ip().is_loopback(),
                "no LAN address means the loopback fallback, nothing else; got {bind_addr}"
            ),
        }
    }

    // ======================================================================
    // Reporting failures against a responder-only device
    // ======================================================================

    const RESPONDER_ONLY_PEER: &str = "peer-4120";

    /// A responder-only peer's row: `endpoint_id` bound,
    /// `synced_at` still NULL because we have never once pulled this peer, and
    /// `streamed_at` moving because the peer pulls from *us* every window.
    fn responder_only_ref(streamed_at: Option<i64>) -> PeerRef {
        PeerRef {
            peer_id: RESPONDER_ONLY_PEER.to_string(),
            last_hash: None,
            last_sent_hash: None,
            synced_at: None,
            streamed_at,
            reset_count: 0,
            last_reset_at: None,
            cert_hash: None,
            device_name: Some("Pixel 8".into()),
            remote_device_name: None,
            last_address: None,
            endpoint_id: Some("c".repeat(64)),
            unpaired_by_peer_at_ms: None,
        }
    }

    fn error_messages(sink: &RecordingEventSink) -> Vec<String> {
        sink.events()
            .into_iter()
            .filter_map(|e| match e {
                SyncEvent::Error { message, .. } => Some(message),
                _ => None,
            })
            .collect()
    }

    /// `record_initiator_failure` must hand the scheduler the
    /// MEMBERSHIP answer, so a real peer's retry hint outlives an unpaired
    /// announcer flood.
    ///
    /// The peer here is the migrated pre-iroh pair — present in `peer_refs`,
    /// `endpoint_id IS NULL` because migration 0107 backfilled nothing and
    /// this pair has not completed an iroh session since. It is failing, which
    /// is the only reason it holds a backoff entry at all. Classifying by
    /// `endpoint_id.is_some()` would make it the FIRST eviction victim — the
    /// peer the policy exists to protect — so this test reddens both on a
    /// missing `membership` argument and on the wrong predicate.
    ///
    /// The flood goes through `SyncScheduler::record_failure`, the
    /// membership-blind entry point, which books every announcer as
    /// `PeerMembership::Unknown` — exactly what an mDNS announcer is.
    ///
    /// # Why the map is pre-loaded with SATURATED announcers
    ///
    /// This module cannot reach the scheduler's private map to pin a stamp, so
    /// the ladder does it instead. Booking the pre-load announcers six times
    /// each walks them to the `MAX_BACKOFF` rung (~60s out) while the migrated
    /// peer sits on its first-failure rung (~2s out), which makes it the
    /// unambiguous `min(next_retry_at)` — a ~58s margin, where "booked first"
    /// alone would only be a few microseconds against a ±10 % jitter of ±0.2s
    /// and the falsification would come out FLAKY rather than RED.
    #[test]
    fn a_migrated_unbound_peer_survives_an_announcer_flood_4385() {
        const MIGRATED_PEER: &str = "peer-4385-migrated";
        // One below the documented `MAX_BACKOFF_PEERS` cap of 64 (the const is
        // private to `sync_scheduler`), so the migrated peer's own booking is
        // what brings the map exactly TO the cap and the flood below is what
        // makes it bind.
        const PRELOAD: usize = 63;
        // Rungs to climb: 2, 4, 8, 16, 32, 60s.
        const SATURATE: usize = 6;
        // 4x the cap in fresh ids, each one an eviction.
        const FLOOD: usize = 256;

        let typed = Arc::new(RecordingEventSink::new());
        let sink: Arc<dyn SyncEventSink> = typed.clone();
        let scheduler = SyncScheduler::new();
        let refs = vec![PeerRef {
            peer_id: MIGRATED_PEER.to_string(),
            last_hash: None,
            last_sent_hash: None,
            synced_at: None,
            streamed_at: None,
            reset_count: 0,
            last_reset_at: None,
            cert_hash: None,
            device_name: Some("Old laptop".into()),
            remote_device_name: None,
            last_address: None,
            // The load-bearing field: paired, but not bound.
            endpoint_id: None,
            unpaired_by_peer_at_ms: None,
        }];

        // Fill the map to one below the cap with announcers saturated at the
        // 60s rung, so the migrated peer's 2s rung is the strict minimum.
        for i in 0..PRELOAD {
            for _ in 0..SATURATE {
                scheduler.record_failure(&format!("resident-announcer-{i:04}"));
            }
        }
        assert_eq!(
            scheduler.failure_count("resident-announcer-0000"),
            u32::try_from(SATURATE).expect("SATURATE is a small literal"),
            "precondition: every resident climbed the whole ladder to the \
             MAX_BACKOFF rung — if they sat on the bottom rung instead, the \
             migrated peer would not be the strict minimum and this test would \
             stop being able to redden"
        );

        record_initiator_failure(
            &scheduler,
            &sink,
            &refs,
            MIGRATED_PEER,
            "Connection failed: peer did not answer within 10s".into(),
            None,
        );
        assert_eq!(
            scheduler.failure_count(MIGRATED_PEER),
            1,
            "precondition: the failure was booked, so the peer holds a hint, \
             and it is on the bottom rung — the position #4385 says makes it \
             evictable as fast as it is re-created"
        );

        for i in 0..FLOOD {
            scheduler.record_failure(&format!("lan-announcer-{i:04}"));
        }

        // Counted by CLASS, not by naming one victim: which announcer goes is
        // decided by the ±10 % jitter inside the unknown class, so
        // `lan-announcer-0000` specifically is not guaranteed to be the one
        // and asserting on it would make this precondition flaky. Exactly one
        // flood id can be resident, in EITHER policy: every flood id enters on
        // the bottom rung, so the next arrival displaces it.
        assert_eq!(
            scheduler
                .failure_counts()
                .iter()
                .filter(|(id, _)| id.starts_with("lan-announcer-"))
                .count(),
            1,
            "precondition: {FLOOD} flood ids were booked and the cap must \
             actually have BOUND, leaving exactly one resident — otherwise the \
             survival below says nothing about eviction order"
        );
        assert_eq!(
            scheduler.failure_count(MIGRATED_PEER),
            1,
            "#4385: a `peer_refs` member — bound or not — must keep its \
             accumulated retry hint through an unpaired announcer flood"
        );
    }

    /// A responder-only device that dials and fails must not re-raise the red
    /// toast on every cycle, forever.
    ///
    /// The first failure is news and must land. The second, third and
    /// hundredth say the same thing about the same unchanged condition — while
    /// the peer's own inbound sessions keep stamping `streamed_at`, i.e. while
    /// the pair is visibly exchanging data. Only the repeat is suppressed, and
    /// the backoff is booked either way.
    #[test]
    fn a_repeat_pull_failure_against_a_peer_still_pulling_from_us_is_reported_once_4120() {
        let typed = Arc::new(RecordingEventSink::new());
        let sink: Arc<dyn SyncEventSink> = typed.clone();
        let scheduler = SyncScheduler::new();
        let refs = vec![responder_only_ref(Some(agaric_store::db::now_ms()))];

        record_initiator_failure(
            &scheduler,
            &sink,
            &refs,
            RESPONDER_ONLY_PEER,
            "Connection failed: peer did not answer within 10s".into(),
            None,
        );
        assert_eq!(
            error_messages(&typed).len(),
            1,
            "the FIRST failure of a streak is news and must always reach the user, \
             got {:?}",
            typed.events()
        );

        for _ in 0..5 {
            record_initiator_failure(
                &scheduler,
                &sink,
                &refs,
                RESPONDER_ONLY_PEER,
                "Connection failed: peer did not answer within 10s".into(),
                None,
            );
        }

        assert_eq!(
            error_messages(&typed).len(),
            1,
            "#4120: five more cycles of the SAME unchanged condition, against a peer \
             that is still pulling from us every window, must not re-raise the toast; \
             got {:?}",
            typed.events()
        );
        assert_eq!(
            scheduler.failure_count(RESPONDER_ONLY_PEER),
            6,
            "…and every one of them must still be booked as a failure: the backoff is \
             what paces the retry, and suppressing it would turn a 60 s cadence back \
             into a hot loop"
        );
    }

    /// `reply_sync_complete`'s empty-stream short-circuit stamps
    /// `streamed_at` even on the degraded branch — the freshness gate
    /// refused *every* registered space, so nothing was actually shipped —
    /// which widens `still_serving_this_peer` to cover a peer we are
    /// currently declining to serve. That is only safe because suppression
    /// requires `already_reported && still_serving`, never `still_serving`
    /// alone: this pins that the FIRST report against such a peer still
    /// lands unconditionally, same as any other peer. Only a *repeat* of the
    /// identical message would be withheld (covered by the `_4120` test
    /// above); nothing here should ever have to change if that widening's
    /// reasoning holds.
    #[test]
    fn first_report_lands_for_a_peer_we_are_declining_to_serve_4096() {
        let typed = Arc::new(RecordingEventSink::new());
        let sink: Arc<dyn SyncEventSink> = typed.clone();
        let scheduler = SyncScheduler::new();
        // Stands in for the row `reply_sync_complete`'s degraded branch
        // produces: `streamed_at` freshly stamped, `synced_at` still NULL —
        // a peer we have never pulled and are, this round, refusing to
        // export anything to.
        let refs = vec![responder_only_ref(Some(agaric_store::db::now_ms()))];

        record_initiator_failure(
            &scheduler,
            &sink,
            &refs,
            RESPONDER_ONLY_PEER,
            "Sync failed: connection lost".into(),
            None,
        );

        assert_eq!(
            error_messages(&typed).len(),
            1,
            "the first failure report against a peer we are declining to serve must \
             still reach the user — suppression is keyed on already_reported, not on \
             still_serving alone; got {:?}",
            typed.events()
        );
    }

    /// A peer with no recent `streamed_at` is not exchanging with us in EITHER
    /// direction. That is a total sync outage for that device, and the user is
    /// told — **once**.
    ///
    /// `still_serving` is false the moment a peer goes away and never becomes
    /// true again, so gating on `already_reported && still_serving` alone would
    /// toast the same unchanged sentence once per resync interval for as long
    /// as the app ran. The outage is real and durable, so it belongs on the
    /// durable surfaces (the peer row, the status dot); the toast's job is to say it once.
    ///
    /// Pinned with two shapes, because the two ways to get the predicate wrong
    /// fail differently: `None` is the never-streamed peer (a fresh pair that
    /// has never worked), and a stale `Some` is the peer that streamed once
    /// and went dark — a "has it ever streamed?" check would pass the second.
    #[test]
    fn a_repeat_pull_failure_against_a_dark_peer_is_reported_exactly_once_4305() {
        for (label, streamed_at) in [
            ("never streamed to us at all", None),
            (
                "streamed to us an hour ago, then went dark",
                Some(agaric_store::db::now_ms() - 3_600_000),
            ),
        ] {
            let typed = Arc::new(RecordingEventSink::new());
            let sink: Arc<dyn SyncEventSink> = typed.clone();
            let scheduler = SyncScheduler::new();
            let refs = vec![responder_only_ref(streamed_at)];

            for _ in 0..3 {
                record_initiator_failure(
                    &scheduler,
                    &sink,
                    &refs,
                    RESPONDER_ONLY_PEER,
                    "Sync failed: connection lost".into(),
                    None,
                );
            }

            assert_eq!(
                error_messages(&typed).len(),
                1,
                "#4305: the outage against a peer that is not pulling from us either \
                 ({label}) is news the first time and unchanged every time after. Got \
                 {:?}",
                typed.events()
            );
            assert_eq!(
                scheduler.failure_count(RESPONDER_ONLY_PEER),
                3,
                "…and quieting the toast must not quieten the scheduler: every cycle \
                 is still booked, so the retry pacing is untouched"
            );
        }
    }

    /// A peer that is not in `peer_refs` at all cannot be shown to be pulling
    /// from us, so it is classified dark — the conservative direction, and the
    /// one a `find(...).map_or(true, …)` slip would invert.
    ///
    /// The classification is not directly observable from a single
    /// report (every first report lands either way), so it is observed through
    /// the suppression key instead: report against the unknown peer, then
    /// report the SAME text against the same peer now present and freshly
    /// streamed. A second report proves the first was classified dark. If the
    /// lookup had read the wrong row, the first would have been classified
    /// still-serving and the second would be swallowed as a repeat — which is
    /// exactly the slip this test exists to catch, now caught by silence rather
    /// than by a count.
    #[test]
    fn a_pull_failure_against_an_unknown_peer_is_classified_dark_4305() {
        let typed = Arc::new(RecordingEventSink::new());
        let sink: Arc<dyn SyncEventSink> = typed.clone();
        let scheduler = SyncScheduler::new();
        // A row for a DIFFERENT peer, freshly streamed — the wrong-peer lookup
        // this guards against would read it and classify ours as serving.
        let mut other = responder_only_ref(Some(agaric_store::db::now_ms()));
        other.peer_id = "some-other-peer".into();

        for _ in 0..3 {
            record_initiator_failure(
                &scheduler,
                &sink,
                &[other.clone()],
                RESPONDER_ONLY_PEER,
                "Sync failed: connection lost".into(),
                None,
            );
        }
        assert_eq!(
            error_messages(&typed).len(),
            1,
            "three identical failures against one unchanged peer are one report; got {:?}",
            typed.events()
        );

        // Now the peer IS in the slice, freshly streamed. If the three calls
        // above were (correctly) keyed dark, this is a different key and lands.
        record_initiator_failure(
            &scheduler,
            &sink,
            &[responder_only_ref(Some(agaric_store::db::now_ms()))],
            RESPONDER_ONLY_PEER,
            "Sync failed: connection lost".into(),
            None,
        );
        assert_eq!(
            error_messages(&typed).len(),
            2,
            "the freshness check must read THIS peer's row: an absent row is dark, so \
             the same text against a demonstrably-serving row is a different fact and \
             must surface. Got {:?}",
            typed.events()
        );
    }

    /// The streak is the scheduler's own failure count, so it resets exactly
    /// where the situation changed — a successful pull, or a pairing act.
    /// The next failure after either is news again.
    #[test]
    fn a_pull_failure_after_the_streak_resets_is_reported_again_4120() {
        let typed = Arc::new(RecordingEventSink::new());
        let sink: Arc<dyn SyncEventSink> = typed.clone();
        let scheduler = SyncScheduler::new();
        let refs = vec![responder_only_ref(Some(agaric_store::db::now_ms()))];
        let fail = |sched: &SyncScheduler, sink: &Arc<dyn SyncEventSink>| {
            record_initiator_failure(
                sched,
                sink,
                &refs,
                RESPONDER_ONLY_PEER,
                "Sync failed: connection lost".into(),
                None,
            );
        };

        fail(&scheduler, &sink); // reported (1)
        fail(&scheduler, &sink); // suppressed
        scheduler.clear_peer_backoff(RESPONDER_ONLY_PEER);
        fail(&scheduler, &sink); // reported again (2)
        fail(&scheduler, &sink); // suppressed
        scheduler.clear_backoff();
        fail(&scheduler, &sink); // reported again (3)

        assert_eq!(
            error_messages(&typed).len(),
            3,
            "a success (#610's reverse direction finally landing) and a pairing act \
             (#3547) both mean the situation changed; the next failure is news. \
             Got {:?}",
            typed.events()
        );
    }

    /// The non-change the suppression must preserve, restated at the layer
    /// that consumes it: suppressing the *report* must not, by any route, stop
    /// the responder-only peer being selected for a pull.
    ///
    /// `peers_due_for_resync` is pinned in `sync_scheduler`'s own tests
    /// (`peers_due_for_resync_ignores_streamed_at_4084`); what is pinned here
    /// is that this fix left it that way — the peer is still due the moment
    /// its backoff window elapses, exactly as it was before.
    #[test]
    fn suppressing_the_repeat_report_does_not_make_the_peer_stop_being_due_4120() {
        let typed = Arc::new(RecordingEventSink::new());
        let sink: Arc<dyn SyncEventSink> = typed.clone();
        let scheduler = SyncScheduler::new();
        let refs = vec![responder_only_ref(Some(agaric_store::db::now_ms()))];

        assert_eq!(
            scheduler.peers_due_for_resync(&refs),
            vec![RESPONDER_ONLY_PEER.to_string()],
            "precondition (#610): we have never pulled this peer, so it is due — \
             however recently it streamed to us"
        );

        for _ in 0..3 {
            record_initiator_failure(
                &scheduler,
                &sink,
                &refs,
                RESPONDER_ONLY_PEER,
                "Sync failed: connection lost".into(),
                None,
            );
        }

        assert_eq!(
            error_messages(&typed).len(),
            1,
            "precondition: the repeats were suppressed"
        );
        assert!(
            !scheduler.may_retry(RESPONDER_ONLY_PEER),
            "…because the backoff was booked every time"
        );
        // Step past the backoff window the failures just set. `clear_backoff`
        // rather than a `sleep`: it is the deterministic equivalent of waiting
        // ~8 s of jittered ladder out, and this test is about the due-ness
        // predicate, not about the ladder (which `sync_scheduler` pins itself).
        scheduler.clear_backoff();
        assert_eq!(
            scheduler.peers_due_for_resync(&refs),
            vec![RESPONDER_ONLY_PEER.to_string()],
            "#4120/#610: the pull is still owed. A quieter report must never become a \
             quieter scheduler — that is the starvation this issue explicitly refused"
        );
    }

    /// A history fork fails the same way at every retry, and the whole
    /// snapshot crosses again for each, so the peer waits for a press on Sync
    /// or a pairing act. Any other failure is dialled again once its backoff
    /// has run out.
    #[test]
    fn a_fork_coded_failure_holds_the_peer_and_any_other_is_retried_7065() {
        let refs = vec![responder_only_ref(None)];
        let due = vec![RESPONDER_ONLY_PEER.to_string()];
        let once_the_backoff_has_run_out_after = |code: Option<SyncErrorCode>| {
            let sink: Arc<dyn SyncEventSink> = Arc::new(RecordingEventSink::new());
            let scheduler = SyncScheduler::new();
            record_initiator_failure(
                &scheduler,
                &sink,
                &refs,
                RESPONDER_ONLY_PEER,
                "Sync failed: the session ended".into(),
                code.map(ReportAs::Code),
            );
            scheduler.expire_backoff(RESPONDER_ONLY_PEER);
            scheduler
        };

        for fork in [
            SyncErrorCode::OwnHistoryFork,
            SyncErrorCode::PeerHistoryFork,
        ] {
            let scheduler = once_the_backoff_has_run_out_after(Some(fork));
            assert!(
                !scheduler.may_retry(RESPONDER_ONLY_PEER),
                "{fork:?}: no backoff retry"
            );
            assert_eq!(
                scheduler.peers_due_for_resync(&refs),
                Vec::<String>::new(),
                "{fork:?}: nor the resync tick"
            );
            scheduler.clear_peer_backoff(RESPONDER_ONLY_PEER);
            assert_eq!(
                scheduler.peers_due_for_resync(&refs),
                due,
                "{fork:?}: a press on Sync dials it"
            );

            let scheduler = once_the_backoff_has_run_out_after(Some(fork));
            scheduler.clear_backoff();
            assert_eq!(
                scheduler.peers_due_for_resync(&refs),
                due,
                "{fork:?}: a pairing act dials it"
            );
        }
        for other in [
            None,
            Some(SyncErrorCode::HandshakeUnanswered),
            Some(SyncErrorCode::PeerAway),
        ] {
            assert_eq!(
                once_the_backoff_has_run_out_after(other).peers_due_for_resync(&refs),
                due,
                "{other:?}: dialled again once its backoff has run out"
            );
        }
    }

    /// The suppression is keyed on the failure *text*, not on the peer's streak
    /// count, and this is the case that separates the two.
    ///
    /// The user is told "Connection failed: peer did not answer". Next cycle the
    /// peer answers and the session dies of something else entirely. That second
    /// cause is news — it is a different fault, with a different remedy — and a
    /// per-peer streak would have called it a repeat and swallowed it, for as
    /// long as the peer kept pulling from us.
    #[test]
    fn a_pull_failure_whose_cause_changes_mid_streak_is_reported_4120() {
        let typed = Arc::new(RecordingEventSink::new());
        let sink: Arc<dyn SyncEventSink> = typed.clone();
        let scheduler = SyncScheduler::new();
        let refs = vec![responder_only_ref(Some(agaric_store::db::now_ms()))];
        let fail = |msg: &str| {
            record_initiator_failure(
                &scheduler,
                &sink,
                &refs,
                RESPONDER_ONLY_PEER,
                msg.into(),
                None,
            );
        };

        fail("Connection failed: peer did not answer within 10s"); // reported
        fail("Connection failed: peer did not answer within 10s"); // suppressed
        fail("Sync failed: connection lost"); // DIFFERENT cause — reported
        fail("Sync failed: connection lost"); // now itself a repeat — suppressed
        fail("Sync failed: connection lost"); // …still suppressed

        assert_eq!(
            error_messages(&typed),
            vec![
                "Connection failed: peer did not answer within 10s".to_string(),
                "Sync failed: connection lost".to_string(),
            ],
            "#4120: the streak is per peer, but the report is per cause — a failure \
             that changes cause mid-streak is news the user must be told, and its own \
             repeats are then suppressed in turn. Got {:?}",
            typed.events()
        );
        assert_eq!(
            scheduler.failure_count(RESPONDER_ONLY_PEER),
            5,
            "every one of them is still booked as a failure"
        );
    }

    /// A bare [`SyncScheduler::record_failure`] bumps the peer's streak without
    /// telling this helper anything. A streak-count key would read that bump as
    /// "already reported" and swallow the *first* real pull failure after it —
    /// a report the user has never seen, about an unrelated fault.
    ///
    /// No production caller books a failure this way, but `record_failure` is
    /// public and the text key is what makes the helper safe against one — reverting
    /// the key to the streak count would redden this test rather than shipping
    /// a swallowed report.
    #[test]
    fn a_pull_failure_after_an_unrelated_failure_booking_is_still_reported_4120() {
        let typed = Arc::new(RecordingEventSink::new());
        let sink: Arc<dyn SyncEventSink> = typed.clone();
        let scheduler = SyncScheduler::new();
        let refs = vec![responder_only_ref(Some(agaric_store::db::now_ms()))];

        // A failure booked outside this helper: the backoff moves, the report
        // memory does not.
        scheduler.record_failure(RESPONDER_ONLY_PEER);

        record_initiator_failure(
            &scheduler,
            &sink,
            &refs,
            RESPONDER_ONLY_PEER,
            "Sync failed: connection lost".into(),
            None,
        );

        assert_eq!(
            error_messages(&typed).len(),
            1,
            "the first pull failure must reach the user even though the peer's streak \
             was already non-zero for an unrelated reason; got {:?}",
            typed.events()
        );
    }

    /// The freshness window is two resync intervals.
    ///
    /// The edge is pinned a second either side of it, not at it: the fixture
    /// ages its stamp from the wall clock and the predicate reads the clock
    /// again, so an arm at exactly two intervals turns dark on a millisecond
    /// tick between the two reads.
    ///
    /// Both edges are pinned because both are wrong in a way the other would
    /// not catch: one interval would go false on a healthy pair (a peer becomes
    /// due after one interval and is noticed up to one 30 s tick later, so its
    /// real period runs to 90 s), and an unbounded window would never let the
    /// "and now it has gone dark" report through at all.
    ///
    /// The classification is not visible as a report count — a repeated
    /// identical failure is one report on either side of the window — so
    /// each arm reports once at the given age and then once more against a
    /// demonstrably-fresh row. That second report lands only if the first was
    /// classified dark, which makes the assertion a direct read of the
    /// predicate's answer at that age.
    #[test]
    fn the_freshness_window_is_two_resync_intervals_4120() {
        let interval = std::time::Duration::from_secs(60);
        for (label, age_ms, inside_window) in [
            ("one interval — well inside the window", 60_000, true),
            ("a second inside two intervals", 119_000, true),
            ("a second past two intervals — outside", 121_000, false),
        ] {
            let typed = Arc::new(RecordingEventSink::new());
            let sink: Arc<dyn SyncEventSink> = typed.clone();
            let scheduler =
                SyncScheduler::with_intervals(std::time::Duration::from_millis(50), interval);
            let refs = vec![responder_only_ref(Some(
                agaric_store::db::now_ms() - age_ms,
            ))];

            for _ in 0..3 {
                record_initiator_failure(
                    &scheduler,
                    &sink,
                    &refs,
                    RESPONDER_ONLY_PEER,
                    "Sync failed: connection lost".into(),
                    None,
                );
            }
            assert_eq!(
                error_messages(&typed).len(),
                1,
                "{label}: an unchanged failure against an unchanged peer is one \
                 report whatever the age (#4305); got {:?}",
                typed.events()
            );

            // The probe: the same text, against a row streamed just now.
            record_initiator_failure(
                &scheduler,
                &sink,
                &[responder_only_ref(Some(agaric_store::db::now_ms()))],
                RESPONDER_ONLY_PEER,
                "Sync failed: connection lost".into(),
                None,
            );
            let expected = if inside_window { 1 } else { 2 };
            assert_eq!(
                error_messages(&typed).len(),
                expected,
                "{label}: with a {}s resync interval the window is {}s, so a \
                 {age_ms}ms-old stamp must classify as {}. Got {:?}",
                interval.as_secs(),
                interval.as_secs() * 2,
                if inside_window { "serving" } else { "dark" },
                typed.events()
            );
        }
    }

    /// A `streamed_at` ahead of our clock is a peer whose clock is ahead of
    /// ours, not a peer from the future. The stream still happened, so it counts
    /// as fresh — and the arithmetic must not wrap or invert into "reported
    /// forever" on a device with a skewed peer.
    #[test]
    fn a_streamed_at_in_the_future_counts_as_fresh_4120() {
        let typed = Arc::new(RecordingEventSink::new());
        let sink: Arc<dyn SyncEventSink> = typed.clone();
        let scheduler = SyncScheduler::new();
        // Ten minutes of skew — far beyond any plausible window.
        let refs = vec![responder_only_ref(Some(
            agaric_store::db::now_ms() + 600_000,
        ))];

        for _ in 0..4 {
            record_initiator_failure(
                &scheduler,
                &sink,
                &refs,
                RESPONDER_ONLY_PEER,
                "Sync failed: connection lost".into(),
                None,
            );
        }

        assert_eq!(
            error_messages(&typed).len(),
            1,
            "clock skew is not the user's problem: the peer demonstrably streamed to \
             us, so the repeat is still a repeat; got {:?}",
            typed.events()
        );
    }

    /// The defaults ship an invariant, not a coincidence: the freshness window
    /// (`resync_interval * 2`) has to stay strictly wider than a healthy peer's
    /// own stamping period (`resync_interval` to become due, plus up to one
    /// [`RESYNC_TICK`] to be noticed). Pinned here so a future edit to either
    /// constant is caught by a test rather than by an intermittent toast on a
    /// pair that is working.
    #[test]
    fn the_shipped_resync_cadence_clears_the_freshness_window_invariant_4120() {
        let scheduler = SyncScheduler::new();
        let window = scheduler.resync_interval.saturating_mul(2);
        assert!(
            window > scheduler.resync_interval + RESYNC_TICK,
            "window {window:?} must exceed resync_interval {:?} + RESYNC_TICK \
             {RESYNC_TICK:?}",
            scheduler.resync_interval,
        );
    }

    /// …and the invariant is self-executing, not advisory.
    ///
    /// A `resync_interval` equal to the daemon tick makes the doubled window
    /// exactly a healthy peer's worst-case period — the first value at which
    /// suppression starts going false on a pair that is exchanging data, i.e.
    /// the repeat toast returning intermittently. The `assert!` in
    /// `peer_pulled_from_us_recently` is what turns that into a test failure,
    /// so this pins the assert itself: delete it and this test goes green
    /// while the freshness window is wrong.
    #[test]
    #[should_panic(expected = "must stay strictly wider")]
    fn a_resync_interval_at_the_daemon_tick_trips_the_window_invariant_4120() {
        let typed = Arc::new(RecordingEventSink::new());
        let sink: Arc<dyn SyncEventSink> = typed.clone();
        let scheduler =
            SyncScheduler::with_intervals(std::time::Duration::from_millis(50), RESYNC_TICK);
        let refs = vec![responder_only_ref(Some(agaric_store::db::now_ms()))];

        record_initiator_failure(
            &scheduler,
            &sink,
            &refs,
            RESPONDER_ONLY_PEER,
            "Sync failed: connection lost".into(),
            None,
        );
    }

    // ======================================================================
    // Alternating causes, and the Display stability the key rests on
    // ======================================================================

    /// The shape a single-slot memory fails on.
    ///
    /// A peer that fails `A, B, A, B, …` — a dial timeout one cycle, a
    /// mid-session error the next — never matched the one-slot memory on either
    /// cycle, so suppression would never engage and the toast would repeat
    /// at half the rate. The streak remembers both texts, so each is news
    /// exactly once.
    #[test]
    fn alternating_failure_causes_are_each_reported_once_4201() {
        let typed = Arc::new(RecordingEventSink::new());
        let sink: Arc<dyn SyncEventSink> = typed.clone();
        let scheduler = SyncScheduler::new();
        let refs = vec![responder_only_ref(Some(agaric_store::db::now_ms()))];
        const TIMEOUT: &str = "Connection failed: peer did not answer within 10s";
        const SESSION: &str = "Sync failed: connection lost";

        for _ in 0..6 {
            for msg in [TIMEOUT, SESSION] {
                record_initiator_failure(
                    &scheduler,
                    &sink,
                    &refs,
                    RESPONDER_ONLY_PEER,
                    msg.into(),
                    None,
                );
            }
        }

        assert_eq!(
            error_messages(&typed),
            vec![TIMEOUT.to_string(), SESSION.to_string()],
            "#4201: twelve cycles alternating between two unchanged causes must raise \
             two toasts, not twelve. Got {:?}",
            typed.events()
        );
        assert_eq!(
            scheduler.failure_count(RESPONDER_ONLY_PEER),
            12,
            "…and every one of them is still booked as a failure"
        );
    }

    /// The other arm of the same property, and the one that guards the
    /// direction that actually hurts: widening the memory from one slot to a
    /// set must not make it swallow a cause the user has never been shown.
    ///
    /// Symmetric to the test above on purpose — that one pins that a repeat IS
    /// suppressed, this one pins that a genuinely new failure is NOT, after the
    /// memory has been filled by an alternation.
    #[test]
    fn a_genuinely_new_cause_still_surfaces_after_an_alternation_4201() {
        let typed = Arc::new(RecordingEventSink::new());
        let sink: Arc<dyn SyncEventSink> = typed.clone();
        let scheduler = SyncScheduler::new();
        let refs = vec![responder_only_ref(Some(agaric_store::db::now_ms()))];
        let fail = |msg: &str| {
            record_initiator_failure(
                &scheduler,
                &sink,
                &refs,
                RESPONDER_ONLY_PEER,
                msg.into(),
                None,
            );
        };

        for _ in 0..4 {
            fail("Connection failed: peer did not answer within 10s");
            fail("Sync failed: connection lost");
        }
        assert_eq!(
            error_messages(&typed).len(),
            2,
            "precondition: the alternation itself is reported twice"
        );

        // A third cause, arriving with both of the others still remembered.
        fail("Sync failed: snapshot offer exceeded the size cap");
        fail("Sync failed: snapshot offer exceeded the size cap");

        assert_eq!(
            error_messages(&typed),
            vec![
                "Connection failed: peer did not answer within 10s".to_string(),
                "Sync failed: connection lost".to_string(),
                "Sync failed: snapshot offer exceeded the size cap".to_string(),
            ],
            "#4201: a cause the user has never been shown is news however full the \
             streak's memory is — and its own repeat is then suppressed in turn. \
             Got {:?}",
            typed.events()
        );
    }

    /// The dial-timeout text is the one initiator failure text with nothing
    /// foreign interpolated into it, and pinning it is what makes the
    /// suppression key for that arm provably stable.
    ///
    /// The literal moves with [`CONNECT_TIMEOUT`] — that is fine and is the
    /// point: it moves *consistently*, so two cycles of the same timeout still
    /// produce the same bytes. What this catches is the format string being
    /// rewritten to carry something that is not a constant (an elapsed
    /// duration, a candidate count, an address), which would turn every cycle
    /// into a fresh key and un-suppress the repeat toast.
    #[test]
    fn the_connect_timeout_failure_text_is_built_only_from_constants_4201() {
        assert_eq!(
            connect_timeout_message(),
            "Connection failed: peer did not answer within 10s",
            "the dial-timeout arm's text is the suppression key for that arm; if \
             CONNECT_TIMEOUT moved, update this literal — if something non-constant \
             was interpolated, do not"
        );
        assert_eq!(
            CONNECT_TIMEOUT.as_secs(),
            10,
            "…and the literal above is only readable next to the constant it is \
             built from"
        );
    }

    /// Pin the `Display` stability the suppression
    /// depends on for the two arms that interpolate an error the sync layer
    /// does not own.
    ///
    /// Two **independently bound** endpoints make the same failing dial against
    /// the same target. In production those two calls are two resync cycles a
    /// minute apart; here they differ in local socket, which is the classic
    /// varying detail an error text embeds. If the two texts differ by a byte,
    /// `record_initiator_failure`'s key churns and the forever-toast is back —
    /// so an iroh upgrade that reformats this error fails here rather than
    /// silently.
    ///
    /// The error itself is produced offline: an `EndpointAddr` carrying only a
    /// key, dialled from a LAN-only endpoint with no address lookup, has
    /// nowhere to go and iroh says so immediately. No network, no timeout.
    ///
    /// "No network" is asserted, not assumed. The endpoint is given the
    /// [`RecordingResolver`](crate::transport::endpoint::RecordingResolver)
    /// every other endpoint-building test in this tree uses — it answers
    /// nothing and records what was asked — so a future iroh that resolves a
    /// name on this path makes the test *hang and then fail* here rather than
    /// quietly issuing DNS queries from CI. The system resolver
    /// (`DnsResolver::new()`) would have made that leak invisible.
    #[tokio::test]
    async fn a_real_iroh_connect_error_formats_identically_on_two_independent_dials_4201() {
        use crate::transport::endpoint::RecordingResolver;

        async fn failing_dial_text(target: iroh::EndpointId) -> (String, RecordingResolver) {
            let resolver = RecordingResolver::new();
            let endpoint = crate::transport::endpoint::lan_only(
                "127.0.0.1:0".parse().unwrap(),
                32,
                iroh::dns::DnsResolver::custom(resolver.clone()),
            )
            .expect("a loopback /32 is a legal LAN-only bind")
            .bind()
            .await
            .expect("binding an ephemeral loopback port must succeed");
            let error = endpoint
                .connect(iroh::EndpointAddr::new(target), SYNC_ALPN)
                .await
                .expect_err("an endpoint address carrying no path cannot be dialled");
            (connect_failure_message(&error), resolver)
        }

        let target = crate::mdns::test_endpoint_id("PEER_4201_DISPLAY");
        let (first, first_resolver) = failing_dial_text(target).await;
        let (second, second_resolver) = failing_dial_text(target).await;

        // Both dials, not just the first: a leak that only affected the second
        // endpoint would otherwise pass quietly, which is the exact failure
        // mode switching off the real system resolver was meant to remove.
        for (which, resolver) in [("first", &first_resolver), ("second", &second_resolver)] {
            assert_eq!(
                resolver.queries(),
                Vec::<String>::new(),
                "this test must stay offline: the {which} failing dial resolved a \
                 hostname, so it is no longer the hermetic, immediate error it is \
                 documented to be"
            );
        }

        assert_eq!(
            first, second,
            "#4201: the repeat-report suppression keys on this exact text, so two \
             cycles of the SAME fault must produce the same bytes. A difference here \
             means an iroh error now carries a varying detail and the #4084 toast is \
             un-suppressed"
        );
        assert!(
            first.starts_with("Connection failed: "),
            "the dial-failure arms wrap the error in their own prefix; got {first:?}"
        );
        assert!(
            first.len() > "Connection failed: ".len(),
            "…and the wrapped error must actually contribute words, or this test \
             would be green because iroh's Display is empty rather than because it \
             is stable; got {first:?}"
        );
    }

    // ======================================================================
    // Naming a captured LAN instead of reporting a bare timeout
    // ======================================================================

    /// The freshness predicate the probe is gated on, at both edges of its
    /// window, and its `None` case.
    ///
    /// `None` is the one that matters most: it is what every peer resolved from
    /// a stored `peer_refs.last_address` carries, and what every direct caller
    /// of `try_sync_with_peer` in the test suites carries. It must never open
    /// the gate.
    #[tokio::test]
    async fn the_probe_gate_only_opens_for_a_peer_mdns_is_still_announcing_4299() {
        let now = tokio::time::Instant::now();

        assert!(
            !mdns_is_reaching_us(None),
            "a peer with no announcement on record is not reaching us; a dial \
             timeout against it means exactly what it says"
        );
        assert!(mdns_is_reaching_us(Some(now)));
        assert!(
            mdns_is_reaching_us(Some(
                now - (MDNS_STALE_AFTER - std::time::Duration::from_secs(1))
            )),
            "inside the window the daemon itself keeps the entry in the map"
        );
        assert!(
            !mdns_is_reaching_us(Some(
                now - (MDNS_STALE_AFTER + std::time::Duration::from_secs(1))
            )),
            "outside it, the periodic-resync sweep would have evicted the entry — \
             the predicate and the sweep must agree"
        );
    }

    /// A loopback endpoint (every harness in this tree) plus a peer with an
    /// address: the gate must decide the outcome, not the endpoint.
    ///
    /// Deliberately makes no claim about the machine's routes. The `None`
    /// arms are gate decisions taken before a socket is opened at all, and
    /// the fresh-mDNS arm is `None` by the `compare` rule that a loopback bind
    /// names no interface — so this passes identically in CI and behind
    /// whatever a laptop is behind.
    #[tokio::test]
    async fn a_dial_timeout_against_an_unannounced_peer_stays_a_plain_timeout_4299() {
        let endpoint = crate::transport::endpoint::lan_only(
            "127.0.0.1:0".parse().unwrap(),
            32,
            iroh::dns::DnsResolver::custom(crate::transport::endpoint::RecordingResolver::new()),
        )
        .expect("a loopback /32 is a legal LAN-only bind")
        .bind()
        .await
        .expect("binding an ephemeral loopback port must succeed");

        let peer = DiscoveredPeer {
            device_id: "PEER_4299".to_string(),
            endpoint_id: Some(crate::mdns::test_endpoint_id("PEER_4299")),
            addresses: vec!["192.160.160.80".parse().unwrap()],
            port: 9999,
        };

        let stale =
            tokio::time::Instant::now() - (MDNS_STALE_AFTER + std::time::Duration::from_secs(1));

        assert!(
            diagnose_dial_timeout(&endpoint, Some(32), &peer, None).is_none(),
            "no mDNS recency: the probe must not run at all"
        );
        assert_eq!(
            dial_timeout_message(&peer.device_id, &endpoint, Some(32), &peer, None),
            connect_timeout_message(),
            "…and the text the user sees must be byte-identical to the one this arm \
             reported before #4299 existed — the ordinary sleeping-peer path is \
             exactly what must not change"
        );

        assert!(
            diagnose_dial_timeout(&endpoint, Some(32), &peer, Some(stale)).is_none(),
            "a stale announcement is not 'mDNS is reaching us'"
        );
        assert_eq!(
            dial_timeout_message(&peer.device_id, &endpoint, Some(32), &peer, Some(stale)),
            connect_timeout_message()
        );

        assert!(
            diagnose_dial_timeout(
                &endpoint,
                Some(32),
                &peer,
                Some(tokio::time::Instant::now())
            )
            .is_none(),
            "even with the gate open, a loopback-bound endpoint names no interface \
             to disagree with, so the probe is inconclusive and says nothing"
        );
        assert_eq!(
            dial_timeout_message(
                &peer.device_id,
                &endpoint,
                Some(32),
                &peer,
                Some(tokio::time::Instant::now())
            ),
            connect_timeout_message(),
            "an inconclusive probe is never a diagnosis"
        );

        endpoint.close().await;
    }

    /// A route table as a lookup, keyed on the **exact destination socket** —
    /// address *and* port — the way the kernel's own route selection is. Anything
    /// absent is a route that does not resolve.
    ///
    /// The port being part of the key is load-bearing here: it is what makes a
    /// candidate assembled with the wrong port read as "no route" instead of
    /// quietly agreeing.
    fn routes(pairs: &[(&str, &str)]) -> impl Fn(std::net::SocketAddr) -> Option<std::net::IpAddr> {
        let table: std::collections::HashMap<std::net::SocketAddr, std::net::IpAddr> = pairs
            .iter()
            .map(|(dest, src)| {
                (
                    dest.parse().expect("test socket address parses"),
                    src.parse().expect("test address parses"),
                )
            })
            .collect();
        move |dest| table.get(&dest).copied()
    }

    /// A peer as mDNS announced it: one address, one port.
    fn announced_peer(address: &str, port: u16) -> DiscoveredPeer {
        DiscoveredPeer {
            device_id: "PEER_4299".to_string(),
            endpoint_id: Some(crate::mdns::test_endpoint_id("PEER_4299")),
            addresses: vec![address.parse().expect("test address parses")],
            port,
        }
    }

    /// A recorded captured-LAN case, driven through the **composition** rather than
    /// through `compare`.
    ///
    /// Every other test of this arm binds loopback, because that is the only thing
    /// an endpoint in CI can bind — and a loopback bind short-circuits to
    /// `Inconclusive` in `egress_probe::compare` before the candidates this function
    /// assembles or the prefix it pairs with each socket matter at all. So this one
    /// supplies the bound sockets and the route table directly: a LAN bind at
    /// `192.160.160.42/24`, a peer announced at `192.160.160.80:9999`, and a system
    /// that would source that peer's traffic from the tunnel's `100.64.0.1`.
    ///
    /// Two mutations of the composition that nothing else catches, each of
    /// which reddens it:
    ///
    /// * `SocketAddr::new(*ip, peer.port)` → port `0`: the route table is keyed on
    ///   the destination socket, so the candidate is asked about a destination the
    ///   system has no route for and the probe falls silent.
    /// * `bind_prefix_len.filter(|_| addr.is_ipv4())` → `is_ipv6()`: the IPv4 bind
    ///   loses the only prefix in existence, `compare` has no link to judge the
    ///   tunnel's source against, and the diagnosis is silenced *permanently in
    ///   production* — the feature ships doing nothing.
    #[tokio::test]
    async fn a_captured_lan_is_diagnosed_through_the_composition_4299() {
        let peer = announced_peer("192.160.160.80", 9999);

        let report = diagnose_dial_timeout_with(
            &["192.160.160.42:41234".parse().unwrap()],
            Some(24),
            &peer,
            Some(tokio::time::Instant::now()),
            routes(&[("192.160.160.80:9999", "100.64.0.1")]),
        )
        .expect("mDNS is fresh and the system sources this peer from the tunnel");

        assert_eq!(report.verdict, EgressVerdict::RoutedElsewhere);
        assert_eq!(
            report.candidate,
            Some("192.160.160.80:9999".parse().unwrap()),
            "the candidate is the announced address on the announced port; a \
             candidate assembled with any other port asks the system about a \
             destination this peer is not on"
        );
        assert_eq!(
            report.bound,
            Some("192.160.160.42".parse::<std::net::IpAddr>().unwrap())
        );
        assert_eq!(
            report.bound_prefix_len,
            Some(24),
            "the bind policy's prefix must reach the socket it was measured on, or \
             there is no link for the tunnel's source address to be off"
        );
        assert_eq!(
            dial_timeout_text(&peer.device_id, Some(report)),
            ROUTED_ELSEWHERE_MESSAGE,
            "…and the whole path from a fresh announcement to the user-facing text"
        );
    }

    /// The same composition, one route table apart, must stay silent: the system
    /// sources this peer from an address inside the prefix we bound, so a path
    /// exists and the peer is simply asleep.
    ///
    /// The pair with the test above is the point — a mutant that always diagnosed
    /// would pass one of them and a mutant that never diagnosed would pass the
    /// other.
    #[tokio::test]
    async fn a_route_inside_the_bound_prefix_stays_a_plain_timeout_4299() {
        let peer = announced_peer("192.160.160.80", 9999);
        assert!(
            diagnose_dial_timeout_with(
                &["192.160.160.42:41234".parse().unwrap()],
                Some(24),
                &peer,
                Some(tokio::time::Instant::now()),
                routes(&[("192.160.160.80:9999", "192.160.160.43")]),
            )
            .is_none(),
            "a second address on our own /24 still reaches this peer over our own \
             link; telling this user a VPN may be eating their LAN would be \
             confidently wrong"
        );
        // …and the gate still closes first, even against the capture's own table:
        // no announcement, no probe, whatever the routes say.
        assert!(
            diagnose_dial_timeout_with(
                &["192.160.160.42:41234".parse().unwrap()],
                Some(24),
                &peer,
                None,
                routes(&[("192.160.160.80:9999", "100.64.0.1")]),
            )
            .is_none(),
            "a peer we have heard no announcement from is a peer that is not there"
        );
    }

    /// The prefix is paired with the socket it was measured on, in both directions.
    ///
    /// `BindDecision` ranks and binds IPv4 only, so `bind_prefix_len` describes the
    /// v4 socket and nothing else. Both halves are asserted against the *same* pair
    /// of bound sockets, so the family test cannot be satisfied by a mutation that
    /// merely moves the prefix to the other socket: `is_ipv6()` in place of
    /// `is_ipv4()` reddens the first half by silencing the real capture and reddens
    /// the second by inventing one out of a length measured on the other family.
    #[tokio::test]
    async fn the_bind_prefix_belongs_to_the_socket_it_was_measured_on_4299() {
        let bound_sockets: [std::net::SocketAddr; 2] = [
            "192.160.160.42:41234".parse().unwrap(),
            "[fd00::42]:41234".parse().unwrap(),
        ];
        let fresh = || Some(tokio::time::Instant::now());

        let v4 = diagnose_dial_timeout_with(
            &bound_sockets,
            Some(24),
            &announced_peer("192.160.160.80", 9999),
            fresh(),
            routes(&[("192.160.160.80:9999", "100.64.0.1")]),
        )
        .expect("the v4 bind carries the v4 prefix, and the tunnel's source is off it");
        assert_eq!(
            v4.bound,
            Some("192.160.160.42".parse::<std::net::IpAddr>().unwrap())
        );
        assert_eq!(v4.bound_prefix_len, Some(24));

        assert!(
            diagnose_dial_timeout_with(
                &bound_sockets,
                Some(24),
                &announced_peer("fd00::80", 9999),
                fresh(),
                routes(&[("[fd00::80]:9999", "fd00:abcd::1")]),
            )
            .is_none(),
            "no v6 prefix exists to carry, so a v6 candidate can only ever be \
             inconclusive — it must never be judged against a length measured on \
             the IPv4 interface"
        );
    }

    /// The suppression-key property, for the routed-elsewhere text.
    ///
    /// Same intent as
    /// `a_real_iroh_connect_error_formats_identically_on_two_independent_dials_4201`:
    /// `record_initiator_failure` withholds a repeat only when the incoming bytes
    /// equal a text already reported this streak, so a diagnosis that embedded
    /// the interface name, the probe's source address or the candidate would
    /// churn its own key and re-raise a toast every sixty seconds — the exact
    /// failure the gate exists to prevent.
    ///
    /// Two invocations against two *different* probe results, because that is
    /// the shape the churn would take: the tunnel's source address is precisely
    /// the detail that varies between cycles. Driving
    /// [`dial_timeout_text`] rather than reading the constant twice is the
    /// difference between pinning the property and restating it — the constant
    /// equals itself whatever the function does with it.
    #[test]
    fn the_routed_elsewhere_text_is_identical_on_two_independent_diagnoses_4299() {
        let report = |probed: &str, candidate: &str| {
            Some(EgressReport {
                verdict: EgressVerdict::RoutedElsewhere,
                bound: Some("192.160.160.42".parse().unwrap()),
                bound_prefix_len: Some(24),
                probed: Some(probed.parse().unwrap()),
                candidate: Some(candidate.parse().unwrap()),
            })
        };
        let first = dial_timeout_text("PEER_4299", report("100.64.0.1", "192.160.160.80:9999"));
        let second =
            dial_timeout_text("PEER_4299", report("10.70.121.252", "192.160.160.81:41234"));
        assert_eq!(
            first, second,
            "#4299: the diagnosis is the suppression key for its arm; two cycles of \
             the same condition must produce the same bytes even when the probe \
             selected a different source address and a different candidate"
        );
        assert_eq!(
            first, ROUTED_ELSEWHERE_MESSAGE,
            "a `RoutedElsewhere` report is what produces the diagnosis; a mutant \
             that fell back to the timeout text here would otherwise be invisible \
             to the whole suite"
        );
        assert_eq!(
            dial_timeout_text("PEER_4299", None),
            connect_timeout_message(),
            "…and no diagnosis is still the unchanged timeout text"
        );
        assert_eq!(
            first,
            "Connection failed: discovered on the network, but traffic to this device \
             is being routed elsewhere - a VPN or firewall may be capturing your LAN",
            "the text is pinned so a well-meaning edit that interpolates the bound \
             address, the probe's source address or the candidate fails here"
        );
        for varying in ["100.64.0.1", "tun0", "192.160.160.80", "9999"] {
            assert!(
                !first.contains(varying),
                "the diagnosis must carry no detail that can differ between two \
                 cycles of the same condition; found {varying:?}"
            );
        }
    }

    /// …and it must be a *different* text from the plain timeout, or the peer
    /// that transitions from "asleep" to "captured" would be suppressed as a
    /// repeat and the user would never be told.
    #[test]
    fn the_transition_from_timeout_to_diagnosis_is_reported_once_4299() {
        let typed = Arc::new(RecordingEventSink::new());
        let sink: Arc<dyn SyncEventSink> = typed.clone();
        let scheduler = SyncScheduler::new();
        let refs = vec![responder_only_ref(Some(agaric_store::db::now_ms()))];
        let fail = |msg: String| {
            record_initiator_failure(&scheduler, &sink, &refs, RESPONDER_ONLY_PEER, msg, None);
        };

        assert_ne!(
            connect_timeout_message(),
            ROUTED_ELSEWHERE_MESSAGE,
            "a diagnosis that read identically to the timeout it replaces would be \
             swallowed by the repeat-report gate"
        );

        // Three cycles of a bare timeout, then the probe starts firing.
        for _ in 0..3 {
            fail(connect_timeout_message());
        }
        for _ in 0..3 {
            fail(ROUTED_ELSEWHERE_MESSAGE.to_string());
        }

        assert_eq!(
            error_messages(&typed),
            vec![
                connect_timeout_message(),
                ROUTED_ELSEWHERE_MESSAGE.to_string()
            ],
            "#4299: exactly one new notification on the transition, then silence \
             again. Got {:?}",
            typed.events()
        );
    }

    // ======================================================================
    // The pinned-identity refusal
    // ======================================================================

    /// Emitting the refusal unconditionally would repeat it every resync
    /// cycle, forever.
    ///
    /// It routes through the same gate as every other initiator failure, so
    /// the first refusal is news and the repeats are withheld **while the real
    /// peer is still pulling from us**. The condition being security-relevant
    /// is an argument about the first report, not about the hundredth.
    #[test]
    fn the_pinned_identity_refusal_is_reported_once_per_streak_4203() {
        let typed = Arc::new(RecordingEventSink::new());
        let sink: Arc<dyn SyncEventSink> = typed.clone();
        let scheduler = SyncScheduler::new();
        let refs = vec![responder_only_ref(Some(agaric_store::db::now_ms()))];

        for _ in 0..6 {
            record_initiator_failure(
                &scheduler,
                &sink,
                &refs,
                RESPONDER_ONLY_PEER,
                IDENTITY_MISMATCH_MESSAGE.to_string(),
                None,
            );
        }

        assert_eq!(
            error_messages(&typed),
            vec![IDENTITY_MISMATCH_MESSAGE.to_string()],
            "#4203: six cycles of the same refusal, against a peer whose own inbound \
             sessions show the pair is working, must raise one toast. Got {:?}",
            typed.events()
        );
        assert_eq!(
            scheduler.failure_count(RESPONDER_ONLY_PEER),
            6,
            "…and the refusal still books the backoff on every cycle — only the \
             repeat toast is withheld, never the refusal itself"
        );
    }

    /// What keeps the refusal audible where it matters,
    /// pinned against the same two shapes the pull-failure arm uses.
    ///
    /// If a different key answering to a paired peer's name is the ONLY thing
    /// on the wire, our `streamed_at` for that peer goes stale — and *that
    /// transition* is what the user who has lost their peer to an impostor
    /// needs to see, a bounded number of times.
    ///
    /// Two arms per shape, because "loud once" and "loud forever" are only
    /// distinguishable across cycles:
    ///
    /// * a dark peer is told once, not once per resync interval — the security
    ///   relevance of the condition is an argument for it being *heard*, and a
    ///   red toast a minute is how a user learns to dismiss red toasts unread;
    /// * but a peer that goes dark *after* the user was told while the pair was
    ///   still working is told again, because that is a different loss.
    #[test]
    fn the_pinned_identity_refusal_is_reported_once_per_state_of_the_pair_4305() {
        for (label, streamed_at) in [
            ("never streamed to us at all", None),
            (
                "streamed to us an hour ago, then went dark",
                Some(agaric_store::db::now_ms() - 3_600_000),
            ),
        ] {
            let typed = Arc::new(RecordingEventSink::new());
            let sink: Arc<dyn SyncEventSink> = typed.clone();
            let scheduler = SyncScheduler::new();
            let refs = vec![responder_only_ref(streamed_at)];

            for _ in 0..4 {
                record_initiator_failure(
                    &scheduler,
                    &sink,
                    &refs,
                    RESPONDER_ONLY_PEER,
                    IDENTITY_MISMATCH_MESSAGE.to_string(),
                    None,
                );
            }

            assert_eq!(
                error_messages(&typed).len(),
                1,
                "#4305 ({label}): the refusal against a peer we have lost is the whole \
                 story, and it does not change between cycles — telling it four times \
                 adds nothing the peer row does not already carry. Got {:?}",
                typed.events()
            );
            assert_eq!(
                scheduler.failure_count(RESPONDER_ONLY_PEER),
                4,
                "…and every cycle still books the backoff and still refuses the session"
            );
        }

        // The transition arm: told while the pair was visibly working, then the
        // peer goes dark. The second state is a different fact and surfaces.
        let typed = Arc::new(RecordingEventSink::new());
        let sink: Arc<dyn SyncEventSink> = typed.clone();
        let scheduler = SyncScheduler::new();
        for refs in [
            vec![responder_only_ref(Some(agaric_store::db::now_ms()))],
            vec![responder_only_ref(None)],
        ] {
            for _ in 0..3 {
                record_initiator_failure(
                    &scheduler,
                    &sink,
                    &refs,
                    RESPONDER_ONLY_PEER,
                    IDENTITY_MISMATCH_MESSAGE.to_string(),
                    None,
                );
            }
        }
        assert_eq!(
            error_messages(&typed).len(),
            2,
            "#4305: a mismatched key on a pair that still works and a mismatched key on \
             a pair that has stopped exchanging are two different things to be told, \
             and each is told once. Got {:?}",
            typed.events()
        );
    }

    /// A pairing act is the user answering the refusal, so the refusal is news
    /// again if it is still true.
    ///
    /// The memory resets where `clear_backoff` already resets it, which falls
    /// out of riding on the
    /// backoff entry rather than needing its own bookkeeping.
    #[test]
    fn a_pairing_act_makes_the_identity_refusal_news_again_4203() {
        let typed = Arc::new(RecordingEventSink::new());
        let sink: Arc<dyn SyncEventSink> = typed.clone();
        let scheduler = SyncScheduler::new();
        let refs = vec![responder_only_ref(Some(agaric_store::db::now_ms()))];
        let refuse = || {
            record_initiator_failure(
                &scheduler,
                &sink,
                &refs,
                RESPONDER_ONLY_PEER,
                IDENTITY_MISMATCH_MESSAGE.to_string(),
                None,
            );
        };

        refuse(); // reported
        refuse(); // suppressed
        scheduler.clear_backoff(); // the user re-paired (#3547)
        refuse(); // reported again

        assert_eq!(
            error_messages(&typed).len(),
            2,
            "#4203: after a pairing act the user is owed the answer to what they just \
             did — if the announced key still does not match, say so. Got {:?}",
            typed.events()
        );
    }

    /// The two suppression memories do not bleed into each other: the refusal
    /// and a pull failure are different texts, so neither can be swallowed as a
    /// "repeat" of the other.
    ///
    /// This is why the key is the text rather than the
    /// peer's streak count. With a *set* rather than a single slot, both are
    /// remembered at once, so the alternation between them is also quiet after
    /// each has been reported.
    #[test]
    fn the_identity_refusal_and_a_pull_failure_are_separate_reports_4203() {
        let typed = Arc::new(RecordingEventSink::new());
        let sink: Arc<dyn SyncEventSink> = typed.clone();
        let scheduler = SyncScheduler::new();
        let refs = vec![responder_only_ref(Some(agaric_store::db::now_ms()))];
        let fail = |msg: &str| {
            record_initiator_failure(
                &scheduler,
                &sink,
                &refs,
                RESPONDER_ONLY_PEER,
                msg.into(),
                None,
            );
        };

        fail(IDENTITY_MISMATCH_MESSAGE);
        fail("Sync failed: connection lost");
        fail(IDENTITY_MISMATCH_MESSAGE);
        fail("Sync failed: connection lost");

        assert_eq!(
            error_messages(&typed),
            vec![
                IDENTITY_MISMATCH_MESSAGE.to_string(),
                "Sync failed: connection lost".to_string(),
            ],
            "each is news once, and neither suppresses the other. Got {:?}",
            typed.events()
        );
    }

    // ======================================================================
    // The abandoned side of a one-sided unpair
    // ======================================================================

    const UNPAIRED_PEER: &str = "peer-4297";

    /// A peer row shaped like the one on the abandoned device: healthy, synced
    /// minutes ago, and about to be refused forever.
    fn healthy_ref(peer_id: &str) -> PeerRef {
        PeerRef {
            peer_id: peer_id.to_string(),
            last_hash: None,
            last_sent_hash: None,
            synced_at: Some(agaric_store::db::now_ms()),
            streamed_at: None,
            reset_count: 0,
            last_reset_at: None,
            cert_hash: None,
            device_name: Some("Pixel 8".into()),
            remote_device_name: None,
            last_address: None,
            endpoint_id: None,
            unpaired_by_peer_at_ms: None,
        }
    }

    async fn unpaired_flag(pool: &sqlx::SqlitePool, peer_id: &str) -> Option<i64> {
        peer_refs::get_peer_ref(pool, peer_id)
            .await
            .expect("reading the peer row must succeed")
            .and_then(|p| p.unpaired_by_peer_at_ms)
    }

    /// The fix itself: an `Unpaired` refusal from a peer we still hold a row
    /// for is the only notice we will ever get that the other device unpaired
    /// us, and it must land on the row.
    #[tokio::test]
    async fn an_unpaired_refusal_from_a_bound_peer_marks_its_row_4297() {
        let (pool, _dir) = agaric_store::test_support::test_pool().await;
        peer_refs::upsert_peer_ref(&pool, UNPAIRED_PEER)
            .await
            .unwrap();
        let refs = vec![healthy_ref(UNPAIRED_PEER)];

        record_peer_unpaired_us(&pool, &refs, UNPAIRED_PEER).await;

        assert!(
            unpaired_flag(&pool, UNPAIRED_PEER).await.is_some(),
            "the peer's refusal must become durable row state, or the device list \
             keeps rendering a peer that can never sync again as healthy (#4297)"
        );
    }

    /// The asymmetry the unpaired-evidence write is built around.
    /// `Rejection::Unpaired` is the ordinary answer to every stranger's probe — a
    /// joiner mid-pairing dials every discovered device and is refused by each — so a
    /// refusal from a device we hold NO row for must write nothing at all.
    #[tokio::test]
    async fn an_unpaired_refusal_from_a_stranger_marks_nothing_4297() {
        let (pool, _dir) = agaric_store::test_support::test_pool().await;
        peer_refs::upsert_peer_ref(&pool, UNPAIRED_PEER)
            .await
            .unwrap();
        // The row exists in the DB but the peer is NOT in the list this round
        // was planned from — the strongest form of the case, because it also
        // proves the guard is the list membership and not merely the UPDATE's
        // `WHERE peer_id = ?`.
        let refs: Vec<PeerRef> = vec![];

        record_peer_unpaired_us(&pool, &refs, UNPAIRED_PEER).await;
        assert!(
            unpaired_flag(&pool, UNPAIRED_PEER).await.is_none(),
            "a refusal from a device outside the paired list must never be recorded"
        );

        // …and a peer with no row at all is a no-op that creates nothing.
        record_peer_unpaired_us(&pool, &[healthy_ref("total-stranger")], "total-stranger").await;
        assert!(
            peer_refs::get_peer_ref(&pool, "total-stranger")
                .await
                .unwrap()
                .is_none(),
            "recording a refusal must never conjure a peer row"
        );
    }

    /// The flag is not a one-way door: the pairing coming back to life erases
    /// it, through the store writes every successful session already performs.
    #[tokio::test]
    async fn a_later_successful_sync_clears_the_unpaired_mark_4297() {
        let (pool, _dir) = agaric_store::test_support::test_pool().await;
        peer_refs::upsert_peer_ref(&pool, UNPAIRED_PEER)
            .await
            .unwrap();
        let refs = vec![healthy_ref(UNPAIRED_PEER)];

        record_peer_unpaired_us(&pool, &refs, UNPAIRED_PEER).await;
        assert!(unpaired_flag(&pool, UNPAIRED_PEER).await.is_some());

        peer_refs::update_on_sync(&pool, UNPAIRED_PEER, "hash", "")
            .await
            .unwrap();

        assert!(
            unpaired_flag(&pool, UNPAIRED_PEER).await.is_none(),
            "a session that actually pulled from the peer disproves the refusal; \
             leaving the mark would tell the user to re-pair a working device"
        );
    }

    /// `session_rejection` is what gates the write, and it must recognise the
    /// refusal from the SAME text the responder puts on the wire — including
    /// distinguishing `Unpaired` from every other rejection, since only
    /// `Unpaired` means the peer holds no row for us.
    #[test]
    fn only_the_unpaired_rejection_gates_the_mark_4297() {
        assert_eq!(
            Rejection::from_peer_message(Rejection::Unpaired.peer_message()),
            Some(Rejection::Unpaired),
            "the refusal the abandoned device receives must round-trip"
        );
        for other in Rejection::all() {
            if matches!(other, Rejection::Unpaired) {
                continue;
            }
            assert!(
                !matches!(
                    Rejection::from_peer_message(other.peer_message()),
                    Some(Rejection::Unpaired)
                ),
                "{other:?} must not be mistaken for the dead-pairing refusal"
            );
        }
    }

    /// A session that imported a doc before the responder sent it to the
    /// snapshot catch-up hands the catch-up its claim on the in-flight inbound
    /// syncs. A claim left behind with the orchestrator would keep the
    /// catch-up's sweep from being the last, and the block the first doc
    /// dropped would stay in SQL.
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn the_catchup_inherits_the_claim_its_session_took_5712() {
        use crate::apply_host::test_support::RecordingApplyHost;
        use crate::sync_protocol::SyncMessage;
        use crate::sync_protocol::loro_sync::apply_remote;
        use crate::sync_protocol::loro_sync_types::{LORO_SYNC_PROTOCOL_VERSION, LoroSyncMessage};
        use crate::transport::test_support::quic_pair;
        use agaric_engine::loro::registry::LoroEngineRegistry;
        use agaric_store::space::SpaceId;

        const LOCAL: &str = "DEV_LOCAL";
        const REMOTE: &str = "DEV_PEER";
        let space = SpaceId::from_trusted("01ARZ3NDEKTSV4RRFFQ69G5FAV");
        let (page, gone) = ("01HZ0000000000000000PAGE57", "01HZ00000000000000000GONE57");

        let resp_registry = LoroEngineRegistry::new();
        let (first, vv_before) = {
            let mut g = resp_registry.for_space(&space, REMOTE).unwrap();
            let e = g.engine_mut();
            e.apply_create_block(page, "page", "Plan", None, 0).unwrap();
            e.apply_create_block(gone, "content", "doomed", Some(page), 0)
                .unwrap();
            (e.export_snapshot().unwrap(), e.version_vector())
        };
        let (pool, _dir) = agaric_store::test_support::test_pool().await;
        let host = Arc::new(RecordingApplyHost::new());
        let local_registry = host.loro_state();
        apply_remote(
            &pool,
            &local_registry.registry,
            LOCAL,
            LoroSyncMessage::Snapshot {
                protocol_version: LORO_SYNC_PROTOCOL_VERSION,
                space_id: space.clone(),
                bytes: first,
            },
        )
        .await
        .unwrap();
        let purge = {
            let mut g = resp_registry.for_space(&space, REMOTE).unwrap();
            let e = g.engine_mut();
            e.apply_purge_block(gone).unwrap();
            e.export_update_since(&vv_before).unwrap()
        };

        // The session imports the update, then the peer sends it to the catch-up.
        let materializer: Arc<dyn ApplyHost> = host.clone();
        let mut orch = SyncOrchestrator::new(pool.clone(), LOCAL.to_owned(), materializer.clone())
            .with_expected_remote_id(REMOTE.to_owned());
        orch.start().await.unwrap();
        orch.handle_message(SyncMessage::LoroSync {
            msg: LoroSyncMessage::Update {
                protocol_version: LORO_SYNC_PROTOCOL_VERSION,
                space_id: space.clone(),
                from_vv: vv_before,
                bytes: purge,
            },
            is_last: false,
        })
        .await
        .unwrap();
        orch.handle_message(SyncMessage::ResetRequired {
            reason: "test".into(),
        })
        .await
        .unwrap();
        assert_eq!(
            local_registry.registry.inbound_syncs_in_flight(),
            1,
            "precondition: the session claimed before its first import"
        );

        let (resp_pool, _resp_dir) = agaric_store::test_support::test_pool().await;
        let sink: Arc<dyn SyncEventSink> = Arc::new(RecordingEventSink::new());
        let mut pair = quic_pair().await;
        let (client, server) = (&mut pair.client, &mut pair.server);
        let cancel = AtomicBool::new(false);
        let (offered, caught_up) = tokio::join!(
            async {
                snapshot_transfer::try_offer_loro_snapshot_catchup(
                    &mut server.send,
                    &resp_pool,
                    &resp_registry,
                    &sink,
                    REMOTE,
                    LOCAL,
                )
                .await?;
                finish_session(
                    true,
                    &mut server.send,
                    &server.conn,
                    SessionLimits::default(),
                )
                .await
            },
            run_snapshot_catchup(
                &mut orch,
                &mut client.send,
                &mut client.recv,
                &client.conn,
                &cancel,
                &pool,
                &materializer,
                &sink,
            ),
        );
        offered.expect("responder offer");
        caught_up.expect("initiator catch-up");

        let rows: Vec<String> = sqlx::query_scalar("SELECT id FROM blocks ORDER BY id")
            .fetch_all(&pool)
            .await
            .unwrap();
        let deferred: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sync_deferred_purges")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(
            (
                rows,
                deferred,
                local_registry.registry.inbound_syncs_in_flight()
            ),
            (vec![page.to_owned()], 0, 0),
            "the catch-up swept what the session deferred, and nothing is left in flight"
        );
    }

    // ======================================================================
    // The resync tick and the foreground
    // ======================================================================

    /// A bind policy that names no LAN, so the loop never rebinds, and that tells
    /// when a resync tick has asked it: each tick does, ahead of its foreground gate.
    #[derive(Default)]
    struct TickWitness {
        asked: Notify,
    }

    impl BindPolicy for TickWitness {
        fn target(&self) -> BindDecision {
            self.asked.notify_one();
            BindDecision {
                bind: (std::net::Ipv4Addr::LOCALHOST, 0).into(),
                prefix_len: 32,
                lan_ip: None,
                verdicts: Vec::new(),
                internet_facing: false,
                level: crate::sync_daemon::lan_interface::Level::Info,
                default_route_source: None,
            }
        }
    }

    /// Run the select loop through its first resync tick, then stop it.
    ///
    /// The stop is asked for once the tick has asked the bind policy, and the loop
    /// sees it only when that tick's body has finished: a round the tick started
    /// has run to its end by the time this returns.
    async fn run_one_resync_tick(
        ctx: &SyncSessionContext<'_>,
        daemon: &SyncDaemonContext,
        discovered: &mut DiscoveredPeers,
    ) {
        let bind = TickWitness::default();
        let shutdown = Notify::new();
        let mut accept_task = tokio::spawn(std::future::pending());
        let mut mdns_events: n0_future::boxed::BoxStream<DiscoveryEvent> =
            Box::pin(n0_future::stream::pending());
        let run = run_select_loop(
            ctx,
            daemon,
            &shutdown,
            EndpointWatch {
                accept_task: &mut accept_task,
                bound_ip: std::net::Ipv4Addr::LOCALHOST.into(),
                bind_policy: &bind,
            },
            &mut mdns_events,
            discovered,
        );
        tokio::pin!(run);
        tokio::select! {
            biased;
            _ = &mut run => panic!("nothing has stopped the loop yet"),
            () = bind.asked.notified() => {}
        }
        shutdown.notify_one();
        assert!(
            matches!(run.await, LoopExit::Shutdown),
            "the loop stops when asked to"
        );
    }

    /// Minimized, a resync tick runs no round; back in the foreground, it does.
    ///
    /// The round is seen through a paired peer that is due and announces another
    /// key than the one bound to it: a round refuses it, booking one failure, and
    /// dials nothing.
    #[tokio::test]
    async fn a_resync_tick_runs_its_round_only_in_the_foreground() {
        const PEER: &str = "PEER_DUE";

        let (pool, _dir) = agaric_store::test_support::test_pool().await;
        peer_refs::upsert_peer_ref(&pool, PEER).await.unwrap();
        peer_refs::bind_endpoint_id(&pool, PEER, &SecretKey::generate().public().to_string())
            .await
            .unwrap();
        let harness = crate::transport::test_support::ServiceHarness::new().await;
        let daemon = SyncDaemonContext {
            pool,
            device_id: "DEV_MINIMIZED".into(),
            materializer: Arc::new(crate::apply_host::test_support::RecordingApplyHost::new()),
            scheduler: Arc::new(SyncScheduler::new()),
            endpoint_secret: SecretKey::generate(),
            event_sink: Arc::new(RecordingEventSink::new()),
            cancel: Arc::new(AtomicBool::new(false)),
            lifecycle: LifecycleHooks::new(),
            internet_relay: false,
        };
        let ctx = SyncSessionContext {
            pool: &daemon.pool,
            device_id: &daemon.device_id,
            materializer: &daemon.materializer,
            scheduler: &daemon.scheduler,
            event_sink: &daemon.event_sink,
            cancel: &daemon.cancel,
            endpoint: &harness.client_endpoint,
            bind_prefix_len: None,
            relay_url: None,
        };
        let mut discovered: DiscoveredPeers = [(
            PEER.to_string(),
            (
                DiscoveredPeer {
                    device_id: PEER.to_string(),
                    endpoint_id: Some(crate::mdns::test_endpoint_id(PEER)),
                    addresses: vec![std::net::Ipv4Addr::LOCALHOST.into()],
                    port: 1,
                },
                tokio::time::Instant::now(),
            ),
        )]
        .into_iter()
        .collect();

        daemon.lifecycle.mark_backgrounded();
        run_one_resync_tick(&ctx, &daemon, &mut discovered).await;
        assert_eq!(
            daemon.scheduler.failure_count(PEER),
            0,
            "a tick of a minimized app must not run the round"
        );

        daemon.lifecycle.mark_foreground();
        run_one_resync_tick(&ctx, &daemon, &mut discovered).await;
        assert_eq!(
            daemon.scheduler.failure_count(PEER),
            1,
            "back in the foreground the tick runs the round, which refuses the due peer"
        );
    }

    /// A peer not dialled keeps the press's channel for as long as a dial would
    /// take, so it can still turn up. A second press meanwhile gets its own full
    /// wait, not what was left of the first one's (#7629).
    #[tokio::test(start_paused = true)]
    async fn answer_if_not_found_gives_every_press_a_dials_time() {
        const PEER: &str = "PEER_NOWHERE";
        let scheduler = Arc::new(SyncScheduler::new());
        let base: Arc<dyn SyncEventSink> = Arc::new(RecordingEventSink::new());
        let press = || {
            let channel = Arc::new(RecordingEventSink::new());
            let sink: Arc<dyn SyncEventSink> = channel.clone();
            scheduler.register_channel(PEER, Box::new(move |_base| sink));
            answer_if_not_found(&scheduler, &base, PEER);
            channel
        };
        let wait = scheduler.connect_timeout;
        let just_before = wait - std::time::Duration::from_millis(100);

        let first = press();
        tokio::time::sleep(just_before).await;
        assert!(
            scheduler.take_channel(PEER).is_some(),
            "a peer that turns up now reports its session on the channel"
        );

        let second = press();
        tokio::time::sleep(just_before).await;
        assert!(second.events().is_empty(), "the first press's wait is over");
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        assert!(matches!(
            second.events().as_slice(),
            [SyncEvent::Progress { state, remote_device_id, .. }]
                if state == "not_found" && remote_device_id == PEER
        ));
        assert!(first.events().is_empty());
    }
}
