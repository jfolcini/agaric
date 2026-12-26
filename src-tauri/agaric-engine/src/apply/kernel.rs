//! The per-op apply kernel.
//!
//! The single collapsed apply-projection entry point (`apply_op_projected`),
//! the core per-op apply transaction (`apply_op_tx`), the apply cursor
//! advance, the per-chunk import accumulator, the `ApplyEffects` cascade
//! descriptor, and the descendant-cohort collectors. The REMOTE wrapper
//! `apply_op` and the `dispatch_*_descendants` cohort fan-out this kernel
//! calls live in `materializer::handlers` (they carry the observability timer
//! and the fan-out metric).

use super::*;

/// The single apply-projection entry point shared by the single-op REMOTE path
/// (`apply_op`, `advance_cursor = true`) and the LOCAL command sites
/// (`advance_cursor = false`), so they differ ONLY in that flag instead of being
/// two parallel projection paths kept byte-identical by hand.
///
/// Runs the op through [`apply_op_tx`] (engine-apply + SQL projection, with the
/// derived maintenance passes run inline: `chunk = None`, a "chunk of one") and,
/// ONLY when `advance_cursor` is set, runs the single-device guard and advances
/// the global materializer apply cursor to `record.seq` in the SAME transaction.
///
/// # Why `advance_cursor` is a caller flag, not intrinsic
///
/// The REMOTE / single-op path advances the cursor so
/// `materialized_through_seq` tracks applied state. The LOCAL command path
/// deliberately does NOT: the periodic tick moves the cursor past local ops once
/// their index fan-out has drained (`loro::snapshot::compact_when_due`), and
/// boot fans out again the ones committed after it.
///
/// Returns the [`ApplyEffects`] from `apply_op_tx` UNCHANGED: the cohorts the
/// op's cascade reached, already mirrored onto the engine, for the caller's
/// post-commit link and FTS repair and its reply.
pub async fn apply_op_projected(
    tx: &mut sqlx::SqliteConnection,
    record: &OpRecord,
    state: &crate::loro::shared::LoroState,
    advance_cursor: bool,
) -> Result<ApplyEffects, AppError> {
    // Every caller of this signature (the LOCAL command sites) applies in
    // `ApplyMode::Normal` (reproject inline); only the boot-replay path reaches
    // the mode-aware variant below.
    apply_op_projected_with_mode(tx, record, state, advance_cursor, ApplyMode::Normal).await
}

/// Mode-aware form of [`apply_op_projected`]. The single-op REMOTE / boot-replay
/// path (`apply_op`) threads its [`ApplyMode`] through here so a replayed op
/// defers its inline reprojection into the replay-owned [`ReplayDirtyParents`]
/// sink; every other caller uses the [`apply_op_projected`] wrapper, which
/// passes [`ApplyMode::Normal`].
pub async fn apply_op_projected_with_mode(
    tx: &mut sqlx::SqliteConnection,
    record: &OpRecord,
    state: &crate::loro::shared::LoroState,
    advance_cursor: bool,
    mode: ApplyMode,
) -> Result<ApplyEffects, AppError> {
    if advance_cursor {
        // A REPLICATED record (migration 0099 stamps every foreign op
        // `is_replicated = 1`) may not advance the cursor: refuse it in every
        // build with the batch arm's error class. Checked BEFORE the apply, so
        // the refusal is a precondition rather than a mutation the caller has to
        // roll back. A record with no `op_log` row is not refused; only op-log
        // rows carry provenance, and the rowless population is the projection
        // tests' synthetic records.
        let locally_authored: Option<bool> = sqlx::query_scalar!(
            r#"SELECT is_replicated = 0 AS "local!: bool"
               FROM op_log WHERE device_id = ? AND seq = ?"#,
            record.device_id,
            record.seq,
        )
        .fetch_optional(&mut *tx)
        .await?;
        if locally_authored == Some(false) {
            return Err(AppError::InvalidOperation(format!(
                "apply_op_projected refuses to advance the single global apply cursor for \
                 device {:?} seq {}: the record is a replicated op_log row, which is audit \
                 metadata and is never applied. The cursor cannot represent per-device \
                 watermarks — per-device cursor partitioning is required (backend audit #412)",
                record.device_id, record.seq,
            )));
        }
    }

    // `None` runs the derived maintenance passes (dense reproject, count
    // recompute) inline; a caller that defers them calls `apply_op_tx`.
    let effects = apply_op_tx_with_mode(tx, record, None, state, mode).await?;

    if advance_cursor {
        // SINGLE-DEVICE-CURSOR ASSUMPTION (single-op mirror of the
        // `BatchApplyOps` arm's guard in `task_handlers.rs`).
        //
        // `advance_apply_cursor` below moves a SINGLE GLOBAL scalar cursor to
        // `record.seq`, but `op_log.seq` is a PER-DEVICE counter (PK
        // `(device_id, seq)`). That is only sound when the entire op_log belongs
        // to ONE device: otherwise the cursor jumps past another device's
        // unmaterialised ops (at `seq <= cursor`) and boot replay silently drops
        // them. Remove once the per-device watermark cursor ships.
        //
        // DEBUG only: the whole-log predicate below is a scan (~10 ms per
        // applied op at 100K rows against ~20 µs for the point lookup).
        #[cfg(debug_assertions)]
        #[expect(
            clippy::disallowed_macros,
            reason = "a whole-op_log scan per applied op, ~10 ms at 100K rows; release runs the point lookup above (#4661)"
        )]
        {
            // `MIN`/`MAX` over the locally-authored rows: equal MIN and MAX ⇒ the
            // whole log is one device (COALESCE handles the empty log).
            //
            // `is_replicated = 0`: replicated foreign audit rows live in op_log
            // but are never applied and never advance the cursor, so they must
            // not trip this locally-authored-single-device invariant.
            let single_device: bool = sqlx::query_scalar!(
                r#"SELECT COALESCE(MIN(device_id) = MAX(device_id), 1) AS "single!: bool"
                   FROM op_log WHERE is_replicated = 0"#
            )
            .fetch_one(&mut *tx)
            .await?;
            debug_assert!(
                single_device,
                "apply_op_projected advances a single global apply cursor for device {:?} but \
                 op_log spans multiple devices; the single global cursor cannot \
                 represent per-device watermarks — per-device cursor partitioning is \
                 required (backend audit #412)",
                record.device_id,
            );
        }
        // Advance the cursor in the same tx so `apply + cursor` are atomic: a
        // crash before the caller commits rolls both back together, so the cursor
        // never points ahead of materialised state.
        advance_apply_cursor(tx, record.seq).await?;
        // The materializer path moves the op's page up "Last edited". The LOCAL
        // path (`advance_cursor = false`) leaves it to the command's
        // `CommandTx::commit_and_dispatch`, which also sees the undo ops that
        // never come through here.
        if let Some(block_id) = record.block_id.as_deref() {
            agaric_store::cache::raise_pages_last_edited_ms(tx, &[(block_id, record.created_at)])
                .await?;
        }
    }

    Ok(effects)
}

