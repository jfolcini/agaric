//! The engine reprojection: rebuild the SQL primary state from the per-space
//! Loro snapshots in `loro_doc_state`.

use sqlx::SqlitePool;

use crate::db::now_ms;

/// #2920: `app_settings` key marking that the engine-first reprojection
/// ([`reproject_blocks_from_engine`]) skipped at least one space or block and is
/// therefore INCOMPLETE. Written whenever a reprojection commits with skips (or
/// every snapshot failed to decode), cleared ONLY by a fully-clean reprojection.
///
/// The boot path ([`crate::db::pool::init_pools`]) re-attempts reprojection
/// whenever this marker is present — even though the `blocks` table is present
/// again on a later boot, which makes the `blocks_recovered` gate this-boot-only
/// and would otherwise never re-fire. Without this marker a partial engine
/// recovery is silently, permanently lost (remote-authored content invisible in
/// SQL). Mirrors the [`DERIVED_RECOVERY_PENDING_KEY`] philosophy: retries on
/// every boot until the reprojection lands fully. A block that fails
/// DETERMINISTICALLY (e.g. an unrecognised `block_type` the local CHECK rejects)
/// keeps the marker armed until a re-sync or an upgrade makes it projectable —
/// one extra (idempotent) reprojection per boot, which is the correct trade for
/// never silently dropping the recovery.
pub(crate) const ENGINE_REPROJECT_PENDING_KEY: &str = "recovery.engine_reproject_pending";

/// #2920: set (`pending = true`) or clear (`pending = false`) the
/// [`ENGINE_REPROJECT_PENDING_KEY`] retry marker. Generic over the executor so
/// the caller can write it atomically inside the reprojection transaction
/// (`&mut *tx`) or standalone against the pool. `app_settings` (migration 0053)
/// always exists here — this only runs after migrations.
pub(super) async fn set_engine_reproject_pending<'e, E>(
    exec: E,
    pending: bool,
) -> Result<(), agaric_core::error::AppError>
where
    E: sqlx::Executor<'e, Database = sqlx::Sqlite>,
{
    if pending {
        sqlx::query(
            "INSERT OR REPLACE INTO app_settings (key, value, updated_at) VALUES (?, '1', ?)",
        )
        .bind(ENGINE_REPROJECT_PENDING_KEY)
        .bind(now_ms())
        .execute(exec)
        .await?;
    } else {
        sqlx::query("DELETE FROM app_settings WHERE key = ?")
            .bind(ENGINE_REPROJECT_PENDING_KEY)
            .execute(exec)
            .await?;
    }
    Ok(())
}

/// #2920: is an engine-first reprojection retry pending from a prior boot that
/// skipped some spaces/blocks? Gates the boot re-attempt of
/// [`reproject_blocks_from_engine`] independently of the this-boot-only
/// `blocks_recovered` signal. Guards on `app_settings` existence so an
/// ancient/odd schema returns `false` rather than erroring the boot.
pub(crate) async fn engine_reproject_pending(
    pool: &SqlitePool,
) -> Result<bool, agaric_core::error::AppError> {
    let table_exists: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'app_settings'",
    )
    .fetch_one(pool)
    .await?;
    if table_exists == 0 {
        return Ok(false);
    }
    let pending: i64 =
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM app_settings WHERE key = ?")
            .bind(ENGINE_REPROJECT_PENDING_KEY)
            .fetch_one(pool)
            .await?;
    Ok(pending > 0)
}

