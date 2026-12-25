//! Snapshot-driven catch-up for the sync orchestrator.
//!
//! ## Loro-snapshot catch-up (merge, not wipe)
//!
//! When a catch-up needs a full-state transfer (the initiator's Loro
//! version vector is unreachable from the responder's — own-lineage loss,
//! or an unbridgeable delta caught by the receiver-side
//! `apply_remote` reachability gate), the responder ships its per-space
//! **Loro snapshots** (the engine's truth) and the initiator *merges*
//! them into its own engine via
//! [`crate::sync_protocol::loro_sync::apply_remote`], then reprojects SQL
//! from the merged engine state. The initiator's unsynced local content
//! **survives** and syncs back out.
//!
//! * Responder: [`try_offer_loro_snapshot_catchup`] streams
//!   `SyncMessage::LoroSync { LoroSyncMessage::Snapshot, .. }` per space.
//! * Initiator: [`try_receive_snapshot_catchup`] merges each inbound
//!   `LoroSync` into the local engine and reprojects SQL.
//!
//! ## Protocol
//!
//! After the main [`SyncOrchestrator`](crate::sync_protocol::SyncOrchestrator)
//! message loop exits with `state == ResetRequired`:
//!
//! 1. The responder exports one full snapshot per registered space and
//!    writes each as a `LoroSync` (a header frame and the snapshot's raw
//!    bytes) on the same QUIC bi-stream the session is already running on.
//! 2. The initiator reads them under an explicit [`RECV_TIMEOUT`] — QUIC
//!    supplies no receive bound of its own (see
//!    [`crate::transport::session::RECV_TIMEOUT`]) — merges each into its
//!    engine, and records the merged frontier in `peer_refs` so the next
//!    scheduled sync begins a normal delta exchange.

use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;

use iroh::endpoint::{RecvStream, SendStream};
use sqlx::SqlitePool;

use crate::apply_host::ApplyHost;
use crate::sync_events::{SyncEvent, SyncEventSink};
use crate::sync_protocol::SyncMessage;
use crate::sync_protocol::loro_sync::{self, ApplyOutcome};
use crate::sync_protocol::loro_sync_types::LoroSyncMessage;
use crate::transport::driver::unless_cancelled;
use crate::transport::session::{RECV_TIMEOUT, recv_sync_message_within, send_sync_message};
use agaric_core::error::AppError;
use agaric_engine::loro::registry::{InboundSync, LoroEngineRegistry};
use agaric_store::peer_refs;

// ---------------------------------------------------------------------------
// Responder side — Loro-snapshot catch-up
// ---------------------------------------------------------------------------

/// Byte length of a [`LoroSyncMessage`]'s CRDT payload (for progress
/// / accounting). Both variants carry the raw Loro bytes.
fn loro_msg_payload_len(msg: &LoroSyncMessage) -> u64 {
    match msg {
        LoroSyncMessage::Snapshot { bytes, .. } | LoroSyncMessage::Update { bytes, .. } => {
            bytes.len() as u64
        }
    }
}

/// Result of the responder-side Loro-snapshot catch-up.
#[derive(Debug, PartialEq, Eq)]
pub struct LoroCatchupSent {
    /// Number of per-space Loro snapshots streamed to the initiator.
    pub spaces_sent: usize,
    /// Total CRDT payload bytes streamed (sum of per-space snapshot sizes).
    pub bytes_sent: u64,
}

