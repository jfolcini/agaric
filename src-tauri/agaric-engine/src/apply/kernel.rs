//! The per-op apply kernel.
//!
//! The single collapsed apply-projection entry point (`apply_op_projected`),
//! the core per-op apply transaction (`apply_op_tx`), the apply cursor
//! advance, the per-chunk import accumulator, and the `ApplyEffects` cascade
//! descriptor. The REMOTE wrapper `apply_op` lives in `materializer::handlers`,
//! with the observability timer.

use super::*;
use crate::loro::doc_key::DocKey;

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
/// applied drains it to reproject each touched `(document, parent)` group ONCE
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
/// document-qualified because the `None` (top-level) key would otherwise
/// collide across documents, as in [`ChunkAccumulator`].
type ReplayDirtySet =
    std::sync::Arc<std::sync::Mutex<std::collections::HashSet<(DocKey, Option<String>)>>>;

#[derive(Debug, Clone, Default)]
pub struct ReplayDirtyParents(ReplayDirtySet);

impl ReplayDirtyParents {
    /// Construct an empty sink.
    pub fn new() -> Self {
        Self::default()
    }

    /// Record a `(document, parent)` sibling group touched while replaying.
    /// Idempotent: the `HashSet` dedupes repeated touches of the same group.
    pub fn record(&self, doc_key: DocKey, parent: Option<&str>) {
        self.0
            .lock()
            .expect("ReplayDirtyParents mutex poisoned")
            .insert((doc_key, parent.map(str::to_string)));
    }