/// #2504: count the per-space Loro engine snapshots persisted in
/// `loro_doc_state`. Returns `0` when the table is absent (an ancient pre-0052
/// database) or empty.
///
/// This is the signal the op-log rebuild ([`recover_blocks_from_op_log`]) uses
/// to decide whether it is about to silently drop remote-authored content. The
/// op_log holds a foreign device's ops only as audit records
/// (`is_replicated = 1`) that the replay skips, so a full-log replay
/// reconstructs **only** locally-authored blocks. A
/// non-empty `loro_doc_state` means the device has synced: the engine holds the
/// complete convergent state — including every remote-authored block, property,
/// and tag — that this rebuild cannot see. The count is emitted as a loud log so
/// the disaster is not silent (issue #2504; the engine-first reprojection that
/// would actually recover that content is a separate rework — see #2503).
pub(super) async fn persisted_engine_snapshot_count(
    executor: &mut sqlx::SqliteConnection,
) -> Result<i64, agaric_core::error::AppError> {
    let table_exists: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'loro_doc_state'",
    )
    .fetch_one(&mut *executor)
    .await?;
    let table_exists = table_exists > 0;

    if !table_exists {
        return Ok(0);
    }

    // Only rows carrying an actual snapshot blob represent recoverable engine
    // state; a NULL/empty snapshot column holds no droppable content.
    let count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM loro_doc_state \
         WHERE snapshot IS NOT NULL AND LENGTH(snapshot) > 0",
    )
    .fetch_one(&mut *executor)
    .await?;

    Ok(count)
}

/// [`reproject_blocks_from_engine`]'s snapshot load: every space that carries a
/// real (non-empty) engine snapshot. Empty when `loro_doc_state` is absent.
pub(super) async fn load_engine_snapshots(
    pool: &SqlitePool,
) -> Result<Vec<(String, Vec<u8>)>, agaric_core::error::AppError> {
    // `loro_doc_state` may be absent on an ancient pre-0052 database.
    let table_exists: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'loro_doc_state'",
    )
    .fetch_one(pool)
    .await?;
    if table_exists == 0 {
        return Ok(Vec::new());
    }

    // Every space that carries a real (non-empty) engine snapshot. A NULL/empty
    // snapshot column holds no recoverable state.
    let snapshots: Vec<(String, Vec<u8>)> = sqlx::query_as(
        "SELECT space_id, snapshot FROM loro_doc_state \
         WHERE snapshot IS NOT NULL AND LENGTH(snapshot) > 0 \
         ORDER BY space_id",
    )
    .fetch_all(pool)
    .await?;
    Ok(snapshots)
}

/// One block's engine-side derived state as [`reproject_space_from_engine`]
/// reads it: typed properties, tag ids, the soft-delete stamp, the page
/// aliases and the attachment entries (each `None` for a block that never
/// held one).
type EngineBlockState = (
    Vec<(String, agaric_engine::loro::engine::PropertyValue)>,
    Vec<String>,
    Option<String>,
    Option<Vec<String>>,
    Option<Vec<agaric_engine::loro::engine::EngineAttachment>>,
);

/// [`reproject_space_from_engine`]'s core read.
fn read_engine_core_rows(
    engine: &agaric_engine::loro::engine::LoroEngine,
    space_id_str: &str,
    block_ids: &[agaric_core::ulid::BlockId],
    skipped: &mut [bool],
) -> Vec<Option<agaric_engine::loro::engine::BlockSnapshot>> {
    let n = block_ids.len();
    // Engine core read: fast O(N) bulk path, with a per-block fallback
    // (#2920). If the bulk read fails because ONE block's engine metadata is
    // corrupt, re-read block-by-block so only the bad block(s) are skipped
    // instead of aborting the entire space.
    let id_refs: Vec<&str> = block_ids
        .iter()
        .map(agaric_core::ulid::BlockId::as_str)
        .collect();
    match engine.read_blocks_bulk(&id_refs) {
        Ok(core) => core,
        Err(e) => {
            tracing::warn!(
                space_id = %space_id_str,
                error = %e,
                "recovery (#2920): bulk engine core-read failed; falling back to per-block \
                 reads to isolate the corrupt block(s)"
            );
            let mut v = Vec::with_capacity(n);
            for (i, block_id) in block_ids.iter().enumerate() {
                match engine.read_block(block_id.as_str()) {
                    Ok(snap) => v.push(snap),
                    Err(e) => {
                        tracing::error!(
                            space_id = %space_id_str,
                            block_id = %block_id.as_str(),
                            error = %e,
                            "recovery (#2920): engine core-read failed for block; skipping it \
                             (remote content for this block missing until re-sync)"
                        );
                        skipped[i] = true;
                        v.push(None);
                    }
                }
            }
            v
        }
    }
}

