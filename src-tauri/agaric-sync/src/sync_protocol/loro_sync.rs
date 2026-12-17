//! Loro-based sync push + apply helpers.
//!
//! ## Module layout
//!
//! * [`prepare_outgoing`] — sender side. Given a peer's last-known
//!   version vector (or `None` for initial sync), produce a
//!   [`super::loro_sync_types::LoroSyncMessage`] carrying either a
//!   full snapshot or an incremental update.
//! * [`apply_remote`] — receiver side. Given a parsed
//!   [`super::loro_sync_types::LoroSyncMessage`], import the bytes
//!   into the per-space engine and project every changed block into
//!   the SQL `blocks` table inside a single transaction.  Returns an
//!   [`ApplyOutcome`] discriminating between successful import and a
//!   snapshot-fallback request (see below).
//!
//! ## Snapshot-fallback path
//!
//! Before importing a [`LoroSyncMessage::Update`], [`apply_remote`]
//! verifies that the peer's declared `from_vv` is **reachable** from
//! our current `oplog_vv()`: for every `(peer_id, counter)` entry in
//! `from_vv`, our local vv has an entry for the same `peer_id` with a
//! counter `>=` the peer's.  If any entry is missing or our counter
//! lags, the update cannot be applied without losing ops — Loro would
//! otherwise surface this as an opaque decode error from
//! `import_with_changed_blocks`.
//!
//! On a miss, [`apply_remote`] short-circuits **before** the engine
//! import and returns [`ApplyOutcome::SnapshotFallbackRequested`].  The
//! orchestrator translates that into a [`super::types::SyncMessage::ResetRequired`],
//! which the daemon layer's snapshot catch-up sub-flow
//! ([`crate::sync_daemon::snapshot_transfer`]) already handles —
//! identical to the first-time-pairing / log-compacted path.
//!
//! #1054: the boot-replay path ([`replay_inbox_row`]) mirrors this same
//! gate. A leftover write-ahead inbox slot stores only `(space_id, bytes)`
//! (no `from_vv`), so it recovers the update's causal base from the blob's
//! own `partial_start_vv` (via [`agaric_engine::loro::engine::LoroEngine::unreachable_update_in_blob`])
//! and, on a miss, DROPs the slot — rather than importing unconditionally and
//! leaving an opaque-error poison row that re-fails at every boot. The next
//! live sync session re-detects the gap in [`apply_remote`] and routes into
//! the snapshot catch-up. Snapshot-shaped slots stay safe to import
//! unconditionally.

use sqlx::SqlitePool;

use crate::sync_protocol::loro_sync_types::{LORO_SYNC_PROTOCOL_VERSION, LoroSyncMessage};
use agaric_core::error::AppError;
use agaric_engine::loro::registry::{InboundSync, LoroEngineRegistry};
use agaric_store::space::SpaceId;
use loro::{Counter, PeerID, VersionVector};

/// #2188 — run a CPU-bound CRDT encode/decode closure so it does not stall the
/// async reactor while holding the per-space engine mutex (#2205 sharded the
/// old process-global registry mutex: the long lock is now scoped to ONE
/// space, so only same-space work waits behind the encode — but the reactor
/// worker would still be pinned without this helper).
///
/// On a **multi-thread** tokio runtime (production: tauri's default async
/// runtime + the daemon's `tokio::spawn`) this delegates to
/// [`tokio::task::block_in_place`], which tells the runtime this worker is about
/// to block so a sibling worker can take over the reactor for the duration. The
/// closure still runs inline on THIS thread, so the owned engine guard
/// (`!Send`) it acquires and holds across the encode is fine, and — critically —
/// `block_in_place` does NOT release that lock: atomicity vs concurrent mutation
/// is exactly as before, we merely stop pinning the reactor.
///
/// `block_in_place` PANICS on a **current-thread** runtime, which the sync
/// integration tests (`#[tokio::test]`) and the `agaric-mcp` binary use. On that
/// flavor there is no sibling worker to hand the reactor to anyway, so we simply
/// run the closure inline — identical behaviour to the pre-#2188 code. This
/// keeps the optimisation where it helps (production is always multi-thread)
/// without introducing a panic on the current-thread paths.
#[inline]
fn cpu_block_in_place<T>(f: impl FnOnce() -> T) -> T {
    use tokio::runtime::{Handle, RuntimeFlavor};
    match Handle::try_current().map(|h| h.runtime_flavor()) {
        Ok(RuntimeFlavor::MultiThread) => tokio::task::block_in_place(f),
        // Current-thread runtime (tests / agaric-mcp) or no runtime at all:
        // `block_in_place` would panic, so run the closure inline.
        _ => f(),
    }
}

/// How long [`export_settled`] waits for an open transaction: as long as a
/// writer waits for the write lock that transaction holds.
const EXPORT_SETTLE: std::time::Duration = std::time::Duration::from_secs(5);

/// Run `export` on `space_id`'s engine once no transaction holds an engine
/// write it may yet rewind (#7457).
///
/// A command writes the engine before it commits and releases the engine lock
/// between its writes. A rollback rewinds the engine under the same peer id,
/// so the next write reuses the rolled-back op ids: a peer sent those ops
/// would keep them and drop the write that reuses their ids. The check runs
/// under the engine lock, so no transaction can open a checkpoint on this
/// space during the export; an own-peer write `export` makes there (the format
/// stamp) cannot be rewound either. A transaction still open after
/// [`EXPORT_SETTLE`] fails the export as it fails a writer.
///
/// #2188: the encode is CPU-bound under the per-space engine lock, so it runs
/// inside `cpu_block_in_place`.
async fn export_settled<T>(
    registry: &LoroEngineRegistry,
    space_id: &SpaceId,
    device_id: &str,
    mut export: impl FnMut(&mut agaric_engine::loro::engine::LoroEngine) -> T,
) -> Result<T, AppError> {
    let deadline = tokio::time::Instant::now() + EXPORT_SETTLE;
    loop {
        let exported = cpu_block_in_place(|| {
            registry.with_engine(space_id, device_id, |engine| {
                (!registry.has_open_checkpoint()).then(|| export(engine))
            })
        })?;
        if let Some(exported) = exported {
            return Ok(exported);
        }
        if tokio::time::Instant::now() >= deadline {
            tracing::warn!(
                space_id = %space_id.as_str(),
                "loro_sync: a transaction held an engine write open; nothing exported"
            );
            return Err(AppError::PoolTimedOut);
        }
        tokio::time::sleep(std::time::Duration::from_millis(1)).await;
    }
}

/// Outcome of [`apply_remote`].  Discriminates between a successful
/// engine import and a `from_vv`-unreachable snapshot-fallback signal.
///
/// Callers (the orchestrator) must `match` on this to
/// decide whether to transition into `Complete` (after a successful
/// import) or `ResetRequired` (to trigger the snapshot catch-up
/// sub-flow at the daemon layer).
#[derive(Debug, Clone)]
pub enum ApplyOutcome {
    /// The message was imported into the engine (and, for Update /
    /// Snapshot variants, projected into SQL).  Carries the targeted
    /// [`SpaceId`] so the caller can invalidate per-space caches, plus the
    /// set of block ids the import actually changed.
    ///
    /// #421: `changed_blocks` is exactly the id set `apply_remote` already
    /// computed (via `import_with_changed_blocks`) and used to drive the
    /// per-block SQL projection. Surfacing it lets the orchestrator reindex
    /// FTS for just those blocks (`UpdateFtsBlock`) instead of a full
    /// O(vault) `RebuildFtsIndex` on every inbound sync message.
    Imported {
        /// Per-space scope of the imported message.
        space_id: SpaceId,
        /// Block ids the import changed (may be empty for a no-op import).
        /// A block the import took out of the doc is not among them: its
        /// rows wait for [`sweep_deferred_purges`] (#5712).
        changed_blocks: Vec<agaric_core::ulid::BlockId>,
        /// #1071: the deduped set of owning *page* ids (page-root block ids)
        /// the changed blocks belong to. Resolved from the committed
        /// `parent_id`/`block_type` chain right after the projection tx (a
        /// page block resolves to itself). The orchestrator threads these
        /// out via [`crate::sync_events::SyncEvent::Complete`] so the
        /// frontend can reload ONLY the affected page stores instead of
        /// every mounted BlockTree. May be empty when no blocks changed or
        /// when a changed block has no resolvable page ancestor (orphan /
        /// cross-doc ordering) — the frontend falls back to a full reload
        /// when the set is empty.
        changed_page_ids: Vec<String>,
        /// #6561: the Trash pages this import created for blocks its purge
        /// would have taken; the caller reports them with
        /// [`local_text_kept_report`].
        kept: Vec<agaric_engine::loro::engine::KeptLocalText>,
    },
    /// The message was a [`LoroSyncMessage::Update`] whose `from_vv`
    /// is not reachable from our current `oplog_vv()` — applying the
    /// delta would yield an incoherent CRDT state.  The engine import
    /// was **not** attempted; callers should request a fresh snapshot
    /// from the peer (the orchestrator translates this into
    /// [`super::types::SyncMessage::ResetRequired`]).
    SnapshotFallbackRequested {
        /// Per-space scope of the rejected message.
        space_id: SpaceId,
        /// Human-readable reason — surfaced in `SyncEvent::Error` /
        /// `SyncMessage::ResetRequired::reason` for log + telemetry.
        reason: String,
    },
}

/// Internal: classify whether a peer's `from_vv` (encoded) is
/// reachable from our local `oplog_vv()` (encoded).
///
/// "Reachable" — for every `(peer_id, counter)` entry in the peer's
/// vv, our local vv has an entry for the same `peer_id` with a
/// counter `>=` the peer's.  An entry the peer has at counter `c > 0`
/// that we lack entirely is **also** unreachable (we have zero ops
/// from that peer, the peer believes we have `c`).
///
/// Returns `Ok(None)` for reachable; `Ok(Some(reason))` for
/// unreachable with a human-readable diagnostic.  Decode failures on
/// either side surface as [`AppError::Validation`] — a malformed vv
/// on the wire is a protocol error, distinct from a clean miss.
pub fn classify_from_vv_reachability(
    local_encoded: &[u8],
    peer_encoded: &[u8],
) -> Result<Option<String>, AppError> {
    let local_vv = VersionVector::decode(local_encoded).map_err(|e| {
        AppError::validation(format!(
            "loro_sync: decode local oplog_vv for reachability check: {e}",
        ))
    })?;
    let peer_vv = VersionVector::decode(peer_encoded).map_err(|e| {
        AppError::validation(format!(
            "loro_sync: decode peer from_vv for reachability check: {e}",
        ))
    })?;

    // VersionVector derefs to FxHashMap<PeerID, Counter>; the
    // contract is "every peer entry in `peer_vv` must be matched by
    // an entry in `local_vv` whose counter is >=".  A `0` counter on
    // the peer side carries no ops and is trivially reachable; treat
    // it as a no-op to avoid spurious misses against fresh peers.
    for (peer_id, &peer_counter) in peer_vv.iter() {
        if peer_counter == 0 {
            continue;
        }
        match local_vv.get(peer_id) {
            Some(&local_counter) if local_counter >= peer_counter => continue,
            Some(&local_counter) => {
                return Ok(Some(format!(
                    "peer's from_vv requires peer={peer_id} counter>={peer_counter}, \
                     local oplog_vv has counter={local_counter}",
                )));
            }
            None => {
                return Ok(Some(format!(
                    "peer's from_vv requires peer={peer_id} counter>={peer_counter}, \
                     local oplog_vv has no entry for that peer",
                )));
            }
        }
    }
    Ok(None)
}

/// Build the next outgoing [`LoroSyncMessage`] for `space_id`.
///
/// * `peer_vv == None` — initial sync; the sender produces a full
///   snapshot via [`agaric_engine::loro::engine::LoroEngine::export_snapshot`].
///   Receiver's [`apply_remote`] imports unconditionally.
/// * `peer_vv == Some(vv)` — incremental sync; the sender produces
///   an update covering ops added since the peer's vv via
///   [`agaric_engine::loro::engine::LoroEngine::export_update_since`].  The
///   receiver imports against its existing engine state.
///
/// `device_id` is the sender's own [`crate::device`] identity — the
/// registry uses it to lazy-instantiate the engine if this is the
/// first call for `space_id` since process boot.  Production callers
/// pass the process-stable UUID-v4 from `crate::device`.
///
/// # #1257 — sync-export freshness gate
///
/// Returns `Ok(None)` when the engine is **stale** relative to SQL for
/// this space, the one repair below did not settle it, and the round MUST
/// emit no payload (the caller skips the space and reports it).
/// `Ok(Some(msg))` is the happy path.
///
/// ## Why per-block `deleted_at` reconciliation, not a vv freshness gate
///
/// The engine tombstones rather than removes on delete
/// ([`LoroEngine::apply_delete_block`](agaric_engine::loro::engine::LoroEngine::apply_delete_block)
/// sets the
/// `deleted_at` meta but the node survives in the `LoroDoc` and is still
/// exported). The hazard a future eager-local-apply introduces is a
/// *divergence* where SQL has soft-deleted a block but the engine still
/// holds it as live — so `prepare_outgoing` would export a block SQL
/// considers gone.
///
/// An op-log-head vv gate cannot detect this. `version_vector()` /
/// `oplog_vv()` are Loro `(PeerID, Counter)` coordinates — the SAME
/// coordinate system the receive-side `classify_from_vv_reachability`
/// uses, so a vv gate would *type-check*. But the divergence is not
/// expressible in vv terms: a block soft-deleted in SQL *only* (the
/// eager-apply gap) produces NO change to the engine's `oplog_vv` — the
/// engine never observed a delete op for it. The engine frontier and the
/// committed op-log head stay byte-identical while SQL and the engine
/// disagree about that block's liveness. The vv gate is therefore
/// structurally blind to exactly the hazard we must catch.
///
/// So the gate reconciles per-block: take the set of blocks the engine
/// would export as LIVE (`live_block_ids()`) and ask SQL which of them are
/// soft-deleted (`deleted_at IS NOT NULL`). If ANY engine-live block is
/// SQL-deleted, the engine is stale for this space: mirror SQL's tombstones
/// onto it once (`mirror_sql_tombstones_onto_engine`, #6565). A space that
/// does not settle is refused (return `Ok(None)`, log).
///
/// Sender-side helper.
///
/// # #2040 — soft-deleted-id read hoisted out of the per-space loop
///
/// `sql_deleted` is the vault-wide set of SQL-soft-deleted block ids
/// (`deleted_at IS NOT NULL`). It is read ONCE per sync round by the caller
/// (`super::session_state_machine::SyncOrchestrator::head_exchange_outgoing_loro` via
/// [`read_sql_soft_deleted_ids`]) and threaded through every per-space
/// `prepare_outgoing` call. Previously each call re-ran the same full-vault
/// `SELECT id FROM blocks WHERE deleted_at IS NOT NULL` into a fresh
/// `HashSet`, so S spaces meant S identical full-vault reads every sync tick /
/// debounced change / mDNS discovery. The set is small (deletes are
/// periodically-purged tombstones) and identical across spaces in a round, so
/// sharing it is behaviour-preserving — the #1257 freshness gate still
/// intersects it against each space's engine-live set independently.
pub async fn prepare_outgoing(
    pool: &SqlitePool,
    registry: &LoroEngineRegistry,
    space_id: &SpaceId,
    device_id: &str,
    peer_vv: Option<&[u8]>,
    sql_deleted: &std::collections::HashSet<String>,
) -> Result<Option<LoroSyncMessage>, AppError> {
    // #1257 freshness gate. Snapshot the engine-live block id set under
    // the guard, then drop the guard BEFORE the SQL round-trip (the guard
    // is not `Send` across an `.await`, and the read is a pure snapshot — a
    // local write landing during the SQL round-trip is not seen until the
    // next export). Every engine access here goes through `with_engine`, so
    // an export that changes nothing leaves the space clean (#6525).
    let live_block_ids: Vec<String> =
        registry.with_engine(space_id, device_id, |engine| engine.live_block_ids())??;
    let stale: Vec<String> = live_block_ids
        .into_iter()
        .filter(|id| sql_deleted.contains(id))
        .collect();
    if !stale.is_empty() {
        let settled =
            mirror_sql_tombstones_onto_engine(pool, registry, space_id, device_id, &stale)
                .await
                .unwrap_or_else(|error| {
                    tracing::warn!(
                        space_id = %space_id.as_str(),
                        %error,
                        "loro_sync: could not mirror SQL's tombstones onto the engine"
                    );
                    false
                });
        if !settled {
            // Emit NO payload this round.
            tracing::warn!(
                space_id = %space_id.as_str(),
                device_id = %device_id,
                stale_blocks = stale.len(),
                "loro_sync: #1257 freshness gate REFUSED export — engine holds a \
                 block SQL has soft-deleted (engine stale vs SQL) and mirroring \
                 SQL's tombstone did not settle it; emitting no sync payload this round"
            );
            return Ok(None);
        }
    }

    match peer_vv {
        None => {
            // Initial sync — full snapshot. `export_snapshot` may stamp the
            // format version, an op the peer then holds; `with_engine` sees
            // the op log move and marks the space, so the stamp is saved, and
            // its delta is saved here (#6521).
            let (bytes, stamp) = export_settled(registry, space_id, device_id, |engine| {
                engine.capturing_delta(|engine| engine.export_snapshot())
            })
            .await??;
            if let Some(stamp) = &stamp
                && let Err(error) = save_stamp_delta(pool, space_id, stamp).await
            {
                // As a swept-tombstone fan-out's write stands without its row:
                // the space is marked, so the next snapshot pass saves it.
                tracing::warn!(
                    space_id = %space_id.as_str(),
                    %error,
                    "loro_sync: the export's format stamp has no loro_doc_delta row"
                );
            }
            let bytes = bytes?;
            Ok(Some(LoroSyncMessage::Snapshot {
                protocol_version: LORO_SYNC_PROTOCOL_VERSION,
                space_id: space_id.clone(),
                bytes,
            }))
        }
        Some(vv) => {
            // Incremental — export only ops since `vv`.
            let bytes = export_settled(registry, space_id, device_id, |engine| {
                engine.export_update_since(vv)
            })
            .await??;
            Ok(Some(LoroSyncMessage::Update {
                protocol_version: LORO_SYNC_PROTOCOL_VERSION,
                space_id: space_id.clone(),
                from_vv: vv.to_vec(),
                bytes,
            }))
        }
    }
}

async fn save_stamp_delta(
    pool: &SqlitePool,
    space_id: &SpaceId,
    stamp: &[u8],
) -> Result<(), AppError> {
    let mut conn = pool.acquire().await?;
    agaric_engine::loro::delta::insert_delta(&mut conn, space_id, stamp).await?;
    Ok(())
}

/// #6565: write SQL's tombstone onto the engine for each of `stale_ids`, the
/// blocks the engine holds live and the round's soft-deleted set names, so
/// the delete the user made reaches the other device. `Ok(true)` when the
/// engine then agrees with SQL about every one of them.
///
/// A tombstone written for a block the user still has would trash it on every
/// device, so three things must hold before one is written:
///
/// * **No SQL write is in flight.** The repair holds the write lock from its
///   reads to its engine write.
/// * **SQL holds the block deleted now.** `deleted_at` is re-read under the
///   lock: the round's set predates the per-space loop, and a block restored
///   since is left alone.
/// * **No inbound change for the space is unprojected.** An import writes its
///   `loro_sync_inbox` row before it touches the engine, and the row goes
///   with the projection, or to `loro_sync_quarantine` once boot replay gives
///   up on projecting it. While either holds a row the engine may hold a
///   peer's restore that SQL has yet to see, where SQL is the stale side, so
///   nothing is written and the space stays refused.
///
/// The tombstones are in no op log, so the space is saved before the caller
/// exports them: after a crash the engine would otherwise mint its next op
/// under an id the peer already holds, and the peer would drop that op. A
/// failed save refuses this round only. The space stays dirty for the
/// periodic save, and a later round exports whether or not that has run.
pub(super) async fn mirror_sql_tombstones_onto_engine(
    pool: &SqlitePool,
    registry: &LoroEngineRegistry,
    space_id: &SpaceId,
    device_id: &str,
    stale_ids: &[String],
) -> Result<bool, AppError> {
    let mut tx = agaric_store::db::begin_immediate_logged(pool, "sync_export_repair").await?;
    let space = space_id.as_str();
    let inbound_unprojected = sqlx::query_scalar!(
        r#"SELECT EXISTS(SELECT 1 FROM loro_sync_inbox WHERE space_id = ?1)
               OR EXISTS(SELECT 1 FROM loro_sync_quarantine WHERE space_id = ?1)
               AS "unprojected!: bool""#,
        space,
    )
    .fetch_one(&mut **tx)
    .await?;
    if inbound_unprojected {
        return Ok(false);
    }
    let ids = serde_json::to_string(stale_ids)?;
    let tombstones = sqlx::query!(
        r#"SELECT id AS "id!", deleted_at AS "deleted_at!: i64" FROM blocks
           WHERE deleted_at IS NOT NULL AND id IN (SELECT value FROM json_each(?))"#,
        ids,
    )
    .fetch_all(&mut **tx)
    .await?;
    let (mirrored, delta) = registry.with_engine(space_id, device_id, |engine| {
        engine.capturing_delta(|engine| {
            // `stale_ids` predates the wait for the lock: an import that finished
            // meanwhile can have purged or tombstoned one.
            let live: std::collections::HashSet<String> =
                engine.live_block_ids()?.into_iter().collect();
            for tombstone in tombstones.iter().filter(|t| live.contains(&t.id)) {
                engine.apply_delete_block(&tombstone.id, &tombstone.deleted_at.to_string())?;
            }
            Ok::<(), AppError>(())
        })
    })??;
    // The tombstones' delta is the one SQL write (#6521), saved for what was
    // written even when a later tombstone failed; without one the commit only
    // releases the lock.
    if let Some(delta) = &delta {
        agaric_engine::loro::delta::insert_delta(&mut tx, space_id, delta).await?;
    }
    tx.commit().await?;
    mirrored?;
    if delta.is_some()
        && agaric_engine::loro::snapshot::save_all_engines(pool, registry)
            .await
            .persisted_through
            .is_none()
    {
        return Err(AppError::Snapshot(
            "the mirrored tombstones were not saved".to_owned(),
        ));
    }
    Ok(true)
}