/// Stream full per-space **Loro snapshots** to the initiator after the
/// responder's main loop reached
/// [`SyncState`](crate::sync_protocol::SyncState)`::ResetRequired`.
///
/// Rather than ship SQL tables for the initiator to **wipe + replace** its
/// core tables with — destroying any unsynced local edits — the responder
/// exports each registered space's `LoroDoc` snapshot
/// (`ExportMode::Snapshot`, the engine's truth) and streams it over the same
/// framed transport the normal streaming phase uses
/// ([`crate::transport::session::send_sync_message`]).
///
/// The initiator imports each snapshot into its own engine with Loro's
/// **merge** semantics ([`crate::sync_protocol::loro_sync::apply_remote`]) and
/// reprojects SQL from the merged engine state — so the initiator's own
/// unsynced local content survives and syncs back out on the next session.
///
/// Full snapshots (not incremental updates) are always sent: `ResetRequired`
/// means the initiator's version vector is unreachable, so an
/// `ExportMode::updates(from_vv)` delta could not be applied. A full snapshot
/// merges cleanly against any receiver state.
#[tracing::instrument(skip_all, err)]
pub async fn try_offer_loro_snapshot_catchup(
    send: &mut SendStream,
    pool: &SqlitePool,
    registry: &LoroEngineRegistry,
    event_sink: &Arc<dyn SyncEventSink>,
    device_id: &str,
    remote_device_id: &str,
) -> Result<LoroCatchupSent, AppError> {
    let space_ids = registry.doc_keys();

    // Build one full snapshot per registered space. `None` peer-vv forces
    // `ExportMode::Snapshot` (engine truth) rather than an incremental delta.
    // The freshness gate may refuse a space whose engine is stale vs
    // SQL (returns `None`); that space is skipped and reported, never shipped
    // as a half-truth.
    let sql_deleted = loro_sync::read_sql_soft_deleted_ids(pool).await?;
    let mut messages: Vec<LoroSyncMessage> = Vec::new();
    let mut refused: Vec<agaric_engine::loro::doc_key::DocKey> = Vec::new();
    for sid in &space_ids {
        match loro_sync::prepare_outgoing(pool, registry, sid, device_id, None, &sql_deleted)
            .await?
        {
            Some(msg) => messages.push(msg),
            None => {
                tracing::warn!(
                    space_id = %sid.as_str(),
                    peer_id = %remote_device_id,
                    "loro-snapshot catch-up: freshness gate refused space export; skipping"
                );
                refused.push(sid.clone());
            }
        }
    }
    if let Some(report) = loro_sync::export_refusal_report(&refused) {
        event_sink.on_sync_event(report);
    }

    if messages.is_empty() {
        // Nothing to catch the initiator up with. Send a terminal
        // `SyncComplete` so it stops waiting on the wire; it ends the session
        // successfully with nothing merged and retries on the next scheduled
        // sync.
        tracing::info!(
            peer_id = %remote_device_id,
            "loro-snapshot catch-up: responder has no exportable space state to offer"
        );
        send_sync_message(
            send,
            &SyncMessage::SyncComplete {
                last_hash: String::new(),
            },
        )
        .await?;
        return Ok(LoroCatchupSent {
            spaces_sent: 0,
            bytes_sent: 0,
        });
    }

    // As the session's own stream does, before the first snapshot leaves.
    agaric_store::db::make_commits_durable(pool).await?;

    tracing::info!(
        peer_id = %remote_device_id,
        spaces = messages.len(),
        "loro-snapshot catch-up: streaming full per-space snapshots"
    );
    event_sink.on_sync_event(SyncEvent::Progress {
        state: "loro_snapshot_offered".into(),
        remote_device_id: remote_device_id.to_string(),
        ops_received: 0,
        ops_sent: 0,
    });

    let total = messages.len();
    let mut bytes_sent = 0u64;
    for (idx, msg) in messages.into_iter().enumerate() {
        let is_last = idx + 1 == total;
        bytes_sent += loro_msg_payload_len(&msg);
        // A header frame, then the snapshot's bytes raw, up to
        // `MAX_LORO_SYNC_PAYLOAD_SIZE` (`transport::session`).
        send_sync_message(send, &SyncMessage::LoroSync { msg, is_last }).await?;
    }

    Ok(LoroCatchupSent {
        spaces_sent: total,
        bytes_sent,
    })
}

// ---------------------------------------------------------------------------
// Initiator side — receive + merge
// ---------------------------------------------------------------------------

/// Engine context for the initiator-side catch-up.
///
/// Bundles the live engine registry with this device's id so
/// `receive_loro_snapshot_catchup` can merge the responder's per-space
/// snapshots into the local engines. `None` is a programmer error on this
/// path — a merge has nothing to merge into without a registry — and fails
/// the catch-up.
pub struct EngineReloadCtx<'a> {
    /// The live registry the session syncs against (override-aware in
    /// tests, process-global in production).
    pub registry: &'a agaric_engine::loro::registry::LoroEngineRegistry,
    /// This device's stable id, threaded into the rehydrate path.
    pub device_id: &'a str,
    /// The claim the session's main loop took on the registry's
    /// in-flight inbound syncs when it imported before the reset, which a
    /// merging catch-up's sweep ends (an empty one drops it). `None` when it
    /// imported nothing, and the catch-up claims for itself.
    pub inbound: Option<InboundSync>,
    /// The session's peer was paired when it started
    /// ([`SyncOrchestrator::with_paired_peer`](crate::sync_protocol::SyncOrchestrator::with_paired_peer)),
    /// so the catch-up's bookkeeping updates its row and never creates one.
    pub paired_peer: bool,
}

