//! Boot replay of leftover write-ahead Loro-sync inbox slots.
//!
//! [`apply_remote`](crate::sync_protocol::loro_sync::apply_remote) durably
//! INSERTs each inbound message's raw bytes into `loro_sync_inbox` BEFORE
//! importing them into the engine, and DELETEs the row inside the SAME tx as
//! the SQL projection. A crash in that window leaves a row behind: the engine
//! (and the periodically-persisted `loro_doc_state`) may be ahead of SQL, but
//! `op_log` never carries remote Loro-only data, so the op-log replay step
//! cannot reconstruct it. This step re-runs the import+project for each
//! leftover slot, which both reconciles SQL and clears the slot.
//!
//! Re-import is idempotent (Loro import is idempotent; SQL projections are
//! upserts), so replaying a slot whose projection had actually committed
//! before the crash — or replaying the same slot across two boots — is safe.

use sqlx::SqlitePool;
use std::collections::HashSet;

use agaric_core::error::AppError;
use agaric_engine::loro::registry::LoroEngineRegistry;
use agaric_engine::materializer::Materializer;

/// Replay every leftover row in `loro_sync_inbox`, oldest first.
///
/// Re-runs the sync import+project path (which deletes the replayed rows
/// in-tx on success). Errors are logged and collected; processing continues
/// with the remaining rows — the same "log + continue" philosophy the op-log
/// replay and draft-recovery steps use, so a single poison slot cannot block
/// boot.
///
/// # Batched per space
///
/// Within a chunk, the rows of ONE space are replayed as a single batch:
/// `LoroDoc::import_batch` for all of that space's blobs (one detached oplog
/// append per blob, then ONE re-attach ⇒ ONE diff event — see
/// `LoroEngine::import_batch_with_changed_purged_tagscope` for the citation),
/// one union projection, and one transaction that clears every slot in the
/// batch. That collapses N imports + N projections + N write transactions
/// into ~2 per space per chunk. Measured on the 205-row test below: 0.95s →
/// 0.48s wall.
///
/// This keeps the invariant "a slot is deleted IFF its projection
/// committed": the union projection and ALL of the batch's slot DELETEs share
/// one transaction, which commits or rolls back as a unit, and an engine
/// import that fails clears no slot, whatever part of it landed. See
/// `crate::sync_protocol::loro_sync::replay_inbox_batch` for the full
/// argument and for the per-slot fallback that keeps one poison blob from
/// stranding its space's other slots.
///
/// # Inbound cache/FTS fan-out
///
/// The live inbound path always follows `import_and_project` with
/// [`Materializer::enqueue_inbound_sync_rebuilds`] (see
/// `session_state_machine.rs`) because the per-block projection does NOT
/// refresh the derived read caches or the FTS index. This boot replay runs
/// the SAME import+project, so it owes the same fan-out: the per-row changed
/// sets are accumulated (deduped) across the whole walk and
/// `enqueue_inbound_sync_rebuilds` is fired ONCE at the end. The blocks a
/// replay takes out of a doc, the crashed slot's tombstone among them, wait in
/// `sync_deferred_purges` for the next completed pull's sweep. A
/// fan-out enqueue failure is non-fatal (logged), matching the live path's
/// convention: the projections have already committed, and each seeded the
/// rebuilds it owes in its own transaction (`seed_inbound_sync_rebuilds_tx`),
/// which the retry sweeper runs.
///
/// # Bounded memory
///
/// Each inbox row carries a *raw Loro-sync blob* (`bytes`), so the table can
/// hold many multi-KB-to-MB payloads after a crash storm. A single
/// `.fetch_all` would materialize EVERY blob into one `Vec` at boot — an OOM
/// risk. This walks the table in id-ascending chunks of `REPLAY_CHUNK_SIZE`
/// (reusing the op-log replay's bound), so at most one chunk's worth of blobs
/// is resident at a time. The walk is re-read by `id > last_seen` each chunk
/// (stateless across chunks — no offset cursor to drift), mirroring
/// [`crate::recovery::replay::replay_unmaterialized_ops`].
///
/// `last_seen` advances past every row we *attempt*, whether it succeeded
/// (row deleted in-tx) or errored (row left as a poison slot for a later
/// boot). Without this, a poison row at the chunk head would be re-fetched
/// forever — an infinite boot loop. Advancing the cursor unconditionally
/// makes the walk monotonic: each row is attempted exactly once per boot,
/// preserving the poison-slot semantics (drop-or-leave is decided
/// inside `replay_inbox_batch`, not here). The cursor advances over a whole
/// chunk before any of its batches run, which is the same guarantee:
/// nothing in the chunk is re-fetched, whatever each batch's outcome.
///
/// # Purged-space tolerance
///
/// A row whose `space_id` no longer exists in the `spaces` registry (the
/// space block was purged after the crash but before this replay) does NOT
/// wedge boot: `import_and_project` stamps `blocks.space_id` via a
/// `(SELECT id FROM spaces WHERE id = ?)` subquery in the loro projection, so
/// the FK can never fire — the blocks import with a NULL `space_id` and the
/// inbox row is cleared. We emit one `tracing::warn!` per purged-space row so
/// the condition is visible in logs rather than silent.
///
/// Returns the number of slots successfully replayed (and thereby cleared).
pub async fn replay_sync_inbox(
    pool: &SqlitePool,
    registry: &LoroEngineRegistry,
    device_id: &str,
    materializer: &Materializer,
) -> Result<u64, AppError> {
    crate::sync_protocol::loro_sync_quarantine::readmit_slots_the_engine_holds(
        pool, registry, device_id,
    )
    .await?;

    let mut tally = InboxReplayTally::default();
    // FIFO by the AUTOINCREMENT id (authoritative insert order). Start below
    // the smallest possible id (1) so the first chunk includes every row.
    let mut last_seen: i64 = 0;

    // Walk the inbox in id-ascending chunks so at most `REPLAY_CHUNK_SIZE`
    // raw blobs are resident at once. Re-read by `id > last_seen`
    // each iteration — stateless across chunks, exactly like the op-log walk.
    loop {
        let groups = next_chunk_grouped_by_space(pool, &mut last_seen).await?;
        if groups.is_empty() {
            break;
        }
        replay_space_batches(pool, registry, device_id, groups, &mut tally).await;
    }

    let InboxReplayTally {
        replayed,
        quarantined,
        errors,
        changed_all,
    } = tally;

    // Fire the inbound cache/FTS fan-out ONCE for everything the walk
    // imported — the exact rebuild set the live path enqueues after each
    // import (`enqueue_inbound_sync_rebuilds` short-circuits when nothing
    // changed). Non-fatal: the projections committed in-tx above,
    // so an enqueue failure (queue closed at shutdown) must not fail boot —
    // log and continue, mirroring the live orchestrator's convention.
    let changed: Vec<agaric_core::ulid::BlockId> = changed_all.into_iter().collect();
    if let Err(e) = materializer
        .enqueue_inbound_sync_rebuilds(&changed, &[])
        .await
    {
        tracing::warn!(
            error = %e,
            changed = changed.len(),
            "#2541: failed to enqueue the inbound cache/FTS fan-out after the \
             sync-inbox replay — derived caches/FTS stay stale until the retry \
             sweeper runs the rebuilds the projections seeded"
        );
    }

    if replayed > 0 || quarantined > 0 || !errors.is_empty() {
        tracing::info!(
            replayed,
            quarantined,
            errors = errors.len(),
            "#535: replayed leftover Loro-sync inbox slots at boot"
        );
    }

    Ok(replayed)
}