/// #2040: single-space convenience wrapper around [`prepare_outgoing`] that
/// reads the SQL-soft-deleted set itself (via [`read_sql_soft_deleted_ids`])
/// before delegating.
///
/// This preserves the pre-#2040 self-contained one-shot signature for callers
/// that prepare exactly ONE space (tests, the snapshot/daemon seed paths) and
/// therefore gain nothing from hoisting the read. The hot multi-space round —
/// `super::session_state_machine::SyncOrchestrator::head_exchange_outgoing_loro` —
/// reads the set ONCE and calls [`prepare_outgoing`] directly per space, so it
/// does NOT pay one full-vault read per space. Behaviour is identical to the
/// old inline read: the set is exactly what `prepare_outgoing` would have read.
pub async fn prepare_outgoing_for_pool(
    pool: &SqlitePool,
    registry: &LoroEngineRegistry,
    space_id: &SpaceId,
    device_id: &str,
    peer_vv: Option<&[u8]>,
) -> Result<Option<LoroSyncMessage>, AppError> {
    let sql_deleted = read_sql_soft_deleted_ids(pool).await?;
    prepare_outgoing(pool, registry, space_id, device_id, peer_vv, &sql_deleted).await
}

/// #2040: read the vault-wide set of SQL-soft-deleted block ids
/// (`deleted_at IS NOT NULL`) ONCE for a whole sync round.
///
/// Hoisted out of [`prepare_outgoing`] so the per-space loop does not re-run
/// this identical full-vault scan once per space. The caller
/// (`super::session_state_machine::SyncOrchestrator::head_exchange_outgoing_loro`)
/// invokes this once before iterating spaces and threads the returned set into
/// every `prepare_outgoing` call. The set is small (tombstones, periodically
/// purged); its content does not depend on the space being exported.
pub async fn read_sql_soft_deleted_ids(
    pool: &SqlitePool,
) -> Result<std::collections::HashSet<String>, AppError> {
    let sql_deleted: std::collections::HashSet<String> =
        sqlx::query_scalar!("SELECT id FROM blocks WHERE deleted_at IS NOT NULL")
            .fetch_all(pool)
            .await
            .map_err(|e| {
                AppError::validation(format!(
                    "loro_sync: #1257 freshness gate: read SQL soft-deleted ids: {e}"
                ))
            })?
            .into_iter()
            .collect();
    Ok(sql_deleted)
}

/// Whether the last export round reported a refused space. One device per
/// process, so one flag.
static EXPORT_REFUSAL_REPORTED: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

/// The report an export round owes the frontend for the spaces the #1257 gate
/// refused (#6523): one on every round that refused a space, and one empty
/// report on the first round after it that refused none.
pub fn export_refusal_report(refused: &[SpaceId]) -> Option<crate::sync_events::SyncEvent> {
    let reported_before =
        EXPORT_REFUSAL_REPORTED.swap(!refused.is_empty(), std::sync::atomic::Ordering::Relaxed);
    (reported_before || !refused.is_empty()).then(|| crate::sync_events::SyncEvent::ExportRefused {
        space_ids: refused.iter().map(|s| s.as_str().to_owned()).collect(),
    })
}

/// Validate the protocol version and extract `(space_id, bytes)`.  For
/// Update, also gate the import on the reachability check — if the peer's
/// `from_vv` is unreachable from our local `oplog_vv()`, break with
/// `SnapshotFallbackRequested` instead of letting
/// `import_with_changed_blocks` surface an opaque Loro decode error.
fn gate_inbound_message(
    registry: &LoroEngineRegistry,
    device_id: &str,
    message: LoroSyncMessage,
) -> Result<std::ops::ControlFlow<ApplyOutcome, (SpaceId, Vec<u8>)>, AppError> {
    match message {
        LoroSyncMessage::Snapshot {
            protocol_version,
            space_id,
            bytes,
        } => {
            if protocol_version != LORO_SYNC_PROTOCOL_VERSION {
                return Err(AppError::validation(format!(
                    "loro_sync: unsupported snapshot protocol version {protocol_version} \
                     (this build speaks {LORO_SYNC_PROTOCOL_VERSION})",
                )));
            }
            Ok(std::ops::ControlFlow::Continue((space_id, bytes)))
        }
        LoroSyncMessage::Update {
            protocol_version,
            space_id,
            from_vv,
            bytes,
        } => {
            if protocol_version != LORO_SYNC_PROTOCOL_VERSION {
                return Err(AppError::validation(format!(
                    "loro_sync: unsupported update protocol version {protocol_version} \
                     (this build speaks {LORO_SYNC_PROTOCOL_VERSION})",
                )));
            }
            // Verify peer's `from_vv` is reachable from
            // our current `oplog_vv()`.  Read the local vv off the
            // engine BEFORE the import — and BEFORE any SQL tx — so
            // a miss returns without side-effects.
            let local_vv_bytes: Vec<u8> =
                registry.with_engine(&space_id, device_id, |engine| engine.version_vector())?;
            match classify_from_vv_reachability(&local_vv_bytes, &from_vv)? {
                None => {
                    // Reachable — fall through to the import.
                }
                Some(reason) => {
                    // #1319: feed the process-global cross-session
                    // aggregate (count + last reason/peer/space) BEFORE
                    // returning. Observability only — the control flow
                    // below (returning SnapshotFallbackRequested →
                    // snapshot catch-up) is unchanged. The per-session
                    // surfacing stays the orchestrator's `SyncEvent::Error`
                    // / `ResetRequired` line.
                    super::snapshot_fallback_metrics::record(device_id, space_id.as_str(), &reason);
                    return Ok(std::ops::ControlFlow::Break(
                        ApplyOutcome::SnapshotFallbackRequested { space_id, reason },
                    ));
                }
            }
            Ok(std::ops::ControlFlow::Continue((space_id, bytes)))
        }
    }
}

/// Apply an incoming [`LoroSyncMessage`] to the local engine and
/// project the changed blocks to SQL.
///
/// Returns an [`ApplyOutcome`]:
///
/// * [`ApplyOutcome::Imported`] — engine import + SQL projection
///   succeeded; the carried [`SpaceId`] lets the caller invalidate
///   per-space caches (FE event emission, agenda recompute, etc.).
/// * [`ApplyOutcome::SnapshotFallbackRequested`] — the
///   message was a [`LoroSyncMessage::Update`] whose `from_vv` is
///   ahead of (or concurrent with) our `oplog_vv()`.  The engine
///   import is **not** attempted; the caller MUST request a fresh
///   snapshot from the peer (orchestrator emits
///   [`super::types::SyncMessage::ResetRequired`] for this).
///
/// Atomicity contract: the engine import happens **before** the SQL
/// transaction. A crash between the two leaves the engine ahead of
/// SQL; boot crash recovery reconciles by re-running projection over
/// each engine block.
///
/// #3213 / #3194 / #535: the write-ahead inbox slot this writes is cleared only
/// if the post-import `oplog_vv()` actually reached the frontier the blob
/// DECLARED (`ImportBlobMetadata::partial_end_vv`, recovered together with the
/// #792 fork verdict by `LoroEngine::screen_inbound_blob`). `LoroDoc::import`
/// returns `Ok` even when it parked part of the payload in `pending_changes`
/// for missing deps: those ops are in neither the op-log nor SQL, so the slot
/// holds their only copy and must survive for a boot replay. An
/// [`ApplyOutcome::Imported`] therefore no longer implies "the slot is gone" —
/// it reports what was projected, which is exactly what the caller's cache/FTS
/// fan-out needs. Retention of a kept slot is unbounded by design; see the
/// "Kept slots are retained without bound" section on `import_and_project`.
pub async fn apply_remote(
    pool: &SqlitePool,
    registry: &LoroEngineRegistry,
    device_id: &str,
    message: LoroSyncMessage,
) -> Result<ApplyOutcome, AppError> {
    let (space_id, bytes) = match gate_inbound_message(registry, device_id, message)? {
        std::ops::ControlFlow::Continue(accepted) => accepted,
        std::ops::ControlFlow::Break(outcome) => return Ok(outcome),
    };

    // #792: own-peer fork guard — runs for BOTH Snapshot and Update,
    // BEFORE the write-ahead inbox insert (a forked blob must never be
    // persisted for boot replay) and BEFORE the engine import. A vault
    // that went through a pre-epoch snapshot RESET re-minted ops under
    // its old deterministic PeerID; the peer still holds the pre-reset
    // ops under the same id, so an inbound blob can carry "our" ops at
    // counters beyond what our doc holds. Importing it makes loro skip
    // the overlapping counter range and apply the rest against the
    // wrong causal prefix — panicking inside loro-internal 1.12 (debug
    // assertions) or silently corrupting state (release). Short-circuit
    // into the snapshot-fallback path instead: the daemon-level
    // catch-up merges the peer's Loro snapshot (#2503). The SQL RESET
    // that used to run here also bumped the peer-id epoch; #4699 deleted
    // it, and the Loro merge does not bump anything.
    //
    // #3213: the same decode also recovers the frontier this blob DECLARES,
    // which becomes the condition for deleting its write-ahead slot below —
    // one `decode_import_blob_meta` for both facts (see
    // `LoroEngine::screen_inbound_blob`).
    let screen = registry.with_engine(&space_id, device_id, |engine| {
        engine.screen_inbound_blob(&bytes)
    })?;
    if let Some(reason) = screen.fork {
        tracing::warn!(
            space_id = %space_id,
            reason = %reason,
            "loro_sync: inbound blob forks our own (peer,counter) space (#792); \
             requesting snapshot fallback instead of importing"
        );
        return Ok(ApplyOutcome::SnapshotFallbackRequested { space_id, reason });
    }

    // #535: write-ahead inbox. Durably persist the raw incoming bytes in
    // their OWN committed tx BEFORE the engine import. If a crash strikes
    // after the engine import + Loro persist but before the SQL projection
    // commits (the data-loss window this issue closes), this row survives;
    // boot recovery (`crate::recovery::replay_sync_inbox`) replays it. The
    // matching DELETE lives inside the Phase-2 projection tx in
    // `import_and_project`, so the slot is cleared atomically with the SQL
    // projection. Re-import on replay is idempotent (Loro import is
    // idempotent; SQL projections are upserts) and bypasses the
    // reachability gate, so only `space_id` + raw bytes are stored.
    //
    // NOTE: a reachability miss above returns WITHOUT writing the inbox —
    // no import is attempted there, so there is nothing to replay.
    // `agaric_store::db::now_ms()` — wall-clock epoch-ms, same helper the rest of
    // the ms-timestamp schema uses (0079/0082).
    let created_at = agaric_store::db::now_ms();
    let space_id_str = space_id.as_str();
    let inbox_id: i64 = sqlx::query_scalar!(
        "INSERT INTO loro_sync_inbox (space_id, bytes, created_at) \
         VALUES (?, ?, ?) RETURNING id",
        space_id_str,
        bytes,
        created_at,
    )
    .fetch_one(pool)
    .await?;

    // #3213: bind the slot to the frontier its blob declared, so the delete
    // below is conditional on the op-log actually having reached it.
    let require_covered = [(inbox_id, screen.declared_end_vv)];

    let projected = import_and_project(
        pool,
        registry,
        device_id,
        &space_id,
        agaric_engine::loro::engine::ImportPayload::Single(&bytes),
        &[inbox_id],
        // Live apply: the engine import delta carries the purged set, so no
        // tombstone is threaded in here (it is WRITTEN by import_and_project,
        // #2292). Only the recovery replay path supplies a recovered set.
        &[],
        // #3213 (closes #3194's residual gap on this path): the live path runs
        // no batch gate, so the delete condition comes from the BLOB — the
        // `partial_end_vv` that `screen_inbound_blob` decoded above, which is
        // the very frontier the batch gate hands back in
        // `ReplayBlobGate::Accept { end_vv }`. If the import parks part of this
        // payload in `pending_changes` (missing deps), or the blob is internally
        // gapped, the post-import `oplog_vv()` falls short of that frontier and
        // this durable slot SURVIVES for a boot replay instead of being deleted
        // as the only copy of content SQL never received (#535).
        //
        // An empty `declared_end_vv` (a blob carrying no ops, or one whose
        // metadata would not decode) demands nothing, so such blobs clear
        // exactly as they did before.
        &require_covered,
        InboundDeliveryKind::Live,
    )
    .await;
    // #7065: a replay of these bytes is refused the same way, and the peer
    // sends them again on every retry, so the slot would only pile up.
    if projected
        .as_ref()
        .is_err_and(agaric_engine::loro::engine::is_used_op_id)
    {
        sqlx::query!("DELETE FROM loro_sync_inbox WHERE id = ?", inbox_id)
            .execute(pool)
            .await?;
    }
    let (changed_blocks, kept) = projected?;

    // #1071: resolve the owning page id of every changed block so the
    // orchestrator can thread a targeted-invalidation set out via
    // `SyncEvent::Complete`. Runs AFTER `import_and_project`'s projection tx
    // committed, so the `parent_id`/`block_type` chain it walks reflects the
    // ops just applied.
    let changed_page_ids = resolve_changed_page_ids(pool, &changed_blocks).await?;

    // #421: hand the changed-block set to the caller so it can drive a
    // targeted FTS reindex (per-block `UpdateFtsBlock`) instead of a full
    // O(vault) rebuild. The set is moved out here (last use).
    Ok(ApplyOutcome::Imported {
        space_id,
        changed_blocks,
        changed_page_ids,
        kept,
    })
}

/// An import that changed, purged and retyped nothing (#2264).
fn is_noop_diff(
    changed: &[agaric_core::ulid::BlockId],
    purged: &[agaric_core::ulid::BlockId],
    def_keys: &[String],
    tag_scope: &agaric_engine::loro::engine::TagScope,
) -> bool {
    changed.is_empty()
        && purged.is_empty()
        && def_keys.is_empty()
        && matches!(tag_scope, agaric_engine::loro::engine::TagScope::Subtrees(roots) if roots.is_empty())
}

/// #6561: the ops that keep a block are in no op log, so the space is saved
/// before a concurrent session can export them, as for a mirrored tombstone
/// ([`mirror_sql_tombstones_onto_engine`]). The inbox row outlives a failure.
async fn save_kept_blocks(
    pool: &SqlitePool,
    registry: &LoroEngineRegistry,
    kept: &[agaric_engine::loro::engine::KeptLocalText],
) -> Result<(), AppError> {
    if !kept.is_empty()
        && agaric_engine::loro::snapshot::save_all_engines(pool, registry)
            .await
            .persisted_through
            .is_none()
    {
        return Err(AppError::Snapshot(
            "the blocks kept from a purge were not saved".to_owned(),
        ));
    }
    Ok(())
}

/// #6561: a kept block's `page_id` named the purged page until now, and the
/// sweep deletes that page before any cache rebuild restamps the block.
async fn restamp_kept_pages(
    tx: &mut sqlx::SqliteConnection,
    kept: &[agaric_engine::loro::engine::KeptLocalText],
) -> Result<(), AppError> {
    for page in kept {
        agaric_store::block_descendants::rederive_page_and_space_ids(tx, page.page_id.as_str())
            .await?;
    }
    Ok(())
}

/// #6561: the notice for the Trash pages an import created, `None` when it
/// kept nothing.
pub fn local_text_kept_report(
    kept: &[agaric_engine::loro::engine::KeptLocalText],
) -> Option<crate::sync_events::SyncEvent> {
    (!kept.is_empty()).then(|| crate::sync_events::SyncEvent::LocalTextKept {
        page_titles: kept.iter().map(|page| page.title.clone()).collect(),
    })
}

/// #1071: resolve the deduped set of owning *page* ids (page-root block ids)
/// for `changed_blocks`, walking the committed `parent_id` chain in SQL.
///
/// A page block resolves to itself (`page_id = id` invariant, migration
/// 0073). The recursive CTE mirrors `agaric_store::cache::page_id`'s ancestor walk
/// (Invariant #9 `depth < 100` runaway guard) but is scoped to just the
/// changed-block id set instead of the whole vault — bounded by the number of
/// blocks one inbound sync message actually touched.
///
/// Blocks with no resolvable page ancestor (orphans, or cross-doc ordering
/// where the page block has not yet arrived) contribute no id; the result may
/// therefore be empty even when `changed_blocks` is not. The frontend treats
/// an empty set as "fall back to a full reload", so a missed resolution
/// degrades to the old behaviour rather than dropping an update.
pub async fn resolve_changed_page_ids(
    pool: &SqlitePool,
    changed_blocks: &[agaric_core::ulid::BlockId],
) -> Result<Vec<String>, AppError> {
    if changed_blocks.is_empty() {
        return Ok(Vec::new());
    }

    // Walk each seed block up its parent chain until a `page` row is hit
    // (or an orphan dead-ends it). `WHERE a.cur_type != 'page'` stops the
    // recursion as soon as the page root is reached, so a page block seeded
    // directly resolves to itself at depth 0.
    //
    // The walk is depth-UNBOUNDED. Each batch keeps invariant #9
    // (`a.depth < 100` in the recursive arm) and additionally returns the
    // cap-boundary rows (`depth = 100`, non-page), which seed the NEXT
    // batch — so a block arbitrarily deep below its page (a merged sync
    // tree can legally exceed the local depth bound) still resolves its
    // owning page instead of silently never invalidating it. The `visited`
    // set guarantees termination even on a corrupted (cyclic) chain. Seeds
    // bind as ONE json_each parameter (no MAX_SQL_PARAMS chunking needed).
    // depth<100: DESCENDANT_DEPTH_CAP, see block_descendants
    const RESOLVE_SQL: &str = "WITH RECURSIVE ancestors(cur_id, cur_type, depth) AS ( \
         SELECT b.id, b.block_type, 0 FROM blocks b \
         WHERE b.id IN (SELECT value FROM json_each(?1)) \
         UNION ALL \
         SELECT parent.id, parent.block_type, a.depth + 1 \
         FROM ancestors a \
         JOIN blocks child ON child.id = a.cur_id \
         JOIN blocks parent ON parent.id = child.parent_id \
         WHERE a.cur_type != 'page' \
           AND a.depth < 100 \
     ) \
     SELECT DISTINCT cur_id, cur_type FROM ancestors \
     WHERE cur_type = 'page' OR depth = 100";

    let mut page_ids: Vec<String> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut frontier: Vec<String> = changed_blocks
        .iter()
        .map(|b| b.as_str().to_string())
        .collect();
    let mut visited: std::collections::HashSet<String> = frontier.iter().cloned().collect();
    let mut rounds: u32 = 0;
    while !frontier.is_empty() {
        rounds += 1;
        let payload = serde_json::Value::from(std::mem::take(&mut frontier)).to_string();
        // dynamic-sql: recursive ancestor CTE with a json_each seed list;
        // not expressible as a compile-checked `query!` form. #646.
        let rows: Vec<(String, String)> = sqlx::query_as(RESOLVE_SQL)
            .bind(&payload)
            .fetch_all(pool)
            .await?;
        for (cur_id, cur_type) in rows {
            if cur_type == "page" {
                if seen.insert(cur_id.clone()) {
                    page_ids.push(cur_id);
                }
            } else if visited.insert(cur_id.clone()) {
                // Cap-boundary row: continue the walk from it next round.
                frontier.push(cur_id);
            }
        }
    }
    if rounds > 1 {
        tracing::warn!(
            rounds,
            changed = changed_blocks.len(),
            "changed-page resolution crossed the depth-100 ancestor-CTE cap; \
             continued in batches (merged sync tree deeper than the local \
             depth bound — R27)",
        );
    }
    Ok(page_ids)
}