/// Resolve the peer identity a catch-up should be attributed to, preferring
/// the session-level id and falling back to the daemon-supplied one.
///
/// The pure half of what
/// [`SyncOrchestrator::resolve_remote_peer_id`](crate::sync_protocol::SyncOrchestrator)
/// does inside the state machine, extracted so the catch-up's identity
/// handling is pinned by its own tests.
///
/// `None` means neither source carried an identity; the caller turns that into
/// a hard error rather than key a `peer_refs` row on the empty string.
///
/// Deliberately silent, and called exactly once per catch-up — at the entry
/// point, before any event is emitted — so both catch-up flavours inherit one
/// resolution and one log line instead of re-deciding at their completion
/// writes. The logging lives at the call sites because only they know whether
/// taking the fallback is routine (on this path it is) or whether having no
/// identity at all is about to fail the session.
fn catchup_peer_identity<'a>(
    remote_device_id: &'a str,
    expected_remote_id: Option<&'a str>,
) -> Option<&'a str> {
    if !remote_device_id.is_empty() {
        return Some(remote_device_id);
    }
    expected_remote_id.filter(|id| !id.is_empty())
}

/// Attempt to receive + merge a peer's Loro snapshots after the
/// initiator's main loop reached
/// [`SyncState::ResetRequired`](crate::sync_protocol::SyncState::ResetRequired).
///
/// Called by [`run_sync_session`](super::session_supervisor::run_sync_session)
/// once the main message loop exits with `state == ResetRequired`.
///
/// Reads the responder's first post-`ResetRequired` message under an explicit
/// [`RECV_TIMEOUT`] — QUIC gives a receive no clock of its own — and hands a
/// [`SyncMessage::LoroSync`] to `receive_loro_snapshot_catchup`, which merges
/// each per-space snapshot into the local engine and reprojects SQL. A
/// terminal [`SyncMessage::SyncComplete`] means the responder had nothing
/// exportable to offer and returns `Ok(())` — after the same
/// `record_catchup_pull` stamp the merging path takes, because a pull that
/// merged nothing still happened. Any other variant returns
/// [`AppError::InvalidOperation`] so the caller records a sync failure (same
/// treatment as a malformed delta exchange).
///
/// Each wait on the peer ends on `cancel`, as the exchange's receives do. A
/// snapshot that has arrived is merged whole first: a merge is local work, and
/// stopping one half done is what a cancel must not do.
///
/// # peer_refs bookkeeping
///
/// `expected_remote_id` mirrors the `SyncComplete` fallback in
/// [`SyncOrchestrator`](crate::sync_protocol::SyncOrchestrator):
/// when `remote_device_id` is empty (a `HeadExchange` that only
/// carried our own heads), the function falls back to
/// `expected_remote_id` for the [`peer_refs`] upsert. If both are
/// empty the merging shape returns
/// [`AppError::InvalidOperation`] so the caller records a failed
/// session instead of silently merging peer state whose origin
/// peer cannot be remembered (the next sync would treat this peer
/// as fully unknown again). The empty shape merged nothing to
/// misattribute, so it logs and skips the stamp instead.
///
/// That choice is resolved **once, up front** rather than at the
/// completion write, so the resolved id is what every `Progress` /
/// `Error` event carries and what every log line names — as the state
/// machine makes the identity available from frame 0: a UI keyed on
/// `remote_device_id` drops an event carrying `""`.
///
/// Taking the fallback logs at `debug!`, not `warn!`. `HeadExchange`
/// is initiator-*sent*, so on the initiator — the only role that
/// reaches a catch-up — a session id that had to come from the
/// authenticated peer identity is the *designed* path, not an
/// anomaly, and a per-session WARN on a healthy path is what teaches
/// readers to ignore the level. The `warn!` moves to the case that is
/// genuinely surprising: no identity from *either* source, which
/// fails the session.
#[tracing::instrument(skip_all, err)]
// Its caller's borrows of one session, plus the cancel flag.
#[allow(clippy::too_many_arguments)]
pub async fn try_receive_snapshot_catchup(
    recv: &mut RecvStream,
    cancel: &AtomicBool,
    pool: &SqlitePool,
    materializer: &dyn ApplyHost,
    event_sink: &Arc<dyn SyncEventSink>,
    remote_device_id: &str,
    expected_remote_id: Option<&str>,
    engine_reload: Option<EngineReloadCtx<'_>>,
) -> Result<(), AppError> {
    // Settle the peer identity before anything is emitted, and shadow
    // the parameter with it so every event, log field and bookkeeping write
    // below is attributed to the peer we actually resolved instead of to `""`.
    // Resolution itself is unchanged (session id wins, daemon identity fills
    // in); only its *timing* moves, and the empty-string value survives for the
    // no-identity case so the failure below reads exactly as it did.
    let resolved_identity = catchup_peer_identity(remote_device_id, expected_remote_id);
    if resolved_identity.is_some() && remote_device_id.is_empty() {
        tracing::debug!(
            expected_remote_id = expected_remote_id.unwrap_or_default(),
            "remote_device_id was empty at snapshot catch-up; falling back to \
             the daemon-supplied peer identity"
        );
    }
    let remote_device_id: &str = resolved_identity.unwrap_or_default();

    // Read the responder's first post-ResetRequired message: a
    // header frame and the snapshot's raw bytes, which `recv_sync_message`
    // returns as one `LoroSync`. Bounded by `RECV_TIMEOUT` because this runs
    // AFTER the driver loop, on the same stream, and QUIC gives a receive no
    // clock of its own.
    match next_catchup_message(recv, cancel, RECV_TIMEOUT).await? {
        SyncMessage::LoroSync { msg, is_last } => {
            receive_loro_snapshot_catchup(
                recv,
                cancel,
                pool,
                materializer,
                event_sink,
                remote_device_id,
                engine_reload,
                msg,
                is_last,
            )
            .await
        }
        // The responder had nothing exportable and ended the catch-up
        // with its terminal frame. Erroring here booked a backoff failure and a
        // toast on a pair that could then never converge.
        SyncMessage::SyncComplete { .. } => {
            tracing::info!(
                peer_id = %remote_device_id,
                "snapshot catch-up: peer had nothing to catch us up with"
            );
            // No sweep. Nothing was merged, so the docs from the one that
            // fell back onwards never landed, and a block the main loop deferred
            // may be a page moved into one of them. The session's claim leaves
            // with `engine_reload`; the next completed pull sweeps.
            // An empty catch-up is still a completed pull from this
            // peer, so `synced_at` has to advance. `clear_peer_backoff` clears the
            // backoff while `peers_due_for_resync` reads `synced_at` alone, so
            // a session that left it stale kept this peer permanently due and
            // the initiator redialled it every `RESYNC_TICK`, forever.
            match engine_reload {
                // The merging path's two preconditions: an identity to key the
                // row on and our own device id to name our frontier
                // with. Nothing was merged here, so missing either costs a
                // stamp and a log line, not the session.
                Some(ctx) if !remote_device_id.is_empty() => {
                    record_catchup_pull(pool, remote_device_id, ctx.device_id, ctx.paired_peer)
                        .await;
                }
                _ => tracing::warn!(
                    peer_id = %remote_device_id,
                    "snapshot catch-up: nothing to key the peer_refs stamp on; \
                     this peer stays due for resync"
                ),
            }
            // The one terminal event of this session for this role:
            // the orchestrator ends in `ResetRequired` and emits none itself,
            // so without this the UI keeps the `reset_required` state it last
            // saw. `changed_blocks: Some(0)` is the converged no-op that keeps
            // the frontend silent — nothing was merged.
            event_sink.on_sync_event(SyncEvent::Complete {
                remote_device_id: remote_device_id.to_string(),
                ops_received: 0,
                ops_sent: 0,
                changed_page_ids: Vec::new(),
                changed_blocks: Some(0),
            });
            Ok(())
        }
        SyncMessage::Error { message } => Err(AppError::InvalidOperation(format!(
            "peer reported error instead of a snapshot catch-up: {message}"
        ))),
        other => Err(AppError::InvalidOperation(format!(
            "expected LoroSync after ResetRequired, got {}",
            other.variant_name()
        ))),
    }
}