    /// Take the dirty-parent set, leaving it empty. Returned in arbitrary
    /// order; the reproject is order-independent.
    pub fn drain(&self) -> Vec<(DocKey, Option<String>)> {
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
    /// `(document, parent)` group into the sink for one end-of-replay pass.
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
///    records its `(document, parent)` group, and the flush re-ranks each group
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
    /// The sibling groups to re-rank, keyed `(document, parent)`. The space is
    /// part of the key because a transaction may create top-level blocks
    /// (`None` parent) in two spaces.
    reproject_groups: std::collections::HashSet<(DocKey, Option<String>)>,
    /// Distinct pages whose `pages_cache` counts are recomputed at flush.
    affected_pages: std::collections::HashSet<String>,
}

impl ChunkAccumulator {
    /// Record a sibling group a create just added a block to.
    pub fn record_reproject(&mut self, doc_key: DocKey, parent: Option<String>) {
        self.reproject_groups.insert((doc_key, parent));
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
        for (doc_key, parent) in &self.reproject_groups {
            let ordered = registry.children_ordered_block_ids(doc_key, parent.as_deref())?;
            crate::loro::projection::reproject_dense_positions(conn, &ordered).await?;
        }
        if !self.affected_pages.is_empty() {
            let pages: Vec<String> = self.affected_pages.into_iter().collect();
            recompute_pages_cache_counts_for_pages(conn, &pages).await?;
        }
        Ok(())
    }
}

/// The blocks an op reached besides the one it names, for the repairs that run
/// once it is committed.
#[derive(Debug, Default)]
pub struct ApplyEffects {
    /// What a `RestoreBlock` brought back: the block, what is below it, and
    /// the blocks above it.
    pub restored_cohort: Vec<String>,
    /// What a `DeleteBlock` put in the Trash: the block and what is below it.
    pub deleted_cohort: Vec<String>,
    /// What a `MoveBlock` put in the Trash or brought back, for the place it
    /// moved it to. The dispatch table enqueues no search task for a move.
    pub move_fts_cohort: Vec<String>,
    /// The live blocks left behind whose `((ref))` or `[[link]]` named a block a
    /// `PurgeBlock` took. A `((ULID))` indexes its target's first line, so their
    /// `fts_blocks` rows are re-stripped once the purge commits.
    pub purge_fts_referrers: Vec<String>,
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
) -> Result<(), AppError> {
    if op_type == OpType::AddPageAlias {
        let p: AddPageAliasPayload = serde_json::from_str(&record.payload)?;
        apply_add_page_alias_via_loro(conn, state, &record.device_id, &p).await
    } else {
        let p: RemovePageAliasPayload = serde_json::from_str(&record.payload)?;
        apply_remove_page_alias_via_loro(conn, state, &record.device_id, &p).await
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
) -> Result<(), AppError> {
    let device_id = &record.device_id;
    match op_type {
        OpType::AddAttachment => {
            let p: AddAttachmentPayload = serde_json::from_str(&record.payload)?;
            apply_add_attachment_via_loro(conn, state, device_id, &p, record.created_at).await
        }
        OpType::DeleteAttachment => {
            let p: DeleteAttachmentPayload = serde_json::from_str(&record.payload)?;
            apply_delete_attachment_via_loro(conn, state, device_id, &p, record.created_at).await
        }
        OpType::RenameAttachment => {
            let p: RenameAttachmentPayload = serde_json::from_str(&record.payload)?;
            apply_rename_attachment_via_loro(conn, state, device_id, &p).await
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
) -> Result<(), AppError> {
    let device_id = &record.device_id;
    if op_type == OpType::AddTag {
        let p: AddTagPayload = serde_json::from_str(&record.payload)?;
        apply_add_tag_via_loro(conn, state, device_id, &p).await
    } else {
        let p: RemoveTagPayload = serde_json::from_str(&record.payload)?;
        apply_remove_tag_via_loro(conn, state, device_id, &p).await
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
                apply_purge_block_via_loro(conn, state, &record.device_id, &p).await?;
        }
        OpType::MoveBlock => {
            pre_state = apply_move_block_op(conn, state, record, &mode, &mut effects).await?;
        }
        OpType::AddTag | OpType::RemoveTag => {
            apply_tag_op(conn, state, record, op_type).await?;
        }
        OpType::SetProperty => {
            let p: SetPropertyPayload = serde_json::from_str(&record.payload)?;
            let replayed_at = replay.then_some(record.created_at);
            apply_set_property_via_loro(conn, state, &record.device_id, &p, replayed_at).await?;
        }
        OpType::DeleteProperty => {
            let p: DeletePropertyPayload = serde_json::from_str(&record.payload)?;
            apply_delete_property_via_loro(conn, state, &record.device_id, &p).await?;
        }
        OpType::AddAttachment | OpType::DeleteAttachment | OpType::RenameAttachment => {
            apply_attachment_op(conn, state, record, op_type).await?;
        }
        OpType::AddPageAlias | OpType::RemovePageAlias => {
            apply_page_alias_op(conn, state, record, op_type).await?;
        }
        OpType::SetPropertyDef
        | OpType::RenamePropertyKey
        | OpType::RewriteProperties
        | OpType::RenamePropertyOption => {
            apply_property_def_op(conn, state, record, op_type).await?;
        }
    }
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
    let p: CreateBlockPayload = serde_json::from_str(&record.payload)?;
    let pre_state = PreOpState::Create {
        block_id: p.block_id.as_str().to_owned(),
        parent_id: p.parent_id.as_ref().map(|id| id.as_str().to_owned()),
        block_type: p.block_type.clone(),
        content: p.content.clone(),
    };
    apply_create_block_via_loro(
        conn,
        state,
        &record.device_id,
        &p,
        record.created_at,
        chunk,
        mode.replay_dirty(),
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

async fn apply_delete_block_op(
    conn: &mut sqlx::SqliteConnection,
    state: &crate::loro::shared::LoroState,
    record: &OpRecord,
    replay: bool,
    effects: &mut ApplyEffects,
) -> Result<PreOpState, AppError> {
    let p: DeleteBlockPayload = serde_json::from_str(&record.payload)?;
    let (device_id, now) = (&record.device_id, record.created_at);
    effects.deleted_cohort =
        apply_delete_block_via_loro(conn, state, device_id, &p, now, replay).await?;
    Ok(PreOpState::Deferred)
}

async fn apply_restore_block_op(
    conn: &mut sqlx::SqliteConnection,
    state: &crate::loro::shared::LoroState,
    record: &OpRecord,
    replay: bool,
    effects: &mut ApplyEffects,
) -> Result<PreOpState, AppError> {
    let p: RestoreBlockPayload = serde_json::from_str(&record.payload)?;
    let restored = apply_restore_block_via_loro(conn, state, &record.device_id, &p, replay).await?;
    crate::materializer::seed_restored_cohort_repairs_tx(conn, &restored).await?;
    effects.restored_cohort = restored;
    Ok(PreOpState::Deferred)
}

/// `MoveBlock`: the reads either side of the projection are the whole point of
/// this arm: the owning page and parent BEFORE and the subject's
/// `deleted_at` on both sides, which tell a move into the Trash or out of it.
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
    effects.move_fts_cohort =
        apply_move_block_via_loro(conn, state, &record.device_id, &p, mode.replay_dirty()).await?;

    Ok(pre_state)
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

        let result = apply_attachment_op(&mut conn, &state, &record, OpType::CreateBlock).await;

        assert!(result.is_err(), "got {result:?}");
    }
}