/// #4083 — name the rows behind a `(code: 787) FOREIGN KEY constraint failed`
/// raised by the inbound projection tx.
///
/// SQLite's foreign-key error names neither the table, the column, nor the row:
/// it reaches the caller as `AppError::Database` carrying nothing but the code,
/// which is how this bug survived until a live two-device pairing produced it.
/// Every `parent_id` the tx tried to write is known here, so re-check each one
/// against the (rolled-back, i.e. pre-transaction) `blocks` table and log the
/// dangling edges.
///
/// Diagnostics only: it never changes the outcome — the caller propagates the
/// original error either way. An empty `dangling_parent_edges` on a genuine 787
/// **with no failed probes** is itself informative: it means the violation came
/// from something other than a changed block's parent (a `page_id` edge, or a
/// Pass D purge whose deleted row was still referenced).
///
/// # Why the probe failures are counted (#4107)
///
/// The probes run against `pool` immediately after the failed `tx.commit()`,
/// while sqlx's drop-queued `ROLLBACK` for that transaction may not have run
/// yet — and SQLite admits one writer, so a probe taking a different pooled
/// connection can come back `SQLITE_BUSY`. The first version swallowed each
/// probe's error with `.ok()`, which made a *failed* probe indistinguishable
/// from a parent that is genuinely absent: `.ok().flatten()` turned an `Err`
/// into the same `None` a genuinely-absent parent produces, so every failed
/// probe was pushed onto the list as a dangling edge regardless of whether
/// the parent actually existed. The list could come back with edges that were never
/// established to be dangling at all, and "N dangling edges found" would
/// send the reader chasing parents that are actually fine. That is worse
/// than admitting ignorance, because it invites a wrong conclusion at the
/// moment someone is already confused.
///
/// The failures are counted and logged instead of retried. Retrying would mean
/// blocking the apply path on a rollback that has no deadline, for a line in a
/// log; "0 dangling edges, 3 probes failed" is enough to tell the reader the
/// list is not an answer. Ordering the rollback ahead of the probes is likewise
/// not available from here: `tx` was consumed by the failed `commit`, so its
/// connection is already on its way back to the pool.
async fn report_parent_fk_violation(
    pool: &SqlitePool,
    space_id: &SpaceId,
    parent_edges: &[(&str, &str)],
    err: &sqlx::Error,
) {
    // Only the FK code pays for the probes below; every other failure (busy,
    // I/O, …) keeps its own reporting.
    let is_fk_violation = err
        .as_database_error()
        .and_then(sqlx::error::DatabaseError::code)
        .is_some_and(|code| code == "787");
    if !is_fk_violation {
        return;
    }
    let probe = probe_parent_edges(pool, parent_edges).await;
    tracing::error!(
        space_id = space_id.as_str(),
        edges_checked = parent_edges.len(),
        dangling_parent_edges = ?probe.dangling,
        probes_failed = probe.probes_failed,
        // Field name kept from #4107 so the log schema is stable. Since #4111
        // the probe is one batched statement, so this is THE error behind
        // `probes_failed`, not a sample of several.
        first_probe_error = probe.first_error.as_deref().unwrap_or(""),
        error = %err,
        "#4083: the inbound projection rolled back on a foreign-key violation; \
         these `blocks.parent_id` edges point at ids the local `blocks` table \
         does not hold. An empty list means the violating reference was not a \
         changed block's parent — but ONLY when `probes_failed` is 0; a non-zero \
         count means this list is incomplete by that many edges and says nothing \
         about them either way (#4107)"
    );
}

/// What [`probe_parent_edges`] could and could not establish.
///
/// The two fields are deliberately separate facts: `dangling` is what the probes
/// *found*, `probes_failed` is how much of the answer is missing. Collapsing
/// them — the pre-#4107 shape, where a failed probe was `.ok().flatten()`-ed
/// into `None` and appended to `dangling` the same as a genuinely absent
/// parent — fabricates dangling edges that were never established.
#[derive(Debug, Default, PartialEq, Eq)]
struct ParentEdgeProbe {
    /// `"{block_id} -> {parent_id}"` for every edge whose parent the `blocks`
    /// table does not hold.
    dangling: Vec<String>,
    /// How many EDGES could not be probed to an answer. Every one of these is
    /// an edge that is absent from `dangling` without being known to be
    /// present. Since #4111 the probe is a single batched statement, so this is
    /// all-or-nothing: 0, or every edge.
    probes_failed: usize,
    /// The probe error, so the log says *why* rather than only how many. Named
    /// `first_` from when the probe was a loop (#4107); with one batched
    /// statement (#4111) there is only ever one error, and it explains all
    /// `probes_failed` edges rather than sampling them.
    first_error: Option<String>,
}

/// #4099 — how many probe STATEMENTS [`absent_block_ids`] has executed.
///
/// Mirrors `agaric_engine::loro::projection::reproject_call_spy`: the property
/// under test is a round-trip COUNT, which nothing else in the process can
/// observe. Read as a before/after delta by the tests, and `#[cfg(test)]` so it
/// does not exist in a release build. (nextest runs each test in its own
/// process, so the counter is not shared across concurrent tests.)
///
/// The bump lives in [`execute_absent_probe`] — the single place the probe
/// statement is executed — and NOT at the top of [`absent_block_ids`]. A
/// counter incremented once per *call* would read `1` however many round-trips
/// that call made (a chunking loop, say), so it would pass on exactly the N+1
/// shape #4099 removed; bound to the execution it cannot.
#[cfg(test)]
mod probe_statement_spy {
    use std::sync::atomic::{AtomicUsize, Ordering};
    static STATEMENTS: AtomicUsize = AtomicUsize::new(0);
    pub(super) fn bump() {
        STATEMENTS.fetch_add(1, Ordering::Relaxed);
    }
    pub(super) fn count() -> usize {
        STATEMENTS.load(Ordering::Relaxed)
    }
}

/// Which of `ids` the `blocks` table does **not** hold — in ONE statement
/// (#4099 / #4111).
///
/// Both callers used to ask this question with a `SELECT 1 FROM blocks WHERE
/// id = ?` per id: the #4083 ancestor backfill (once per untouched ancestor
/// candidate) and the 787 diagnostic (once per `parent_id` edge, where the
/// untrusted no-op fallback makes that set the WHOLE vault). Neither round-trip
/// count is bounded by anything the caller controls, and both sit on paths that
/// are already the slow one — a long offline catch-up for the first, an
/// already-failing apply for the second.
///
/// The `json_each` value-list idiom is the one this codebase already uses for
/// exactly this shape (`reproject_dense_positions`, the #2266 tag re-insert):
/// the id list binds as a single JSON-array parameter, so there is no
/// `MAX_SQL_PARAMS` chunking to do and no statement built by concatenation.
/// `NOT EXISTS` rather than `NOT IN` — same correlated-subquery shape as the
/// #2266 guard, and immune to the `NOT IN` NULL semantics if `blocks.id` ever
/// stopped being a NOT NULL primary key.
///
/// Generic over the executor because one caller runs it on `pool` (the
/// diagnostic, after its tx is already gone) and the other inside the
/// projection tx (#4099: probing on the same connection that holds the write
/// lock is what closes the TOCTOU window a pre-tx autocommit probe leaves).
///
/// Returns a set, not a list: both callers ask membership questions, and the
/// answer's ORDER must come from the caller's own id list — the backfill needs
/// its ancestors root-first, and the diagnostic needs its edges in the order
/// the projection would have written them.
async fn absent_block_ids<'e, E>(
    executor: E,
    ids: &[&str],
) -> Result<std::collections::HashSet<String>, sqlx::Error>
where
    E: sqlx::Executor<'e, Database = sqlx::Sqlite>,
{
    // The empty short-circuit precedes the execution, like
    // `projection::reproject_call_spy`, so a no-op call costs no round-trip
    // and is not counted.
    if ids.is_empty() {
        return Ok(std::collections::HashSet::new());
    }
    let payload = serde_json::Value::from(ids.to_vec()).to_string();
    Ok(execute_absent_probe(executor, payload)
        .await?
        .into_iter()
        .collect())
}

/// Execute the batched existence probe exactly once.
///
/// Split out from [`absent_block_ids`] for one reason: it is the sole place a
/// probe statement is executed, so the `#[cfg(test)]` bump below counts
/// STATEMENTS rather than calls (see [`probe_statement_spy`]). Any future
/// chunking of `payload` must loop over THIS function, which keeps the count
/// honest by construction.
async fn execute_absent_probe<'e, E>(
    executor: E,
    payload: String,
) -> Result<Vec<String>, sqlx::Error>
where
    E: sqlx::Executor<'e, Database = sqlx::Sqlite>,
{
    #[cfg(test)]
    probe_statement_spy::bump();
    // dynamic-sql: batched json_each existence probe (#4099), mirroring the
    // #2266 `EXISTS (SELECT 1 FROM blocks …)` tag guard; runtime form because
    // the id list arrives as a JSON payload parameter, which the compile-checked
    // macro forms cannot express.
    sqlx::query_scalar(
        "SELECT je.value FROM json_each(?1) AS je \
         WHERE NOT EXISTS (SELECT 1 FROM blocks WHERE id = je.value)",
    )
    .bind(payload)
    .fetch_all(executor)
    .await
}

/// Re-check each `block_id -> parent_id` edge against the (rolled-back,
/// i.e. pre-transaction) `blocks` table.
///
/// Split from [`report_parent_fk_violation`] so the counting is assertable
/// without a tracing subscriber: the logging half needs a live 787 to reach,
/// which the caller's whole tx has to produce, while what #4107 is about is
/// what the probe loop concludes.
///
/// #4111: one batched [`absent_block_ids`] statement, not one `SELECT` per
/// edge. The set this runs over is `block_states`, which on the untrusted
/// no-op fallback is `live_blocks_preorder()` — the entire vault. A 787 on that
/// path used to emit one round-trip per block in the vault before the operator
/// saw a single line. Duplicate parents across edges collapse into one probed
/// id, and the per-edge answer is then a set lookup.
///
/// The `probes_failed` accounting survives the batching unchanged in MEANING
/// (#4107): it counts EDGES that are absent from `dangling` without being known
/// present. With one statement there is one way to fail, and it fails for every
/// edge at once — so a failure counts all of them, which is exactly what the
/// log line's "this list is incomplete by that many edges" says.
async fn probe_parent_edges(pool: &SqlitePool, parent_edges: &[(&str, &str)]) -> ParentEdgeProbe {
    let mut probe = ParentEdgeProbe::default();
    if parent_edges.is_empty() {
        return probe;
    }
    // Probe each distinct parent once; the per-edge answer below is a lookup.
    let mut parents: Vec<&str> = parent_edges.iter().map(|(_, parent)| *parent).collect();
    parents.sort_unstable();
    parents.dedup();
    match absent_block_ids(pool, &parents).await {
        Ok(absent) => {
            // Edge order, not probe order: the caller reads this list against
            // the projection it just tried to write.
            for (block_id, parent_id) in parent_edges {
                if absent.contains(*parent_id) {
                    probe.dangling.push(format!("{block_id} -> {parent_id}"));
                }
            }
        }
        // NOT counted as dangling: a probe that could not run has established
        // nothing about these edges, and guessing either way is what #4107 is
        // about. They are counted as unknown instead.
        Err(probe_err) => {
            probe.probes_failed = parent_edges.len();
            probe.first_error = Some(probe_err.to_string());
        }
    }
    probe
}

/// How the payload handed to `import_and_project` reached us — decides
/// whether a complete no-op import diff may be trusted as "SQL is already
/// consistent" (#2264 review; see the fn's "no-op short-circuit" docs).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InboundDeliveryKind {
    /// A live sync-session delivery ([`apply_remote`]): the inbox slot was
    /// inserted moments ago by us, so a no-op diff is trusted unless some
    /// OTHER leftover slot for the space marks a prior failed projection.
    Live,
    /// A #535 boot-recovery replay of a surviving inbox slot
    /// ([`replay_inbox_row`]): the slot's survival proves its projection
    /// never committed — a no-op diff is NEVER trusted.
    RecoveryReplay,
}

/// The definitions pass (#5841), before Pass A so Pass A types the changed
/// blocks by the definitions this import brought. Projects each of
/// `def_keys` from the doc's `property_definitions` root and, for a key whose
/// definition moved its values to another column, re-types every value of the
/// space under it. Returns the blocks it re-typed.
async fn project_pass_defs(
    tx: &mut sqlx::SqliteConnection,
    registry: &LoroEngineRegistry,
    device_id: &str,
    space_id: &SpaceId,
    def_keys: &[String],
) -> Result<Vec<agaric_core::ulid::BlockId>, AppError> {
    use agaric_engine::loro::projection::{
        project_property_def_to_sql, reproject_key_values, retype_moves_str_values,
    };
    if def_keys.is_empty() {
        return Ok(Vec::new());
    }
    let declared = agaric_engine::block_ops::load_value_types(&mut *tx, space_id.as_str()).await?;
    let changes = registry.with_engine(space_id, device_id, |engine| {
        let mut changes = Vec::with_capacity(def_keys.len());
        for key in def_keys {
            let def = engine.read_property_def(key)?;
            let value_type = def.as_ref().map(|def| def.value_type.clone());
            let retyped = retype_moves_str_values(
                declared.get(key).map(String::as_str),
                value_type.as_deref(),
            );
            let holders = if retyped {
                engine.read_property_holders(key)?
            } else {
                Vec::new()
            };
            changes.push((key, def, holders));
        }
        Ok::<_, AppError>(changes)
    })??;
    let mut retyped = Vec::new();
    for (key, def, holders) in &changes {
        project_property_def_to_sql(&mut *tx, space_id.as_str(), key, def.as_ref()).await?;
        let value_type = def.as_ref().map(|def| def.value_type.as_str());
        retyped.extend(
            reproject_key_values(&mut *tx, space_id.as_str(), key, value_type, holders).await?,
        );
    }
    Ok(retyped)
}

/// Pass A — core columns, then properties.  This upserts EVERY changed
/// block (including the tag blocks themselves), so all `blocks` rows
/// referenced by `block_tags.tag_id` (FK to `blocks(id)`) exist before
/// Pass B's tag-edge inserts.
///
/// Core rows land before property rows, as recovery orders them: the FK
/// guard on a ref drops a row whose target has no `blocks` row yet, and a
/// ref may point at a block later in the import, such as a page's new child
/// (#6232). The exception is the space's own block, which
/// `project_space_block_first` put first (#4775): it goes whole, core then
/// properties, before the rest, because its `is_space` row registers the
/// space that every other core row stamps `space_id` from.
///
/// Load the space's property definitions ONCE for the whole pass (hoisted
/// out of the per-block loop to avoid an N+1 SELECT). Every block of this
/// import lives in `space_id`'s doc, so its values are typed by that space's
/// definitions (#5841). #2264: skipped when the import changed no live block
/// (purge-only imports reach this tx solely for Pass D + the inbox DELETE).
async fn project_pass_a(
    tx: &mut sqlx::SqliteConnection,
    space_id: &SpaceId,
    changed_blocks: &[agaric_core::ulid::BlockId],
    block_states: &[ProjectedBlockState],
) -> Result<(), AppError> {
    use agaric_engine::loro::projection::{
        project_block_full_to_sql, reproject_block_properties_from_engine,
    };

    let value_types = if changed_blocks.is_empty() {
        std::collections::HashMap::new()
    } else {
        agaric_engine::block_ops::load_value_types(&mut *tx, space_id.as_str()).await?
    };
    let space_block = usize::from(
        changed_blocks
            .first()
            .is_some_and(|b| b.as_str() == space_id.as_str()),
    );
    let (space_ids, rest_ids) = changed_blocks.split_at(space_block);
    let (space_states, rest_states) = block_states.split_at(space_block);
    for (ids, states) in [(space_ids, space_states), (rest_ids, rest_states)] {
        for (block_id, (snapshot_opt, _)) in ids.iter().zip(states) {
            // Runs for EVERY changed block, rank-only ones included: this is the
            // upsert that writes the refreshed dense `position` (and it is a full
            // core-column upsert, so it correctly creates the row if SQL somehow
            // never had one — #3162 never turns a missing row into a silent no-op).
            project_block_full_to_sql(&mut *tx, space_id, block_id, snapshot_opt.as_ref()).await?;
        }
        for (block_id, (_, full_state)) in ids.iter().zip(states) {
            // Re-project the block's properties: mirrors remote
            // SetProperty / DeleteProperty changes into `block_properties`.
            // Skipped for rank-only siblings (#3162) — this import carried no
            // property change for them.
            if let Some((props, _, _, _, _)) = full_state {
                reproject_block_properties_from_engine(&mut *tx, block_id, props, &value_types)
                    .await?;
            }
        }
    }
    Ok(())
}

/// Pass B — tags, page aliases and attachments. Mirrors remote AddTag /
/// RemoveTag changes into `block_tags`, AddPageAlias / RemovePageAlias into
/// `page_aliases`, and the attachment ops into `attachments` (#5608), ahead
/// of the session's file phase, which requests the bytes of the rows it finds.  Runs AFTER Pass A so every referenced
/// tag block already has its `blocks` row (FK ordering, see above).
/// Read the tag list under the guard, then write in the tx — same
/// read-under-guard-then-write-in-tx discipline as the property pass.
/// Rank-only siblings are skipped (#3162): a sibling that appears solely
/// because its rank shifted had no `block_tags` change in this import — any
/// tag edit would have put it in the set through the tags root instead.
/// Re-projecting a page's aliases can drop the row of an alias another page
/// also claims, so the pass ends with `project_unheld_page_alias_claims`
/// (#6229).
async fn project_pass_b(
    tx: &mut sqlx::SqliteConnection,
    registry: &LoroEngineRegistry,
    changed_blocks: &[agaric_core::ulid::BlockId],
    block_states: &[ProjectedBlockState],
) -> Result<(), AppError> {
    use agaric_engine::loro::projection::{
        project_unheld_page_alias_claims, reproject_attachments_from_engine,
        reproject_block_tags_from_engine, reproject_page_aliases_from_engine,
    };

    let mut aliases_reprojected = false;
    for (block_id, (_, full_state)) in changed_blocks.iter().zip(block_states) {
        if let Some((_, tag_ids, _, aliases, attachments)) = full_state {
            reproject_block_tags_from_engine(&mut *tx, block_id, tag_ids).await?;
            if let Some(aliases) = aliases {
                reproject_page_aliases_from_engine(&mut *tx, block_id.as_str(), aliases).await?;
                aliases_reprojected = true;
            }
            if let Some(attachments) = attachments {
                reproject_attachments_from_engine(&mut *tx, block_id.as_str(), attachments).await?;
            }
        }
    }
    if aliases_reprojected {
        project_unheld_page_alias_claims(&mut *tx, registry).await?;
    }
    Ok(())
}

/// The projection's write transaction, with FK enforcement deferred to COMMIT
/// (#4083). Every write in it touches a self-referential `blocks(id)` FK
/// (`parent_id`, `page_id`) or a FK into `blocks`, and the passes run in an
/// order chosen for other reasons (properties before tags before soft-delete
/// before purge). Deferring makes that order irrelevant: a genuinely
/// inconsistent result still aborts at COMMIT, a merely inconvenient write
/// order no longer can. The pragma resets at COMMIT/ROLLBACK, so it never
/// leaks to the next user of the pooled connection.
async fn begin_projection_tx(pool: &SqlitePool) -> Result<agaric_store::db::WriteTx, AppError> {
    let mut tx = agaric_store::db::begin_immediate_logged(pool, "sync_apply_remote").await?;
    // dynamic-sql: a PRAGMA has no `sqlx::query!` macro form (nothing to
    // compile-check against the schema).
    sqlx::query("PRAGMA defer_foreign_keys = ON")
        .execute(&mut **tx)
        .await?;
    Ok(tx)
}