/// Merge one inbound space snapshot into the local engine and fan its changed
/// blocks out to the cache rebuilds.
///
/// Adds the page ids the merge touched to `changed_page_ids`, which the caller
/// accumulates across the whole catch-up.
async fn merge_one_snapshot(
    pool: &SqlitePool,
    engine: &EngineReloadCtx<'_>,
    materializer: &dyn ApplyHost,
    event_sink: &Arc<dyn SyncEventSink>,
    remote_device_id: &str,
    loro_msg: LoroSyncMessage,
    changed_page_ids: &mut Vec<String>,
) -> Result<(), AppError> {
    // Merge semantics: `apply_remote` imports the snapshot into our engine
    // (preserving unsynced local content) and reprojects the changed blocks into
    // SQL inside its own transaction.
    let merged = loro_sync::apply_remote(pool, engine.registry, engine.device_id, loro_msg)
        .await
        .map_err(|e| {
            if agaric_engine::loro::engine::is_used_op_id(&e) {
                AppError::InvalidOperation(format!("{PEER_HISTORY_FORK} ({e})"))
            } else {
                e
            }
        })?;
    match merged {
        ApplyOutcome::Imported {
            changed_blocks,
            changed_page_ids: touched,
            kept,
            ..
        } => {
            if let Some(report) = loro_sync::local_text_kept_report(&kept) {
                event_sink.on_sync_event(report);
            }
            for pid in touched {
                if !changed_page_ids.contains(&pid) {
                    changed_page_ids.push(pid);
                }
            }
            // Non-fatal: the projection already committed inside apply_remote; a
            // queue-closed error must not unwind the catch-up (mirrors the
            // orchestrator's LoroSync arm).
            if let Err(e) = materializer
                .enqueue_inbound_sync_rebuilds(&changed_blocks, &[])
                .await
            {
                tracing::warn!(
                    peer_id = %remote_device_id,
                    error = %e,
                    "loro-snapshot catch-up: failed to enqueue inbound-sync cache rebuilds"
                );
            }
            Ok(())
        }
        ApplyOutcome::SnapshotFallbackRequested { space_id, reason } => {
            Err(AppError::InvalidOperation(format!(
                "{OWN_HISTORY_FORK}: space {space} could not be merged ({reason}); \
                 engine-only reset is not yet implemented (#2503 open q1)",
                space = space_id.as_str(),
            )))
        }
    }
}