/// [`reproject_space_from_engine`]'s per-block derived reads (properties /
/// tags / deleted_at / page aliases / attachments), each non-fatal (#2920). Aligned with `block_ids` by
/// index; a skipped block holds `None`.
fn read_engine_block_states(
    engine: &agaric_engine::loro::engine::LoroEngine,
    space_id_str: &str,
    block_ids: &[agaric_core::ulid::BlockId],
    skipped: &mut [bool],
) -> Vec<Option<EngineBlockState>> {
    let n = block_ids.len();
    let mut states = Vec::with_capacity(n);
    for (i, block_id) in block_ids.iter().enumerate() {
        if skipped[i] {
            states.push(None);
            continue;
        }
        let props = match engine.read_all_properties_typed(block_id.as_str()) {
            Ok(p) => p,
            Err(e) => {
                tracing::error!(
                    space_id = %space_id_str, block_id = %block_id.as_str(), error = %e,
                    "recovery (#2920): engine property-read failed for block; skipping it"
                );
                skipped[i] = true;
                states.push(None);
                continue;
            }
        };
        let tags = match engine.read_tags(block_id.as_str()) {
            Ok(t) => t,
            Err(e) => {
                tracing::error!(
                    space_id = %space_id_str, block_id = %block_id.as_str(), error = %e,
                    "recovery (#2920): engine tag-read failed for block; skipping it"
                );
                skipped[i] = true;
                states.push(None);
                continue;
            }
        };
        let deleted_at = match engine.read_deleted_at(block_id.as_str()) {
            Ok(d) => d,
            Err(e) => {
                tracing::error!(
                    space_id = %space_id_str, block_id = %block_id.as_str(), error = %e,
                    "recovery (#2920): engine deleted_at-read failed for block; skipping it"
                );
                skipped[i] = true;
                states.push(None);
                continue;
            }
        };
        let aliases = match engine.read_page_aliases(block_id.as_str()) {
            Ok(a) => a,
            Err(e) => {
                tracing::error!(
                    space_id = %space_id_str, block_id = %block_id.as_str(), error = %e,
                    "recovery (#2920): engine page-alias read failed for block; skipping it"
                );
                skipped[i] = true;
                states.push(None);
                continue;
            }
        };
        let attachments = match engine.read_attachments(block_id.as_str()) {
            Ok(a) => a,
            Err(e) => {
                tracing::error!(
                    space_id = %space_id_str, block_id = %block_id.as_str(), error = %e,
                    "recovery (#2920): engine attachment read failed for block; skipping it"
                );
                skipped[i] = true;
                states.push(None);
                continue;
            }
        };
        states.push(Some((props, tags, deleted_at, aliases, attachments)));
    }
    states
}

/// [`reproject_space_from_engine`]'s Pass A.
async fn project_engine_core_rows(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    space_id: &agaric_store::space::SpaceId,
    block_ids: &[agaric_core::ulid::BlockId],
    core: &[Option<agaric_engine::loro::engine::BlockSnapshot>],
    skipped: &mut [bool],
) -> Result<(), agaric_core::error::AppError> {
    use agaric_engine::loro::projection::project_block_full_to_sql;
    // #2920: `tx.begin()` on the shared transaction opens a nested SAVEPOINT so a
    // per-block projection failure rolls back only that block, not the whole
    // recovery. Requires the `Acquire` trait in scope.
    use sqlx::Acquire;

    // Pass A — core columns + properties. FIRST upsert EVERY (non-skipped)
    // block's core row (incl. tag blocks) so all `blocks` rows a later
    // `block_tags.tag_id` FK references exist before Pass B/C. Each block
    // runs under its OWN savepoint (#2920): a failing INSERT (e.g. an
    // unrecognised `block_type` the local schema's CHECK rejects) rolls back
    // only that block and flags it skipped, leaving the shared tx intact so
    // the remaining blocks and spaces still commit.
    for (i, (block_id, snapshot)) in block_ids.iter().zip(core).enumerate() {
        if skipped[i] {
            continue;
        }
        let mut sp = tx.begin().await?;
        match project_block_full_to_sql(&mut sp, space_id, block_id, snapshot.as_ref()).await {
            Ok(()) => {
                sp.commit().await?;
            }
            Err(e) => {
                sp.rollback().await?;
                tracing::error!(
                    space_id = %space_id.as_str(),
                    block_id = %block_id.as_str(),
                    error = %e,
                    "recovery (#2920): SQL core-projection failed for block; skipping it and \
                     continuing (other blocks and spaces still commit)"
                );
                skipped[i] = true;
            }
        }
    }
    Ok(())
}