/// Pass C — soft-delete state (Phase 2). Mirrors remote
/// DeleteBlock / RestoreBlock changes into `blocks.deleted_at`.  Runs
/// AFTER Pass A so every changed block's `parent_id` row exists — the
/// helper's descendant-cascade / ancestor-guard CTE walks depend on
/// it.  The engine stores `deleted_at` on the delete seed only, so the
/// helper re-derives the SQL cascade from the seed timestamp (an
/// ancestor check prevents a snapshot re-import from resurrecting a
/// soft-deleted subtree, and a live block whose post-merge
/// parent chain crosses a tombstoned ancestor is swept into that
/// ancestor's cohort, converging the concurrent delete-vs-move-in
/// merge to the same SQL on every peer). Every `(id, deleted_at)`
/// pair the pass stamps is collected for the post-commit engine
/// fan-out below.
async fn project_pass_c(
    tx: &mut sqlx::SqliteConnection,
    engine: (&LoroEngineRegistry, &str, &SpaceId),
    changed_blocks: &[agaric_core::ulid::BlockId],
    block_states: &[ProjectedBlockState],
) -> Result<Vec<(String, i64)>, AppError> {
    use agaric_engine::loro::projection::reproject_block_deleted_at_from_engine;

    let mut swept_tombstones: Vec<(String, i64)> = Vec::new();
    let mut restored: Vec<String> = Vec::new();
    // Rank-only siblings are skipped (#3162). Their own engine `deleted_at`
    // seed is unchanged by this import (a delete / restore is a meta change,
    // which would have put them in the set through `node_ids`), and their
    // ancestor chain is unchanged (they did not move — a move makes a block a
    // `struct_root`, never rank-only). So the two cases this helper exists for
    // cannot apply to them: the descendant cascade and the sweep are both
    // driven by an ANCESTOR whose own state changed, and that ancestor is a
    // full-projection member of `changed_blocks` whose call here cascades over
    // its whole subtree — these siblings included.
    for (block_id, (_, full_state)) in changed_blocks.iter().zip(block_states) {
        let Some((_, _, engine_deleted_at, _, _)) = full_state else {
            continue;
        };
        let reprojected = reproject_block_deleted_at_from_engine(
            &mut *tx,
            block_id,
            engine_deleted_at.as_deref(),
        )
        .await?;
        swept_tombstones.extend(reprojected.stamped);
        restored.extend(reprojected.restored);
    }
    if restored.is_empty() {
        return Ok(swept_tombstones);
    }
    // A restore clears the seed's whole cohort, but a member can still carry
    // its own mark: the peer restored a block under the seed, which brings the
    // seed back as an ancestor and leaves the seed's other descendants in its
    // Trash. Their marks did not change, so they are not in `changed_blocks`.
    let (registry, device_id, space_id) = engine;
    let marks = registry.with_engine(space_id, device_id, |engine| {
        restored
            .iter()
            .map(|id| engine.read_deleted_at(id))
            .collect::<Result<Vec<_>, _>>()
    })??;
    for (id, mark) in restored.iter().zip(marks) {
        if mark.is_some() {
            let block_id = agaric_core::ulid::BlockId::from_trusted(id);
            let reprojected =
                reproject_block_deleted_at_from_engine(&mut *tx, &block_id, mark.as_deref())
                    .await?;
            swept_tombstones.extend(reprojected.stamped);
        }
    }
    Ok(swept_tombstones)
}

/// Pass D — a remote `PurgeBlock` (#2128). The engine handed us the complete
/// purged set (seed + every descendant), unioned here with the durable
/// tombstone a crashed apply left on its inbox row (#2292): on a live apply
/// the tombstone is empty, on a replay the engine set is.
///
/// The ids are recorded in `sync_deferred_purges`, not purged:
/// [`sweep_deferred_purges`] purges them when the pull session ends. #5712: a
/// page moved to another space leaves this doc exactly as a purged one does
/// (#2907), and the new space's doc may be the next one this session imports.
/// Deleting now would take the rows nothing else holds (drafts, opens) and
/// the links on untouched blocks that point at the page, which that import
/// does not recreate (refs and tags it does, from the doc that holds them,
/// #6236). Ids an engine already holds are not recorded: their doc owns their
/// rows.
async fn project_pass_d(
    tx: &mut sqlx::SqliteConnection,
    registry: &LoroEngineRegistry,
    purged_blocks: &[agaric_core::ulid::BlockId],
    tombstone_purged: &[agaric_core::ulid::BlockId],
) -> Result<(), AppError> {
    let mut unheld: Vec<&str> = purged_blocks
        .iter()
        .chain(tombstone_purged)
        .map(agaric_core::ulid::BlockId::as_str)
        .collect();
    unheld.sort_unstable();
    unheld.dedup();
    unheld.retain(|id| registry.spaces_containing(id).is_empty());
    if unheld.is_empty() {
        return Ok(());
    }
    let unheld_json = serde_json::to_string(&unheld)?;
    sqlx::query!(
        "INSERT OR IGNORE INTO sync_deferred_purges (block_id) \
         SELECT id FROM blocks WHERE id IN (SELECT value FROM json_each(?))",
        unheld_json,
    )
    .execute(&mut *tx)
    .await?;
    Ok(())
}

/// Which first `blocks` rows an import gives: only such a row can supply the
/// target an FK guard dropped (#6236).
struct NewRows {
    /// Some block gets its first row: the target of a dropped ref.
    any: bool,
    /// Some tag block does: the only target a tag edge has.
    tag: bool,
}

/// The first `blocks` rows the import gives `changed_blocks`, asked before
/// Pass A writes them; `block_states` is index-aligned with them.
async fn brings_new_block_rows(
    tx: &mut sqlx::SqliteConnection,
    changed_blocks: &[agaric_core::ulid::BlockId],
    block_states: &[ProjectedBlockState],
) -> Result<NewRows, AppError> {
    let ids: Vec<&str> = changed_blocks
        .iter()
        .map(agaric_core::ulid::BlockId::as_str)
        .collect();
    let absent = absent_block_ids(&mut *tx, &ids).await?;
    let tag = changed_blocks
        .iter()
        .zip(block_states)
        .any(|(block_id, (snapshot, _))| {
            absent.contains(block_id.as_str())
                && snapshot.as_ref().is_some_and(|s| s.block_type == "tag")
        });
    Ok(NewRows {
        any: !absent.is_empty(),
        tag,
    })
}

/// The dropped-row pass (#6236), after every other pass of an import that
/// gave a block its first row: a ref or a tag the engines hold that an FK
/// guard dropped while its target had no row (another space's doc landing
/// before the target's) gets its row. Tags are read only when a tag block got
/// its first row. Returns every block it gave a row, and the tagged ones.
async fn project_pass_dropped(
    tx: &mut sqlx::SqliteConnection,
    registry: &LoroEngineRegistry,
    new_rows: NewRows,
) -> Result<
    (
        Vec<agaric_core::ulid::BlockId>,
        Vec<agaric_core::ulid::BlockId>,
    ),
    AppError,
> {
    let mut healed = Vec::new();
    if new_rows.any {
        healed = agaric_engine::loro::projection::project_dropped_refs(tx, |space, key| {
            registry.property_holders(&SpaceId::from_trusted(space), key)
        })
        .await?;
    }
    let mut tagged = Vec::new();
    if new_rows.tag {
        let edges = registry.tag_edges()?;
        tagged = agaric_engine::loro::projection::project_dropped_tags(tx, &edges).await?;
        healed.extend_from_slice(&tagged);
    }
    Ok((healed, tagged))
}

/// `changed_blocks` plus each block it lacks that a definition `retyped` or the
/// dropped-row pass `healed`: those owe the cache fan-out the caller runs over
/// the changed set.
fn with_reprojected(
    mut changed_blocks: Vec<agaric_core::ulid::BlockId>,
    retyped: Vec<agaric_core::ulid::BlockId>,
    healed: Vec<agaric_core::ulid::BlockId>,
) -> Vec<agaric_core::ulid::BlockId> {
    let mut projected: std::collections::HashSet<_> = changed_blocks.iter().cloned().collect();
    changed_blocks.extend(
        retyped
            .into_iter()
            .chain(healed)
            .filter(|b| projected.insert(b.clone())),
    );
    changed_blocks
}

/// #5712: purge the blocks a pull's imports took out of a doc (Pass D) that no
/// engine holds now that every space's doc has landed, for a caller that holds
/// no [`InboundSync`] claim (tests, benches). It sweeps only when no session
/// holds one; a session ends with [`sweep_deferred_purges_if_last`].
pub async fn sweep_deferred_purges(
    pool: &SqlitePool,
    registry: &LoroEngineRegistry,
) -> Result<Vec<agaric_core::ulid::BlockId>, AppError> {
    sweep_deferred_purges_if_last(pool, registry, None).await
}