/// How the catch-up's error opens when a peer's snapshot would fork this
/// device's own `(peer, counter)` space. A snapshot passes every other
/// gate of `apply_remote`, so the fork guard is the only way one is turned
/// away.
const OWN_HISTORY_FORK: &str =
    "loro-snapshot catch-up: the peer's snapshot forks this device's own history";

/// Whether `error` is the catch-up turning away a snapshot that forks this
/// device's own history, which no retry heals.
pub(super) fn is_own_history_fork(error: &AppError) -> bool {
    matches!(error, AppError::InvalidOperation(message) if message.starts_with(OWN_HISTORY_FORK))
}

/// How the catch-up's error opens when Loro refuses a peer's snapshot for
/// reusing op ids this device holds with other content: the peer's history
/// forked from the one this device holds of it.
const PEER_HISTORY_FORK: &str =
    "loro-snapshot catch-up: the peer's snapshot comes from a history that forked";

/// Whether `error` is the catch-up turning away a snapshot from a peer whose
/// history forked, which no retry heals.
pub(super) fn is_peer_history_fork(error: &AppError) -> bool {
    matches!(error, AppError::InvalidOperation(message) if message.starts_with(PEER_HISTORY_FORK))
}

/// The catch-up carried every space's snapshot, so it ends the pull the
/// way `complete_pull_session` does: the blocks its imports, or the main
/// loop's before the reset, took out of a doc that no engine holds now are
/// purged, unless another pull is still importing.
async fn sweep_after_catchup(
    pool: &SqlitePool,
    engine: &EngineReloadCtx<'_>,
    materializer: &dyn ApplyHost,
    event_sink: &Arc<dyn SyncEventSink>,
    remote_device_id: &str,
    inbound: InboundSync,
) -> Result<(), AppError> {
    let swept = loro_sync::sweep_deferred_purges_if_last(
        pool,
        engine.registry,
        engine.device_id,
        Some(inbound),
    )
    .await?;
    if let Some(report) = loro_sync::local_text_kept_report(&swept.kept) {
        event_sink.on_sync_event(report);
    }
    if let Err(e) = materializer
        .enqueue_inbound_sync_rebuilds(&swept.changed, &swept.purged)
        .await
    {
        tracing::warn!(
            peer_id = %remote_device_id,
            error = %e,
            "loro-snapshot catch-up: failed to enqueue the cache rebuilds for the swept purges"
        );
    }
    Ok(())
}