/// [`reproject_space_from_engine`]'s Pass B/C/D.
async fn project_engine_derived_rows(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    space_id_str: &str,
    block_ids: &[agaric_core::ulid::BlockId],
    states: &[Option<EngineBlockState>],
    value_types: &std::collections::HashMap<String, String>,
    skipped: &mut [bool],
) -> Result<(), agaric_core::error::AppError> {
    use agaric_engine::loro::projection::{
        reproject_attachments_from_engine, reproject_block_deleted_at_from_engine,
        reproject_block_properties_from_engine, reproject_block_tags_from_engine,
        reproject_page_aliases_from_engine,
    };
    use sqlx::Acquire;

    // Pass B/C/D — properties, then tags, page aliases and attachments (FK-ordered after
    // every Pass A core row exists), then soft-delete state. Grouped per block under one
    // savepoint (#2920): all Pass A rows are already present, so the
    // intra-block grouping preserves the cross-block FK ordering while still
    // isolating a per-block failure.
    for (i, block_id) in block_ids.iter().enumerate() {
        if skipped[i] {
            continue;
        }
        let Some((props, tags, deleted_at, aliases, attachments)) = states[i].as_ref() else {
            continue;
        };
        let mut sp = tx.begin().await?;
        let res = async {
            reproject_block_properties_from_engine(&mut sp, block_id, props, value_types).await?;
            reproject_block_tags_from_engine(&mut sp, block_id, tags).await?;
            if let Some(aliases) = aliases {
                reproject_page_aliases_from_engine(&mut sp, block_id.as_str(), aliases).await?;
            }
            if let Some(attachments) = attachments {
                reproject_attachments_from_engine(&mut sp, block_id.as_str(), attachments).await?;
            }
            reproject_block_deleted_at_from_engine(&mut sp, block_id, deleted_at.as_deref())
                .await?;
            Ok::<(), agaric_core::error::AppError>(())
        }
        .await;
        match res {
            Ok(()) => {
                sp.commit().await?;
            }
            Err(e) => {
                sp.rollback().await?;
                tracing::error!(
                    space_id = %space_id_str,
                    block_id = %block_id.as_str(),
                    error = %e,
                    "recovery (#2920): SQL derived-projection failed for block; skipping it \
                     and continuing"
                );
                skipped[i] = true;
            }
        }
    }
    Ok(())
}

/// [`reproject_blocks_from_engine`]'s per-space pass: load the persisted
/// snapshot into a throwaway engine and project every live block. `None` when
/// the snapshot failed to decode (the space is skipped); otherwise
/// `(blocks, skipped, engine)` for the space, the engine kept for the ref and
/// tag passes.
async fn reproject_space_from_engine(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    space_id_str: &str,
    bytes: &[u8],
) -> Result<
    Option<(usize, usize, agaric_engine::loro::engine::LoroEngine)>,
    agaric_core::error::AppError,