/// Advance the materializer apply cursor inside the apply tx so `apply + cursor`
/// are atomic. The cursor is monotonic (`MAX`), so out-of-order replay attempts
/// (or mixed-direction batches) are no-ops, and re-applying an already-applied
/// op leaves it unchanged. The single-row table is seeded by migration `0040`;
/// this UPDATE always targets `id = 1`.
pub async fn advance_apply_cursor(
    conn: &mut sqlx::SqliteConnection,
    seq: i64,
) -> Result<(), AppError> {
    let updated_at = agaric_store::db::now_ms();
    sqlx::query!(
        "UPDATE materializer_apply_cursor \
         SET materialized_through_seq = MAX(materialized_through_seq, ?), \
             updated_at = ? \
         WHERE id = 1",
        seq,
        updated_at,
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// The reprojection-suppression sink threaded EXPLICITLY through the boot-replay
/// apply path.
///
/// Boot replay (`recovery::replay::replay_unmaterialized_ops`) drives every
/// unmaterialised op through the FULL per-op [`apply_op_tx`] (`chunk = None`)
/// path, so each replayed create/move would reproject its whole sibling group
/// INLINE, an O(N²) storm across a crash-recovery boot. The replay driver
/// instead constructs ONE `ReplayDirtyParents`, threads a clone into each chunk
/// it enqueues (via `MaterializeTask::ReplayApplyOps`), and once every op has
/// applied drains it to reproject each touched `(space_id, parent)` group ONCE
/// from the engine's FINAL state.
///
/// ## Soundness by construction
///
/// The suppress-or-reproject decision travels WITH the op as an [`ApplyMode`]
/// argument, not as ambient shared state. A concurrent NON-replay applier is
/// dispatched as [`ApplyMode::Normal`] by its OWN caller and reprojects inline,
/// so it cannot observe replay's mode or defer into replay's set.
///
/// The `Arc<Mutex<…>>` interior lets the replay driver share one sink across the
/// async foreground queue (the ops apply on the materializer consumer task, not
/// on the replay task) while keeping a handle to drain it. The `HashSet` dedupes
/// repeated touches of the same group; drain order is irrelevant (each reproject
/// writes the final dense ranks for its own group). The `parent` key is
/// space-qualified because the `None` (top-level) key would otherwise collide
/// across spaces, as in [`ChunkAccumulator`].
type ReplayDirtySet =
    std::sync::Arc<std::sync::Mutex<std::collections::HashSet<(String, Option<String>)>>>;

#[derive(Debug, Clone, Default)]
pub struct ReplayDirtyParents(ReplayDirtySet);

impl ReplayDirtyParents {
    /// Construct an empty sink.
    pub fn new() -> Self {
        Self::default()
    }

    /// Record a `(space_id, parent)` sibling group touched while replaying.
    /// Idempotent: the `HashSet` dedupes repeated touches of the same group.
    pub fn record(&self, space_id: &str, parent: Option<&str>) {
        self.0
            .lock()
            .expect("ReplayDirtyParents mutex poisoned")
            .insert((space_id.to_string(), parent.map(str::to_string)));
    }

    /// Take the dirty-parent set, leaving it empty. Returned in arbitrary
    /// order; the reproject is order-independent.
    pub fn drain(&self) -> Vec<(String, Option<String>)> {
        let mut set = self.0.lock().expect("ReplayDirtyParents mutex poisoned");
        std::mem::take(&mut *set).into_iter().collect()
    }
}

/// The EXPLICIT per-op apply mode. Every apply caller states its own mode, so a
/// concurrent applier cannot observe (and wrongly inherit) another caller's
/// replay suppression.
///
/// [`Normal`](ApplyMode::Normal) reprojects each touched sibling group inline
/// (the live / local / remote path). [`ReplaySuppressed`](ApplyMode::ReplaySuppressed)
/// defers the inline reproject, recording the touched group into the
/// caller-owned [`ReplayDirtyParents`] sink for a single end-of-replay reproject
/// (the boot-replay path only). [`ReplayRouted`](ApplyMode::ReplayRouted) is a
/// replayed op the retry queue brings back after replay ended.
///
/// Both replay modes also route as replay: SQL already holds the ops after the
/// one applying, so a tombstone may be a later op's.
#[derive(Debug, Clone, Default)]
pub enum ApplyMode {
    /// Reproject touched sibling groups inline — every non-replay path.
    #[default]
    Normal,
    /// Boot replay: skip the inline reproject and record the touched
    /// `(space_id, parent)` group into the sink for one end-of-replay pass.
    ReplaySuppressed(ReplayDirtyParents),
    /// A retried replay op: replay routing, with the inline reproject, since
    /// no end-of-replay pass is left to drain a sink.
    ReplayRouted,
}

impl ApplyMode {
    /// The reprojection-deferral sink, if this mode suppresses inline
    /// reprojection. `None` otherwise — the caller reprojects inline.
    pub fn replay_dirty(&self) -> Option<&ReplayDirtyParents> {
        match self {
            ApplyMode::Normal | ApplyMode::ReplayRouted => None,
            ApplyMode::ReplaySuppressed(sink) => Some(sink),
        }
    }

    /// Whether the op is a replayed one, so SQL already holds the ops after it.
    pub fn replay(&self) -> bool {
        !matches!(self, ApplyMode::Normal)
    }
}

/// One transaction's deferred sibling re-ranks and page recounts.
///
/// A create re-ranks its whole sibling group and recounts its whole page, so N
/// creates into one group or page cost O(N²) when each runs both. A caller that
/// applies many creates in one transaction threads one accumulator through them
/// and flushes it before it commits:
///
/// 1. **Dense-position reprojection** (`reproject_dense_positions`): a create
///    records its `(space, parent)` group, and the flush re-ranks each group
///    once, in the order its engine holds then. Dense ranks are a function of
///    that order alone, so the result is the one the last create's own re-rank
///    would have written, and an op that re-ranks the group inline in between
///    cannot be undone by the flush.
///
/// 2. **`pages_cache` count recompute** (`recompute_pages_cache_counts_for_pages`):
///    the distinct affected pages are recounted once. Resolving them still runs
///    per op, since it seeds `pages_cache` rows and reindexes links. The recount
///    is a function of the `blocks` and `block_links` rows at flush.
///
/// Until the flush, `blocks.position` in a recorded group is the rank each block
/// had when it was created: a block created ahead of existing siblings shares
/// its rank with one of them. A caller reads sibling order from SQL only after
/// flushing.
///
/// The callers are the `BatchApplyOps` arm for an all-create batch
/// (`task_handlers.rs`) and the command layer's multi-create transactions
/// (`CommandTx::create_block`). A single op passes `None` and runs both steps
/// inline.
#[derive(Default)]
pub struct ChunkAccumulator {
    /// The sibling groups to re-rank, keyed `(space_id, parent)`. The space is
    /// part of the key because a transaction may create top-level blocks
    /// (`None` parent) in two spaces.
    reproject_groups: std::collections::HashSet<(String, Option<String>)>,
    /// Distinct pages whose `pages_cache` counts are recomputed at flush.
    affected_pages: std::collections::HashSet<String>,
}

impl ChunkAccumulator {
    /// Record a sibling group a create just added a block to.
    pub fn record_reproject(&mut self, space_id: String, parent: Option<String>) {
        self.reproject_groups.insert((space_id, parent));
    }

    /// Add many affected page ids at once.
    pub fn extend_affected_pages(&mut self, page_ids: impl IntoIterator<Item = String>) {
        self.affected_pages.extend(page_ids);
    }

    /// Re-rank each recorded sibling group once, in its engine's order, then
    /// recount the distinct affected pages once. Runs inside the transaction
    /// that created the blocks, before it commits.
    pub async fn flush(
        self,
        conn: &mut sqlx::SqliteConnection,
        registry: &crate::loro::registry::LoroEngineRegistry,
    ) -> Result<(), AppError> {
        for (space_id, parent) in &self.reproject_groups {
            let space = agaric_store::space::SpaceId::from_trusted(space_id);
            let ordered = registry.children_ordered_block_ids(&space, parent.as_deref())?;
            crate::loro::projection::reproject_dense_positions(conn, &ordered).await?;
        }
        if !self.affected_pages.is_empty() {
            let pages: Vec<String> = self.affected_pages.into_iter().collect();
            recompute_pages_cache_counts_for_pages(conn, &pages).await?;
        }
        Ok(())
    }
}

/// The cohorts an `apply_op_tx` call's cascade reached. The SQL UPDATE for a
/// `RestoreBlock` walks the descendant CTE and clears `deleted_at` for every
/// block in the matching `deleted_at_ref` cohort, but the per-space
/// `LoroEngine`'s `apply_restore_block` is per-block-id only, so without a
/// fan-out a 10-descendant subtree restore would leave 9 blocks marked deleted
/// in the Loro doc. `apply_op_tx` fans them out onto the engine before it
/// returns, in its caller's transaction; the caller's link and FTS repair of the
/// same cohorts follows its commit.
///
/// The cohort vec INCLUDES the seed `block_id` so the fan-out helper
/// (`dispatch_restored`) is the canonical path for driving Loro on
/// the whole subtree. The engine's `apply_restore_block` is idempotent, so the
/// duplicate seed-apply is harmless. Empty for every op type other than
/// `RestoreBlock`.
///
/// `deleted_cohort` is the symmetric companion for the `DeleteBlock` cascade:
/// the SQL soft-delete walks N descendants while the engine's
/// `apply_delete_block` is per-block-id only. Empty unless the op was
/// `DeleteBlock`; includes the seed for the same reason.
///
/// `delete_space_id` is captured alongside `deleted_cohort` because
/// `resolve_block_space` filters `deleted_at IS NULL`: once the SQL UPDATE has
/// stamped the cohort, a lookup would return `None` for every row. That is the
/// asymmetry with `restored_cohort`, which is alive again after its UPDATE so
/// `dispatch_restored` can resolve the space inline. Boot replay
/// takes both cohorts from the engine (`engine_cohort`) and the space from the
/// seed's own `space_id`, when that space's engine holds the seed.
#[derive(Debug, Default)]
pub struct ApplyEffects {
    /// Block ids restored by a `RestoreBlock` apply: seed AND every descendant
    /// the SQL CTE walked. Empty unless the op was `RestoreBlock`. Order is
    /// whatever SQLite's CTE walk produces (stable across calls on a fixed
    /// schema).
    pub restored_cohort: Vec<String>,
    /// Contiguous soft-deleted ANCESTOR ids that a `RestoreBlock` apply
    /// un-deleted UPWARD. The SQL UPDATE clears `deleted_at` on this chain but
    /// the per-space engine's `apply_restore_block` is per-block-id, so without
    /// a symmetric upward fan-out the engine keeps the ancestors tombstoned and
    /// the next `reproject_block_deleted_at` RE-DELETES them in SQL
    /// (self-perpetuating CRDT divergence). `dispatch_restored` fans
    /// these onto the engine. Empty unless the op was `RestoreBlock` and an
    /// ancestor chain existed.
    pub restored_ancestors: Vec<String>,
    /// The space both restore fan-outs mirror into, set only when boot
    /// replay rebuilt the cohort from the engine. `None` resolves the
    /// seed's space once the restore's UPDATE has run.
    pub restore_space_id: Option<agaric_store::space::SpaceId>,
    /// Block ids soft-deleted by a `DeleteBlock` apply: seed AND every active
    /// descendant the SQL CTE walked. Empty unless the op was `DeleteBlock`.
    /// Captured BEFORE the UPDATE so the `descendants_cte_active!()` filter still
    /// matches (afterwards every cohort row has `deleted_at IS NOT NULL`), except
    /// on boot replay, which reads the engine.
    pub deleted_cohort: Vec<String>,
    /// Space id resolved for the `DeleteBlock` seed at PRE-UPDATE time (on boot
    /// replay, from the seed's own `space_id`). `None` for every other op type
    /// and for deletes of blocks with no resolvable space (rare, pre-spaces
    /// data). Required because `resolve_block_space` filters
    /// `deleted_at IS NULL`.
    pub delete_space_id: Option<agaric_store::space::SpaceId>,
    /// Blocks whose INHERITED tombstone a `MoveBlock`'s un-sweep re-derived,
    /// with the `deleted_at` the move's tail settled on. Empty for every op type
    /// other than `MoveBlock`, and for every `MoveBlock` whose subject was not a
    /// cascade member of its old parent's cohort: every LOCAL move
    /// (`validate_move_in_tx` refuses a trashed subject) and nearly all remote
    /// ones.
    ///
    /// The SQL clear is durable on its own; the engine register is not, and the
    /// move that produces the clear runs on the arm with no engine. Fanned out
    /// by `materializer::handlers::apply::dispatch_unswept_cohort`.
    pub unswept_cohort: Vec<UnsweptBlock>,
    /// Space id for [`Self::unswept_cohort`], resolved with
    /// `resolve_soft_deleted_block_space`, NOT `resolve_block_space`, which
    /// filters `deleted_at IS NULL` and would answer `None` for the rows the
    /// sweep re-stamped.
    ///
    /// `None` whenever that resolver answers `None`, which is broader than
    /// "pre-spaces data": it reads `blocks.space_id` ALONE, with none of
    /// `resolve_block_space`'s `COALESCE(b.space_id, p.space_id)` fallback to the
    /// owning page. So it also answers `None` for a block whose own column has
    /// not been propagated yet while its page IS spaced, and for an absent row.
    /// Either way there is no engine this apply can name, so the mirror is
    /// skipped and metered on the same counter as the delete/restore fan-outs'
    /// unresolved-space skip. The purge helper resolves the same way for the same
    /// reason.
    pub unswept_space_id: Option<agaric_store::space::SpaceId>,
    /// Every id under a `MoveBlock` whose tail moved the SUBJECT across the
    /// live/tombstoned line, in either direction: the un-sweep's clears, the
    /// sweep's stamps, and a clear-then-restamp. Their `fts_blocks` membership
    /// changed with their `deleted_at`, and the `MoveBlock` arm of
    /// `invalidations_for_op` enqueues no FTS task: a delete removes the rows,
    /// so an un-swept subtree would come back live and unfindable, and a swept
    /// one would keep rows the oracle reports.
    ///
    /// ONE list for both directions because `reindex_fts_for_ids` re-derives
    /// membership per id: a live id gets a fresh row, a tombstoned one loses the
    /// row it had. Empty on every op type but `MoveBlock`, and on every move
    /// whose tail left the subject's `deleted_at` alone (every local move and
    /// nearly all remote ones).
    ///
    /// Separate from [`Self::unswept_cohort`], which the ENGINE mirror consumes:
    /// the sweep already mirrors its cohort onto the engine inline, and widening
    /// that field would change what `dispatch_unswept_cohort` replays and what
    /// the unswept-skip metric counts.
    pub move_fts_cohort: Vec<String>,
    /// The live blocks left behind whose `((ref))` or `[[link]]` named a block a
    /// `PurgeBlock` took. A `((ULID))` indexes its target's first line, so their
    /// `fts_blocks` rows are re-stripped once the purge commits. Empty on every
    /// other op type.
    pub purge_fts_referrers: Vec<String>,
}

/// One block whose INHERITED tombstone a `MoveBlock`'s un-sweep re-derived,
/// paired with the `deleted_at` the move's WHOLE tail left on it. An element of
/// [`ApplyEffects::unswept_cohort`]; carries no cohort or space of its own.
///
/// The pairing is the point. The un-sweep clears, and then
/// `sweep_move_under_tombstoned_ancestor`, the tail's other half, may re-stamp
/// the very same rows at the cohort the block's NEW position implies. A mirror
/// that assumed "un-swept ⇒ restore" would leave the engine holding `NULL` while
/// SQL holds the new cohort ts. So the final SQL value is read back after the
/// tail, in the same transaction that commits it, and the mirror reproduces it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UnsweptBlock {
    /// The block whose tombstone was re-derived.
    pub block_id: String,
    /// Its `deleted_at` after the whole move tail: `None` when the new position
    /// implies no cohort (a genuine resurrection), `Some(ts)` when the sweep
    /// re-stamped it at the new ancestor's cohort.
    pub deleted_at: Option<i64>,
}

/// Core apply-op logic operating on a bare [`sqlx::SqliteConnection`].
///
/// Both the single-op path (`apply_op`) and the batched-transaction path
/// (`BatchApplyOps`) delegate here so that a batch can be wrapped in a single
/// transaction for atomicity.
///
/// Returns an [`ApplyEffects`] naming the cohorts the op's cascade reached,
/// which this has already mirrored onto the engine; empty for an op with no
/// cascade.
/// `chunk`: when `Some`, a create defers its sibling re-rank and page recount to
/// the caller's [`ChunkAccumulator::flush`]. When `None` both run inline.
pub async fn apply_op_tx(
    conn: &mut sqlx::SqliteConnection,
    record: &OpRecord,
    chunk: Option<&mut ChunkAccumulator>,
    state: &crate::loro::shared::LoroState,
) -> Result<ApplyEffects, AppError> {
    // Default to inline reprojection. Only the boot-replay path opts into
    // `ApplyMode::ReplaySuppressed` via `apply_op_tx_with_mode`.
    apply_op_tx_with_mode(conn, record, chunk, state, ApplyMode::Normal).await
}

/// `AddPageAlias` / `RemovePageAlias`; neither moves the cache counts.
async fn apply_page_alias_op(
    conn: &mut sqlx::SqliteConnection,
    state: &crate::loro::shared::LoroState,
    record: &OpRecord,
    op_type: OpType,
    replay: bool,
) -> Result<(), AppError> {
    if op_type == OpType::AddPageAlias {
        let p: AddPageAliasPayload = serde_json::from_str(&record.payload)?;
        apply_add_page_alias_via_loro(conn, state, &record.device_id, &p, replay).await
    } else {
        let p: RemovePageAliasPayload = serde_json::from_str(&record.payload)?;
        apply_remove_page_alias_via_loro(conn, state, &record.device_id, &p, replay).await
    }
}

/// `SetPropertyDef` / `RenamePropertyKey` / `RenamePropertyOption` /
/// `RewriteProperties`; none moves the cache counts.
async fn apply_property_def_op(
    conn: &mut sqlx::SqliteConnection,
    state: &crate::loro::shared::LoroState,
    record: &OpRecord,
    op_type: OpType,
) -> Result<(), AppError> {
    let device_id = &record.device_id;
    match op_type {
        OpType::SetPropertyDef => {
            let p: SetPropertyDefPayload = serde_json::from_str(&record.payload)?;
            apply_set_property_def_via_loro(conn, state, device_id, &p).await
        }
        OpType::RenamePropertyKey => {
            let p: RenamePropertyKeyPayload = serde_json::from_str(&record.payload)?;
            apply_rename_property_key_via_loro(conn, state, device_id, &p).await
        }
        OpType::RewriteProperties => {
            let p: RewritePropertiesPayload = serde_json::from_str(&record.payload)?;
            apply_rewrite_properties_via_loro(conn, state, device_id, &p).await
        }
        OpType::RenamePropertyOption => {
            let p: RenamePropertyOptionPayload = serde_json::from_str(&record.payload)?;
            apply_rename_property_option_via_loro(conn, state, device_id, &p).await
        }
        other => Err(AppError::InvalidOperation(format!(
            "apply_property_def_op: {other:?} is not a definition op"
        ))),
    }
}

/// `AddAttachment` / `DeleteAttachment` / `RenameAttachment`; none
/// moves the cache counts.
async fn apply_attachment_op(
    conn: &mut sqlx::SqliteConnection,
    state: &crate::loro::shared::LoroState,
    record: &OpRecord,
    op_type: OpType,
    replay: bool,
) -> Result<(), AppError> {
    let device_id = &record.device_id;
    match op_type {
        OpType::AddAttachment => {
            let p: AddAttachmentPayload = serde_json::from_str(&record.payload)?;
            apply_add_attachment_via_loro(conn, state, device_id, &p, record.created_at).await
        }
        OpType::DeleteAttachment => {
            let p: DeleteAttachmentPayload = serde_json::from_str(&record.payload)?;
            apply_delete_attachment_via_loro(conn, state, device_id, &p, record.created_at, replay)
                .await
        }
        OpType::RenameAttachment => {
            let p: RenameAttachmentPayload = serde_json::from_str(&record.payload)?;
            apply_rename_attachment_via_loro(conn, state, device_id, &p, replay).await
        }
        other => Err(AppError::InvalidOperation(format!(
            "apply_attachment_op: {other:?} is not an attachment op"
        ))),
    }
}

/// `AddTag` and `RemoveTag`.
async fn apply_tag_op(
    conn: &mut sqlx::SqliteConnection,
    state: &crate::loro::shared::LoroState,
    record: &OpRecord,
    op_type: OpType,
    replay: bool,
) -> Result<(), AppError> {
    let device_id = &record.device_id;
    if op_type == OpType::AddTag {
        let p: AddTagPayload = serde_json::from_str(&record.payload)?;
        apply_add_tag_via_loro(conn, state, device_id, &p, replay).await
    } else {
        let p: RemoveTagPayload = serde_json::from_str(&record.payload)?;
        apply_remove_tag_via_loro(conn, state, device_id, &p, replay).await
    }
}

/// [`apply_op_tx`] with an EXPLICIT [`ApplyMode`]. Boot replay passes
/// [`ApplyMode::ReplaySuppressed`] so each replayed create/move records its
/// touched sibling group into the replay-owned [`ReplayDirtyParents`] sink
/// instead of reprojecting inline, and a retried replay op passes
/// [`ApplyMode::ReplayRouted`]; the [`apply_op_tx`] wrapper defaults to
/// [`ApplyMode::Normal`]. The mode is stated by each caller, so a concurrent
/// non-replay applier can never inherit replay suppression.
#[tracing::instrument(skip(conn, record, chunk, state, mode), fields(seq = record.seq), err)]
pub async fn apply_op_tx_with_mode(
    conn: &mut sqlx::SqliteConnection,
    record: &OpRecord,
    // Reborrowed (`as_deref_mut`) so it can go to BOTH the CreateBlock
    // reprojection-deferral AND the terminal count-maintenance hook.
    mut chunk: Option<&mut ChunkAccumulator>,
    state: &crate::loro::shared::LoroState,
    mode: ApplyMode,
) -> Result<ApplyEffects, AppError> {
    use std::str::FromStr;
    let replay = mode.replay();
    let op_type = OpType::from_str(&record.op_type).map_err(|e| {
        AppError::validation(format!("unknown op_type '{}': {}", record.op_type, e))
    })?;
    let mut effects = ApplyEffects::default();
    // Per-op pre-state captured for the post-projection count refresh.
    // Each arm assigns exactly the variant matching its op type; op types
    // that can't affect the cache counts leave this at `None`.
    let mut pre_state = PreOpState::None;
    // A replayed op first ran before anything here waited.
    let waiting = if replay {
        None
    } else {
        // Boxed for `clippy::large_futures`, as the record below is.
        let write = super::awaiting_move::write_on_a_waiting_block;
        Box::pin(write(conn, &state.registry, record, &op_type)).await?
    };
    match op_type {
        OpType::CreateBlock => {
            pre_state =
                apply_create_block_op(conn, state, record, chunk.as_deref_mut(), &mode).await?;
        }
        OpType::EditBlock => {
            pre_state = apply_edit_block_op(conn, state, record, replay).await?;
        }
        OpType::DeleteBlock => {
            pre_state = apply_delete_block_op(conn, state, record, replay, &mut effects).await?;
        }
        OpType::RestoreBlock => {
            pre_state = apply_restore_block_op(conn, state, record, replay, &mut effects).await?;
        }
        OpType::PurgeBlock => {
            let p: PurgeBlockPayload = serde_json::from_str(&record.payload)?;
            // The page-wide count recompute is the background
            // `RebuildPagesCacheCounts` task's (dispatch's lifecycle set), which
            // works from post-cascade state, so no pre-cascade affected-pages
            // snapshot is taken here.
            pre_state = PreOpState::Deferred;
            effects.purge_fts_referrers =
                apply_purge_block_via_loro(conn, state, &record.device_id, &p, replay).await?;
        }
        OpType::MoveBlock => {
            pre_state = apply_move_block_op(conn, state, record, &mode, &mut effects).await?;
        }
        OpType::AddTag | OpType::RemoveTag => {
            apply_tag_op(conn, state, record, op_type, replay).await?;
        }
        OpType::SetProperty => {
            let p: SetPropertyPayload = serde_json::from_str(&record.payload)?;
            let replayed_at = replay.then_some(record.created_at);
            apply_set_property_via_loro(conn, state, &record.device_id, &p, replayed_at).await?;
        }
        OpType::DeleteProperty => {
            let p: DeletePropertyPayload = serde_json::from_str(&record.payload)?;
            apply_delete_property_via_loro(conn, state, &record.device_id, &p, replay).await?;
        }
        OpType::AddAttachment | OpType::DeleteAttachment | OpType::RenameAttachment => {
            apply_attachment_op(conn, state, record, op_type, replay).await?;
        }
        OpType::AddPageAlias | OpType::RemovePageAlias => {
            apply_page_alias_op(conn, state, record, op_type, replay).await?;
        }
        OpType::SetPropertyDef
        | OpType::RenamePropertyKey
        | OpType::RewriteProperties
        | OpType::RenamePropertyOption => {
            apply_property_def_op(conn, state, record, op_type).await?;
        }
    }
    if let Some(waiting) = waiting {
        Box::pin(waiting.record(conn)).await?;
    }
    // The engine half of the op's cascade, in the op's transaction.
    crate::materializer::dispatch_cohorts(conn, record, &effects, state).await;
    // Maintain `pages_cache.{inbound_link_count,child_block_count}` after every
    // per-op projection, inside the same transaction, so the count UPDATEs commit
    // atomically with the block mutations. A no-op for op types that cannot
    // affect the counts (see `maintain_pages_cache_counts_after_op`).
    //
    // In a chunk, the hook records the affected page ids in the accumulator and
    // DEFERS the terminal `recompute_pages_cache_counts_for_pages` to the
    // end-of-chunk flush (one pass over the distinct affected pages) instead of
    // a full descendant `COUNT(*)` recompute per op. Per-op affected-page
    // RESOLUTION (with its side effects: page-create `pages_cache` seeding, in-tx
    // `reindex_block_links`) always runs here.
    maintain_pages_cache_counts_after_op(conn, &pre_state, chunk).await?;
    tracing::debug!(op_type = %record.op_type, seq = record.seq, "applied op to materialized tables");
    Ok(effects)
}

/// `CreateBlock`: project the create and report the pre-state the count hook
/// needs. `chunk` is `Some` only inside a chunk, where the dense-position
/// reprojection is deferred to the end-of-chunk flush; `mode`
/// carries boot replay's reprojection-deferral sink.
async fn apply_create_block_op(
    conn: &mut sqlx::SqliteConnection,
    state: &crate::loro::shared::LoroState,
    record: &OpRecord,
    chunk: Option<&mut ChunkAccumulator>,
    mode: &ApplyMode,
) -> Result<PreOpState, AppError> {
    // The engine path is the only path; the SQL-only
    // `apply_*_sql_only` helpers remain as fallbacks for
    // test-scaffolding cases (uninitialised Loro state,
    // unresolved space) inside the `via_loro` helpers
    // themselves.
    let p: CreateBlockPayload = serde_json::from_str(&record.payload)?;
    let pre_state = PreOpState::Create {
        block_id: p.block_id.as_str().to_owned(),
        parent_id: p.parent_id.as_ref().map(|id| id.as_str().to_owned()),
        block_type: p.block_type.clone(),
        content: p.content.clone(),
    };
    let (replay, replay_dirty) = (mode.replay(), mode.replay_dirty());
    apply_create_block_via_loro(
        conn,
        state,
        &record.device_id,
        &p,
        chunk,
        replay,
        replay_dirty,
    )
    .await?;

    Ok(pre_state)
}

/// `EditBlock`: project the edit and report the new text, so the count hook
/// knows which target pages to refresh.
async fn apply_edit_block_op(
    conn: &mut sqlx::SqliteConnection,
    state: &crate::loro::shared::LoroState,
    record: &OpRecord,
    replay: bool,
) -> Result<PreOpState, AppError> {
    let p: EditBlockPayload = serde_json::from_str(&record.payload)?;
    let pre_state = PreOpState::Edit {
        block_id: p.block_id.as_str().to_owned(),
        to_text: p.to_text.clone(),
    };
    apply_edit_block_via_loro(conn, state, &record.device_id, &p, replay).await?;

    Ok(pre_state)
}

/// `DeleteBlock`: capture the descendant cohort and the block's space BEFORE
/// the UPDATE, which hides both, then project.
async fn apply_delete_block_op(
    conn: &mut sqlx::SqliteConnection,
    state: &crate::loro::shared::LoroState,
    record: &OpRecord,
    replay: bool,
    effects: &mut ApplyEffects,
) -> Result<PreOpState, AppError> {
    let p: DeleteBlockPayload = serde_json::from_str(&record.payload)?;
    if replay && let Some(space) = replayed_cascade_space(conn, state, record, &p.block_id).await? {
        effects.deleted_cohort = {
            let mut guard = state.registry.for_space(&space, &record.device_id)?;
            engine_cohort(guard.engine_mut(), p.block_id.as_str(), None)?
        };
        effects.delete_space_id = Some(space);
        set_deleted_at(conn, &effects.deleted_cohort, Some(record.created_at)).await?;
        return Ok(PreOpState::Deferred);
    }
    // Capture the descendant cohort BEFORE the UPDATE. The SQL
    // cascade uses `descendants_cte_active!()` which filters
    // `deleted_at IS NULL`, so once the UPDATE stamps the
    // cohort as deleted the CTE no longer matches them. We
    // mirror the same CTE here so the captured set is exactly
    // the rows the UPDATE will touch. The cohort INCLUDES the
    // seed (mirrors `restored_cohort`'s shape).
    //
    // The space resolve runs at the same pre-UPDATE moment so
    // the cohort fanout has a known-good space id to
    // pass to `engine_apply` (post-UPDATE every cohort row has
    // `deleted_at IS NOT NULL`, so a fresh `resolve_block_space`
    // call would return `None` — see `ApplyEffects` doc).
    effects.deleted_cohort = collect_delete_cohort(conn, &p).await?;
    effects.delete_space_id = agaric_store::space::resolve_block_space(&mut *conn, &p.block_id)
        .await?
        .map(|space| doc_with(&state.registry, &p.block_id, None, space));
    apply_delete_block_via_loro(conn, state, &record.device_id, &p, record.created_at).await?;

    Ok(PreOpState::Deferred)
}

/// `RestoreBlock`: capture the descendant cohort before the UPDATE, and
/// surface the ancestor chain the restore un-deleted upward.
async fn apply_restore_block_op(
    conn: &mut sqlx::SqliteConnection,
    state: &crate::loro::shared::LoroState,
    record: &OpRecord,
    replay: bool,
    effects: &mut ApplyEffects,
) -> Result<PreOpState, AppError> {
    let p: RestoreBlockPayload = serde_json::from_str(&record.payload)?;
    if replay && let Some(space) = replayed_cascade_space(conn, state, record, &p.block_id).await? {
        {
            let mut guard = state.registry.for_space(&space, &record.device_id)?;
            let engine = guard.engine_mut();
            let mark = p.deleted_at_ref.to_string();
            effects.restored_cohort = engine_cohort(engine, p.block_id.as_str(), Some(&mark))?;
            effects.restored_ancestors = engine_deleted_ancestors(engine, p.block_id.as_str())?;
        }
        effects.restore_space_id = Some(space);
        set_deleted_at(conn, &effects.restored_cohort, None).await?;
        set_deleted_at(conn, &effects.restored_ancestors, None).await?;
        crate::materializer::seed_restored_cohort_repairs_tx(
            conn,
            &effects.restored_cohort,
            &effects.restored_ancestors,
        )
        .await?;
        return Ok(PreOpState::Deferred);
    }
    // Capture the descendant cohort BEFORE the UPDATE — once
    // the UPDATE clears `deleted_at`, the cohort is no longer
    // identifiable by `(seed_id, deleted_at_ref)` in SQL.  This SELECT
    // mirrors the same CTE the UPDATE uses so the captured set
    // is exactly what gets restored.
    //
    // Keep the seed in the cohort: the cohort fanout
    // (`dispatch_restored`) is the canonical path
    // that drives Loro for the entire cohort. Including the
    // seed makes the helper self-contained and avoids
    // depending on the `apply_restore_block_via_loro`
    // seed apply also reaching the engine — the duplicate
    // apply on the seed is idempotent (engine's
    // `apply_restore_block` is a no-op on an already-restored
    // block).
    effects.restored_cohort = collect_restore_cohort(conn, &p).await?;
    // `apply_restore_block_via_loro` returns the contiguous
    // soft-deleted ANCESTOR chain it un-deleted upward, so a restored block
    // is never a live orphan. Surface it so the cohort fan-out drives
    // the engine for the ancestors too — the engine apply above only
    // touches the seed, so without this the ancestors stay tombstoned
    // in the CRDT and the next reproject re-deletes them in SQL.
    effects.restored_ancestors =
        apply_restore_block_via_loro(conn, state, &record.device_id, &p).await?;
    crate::materializer::seed_restored_cohort_repairs_tx(
        conn,
        &effects.restored_cohort,
        &effects.restored_ancestors,
    )
    .await?;
    if !replay {
        let restored = [&effects.restored_cohort[..], &effects.restored_ancestors].concat();
        super::awaiting_move::record_restored(conn, &state.registry, &restored).await?;
    }

    Ok(PreOpState::Deferred)
}

/// The space whose engine shows the cascade of a replayed delete or restore.
/// `None` when that engine does not hold the block, which sends the op down the
/// live path, over SQL alone: SQL already names the space of a later move in the
/// tail, and that move's replay seeds the new space's engine from SQL.
async fn replayed_cascade_space(
    conn: &mut sqlx::SqliteConnection,
    state: &crate::loro::shared::LoroState,
    record: &OpRecord,
    block_id: &agaric_core::ulid::BlockId,
) -> Result<Option<agaric_store::space::SpaceId>, AppError> {
    let Some(space) =
        agaric_store::space::resolve_soft_deleted_block_space(&mut *conn, block_id).await?
    else {
        return Ok(None);
    };
    let held = state
        .registry
        .for_space(&space, &record.device_id)?
        .engine_mut()
        .contains_block(block_id.as_str());
    Ok(held.then_some(space))
}

/// The cascade of a replayed delete or restore: `seed`'s subtree reached
/// through nodes whose `deleted_at` is `mark` (`None`: live), the seed
/// included only when it is one.
///
/// Read from the engine, which shows what the op first met. SQL may already
/// hold the op and every op after it ([`ApplyMode::replay`]), so neither its
/// tombstones nor its tree say what this op reached. The replay writes the
/// same rows to SQL; an op later in the tail writes its own over them.
fn engine_cohort(
    engine: &crate::loro::engine::LoroEngine,
    seed: &str,
    mark: Option<&str>,
) -> Result<Vec<String>, AppError> {
    let mut cohort = Vec::new();
    if engine.read_deleted_at(seed)?.as_deref() == mark {
        cohort.push(seed.to_owned());
    }
    let mut frontier = vec![seed.to_owned()];
    while let Some(parent) = frontier.pop() {
        for child in engine.children_ordered_block_ids(Some(&parent))? {
            if engine.read_deleted_at(&child)?.as_deref() == mark {
                frontier.push(child.clone());
                cohort.push(child);
            }
        }
    }
    Ok(cohort)
}

/// The contiguous tombstoned chain above `seed` in the engine: the ancestors
/// a replayed restore brings back (`restore_deleted_ancestor_chain`'s walk).
fn engine_deleted_ancestors(
    engine: &crate::loro::engine::LoroEngine,
    seed: &str,
) -> Result<Vec<String>, AppError> {
    let mut ancestors = Vec::new();
    let mut next = engine.read_block(seed)?.and_then(|s| s.parent_id);
    while let Some(id) = next {
        if engine.read_deleted_at(&id)?.is_none() {
            break;
        }
        next = engine.read_block(&id)?.and_then(|s| s.parent_id);
        ancestors.push(id);
    }
    Ok(ancestors)
}

async fn set_deleted_at(
    conn: &mut sqlx::SqliteConnection,
    ids: &[String],
    deleted_at: Option<i64>,
) -> Result<(), AppError> {
    let ids = serde_json::Value::from(ids).to_string();
    sqlx::query!(
        "UPDATE blocks SET deleted_at = ? WHERE id IN (SELECT value FROM json_each(?))",
        deleted_at,
        ids,
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// `MoveBlock`: the reads either side of the projection are the whole point of
/// this arm — the owning page and parent BEFORE and the subject's
/// `deleted_at` on both sides, which is how the tail's sweep and
/// un-sweep are detected.
async fn apply_move_block_op(
    conn: &mut sqlx::SqliteConnection,
    state: &crate::loro::shared::LoroState,
    record: &OpRecord,
    mode: &ApplyMode,
    effects: &mut ApplyEffects,
) -> Result<PreOpState, AppError> {
    let p: MoveBlockPayload = serde_json::from_str(&record.payload)?;
    // Capture the moved block's owning page BEFORE the
    // projection reparents it. A cross-page reparent recomputes
    // `page_id` for the moved subtree, so the source page loses
    // descendants and the destination page gains them — both
    // `child_block_count`s must be refreshed post-projection.
    let move_block_id_str = p.block_id.as_str();
    let src_page =
        sqlx::query_scalar!("SELECT page_id FROM blocks WHERE id = ?", move_block_id_str)
            .fetch_optional(&mut *conn)
            .await?
            .flatten();
    // Reorder early-out: capture the moved block's OLD
    // `parent_id` BEFORE the projection reparents it, so the count hook
    // can detect a pure same-parent reorder. On a reorder the subtree
    // stays under the same parent — hence the same owning page AND
    // space — so `page_id`/`space_id`/counts are provably unchanged and
    // the whole maintenance block is skipped. This ports move_ops.rs's
    // `same_parent_reorder` early-out into the shared REMOTE path.
    let old_parent_id = sqlx::query_scalar!(
        "SELECT parent_id FROM blocks WHERE id = ?",
        move_block_id_str
    )
    .fetch_optional(&mut *conn)
    .await?
    .flatten();
    let pre_state = PreOpState::Move {
        block_id: p.block_id.as_str().to_owned(),
        src_page,
        old_parent_id,
    };
    // The move tail's un-sweep clears an INHERITED tombstone in
    // SQL, on the arm that has no engine. Capture what it cleared, and
    // the value the tail SETTLED on, so the cohort fan-out can
    // mirror the re-derivation onto the per-space engine — otherwise
    // the next `reproject_block_deleted_at_from_engine` re-trashes the
    // subtree from the stale register.
    // The subject's own `deleted_at` is the tell for BOTH tail
    // halves. The un-sweep clears an INHERITED tombstone rooted at the
    // subject; the sweep stamps the subject and its subtree; the
    // both-deleted shape does both and settles on a different cohort ts. Each moves
    // this value, and each derives every descendant's value through
    // the subject — so an unchanged subject means an unchanged
    // subtree, and the walk below is skipped.
    let deleted_at_before = subject_deleted_at(conn, p.block_id.as_str()).await?;
    let (replay, replay_dirty) = (mode.replay(), mode.replay_dirty());
    let unswept =
        apply_move_block_via_loro(conn, state, &record.device_id, &p, replay, replay_dirty).await?;
    if subject_deleted_at(conn, p.block_id.as_str()).await? != deleted_at_before {
        effects.move_fts_cohort = agaric_store::block_descendants::collect_subtree_ids_unbounded(
            conn,
            p.block_id.as_str(),
            agaric_store::block_descendants::DescendantWalkFilter::All,
        )
        .await?;
    }
    if !unswept.is_empty() {
        effects.unswept_cohort = read_settled_deleted_at(conn, &unswept).await?;
        // `resolve_soft_deleted_block_space`, not `resolve_block_space`:
        // in the both-deleted shape the sweep re-stamped the subject, so the
        // `deleted_at IS NULL` filter would answer `None` for exactly
        // the half that still needs mirroring. The denormalized
        // `blocks.space_id` survives a soft delete either way, which is
        // the same reason the purge path reads it.
        effects.unswept_space_id =
            agaric_store::space::resolve_soft_deleted_block_space(&mut *conn, &p.block_id).await?;
    }

    Ok(pre_state)
}

/// Read the `deleted_at` the move tail SETTLED on for each id the
/// un-sweep cleared.
///
/// Runs after the whole tail (un-sweep AND
/// `sweep_move_under_tombstoned_ancestor`) and inside the apply transaction,
/// so what it reports is exactly what commits. Both outcomes are expressible:
/// `None` for the move-out resurrection, `Some(ts)` for the re-stamp at the new
/// ancestor's cohort.
///
/// A row that vanished between the clear and this read is dropped rather than
/// reported as `None` — "absent" is not "live", and mirroring a restore for a
/// row SQL no longer has would resurrect it on the next import.
/// One block's `deleted_at`, or `None` when the row is absent.
///
/// Read either side of the `MoveBlock` tail to see whether it moved
/// the subject across the live/tombstoned line. `None` for "absent" and for
/// "live" alike is deliberate: neither owes an `fts_blocks` row, so the two
/// are the same answer to the only question this asks.
async fn subject_deleted_at(
    conn: &mut sqlx::SqliteConnection,
    block_id: &str,
) -> Result<Option<i64>, AppError> {
    Ok(
        sqlx::query_scalar!("SELECT deleted_at FROM blocks WHERE id = ?", block_id)
            .fetch_optional(&mut *conn)
            .await?
            .flatten(),
    )
}

async fn read_settled_deleted_at(
    conn: &mut sqlx::SqliteConnection,
    ids: &[String],
) -> Result<Vec<UnsweptBlock>, AppError> {
    let payload = serde_json::Value::from(ids.to_vec()).to_string();
    // dynamic-sql: json_each id-list filter over the cleared cohort; single
    // bound JSON parameter, immune to the SQLite variable limit. Mirrors
    // `collect_delete_cohort` / `collect_restore_cohort`'s shape.
    let rows: Vec<(String, Option<i64>)> = sqlx::query_as::<_, (String, Option<i64>)>(
        "SELECT id, deleted_at FROM blocks \
         WHERE id IN (SELECT value FROM json_each(?1))",
    )
    .bind(&payload)
    .fetch_all(&mut *conn)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(block_id, deleted_at)| UnsweptBlock {
            block_id,
            deleted_at,
        })
        .collect())
}

/// Capture the descendant cohort that `apply_restore_block_tx` is
/// about to clear. Mirrors the CTE + `deleted_at = ?` filter used by
/// the UPDATE so the captured set is exactly the rows that will be
/// restored. Run inside the same tx, before the UPDATE, so the
/// snapshot reflects the soft-deleted state.
///
/// The list ALWAYS includes the seed `block_id` if it matches the
/// filter.
pub async fn collect_restore_cohort(
    conn: &mut sqlx::SqliteConnection,
    p: &RestoreBlockPayload,
) -> Result<Vec<String>, AppError> {
    // Mirror `project_restore_block_to_sql`'s cohort-contiguous
    // walk exactly so the captured fanout set equals the rows the UPDATE
    // clears (the recursive arm descends only through same-cohort blocks).
    // The walk is depth-UNBOUNDED (batched capped CTEs, re-anchored at
    // the depth-100 boundary) because the restore projection it mirrors now
    // walks unbounded too — a capped capture would restore the deep tail in
    // SQL while leaving it tombstoned in the engine.
    let walked = agaric_store::block_descendants::collect_subtree_ids_unbounded(
        &mut *conn,
        p.block_id.as_str(),
        agaric_store::block_descendants::DescendantWalkFilter::Cohort(p.deleted_at_ref),
    )
    .await?;
    // The walker admits the seed unconditionally; post-filter to exactly the
    // rows the UPDATE clears (a seed outside the cohort must yield itself
    // out, as the cascade's own CTE does).
    let payload = serde_json::Value::from(walked).to_string();
    // dynamic-sql: json_each id-list filter over the walked cohort; single
    // bound JSON parameter, immune to the SQLite variable limit.
    let rows: Vec<(String,)> = sqlx::query_as::<_, (String,)>(
        "SELECT id FROM blocks \
         WHERE id IN (SELECT value FROM json_each(?1)) AND deleted_at = ?2",
    )
    .bind(&payload)
    .bind(p.deleted_at_ref)
    .fetch_all(&mut *conn)
    .await?;
    Ok(rows.into_iter().map(|(id,)| id).collect())
}

/// Capture the descendant cohort that `apply_delete_block_tx` is
/// about to soft-delete. Mirrors the CTE + `deleted_at IS NULL`
/// filter used by the UPDATE so the captured set is exactly the rows
/// that will be touched.
///
/// MUST run BEFORE the UPDATE: `descendants_cte_active!()` filters
/// `deleted_at IS NULL` in the recursive step, so once the UPDATE has
/// stamped the cohort as deleted the CTE no longer matches them and a
/// post-UPDATE call would return an empty list (or worse, the seed only
/// — depending on the recursion order).
///
/// The list ALWAYS includes the seed `block_id` if it's currently
/// active; the seed is the CTE's anchor row and is yielded at depth 0.
/// `dispatch_delete_descendants` re-applies the seed alongside
/// the descendants (idempotent — `apply_delete_block` is a no-op on an
/// already-deleted block) so the helper is the canonical cohort-delete
/// path regardless of whether the `apply_delete_block_via_loro`
/// seed apply reached the engine for any specific op record.
///
/// The captured cohort feeds the
/// `dispatch_delete_descendants` fanout; the SELECT itself is
/// cheap (single CTE walk; ~µs on small subtrees).
pub async fn collect_delete_cohort(
    conn: &mut sqlx::SqliteConnection,
    p: &DeleteBlockPayload,
) -> Result<Vec<String>, AppError> {
    // Depth-UNBOUNDED walk (batched capped CTEs, re-anchored at the
    // depth-100 boundary) so the captured fan-out cohort matches the
    // now-unbounded SQL cascade (`project_delete_block_to_sql`). A capped
    // capture would leave every node past the cap engine-live while SQL
    // tombstones it — wedging the outbound freshness gate.
    let walked = agaric_store::block_descendants::collect_subtree_ids_unbounded(
        &mut *conn,
        p.block_id.as_str(),
        agaric_store::block_descendants::DescendantWalkFilter::Active,
    )
    .await?;
    // The walker admits the seed unconditionally; post-filter to exactly the
    // rows the cascade UPDATE touches (an already-deleted seed must yield
    // itself out, so the capture is idempotent).
    let payload = serde_json::Value::from(walked).to_string();
    // dynamic-sql: json_each id-list filter over the walked cohort; single
    // bound JSON parameter, immune to the SQLite variable limit.
    let rows: Vec<(String,)> = sqlx::query_as::<_, (String,)>(
        "SELECT id FROM blocks \
         WHERE id IN (SELECT value FROM json_each(?1)) AND deleted_at IS NULL",
    )
    .bind(&payload)
    .fetch_all(&mut *conn)
    .await?;
    Ok(rows.into_iter().map(|(id,)| id).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A payload routed with a non-attachment op type is refused, not decoded
    /// and applied as a rename.
    #[tokio::test]
    async fn an_op_type_that_is_not_an_attachment_op_is_refused() {
        let dir = tempfile::TempDir::new().unwrap();
        let pool = agaric_store::test_support::init_pool(&dir.path().join("kernel.db"))
            .await
            .unwrap();
        let rename = agaric_store::op::OpPayload::RenameAttachment(RenameAttachmentPayload {
            attachment_id: agaric_core::ulid::BlockId::test_id("A1"),
            old_filename: "a.png".into(),
            new_filename: "b.png".into(),
        });
        let record = agaric_store::op_log::append_local_op_at(&pool, "dev", rename, 1)
            .await
            .unwrap();
        let state = crate::loro::shared::LoroState::new();
        let mut conn = pool.acquire().await.unwrap();

        let result =
            apply_attachment_op(&mut conn, &state, &record, OpType::CreateBlock, false).await;

        assert!(result.is_err(), "got {result:?}");
    }

    /// An op on a block with writes on record joins them, for the pull that
    /// settles it. A replayed one first ran before there were any.
    #[tokio::test]
    async fn an_op_on_a_block_with_writes_on_record_joins_them_unless_replayed() {
        const BLOCK: &str = "01HZ0000000000000000WAMT01";
        let block_id = || agaric_core::ulid::BlockId::from_trusted(BLOCK);
        let restore = agaric_store::op::OpPayload::RestoreBlock(RestoreBlockPayload {
            block_id: block_id(),
            deleted_at_ref: 7,
        });
        let edit = agaric_store::op::OpPayload::EditBlock(EditBlockPayload {
            block_id: block_id(),
            to_text: "new".into(),
            prev_edit: None,
            prior_text: None,
        });
        let restored = serde_json::json!({ "deleted": null });
        let edited = serde_json::json!({ "text": "new" });
        for (op, deleted_at, mode, joins) in [
            (&restore, Some(7), ApplyMode::Normal, vec![restored]),
            (&restore, Some(7), ApplyMode::ReplayRouted, vec![]),
            (&edit, None, ApplyMode::Normal, vec![edited]),
            (&edit, None, ApplyMode::ReplayRouted, vec![]),
        ] {
            let (pool, _dir) = agaric_store::test_support::test_pool().await;
            agaric_store::test_support::insert_block(&pool, BLOCK, "content", "old", None, None)
                .await;
            sqlx::query("UPDATE blocks SET deleted_at = ? WHERE id = ?")
                .bind(deleted_at)
                .bind(BLOCK)
                .execute(&pool)
                .await
                .unwrap();
            sqlx::query("INSERT INTO sync_deferred_purges (block_id, writes) VALUES (?, '[1]')")
                .bind(BLOCK)
                .execute(&pool)
                .await
                .unwrap();
            let record = agaric_store::op_log::append_local_op_at(&pool, "dev", op.clone(), 9)
                .await
                .unwrap();
            let state = crate::loro::shared::LoroState::new();
            let mut conn = pool.acquire().await.unwrap();

            apply_op_tx_with_mode(&mut conn, &record, None, &state, mode)
                .await
                .unwrap();

            let writes: String = sqlx::query_scalar("SELECT writes FROM sync_deferred_purges")
                .fetch_one(&mut *conn)
                .await
                .unwrap();
            let writes: Vec<serde_json::Value> = serde_json::from_str(&writes).unwrap();
            let joined: Vec<_> = writes[1..].iter().map(|w| w["write"].clone()).collect();
            assert_eq!(joined, joins, "{} with {deleted_at:?}", record.op_type);
        }
    }

    /// Another block waits for its page. A move between two blocks one doc
    /// holds is in that doc, and waits for nothing.
    #[tokio::test]
    async fn a_move_within_one_doc_is_not_recorded_while_another_block_waits() {
        const SPACE: &str = "01HZ0000000000000000SPCXX1";
        const PARENT: &str = "01HZ0000000000000000MVPAR1";
        const MOVED: &str = "01HZ0000000000000000MVBKK1";
        const WAITS: &str = "01HZ0000000000000000MVWAT1";
        let (pool, _dir) = agaric_store::test_support::test_pool().await;
        for id in [SPACE, PARENT, MOVED, WAITS] {
            agaric_store::test_support::insert_block(&pool, id, "content", "", None, None).await;
        }
        for sql in [
            "INSERT INTO spaces (id) SELECT id FROM blocks WHERE id LIKE '%SPCXX1'",
            "UPDATE blocks SET space_id = (SELECT id FROM spaces) WHERE id NOT LIKE '%SPCXX1'",
            "INSERT INTO sync_deferred_purges (block_id) \
             SELECT id FROM blocks WHERE id LIKE '%MVWAT1'",
        ] {
            sqlx::query(sql).execute(&pool).await.unwrap();
        }
        let state = crate::loro::shared::LoroState::new();
        let space = agaric_store::space::SpaceId::from_trusted(SPACE);
        state
            .registry
            .with_engine(&space, "dev", |engine| {
                for id in [PARENT, MOVED] {
                    engine
                        .apply_create_block(id, "content", "", None, 0)
                        .unwrap();
                }
            })
            .unwrap();
        let to = agaric_store::op::OpPayload::MoveBlock(MoveBlockPayload {
            block_id: agaric_core::ulid::BlockId::from_trusted(MOVED),
            new_parent_id: Some(agaric_core::ulid::BlockId::from_trusted(PARENT)),
            new_position: 1,
            new_index: Some(0),
            prior: None,
        });
        let record = agaric_store::op_log::append_local_op_at(&pool, "dev", to, 9)
            .await
            .unwrap();
        let mut conn = pool.acquire().await.unwrap();

        apply_op_tx(&mut conn, &record, None, &state).await.unwrap();

        let parent: Option<String> =
            sqlx::query_scalar("SELECT parent_id FROM blocks WHERE id = ?")
                .bind(MOVED)
                .fetch_one(&mut *conn)
                .await
                .unwrap();
        assert_eq!(parent.as_deref(), Some(PARENT));
        let waiting: Vec<String> = sqlx::query_scalar("SELECT block_id FROM sync_deferred_purges")
            .fetch_all(&mut *conn)
            .await
            .unwrap();
        assert_eq!(waiting, [WAITS]);
    }

    /// A pull cut off after the doc of the space a page moved to files its
    /// blocks there while they are still in the old doc: a delete then marks
    /// what is under its block in the old one too.
    #[tokio::test]
    async fn a_delete_marks_its_descendants_in_the_doc_that_holds_them() {
        const FILED_UNDER: &str = "01HZ0000000000000000SPCNEW";
        const OLD_SPACE: &str = "01HZ0000000000000000SPCXXD";
        const PARENT: &str = "01HZ0000000000000000DEPAR1";
        const CHILD: &str = "01HZ0000000000000000DECHD1";
        let (pool, _dir) = agaric_store::test_support::test_pool().await;
        for (id, parent) in [(FILED_UNDER, None), (PARENT, None), (CHILD, Some(PARENT))] {
            agaric_store::test_support::insert_block(&pool, id, "content", "", parent, None).await;
        }
        sqlx::query("INSERT INTO spaces (id) VALUES (?)")
            .bind(FILED_UNDER)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("UPDATE blocks SET space_id = ? WHERE id IN (?, ?)")
            .bind(FILED_UNDER)
            .bind(PARENT)
            .bind(CHILD)
            .execute(&pool)
            .await
            .unwrap();
        let state = crate::loro::shared::LoroState::new();
        let old_doc = agaric_store::space::SpaceId::from_trusted(OLD_SPACE);
        {
            let mut guard = state.registry.for_space(&old_doc, "dev").unwrap();
            let engine = guard.engine_mut();
            engine
                .apply_create_block(PARENT, "content", "", None, 0)
                .unwrap();
            engine
                .apply_create_block(CHILD, "content", "", Some(PARENT), 0)
                .unwrap();
        }
        let delete = agaric_store::op::OpPayload::DeleteBlock(DeleteBlockPayload {
            block_id: agaric_core::ulid::BlockId::from_trusted(PARENT),
        });
        let record = agaric_store::op_log::append_local_op_at(&pool, "dev", delete, 9)
            .await
            .unwrap();
        let mut conn = pool.acquire().await.unwrap();

        apply_op_tx(&mut conn, &record, None, &state).await.unwrap();

        let mut guard = state.registry.for_space(&old_doc, "dev").unwrap();
        let marked = guard.engine_mut().read_deleted_at(CHILD).unwrap();
        assert_eq!(marked.as_deref(), Some("9"));
    }

    /// The user moves a page between the two halves of a pull that was cut off,
    /// while the doc another device took it from still has it. Of the two
    /// copies the older goes first: what this device wrote on it is recorded,
    /// and the block only it has comes along. A page dragged out from under it
    /// since stays where it is, and gets what is under its older copy.
    #[tokio::test]
    async fn a_page_two_docs_hold_moves_on_with_what_only_the_older_copy_has() {
        use agaric_store::space::SpaceId;
        const OLD: &str = "01HZ0000000000000000SPCXX1";
        const NEWER: &str = "01HZ0000000000000000SPCXX2";
        const TO: &str = "01HZ0000000000000000SPCXX3";
        const PAGE: &str = "01HZ0000000000000000STPAGE";
        const ADDED: &str = "01HZ0000000000000000STADD1";
        const OUT: &str = "01HZ0000000000000000STXXT1";
        const UNDER_OUT: &str = "01HZ0000000000000000STXXT2";
        let space = SpaceId::from_trusted;
        let (pool, _dir) = agaric_store::test_support::test_pool().await;
        for id in [OLD, NEWER, TO] {
            agaric_store::test_support::insert_block(&pool, id, "page", id, None, None).await;
            sqlx::query("INSERT INTO spaces (id) VALUES (?)")
                .bind(id)
                .execute(&pool)
                .await
                .unwrap();
        }
        for (id, kind, page, space) in [
            (PAGE, "page", PAGE, NEWER),
            (ADDED, "content", PAGE, NEWER),
            (OUT, "page", OUT, OLD),
            (UNDER_OUT, "content", OUT, OLD),
        ] {
            let parent = (id != page).then_some(page);
            agaric_store::test_support::insert_block(&pool, id, kind, "Plan", parent, None).await;
            sqlx::query("UPDATE blocks SET page_id = ?, space_id = ? WHERE id = ?")
                .bind(page)
                .bind(space)
                .bind(id)
                .execute(&pool)
                .await
                .unwrap();
        }

        // Another device made the page in OLD and moved it to NEWER at 20,
        // before it had what this one wrote.
        let other = crate::loro::registry::LoroEngineRegistry::new();
        let state = crate::loro::shared::LoroState::new();
        for from in [OLD, NEWER] {
            let made = other
                .with_engine(&space(from), "other", |engine| {
                    engine
                        .apply_create_block(PAGE, "page", "Plan", None, 0)
                        .unwrap();
                    engine.export_snapshot().unwrap()
                })
                .unwrap();
            state
                .registry
                .with_engine(&space(from), "dev", |engine| {
                    engine.import_with_changed_blocks(&made).unwrap();
                })
                .unwrap();
        }
        let saw = other.loro_vv(&space(OLD)).unwrap();
        state
            .registry
            .with_engine(&space(NEWER), "dev", |engine| {
                for (id, parent) in [(OUT, PAGE), (UNDER_OUT, OUT)] {
                    engine
                        .apply_create_block(id, "content", "Plan", Some(parent), 0)
                        .unwrap();
                }
                engine.stamp_moved_at(PAGE, 20).unwrap();
                engine
                    .note_what_the_move_saw(PAGE, [(OLD.to_owned(), saw)].into())
                    .unwrap();
            })
            .unwrap();
        state
            .registry
            .with_engine(&space(OLD), "dev", |engine| {
                engine
                    .apply_edit_via_diff_splice(PAGE, "Plan of mine")
                    .unwrap();
                engine
                    .apply_create_block(ADDED, "content", "Plan", Some(PAGE), 0)
                    .unwrap();
                engine
                    .apply_create_block(OUT, "page", "Plan", None, 0)
                    .unwrap();
                engine.stamp_moved_at(OUT, 30).unwrap();
            })
            .unwrap();
        let to = agaric_store::op::OpPayload::SetProperty(SetPropertyPayload::with_value(
            agaric_core::ulid::BlockId::from_trusted(PAGE),
            "space".into(),
            agaric_store::op::PropertyValueFields {
                value_ref: Some(TO.into()),
                ..Default::default()
            },
        ));
        let record = agaric_store::op_log::append_local_op_at(&pool, "dev", to, 90)
            .await
            .unwrap();
        let mut conn = pool.acquire().await.unwrap();

        apply_op_tx_with_mode(&mut conn, &record, None, &state, ApplyMode::ReplayRouted)
            .await
            .unwrap();

        for (id, held) in [(PAGE, TO), (ADDED, TO), (OUT, OLD), (UNDER_OUT, OLD)] {
            assert_eq!(state.registry.spaces_containing(id), [space(held)], "{id}");
        }
        let mut left = state.registry.docs_left_by(PAGE);
        left.sort_unstable();
        assert_eq!(left, [(space(OLD), 90), (space(NEWER), 90)]);
        assert_eq!(state.registry.docs_left_by(OUT), [(space(NEWER), 30)]);
        let recorded: Vec<(String, String, String)> = sqlx::query_as(
            "SELECT block_id, value ->> 'space_id', value ->> '$.write.text' \
             FROM sync_deferred_purges, json_each(writes)",
        )
        .fetch_all(&mut *conn)
        .await
        .unwrap();
        let mine = (PAGE.into(), OLD.into(), "Plan of mine".into());
        assert_eq!(recorded, [mine]);
    }
}