/// Await the peer's next message of the catch-up, or the user's cancel.
///
/// A cancelled catch-up fails and never reads this stream again, so the
/// receive the cancel drops loses nothing. `budget` is how long the peer may
/// stay silent: [`RECV_TIMEOUT`], a parameter so a test can drive it.
pub(super) async fn next_catchup_message(
    recv: &mut RecvStream,
    cancel: &AtomicBool,
    budget: std::time::Duration,
) -> Result<SyncMessage, AppError> {
    unless_cancelled(Some(cancel), recv_sync_message_within(recv, budget))
        .await
        .unwrap_or_else(|| {
            Err(AppError::InvalidOperation(
                "loro-snapshot catch-up cancelled".to_owned(),
            ))
        })
}

/// Await the next snapshot frame of the catch-up.
///
/// Bounded per message, not per catch-up: the responder exports and sends one
/// space snapshot at a time, so a peer with many large spaces legitimately takes
/// longer than `RECV_TIMEOUT` in total while never being silent for that long.
/// QUIC contributes no clock here, so without this an export that dies between
/// spaces leaves the caller awaiting a frame that will never come, forever.
async fn next_snapshot_frame(
    recv: &mut RecvStream,
    cancel: &AtomicBool,
) -> Result<(LoroSyncMessage, bool), AppError> {
    match next_catchup_message(recv, cancel, RECV_TIMEOUT).await? {
        SyncMessage::LoroSync { msg, is_last } => Ok((msg, is_last)),
        other => Err(AppError::InvalidOperation(format!(
            "loro-snapshot catch-up: expected another LoroSync frame, got {}",
            other.variant_name()
        ))),
    }
}

/// Receive + MERGE full per-space Loro snapshots from a peer after
/// the initiator's main loop reached
/// [`SyncState`](crate::sync_protocol::SyncState)`::ResetRequired`.
///
/// This is the "merge, not wipe" catch-up. Each inbound
/// [`LoroSyncMessage::Snapshot`] is imported into THIS device's per-space
/// engine via [`crate::sync_protocol::loro_sync::apply_remote`], which merges
/// (Loro CRDT semantics — the initiator's unsynced local content is preserved,
/// not destroyed) and reprojects the changed blocks into SQL. Unlike a
/// RESET there is:
///   * NO core-table wipe (SQL is reprojected from the merged engine),
///   * NO engine registry reload / drop (the live engines are merged in place),
///   * NO `reset_count` / peer-epoch bump (no reset occurred).
///
/// `engine_reload` supplies the live registry + local device id the merge
/// applies against; it is REQUIRED — a merge has nothing to merge into
/// without it. A `None` is a programmer error → `InvalidOperation`.
///
/// Residual: if an inbound snapshot forks our own
/// `(peer, counter)` space (a corrupt / pre-epoch-reset local doc),
/// `apply_remote` returns `SnapshotFallbackRequested`. A pure merge cannot heal
/// that without an engine-only reset (not yet implemented); it surfaces as an
/// error ([`is_own_history_fork`]) so the session records a failure and tells
/// the user why, rather than silently corrupting state. The peer of such a
/// device meets the same fork from the other side: the snapshot it is offered
/// reuses op ids it holds with other content, Loro refuses the import and
/// leaves the doc as it was, and that surfaces as its own error
/// ([`is_peer_history_fork`]).
///
/// `remote_device_id` arrives **already resolved**: its sole caller,
/// [`try_receive_snapshot_catchup`], runs [`catchup_peer_identity`] before it
/// dispatches here, so this function takes no `expected_remote_id`. Empty here
/// therefore means "neither source had an identity", which is fatal at the
/// bookkeeping write below — not a cue to look somewhere else for one.
#[tracing::instrument(skip_all, err)]
#[allow(clippy::too_many_arguments)]
async fn receive_loro_snapshot_catchup(
    recv: &mut RecvStream,
    cancel: &AtomicBool,
    pool: &SqlitePool,
    materializer: &dyn ApplyHost,
    event_sink: &Arc<dyn SyncEventSink>,
    remote_device_id: &str,
    engine_reload: Option<EngineReloadCtx<'_>>,
    first_msg: LoroSyncMessage,
    first_is_last: bool,
) -> Result<(), AppError> {
    let mut merged = MergedSoFar::default();
    let outcome = merge_snapshot_catchup(
        recv,
        cancel,
        pool,
        materializer,
        event_sink,
        remote_device_id,
        engine_reload,
        (first_msg, first_is_last),
        &mut merged,
    )
    .await;
    let remote_device_id = remote_device_id.to_string();
    let changed_page_ids = merged.page_ids;
    // A whole peer state merged: page ids resolved, a block count not, and
    // `None` is the value that means "changed, count unknown".
    let changed_blocks = None;
    match outcome {
        Ok(()) => event_sink.on_sync_event(SyncEvent::Complete {
            remote_device_id,
            ops_received: 0,
            ops_sent: 0,
            changed_page_ids,
            changed_blocks,
        }),
        Err(_) if merged.any => event_sink.on_sync_event(SyncEvent::ImportedBeforeFailing {
            remote_device_id,
            changed_page_ids,
            changed_blocks,
        }),
        Err(_) => {}
    }
    outcome
}