/// #5712: end a pull session, or a snapshot catch-up, by purging the blocks
/// its imports took out of a doc (Pass D) that no engine holds now that every
/// space's doc has landed. Every recorded row is cleared: an id an engine
/// holds was claimed by its new doc's import, which owns its rows. Returns the
/// purged ids, for the caller's cache fan-out.
///
/// Only a completed pull calls this. A failed or interrupted one leaves its
/// rows for the next, whose docs usually claim them; until then a real
/// purge's rows stay visible, and nothing is deleted early.
///
/// Pulls from different peers run at the same time and share the table. One
/// that ends while another still imports must not sweep, because the other's
/// new doc may not have landed. So `session` leaves the registry's in-flight
/// inbound syncs here, and only the last to leave sweeps, the ids of every
/// session that ended before it included; a failed session leaves without
/// sweeping, and what it deferred waits for that sweep.
///
/// It leaves before it reads the table, so the ids of every session that left
/// before it are committed where that read sees them. A session that starts
/// after it left may record ids before this sweep takes the writer lock, which
/// an import's Pass D needs to record anything; so under the lock it sweeps
/// only while nobody is in flight, and otherwise leaves the ids to that
/// session's own end.
pub async fn sweep_deferred_purges_if_last(
    pool: &SqlitePool,
    registry: &LoroEngineRegistry,
    session: Option<InboundSync>,
) -> Result<Vec<agaric_core::ulid::BlockId>, AppError> {
    let last = session.map_or_else(
        || registry.inbound_syncs_in_flight() == 0,
        InboundSync::leave,
    );
    if !last {
        return Ok(Vec::new());
    }
    // Most pulls defer nothing; they need not wait for the writer lock.
    let any: Option<i64> =
        sqlx::query_scalar!(r#"SELECT 1 AS "one!: i64" FROM sync_deferred_purges LIMIT 1"#)
            .fetch_optional(pool)
            .await?;
    if any.is_none() {
        return Ok(Vec::new());
    }
    let mut tx = agaric_store::db::begin_immediate_logged(pool, "sweep_deferred_purges").await?;
    if registry.inbound_syncs_in_flight() != 0 {
        return Ok(Vec::new());
    }
    let deferred: Vec<String> =
        sqlx::query_scalar!("SELECT block_id FROM sync_deferred_purges ORDER BY block_id")
            .fetch_all(&mut **tx)
            .await?;
    let unheld: Vec<&str> = deferred
        .iter()
        .map(String::as_str)
        .filter(|id| registry.spaces_containing(id).is_empty())
        .collect();
    let fts_referrers =
        agaric_engine::loro::projection::project_purge_blocks_to_sql(&mut tx, &unheld).await?;
    agaric_engine::loro::projection::project_unheld_page_alias_claims(&mut tx, registry).await?;
    sqlx::query!("DELETE FROM sync_deferred_purges")
        .execute(&mut **tx)
        .await?;
    let purged: Vec<agaric_core::ulid::BlockId> = unheld
        .into_iter()
        .map(agaric_core::ulid::BlockId::from_trusted)
        .collect();
    // The rebuilds the caller fans out over the purged set, owed from the
    // commit on.
    agaric_engine::materializer::seed_inbound_sync_rebuilds_tx(&mut tx, &[], &purged).await?;
    tx.commit().await?;
    // #6843: a `((ref))` to a purged block no longer shows its text.
    agaric_engine::materializer::reindex_purge_referrers_fts(pool, &fts_referrers).await;
    Ok(purged)
}

/// #4775: the space's own block travels in its own doc, and its `is_space`
/// row is what registers the space here (the 0089 trigger). Project it
/// first, so every sibling's `space_id` subquery in Pass A already
/// resolves; the delta's order is otherwise kept.
fn project_space_block_first(
    space_id: &SpaceId,
    changed_blocks: &mut [agaric_core::ulid::BlockId],
    block_states: &mut [ProjectedBlockState],
) {
    if let Some(i) = changed_blocks
        .iter()
        .position(|b| b.as_str() == space_id.as_str())
    {
        changed_blocks[..=i].rotate_right(1);
        block_states[..=i].rotate_right(1);
    }
}

/// #535: clear the write-ahead inbox slot in the SAME tx as the SQL
/// projection. This is the atomicity hinge — the slot disappears IFF the
/// projection commits. On replay, the slot is either still present (this
/// re-runs) or already gone (projection committed). The DELETE is a no-op
/// if the row was already removed (e.g. a concurrent replay), which keeps
/// double-replay safe.
///
/// #3164: for a BATCH this loop is the whole of the batching risk, and it is
/// where the invariant is bought back. All N deletes and the union
/// projection are in ONE tx: it commits (every projection landed AND every
/// slot cleared) or it rolls back (nothing projected AND nothing cleared).
/// There is no interleaving in which a slot outlives its committed
/// projection or a projection outlives its slot — the two halves of #535 —
/// because SQLite gives us no way to observe a partial tx. The only failure
/// that batching genuinely widens is the ENGINE import (outside any tx), and
/// that is handled upstream: a failed import clears no slot.
/// #3194: `clearable_ids`, not `inbox_ids` — a slot whose blob's declared end
/// frontier the op-log never reached keeps its row (its content is in neither
/// the op-log nor this projection), which is the same #535 rule the tx
/// coupling enforces for everything else.
///
/// #6521: what the import added to the engine is saved here, with its
/// projection.
async fn clear_inbox_slots(
    tx: &mut sqlx::SqliteConnection,
    clearable_ids: &[i64],
    space_id: &SpaceId,
    engine_delta: Option<&[u8]>,
) -> Result<(), AppError> {
    if let Some(delta) = engine_delta {
        agaric_engine::loro::delta::insert_delta(&mut *tx, space_id, delta).await?;
    }
    for id in clearable_ids {
        sqlx::query!("DELETE FROM loro_sync_inbox WHERE id = ?", id)
            .execute(&mut *tx)
            .await?;
    }
    Ok(())
}

/// #4083: with FK enforcement deferred to COMMIT, this is where a dangling
/// reference surfaces — as a bare `(code: 787) FOREIGN KEY constraint
/// failed` naming neither table nor row. Name the offending edges before
/// propagating, so the next occurrence is diagnosable from the log alone
/// instead of from a live two-device pairing.
///
/// The rebuilds the caller fans out over `changed_blocks` are seeded in the
/// commit, so they are owed whether or not the caller lives to run them. Pass
/// D deferred its purges, so the sweep that ends the pull seeds theirs.
async fn commit_projection(
    mut tx: agaric_store::db::WriteTx,
    pool: &SqlitePool,
    space_id: &SpaceId,
    block_states: &[ProjectedBlockState],
    changed_blocks: &[agaric_core::ulid::BlockId],
) -> Result<(), AppError> {
    agaric_engine::materializer::seed_inbound_sync_rebuilds_tx(&mut tx, changed_blocks, &[])
        .await?;
    if let Err(err) = tx.commit().await {
        let parent_edges: Vec<(&str, &str)> = block_states
            .iter()
            .filter_map(|(snapshot, _)| {
                let snapshot = snapshot.as_ref()?;
                Some((snapshot.block_id.as_str(), snapshot.parent_id.as_deref()?))
            })
            .collect();
        report_parent_fk_violation(pool, space_id, &parent_edges, &err).await;
        return Err(err.into());
    }
    Ok(())
}

/// Fan the Pass-C tombstones out to the ENGINE for every stamped
/// block whose engine meta still says "live". The SQL cascade/sweep can
/// legally reach blocks no peer ever wrote a delete op for (a block
/// concurrently moved INTO the deleted subtree), and an engine-live /
/// SQL-deleted block trips the #1257 outbound freshness gate, which then
/// has to repair it before it can export. This mirrors the local delete path's #2344
/// `dispatch_delete_descendants` fan-out (same cohort timestamp,
/// idempotent per-block engine writes), and is deterministic across
/// peers — each peer derives the identical set from the identical
/// converged CRDT state. Runs AFTER the committed projection and is
/// best-effort: a failure must NOT turn the committed projection into
/// an `Err` (same policy as the tag rebuild below); the next export
/// mirrors the tombstones it missed ([`mirror_sql_tombstones_onto_engine`]),
/// and the integrity check reports any block left live in the engine.
pub(super) async fn fan_out_swept_tombstones(
    pool: &SqlitePool,
    registry: &LoroEngineRegistry,
    device_id: &str,
    space_id: &SpaceId,
    swept_tombstones: &[(String, i64)],
) {
    if !swept_tombstones.is_empty() {
        // Under the write lock, with the delta of what it writes (#6521).
        let log = agaric_engine::loro::revert::RevertLog::new();
        let (fanout_result, saved) = agaric_engine::loro::delta::write_engines(
            pool,
            registry,
            &log,
            "sync_swept_tombstones",
            || {
                let mut guard = registry.for_space_recording(space_id, device_id, &log)?;
                let engine = guard.engine_mut();
                for (id, ts) in swept_tombstones {
                    if engine.read_deleted_at(id)?.is_none() {
                        engine.apply_delete_block(id, &ts.to_string())?;
                    }
                }
                Ok::<(), AppError>(())
            },
        )
        .await;
        if let Err(err) = saved {
            tracing::warn!(
                error = %err,
                "engine tombstone fan-out applied without its loro_doc_delta row; \
                 the next snapshot pass saves its space"
            );
        }
        if let Err(err) = fanout_result {
            tracing::warn!(
                error = %err,
                "engine tombstone fan-out failed AFTER the projection \
                 committed; the committed SQL state stands, and the next \
                 export mirrors the tombstones onto the engine"
            );
        }
    }
}

/// Refresh the derived `block_tag_inherited` cache. `block_tags` only carries
/// direct edges; inherited tags are a recursive-CTE projection over
/// `(block_tags, blocks.parent_id)`, so a remote tag change shifts inherited
/// rows for the changed block's whole subtree, and a structural move/create
/// re-inherits the moved subtree's new ancestor chain.
///
/// #2036 stage 3: scope the recompute to the affected subtrees (the engine
/// deduped them to top-most roots). Falls back to the global rebuild when the
/// import could not be resolved incrementally. Purged blocks' inherited rows
/// were already removed by Pass D. Runs after the projection tx commits (the
/// subtree CTE reads the just-projected `blocks.parent_id`), mirroring the
/// previous global rebuild's placement. The blocks the dropped-row pass
/// `tagged` are roots too: the import's scope names the tag it brought, not
/// them (#6236).
///
/// #2275 — the projection tx has ALREADY committed above (the #535 inbox
/// slot is gone), so this derived-cache rebuild is best-effort: it must NOT
/// turn a committed projection into an `Err`. If it fails, the committed
/// block/tag state stands and the `block_tag_inherited` cache heals on the
/// next FULL rebuild: any subsequent local tag/move op enqueues
/// `MaterializeTask::RebuildTagInheritanceCache` (a full rebuild), a later
/// Global-scope import rebuild does the same, and snapshot restore enqueues
/// it too. Until one of those runs, inherited-tag reads (tag search) may see
/// stale rows for the affected subtrees. Propagating the error here would be
/// strictly worse: the caller would treat a committed import as unprojected
/// while the inbox slot is already deleted (no retry possible), with the
/// cache exactly as stale. Log loudly and continue instead.
async fn refresh_tag_inheritance(
    pool: &SqlitePool,
    tag_scope: agaric_engine::loro::engine::TagScope,
    tagged: &[agaric_core::ulid::BlockId],
) {
    let rebuild_result: Result<(), AppError> = async {
        match tag_scope {
            agaric_engine::loro::engine::TagScope::Global => {
                agaric_store::tag_inheritance::rebuild_all(pool).await?;
            }
            agaric_engine::loro::engine::TagScope::Subtrees(roots) => {
                let roots: Vec<_> = roots.iter().chain(tagged).collect();
                if !roots.is_empty() {
                    let mut tag_tx =
                        agaric_store::db::begin_immediate_logged(pool, "tag_inheritance_subtrees")
                            .await?;
                    for root in roots {
                        agaric_store::tag_inheritance::recompute_subtree_inheritance(
                            &mut tag_tx,
                            root.as_str(),
                        )
                        .await?;
                    }
                    tag_tx.commit().await?;
                }
            }
        }
        Ok(())
    }
    .await;
    if let Err(err) = rebuild_result {
        tracing::warn!(
            error = %err,
            "inherited-tags cache rebuild failed AFTER the projection committed; \
             the committed state stands; inherited-tag reads may be stale until \
             the next full RebuildTagInheritanceCache (local tag op, \
             global-scope import, or snapshot restore) runs"
        );
    }
}

/// #4083 — heal the ancestor gap.
///
/// The incremental diff path emits only the blocks the import touched; every
/// untouched ancestor must already be in SQL. It may not be: a
/// `project_block_full_to_sql` warn-and-skip, a purge, or a previously
/// rolled-back `sync_apply_remote` all leave that hole — and the last one
/// makes the failure self-perpetuating, because the retry re-imports the same
/// blob and aborts on the same dangling `parent_id` (787), permanently
/// blocking this direction of sync (a session is one-directional: only the
/// INITIATOR applies remote data).
///
/// The ancestor is NOT degraded to a NULL parent: that would silently
/// reparent the block to the vault root with nothing to reconcile it
/// afterwards (unlike `blocks.space_id`, which a boot backfill heals). The
/// engine holds the real ancestor, so we project it for real, with its full
/// state (core columns + properties + tags + soft-delete) — a row SQL never
/// had needs all of it, not just the column the FK points at — and report it
/// as changed so the caller's FTS / derived-cache fan-out covers it too.
///
/// #4099 — ONE batched probe, and it runs INSIDE this transaction.
///
/// Batched: the probe used to be a `SELECT 1 FROM blocks WHERE id = ?` per
/// candidate. A large offline catch-up (a device returning after a long
/// absence) can produce hundreds of candidates, i.e. hundreds of sequential
/// round-trips, on the path that is already the slow one.
///
/// Inside the tx: the per-candidate probes ran on `pool` in AUTOCOMMIT,
/// before `begin_immediate_logged` — so a writer that removed an ancestor
/// row between the probe and the projection put the apply straight back into
/// a commit-time 787. It self-healed (the #535 inbox slot survives the
/// rollback and the replay re-probes), but running the probe on the
/// connection that already holds the writer lock closes the window outright,
/// and costs nothing now that it is a single statement.
async fn backfill_missing_ancestors(
    tx: &mut sqlx::SqliteConnection,
    space_id: &SpaceId,
    ancestor_candidates: &[agaric_core::ulid::BlockId],
    ancestor_states: Vec<ProjectedBlockState>,
    changed_blocks: &mut Vec<agaric_core::ulid::BlockId>,
    block_states: &mut Vec<ProjectedBlockState>,
) -> Result<(), AppError> {
    if !ancestor_candidates.is_empty() {
        let candidate_refs: Vec<&str> = ancestor_candidates
            .iter()
            .map(agaric_core::ulid::BlockId::as_str)
            .collect();
        let absent = absent_block_ids(&mut *tx, &candidate_refs).await?;
        // Filter BOTH index-aligned vectors by the same membership test,
        // keeping `ancestors_outside`'s root-first order.
        let mut missing_ancestors: Vec<agaric_core::ulid::BlockId> = Vec::new();
        let mut missing_states = Vec::new();
        for (candidate, state) in ancestor_candidates.iter().zip(ancestor_states) {
            if absent.contains(candidate.as_str()) {
                missing_ancestors.push(candidate.clone());
                missing_states.push(state);
            }
        }
        // Known gap in this healing pass: Pass B writes the backfilled
        // ancestor's own `block_tags`, but `tag_scope` was resolved from the
        // import's subtree roots and does not include an ancestor sitting ABOVE
        // them — so `block_tag_inherited` can stay stale for that ancestor until
        // the next full rebuild. Strictly better than the abort this replaces,
        // and recorded here so it is not rediscovered as a new defect.
        if !missing_ancestors.is_empty() {
            tracing::warn!(
                space_id = space_id.as_str(),
                missing_ancestors = ?missing_ancestors
                    .iter()
                    .map(agaric_core::ulid::BlockId::as_str)
                    .collect::<Vec<_>>(),
                "#4083: inbound projection found engine ancestors with no `blocks` \
                 row; projecting them ahead of the changed set so the changed \
                 blocks' parent_id self-FK resolves"
            );
            // Root-first ancestors, then the depth-sorted changed set.
            //
            // NOTE: the concatenation is NOT globally parent-before-child, and
            // does not need to be. `ancestors_outside` climbs PAST an ancestor
            // that is itself in the changed set, so on `AA→BB→CC→DD` with
            // changed `[BB, DD]` it returns `[AA, CC]` and the merged order is
            // `[AA, CC, BB, DD]` — `CC` before its parent `BB`. That commits
            // only because the caller runs this whole tx under `PRAGMA
            // defer_foreign_keys = ON`, which is therefore load-bearing here,
            // not merely defence in depth
            // (`apply_remote_backfills_interleaved_ancestor_gap_4083` is the
            // shape that reddens if it is removed). Re-sorting the union by
            // engine depth would need another guard acquisition to answer "how
            // deep is this id", which is what the deferral buys us out of.
            missing_states.append(block_states);
            *block_states = missing_states;
            missing_ancestors.append(changed_blocks);
            *changed_blocks = missing_ancestors;
        }
    }
    Ok(())
}

/// What [`read_projection_states`] hands the projection passes: the changed
/// blocks' states, the untouched ancestors named for the #4083 backfill, and
/// those ancestors' states, index-aligned with them.
type ProjectionStates = (
    Vec<ProjectedBlockState>,
    Vec<agaric_core::ulid::BlockId>,
    Vec<ProjectedBlockState>,
);

/// One block's engine state for the projection passes: the core snapshot, plus
/// the typed properties, tags, soft-delete seed, page aliases and attachment
/// entries (each `None` for a block that never held one) that every block
/// except a rank-only sibling (#3162) needs.
type ProjectedBlockState = (
    Option<agaric_engine::loro::engine::BlockSnapshot>,
    Option<(
        Vec<(String, agaric_engine::loro::engine::PropertyValue)>,
        Vec<String>,
        Option<String>,
        Option<Vec<String>>,
        Option<Vec<agaric_engine::loro::engine::EngineAttachment>>,
    )>,
);

/// #540: snapshot EVERY changed block's engine state under ONE guard
/// acquisition, drop the guard, then do all SQL writes. The previous
/// shape re-acquired the `Mutex<LoroEngine>` once per block across three
/// passes (3N acquisitions for N blocks); this reads every projection
/// per block under a single lock (1 acquisition total) into a local Vec,
/// so the SQL writes never contend with — or hold — the engine mutex.
/// Reads stay consistent (one atomic view of the engine); the three SQL
/// passes below still run A→B→C for the FK ordering documented on each.
///
/// #4100: "one atomic view" is the property, not merely "one acquisition on
/// the healthy path". The #4083 ancestor backfill briefly took a SECOND
/// acquisition, gated on the probe finding a missing row — so on the healing
/// path the backfilled ancestors' snapshots could come from a later engine
/// state than the changed blocks they were merged with. Both the candidate
/// walk AND the candidates' state are read under the single acquisition
/// below; the probe that decides which of them to project is pure SQL and
/// needs no engine access at all.
///
fn read_projection_states(
    registry: &LoroEngineRegistry,
    device_id: &str,
    space_id: &SpaceId,
    changed_blocks: &[agaric_core::ulid::BlockId],
    rank_only_blocks: &[agaric_core::ulid::BlockId],
) -> Result<ProjectionStates, AppError> {
    // #3162 lookup set for the per-block skip decisions below. A strict subset
    // of `changed_blocks`, so every block is still visited by Pass A.
    let rank_only: std::collections::HashSet<&str> = rank_only_blocks
        .iter()
        .map(agaric_core::ulid::BlockId::as_str)
        .collect();
    registry.with_engine(space_id, device_id, |engine| {
        read_projection_states_from(engine, changed_blocks, &rank_only)
    })?
}

/// [`read_projection_states`]' reads, under its one engine lock.
fn read_projection_states_from(
    engine: &mut agaric_engine::loro::engine::LoroEngine,
    changed_blocks: &[agaric_core::ulid::BlockId],
    rank_only: &std::collections::HashSet<&str>,
) -> Result<ProjectionStates, AppError> {
    // #1621: derive every block's `position` from a per-parent ordered-
    // children index built ONCE (read_blocks_bulk), not a per-block O(K)
    // `child_rank_position` sibling scan. For N changed blocks in a flat
    // space (K≈N) the old loop was O(N²); this is ~O(N). The projected
    // snapshot (incl. `position`) is byte-identical to `read_block`'s.
    let mut all_refs: Vec<&str> = changed_blocks
        .iter()
        .map(agaric_core::ulid::BlockId::as_str)
        .collect();
    let changed_len = all_refs.len();
    // #4083: the ancestors this import did NOT touch. `changed_blocks` is
    // depth-sorted, so a changed PARENT is always projected before its
    // changed child — but an untouched ancestor is merely ASSUMED to
    // already have a `blocks` row, and `blocks.parent_id` is a self-FK.
    // Named here (one cheap parent-hop walk) so the SQL probe inside the
    // projection tx can tell which of them are missing.
    // `all_refs` is still exactly the changed set at this point — the
    // candidates are appended below — so this is the whole slice, not a
    // guard against anything.
    let ancestor_candidates = engine.ancestors_outside(&all_refs);
    // #4100: the candidates' state is read HERE, under the guard that is
    // already held, not under a second acquisition gated on the probe
    // result. #540's property is not merely "acquire once on the healthy
    // path" — it is that a projection reads ONE atomic view of the engine.
    // A second acquisition after the probe let the backfilled ancestors
    // come from a later engine state than the changed blocks they are
    // merged with.
    //
    // NOT a deadlock argument, and it must not be read as one. With the
    // probe moved INSIDE the projection tx (#4099), a lazily-gated second
    // acquisition would block on the engine mutex while this connection
    // holds SQLite's `BEGIN IMMEDIATE` writer lock — but that is the
    // ordering the LOCAL apply path already takes on every single op
    // (`apply_*_via_loro` calls `for_space_recording` with the caller's
    // write tx open), and the reverse edge cannot exist anywhere:
    // `EngineGuard` is `!Send`, pinned by the compile-time tripwire in
    // `loro::registry`, so no async code can hold the engine mutex across
    // the `.await` that acquiring a SQLite lock requires. What the single
    // acquisition buys here is LATENCY, not the absence of a cycle:
    // waiting on the engine mutex while holding the writer lock stalls
    // every other writer for the length of that wait.
    //
    // The cost is reading ancestor states that usually turn out to be
    // present already, and it is a real cost — the one jfolcini flagged on
    // #4100 when preferring option 2. `read_blocks_bulk` is called ONCE
    // over `changed ++ candidates` (so the per-parent rank index is still
    // built once for the whole projection) and the extra per-candidate
    // work is the same engine reads a changed block pays, but the
    // candidate count is not a constant: it is the number of DISTINCT
    // untouched ancestors of the changed set. For a sparse edit that is
    // tree depth — a handful — while a long offline catch-up can push it
    // into the hundreds (the same scenario #4099 cites), bounded above by
    // the live vault. Judged worth it because the alternative keeps a
    // split engine view on precisely the path that is already repairing
    // damage. On the whole-tree changed set a snapshot import or the
    // untrusted no-op fallback produces, every ancestor is IN the input,
    // so `ancestors_outside` returns EMPTY and this costs exactly nothing.
    all_refs.extend(
        ancestor_candidates
            .iter()
            .map(agaric_core::ulid::BlockId::as_str),
    );
    let snapshots = engine.read_blocks_bulk(&all_refs)?;
    let mut snapshots = snapshots.into_iter();
    let mut states = Vec::with_capacity(changed_len);
    for (block_id, snapshot) in changed_blocks
        .iter()
        .zip(snapshots.by_ref().take(changed_len))
    {
        // #3162: a rank-only sibling is in this set solely because a
        // create / move / delete elsewhere in its sibling group shifted
        // its dense `position` — which `snapshot` already carries. The
        // import brought no property, tag, content or soft-delete change
        // for it (the resolver excludes anything it saw through another
        // channel), so skip the per-block engine reads AND their
        // Pass-A-properties / B / C SQL below. That drops the recursive-CTE
        // `reproject_block_deleted_at_from_engine` for exactly the blocks
        // that provably cannot need it.
        let full_state = if rank_only.contains(block_id.as_str()) {
            None
        } else {
            Some((
                engine.read_all_properties_typed(block_id.as_str())?,
                engine.read_tags(block_id.as_str())?,
                engine.read_deleted_at(block_id.as_str())?,
                engine.read_page_aliases(block_id.as_str())?,
                engine.read_attachments(block_id.as_str())?,
            ))
        };
        states.push((snapshot, full_state));
    }
    // The remainder of `snapshots` is the candidates', in `ancestor_candidates`
    // order — index-aligned, so the probe below can filter both together.
    // Always the FULL state: a row SQL never had needs all of it, not just
    // the column the FK points at, so there is no `rank_only` analogue here.
    //
    // Widened failure surface, accepted knowingly: these reads now run for
    // EVERY candidate, not only the ones SQL turns out to lack. A corrupt
    // engine node that `ancestors_outside` could still name — its `block_id`
    // was readable, so the #4111 truncation warn did not fire — but whose
    // properties/tags are not, now fails the whole apply rather than only
    // the healing path. That is the same hard failure a CHANGED block with
    // the same corruption already causes, and it fails loudly into the #535
    // inbox retry rather than silently; it is a consequence of the single
    // acquisition, not an oversight in it.
    let mut ancestor_states = Vec::with_capacity(ancestor_candidates.len());
    for (block_id, snapshot) in all_refs[changed_len..].iter().zip(snapshots) {
        let full_state = Some((
            engine.read_all_properties_typed(block_id)?,
            engine.read_tags(block_id)?,
            engine.read_deleted_at(block_id)?,
            engine.read_page_aliases(block_id)?,
            engine.read_attachments(block_id)?,
        ));
        ancestor_states.push((snapshot, full_state));
    }
    Ok((states, ancestor_candidates, ancestor_states))
}

/// The `(changed, rank_only, tag_scope)` triple the no-op branches resolve to.
type HealingDelta = (
    Vec<agaric_core::ulid::BlockId>,
    Vec<agaric_core::ulid::BlockId>,
    agaric_engine::loro::engine::TagScope,
    Vec<String>,
);

/// Untrusted no-op: SQL may be behind the engine (the crash window #535 exists
/// to heal). Reproject the whole live tree and every definition the doc holds,
/// and globally rebuild tag inheritance — the pre-#2036 recovery behaviour.
/// The full set is returned as `changed_blocks` so the caller's FTS /
/// derived-cache fan-out heals as well.
/// (Purged-rows gap: see [`import_and_project`]'s docs — pre-existing #2128
/// limitation, additive fallback only.)
///
/// No rank-only hint on the healing fallback: it exists because we do NOT know
/// what SQL is missing, so every block gets the full treatment (#3162).
/// `rank_only_blocks` is already empty at the call site — it is a subset of the
/// empty `changed_blocks` that got us into this branch — but say so explicitly
/// rather than leaning on that.
fn healing_fallback_delta(
    registry: &LoroEngineRegistry,
    device_id: &str,
    space_id: &SpaceId,
) -> Result<HealingDelta, AppError> {
    let (full, defs) = registry.with_engine(space_id, device_id, |engine| {
        Ok::<_, AppError>((engine.live_blocks_preorder(), engine.read_property_defs()?))
    })??;
    Ok((
        full,
        Vec::new(),
        agaric_engine::loro::engine::TagScope::Global,
        defs.into_iter().map(|(key, _)| key).collect(),
    ))
}

/// Whether a no-op import diff may take the #2264 fast path — see the "#2264 —
/// no-op short-circuit" section of [`import_and_project`] for the trust rule.
async fn noop_import_is_trusted(
    pool: &SqlitePool,
    space_id: &SpaceId,
    inbox_ids: &[i64],
    delivery: InboundDeliveryKind,
) -> Result<bool, AppError> {
    match delivery {
        // The replayed slot itself proves the projection never committed.
        InboundDeliveryKind::RecoveryReplay => Ok(false),
        // Trusted iff no OTHER slot (a prior delivery's failed
        // projection, whose ops this payload may duplicate) is pending
        // for this space. Runtime query (not `query!`): one-off
        // static-string probe on the rare no-op path.
        InboundDeliveryKind::Live => {
            // dynamic-sql: static-string COUNT probe guarding the no-op fast path
            // (#2264 review); runtime form to keep the rare path off the macro cache.
            let total: i64 =
                sqlx::query_scalar("SELECT COUNT(*) FROM loro_sync_inbox WHERE space_id = ?")
                    .bind(space_id.as_str())
                    .fetch_one(pool)
                    .await?;
            // #3164: "no OTHER slot pending for this space" now means
            // "every slot in this space belongs to THIS payload". Counting
            // our own still-present ids (rather than subtracting
            // `inbox_ids.len()`) keeps the answer exact if one of them
            // raced away, and for the one-id live payload it is literally
            // the pre-#3164 `... AND id != ?` count.
            let mut ours_present: i64 = 0;
            for id in inbox_ids {
                let present: Option<i64> = sqlx::query_scalar!(
                    r#"SELECT 1 as "exists!: i64" FROM loro_sync_inbox WHERE id = ?"#,
                    id,
                )
                .fetch_optional(pool)
                .await?;
                ours_present += i64::from(present.is_some());
            }
            Ok(total == ours_present)
        }
    }
}

/// #2292: durable tombstone of the purged id set on the write-ahead inbox
/// slot. Written in its OWN autocommit tx on `pool` — NOT the Phase-2
/// projection tx below — precisely so it survives a crash mid-projection:
/// the slot row (INSERTed before the engine import) and this tombstone must
/// both outlive the window in which the engine has already imported the
/// purge but the SQL Pass-D sweep has not yet committed. On recovery the
/// engine delta is empty (the subtree is already gone), so the purged set
/// can no longer be recomputed from the engine — this durable copy is the
/// only way to re-sweep the stale SQL rows without a FORBIDDEN "SQL minus
/// engine" reconcile (#779). Cleared for free by the in-tx slot DELETE when
/// the projection commits.
///
/// Placed right after the engine import to minimize the window in which the
/// engine may be persisted (periodic `save_all_engines`) with no durable
/// tombstone yet.
///
/// Guard: only when the engine actually purged something this import. The
/// empty-set skip is load-bearing on the replay re-import path — replay's
/// engine delta is empty, so writing an empty tombstone here would CLOBBER
/// the real one recovered from the row.
async fn stamp_purged_tombstone(
    pool: &SqlitePool,
    inbox_ids: &[i64],
    purged_blocks: &[agaric_core::ulid::BlockId],
    tombstone_purged: &[agaric_core::ulid::BlockId],
) -> Result<(), AppError> {
    if !purged_blocks.is_empty() {
        // #2292 (CR, Fix 5): persist the UNION of the engine's purged set and
        // any tombstone recovered from this row, so a recovery re-import that
        // recomputes a non-empty purge set does not overwrite/lose the
        // originally-recovered tombstone ids. `BlockId` is
        // `#[serde(transparent)]`, so serializing the `&str` view yields the
        // identical JSON array of id strings the decoder expects. On the live
        // path `tombstone_purged` is empty, so the union is exactly
        // `purged_blocks` (unchanged behaviour). `AppError: From<serde_json::Error>`
        // handles the (only theoretically possible) encode failure.
        let mut union: Vec<&str> = purged_blocks
            .iter()
            .map(agaric_core::ulid::BlockId::as_str)
            .collect();
        union.extend(
            tombstone_purged
                .iter()
                .map(agaric_core::ulid::BlockId::as_str),
        );
        union.sort_unstable();
        union.dedup();
        let purged_json = serde_json::to_string(&union)?;
        // #3164: on a batch the engine resolved ONE union purge delta, which
        // cannot be attributed back to an individual blob — so stamp the union
        // on EVERY slot in the batch. That is the conservative direction: if
        // the projection tx rolls back, each surviving slot carries at least
        // the ids it would have carried alone, so the next boot re-sweeps at
        // least as much. Over-broad tombstones are harmless because Pass D
        // sweeps only the ids no engine holds. Single-id (live) behaviour is
        // unchanged.
        for id in inbox_ids {
            sqlx::query!(
                "UPDATE loro_sync_inbox SET purged_ids = ? WHERE id = ?",
                purged_json,
                id,
            )
            .execute(pool)
            .await?;
        }
    }
    Ok(())
}

/// #3194 (#535) — decide, BEFORE anything is deleted, which slots this import
/// has actually earned the right to clear.
///
/// The replay gate admits a blob on the strength of its declared
/// `partial_end_vv` and advances its cumulative base by the same value, which
/// assumes every blob's per-peer counter range is contiguous. Blobs loro's
/// `export(updates)` produces are — but a merged, truncated or hand-crafted
/// one need not be, and `LoroDoc::import*` returns `Ok` even when it parked
/// part of the payload in `pending_changes` for missing deps. Either way the
/// ops are not in the op-log, so they were not diffed, not projected, and the
/// slot that holds their only durable copy must survive. Requiring the
/// post-import `oplog_vv()` to actually reach the declared frontier closes
/// both without touching the gate's admission logic.
///
/// Counter semantics: both sides are `VersionVector` counters (EXCLUSIVE
/// ends), so "covered" is `local >= declared` — see `LoroEngine::oplog_shortfall`.
///
/// #3213: the same rule now runs for the live apply and per-row replay
/// paths, whose condition comes from the blob's own `partial_end_vv` rather
/// than from a batch gate verdict. Nothing here is path-specific — the
/// `require_covered` pairs are simply supplied by three callers now instead
/// of one.
fn clearable_slot_ids(
    registry: &LoroEngineRegistry,
    device_id: &str,
    space_id: &SpaceId,
    inbox_ids: &[i64],
    require_covered: &[(i64, Vec<(PeerID, Counter)>)],
    pending_changes: &[(PeerID, Counter, Counter)],
) -> Result<Vec<i64>, AppError> {
    if !pending_changes.is_empty() {
        tracing::warn!(
            space_id = space_id.as_str(),
            slots = inbox_ids.len(),
            pending = ?pending_changes,
            "#3194: the import left changes buffered in loro's pending_changes — \
             they are not in the op-log and were not projected; any slot whose \
             frontier they cover is kept for a later boot"
        );
    }
    // NOTE: only the DELETE sites (`clear_inbox_slots` and the no-op fast path
    // in `import_and_project`) switch to this narrowed set. The #2292
    // `purged_ids` tombstone stamp and the #2264 no-op probe keep using the full
    // `inbox_ids`, because a slot that is KEPT still needs its durable tombstone
    // for the boot that finally clears it.
    let clearable_ids: Vec<i64> = if require_covered.is_empty() {
        inbox_ids.to_vec()
    } else {
        let shortfalls: Vec<(i64, Option<String>)> =
            registry.with_engine(space_id, device_id, |engine| {
                inbox_ids
                    .iter()
                    .map(|id| {
                        let shortfall = require_covered
                            .iter()
                            .find(|(slot, _)| slot == id)
                            .and_then(|(_, end_vv)| engine.oplog_shortfall(end_vv));
                        (*id, shortfall)
                    })
                    .collect()
            })?;
        let mut clearable = Vec::with_capacity(shortfalls.len());
        for (id, shortfall) in shortfalls {
            match shortfall {
                None => clearable.push(id),
                Some(reason) => tracing::warn!(
                    space_id = space_id.as_str(),
                    inbox_id = id,
                    reason = %reason,
                    "#3194: the import did not reach this slot's declared end \
                     frontier, so its content is not in the projection — keeping \
                     the durable slot for a later boot (#535)"
                ),
            }
        }
        clearable
    };
    Ok(clearable_ids)
}

/// What an import resolved, or why it failed, and the Loro update it added to
/// the engine's op log either way.
type ImportedWithDelta = (
    Result<agaric_engine::loro::engine::ImportDelta, AppError>,
    Option<Vec<u8>>,
);

/// #2188: the CRDT import (decode + diff resolution) is CPU-bound and runs while
/// holding this space's engine mutex (#2205 — per-space). `cpu_block_in_place`
/// lets the multi-thread reactor drive other tasks for the duration without
/// releasing the lock (the guard is held across the decode, so same-space
/// atomicity vs concurrent mutation is unchanged). The `!Send` guard is fine
/// inside the closure — it runs inline on this same worker thread. See
/// [`cpu_block_in_place`] for the current-thread-runtime fallback.
///
/// #6525: the space is marked dirty only when the import added something to
/// its op log, so a redelivered or empty update leaves it clean.
///
/// #6521: also returns the Loro update the import added to the op log, for
/// the caller to save in `loro_doc_delta` with the projection. It is exported
/// here, under the engine lock, and not taken from the inbound bytes: an
/// import can append ops of this device's own (the one-time sibling-order
/// migration), and can leave part of a blob pending.
fn import_payload_into_engine(
    registry: &LoroEngineRegistry,
    device_id: &str,
    space_id: &SpaceId,
    payload: agaric_engine::loro::engine::ImportPayload<'_>,
) -> Result<ImportedWithDelta, AppError> {
    cpu_block_in_place(|| {
        registry.with_engine(space_id, device_id, |engine| {
            engine.capturing_delta(|engine| match payload {
                agaric_engine::loro::engine::ImportPayload::Single(bytes) => {
                    engine.import_with_changed_purged_tagscope(bytes)
                }
                // #3164: N blobs, ONE diff event, ONE resolved delta — see
                // `import_batch_with_changed_purged_tagscope` for the loro
                // citation. A blob that fails leaves the others imported: the
                // delta describes them and carries the error, so the caller
                // projects them and deletes no slot, leaving every slot for
                // its per-row retry.
                agaric_engine::loro::engine::ImportPayload::Batch(blobs) => {
                    engine.import_batch_with_changed_purged_tagscope(blobs)
                }
            })
        })
    })?
}

/// Import `bytes` into the per-space engine and project every changed
/// block into the SQL `blocks` table (+ properties / tags / deleted_at),
/// clearing the write-ahead inbox slot `inbox_id` atomically with the
/// projection.
///
/// #535: this is the shared import+project core called by both
/// [`apply_remote`] (after it has durably written the inbox slot) and
/// boot recovery (`crate::recovery::replay_sync_inbox` (app-side), via
/// [`replay_inbox_row`]). The Phase-2 tx's `DELETE FROM loro_sync_inbox
/// WHERE id = ?` makes "slot cleared" and "SQL projected" a single atomic
/// fact — a crash either leaves the slot present (replay re-runs this) or
/// gone (projection committed).
///
/// Idempotency contract: re-running this with the SAME bytes is safe —
/// Loro import is idempotent and every SQL projection here is an upsert —
/// which is exactly what makes boot replay (and a double replay) safe.
///
/// Returns the live blocks the import changed (projected in Passes A–C). The
/// blocks it took out of the doc are recorded for [`sweep_deferred_purges`]
/// (Pass D, #5712), which reports them when the session ends.
///
/// ## Kept slots are retained, and now terminate in quarantine (#3226)
///
/// **This section's original claim — "there is no retry cap and no quarantine" —
/// is no longer true, and the paragraphs below are kept because the reasoning
/// that made retention unbounded is exactly the reasoning quarantine had to
/// respect.** What #3226 added is the missing third option: a slot that stays
/// unresolved across
/// [`QUARANTINE_AFTER_BOOTS`](super::loro_sync_quarantine::QUARANTINE_AFTER_BOOTS)
/// boot replays is MOVED — in one transaction, never dropped — into
/// `loro_sync_quarantine`. That is not the cap this section rejects: no content
/// is deleted, the durable record survives byte-for-byte, and the blob becomes
/// queryable (`loro_sync_quarantine::list_quarantined_slots`) instead of
/// re-erroring every boot. Only the *retrying* is bounded. The accounting lives
/// in `replay_inbox_batch` (the boot path); the live path below is unchanged and
/// never charges a boot against a slot it just inserted.
///
/// The original reasoning, unedited:
///
/// A slot whose `require_covered` frontier the post-import op-log did not reach
/// is KEPT: nothing was projected for it, so its row is the only surviving copy
/// of that content. #3194 introduced this for the batch replay path; #3213
/// extends it to [`apply_remote`] and [`replay_inbox_row`], which is a real
/// widening of the surface — the live path handles far more blobs than boot
/// replay does — and is recorded here rather than left implicit.
///
/// There is no retry cap and no quarantine. A permanently-unsatisfiable blob is
/// re-imported once per boot, kept again, and logged as an error, indefinitely.
/// That is accepted, for three reasons:
///
/// * The only "bound" available without new storage is DELETING the row, which
///   is precisely the #535 violation this check exists to prevent: unrecoverable
///   loss of content that reached neither the op-log nor SQL. A cap would trade
///   a bounded, visible annoyance for unbounded, silent data loss.
/// * Retrying is not a loop: `recovery::sync_inbox::replay_sync_inbox` advances
///   its `id > last_seen` cursor past every row BEFORE attempting it, so a kept
///   slot is attempted at most once per boot and can never wedge the walk.
/// * The added live-path volume is small in practice, because the live path is
///   already gated: an `Update`'s `from_vv` is reachability-checked BEFORE the
///   inbox insert and a fork is refused outright, so reaching a shortfall needs
///   a sender that declared a base it did not supply, or a truncated / corrupt
///   blob. The common transient case — a dep that arrives in a LATER live
///   message — self-heals at the next boot, when the replay re-imports the kept
///   blob against an engine that now holds the dep and the slot clears. Pinned
///   end-to-end, across a real persist + rehydrate boundary, by
///   `kept_slot_self_heals_at_the_next_boot_once_the_dependency_lands_3213`.
///
/// What the retention costs while it lasts is NOT "one row", and saying so would
/// repeat the dressing-up #3213 was filed to stop. Two things scale with it:
///
/// * On the LIVE path a row is inserted per DELIVERY, before the import, so a
///   blob redelivered N times while its dep is still missing leaves N kept rows,
///   each holding the full payload (pre-#3213 it left none). Boot replay clears
///   them all — same space, so at most one batch per chunk — but until then the
///   footprint is N payloads.
/// * A kept slot makes every later LIVE no-op import in that space UNTRUSTED
///   (the #2264 trust rule below is "no OTHER slot pending"), so each one takes
///   the healing fallback — a whole-tree reproject plus a global tag rebuild —
///   instead of the cheap autocommit DELETE. That is the pre-existing #2264
///   behaviour for any leftover slot; what #3213 changes is that it becomes
///   reachable in a steady state rather than only after a crash.
///
/// Both are bounded by how long the shortfall lasts, and both are the right side
/// of the trade against silently dropping unprojected content — but they are why
/// the quarantine follow-up below is worth doing rather than optional polish.
///
/// The genuinely missing piece was a resolution path for the permanent case:
/// durable QUARANTINE (move the bytes to a side table, stop retrying, surface it
/// to the user) rather than a cap that deletes. That is what #3226 built — see
/// [`super::loro_sync_quarantine`]. Both costs above are now bounded by the boot
/// budget rather than by "how long the shortfall lasts": once a slot is
/// quarantined it stops holding an inbox row, so it stops making later Live
/// no-op imports in its space untrusted.
///
/// ## #2264 — no-op short-circuit (and when it must NOT fire)
///
/// A redelivered / echoed payload that adds zero new ops (the engine's
/// oplog-frontier check, #2036) produces empty changed + purged sets and an
/// empty tag scope. An empty import diff proves the ENGINE already holds
/// every op in `bytes` — it does NOT prove SQL ever projected them. The two
/// facts diverge exactly when a prior delivery of these ops imported them
/// into the engine but died before its projection tx committed: that failure
/// always leaves ITS OWN write-ahead inbox slot behind (#535), and
/// `loro_doc_state` may meanwhile have been persisted ahead of SQL (the
/// periodic / exit `save_all_engines`). So the fast path — skip the whole
/// Phase-2 projection tx, clear the slot with a single autocommit DELETE
/// instead of a `BEGIN IMMEDIATE` writer-lock round-trip — is taken only
/// when the caller-supplied [`InboundDeliveryKind`] lets us rule that out:
///
/// * [`InboundDeliveryKind::Live`]: trusted iff NO OTHER inbox slot exists
///   for this space (ours was just inserted by [`apply_remote`]). A leftover
///   slot marks a prior failed projection whose ops this redelivery may
///   duplicate — SQL could be stale, so fall through to the full-projection
///   fallback, which heals it immediately.
/// * [`InboundDeliveryKind::RecoveryReplay`] (#535 boot path): NEVER trusted
///   — the slot being replayed is itself the evidence that the projection
///   for these bytes never committed (it is deleted only in-tx with a
///   committed projection).
///
/// The untrusted fallback reprojects the WHOLE live tree with a global
/// tag-inheritance rebuild — the pre-#2036 recovery behaviour (idempotent
/// upserts), returned as the changed set so the caller's FTS / cache fan-out
/// heals too. Gap boundary (#2128 / #2292): the additive Live no-op fallback
/// still cannot sweep purged rows — a purge whose Pass D never committed is
/// invisible to a redundant re-import (the engine index already dropped the
/// subtree, so the purged delta is empty), so this fallback leaves those stale
/// rows (pre-existing #2128). The RECOVERY-REPLAY path, however, IS now fixed:
/// it re-sweeps them from the durable `purged_ids` tombstone persisted on the
/// inbox row (#2292), independent of the (empty) re-import delta. Remaining
/// non-goal: a Live redelivery into a space that still holds a leftover
/// tombstoned slot reprojects the tree but does NOT consult that slot's
/// tombstone, so its stale rows persist until the next boot replay sweeps them
/// (down from "forever").
// #2292: crossed the 7-arg clippy ceiling adding `inbox_id` + `tombstone_purged`
// (the durable-tombstone plumbing). Threading them as fields of a struct here
// would obscure the linear import→project flow for no real benefit.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn import_and_project(
    pool: &SqlitePool,
    registry: &LoroEngineRegistry,
    device_id: &str,
    space_id: &SpaceId,
    payload: agaric_engine::loro::engine::ImportPayload<'_>,
    inbox_ids: &[i64],
    tombstone_purged: &[agaric_core::ulid::BlockId],
    require_covered: &[(i64, Vec<(PeerID, Counter)>)],
    delivery: InboundDeliveryKind,
) -> Result<
    (
        Vec<agaric_core::ulid::BlockId>,
        Vec<agaric_engine::loro::engine::KeptLocalText>,
    ),
    AppError,