> {
    // Build a throwaway engine and load this space's persisted snapshot. A
    // decode failure is non-fatal: skip this space (its local content still
    // stands from the op-log pass) and keep rebuilding the rest.
    let mut engine = agaric_engine::loro::engine::LoroEngine::new();
    if let Err(e) = engine.import(bytes) {
        tracing::error!(
            space_id = %space_id_str,
            error = %e,
            "recovery (#2504): failed to load persisted Loro snapshot — remote-authored \
             content for this space cannot be reprojected and will be missing until re-sync"
        );
        return Ok(None);
    }
    if !project_engine_property_defs(tx, space_id_str, &engine).await? {
        return Ok(None);
    }
    // The space's definitions, the doc's just projected, type its string values
    // (#5841), as on the live inbound-sync path; loaded once per space.
    let value_types = agaric_engine::block_ops::load_value_types(tx, space_id_str).await?;

    let space_id = agaric_store::space::SpaceId::from_trusted(space_id_str);
    // Full live tree, parent-before-child (soft-deleted nodes are included,
    // so Pass C can re-stamp their tombstones). Hard-purged blocks are gone
    // from the engine index already, so there is nothing to sweep here.
    let block_ids = engine.live_blocks_preorder();
    if block_ids.is_empty() {
        return Ok(Some((0, 0, engine)));
    }
    let n = block_ids.len();
    // Per-block skip flags for THIS space. A block flagged here is excluded
    // from every later pass, so a failure in one pass can't cascade into a
    // hard error in the next (e.g. a tag edge onto a block whose core row
    // never landed).
    let mut skipped = vec![false; n];
    let core = read_engine_core_rows(&engine, space_id_str, &block_ids, &mut skipped);
    let states = read_engine_block_states(&engine, space_id_str, &block_ids, &mut skipped);
    project_engine_core_rows(tx, &space_id, &block_ids, &core, &mut skipped).await?;
    project_engine_derived_rows(
        tx,
        space_id_str,
        &block_ids,
        &states,
        &value_types,
        &mut skipped,
    )
    .await?;
    let space_skipped = skipped.iter().filter(|&&s| s).count();
    Ok(Some((n, space_skipped, engine)))
}

/// [`reproject_space_from_engine`]'s definitions pass (#5841): upsert every
/// definition the doc holds. A row the doc lacks is kept: the boot backfill
/// gives it its op. `false` when the doc's definitions do not read, which skips
/// the space as an undecodable snapshot does.
async fn project_engine_property_defs(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    space_id_str: &str,
    engine: &agaric_engine::loro::engine::LoroEngine,
) -> Result<bool, agaric_core::error::AppError> {
    let defs = match engine.read_property_defs() {
        Ok(defs) => defs,
        Err(e) => {
            tracing::error!(
                space_id = %space_id_str,
                error = %e,
                "recovery (#5841): the space's property definitions do not read; skipping it"
            );
            return Ok(false);
        }
    };
    for (key, def) in &defs {
        agaric_engine::loro::projection::project_property_def_to_sql(
            tx,
            space_id_str,
            key,
            Some(def),
        )
        .await?;
    }
    Ok(true)
}

/// [`reproject_blocks_from_engine`]'s ref pass (#6236): it projects the spaces
/// in id order, so the FK guard dropped each ref into a space projected after
/// the holder's, and every block has its row now. `false` when a space's
/// holders do not read, which leaves its refs dropped and the rebuild
/// incomplete, as a block whose properties do not read does (#2920): recovery
/// runs at pool init, and a `?` here would fail every boot on one bad map. No
/// engine write makes a map that does not read, so that arm has no test.
async fn project_engine_dropped_refs(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    engines: &std::collections::HashMap<&str, agaric_engine::loro::engine::LoroEngine>,
) -> Result<bool, agaric_core::error::AppError> {
    let unread = std::cell::Cell::new(false);
    agaric_engine::loro::projection::project_dropped_refs(tx, |space, key| {
        let Some(engine) = engines.get(space) else {
            return Ok(Vec::new());
        };
        Ok(engine.read_property_holders(key).unwrap_or_else(|e| {
            tracing::error!(
                space_id = %space,
                error = %e,
                "recovery (#6236): the space's property holders do not read; its dropped refs \
                 stay dropped"
            );
            unread.set(true);
            Vec::new()
        }))
    })
    .await?;
    Ok(!unread.get())
}