/// What a catch-up has merged, for the event that ends it.
#[derive(Default)]
struct MergedSoFar {
    any: bool,
    page_ids: Vec<String>,
}

/// [`receive_loro_snapshot_catchup`], short of the event that reports it.
#[allow(clippy::too_many_arguments)]
async fn merge_snapshot_catchup(
    recv: &mut RecvStream,
    cancel: &AtomicBool,
    pool: &SqlitePool,
    materializer: &dyn ApplyHost,
    event_sink: &Arc<dyn SyncEventSink>,
    remote_device_id: &str,
    engine_reload: Option<EngineReloadCtx<'_>>,
    (first_msg, first_is_last): (LoroSyncMessage, bool),
    merged: &mut MergedSoFar,
) -> Result<(), AppError> {
    let mut engine = engine_reload.ok_or_else(|| {
        AppError::InvalidOperation(
            "loro-snapshot catch-up requires a live engine registry to merge into; \
             none was provided"
                .into(),
        )
    })?;
    // Claimed before the first merge, and carried through the sweep, so a pull
    // that ends meanwhile leaves what this catch-up defers.
    let inbound = engine
        .inbound
        .take()
        .unwrap_or_else(|| engine.registry.begin_inbound_sync());

    event_sink.on_sync_event(SyncEvent::Progress {
        state: "loro_snapshot_merging".into(),
        remote_device_id: remote_device_id.to_string(),
        ops_received: 0,
        ops_sent: 0,
    });

    let mut bytes_received = 0u64;
    let mut loro_msg = first_msg;
    let mut is_last = first_is_last;
    loop {
        bytes_received += loro_msg_payload_len(&loro_msg);
        merge_one_snapshot(
            pool,
            &engine,
            materializer,
            event_sink,
            remote_device_id,
            loro_msg,
            &mut merged.page_ids,
        )
        .await?;
        merged.any = true;
        if is_last {
            break;
        }
        (loro_msg, is_last) = next_snapshot_frame(recv, cancel).await?;
    }
    sweep_after_catchup(
        pool,
        &engine,
        materializer,
        event_sink,
        remote_device_id,
        inbound,
    )
    .await?;

    // The caller already resolved the identity (session id, else the
    // daemon's authenticated peer identity, logged there). Empty at this point
    // means neither source had one — the genuinely surprising case, and the one
    // that keeps a `warn!`: refuse an empty-keyed row.
    if remote_device_id.is_empty() {
        tracing::warn!(
            "loro-snapshot catch-up merged peer state but carried no remote device_id from \
             either the session or the daemon-supplied peer identity; refusing to key \
             peer_refs bookkeeping on an empty peer_id"
        );
        return Err(AppError::InvalidOperation(
            "loro-snapshot catch-up completed with empty remote_device_id and no \
             expected_remote_id; refusing to record peer_refs row keyed by empty string"
                .into(),
        ));
    }
    let resolved_peer_id: &str = remote_device_id;

    record_catchup_pull(pool, resolved_peer_id, engine.device_id, engine.paired_peer).await;

    tracing::info!(
        peer_id = %resolved_peer_id,
        bytes_received,
        "loro-snapshot catch-up complete: merged peer state, SQL reprojected"
    );
    Ok(())
}