> {
    let mut unsaved_delta = None;
    let projected = import_and_project_saving(
        pool,
        registry,
        device_id,
        space_id,
        payload,
        inbox_ids,
        tombstone_purged,
        require_covered,
        delivery,
        &mut unsaved_delta,
    )
    .await;
    // #6521: the engine keeps what the import added whatever became of its
    // projection, and a retry of the same bytes adds nothing, so the delta
    // the projection did not commit is saved on its own.
    if let Some(delta) = unsaved_delta {
        let saved = match pool.acquire().await {
            Ok(mut conn) => {
                agaric_engine::loro::delta::insert_delta(&mut conn, space_id, &delta).await
            }
            Err(e) => Err(e),
        };
        if let Err(error) = saved {
            tracing::warn!(
                space_id = space_id.as_str(),
                %error,
                "loro_sync: an import's loro_doc_delta row was not saved; the next \
                 snapshot pass saves its space"
            );
        }
    }
    projected
}

/// The trusted no-op fast path of [`import_and_project`]: clear the slots with
/// no projection.
///
/// #6521: an import that changed nothing projected can still have added ops,
/// and they are saved before their slot goes.
///
/// #3213: `clearable_ids`, not `inbox_ids`. Since the live path also supplies
/// a delete condition this is no longer trivially the same set: the #2264
/// trust rule proves only that the ENGINE already held everything in `bytes`,
/// which is exactly what an unmet declared frontier contradicts. When the two
/// disagree, the frontier wins — "the op-log never reached this content"
/// outranks "the diff was empty", and the slot stays (#535). A no-op import
/// whose op-log DOES cover the frontier (the ordinary echo) is unaffected.
async fn clear_trusted_noop_slots(
    pool: &SqlitePool,
    space_id: &SpaceId,
    unsaved_delta: &mut Option<Vec<u8>>,
    clearable_ids: &[i64],
) -> Result<(), AppError> {
    if let Some(delta) = unsaved_delta.as_deref() {
        let mut conn = pool.acquire().await?;
        agaric_engine::loro::delta::insert_delta(&mut conn, space_id, delta).await?;
    }
    *unsaved_delta = None;
    for id in clearable_ids {
        sqlx::query!("DELETE FROM loro_sync_inbox WHERE id = ?", id)
            .execute(pool)
            .await?;
    }
    Ok(())
}

/// [`import_and_project`]'s body. `unsaved_delta` holds what the import added
/// to the engine from the import until a transaction has saved it.
///
/// An import can fail after part of it landed (a replay batch keeps what its
/// other blobs imported). That part is projected here as any import is, its
/// purges and kept blocks included, because no retry imports it again; no slot
/// is cleared, and the import's error is returned in place of `Ok`.
///
/// No test reaches the trusted no-op exit with a failed import, and none can.
/// Only a live delivery is trusted, and it is one blob, which loro imports
/// whole or not at all: its failure lands nothing and is an `Err` from the
/// import, with no kept block to report. Only a replay batch fails with part
/// landed, and a replay is never trusted.
#[allow(clippy::too_many_arguments)]
async fn import_and_project_saving(
    pool: &SqlitePool,
    registry: &LoroEngineRegistry,
    device_id: &str,
    space_id: &SpaceId,
    // #3164: ONE inbound blob (the live `apply_remote` shape) or a whole boot-
    // replay batch imported as a single diff-producing unit. Everything after
    // the import is payload-agnostic — the passes below project the UNION the
    // engine resolved, which is what a batch import yields in one diff event.
    payload: agaric_engine::loro::engine::ImportPayload<'_>,
    // #3164: the write-ahead slot(s) this payload came from — one id on the
    // live path, the whole batch on boot replay. EVERY id here is cleared in
    // the SAME Phase-2 tx as the projection, so the #535 hinge ("a slot is
    // deleted IFF its projection committed") holds for a batch exactly as it
    // does for a row: the tx commits all of them or none of them.
    inbox_ids: &[i64],
    // #2292: purged ids recovered from a crashed apply's durable tombstone
    // (`loro_sync_inbox.purged_ids`). Unioned into Pass D so a purge whose
    // engine delta is now empty (subtree already gone) is still re-swept from
    // SQL. Empty on the live apply path (the engine delta carries the set).
    // #3164: on a batch this is the UNION of the batch's recovered tombstones.
    tombstone_purged: &[agaric_core::ulid::BlockId],
    // #3194: per-slot delete CONDITION — `(inbox_id, end_vv)` pairs, where
    // `end_vv` is the `(peer, exclusive-end-counter)` frontier that slot's blob
    // declared. A listed slot is cleared only once the POST-import `oplog_vv()`
    // demonstrably reaches its frontier; an unmet one keeps its durable row for
    // a later boot. Slots absent from the slice are unconditional, so a partial
    // list is safe, and an EMPTY slice means "no condition at all".
    //
    // #3213: EVERY inbound path now supplies one. The batch replay takes it
    // from `ReplayBlobGate::Accept { end_vv }`; `apply_remote` and
    // `replay_inbox_row`, which run no batch gate, take it from the blob's own
    // `partial_end_vv` via `LoroEngine::screen_inbound_blob` — the same
    // metadata the gate decodes, through the same `declared_end_vv` helper, so
    // the three paths cannot mean different things by "the declared frontier".
    // The empty-slice / absent-id escapes survive only for a blob that declares
    // nothing or whose metadata would not decode.
    require_covered: &[(i64, Vec<(PeerID, Counter)>)],
    delivery: InboundDeliveryKind,
    unsaved_delta: &mut Option<Vec<u8>>,
) -> Result<
    (
        Vec<agaric_core::ulid::BlockId>,
        Vec<agaric_engine::loro::engine::KeptLocalText>,
    ),
    AppError,