/// What one boot's sync-inbox walk accumulated across every space batch.
#[derive(Default)]
struct InboxReplayTally {
    /// Slots whose projection committed (and which are therefore cleared).
    replayed: u64,
    /// Slots moved to durable quarantine during this walk.
    quarantined: u64,
    errors: Vec<String>,
    /// The per-row changed block ids, so the inbound cache/FTS
    /// fan-out fires exactly once after the walk (a set: the same block can
    /// recur across slots; the fan-out is per-id).
    changed_all: HashSet<agaric_core::ulid::BlockId>,
}

/// The next bounded chunk of inbox rows, grouped so each space's slots replay
/// as one batch. Empty means the walk is done.
///
/// `last_seen` advances over the WHOLE chunk before any of it is replayed —
/// the monotonic-walk guarantee [`replay_sync_inbox`] documents.
async fn next_chunk_grouped_by_space(
    pool: &SqlitePool,
    last_seen: &mut i64,
) -> Result<Vec<(String, Vec<crate::sync_protocol::loro_sync::InboxSlot>)>, AppError> {
    use crate::recovery::replay::REPLAY_CHUNK_SIZE;

    let rows = sqlx::query!(
        "SELECT id, space_id, bytes, purged_ids FROM loro_sync_inbox \
         WHERE id > ? ORDER BY id ASC LIMIT ?",
        *last_seen,
        REPLAY_CHUNK_SIZE,
    )
    .fetch_all(pool)
    .await?;

    // Rows of the SAME space are replayed as ONE batch (one
    // `import_batch`, one union projection, one tx). Group in first-seen
    // space order, preserving id order inside each group — the batch gate
    // walks a group's blobs in that order against a cumulative version
    // base, so a single peer's linear dep chain still passes.
    let mut groups: Vec<(String, Vec<crate::sync_protocol::loro_sync::InboxSlot>)> = Vec::new();

    for row in rows {
        // Advance the cursor past this row BEFORE attempting it so a
        // poison slot (left in place on error) can never be re-fetched
        // into the next chunk — see fn docs.
        *last_seen = (*last_seen).max(row.id);

        // Surface a purged/unregistered target space. This does
        // NOT block the replay — `import_and_project` tolerates it (the
        // blocks land with a NULL `space_id`); we only log so the
        // condition is observable rather than silent.
        let space_exists: Option<i64> = sqlx::query_scalar!(
            r#"SELECT 1 as "exists!: i64" FROM spaces WHERE id = ?"#,
            row.space_id,
        )
        .fetch_optional(pool)
        .await?;
        if space_exists.is_none() {
            tracing::warn!(
                inbox_id = row.id,
                space_id = %row.space_id,
                "#1574: sync-inbox slot targets a purged/unregistered space — \
                 replaying anyway; projected blocks will land space-less (NULL \
                 space_id) until the space block re-syncs"
            );
        }

        let tombstone_purged = crate::sync_protocol::loro_sync::decode_purged_tombstone(
            row.id,
            &row.space_id,
            row.purged_ids.as_deref(),
        );

        let slot = crate::sync_protocol::loro_sync::InboxSlot {
            id: row.id,
            bytes: row.bytes,
            tombstone_purged,
        };
        match groups.iter_mut().find(|(s, _)| *s == row.space_id) {
            Some((_, slots)) => slots.push(slot),
            None => groups.push((row.space_id, vec![slot])),
        }
    }

    Ok(groups)
}