/// [`reproject_blocks_from_engine`]'s tag pass (#6236), beside its ref pass
/// [`project_engine_dropped_refs`]: the spaces project in id order, so the FK
/// guard dropped each tag into a space projected after the holder's. `false`
/// when a space's tag maps do not read, which leaves its tags dropped and the
/// rebuild incomplete rather than failing every boot. No engine write makes a
/// tag map that does not read, so that arm has no test.
async fn project_engine_dropped_tags(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    engines: &std::collections::HashMap<&str, agaric_engine::loro::engine::LoroEngine>,
) -> Result<bool, agaric_core::error::AppError> {
    let mut read = true;
    let mut edges = Vec::new();
    for (space_id, engine) in engines {
        match engine.read_tag_edges() {
            Ok(space_edges) => edges.extend(space_edges),
            Err(e) => {
                tracing::error!(
                    space_id = %space_id,
                    error = %e,
                    "recovery (#6236): the space's tag maps do not read; its dropped tags stay \
                     dropped"
                );
                read = false;
            }
        }
    }
    agaric_engine::loro::projection::project_dropped_tags(tx, &edges).await?;
    Ok(read)
}

/// [`reproject_blocks_from_engine`]'s post-commit rebuild of the
/// visibility-critical derived caches.
async fn rebuild_caches_after_engine_reproject(pool: &SqlitePool) {
    // #2504: the passes above restore the PRIMARY state (blocks / properties /
    // tags / deleted_at) for the remote-authored content, but NOT the derived
    // caches the live inbound-sync path rebuilds via its post-projection fan-out
    // (`Materializer::enqueue_inbound_sync_rebuilds`). That fan-out is
    // unreachable here — this runs inside `init_pools`, BEFORE the materializer
    // exists. Without it the freshly-restored remote blocks land with NULL
    // `page_id` (invisible to every `WHERE page_id = ?` page-scoped read), no
    // `fts_blocks` row (unsearchable), and no inherited-tag rows (missing from
    // tag-filtered reads) — recovered-but-invisible until an unrelated full
    // cache rebuild happens to run.
    //
    // Nothing later in boot covers that: the vault-wide `RebuildPageIds`
    // backstop (`page_ids_backstop_job`) first runs about a minute after
    // boot, and the boot gating (`boot_cache_gating`) rebuilds FTS only when
    // `fts_blocks` is empty or the strip's current version is not recorded
    // (a stale-but-non-empty index after a partial corruption is neither) and
    // never rebuilds tag-inheritance unconditionally. So we cannot rely on either to cover the reprojected
    // content. Rebuild the visibility-critical derived caches synchronously
    // and deterministically here instead (the disaster path is rare, so the
    // one-shot full rebuild cost is acceptable — and correctness/visibility
    // beats deferral).
    //
    // Order: `page_id` first — the FTS and tag-inheritance rebuilds are
    // independent of it, but `page_id` is the foundation other `page_id`-scoped
    // caches consume, and rebuilding it here closes the NULL-`page_id` window
    // without waiting for the backstop job.
    // All three are full-table, idempotent, and pool-only (no engine / space
    // bootstrap dependency), so they are safe to run at init. Best-effort:
    // a rebuild failure must NOT wedge boot — the primary content is already
    // durably committed above, every read path degrades gracefully on a stale
    // cache, and the backstop job + next-op incremental updates catch up.
    if let Err(e) = agaric_store::cache::rebuild_page_ids(pool).await {
        tracing::warn!(error = %e, "recovery (#2504): page_id rebuild after engine reproject failed (non-fatal; the page_id backstop job retries)");
    }
    if let Err(e) = agaric_store::fts::rebuild_fts_index(pool).await {
        tracing::warn!(error = %e, "recovery (#2504): FTS rebuild after engine reproject failed (non-fatal; reprojected content unsearchable until next rebuild)");
    }
    if let Err(e) = agaric_store::tag_inheritance::rebuild_all(pool).await {
        tracing::warn!(error = %e, "recovery (#2504): tag-inheritance rebuild after engine reproject failed (non-fatal; inherited-tag reads stale until next rebuild)");
    }
}