> {
    // Phase 1 — import bytes into the engine, capture changed AND purged
    // blocks. #2128: a remote `PurgeBlock` removes the seed + its whole
    // subtree from the engine index and so never appears in `changed_blocks`
    // (which enumerates only the live tree). The purged delta drives Pass D
    // below; without it the purged rows + descendants linger in SQL forever.
    // #2036: the engine resolves the import diff to the precise set of changed
    // (live) blocks, the purged set, and a `TagScope` describing how to refresh
    // the inherited-tag cache — falling back to a whole-tree enumeration +
    // global rebuild on any diff shape it cannot resolve.
    let (imported, engine_delta) =
        import_payload_into_engine(registry, device_id, space_id, payload)?;
    *unsaved_delta = engine_delta;
    let agaric_engine::loro::engine::ImportDelta {
        changed: changed_blocks,
        // #3162: the subset of `changed_blocks` whose ONLY altered projected
        // column is the dense sibling `position`. Passes A(properties)/B/C are
        // skipped for these below; ignoring this hint would simply restore the
        // pre-#3162 (fully correct, just slower) behaviour.
        rank_only: rank_only_blocks,
        purged: purged_blocks,
        tag_scope,
        def_keys,
        // #3194: changes loro parked in `pending_changes` for missing deps. They
        // are NOT in the op-log and were NOT projected, yet the import returned
        // `Ok`. Logged here for diagnosis; the delete condition itself is
        // enforced against `oplog_vv()` below, which is the stronger statement
        // (a pending change is exactly one the op-log did not advance over).
        pending: pending_changes,
        kept,
        failed,
    } = imported?;

    save_kept_blocks(pool, registry, &kept).await?;

    let clearable_ids = clearable_slot_ids(
        registry,
        device_id,
        space_id,
        // A failed import clears no slot.
        if failed.is_some() { &[] } else { inbox_ids },
        require_covered,
        &pending_changes,
    )?;

    stamp_purged_tombstone(pool, inbox_ids, &purged_blocks, tombstone_purged).await?;

    // #2264: complete no-op import diff (a redelivered / echoed payload that
    // added zero new ops — the engine's oplog-frontier short-circuit, #2036).
    // The empty diff proves the ENGINE already had everything in `bytes`; it
    // does NOT prove SQL projected it — see the "#2264 — no-op short-circuit"
    // section of the fn docs for the trust rule applied here. The trusted
    // fast path's only remaining obligation is clearing the write-ahead inbox
    // slot (#535) with a single autocommit DELETE (no `BEGIN IMMEDIATE`
    // writer lock); the DELETE is a no-op if the row is already gone,
    // preserving the double-replay safety of the tx-coupled path below.
    let noop_diff = is_noop_diff(&changed_blocks, &purged_blocks, &def_keys, &tag_scope);
    // `changed_blocks` is `mut` for the #4083 ancestor backfill below, which may
    // prepend engine ancestors SQL has no row for.
    let (mut changed_blocks, rank_only_blocks, tag_scope, def_keys) = if noop_diff {
        let trusted = noop_import_is_trusted(pool, space_id, inbox_ids, delivery).await?;
        if trusted {
            clear_trusted_noop_slots(pool, space_id, unsaved_delta, &clearable_ids).await?;
            return failed.map_or(Ok((changed_blocks, kept)), Err);
        }
        healing_fallback_delta(registry, device_id, space_id)?
    } else {
        (changed_blocks, rank_only_blocks, tag_scope, def_keys)
    };

    // Phase 2 — project each changed block to SQL in a single tx.
    //
    let (mut block_states, ancestor_candidates, ancestor_states) = read_projection_states(
        registry,
        device_id,
        space_id,
        &changed_blocks,
        &rank_only_blocks,
    )?;

    let mut tx = begin_projection_tx(pool).await?;

    backfill_missing_ancestors(
        &mut tx,
        space_id,
        &ancestor_candidates,
        ancestor_states,
        &mut changed_blocks,
        &mut block_states,
    )
    .await?;

    project_space_block_first(space_id, &mut changed_blocks, &mut block_states);

    let new_rows = brings_new_block_rows(&mut tx, &changed_blocks, &block_states).await?;

    let retyped = project_pass_defs(&mut tx, registry, device_id, space_id, &def_keys).await?;

    project_pass_a(&mut tx, space_id, &changed_blocks, &block_states).await?;

    project_pass_b(&mut tx, registry, &changed_blocks, &block_states).await?;

    let engine = (registry, device_id, space_id);
    let swept_tombstones = project_pass_c(&mut tx, engine, &changed_blocks, &block_states).await?;

    restamp_kept_pages(&mut tx, &kept).await?;

    project_pass_d(&mut tx, registry, &purged_blocks, tombstone_purged).await?;

    let (healed, tagged) = project_pass_dropped(&mut tx, registry, new_rows).await?;

    clear_inbox_slots(&mut tx, &clearable_ids, space_id, unsaved_delta.as_deref()).await?;

    let changed_blocks = with_reprojected(changed_blocks, retyped, healed);
    commit_projection(tx, pool, space_id, &block_states, &changed_blocks).await?;
    *unsaved_delta = None;

    fan_out_swept_tombstones(pool, registry, device_id, space_id, &swept_tombstones).await;

    refresh_tag_inheritance(pool, tag_scope, &tagged).await;

    failed.map_or(Ok((changed_blocks, kept)), Err)
}

/// Boot-recovery entry point: re-run `import_and_project` for a single
/// leftover write-ahead inbox row `(space_id, bytes, inbox_id)`.
///
/// #535: thin `pub(crate)` wrapper so the recovery module doesn't need to
/// reconstruct a [`SpaceId`] or know the projection internals. Returns the
/// changed block ids so the caller can fan out the SAME
/// inbound cache/FTS rebuilds the live path fires after `apply_remote`
/// (`Materializer::enqueue_inbound_sync_rebuilds` (app-side, via the `ApplyHost` trait)) —
/// the per-block projection here does NOT refresh the derived caches or the
/// FTS index, and no later boot step reconciles them. On success the inbox
/// row is deleted (in-tx, by `import_and_project`); on error the row is left
/// in place so a later boot can retry.
///
/// #792 / #1054: before the import, two guards mirror `apply_remote`'s
/// pre-import gates and DROP the slot (their own small DELETE) rather than
/// Import it: the own-peer fork guard (#792) and the `from_vv`
/// reachability gate (#1054). Both routes leave the next live sync session to
/// re-detect the condition in `apply_remote` and fall back to snapshot
/// catch-up — preventing a permanent poison row that would re-error at every
/// boot.
///
/// #3213 / #3194 / #535: on the success path the row is deleted only if the
/// post-import `oplog_vv()` actually reached the frontier the blob DECLARED
/// (`ImportBlobMetadata::partial_end_vv`, recovered by
/// `LoroEngine::screen_inbound_blob`). A blob whose changes park in
/// `pending_changes` — the shape this path meets when `replay_inbox_batch`
/// falls back to per-slot retries and a blob's dependency lived in a SIBLING
/// slot — is not in the op-log and was not projected, so its row is the only
/// copy of that content and survives. `Ok` therefore no longer implies "slot
/// cleared"; callers that count clears must probe the table (see
/// `replay_inbox_batch`).
///
/// That keeps poison ISOLATION intact — a kept slot still returns `Ok`, so the
/// caller's walk moves on to the next blob. `recovery::sync_inbox::replay_sync_inbox`
/// advances its `id > last_seen` cursor past every row BEFORE attempting it, so
/// nothing is re-fetched within a boot.
///
/// #3226: "retried once per boot, forever" is now "retried once per boot until
/// the boot budget runs out". This function does NOT do that accounting — its
/// caller [`replay_inbox_batch`] does, once per slot per boot, because only the
/// caller can tell a kept slot apart from a cleared one after the fact. See
/// [`super::loro_sync_quarantine`].
pub async fn replay_inbox_row(
    pool: &SqlitePool,
    registry: &LoroEngineRegistry,
    device_id: &str,
    space_id: &str,
    bytes: &[u8],
    inbox_id: i64,
    // #2292: purged ids decoded from this row's durable `purged_ids` tombstone
    // (empty for a non-purge slot). Forwarded into `import_and_project` so
    // Pass D defers the stale SQL rows to the next completed pull's sweep even
    // though the re-imported engine delta is now empty.
    tombstone_purged: &[agaric_core::ulid::BlockId],
) -> Result<Vec<agaric_core::ulid::BlockId>, AppError> {
    let space = SpaceId::from_trusted(space_id);

    // #792: mirror `apply_remote`'s own-peer fork guard. `apply_remote`
    // refuses to even write a forked blob into the inbox, but a slot
    // persisted by a pre-#792 build (or a blob that only became forked
    // relative to the engine after a crazy crash interleave) would
    // otherwise be imported at every boot — corrupting loro-internal's
    // causal state (debug panic → SIGABRT → boot crash loop). Replaying
    // it can never succeed, so drop the slot (its own tiny commit, like
    // the in-tx DELETE on the success path) and skip: the next sync
    // session re-detects the fork in `apply_remote` and routes into the
    // snapshot catch-up that heals it.
    //
    // #3213: the same decode also recovers the frontier this blob DECLARES —
    // the per-row path's substitute for the batch gate's
    // `ReplayBlobGate::Accept { end_vv }`, used as the slot-delete condition
    // below (one `decode_import_blob_meta` for both facts).
    let screen = registry.with_engine(&space, device_id, |engine| {
        engine.screen_inbound_blob(bytes)
    })?;
    if let Some(reason) = screen.fork {
        tracing::warn!(
            space_id,
            inbox_id,
            reason = %reason,
            "loro_sync: boot-replay inbox slot forks our own (peer,counter) \
             space (#792); dropping the slot — the next sync session will \
             fall back to snapshot catch-up"
        );
        sqlx::query!("DELETE FROM loro_sync_inbox WHERE id = ?", inbox_id)
            .execute(pool)
            .await?;
        return Ok(Vec::new());
    }

    // #1054: mirror `apply_remote`'s live reachability gate.
    // `apply_remote` refuses to import an `Update` whose declared `from_vv`
    // is unreachable from our `oplog_vv()` — returning `SnapshotFallbackRequested`
    // BEFORE any side-effect — because such an update would otherwise surface
    // as an OPAQUE Loro decode error from `import_with_changed_blocks`. The
    // boot-replay path here imported unconditionally, so a slot whose causal
    // base out-runs the rehydrated-then-op-log-replayed engine (the engine can
    // be BEHIND the surviving Update's base: `loro_doc_state` is persisted only
    // by snapshot passes, which a kill can precede, and op-log replay never
    // reconstructs remote Loro-only ops)
    // re-errored on EVERY boot — a permanent poison row.
    //
    // The inbox row stores only `(space_id, bytes)` — no `from_vv` — so we
    // recover the base from the blob itself (`partial_start_vv`) and run the
    // same reachability rule. Snapshot-shaped blobs are self-contained and
    // stay safe to import unconditionally (only Update-shaped blobs are gated,
    // exactly as in the live gate). On a miss, drop the slot via its own small
    // DELETE — mirroring the #792 fork branch above — and skip: the next live
    // sync session re-detects the gap in `apply_remote` and routes into the
    // snapshot catch-up that reconciles it. This trades a never-reconciled
    // poison slot for a clean, self-healing gap.
    let unreachable = registry.with_engine(&space, device_id, |engine| {
        engine.unreachable_update_in_blob(bytes)
    })?;
    if let Some(reason) = unreachable {
        tracing::warn!(
            space_id,
            inbox_id,
            reason = %reason,
            "loro_sync: boot-replay inbox slot's update base is unreachable from \
             the local engine (#1054); dropping the slot — the next sync session \
             will detect the gap and fall back to snapshot catch-up"
        );
        sqlx::query!("DELETE FROM loro_sync_inbox WHERE id = ?", inbox_id)
            .execute(pool)
            .await?;
        return Ok(Vec::new());
    }

    // The changed set is returned to the caller: `replay_sync_inbox`
    // accumulates it across all replayed slots and fires ONE
    // `enqueue_inbound_sync_rebuilds` fan-out — the same load-bearing
    // cache/FTS reconciliation the live path runs after every import
    // (session_state_machine.rs); the per-block projection alone leaves the
    // derived caches and FTS stale. `RecoveryReplay` disables the #2264
    // no-op fast path: this slot's survival proves its projection never
    // committed, even if the engine (rehydrated from a `loro_doc_state`
    // persisted ahead of the crash) already holds every op in `bytes` — the
    // full-projection fallback reconciles SQL instead of silently dropping
    // the slot.
    import_and_project(
        pool,
        registry,
        device_id,
        &space,
        agaric_engine::loro::engine::ImportPayload::Single(bytes),
        &[inbox_id],
        tombstone_purged,
        // #3213 (closes #3194's residual gap on this path): the per-row path
        // runs the single-blob guards rather than the batch gate, so it takes
        // the delete condition from the BLOB's own `partial_end_vv` instead of
        // from a gate verdict. That matters most exactly here: this path is the
        // poison-isolation fallback for a failed batch, where a blob whose
        // dependency came from a SIBLING slot is retried alone, parks in
        // `pending_changes` and is not projected. Its slot now SURVIVES rather
        // than being deleted as the only copy of that content (#535).
        //
        // Poison isolation is unaffected: keeping a slot still returns `Ok`, so
        // the caller's per-slot walk continues to the next blob, and the boot
        // walk advances its `id > last_seen` cursor past every row BEFORE
        // attempting it (`recovery::sync_inbox::replay_sync_inbox`) — a kept
        // slot is retried once per boot, never re-fetched inside one.
        &[(inbox_id, screen.declared_end_vv)],
        InboundDeliveryKind::RecoveryReplay,
    )
    .await
    .map(|(changed, _kept)| changed)
}

/// One leftover write-ahead inbox slot, as handed to [`replay_inbox_batch`].
///
/// Owns its blob so the batch can build the contiguous `&[Vec<u8>]`
/// `LoroDoc::import_batch` requires WITHOUT cloning the payloads — the #1574
/// memory bound (at most one chunk of blobs resident) must survive batching.
#[derive(Debug)]
pub struct InboxSlot {
    /// `loro_sync_inbox.id` — the slot cleared iff its projection commits.
    pub id: i64,
    /// The raw Loro-sync blob written ahead of the crashed import.
    pub bytes: Vec<u8>,
    /// #2292: ids decoded from this slot's durable `purged_ids` tombstone.
    pub tombstone_purged: Vec<agaric_core::ulid::BlockId>,
}

/// Union of the batch's durable tombstones — Pass D sweeps only the ids no
/// engine holds (#2292), so the union is safe.
fn batch_tombstone_union(accepted: &[InboxSlot]) -> Vec<agaric_core::ulid::BlockId> {
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    accepted
        .iter()
        .flat_map(|s| s.tombstone_purged.iter())
        .filter(|id| seen.insert(id.as_str().to_string()))
        .cloned()
        .collect()
}

/// #2292: decode this row's durable purged-id tombstone (a JSON
/// array written by the crashed apply BEFORE its projection tx).
/// NULL → no purge delta → empty set. A malformed tombstone must
/// NOT wedge boot: log + fall back to empty (the pre-#2292 additive
/// behaviour), never propagate the parse error out of the walk.
pub(crate) fn decode_purged_tombstone(
    inbox_id: i64,
    space_id: &str,
    purged_ids: Option<&str>,
) -> Vec<agaric_core::ulid::BlockId> {
    match purged_ids {
        None => Vec::new(),
        Some(json) => match serde_json::from_str(json) {
            Ok(ids) => ids,
            Err(e) => {
                tracing::warn!(
                    inbox_id,
                    space_id = %space_id,
                    error = %e,
                    "#2292: sync-inbox slot has an unparseable purged_ids \
                     tombstone — re-sweeping nothing from it (additive \
                     fallback still applies)"
                );
                Vec::new()
            }
        },
    }
}

/// The tombstone on a slot's row now. A batch whose projection failed stamped
/// what it purged after the walk read the row, and the retry's re-import
/// resolves no purge.
async fn stamped_tombstone(
    pool: &SqlitePool,
    space_id: &str,
    inbox_id: i64,
) -> Result<Vec<agaric_core::ulid::BlockId>, AppError> {
    let purged_ids = sqlx::query_scalar!(
        "SELECT purged_ids FROM loro_sync_inbox WHERE id = ?",
        inbox_id,
    )
    .fetch_optional(pool)
    .await?
    .flatten();
    Ok(decode_purged_tombstone(
        inbox_id,
        space_id,
        purged_ids.as_deref(),
    ))
}

/// Replay each accepted slot on its own after a batch failure, so one poison
/// blob cannot strand the rest of this space's slots.
///
/// #3213: `Ok` from [`replay_inbox_row`] no longer implies "slot cleared" — the
/// per-row path now keeps a slot whose blob the op-log did not reach, exactly as
/// the batch path does. Ask the table rather than assuming, so `replayed` stays
/// truthful and each survivor is reported for a later boot (same probe as the
/// batch success arm).
async fn replay_accepted_slots_individually(
    pool: &SqlitePool,
    registry: &LoroEngineRegistry,
    device_id: &str,
    space: &SpaceId,
    accepted: &[InboxSlot],
    blobs: &[Vec<u8>],
    out: &mut BatchReplayOutcome,
) -> Result<(), AppError> {
    for (slot, bytes) in accepted.iter().zip(blobs) {
        let tombstone_purged = stamped_tombstone(pool, space.as_str(), slot.id).await?;
        match replay_inbox_row(
            pool,
            registry,
            device_id,
            space.as_str(),
            bytes,
            slot.id,
            &tombstone_purged,
        )
        .await
        {
            Ok(changed) => {
                // #3213: `Ok` no longer implies "slot cleared" — the
                // per-row path now keeps a slot whose blob the op-log
                // did not reach, exactly as the batch path does. Ask
                // the table rather than assuming, so `replayed` stays
                // truthful and each survivor is reported for a later
                // boot (same probe as the batch success arm above).
                let still_there: Option<i64> = sqlx::query_scalar!(
                    r#"SELECT 1 as "exists!: i64" FROM loro_sync_inbox WHERE id = ?"#,
                    slot.id,
                )
                .fetch_optional(pool)
                .await?;
                match still_there {
                    None => out.replayed += 1,
                    Some(_) => {
                        // #3226 — same accounting as the batch arm. The
                        // declared frontier is re-derived from the blob
                        // here (`replay_inbox_row` does not return it),
                        // which costs one extra metadata decode on a
                        // path that is already the cold poison-isolation
                        // fallback and only for slots that did not
                        // clear.
                        let (screen, shortfall) =
                            registry.with_engine(space, device_id, |engine| {
                                let screen = engine.screen_inbound_blob(bytes);
                                let shortfall = engine.oplog_shortfall(&screen.declared_end_vv);
                                (screen, shortfall)
                            })?;
                        let reason = shortfall.unwrap_or_else(|| {
                            "kept after a committed projection although the op-log \
                             reports no shortfall (#3213/#535)"
                                .to_string()
                        });
                        account_unresolved_slot(
                            pool,
                            space.as_str(),
                            slot.id,
                            &screen.declared_end_vv,
                            &reason,
                            out,
                        )
                        .await?;
                    }
                }
                out.changed.extend(changed);
            }
            Err(e) => {
                // Poison slot: left in place by `replay_inbox_row`, so
                // a later boot retries it. Reported, never fatal —
                // the per-row walk's "log + continue" contract.
                //
                // #3226: this is the population the issue names as
                // "truncated blob, corrupt payload" — a blob that cannot
                // be imported AT ALL never reaches the frontier check
                // above, it errors out of `import_and_project`. It is
                // just as permanently stuck as an unmet frontier, so it
                // is charged against the same boot budget and lands in
                // the same quarantine. The blob's declared frontier is
                // whatever its metadata says (empty when the metadata
                // itself will not decode, which is the usual case here).
                let screen = registry
                    .with_engine(space, device_id, |engine| engine.screen_inbound_blob(bytes))?;
                let reason = format!("replay failed: {e}");
                account_unresolved_slot(
                    pool,
                    space.as_str(),
                    slot.id,
                    &screen.declared_end_vv,
                    &reason,
                    out,
                )
                .await?;
            }
        }
    }
    Ok(())
}

/// Probe every slot the committed batch projection was supposed to clear, and
/// count each one as replayed or charge it as a survivor.
///
/// #3194: "every accepted slot" is no longer the same as "every slot deleted" —
/// a blob whose declared end frontier the import never reached kept its row on
/// purpose. Count what actually went, rather than assuming, so the boot walk's
/// `replayed` total stays truthful and each survivor is reported for a later
/// boot.
async fn account_batch_survivors(
    pool: &SqlitePool,
    registry: &LoroEngineRegistry,
    device_id: &str,
    space: &SpaceId,
    inbox_ids: &[i64],
    declared_end_vv: &[(i64, Vec<(PeerID, Counter)>)],
    out: &mut BatchReplayOutcome,
) -> Result<(), AppError> {
    for id in inbox_ids {
        let still_there: Option<i64> = sqlx::query_scalar!(
            r#"SELECT 1 as "exists!: i64" FROM loro_sync_inbox WHERE id = ?"#,
            id,
        )
        .fetch_optional(pool)
        .await?;
        match still_there {
            None => out.replayed += 1,
            Some(_) => {
                // #3226: the slot did not clear. Charge it one boot
                // against the quarantine budget; once spent, its bytes
                // MOVE to `loro_sync_quarantine` and the retry loop for
                // this blob ends — without ever deleting an unprojected
                // payload (#535).
                let declared: Vec<(PeerID, Counter)> = declared_end_vv
                    .iter()
                    .find(|(slot, _)| slot == id)
                    .map(|(_, vv)| vv.clone())
                    .unwrap_or_default();
                let reason = registry
                    .with_engine(space, device_id, |engine| engine.oplog_shortfall(&declared))?
                    .unwrap_or_else(|| {
                        "kept after a committed projection although the op-log \
                         reports no shortfall (#3194/#535)"
                            .to_string()
                    });
                account_unresolved_slot(pool, space.as_str(), *id, &declared, &reason, out).await?;
            }
        }
    }
    Ok(())
}