/// Replay each space's slots as one batch, folding every outcome into `tally`.
///
/// A batch is all-or-nothing at the SQL layer (projection + slot deletes share
/// a tx), and falls back to a per-slot walk internally if the batched engine
/// import fails — so a single poison blob still cannot strand its space's
/// other slots, and a slot is still cleared iff its projection landed.
async fn replay_space_batches(
    pool: &SqlitePool,
    registry: &LoroEngineRegistry,
    device_id: &str,
    groups: Vec<(String, Vec<crate::sync_protocol::loro_sync::InboxSlot>)>,
    tally: &mut InboxReplayTally,
) {
    for (space_id, slots) in groups {
        let slot_count = slots.len();
        match crate::sync_protocol::loro_sync::replay_inbox_batch(
            pool, registry, device_id, &space_id, slots,
        )
        .await
        {
            Ok(outcome) => {
                tally.replayed += outcome.replayed;
                // Slots this batch moved to `loro_sync_quarantine`.
                // Counted separately from `replayed` (nothing was projected)
                // and from `errors` (they are no longer retried). The boot
                // report gets the authoritative figure from the quarantine
                // census in `boot.rs`; this is the per-space log line.
                tally.quarantined += outcome.quarantined;
                tally.changed_all.extend(outcome.changed);
                for err in &outcome.errors {
                    tracing::error!(
                        space_id = %space_id,
                        error = %err,
                        "sync-inbox replay failed for a slot — leaving it for a later boot"
                    );
                }
                tally.errors.extend(outcome.errors);
            }
            Err(e) => {
                // Infra-level failure (e.g. the pool went away) — the
                // batch cleared nothing, so every one of its slots stays
                // for a later boot. Log + continue with the next space,
                // exactly as the per-row walk did on a row error.
                tracing::error!(
                    space_id = %space_id,
                    slots = slot_count,
                    error = %e,
                    "sync-inbox batch replay failed — leaving the batch's slots \
                     for a later boot"
                );
                tally
                    .errors
                    .push(format!("space {space_id} ({slot_count} slots): {e}"));
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Tests: chunked streaming replay + purged-space tolerance
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use agaric_engine::loro::engine::LoroEngine;
    use agaric_store::space::SpaceId;
    use agaric_store::test_support::init_pool;
    use tempfile::TempDir;

    const SPACE_A: &str = "01HZ00000000000000000000SP";

    async fn test_pool() -> (SqlitePool, TempDir) {
        let dir = TempDir::new().expect("tempdir");
        let db_path = dir.path().join("sync_inbox_test.db");
        let pool = init_pool(&db_path).await.expect("init_pool");
        (pool, dir)
    }

    /// Deterministically build a valid 26-char ULID-shaped block id from a
    /// counter, using only Crockford-base32 digits (`0-9`, `A`). The exact
    /// id value is irrelevant to the test — only that each is distinct and
    /// the engine accepts it as a tree-node key.
    fn block_id_for(n: usize) -> String {
        // `01HZ` (4) + 22 padded chars = 26.
        format!("01HZ{n:0>22}")
    }

    /// Produce a valid Loro snapshot blob containing a single fresh block.
    ///
    /// Each snapshot is exported from an engine with a DISTINCT `peer_id`
    /// (derived from `block_id`) so Loro treats each block's create op as a
    /// distinct `(peer, counter)` lineage. Reusing one peer id across
    /// independently-built FRESH engines would make later imports collide
    /// with already-known ops (same peer+counter ⇒ same op), so
    /// `import_with_changed_blocks` would report no changed blocks and those
    /// rows would clear without ever projecting.
    ///
    /// This is for the SINGLE-slot tests below. The multi-chunk test seeds via
    /// [`chained_update_blobs`] instead, which gets per-row distinctness from
    /// one peer's ascending counters rather than from 205 distinct peers
    /// — see that helper for why the distinct-peer shape was wrong.
    fn snapshot_with_block(block_id: &str, peer_id: &str) -> Vec<u8> {
        let mut e = LoroEngine::with_peer_id(peer_id).expect("engine");
        e.apply_create_block(block_id, "content", "payload", None, 0)
            .expect("create");
        e.export_snapshot().expect("export")
    }

    /// Build `count` inbox blobs as ONE remote peer's linear op chain, each
    /// blob an incremental update carrying exactly one new block.
    ///
    /// Returns `(parent_id, block_ids, blobs)`; `blobs[i]` is the sole
    /// carrier of `block_ids[i]`, and `blobs[0]` additionally carries the
    /// common parent every seeded block hangs under.
    ///
    /// ## Why not `snapshot_with_block` per row
    ///
    /// Calling [`snapshot_with_block`] once per row with a distinct
    /// `device-{i}` peer id makes each snapshot a FRESH engine with empty
    /// deps, so importing 205 of them into one doc produces a 205-wide
    /// frontier of mutually-concurrent branches plus 205 root
    /// siblings — a shape production cannot reach: frontier width tracks the
    /// number of concurrent PEERS, not the number of queued messages, and
    /// real inbox leftovers come from one or two peers inside the crash
    /// window. That artificial shape puts Loro's import and the sibling
    /// reprojection at their worst case, so the test's runtime would be
    /// dominated by its own seeding rather than by the walk it asserts.
    ///
    /// ## Why the chunk-boundary assertion is unweakened
    ///
    /// Each blob is an `ExportMode::updates` delta over the version vector
    /// captured before that iteration's create, so it carries ONLY the ops
    /// minted for that one block — not a cumulative snapshot. Row `i` is
    /// therefore still the only row from which `block_ids[i]` can be
    /// projected: a walk that stopped at the chunk boundary would leave the
    /// blocks of the tail rows absent from SQL, exactly as before. The blobs
    /// still replay independently (distinct `(peer, counter)` ops in
    /// ascending causal order — the id-ascending walk visits them in the
    /// order they were minted), so no row clears without projecting.
    ///
    /// Children are APPENDED under a common parent rather than prepended at
    /// `TreeParentId::Root`, so no create shifts an existing sibling's rank.
    fn chained_update_blobs(count: usize) -> (String, Vec<String>, Vec<Vec<u8>>) {
        // Outside the `0..count` range `block_id_for` covers, so it can never
        // collide with a child id.
        let parent_id = block_id_for(999_999);
        let mut engine = LoroEngine::with_peer_id("device-A").expect("engine");
        // Baseline vv of the still-empty doc, so blob 0 carries the parent
        // create as well as the first child's.
        let mut since = engine.version_vector();
        engine
            .apply_create_block(&parent_id, "content", "parent", None, 0)
            .expect("create parent");

        let mut block_ids = Vec::with_capacity(count);
        let mut blobs = Vec::with_capacity(count);
        for i in 0..count {
            let bid = block_id_for(i);
            // `i` == the parent's current child count ⇒ append, no rank shift.
            engine
                .apply_create_block_at(&bid, "content", "payload", Some(&parent_id), i)
                .expect("create child");
            blobs.push(engine.export_update_since(&since).expect("export update"));
            since = engine.version_vector();
            block_ids.push(bid);
        }
        (parent_id, block_ids, blobs)
    }

    /// `purged_ids` is the durable purge tombstone (JSON array of block
    /// ids), or `None` for a non-purge slot (the overwhelmingly common case,
    /// and what a slot written before purge tombstones existed holds).
    async fn seed_inbox(pool: &SqlitePool, space_id: &str, bytes: &[u8], purged_ids: Option<&str>) {
        sqlx::query(
            "INSERT INTO loro_sync_inbox (space_id, bytes, purged_ids, created_at) \
             VALUES (?, ?, ?, ?)",
        )
        .bind(space_id)
        .bind(bytes)
        .bind(purged_ids)
        .bind(agaric_store::db::now_ms())
        .execute(pool)
        .await
        .expect("seed inbox");
    }

    /// Seed MORE than one chunk's worth of inbox rows
    /// (`REPLAY_CHUNK_SIZE + 5`) and assert every row replays (blocks
    /// projected) and is deleted — proving the id-ascending chunked walk
    /// covers the whole table without a single `.fetch_all` of all blobs.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn replay_streams_all_rows_across_multiple_chunks_1574() {
        use crate::recovery::replay::REPLAY_CHUNK_SIZE;
        let (pool, _dir) = test_pool().await;
        let space = SpaceId::from_trusted(SPACE_A);

        // 205 — spans 2 chunks.
        let row_count = usize::try_from(REPLAY_CHUNK_SIZE).expect("chunk size fits usize") + 5;
        // One peer, one linear dep chain — 205 ROWS, not 205 concurrent
        // peers. `blobs[i]` is still the sole carrier of `block_ids[i]`.
        let (parent_id, block_ids, blobs) = chained_update_blobs(row_count);
        assert_eq!(blobs.len(), row_count, "one blob per seeded row");
        for bytes in &blobs {
            seed_inbox(&pool, space.as_str(), bytes, None).await;
        }

        let before: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM loro_sync_inbox")
            .fetch_one(&pool)
            .await
            .expect("count");
        assert_eq!(
            before,
            i64::try_from(row_count).expect("row_count fits i64"),
            "all rows seeded"
        );

        let registry = LoroEngineRegistry::new();
        let mat = Materializer::new(pool.clone());
        let replayed = replay_sync_inbox(&pool, &registry, "device-B", &mat)
            .await
            .expect("replay_sync_inbox");
        assert_eq!(
            replayed,
            u64::try_from(row_count).expect("row_count fits u64"),
            "every seeded slot must be replayed via the chunked walk"
        );

        // The whole table is cleared (each row deleted in its projection tx).
        let remaining: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM loro_sync_inbox")
            .fetch_one(&pool)
            .await
            .expect("count");
        assert_eq!(remaining, 0, "all replayed slots must be cleared");

        // Every block — including ones that only the SECOND chunk carried —
        // is projected into SQL, proving the walk advanced past chunk one.
        for bid in &block_ids {
            let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE id = ?")
                .bind(bid)
                .fetch_one(&pool)
                .await
                .expect("count block");
            assert_eq!(n, 1, "block {bid} must be projected after chunked replay");
        }
        // The common parent (carried by the FIRST row) is projected too, and
        // every seeded block is a live child of it — so the per-block counts
        // above are 205 DISTINCT rows, not one block counted 205 times.
        let children: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM blocks WHERE parent_id = ? AND deleted_at IS NULL",
        )
        .bind(&parent_id)
        .fetch_one(&pool)
        .await
        .expect("count children");
        assert_eq!(
            children,
            i64::try_from(row_count).expect("row_count fits i64"),
            "every seeded block must be projected as a live child of the common parent"
        );

        // The replayed doc's frontier must stay NARROW. One peer, one
        // linear dep chain ⇒ exactly one frontier tip, regardless of how many
        // rows were queued. If this ever widens, the seeding drifted back to
        // the artificial mutually-concurrent shape.
        let mut guard = registry
            .for_space(&space, "device-B")
            .expect("engine for space");
        assert_eq!(
            guard.engine_mut().checkpoint_frontiers().len(),
            1,
            "replayed doc must have a width-1 frontier (single-peer dep chain)"
        );
    }

    /// The batched engine import SUCCEEDS and the projection transaction then
    /// FAILS.
    ///
    /// The partial-failure test relies on `import_batch`'s up-front
    /// `decode_import_blob_meta` pass rejecting the whole batch, so in that
    /// test nothing ever reaches the engine and the tx never opens. This test
    /// drives the other half: the engine is genuinely AHEAD of SQL
    /// (all blobs imported) when the projection tx aborts. ZERO
    /// slots may be cleared — the engine-ahead-of-SQL state with every slot still
    /// present is exactly what a later boot heals.
    ///
    /// The abort is injected with a `BEFORE INSERT ON blocks` trigger, which
    /// fails Pass A of the projection *inside* the tx, after the import.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn replay_batch_tx_failure_after_successful_import_clears_nothing_3164_review() {
        let (pool, _dir) = test_pool().await;
        let space = SpaceId::from_trusted(SPACE_A);

        let (_parent_id, block_ids, blobs) = chained_update_blobs(3);
        for bytes in &blobs {
            seed_inbox(&pool, space.as_str(), bytes, None).await;
        }

        // Make every projection write to `blocks` abort — the import is
        // untouched, so the failure lands strictly INSIDE the projection tx.
        sqlx::query(
            "CREATE TRIGGER adversarial_block_insert_abort BEFORE INSERT ON blocks \
             BEGIN SELECT RAISE(ABORT, 'adversarial: projection tx must fail'); END",
        )
        .execute(&pool)
        .await
        .expect("install abort trigger");

        let registry = LoroEngineRegistry::new();
        let mat = Materializer::new(pool.clone());
        let replayed = replay_sync_inbox(&pool, &registry, "device-B", &mat)
            .await
            .expect("a failing projection must not fail the boot walk");
        assert_eq!(
            replayed, 0,
            "no slot may be counted as replayed when every projection aborted"
        );

        // The import really happened — otherwise this test would be vacuously
        // asserting an import failure rather than a post-import tx failure.
        {
            let mut guard = registry
                .for_space(&space, "device-B")
                .expect("engine for space A");
            assert!(
                guard
                    .engine_mut()
                    .read_block(&block_ids[0])
                    .expect("read")
                    .is_some(),
                "precondition: the batched import must have landed in the engine, \
                 so the failure under test is the TX, not the import"
            );
        }

        // Nothing projected ⇒ nothing cleared.
        let remaining: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM loro_sync_inbox")
            .fetch_one(&pool)
            .await
            .expect("count inbox");
        assert_eq!(
            remaining,
            i64::try_from(blobs.len()).expect("blob count fits i64"),
            "a rolled-back projection must leave EVERY slot of the batch behind"
        );
        let projected: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blocks")
            .fetch_one(&pool)
            .await
            .expect("count blocks");
        assert_eq!(
            projected, 0,
            "the aborted tx must have rolled back every block row"
        );
    }

    /// An import whose projection fails stays in the engine, so what it
    /// added is saved on its own: the retry that later projects the same bytes
    /// and clears their slots imports nothing, and would save nothing.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn an_import_whose_projection_failed_has_its_delta_once_its_slots_clear_6521() {
        let (pool, _dir) = test_pool().await;
        let space = SpaceId::from_trusted(SPACE_A);
        let (_parent_id, _block_ids, blobs) = chained_update_blobs(3);
        for bytes in &blobs {
            seed_inbox(&pool, space.as_str(), bytes, None).await;
        }
        sqlx::query(
            "CREATE TRIGGER adversarial_block_insert_abort BEFORE INSERT ON blocks \
             BEGIN SELECT RAISE(ABORT, 'adversarial: projection tx must fail'); END",
        )
        .execute(&pool)
        .await
        .expect("install abort trigger");
        let registry = LoroEngineRegistry::new();
        let mat = Materializer::new(pool.clone());
        let replayed = replay_sync_inbox(&pool, &registry, "device-B", &mat)
            .await
            .expect("a failing projection must not fail the boot walk");
        assert_eq!(replayed, 0, "every projection aborted");

        sqlx::query("DROP TRIGGER adversarial_block_insert_abort")
            .execute(&pool)
            .await
            .expect("drop abort trigger");
        let replayed = replay_sync_inbox(&pool, &registry, "device-B", &mat)
            .await
            .expect("replay");
        assert_eq!(replayed, 3, "the retry projects and clears every slot");

        assert_eq!(
            agaric_engine::loro::delta::saved_engine_divergences(&pool, &registry)
                .await
                .expect("read the saved rows"),
            Vec::<String>::new(),
            "with the slots gone, the saved deltas alone rebuild the engine"
        );
    }

    async fn quarantine_rows(pool: &SqlitePool) -> Vec<(i64, String)> {
        sqlx::query_as("SELECT id, last_reason FROM loro_sync_quarantine ORDER BY id")
            .fetch_all(pool)
            .await
            .expect("read the quarantine")
    }

    async fn inbox_len(pool: &SqlitePool) -> i64 {
        sqlx::query_scalar("SELECT COUNT(*) FROM loro_sync_inbox")
            .fetch_one(pool)
            .await
            .expect("count the inbox")
    }

    /// A quarantined change whose every op the engine holds is one a start
    /// can finish: it is projected and its row removed. Its projection had
    /// failed while the import stayed in the engine, so the row was the only
    /// record that SQL is behind.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_quarantined_change_the_engine_holds_is_projected_and_removed_at_the_next_start() {
        let (pool, _dir) = test_pool().await;
        let block = block_id_for(1);
        let registry = LoroEngineRegistry::new();
        let mat = Materializer::new(pool.clone());
        quarantine_a_change_the_engine_holds(&pool, &registry, &mat).await;
        sqlx::query("DROP TRIGGER adversarial_block_insert_abort")
            .execute(&pool)
            .await
            .expect("drop abort trigger");

        replay_sync_inbox(&pool, &registry, "device-B", &mat)
            .await
            .expect("replay");

        let projected: Vec<String> = sqlx::query_scalar("SELECT id FROM blocks")
            .fetch_all(&pool)
            .await
            .expect("read blocks");
        assert_eq!(projected, [block], "the change reached SQL");
        assert_eq!(
            (quarantine_rows(&pool).await.len(), inbox_len(&pool).await),
            (0, 0),
            "and its row is gone"
        );
    }

    /// One block's change in quarantine, held by `registry`'s engine, with
    /// the trigger that failed its projection still in place.
    async fn quarantine_a_change_the_engine_holds(
        pool: &SqlitePool,
        registry: &LoroEngineRegistry,
        mat: &Materializer,
    ) {
        use crate::sync_protocol::loro_sync_quarantine::QUARANTINE_AFTER_BOOTS;

        seed_inbox(
            pool,
            SPACE_A,
            &snapshot_with_block(&block_id_for(1), "device-A"),
            None,
        )
        .await;
        sqlx::query(
            "CREATE TRIGGER adversarial_block_insert_abort BEFORE INSERT ON blocks \
             BEGIN SELECT RAISE(ABORT, 'adversarial: projection tx must fail'); END",
        )
        .execute(pool)
        .await
        .expect("install abort trigger");
        for _start in 0..QUARANTINE_AFTER_BOOTS {
            replay_sync_inbox(pool, registry, "device-B", mat)
                .await
                .expect("a failing projection must not fail the boot walk");
        }
        assert_eq!(
            (quarantine_rows(pool).await.len(), inbox_len(pool).await),
            (1, 0),
            "precondition: the change is quarantined"
        );
    }

    /// A peer's restore of a block this device has in the Trash sits in
    /// quarantine: the engine took it, and no start has managed to project
    /// it. SQL still shows the block deleted, and SQL is the stale side. The
    /// export's delete repair leaves the engine alone and the export is
    /// refused: run, it would trash the restored block on every device. Once
    /// a start projects the restore, the export goes out with the block live.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn the_export_repair_leaves_a_restore_whose_projection_keeps_failing() {
        use crate::sync_protocol::loro_sync::prepare_outgoing_for_pool;
        use crate::sync_protocol::loro_sync_quarantine::QUARANTINE_AFTER_BOOTS;

        let (pool, _dir) = test_pool().await;
        let block = block_id_for(1);
        let space = SpaceId::from_trusted(SPACE_A);
        let registry = LoroEngineRegistry::new();
        let mat = Materializer::new(pool.clone());
        let mut peer = LoroEngine::with_peer_id("device-A").expect("engine");
        peer.apply_create_block(&block, "content", "payload", None, 0)
            .expect("create");
        peer.apply_delete_block(&block, "1700000000000")
            .expect("the peer trashes the block");
        seed_inbox(
            &pool,
            SPACE_A,
            &peer.export_snapshot().expect("export"),
            None,
        )
        .await;
        replay_sync_inbox(&pool, &registry, "device-B", &mat)
            .await
            .expect("replay");
        peer.apply_restore_block(&block)
            .expect("the peer restores the block");
        seed_inbox(
            &pool,
            SPACE_A,
            &peer.export_snapshot().expect("export"),
            None,
        )
        .await;
        sqlx::query(
            "CREATE TRIGGER adversarial_block_update_abort BEFORE UPDATE ON blocks \
             BEGIN SELECT RAISE(ABORT, 'adversarial: projection tx must fail'); END",
        )
        .execute(&pool)
        .await
        .expect("install abort trigger");
        for _start in 0..QUARANTINE_AFTER_BOOTS {
            replay_sync_inbox(&pool, &registry, "device-B", &mat)
                .await
                .expect("a failing projection must not fail the boot walk");
        }
        let trashed_in_sql = || async {
            sqlx::query_scalar::<_, bool>("SELECT deleted_at IS NOT NULL FROM blocks WHERE id = ?")
                .bind(&block)
                .fetch_one(&pool)
                .await
                .expect("the block has a row")
        };
        let trashed_in_the_engine = || {
            registry
                .with_engine(&space, "device-B", |engine| engine.read_deleted_at(&block))
                .expect("with_engine")
                .expect("read_deleted_at")
                .is_some()
        };
        assert_eq!(
            (
                quarantine_rows(&pool).await.len(),
                inbox_len(&pool).await,
                trashed_in_sql().await,
                trashed_in_the_engine(),
            ),
            (1, 0, true, false),
            "precondition: the restore is quarantined, in the engine and not in SQL"
        );

        let exported = prepare_outgoing_for_pool(&pool, &registry, &space, "device-B", None)
            .await
            .expect("prepare_outgoing must not error");

        assert!(
            exported.is_none() && !trashed_in_the_engine(),
            "the export is refused and the engine keeps the restore"
        );

        sqlx::query("DROP TRIGGER adversarial_block_update_abort")
            .execute(&pool)
            .await
            .expect("drop abort trigger");
        replay_sync_inbox(&pool, &registry, "device-B", &mat)
            .await
            .expect("replay");
        let exported = prepare_outgoing_for_pool(&pool, &registry, &space, "device-B", None)
            .await
            .expect("prepare_outgoing must not error");
        assert_eq!(
            (
                exported.is_some(),
                trashed_in_sql().await,
                trashed_in_the_engine(),
                quarantine_rows(&pool).await.len(),
            ),
            (true, false, false, 0),
            "projected, the restore is exported as one"
        );
    }

    /// An inbox slot no start can project (not a Loro blob), which has
    /// already been found unresolved on `unresolved_boots` starts.
    async fn seed_unreadable_slot(pool: &SqlitePool, unresolved_boots: i64) {
        sqlx::query(
            "INSERT INTO loro_sync_inbox (space_id, bytes, created_at, unresolved_boots) \
             VALUES (?, ?, 0, ?)",
        )
        .bind(SPACE_A)
        .bind(vec![0xDE_u8, 0xAD, 0xBE, 0xEF])
        .bind(unresolved_boots)
        .execute(pool)
        .await
        .expect("seed an unreadable slot");
    }

    /// A change quarantined on an earlier start is not reported again on a
    /// start whose inbox holds a newer slot.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_change_quarantined_earlier_is_not_reported_beside_a_newer_slot() {
        use crate::sync_protocol::loro_sync_quarantine::QUARANTINE_AFTER_BOOTS;

        let (pool, _dir) = test_pool().await;
        let registry = LoroEngineRegistry::new();
        let mat = Materializer::new(pool.clone());
        seed_unreadable_slot(&pool, QUARANTINE_AFTER_BOOTS - 1).await;
        let census = || {
            super::super::boot::replay_sync_inbox_with_quarantine_census(
                &pool, &registry, "device-B", &mat,
            )
        };
        let first = census().await;
        assert_eq!((first.quarantined, first.quarantine_pending), (1, 1));
        seed_unreadable_slot(&pool, 0).await;

        let second = census().await;

        assert_eq!(
            (
                second.quarantined,
                second.quarantine_pending,
                inbox_len(&pool).await
            ),
            (0, 1, 1),
            "the newer slot has starts left, and the older change was reported"
        );
    }

    /// A start that clears one quarantined change and quarantines another
    /// reports the new one: the count of rows is the same before and after.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_start_that_clears_one_quarantined_change_still_reports_the_one_it_quarantines() {
        use crate::sync_protocol::loro_sync_quarantine::QUARANTINE_AFTER_BOOTS;

        let (pool, _dir) = test_pool().await;
        let registry = LoroEngineRegistry::new();
        let mat = Materializer::new(pool.clone());
        quarantine_a_change_the_engine_holds(&pool, &registry, &mat).await;
        sqlx::query("DROP TRIGGER adversarial_block_insert_abort")
            .execute(&pool)
            .await
            .expect("drop abort trigger");
        seed_unreadable_slot(&pool, QUARANTINE_AFTER_BOOTS - 1).await;

        let outcome = super::super::boot::replay_sync_inbox_with_quarantine_census(
            &pool, &registry, "device-B", &mat,
        )
        .await;

        assert_eq!(
            (outcome.quarantined, outcome.quarantine_pending),
            (1, 1),
            "one change left quarantine and another entered it"
        );
    }

    /// A quarantined change the engine holds whose projection fails again goes
    /// back to quarantine, and is not reported as new on every start. The
    /// start whose projection commits clears it.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_change_that_returns_to_quarantine_is_not_reported_as_new() {
        let (pool, _dir) = test_pool().await;
        let registry = LoroEngineRegistry::new();
        let mat = Materializer::new(pool.clone());
        quarantine_a_change_the_engine_holds(&pool, &registry, &mat).await;
        let census = || {
            super::super::boot::replay_sync_inbox_with_quarantine_census(
                &pool, &registry, "device-B", &mat,
            )
        };

        let failing = census().await;

        assert_eq!(
            (failing.quarantined, failing.quarantine_pending),
            (0, 1),
            "the same change is quarantined still"
        );
        sqlx::query("DROP TRIGGER adversarial_block_insert_abort")
            .execute(&pool)
            .await
            .expect("drop abort trigger");
        let projecting = census().await;
        assert_eq!(
            (
                projecting.replayed,
                projecting.quarantine_pending,
                inbox_len(&pool).await
            ),
            (1, 0, 0),
            "the start that projects it removes it"
        );
    }

    /// A quarantined change the engine holds nothing of stays for the manual
    /// retry: an unreadable one, and a readable one that declared ops the
    /// engine has yet to receive.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_quarantined_change_the_engine_does_not_hold_stays_quarantined() {
        use crate::sync_protocol::loro_sync_quarantine::{
            QUARANTINE_AFTER_BOOTS, note_unresolved_slot,
        };

        let (pool, _dir) = test_pool().await;
        let space = SpaceId::from_trusted(SPACE_A);
        let registry = LoroEngineRegistry::new();
        let peer = registry
            .with_engine(&space, "device-B", |engine| {
                engine
                    .apply_create_block(&block_id_for(1), "content", "local", None, 0)
                    .expect("create");
                engine.peer_id()
            })
            .expect("engine");
        seed_inbox(&pool, SPACE_A, b"not a loro blob", None).await;
        seed_inbox(&pool, SPACE_A, b"declares more than the engine has", None).await;
        for _start in 0..QUARANTINE_AFTER_BOOTS {
            note_unresolved_slot(&pool, 1, &[], "unreadable")
                .await
                .expect("charge the unreadable slot");
            note_unresolved_slot(&pool, 2, &[(peer, loro::Counter::MAX)], "ops short")
                .await
                .expect("charge the slot the engine is short of");
        }
        let quarantined = quarantine_rows(&pool).await;
        assert_eq!(quarantined.len(), 2, "precondition: both are quarantined");

        let mat = Materializer::new(pool.clone());
        replay_sync_inbox(&pool, &registry, "device-B", &mat)
            .await
            .expect("replay");

        assert_eq!(quarantine_rows(&pool).await, quarantined);
        assert_eq!(inbox_len(&pool).await, 0);
    }

    /// Happy path — every row of a space replays in ONE batch: all
    /// blocks projected, ALL slots deleted.
    ///
    /// The 205-row test above proves the batched walk crosses chunk
    /// boundaries; this pins the single-chunk batch itself, and in particular
    /// that batching did not turn "N slots cleared" into "the last slot
    /// cleared" (the shape a mis-scoped in-tx DELETE would produce).
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn replay_batch_clears_every_slot_of_a_space_3164() {
        let (pool, _dir) = test_pool().await;
        let space = SpaceId::from_trusted(SPACE_A);

        let (parent_id, block_ids, blobs) = chained_update_blobs(4);
        for bytes in &blobs {
            seed_inbox(&pool, space.as_str(), bytes, None).await;
        }

        let registry = LoroEngineRegistry::new();
        let mat = Materializer::new(pool.clone());
        let replayed = replay_sync_inbox(&pool, &registry, "device-B", &mat)
            .await
            .expect("replay");
        assert_eq!(replayed, 4, "every slot in the batch must be replayed");

        let remaining: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM loro_sync_inbox")
            .fetch_one(&pool)
            .await
            .expect("count inbox");
        assert_eq!(
            remaining, 0,
            "a committed batch must clear ALL of its slots"
        );

        for bid in &block_ids {
            let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE id = ?")
                .bind(bid)
                .fetch_one(&pool)
                .await
                .expect("count block");
            assert_eq!(n, 1, "block {bid} must be projected by the batched replay");
        }
        let children: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM blocks WHERE parent_id = ? AND deleted_at IS NULL",
        )
        .bind(&parent_id)
        .fetch_one(&pool)
        .await
        .expect("count children");
        assert_eq!(children, 4, "all four blocks must land under the parent");
    }

    /// A batch in which ONE row cannot be imported must leave
    /// EXACTLY that row's slot behind, and clear every other row's.
    ///
    /// This is the invariant batching puts at risk: "a slot is deleted IFF its
    /// projection committed". The undecodable blob makes `import_batch` fail
    /// (its up-front `decode_import_blob_meta` pass rejects the whole batch),
    /// which must delete nothing and then fall back to a per-slot replay. The
    /// assertions below check BOTH directions of the IFF — no slot survives
    /// whose blocks are in SQL, and no slot is deleted whose blocks are not.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn replay_batch_partial_failure_preserves_535_invariant_3164() {
        let (pool, _dir) = test_pool().await;
        let space = SpaceId::from_trusted(SPACE_A);

        let (_parent_id, block_ids, blobs) = chained_update_blobs(3);
        // Poison blob: not a Loro blob at all, so neither the batch import nor
        // the per-slot fallback can ever project it.
        let poison: Vec<u8> = vec![0xDE, 0xAD, 0xBE, 0xEF, 0x00, 0x01];

        seed_inbox(&pool, space.as_str(), &blobs[0], None).await;
        seed_inbox(&pool, space.as_str(), &blobs[1], None).await;
        seed_inbox(&pool, space.as_str(), &poison, None).await;
        seed_inbox(&pool, space.as_str(), &blobs[2], None).await;

        let registry = LoroEngineRegistry::new();
        let mat = Materializer::new(pool.clone());
        let replayed = replay_sync_inbox(&pool, &registry, "device-B", &mat)
            .await
            .expect("a poison slot must never fail the boot walk");
        assert_eq!(
            replayed, 3,
            "the three healthy slots must replay; the poison slot must not be counted"
        );

        // Direction 1 — the poison slot SURVIVES (its projection never landed).
        let survivors: Vec<Vec<u8>> = sqlx::query_scalar("SELECT bytes FROM loro_sync_inbox")
            .fetch_all(&pool)
            .await
            .expect("survivors");
        assert_eq!(
            survivors.len(),
            1,
            "exactly the un-importable slot must be left for a later boot"
        );
        assert_eq!(
            survivors[0], poison,
            "the surviving slot must be the poison one, not a healthy row"
        );

        // Direction 2 — every CLEARED slot's blocks really are in SQL.
        for bid in &block_ids {
            let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE id = ?")
                .bind(bid)
                .fetch_one(&pool)
                .await
                .expect("count block");
            assert_eq!(
                n, 1,
                "block {bid} came from a slot that was deleted, so it MUST be projected"
            );
        }
    }

    /// The batch failure the test above does not reach: a blob that
    /// passes `import_batch`'s up-front metadata decode and then fails its own
    /// import (a wrong checksum). The batch keeps what its other blobs
    /// imported and returns the error, so the per-slot retry finds their ops
    /// already in the engine. Their slots may clear only with their blocks
    /// projected.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn replay_batch_that_fails_after_importing_part_projects_what_it_clears() {
        let (pool, _dir) = test_pool().await;
        let space = SpaceId::from_trusted(SPACE_A);

        let (_parent_id, mut block_ids, mut blobs) = chained_update_blobs(4);
        let mut poison = blobs.pop().expect("four blobs");
        // A byte of the header's checksum: the metadata still decodes.
        poison[18] ^= 0xFF;
        let poisoned_block = block_ids.pop().expect("four blocks");

        seed_inbox(&pool, space.as_str(), &blobs[0], None).await;
        seed_inbox(&pool, space.as_str(), &blobs[1], None).await;
        seed_inbox(&pool, space.as_str(), &poison, None).await;
        seed_inbox(&pool, space.as_str(), &blobs[2], None).await;

        let registry = LoroEngineRegistry::new();
        let mat = Materializer::new(pool.clone());
        let replayed = replay_sync_inbox(&pool, &registry, "device-B", &mat)
            .await
            .expect("a poison slot must never fail the boot walk");
        assert_eq!(replayed, 3, "the three healthy slots replay");

        let survivors: Vec<Vec<u8>> = sqlx::query_scalar("SELECT bytes FROM loro_sync_inbox")
            .fetch_all(&pool)
            .await
            .expect("survivors");
        assert_eq!(survivors, [poison], "only the poison slot is left");

        let projected: Vec<String> =
            sqlx::query_scalar("SELECT id FROM blocks WHERE id IN (?, ?, ?, ?) ORDER BY id")
                .bind(&block_ids[0])
                .bind(&block_ids[1])
                .bind(&block_ids[2])
                .bind(&poisoned_block)
                .fetch_all(&pool)
                .await
                .expect("projected blocks");
        assert_eq!(
            projected, block_ids,
            "every cleared slot's block is in SQL, and the poison slot's is not"
        );
    }

    /// The same failed batch, where the blob that did import purges a page this
    /// device holds. The purge reaches SQL, and a block written here that the
    /// purging device never received is kept in the Trash, as when the
    /// purge arrives alone.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn replay_batch_that_fails_after_importing_a_purge_purges_and_keeps() {
        let (pool, _dir) = test_pool().await;
        let space = SpaceId::from_trusted(SPACE_A);
        let (page, old, new) = (block_id_for(1), block_id_for(2), block_id_for(3));
        let registry = LoroEngineRegistry::new();
        let mat = Materializer::new(pool.clone());

        let mut peer = LoroEngine::with_peer_id("device-A").expect("engine");
        peer.apply_create_block(&page, "page", "Trip notes", None, 0)
            .expect("create page");
        peer.apply_create_block(&old, "content", "both have this", Some(&page), 0)
            .expect("create block");
        seed_inbox(
            &pool,
            space.as_str(),
            &peer.export_snapshot().expect("export"),
            None,
        )
        .await;
        let replayed = replay_sync_inbox(&pool, &registry, "device-B", &mat)
            .await
            .expect("replay");
        assert_eq!(replayed, 1, "this device holds the peer's page");

        registry
            .for_space(&space, "device-B")
            .expect("engine")
            .engine_mut()
            .apply_create_block(&new, "content", "written on B", Some(&page), 1)
            .expect("create the local block");
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'content', 'written on B', ?, 1)",
        )
        .bind(&new)
        .bind(&page)
        .execute(&pool)
        .await
        .expect("seed the local block's row");

        let before_purge = peer.version_vector();
        peer.apply_purge_block(&page).expect("purge");
        let purge = peer.export_update_since(&before_purge).expect("export");
        // A second delivery of the purge with a byte of the header's checksum
        // flipped. Its metadata still decodes, and declares a frontier the
        // first delivery reaches: a slot is not cleared on the word of a blob
        // that failed.
        let mut poison = purge.clone();
        poison[18] ^= 0xFF;
        seed_inbox(&pool, space.as_str(), &purge, None).await;
        seed_inbox(&pool, space.as_str(), &poison, None).await;

        let replayed = replay_sync_inbox(&pool, &registry, "device-B", &mat)
            .await
            .expect("a poison slot must never fail the boot walk");
        assert_eq!(replayed, 1, "the purge's slot replays");
        let survivors: Vec<Vec<u8>> = sqlx::query_scalar("SELECT bytes FROM loro_sync_inbox")
            .fetch_all(&pool)
            .await
            .expect("survivors");
        assert_eq!(survivors, [poison], "only the poison slot is left");

        crate::sync_protocol::loro_sync::sweep_deferred_purges(&pool, &registry)
            .await
            .expect("sweep");
        let purged_rows: Vec<String> =
            sqlx::query_scalar("SELECT id FROM blocks WHERE id IN (?, ?) ORDER BY id")
                .bind(&page)
                .bind(&old)
                .fetch_all(&pool)
                .await
                .expect("purged rows");
        assert_eq!(
            purged_rows,
            Vec::<String>::new(),
            "what the peer purged has no row"
        );

        let (kept_page, in_trash) = {
            let mut guard = registry.for_space(&space, "device-B").expect("engine");
            let engine = guard.engine_mut();
            let kept_page = engine
                .read_parent(&new)
                .expect("the local block is still in the engine")
                .expect("under a page");
            let in_trash = engine
                .read_deleted_at(&kept_page)
                .expect("read deleted_at")
                .is_some();
            (kept_page, in_trash)
        };
        assert!(in_trash, "that page is in the Trash");
        let row: (Option<String>, String) =
            sqlx::query_as("SELECT parent_id, content FROM blocks WHERE id = ?")
                .bind(&new)
                .fetch_one(&pool)
                .await
                .expect("the local block's row");
        assert_eq!(
            row,
            (Some(kept_page), "written on B".to_owned()),
            "and its row sits under that page"
        );
    }

    /// A batch imports a purge and its projection fails; the per-slot retry
    /// then commits in the same boot. The batch stamped the purge on the slot
    /// after the walk read it, and the retry's re-import resolves no purge, so
    /// the retry reads the slot's tombstone again.
    ///
    /// The trigger fails the batch's transaction only: an import whose
    /// projection failed has its delta saved on its own, so the retry
    /// finds one more `loro_doc_delta` row.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn retry_after_a_failed_projection_sweeps_what_the_batch_purged() {
        let (pool, _dir) = test_pool().await;
        let space = SpaceId::from_trusted(SPACE_A);
        let (page, block) = (block_id_for(1), block_id_for(2));
        let registry = LoroEngineRegistry::new();
        let mat = Materializer::new(pool.clone());

        let mut peer = LoroEngine::with_peer_id("device-A").expect("engine");
        peer.apply_create_block(&page, "page", "Trip notes", None, 0)
            .expect("create page");
        peer.apply_create_block(&block, "content", "both have this", Some(&page), 0)
            .expect("create block");
        seed_inbox(
            &pool,
            space.as_str(),
            &peer.export_snapshot().expect("export"),
            None,
        )
        .await;
        let replayed = replay_sync_inbox(&pool, &registry, "device-B", &mat)
            .await
            .expect("replay");
        assert_eq!(replayed, 1, "this device holds the peer's page");

        let before_purge = peer.version_vector();
        peer.apply_purge_block(&page).expect("purge");
        let purge = peer.export_update_since(&before_purge).expect("export");
        seed_inbox(&pool, space.as_str(), &purge, None).await;

        let saved_deltas: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM loro_doc_delta")
            .fetch_one(&pool)
            .await
            .expect("count deltas");
        sqlx::query(
            "CREATE TABLE deltas_before_the_purge AS SELECT COUNT(*) AS n FROM loro_doc_delta",
        )
        .execute(&pool)
        .await
        .expect("record the delta count");
        sqlx::query(
            "CREATE TRIGGER first_purge_projection_aborts BEFORE INSERT ON sync_deferred_purges \
             WHEN (SELECT COUNT(*) FROM loro_doc_delta) = (SELECT n FROM deltas_before_the_purge) \
             BEGIN SELECT RAISE(ABORT, 'the batch projection fails'); END",
        )
        .execute(&pool)
        .await
        .expect("install abort trigger");

        let replayed = replay_sync_inbox(&pool, &registry, "device-B", &mat)
            .await
            .expect("a failed projection must not fail the boot walk");
        assert_eq!(replayed, 1, "the retry clears the purge's slot");
        let saved_after: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM loro_doc_delta")
            .fetch_one(&pool)
            .await
            .expect("count deltas");
        assert_eq!(
            saved_after,
            saved_deltas + 1,
            "precondition: the batch projection failed and left its delta"
        );

        crate::sync_protocol::loro_sync::sweep_deferred_purges(&pool, &registry)
            .await
            .expect("sweep");
        let purged_rows: Vec<String> =
            sqlx::query_scalar("SELECT id FROM blocks WHERE id IN (?, ?) ORDER BY id")
                .bind(&page)
                .bind(&block)
                .fetch_all(&pool)
                .await
                .expect("purged rows");
        assert_eq!(
            purged_rows,
            Vec::<String>::new(),
            "what the peer purged has no row"
        );
    }

    /// Rows of DIFFERENT spaces in the same chunk are batched
    /// separately; a batch must never import one space's blob into another's
    /// engine, and every space's slots must clear.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn replay_batches_each_space_separately_3164() {
        let (pool, _dir) = test_pool().await;
        let space_a = SpaceId::from_trusted(SPACE_A);
        let space_b = SpaceId::from_trusted("01HZ000000000000000000SPB0");

        let (_parent, a_ids, a_blobs) = chained_update_blobs(2);
        let b_id = block_id_for(500);
        let b_blob = snapshot_with_block(&b_id, "device-space-B");

        // Interleave so the chunk is not accidentally already grouped.
        seed_inbox(&pool, space_a.as_str(), &a_blobs[0], None).await;
        seed_inbox(&pool, space_b.as_str(), &b_blob, None).await;
        seed_inbox(&pool, space_a.as_str(), &a_blobs[1], None).await;

        let registry = LoroEngineRegistry::new();
        let mat = Materializer::new(pool.clone());
        let replayed = replay_sync_inbox(&pool, &registry, "device-B", &mat)
            .await
            .expect("replay");
        assert_eq!(replayed, 3, "both spaces' slots must replay");

        let remaining: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM loro_sync_inbox")
            .fetch_one(&pool)
            .await
            .expect("count inbox");
        assert_eq!(remaining, 0, "every space's slots must be cleared");

        for bid in a_ids.iter().chain(std::iter::once(&b_id)) {
            let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE id = ?")
                .bind(bid)
                .fetch_one(&pool)
                .await
                .expect("count block");
            assert_eq!(n, 1, "block {bid} must be projected");
        }

        // Space B's engine must hold ONLY space B's block — proof the grouping
        // routed each batch to its own per-space engine.
        let mut guard = registry
            .for_space(&space_b, "device-B")
            .expect("engine for space B");
        assert!(
            guard
                .engine_mut()
                .read_block(&b_id)
                .expect("read b")
                .is_some(),
            "space B's engine must hold its own block"
        );
        assert!(
            guard
                .engine_mut()
                .read_block(&a_ids[0])
                .expect("read a")
                .is_none(),
            "space B's engine must NOT have imported space A's blob"
        );
    }

    /// An inbox row whose `space_id` is NOT in the `spaces` registry
    /// (the space was purged after the crash) must NOT wedge boot. The row
    /// is replayed (block imported), the slot cleared, and the projected
    /// block lands space-less (NULL `space_id`) per the FK-safe projection.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn replay_tolerates_purged_space_row_1574() {
        let (pool, _dir) = test_pool().await;
        // A space id that is deliberately ABSENT from the `spaces` table.
        let purged = SpaceId::from_trusted("01HZ0000000000000000PURGED");
        let bid = block_id_for(7);
        let bytes = snapshot_with_block(&bid, "device-purged");
        seed_inbox(&pool, purged.as_str(), &bytes, None).await;

        // Sanity: the target space really is unregistered.
        let exists: Option<i64> = sqlx::query_scalar("SELECT 1 FROM spaces WHERE id = ?")
            .bind(purged.as_str())
            .fetch_optional(&pool)
            .await
            .expect("query spaces");
        assert!(exists.is_none(), "precondition: space must be purged");

        let registry = LoroEngineRegistry::new();
        let mat = Materializer::new(pool.clone());
        let replayed = replay_sync_inbox(&pool, &registry, "device-B", &mat)
            .await
            .expect("replay must NOT wedge boot on a purged space");
        assert_eq!(replayed, 1, "the purged-space slot must still be replayed");

        // Slot cleared (drop, not wedge).
        let remaining: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM loro_sync_inbox")
            .fetch_one(&pool)
            .await
            .expect("count inbox");
        assert_eq!(remaining, 0, "the purged-space slot must be cleared");

        // The block is projected, but with a NULL space_id (FK-safe subquery).
        let space_id: Option<String> =
            sqlx::query_scalar("SELECT space_id FROM blocks WHERE id = ?")
                .bind(&bid)
                .fetch_one(&pool)
                .await
                .expect("block must be projected");
        assert!(
            space_id.is_none(),
            "a purged-space block must land space-less (NULL space_id), not error"
        );
    }

    /// A non-purge slot (NULL `purged_ids`) replays exactly as before —
    /// the block is projected and the slot cleared, with the new column path
    /// decoding NULL to an empty tombstone (no Pass-D sweep triggered).
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn replay_null_purged_ids_slot_behaves_as_before_2292() {
        let (pool, _dir) = test_pool().await;
        let space = SpaceId::from_trusted(SPACE_A);
        let bid = block_id_for(3);
        let bytes = snapshot_with_block(&bid, "device-null");

        // Explicit NULL tombstone — the common non-purge write-ahead slot.
        seed_inbox(&pool, space.as_str(), &bytes, None).await;

        let registry = LoroEngineRegistry::new();
        let mat = Materializer::new(pool.clone());
        let replayed = replay_sync_inbox(&pool, &registry, "device-B", &mat)
            .await
            .expect("replay");
        assert_eq!(replayed, 1, "the non-purge slot must replay");

        let projected: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE id = ?")
            .bind(&bid)
            .fetch_one(&pool)
            .await
            .expect("count block");
        assert_eq!(
            projected, 1,
            "the block must be projected on a NULL-tombstone replay"
        );
        let remaining: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM loro_sync_inbox")
            .fetch_one(&pool)
            .await
            .expect("count inbox");
        assert_eq!(remaining, 0, "the NULL-tombstone slot must be cleared");
    }

    /// The boot sync-inbox replay must fire the SAME inbound
    /// cache/FTS fan-out the live path runs after `apply_remote`. A slot
    /// whose snapshot carries new content for an already-FTS-indexed block
    /// must leave the FTS row reflecting the NEW content after
    /// `replay_sync_inbox` + `flush_background`. Pre-fix, the changed set
    /// was discarded (`Ok(_changed)`) and the FTS row stayed stale forever —
    /// no other boot step reconciles it (`cache_refresh` covers recovered
    /// drafts only; the `lib.rs` full rebuild fires only on an EMPTY index).
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn replay_fires_inbound_fts_fanout_for_changed_blocks_2541() {
        let (pool, _dir) = test_pool().await;
        let space = SpaceId::from_trusted(SPACE_A);
        let bid = block_id_for(9);

        // The block already exists in SQL with OLD content, and is already
        // FTS-indexed with that OLD content (as after a previous session).
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'content', 'old payload', NULL, 0)",
        )
        .bind(&bid)
        .execute(&pool)
        .await
        .expect("seed block");
        sqlx::query("INSERT INTO fts_blocks (block_id, stripped) VALUES (?, 'old payload')")
            .bind(&bid)
            .execute(&pool)
            .await
            .expect("seed fts");

        // The crashed inbound slot carries the block with NEW content
        // ("payload" — what `snapshot_with_block` writes).
        let bytes = snapshot_with_block(&bid, "device-fts");
        seed_inbox(&pool, space.as_str(), &bytes, None).await;

        let registry = LoroEngineRegistry::new();
        let mat = Materializer::new(pool.clone());
        let replayed = replay_sync_inbox(&pool, &registry, "device-B", &mat)
            .await
            .expect("replay");
        assert_eq!(replayed, 1, "the slot must replay");

        // The projection itself upserted the base row…
        let content: String = sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
            .bind(&bid)
            .fetch_one(&pool)
            .await
            .expect("block content");
        assert_eq!(content, "payload", "projection must upsert the new content");

        // …and the fan-out's per-block `UpdateFtsBlock` (enqueued from the
        // accumulated changed set) must reconcile the FTS row once the
        // background queue drains. `update_fts_block` deletes-then-inserts,
        // so exactly one row remains for the block.
        mat.flush_background().await.expect("flush background");
        let stripped: String =
            sqlx::query_scalar("SELECT stripped FROM fts_blocks WHERE block_id = ?")
                .bind(&bid)
                .fetch_one(&pool)
                .await
                .expect("fts row");
        assert_eq!(
            stripped, "payload",
            "#2541: boot sync-inbox replay must fan out UpdateFtsBlock for \
             changed blocks — the FTS row must reflect the imported content"
        );
        mat.shutdown();
    }
}