/// Record a finished snapshot catch-up in `peer_refs` — the pull bookkeeping
/// both catch-up shapes share.
///
/// A catch-up only ever receives, so this advances the PULL bookkeeping exactly
/// like a normal `LoroSync` completion: `last_hash` is our own local frontier
/// and `""` is the documented "we sent nothing this session" sentinel of
/// [`peer_refs::update_on_sync_in_tx`]. No reset occurred either way, so
/// `reset_count` is NOT bumped.
///
/// Best-effort: the merge it follows has already committed (or there was none),
/// so a failed stamp is logged and the session still succeeds. A paired peer
/// whose row is gone was unpaired during the session, and is left unpaired.
async fn record_catchup_pull(
    pool: &SqlitePool,
    peer_id: &str,
    local_device_id: &str,
    paired_peer: bool,
) {
    let stamp = async {
        let last_hash = crate::sync_protocol::get_local_heads(pool)
            .await?
            .into_iter()
            .find(|h| h.device_id == local_device_id)
            .map(|h| h.hash)
            .unwrap_or_default();
        let mut tx =
            agaric_store::db::begin_immediate_logged(pool, "snapshot_catchup_record_pull").await?;
        if !paired_peer {
            peer_refs::upsert_peer_ref_in_tx(&mut tx, peer_id).await?;
        }
        let written = peer_refs::update_on_sync_in_tx(&mut tx, peer_id, &last_hash, "").await;
        if crate::sync_protocol::still_paired(paired_peer, peer_id, written)? {
            tx.commit().await?;
        }
        Ok::<(), AppError>(())
    };
    if let Err(e) = stamp.await {
        tracing::warn!(
            peer_id = %peer_id,
            error = %e,
            "snapshot catch-up: failed to record the pull in peer_refs (non-fatal)"
        );
    }
}

/// Boot-time sweep of orphaned snapshot-receive temp files.
///
/// An older build streamed each in-flight catch-up blob into a
/// `<app_data_dir>/snapshot-recv-<ulid>.tmp` file, and a process death
/// mid-receive stranded the temp — up to 256 MB — directly in
/// `app_data_dir` with no other GC path reclaiming it. No build produces one
/// now; this sweep runs so a vault carried over from one that did is not
/// left holding the orphan forever.
///
/// It removes every `snapshot-recv-*.tmp` file directly under
/// `app_data_dir`. It is deliberately called **once at startup, before
/// the sync daemon begins accepting inbound connections**, which is what
/// makes an unconditional delete (no age gate) safe: at boot no receive
/// can be in flight yet, so every matching file is by construction an
/// orphan left by a previous process — there is no live temp to race.
///
/// Best-effort: an unreadable `app_data_dir` or an individual unlink
/// failure is logged and skipped so boot never fails on cleanup. Returns
/// the number of files removed (used by tests and boot logging).
pub fn sweep_orphaned_snapshot_temps(app_data_dir: &Path) -> usize {
    let rd = match std::fs::read_dir(app_data_dir) {
        Ok(rd) => rd,
        Err(e) => {
            tracing::warn!(
                dir = %app_data_dir.display(),
                error = %e,
                "snapshot-temp sweep: could not read app_data_dir; skipping",
            );
            return 0;
        }
    };

    let mut removed = 0usize;
    for entry in rd.filter_map(Result::ok) {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        // Match the exact prefix + suffix the receive path produced so we
        // never touch an unrelated file.
        if !(name.starts_with("snapshot-recv-") && name.ends_with(".tmp")) {
            continue;
        }
        // Only unlink regular files — never recurse into or remove a
        // directory that happens to match the name pattern.
        match entry.file_type() {
            Ok(ft) if ft.is_file() => {}
            _ => continue,
        }
        let path = entry.path();
        match std::fs::remove_file(&path) {
            Ok(()) => {
                removed += 1;
                tracing::debug!(path = %path.display(), "swept orphaned snapshot temp");
            }
            Err(e) => tracing::warn!(
                path = %path.display(),
                error = %e,
                "snapshot-temp sweep: failed to remove orphan",
            ),
        }
    }

    if removed > 0 {
        tracing::info!(removed, "swept orphaned snapshot-recv temp files at boot");
    }
    removed
}

// ===========================================================================
// Tests
// ===========================================================================

// `snapshot_transfer_tests.rs` is hosted app-side by the
// `sync_daemon` shim (`src/sync_daemon/mod.rs`) — it references app-only
// `Materializer` / `recovery`, so the declaration lives in the app crate.