/// #792 / #1054 pre-import gates, run over the WHOLE batch in id order against a
/// cumulative version base — see `gate_replay_blobs` for why the per-blob guards
/// cannot simply be mapped over the batch (a single peer's linear dep chain would
/// gate every blob but the first as unreachable).
///
/// Returns the accepted slots and, for each, the end frontier its blob DECLARED
/// (#3194, keyed by slot id). The gate advanced its cumulative base by exactly
/// these, so they are also the condition under which deleting the slot is honest
/// — see the `require_covered` parameter of [`import_and_project`]. Dropped slots
/// are deleted here and counted into `out`.
async fn gate_replay_slots(
    pool: &SqlitePool,
    registry: &LoroEngineRegistry,
    device_id: &str,
    space: &SpaceId,
    slots: Vec<InboxSlot>,
    out: &mut BatchReplayOutcome,
) -> Result<(Vec<InboxSlot>, Vec<(i64, Vec<(PeerID, Counter)>)>), AppError> {
    // `space.as_str()` for the log field, like every sibling here: it is the
    // uppercase spelling `SpaceId::from_trusted` normalises to (invariant #8),
    // so two log lines for one space cannot differ in case.
    let gates = {
        let blob_refs: Vec<&[u8]> = slots.iter().map(|s| s.bytes.as_slice()).collect();
        registry.with_engine(space, device_id, |engine| {
            engine.gate_replay_blobs(&blob_refs)
        })?
    };

    let mut accepted: Vec<InboxSlot> = Vec::with_capacity(slots.len());
    let mut declared_end_vv: Vec<(i64, Vec<(PeerID, Counter)>)> = Vec::with_capacity(slots.len());
    for (slot, gate) in slots.into_iter().zip(gates) {
        match gate {
            agaric_engine::loro::engine::ReplayBlobGate::Accept { end_vv } => {
                declared_end_vv.push((slot.id, end_vv));
                accepted.push(slot);
            }
            agaric_engine::loro::engine::ReplayBlobGate::Fork(reason) => {
                tracing::warn!(
                    space_id = space.as_str(),
                    inbox_id = slot.id,
                    reason = %reason,
                    "loro_sync: boot-replay inbox slot forks our own (peer,counter) \
                     space (#792); dropping the slot — the next sync session will \
                     fall back to snapshot catch-up"
                );
                sqlx::query!("DELETE FROM loro_sync_inbox WHERE id = ?", slot.id)
                    .execute(pool)
                    .await?;
                // A dropped slot IS cleared, so it counts as replayed —
                // identical to the per-row path, whose drop branches return
                // `Ok` and are counted by `replay_sync_inbox`.
                out.replayed += 1;
            }
            agaric_engine::loro::engine::ReplayBlobGate::Unreachable(reason) => {
                tracing::warn!(
                    space_id = space.as_str(),
                    inbox_id = slot.id,
                    reason = %reason,
                    "loro_sync: boot-replay inbox slot's update base is unreachable from \
                     the local engine (#1054); dropping the slot — the next sync session \
                     will detect the gap and fall back to snapshot catch-up"
                );
                sqlx::query!("DELETE FROM loro_sync_inbox WHERE id = ?", slot.id)
                    .execute(pool)
                    .await?;
                out.replayed += 1;
            }
        }
    }
    Ok((accepted, declared_end_vv))
}

/// #3164 — boot-recovery entry point for a whole batch of leftover slots that
/// all target the SAME space, in id (insert) order.
///
/// Collapses N imports + N projections + N slot deletes into one
/// `LoroDoc::import_batch`, one union projection and one transaction.
///
/// ## How #535 survives batching
///
/// The invariant is "a slot is deleted IFF its projection committed". Batching
/// only threatens it if the deletes and the projection can be observed apart,
/// so they are kept in the one Phase-2 tx inside `import_and_project`: it
/// commits (all N projections landed, all N slots gone) or rolls back (nothing
/// landed, all N slots survive for a later boot). There is no third outcome.
///
/// The one step batching genuinely widens is the ENGINE import, which is not
/// transactional: `import_batch` can fail and keep what its other blobs
/// imported. `import_and_project` projects that part, the blocks it purged and
/// kept included, and returns the error with **zero** slots deleted. The retry
/// below then finds those ops in the engine: its re-import is a no-op that
/// resolves no purge, and `RecoveryReplay` forces the full-projection
/// fallback before the slot clears.
///
/// ## Poison isolation
///
/// A batch import that fails must not let one bad blob strand its space's other
/// slots forever (the per-row walk's "log + continue" guarantee). On any batch
/// failure this falls back to replaying the accepted slots ONE AT A TIME
/// through [`replay_inbox_row`], which isolates the poison slot exactly as
/// before. A blob whose in-batch dependency did not land may then be dropped by
/// the per-row #1054 gate — the same self-healing outcome it would have had if
/// delivered alone (next sync session → snapshot catch-up), never a silent
/// projection loss.
///
/// #3213: that per-row retry now applies the SAME declared-end-frontier delete
/// condition as the batch, so a blob whose dependency lived in a sibling slot
/// keeps its row instead of being deleted unprojected. Isolation is unchanged —
/// a kept slot still returns `Ok` and the walk proceeds to the next blob — but
/// #3226: this function is where the boot budget is charged. Every slot that
/// did NOT clear — kept by the frontier condition, or left behind because its
/// blob could not be imported at all — goes through `account_unresolved_slot`,
/// which is the SINGLE accounting point for both arms. Exactly one charge per
/// slot per boot: a slot reaches either the batch-success probe or the per-row
/// fallback, never both, because the fallback runs only after the batch returned
/// `Err`, and an `Err` means no slot was cleared. Once the budget is spent the
/// slot is MOVED to `loro_sync_quarantine` and stops being fetched by the walk
/// at all — see [`super::loro_sync_quarantine`].
///
/// `Ok` no longer means "cleared", so both the batch arm and the per-row
/// fallback arm below probe `loro_sync_inbox` before counting a slot as
/// `replayed`.
pub async fn replay_inbox_batch(
    pool: &SqlitePool,
    registry: &LoroEngineRegistry,
    device_id: &str,
    space_id: &str,
    slots: Vec<InboxSlot>,
) -> Result<BatchReplayOutcome, AppError> {
    let mut out = BatchReplayOutcome::default();
    if slots.is_empty() {
        return Ok(out);
    }
    let space = SpaceId::from_trusted(space_id);

    let (mut accepted, declared_end_vv) =
        gate_replay_slots(pool, registry, device_id, &space, slots, &mut out).await?;
    if accepted.is_empty() {
        return Ok(out);
    }

    let inbox_ids: Vec<i64> = accepted.iter().map(|s| s.id).collect();
    let tombstone_union = batch_tombstone_union(&accepted);
    // Move the blobs out into the contiguous slice `import_batch` needs — no
    // clone, so the chunk's memory footprint is unchanged (#1574).
    let blobs: Vec<Vec<u8>> = accepted
        .iter_mut()
        .map(|s| std::mem::take(&mut s.bytes))
        .collect();

    match import_and_project(
        pool,
        registry,
        device_id,
        &space,
        agaric_engine::loro::engine::ImportPayload::Batch(&blobs),
        &inbox_ids,
        &tombstone_union,
        &declared_end_vv,
        InboundDeliveryKind::RecoveryReplay,
    )
    .await
    {
        Ok((changed, _kept)) => {
            // The tx committed ⇒ every projection landed AND every slot whose
            // blob the op-log demonstrably reached is gone. Both halves of #535,
            // together.
            //
            // #3194: "every accepted slot" is no longer the same as "every slot
            // deleted" — a blob whose declared end frontier the import never
            // reached kept its row on purpose. Count what actually went, rather
            // than assuming, so the boot walk's `replayed` total stays truthful
            // and each survivor is reported for a later boot.
            account_batch_survivors(
                pool,
                registry,
                device_id,
                &space,
                &inbox_ids,
                &declared_end_vv,
                &mut out,
            )
            .await?;
            out.changed.extend(changed);
            Ok(out)
        }
        Err(batch_err) => {
            // No slot was deleted — fall back to the per-row path so one
            // poison blob cannot strand the rest of this space's slots.
            tracing::warn!(
                space_id,
                slots = inbox_ids.len(),
                error = %batch_err,
                "#3164: batched sync-inbox replay failed; no slot was cleared — \
                 retrying the batch one slot at a time to isolate the poison blob"
            );
            replay_accepted_slots_individually(
                pool, registry, device_id, &space, &accepted, &blobs, &mut out,
            )
            .await?;
            Ok(out)
        }
    }
}

/// #3226 — charge one unresolved boot against a slot that did not clear, and
/// record what happened to it in `out`.
///
/// The single accounting point for both of [`replay_inbox_batch`]'s survivor
/// arms (the batched projection kept it; the per-row fallback kept it or could
/// not import it at all), so the two cannot drift on when a slot is quarantined
/// or on what the report says. See
/// [`loro_sync_quarantine::note_unresolved_slot`] for the move's atomicity
/// argument and [`loro_sync_quarantine::QUARANTINE_AFTER_BOOTS`] for the budget.
///
/// A quarantined slot is NOT counted as `replayed`: nothing of it was projected.
/// It leaves the `errors` list — the "still stuck, will retry" channel — for the
/// dedicated `quarantined` counter, because the retrying has stopped and the
/// blob has moved to a surface a user can actually query.
async fn account_unresolved_slot(
    pool: &SqlitePool,
    space_id: &str,
    inbox_id: i64,
    declared_end_vv: &[(PeerID, Counter)],
    reason: &str,
    out: &mut BatchReplayOutcome,
) -> Result<(), AppError> {
    use super::loro_sync_quarantine::{
        QUARANTINE_AFTER_BOOTS, SlotDisposition, note_unresolved_slot,
    };

    match note_unresolved_slot(pool, inbox_id, declared_end_vv, reason).await? {
        SlotDisposition::Kept { unresolved_boots } => {
            out.errors.push(format!(
                "inbox {inbox_id}: kept — {reason} (unresolved boot \
                 {unresolved_boots} of {QUARANTINE_AFTER_BOOTS}; quarantined once \
                 the {QUARANTINE_AFTER_BOOTS}th is reached)"
            ));
        }
        SlotDisposition::Quarantined { unresolved_boots } => {
            out.quarantined += 1;
            tracing::error!(
                space_id,
                inbox_id,
                unresolved_boots,
                reason,
                "#3226: sync-inbox slot stayed unresolved across \
                 {QUARANTINE_AFTER_BOOTS} boot replays — MOVED to \
                 loro_sync_quarantine. Its bytes are preserved verbatim (#535) \
                 and it will not be retried again; inspect it with \
                 loro_sync_quarantine::list_quarantined_slots"
            );
        }
        // The row vanished under us (a concurrent replay cleared it). Nothing
        // was kept, so there is nothing to report.
        SlotDisposition::Gone => {}
    }
    Ok(())
}

/// #3164 — what one [`replay_inbox_batch`] call achieved.
///
/// Mirrors the bookkeeping the per-row walk did inline, so batching does not
/// change what `replay_sync_inbox` counts or reports: `replayed` is the number
/// of slots CLEARED (projected, or dropped by a #792 / #1054 gate — both of
/// which the per-row path also counted), and `errors` holds one message per
/// slot left behind as poison.
#[derive(Debug, Default)]
pub struct BatchReplayOutcome {
    /// Slots cleared by this call.
    pub replayed: u64,
    /// Blocks the import changed — for the caller's #2541 cache/FTS fan-out.
    pub changed: Vec<agaric_core::ulid::BlockId>,
    /// One message per slot left in place for a later boot.
    pub errors: Vec<String>,
    /// #3226: slots this call MOVED to `loro_sync_quarantine` after exhausting
    /// their boot budget. Disjoint from `replayed` (nothing was projected) and
    /// from `errors` (they will not be retried again).
    pub quarantined: u64,
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

// #2621 Sync-D: `loro_sync_tests.rs` is hosted app-side by the `sync_protocol`
// shim (`src/sync_protocol/mod.rs`) — it references app-only `Materializer` /
// `recovery`, so the declaration lives in the app crate, not here.
//
// The module below is the exception, and only for what that arrangement cannot
// reach: private helpers with no app-side dependency at all. A `pub(crate)` fn
// is invisible from the app crate's test file, so the alternative would be
// widening this module's surface for a test — which is the wrong direction.

#[cfg(test)]
mod tests {
    use agaric_store::test_support::{insert_block, test_pool};

    use super::*;

    /// #4099 — the ancestor probe is ONE statement whatever the candidate count.
    ///
    /// The pre-#4099 shape was a `SELECT 1 FROM blocks WHERE id = ?` per
    /// candidate, so the round-trip count was the candidate count: a device
    /// returning from a long absence applies a deep incremental update, and the
    /// path that is already the slow one pays hundreds of sequential probes.
    /// One candidate and fifty candidates must cost the same number of
    /// statements — that is the property, and it is not visible from the
    /// answer, only from the counter.
    #[tokio::test]
    async fn the_absent_id_probe_costs_one_statement_whatever_the_id_count_4099() {
        let (pool, _dir) = test_pool().await;
        for i in 0..25 {
            insert_block(&pool, &format!("present-{i}"), "page", "", None, Some(0)).await;
        }

        // One id.
        let before = probe_statement_spy::count();
        let absent = absent_block_ids(&pool, &["present-0"])
            .await
            .expect("probe");
        assert!(
            absent.is_empty(),
            "a row the table holds is not absent, got {absent:?}"
        );
        let one_id_statements = probe_statement_spy::count() - before;
        assert_eq!(one_id_statements, 1, "one id, one statement");

        // Fifty ids — 25 held, 25 not.
        let held: Vec<String> = (0..25).map(|i| format!("present-{i}")).collect();
        let gone: Vec<String> = (0..25).map(|i| format!("missing-{i}")).collect();
        let mut ids: Vec<&str> = held.iter().map(String::as_str).collect();
        ids.extend(gone.iter().map(String::as_str));

        let before = probe_statement_spy::count();
        let absent = absent_block_ids(&pool, &ids).await.expect("probe");
        let fifty_id_statements = probe_statement_spy::count() - before;
        assert_eq!(
            fifty_id_statements, one_id_statements,
            "#4099: fifty candidates must cost the same {one_id_statements} \
             statement(s) as one — a probe whose round-trip count grows with the \
             candidate set is the N+1 this replaced"
        );

        // …and the batched answer is still the right one.
        let mut got: Vec<String> = absent.into_iter().collect();
        got.sort();
        let mut want = gone;
        want.sort();
        assert_eq!(
            got, want,
            "exactly the ids the `blocks` table does not hold"
        );

        // An empty list asks nothing at all.
        let before = probe_statement_spy::count();
        assert!(
            absent_block_ids(&pool, &[])
                .await
                .expect("probe")
                .is_empty(),
            "no ids, no absent ids"
        );
        assert_eq!(
            probe_statement_spy::count(),
            before,
            "an empty id list must not reach the database"
        );
    }

    /// #4111 — the 787 diagnostic probes once for the whole edge set, not once
    /// per edge.
    ///
    /// On the untrusted no-op fallback `block_states` is `live_blocks_preorder()`
    /// — the entire vault — so the pre-#4111 loop emitted one round-trip per
    /// block in the vault, on an already-failing path, before the operator saw a
    /// single line. Distinct parents also collapse: a hundred edges pointing at
    /// one missing parent probe that parent once.
    #[tokio::test]
    async fn the_787_diagnostic_probes_once_for_the_whole_edge_set_4111() {
        let (pool, _dir) = test_pool().await;
        insert_block(&pool, "held-parent", "page", "", None, Some(0)).await;

        let children: Vec<String> = (0..100).map(|i| format!("child-{i}")).collect();
        let edges: Vec<(&str, &str)> = children
            .iter()
            .enumerate()
            .map(|(i, child)| {
                (
                    child.as_str(),
                    if i % 2 == 0 {
                        "held-parent"
                    } else {
                        "never-inserted"
                    },
                )
            })
            .collect();

        let before = probe_statement_spy::count();
        let probe = probe_parent_edges(&pool, &edges).await;
        assert_eq!(
            probe_statement_spy::count() - before,
            1,
            "#4111: 100 edges over 2 distinct parents must cost ONE statement"
        );

        assert_eq!(probe.probes_failed, 0);
        assert_eq!(
            probe.dangling.len(),
            50,
            "every edge naming the absent parent is reported, one line each"
        );
        assert_eq!(
            probe.dangling.first().map(String::as_str),
            Some("child-1 -> never-inserted"),
            "and in EDGE order, not probe order — the reader matches this list \
             against the projection that just failed"
        );

        // An empty edge set asks nothing.
        let before = probe_statement_spy::count();
        assert_eq!(
            probe_parent_edges(&pool, &[]).await,
            ParentEdgeProbe::default()
        );
        assert_eq!(
            probe_statement_spy::count(),
            before,
            "no edges, no round-trip"
        );
    }

    /// The ordinary answer: exactly the edges whose parent is missing, and a
    /// clean `probes_failed` so the list can be read as complete.
    #[tokio::test]
    async fn probe_reports_only_the_edges_whose_parent_the_table_lacks() {
        let (pool, _dir) = test_pool().await;
        insert_block(&pool, "held-parent", "page", "", None, Some(0)).await;

        let probe = probe_parent_edges(
            &pool,
            &[
                ("child-a", "held-parent"),
                ("child-b", "never-inserted"),
                ("child-c", "held-parent"),
            ],
        )
        .await;

        assert_eq!(
            probe.dangling,
            vec!["child-b -> never-inserted".to_owned()],
            "only the edge pointing at an id the `blocks` table does not hold is \
             dangling; the other two name a row that is present"
        );
        assert_eq!(
            probe.probes_failed, 0,
            "every probe ran to an answer, which is what makes the list above \
             readable as complete (#4107)"
        );
        assert_eq!(
            probe.first_error, None,
            "and there is no error to report alongside it"
        );
    }

    /// #4107 — a probe that cannot run is counted, not silently read as
    /// "the parent is present".
    ///
    /// The production hazard is a `SQLITE_BUSY` from the rolled-back write tx
    /// this diagnostic runs immediately after: sqlx's `ROLLBACK` is queued on
    /// drop and SQLite admits one writer, so a probe on another pooled
    /// connection can fail. That race is not reproducible on demand, so the
    /// failure is injected the one way that is deterministic — a closed pool,
    /// which fails every `acquire` — because what is under test is the *shape*
    /// of the conclusion: an empty `dangling` list next to a non-zero
    /// `probes_failed` rather than an empty list that reads as "nothing wrong".
    ///
    /// Both parents below are rows the table genuinely lacks, so on this
    /// fixture the pre-#4107 code would have landed on the same `dangling`
    /// list as this one — by coincidence, not by honesty: `.ok().flatten()`
    /// collapsed a failed probe to the same `None` a genuinely-absent parent
    /// produces, so both edges would have been pushed onto `dangling` either
    /// way. The disagreement this test actually pins is that the old code had
    /// no way to say it never got an answer; on a fixture where the failed
    /// probes pointed at parents that *do* exist, it would have fabricated
    /// dangling edges instead of reporting them as present.
    #[tokio::test]
    async fn a_probe_that_cannot_run_is_counted_rather_than_read_as_a_present_parent() {
        let (pool, _dir) = test_pool().await;
        pool.close().await;

        let probe =
            probe_parent_edges(&pool, &[("child-a", "parent-a"), ("child-b", "parent-b")]).await;

        assert_eq!(
            probe.probes_failed, 2,
            "both probes failed and both must be counted; a diagnostic that cannot \
             say how much it does not know invites the wrong conclusion (#4107)"
        );
        assert!(
            probe.dangling.is_empty(),
            "a failed probe establishes nothing about its edge, so it must not be \
             reported as dangling either; got {:?}",
            probe.dangling
        );
        assert!(
            probe.first_error.is_some(),
            "the first probe error is carried so the log says WHY the count is \
             non-zero, not only that it is"
        );
    }
}