/// #2504: engine-first disaster rebuild of the SQL primary state.
///
/// [`recover_blocks_from_op_log`] rebuilds `blocks` by replaying only the
/// locally-authored op_log rows (a foreign device's are `is_replicated = 1`
/// audit records the replay skips), so on a
/// device that has ever synced it reconstructs **only locally-authored content**
/// and silently drops every remote-authored block, property, and tag. The
/// complete convergent state lives instead in the per-space Loro engine
/// snapshots (`loro_doc_state`, persisted every 60s-if-dirty + at shutdown).
/// This function reprojects the SQL primary state — `blocks`, `block_properties`,
/// `block_tags`, and `blocks.deleted_at` — directly from those engines, so
/// remote-authored content survives the rebuild.
///
/// It reuses the SAME projection helpers the live inbound-sync path
/// (`sync_protocol::loro_sync::import_and_project`) runs — a throwaway
/// [`agaric_engine::loro::engine::LoroEngine`] per space imports the persisted snapshot,
/// its full live tree is enumerated parent-before-child, and each block is
/// projected through Pass A (core columns + properties), Pass B (tags), Pass C
/// (soft-delete) exactly as a sync pull would. The engine is the source of
/// truth, so this is the canonical Loro→SQL projection, not a recovery-only
/// reimplementation.
///
/// ## Ordering / fallback contract
///
/// Runs AFTER migrations (the projection helpers need the full post-migration
/// schema and `property_definitions`) and AFTER the op-log derived recovery
/// ([`recover_derived_state_from_op_log`]), gated by the caller on
/// `blocks_recovered`. Ordering rationale:
///
/// * The op-log derived pass runs first and restores device-local
///   properties/tags into the empty derived tables.
/// * This engine pass then runs authoritatively: `project_block_full_to_sql`
///   upserts every engine block (adding remote-authored blocks the op-log pass
///   never saw), and the property/tag reprojections DELETE-then-reinsert per
///   block, so the engine's complete set (local + remote) overwrites the op-log
///   pass's local-only rows. Attachment rows the engine holds entries for are
///   reprojected too (#5608).
/// * #3268: [`recover_attachments_from_op_log`] runs AFTER this pass, not
///   before, for the ids no engine holds. Its rows are FK-guarded on the owning
///   block, and a peer-authored owning block exists only once THIS pass has
///   reprojected it. Replaying the attachment arms before this pass silently
///   drops every attachment on a peer-authored block, permanently.
///
/// Returns `Ok(true)` iff at least one engine snapshot was reprojected. Returns
/// `Ok(false)` when `loro_doc_state` is absent/empty (a device that never
/// synced — local content is already complete via the op-log pass) or when every
/// snapshot failed to decode (the op-log pass's local content stands, and
/// [`recover_blocks_from_op_log`] has already logged the remote-content-missing
/// hazard).
///
/// Local ops authored AFTER the last engine snapshot are not in these
/// snapshots; they are replayed on top from the op_log tail by the boot replay
/// (`recovery::replay::replay_unmaterialized_ops`), so no op-log tail replay is
/// needed here. That replay runs only on a boot that builds the engines from
/// the snapshots alone (#6521), so this pass clears the marker that would have
/// boot build them from their `loro_doc_delta` rows as well.
///
/// ## Derived caches
///
/// After the primary passes commit, the visibility-critical derived caches
/// (`blocks.page_id`, the `fts_blocks` search index, and the tag-inheritance
/// cache) are rebuilt full-table so the restored remote content is actually
/// visible to page-scoped reads / search / tag filters — the live inbound-sync
/// path rebuilds these via its post-projection materializer fan-out, which is
/// unreachable at `init_pools` time (the materializer does not exist yet). See
/// [`rebuild_caches_after_engine_reproject`] for the rationale.
pub(crate) async fn reproject_blocks_from_engine(
    pool: &SqlitePool,
) -> Result<bool, agaric_core::error::AppError> {
    let snapshots = load_engine_snapshots(pool).await?;
    if snapshots.is_empty() {
        return Ok(false);
    }
    agaric_engine::loro::delta::set_boots_from_saved_rows(pool, false).await?;

    let mut tx = pool.begin().await?;
    let mut spaces_reprojected = 0usize;
    let mut blocks_reprojected = 0usize;
    // #2920: per-space AND per-block failures are NON-FATAL. Every space shares
    // this ONE transaction (committed by the boot path), so a single
    // un-readable / un-projectable block must NOT `?`-abort the whole rebuild
    // and roll back the spaces and blocks that projected cleanly. Track what was
    // skipped so the retry marker can be armed below (and so a next boot
    // re-attempts) instead of the recovery being silently, permanently lost.
    let mut skipped_spaces = 0usize;
    let mut skipped_blocks_total = 0usize;
    let mut engines = std::collections::HashMap::new();

    for (space_id_str, bytes) in &snapshots {
        let Some((n, space_skipped, engine)) =
            reproject_space_from_engine(&mut tx, space_id_str, bytes).await?
        else {
            skipped_spaces += 1;
            continue;
        };
        engines.insert(space_id_str.as_str(), engine);
        skipped_blocks_total += space_skipped;
        spaces_reprojected += 1;
        blocks_reprojected += n - space_skipped;
    }

    let refs_projected = project_engine_dropped_refs(&mut tx, &engines).await?;
    let tags_projected = project_engine_dropped_tags(&mut tx, &engines).await?;
    let anything_skipped =
        skipped_spaces > 0 || skipped_blocks_total > 0 || !refs_projected || !tags_projected;

    if spaces_reprojected == 0 {
        // Every snapshot failed to DECODE — nothing rebuilt. Roll back the
        // (empty) tx and let the op-log pass's local content stand. Arm the
        // engine-reproject retry marker (#2920) so a subsequent boot re-attempts
        // instead of the blocks-table-present gate silently skipping recovery
        // forever (the decode may succeed on a later boot, e.g. after a re-sync).
        tx.rollback().await?;
        set_engine_reproject_pending(pool, true).await?;
        tracing::error!(
            skipped_spaces,
            "recovery (#2920): every engine snapshot failed to decode — SQL primary state NOT \
             rebuilt from the engine; retry marker armed for the next boot"
        );
        return Ok(false);
    }

    // #2920: arm-or-clear the engine-reproject retry marker ATOMICALLY with the
    // reprojected content. If any space or block was skipped the reprojection is
    // INCOMPLETE, so leave the marker SET — the boot path re-attempts whenever it
    // is present, even though `blocks` is present again on the next boot (the
    // this-boot-only `blocks_recovered` gate would otherwise never re-fire,
    // permanently and silently losing the skipped remote content). Only a
    // fully-clean reprojection clears it.
    set_engine_reproject_pending(&mut *tx, anything_skipped).await?;

    tx.commit().await?;

    rebuild_caches_after_engine_reproject(pool).await;

    if anything_skipped {
        // #2920: partial recovery. Good content is durably committed above, but
        // some spaces/blocks were skipped — the retry marker is armed so the
        // next boot re-attempts. Log a greppable summary of what was lost this
        // boot at error severity so the partial recovery is observable.
        tracing::error!(
            spaces_reprojected,
            blocks_reprojected,
            skipped_spaces,
            skipped_blocks = skipped_blocks_total,
            "recovery (#2920): engine reprojection committed the good content but SKIPPED some \
             spaces/blocks — reprojection INCOMPLETE; retry marker armed so the next boot \
             re-attempts (remote content for the skipped spaces/blocks is missing until then)"
        );
    } else {
        tracing::warn!(
            spaces_reprojected,
            blocks_reprojected,
            "recovery (#2504): rebuilt SQL primary state from the Loro engine snapshots — \
             remote-authored content restored (engine-first disaster recovery)"
        );
    }
    Ok(true)
}
