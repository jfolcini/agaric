//! B2/B3/B4/B5 property tests over the materializer apply / reproject
//! pipeline (op-log entry → engine apply → `project_*_to_sql` →
//! `reproject_dense_positions`).
//!
//! The existing convergence proptests (`loro::engine_proptest`) stop at the
//! engine read-back and never reproject SQL, so a post-merge reprojection bug
//! (the class) slips through them. These tests close that gap by driving
//! randomly generated, structurally valid op chains (from the shared
//! `proptest_db_harness`) all the way through the **production engine apply
//! path** and asserting on the **settled materialized SQL state**.
//!
//! ## Why the engine path is guaranteed (the false-green trap)
//!
//! A test that never confirms the engine path ran can silently pass on the
//! `apply_*_sql_only` FALLBACK, whose provisional positions differ from
//! production — so it would never see a reprojection bug. Every test here
//! therefore:
//!
//! * constructs its own fresh `LoroState` per case (#2249: an ordinary
//!   per-instance value, not a process-global — no install step, and the
//!   retired `OnceLock`-backed registry race that made engine-path tests
//!   nextest-only, #1079, is gone); a case that needs multiple
//!   sequential "boots" clears that same instance's registry between them
//!   via `state.registry.clear()`;
//! * seeds a real page (with `space_id`) into BOTH SQL and the engine tree, and
//!   re-anchors every harness ROOT `CreateBlock` under that page, so
//!   `resolve_block_space` always resolves and ops route through
//!   `apply_*_via_loro`, not the fallback;
//! * stamps `parent_id` / `page_id` after each create (mirroring
//!   `move_convergence_tests`) so the NEXT op's space resolves in-line — via
//!   `resolve_block_space`'s owning-page fallback — without waiting on the
//!   deferred `SetBlockPageId` background task. `space_id` is NOT stamped:
//!   it is a derived column production fills from that task, and a
//!   harness write to it would make any oracle over it self-confirming; B6
//!   settles it through production's own fan-out instead; and
//! * asserts `sql_only_fallback::count()` did NOT advance across the whole chain
//!   — a hard, per-case guard that the production engine path actually ran.
//!
//! HOWEVER, that last guard reads the process-global
//! `sql_only_fallback::count()` counter, a monotonic `AtomicU64` shared by every
//! test running in the SAME process. For why that read is still sound under
//! `cargo nextest run` and NOT under concurrent plain `cargo test` — see
//! `agaric_engine::loro::shared`'s module docs (the
//! canonical statement); this file does not restate the mechanism.
//!
//! ## Properties
//!
//! * **B2 (apply round-trip):** after the chain settles, SQL `blocks.position`
//!   equals the engine's `children_ordered_block_ids` ranks within every sibling
//!   group — dense, gap-free, in the engine's authoritative order.
//! * **B3 (idempotent boot-replay):** re-applying the SAME op chain from a
//!   fresh boot (a cleared engine + a fresh DB, re-driven through the production
//!   `apply_op_tx` engine path) yields byte-identical materialized SQL state.
//! * **B4 (two-peer convergence):** two peers apply their own chains and each
//!   edits one block of their shared base, exchange
//!   snapshots through the production inbound-sync path (`apply_remote` and
//!   the fan-out a session runs after it), and end with identical SQL
//!   `blocks` rows and `block_links` for every block.
//! * **B5 (LOCAL == REMOTE apply parity):** the Stage-1 safety net for the
//!   #2325/#2250 apply-path collapse — the SAME op chain driven through the
//!   LOCAL command path (`apply_*_via_loro` called directly) and the REMOTE
//!   dispatcher (`apply_op_tx`) yields byte-identical `blocks` /
//!   `block_properties` SQL state. A create or an edit takes the kernel on
//!   both sides, as in production, so for those two ops and for `block_links`
//!   B5 shows that the kernel repeats itself and that links were written, not
//!   that two paths agree.

use crate::db::init_pool;
use agaric_core::error::AppError;
use agaric_core::ulid::BlockId;
use agaric_engine::loro::registry::LoroEngineRegistry;
use agaric_engine::proptest_db_harness::{
    HARNESS_DEVICE, HARNESS_SPACE_IDS, op_chain_strategy, resolve_chain, ts_for,
};
use agaric_store::op::{
    CreateBlockPayload, DeleteBlockPayload, EditBlockPayload, OpPayload, RestoreBlockPayload,
    SPACE_PROPERTY_KEY,
};
use agaric_store::op_log::{OpRecord, append_local_op_at};
use agaric_store::space::SpaceId;
use agaric_sync::sync_protocol::loro_sync::{
    ApplyOutcome, apply_remote, prepare_outgoing_for_pool,
};
use agaric_sync::sync_protocol::loro_sync_types::{LORO_SYNC_PROTOCOL_VERSION, LoroSyncMessage};
use proptest::prelude::*;
use sqlx::SqlitePool;
use std::collections::{BTreeMap, BTreeSet};
use tempfile::TempDir;
use tokio::runtime::Runtime;

use agaric_engine::apply::kernel::apply_op_tx;
use agaric_engine::apply::sql_only_fallback;

use crate::materializer::{Materializer, apply_op_projected};

/// Low case counts keep the suite fast (the apply pipeline is DB-bound). Raise
/// these locally for a deeper search.
const B2_CASES: u32 = 48;
const B3_CASES: u32 = 32;
const B4_CASES: u32 = 32;
/// B5 (LOCAL-vs-REMOTE apply parity) drives the same chain twice per case, so
/// keep the budget in line with B3.
const B5_CASES: u32 = 32;

/// #3345 B6 (reconciliation oracle) runs the from-base rebuild after EVERY op
/// of the chain, so its per-case cost grows with chain length. Kept low
/// deliberately — the oracle's value is in being run on every generated shape,
/// not in exhausting the space; raise it locally for a deeper search.
const B6_CASES: u32 = 16;

/// Short op chains: a handful of ops already exercises create / edit / move /
/// property interleavings and keeps shrunk counter-examples small.
const CHAIN_LEN: std::ops::RangeInclusive<usize> = 1..=14;

/// Fixed test-space + page ids (26-char ULID shape). The page roots every
/// harness chain so `resolve_block_space` succeeds and the engine path engages.
/// The space ids are the harness's own ([`HARNESS_SPACE_IDS`]) so a generated
/// `SetProperty(space)` always names a space these suites registered.
const SPACE_ID: &str = HARNESS_SPACE_IDS[0];
/// The SECOND registered space. B5 and B6 register it so a generated
/// `SetProperty(space)` (remapped onto [`PAGE_ID`] by [`prepare_chain_b5`]) is
/// a real page-group migration — the only reachable way for `blocks.space_id`
/// to CHANGE on a chain block, and therefore the only thing that makes an
/// oracle over that column observe anything.
const SPACE_2_ID: &str = HARNESS_SPACE_IDS[1];
const PAGE_ID: &str = "01HZ0000000000000000001683";
/// #2325/#2250 B5 tag coverage: the single real `tag` block every remapped
/// `AddTag`/`RemoveTag` edge points at (satisfies `block_tags.tag_id REFERENCES
/// blocks(id)`). Same 26-char ULID shape as `tag_convergence_tests::TAG_ID`.
const TAG_ID: &str = "01HZ0000000000000000TAGTAG";

async fn fresh_pool(name: &str) -> (SqlitePool, TempDir) {
    let dir = TempDir::new().unwrap();
    let pool = init_pool(&dir.path().join(format!("{name}.db")))
        .await
        .unwrap();
    (pool, dir)
}

/// Register a test space (`blocks` row, `is_space` row + the `spaces` FK
/// target its trigger writes) in a fresh DB.
async fn seed_space_row(pool: &SqlitePool, space_id: &str) {
    // The space block itself carries `space_id = NULL` (membership is itself);
    // a self-referencing `space_id` would violate the `blocks.space_id
    // REFERENCES blocks(id)` FK at insert time. The `blocks` row must exist
    // before the `spaces` row (`spaces.id REFERENCES blocks(id)`, migration
    // 0089), so insert it first.
    // dynamic-sql: test-only harness seed/readback (not a production query path)
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id) \
             VALUES (?, 'page', ?, NULL, 1, ?)",
    )
    .bind(space_id)
    .bind(format!("TestSpace {space_id}"))
    .bind(space_id)
    .execute(pool)
    .await
    .unwrap();
    // The `is_space` row registers the space through migration 0089's
    // trigger, as every production space write does.
    // dynamic-sql: test-only harness seed/readback (not a production query path)
    sqlx::query(
        "INSERT OR IGNORE INTO block_properties (block_id, key, value_text) \
         VALUES (?, 'is_space', 'true')",
    )
    .bind(space_id)
    .execute(pool)
    .await
    .unwrap();
}

/// Fail the case unless `block_tags`, `page_aliases`, `block_properties`,
/// `property_definitions` and the `spaces` registry agree with their sources:
/// the engines in `registry` and the `is_space` rows.
async fn assert_projected_tables(
    pool: &SqlitePool,
    registry: &LoroEngineRegistry,
    context: &str,
) -> Result<(), TestCaseError> {
    if let Some(report) = crate::reconciliation_oracle::projected_tables_reconciliation_failure(
        pool, registry, context,
    )
    .await
    {
        prop_assert!(false, "{}", report);
    }
    Ok(())
}

/// Seed the rooting page into BOTH the per-space engine tree AND SQL so every
/// harness root create can be re-anchored under it and route through the engine.
///
/// The page is seeded DIRECTLY into the engine (`engine.apply_create_block`),
/// mirroring `conformance::seed_block_into_engine`, NOT through the op apply
/// path: a page create's space resolves against itself, and at page-create time
/// the space is not yet registered, so the op path would take the SQL-only
/// fallback and leave the page ABSENT from the engine tree — which then makes
/// every child create land at the engine root instead of under the page. The
/// caller must have run [`seed_space_row`] first (registers SPACE_ID + the space
/// block) so `for_space` resolves and the child creates' `resolve_block_space`
/// succeeds via the page's stamped `space_id`.
async fn seed_page_via_engine(
    pool: &SqlitePool,
    state: &agaric_engine::loro::shared::LoroState,
    device_id: &str,
) {
    let space = SpaceId::from_trusted(SPACE_ID);
    {
        let mut guard = state
            .registry
            .for_space(&space, device_id)
            .expect("for_space (page seed)");
        guard
            .engine_mut()
            .apply_create_block(PAGE_ID, "page", "page", None, 1)
            .expect("seed page into engine");
    }
    // dynamic-sql: test-only harness seed/readback (not a production query path)
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id, space_id) \
             VALUES (?, 'page', 'page', NULL, 1, ?, ?)",
    )
    .bind(PAGE_ID)
    .bind(PAGE_ID)
    .bind(SPACE_ID)
    .execute(pool)
    .await
    .expect("seed page row");
}

/// Prepare a resolved harness chain for the engine apply path.
///
/// Kept ops — the ones that drive the **position-reprojection** pipeline these
/// tests target: `CreateBlock`, `EditBlock`, `MoveBlock`, `SetProperty`,
/// `DeleteProperty`, and — **#2681** — `DeleteBlock` / `RestoreBlock`. Every
/// root create / root move (`parent_id == None`) is re-anchored under
/// [`PAGE_ID`] so `resolve_block_space` always succeeds and the op routes
/// through `apply_*_via_loro` rather than the SQL-only fallback.
///
/// Delete/restore are no longer dropped.** They used to be excluded
/// because the harness minted `RestoreBlock` with a placeholder
/// `deleted_at_ref = 0` (a no-op un-delete) and a restore could drop to the
/// SQL-only fallback when its space failed to resolve. The harness now (a)
/// cascades deletes in its `ChainModel` and only restores a *deleted seed whose
/// parent is live*, so `apply_restore_block_via_loro` resolves the space via the
/// live parent and STAYS on the engine path (the per-case zero-fallback guard
/// still holds), and (b) mints the REAL `deleted_at_ref = ts_for(delete_step)`.
/// The driver appends every op with `ts_for(step)`, so the `deleted_at` a
/// `DeleteBlock` stamps matches the ref a later `RestoreBlock` carries — the
/// restore is a genuine cohort un-delete. Soft-deleted blocks keep their tree
/// node + `position` in both the engine and SQL, so the dense-rank / convergence
/// assertions stay honest across the tombstone window.
///
/// Dropped ops, and why (harness artifacts, NOT #891-class reprojection bugs):
///
/// * `AddTag` / `RemoveTag` — the harness draws `tag_id` from the SAME ULID pool
///   as block ids, so a tag edge can reference a pool id that was never created.
///   The op-log accepts it; the materializer rejects it
///   (`block_tags.tag_id REFERENCES blocks(id)`, an FK violation). Tags do not
///   affect `parent_id` / `position` / `block_links`, so the B2/B3/B4 sibling-
///   order + link assertions do not need them — and a tag block seeded under
///   [`PAGE_ID`] would pollute B2's full-SQL-child-list-vs-engine-order check.
///   **#2325/#2250:** the B5 LOCAL-vs-REMOTE parity property DOES now cover
///   tags — it uses [`prepare_chain_b5`] instead, which RETAINS the tag ops and
///   remaps their `tag_id` to the seeded [`TAG_ID`].
/// * `PurgeBlock` — dropped from these reprojection / LOCAL-vs-REMOTE parity
///   properties, but NO LONGER because it forces the engine's SQL-only arm.
///   #2868 fixed `apply_purge_block_via_loro` to resolve a soft-deleted block's
///   space via `resolve_soft_deleted_block_space` (the `deleted_at IS NULL`
///   filter in the canonical `resolve_block_space` USED to force the SQL-only
///   cascade + a `sql_only_fallback`), so a remote purge now runs the engine
///   arm with a ZERO fallback delta. Purge still stays out of these chains for
///   STRUCTURAL reasons: it is TERMINAL (removes the block + its subtree, so
///   later generated ops that reference it are invalidated) and its LOCAL path
///   is the dedicated `purge_block_inner` COMMAND — not `apply_op_tx` — so it
///   cannot join the shared apply-kernel LOCAL/REMOTE parity drive these
///   properties use. Dedicated engine-tombstone coverage for the fixed remote
///   path lives in `engine_path_tests::\
///   apply_op_tx_remote_purge_of_soft_deleted_block_clears_engine_tombstone_2868`;
///   engine-layer purge mechanics in `loro::engine_proptest`'s `Purge` arm;
///   plus the NonReversible classification.
/// * `AddAttachment` / `DeleteAttachment` — attachment apply writes the
///   `attachments` table + touches the filesystem (`fs_path`) and does not
///   affect `parent_id` / `position` / `block_links` / `block_properties`, so it
///   is orthogonal to the reprojection pipeline these tests target. Attachment
///   coverage lives in the inverse-law property.
/// * `SetProperty(space)` — a page-group space migration prunes the
///   group from one per-space engine and re-seeds it into another
///   (`apply_set_property_via_loro`'s arm), while B2's rank check and
///   B4's snapshot exchange read ONE engine, `for_space(SPACE_ID)`. Retained
///   only by [`prepare_chain_b5`], whose LOCAL/REMOTE parity and B6 oracle
///   read the resolved SQL state instead.
fn prepare_chain(payloads: Vec<OpPayload>) -> Vec<OpPayload> {
    payloads
        .into_iter()
        .filter(|p| {
            !matches!(
                p,
                OpPayload::AddTag(_)
                    | OpPayload::RemoveTag(_)
                    | OpPayload::PurgeBlock(_)
                    | OpPayload::AddAttachment(_)
                    | OpPayload::DeleteAttachment(_)
            ) && !matches!(p, OpPayload::SetProperty(sp) if sp.key == SPACE_PROPERTY_KEY)
        })
        .map(|p| match p {
            OpPayload::CreateBlock(mut c) if c.parent_id.is_none() => {
                c.parent_id = Some(BlockId::from_trusted(PAGE_ID));
                OpPayload::CreateBlock(c)
            }
            OpPayload::MoveBlock(mut m) if m.new_parent_id.is_none() => {
                m.new_parent_id = Some(BlockId::from_trusted(PAGE_ID));
                OpPayload::MoveBlock(m)
            }
            other => other,
        })
        .collect()
}

/// The B5 + B6 variant of [`prepare_chain`] that RETAINS
/// `AddTag`/`RemoveTag` so the LOCAL-vs-REMOTE parity property covers the tag
/// projection + inheritance fan-out, and the B6 oracle sees tag edges.
///
/// Each tag edge's `tag_id` is remapped to the seeded [`TAG_ID`] (the harness
/// draws `tag_id` from the block-id pool, so an un-remapped edge would
/// FK-violate `block_tags.tag_id`). The tagged `block_id` is left untouched —
/// the harness always targets a live block (`ChainModel::live_ids()`), and by
/// the time an `AddTag` runs that block is stamped with `page_id` (both drivers
/// stamp on create), so `resolve_block_space` succeeds via the owning page and
/// the tag stays on the ENGINE path (no `sql_only` fallback).
///
/// **#4679:** every `SetProperty(space)` is re-targeted onto [`PAGE_ID`]. The
/// harness draws its target from the live CONTENT blocks, but production only
/// accepts the `space` key on a page or a top-level tag
/// (`set_property_in_tx`'s `space` guard) and projects it as a whole-page-group
/// `blocks.space_id` write — so the page is the one target that makes the op
/// something production can produce. The `value_ref` is left as generated:
/// one of the two registered spaces, so the chain migrates the page group
/// between [`SPACE_ID`] and [`SPACE_2_ID`] (and, from the same space, no-ops).
///
/// **#2681:** `DeleteBlock` / `RestoreBlock` are now RETAINED (the harness mints
/// valid `deleted_at_ref`s and the driver appends with `ts_for(step)` so the
/// LOCAL and REMOTE drives stamp the SAME deterministic `deleted_at`, keeping
/// the `read_blocks_full` `deleted_at` column byte-identical between the two
/// paths). Only `PurgeBlock` (TERMINAL + a distinct LOCAL command path, not the
/// shared apply kernel — see [`prepare_chain`]; no longer an engine-side
/// SQL-only concern since #2868) and the attachment ops (FS-touching, off the
/// projection path) are dropped; B5 asserts a zero `sql_only_fallback` delta, so
/// a stray fallback would fail the property.
fn prepare_chain_b5(payloads: Vec<OpPayload>) -> Vec<OpPayload> {
    payloads
        .into_iter()
        .filter(|p| {
            !matches!(
                p,
                OpPayload::PurgeBlock(_)
                    | OpPayload::AddAttachment(_)
                    | OpPayload::DeleteAttachment(_)
            )
            // `SetProperty(space)` is RE-TARGETED onto `PAGE_ID` below,
            // but `DeleteProperty` cannot be — `project_delete_property_to_sql`
            // clears `WHERE id = ? OR page_id = ?`, so re-targeting it would
            // null the whole page group's space and trip B5's own zero
            // `sql_only_fallback` guard on the next op. Dropping it is what is
            // left, and it costs nothing: production can never emit this pair.
            // The `space` guard means the command layer only ever writes `space` on
            // a page, so a `DeleteProperty(space)` on a CONTENT block is a
            // shape only the generator can build — and one the new
            // `blocks.space_id` artefact correctly reports, because
            // `invalidations_for_op` returns no `SetBlockPageId` for
            // `DeleteProperty` and nothing re-derives the cleared column.
            && !matches!(p, OpPayload::DeleteProperty(dp) if dp.key == SPACE_PROPERTY_KEY)
        })
        .map(|p| match p {
            OpPayload::CreateBlock(mut c) if c.parent_id.is_none() => {
                c.parent_id = Some(BlockId::from_trusted(PAGE_ID));
                OpPayload::CreateBlock(c)
            }
            OpPayload::MoveBlock(mut m) if m.new_parent_id.is_none() => {
                m.new_parent_id = Some(BlockId::from_trusted(PAGE_ID));
                OpPayload::MoveBlock(m)
            }
            OpPayload::AddTag(mut a) => {
                a.tag_id = BlockId::from_trusted(TAG_ID);
                OpPayload::AddTag(a)
            }
            OpPayload::RemoveTag(mut r) => {
                r.tag_id = BlockId::from_trusted(TAG_ID);
                OpPayload::RemoveTag(r)
            }
            OpPayload::SetProperty(mut sp) if sp.key == SPACE_PROPERTY_KEY => {
                sp.block_id = BlockId::from_trusted(PAGE_ID);
                OpPayload::SetProperty(sp)
            }
            other => other,
        })
        .collect()
}

/// Seed the single real `tag` block ([`TAG_ID`]) into `pool`'s
/// SQL so the remapped `AddTag`/`RemoveTag` edges satisfy the
/// `block_tags.tag_id REFERENCES blocks(id)` FK.
///
/// SQL-only on purpose: the engine's `apply_add_tag` stores the tag id as a
/// plain value in the TAGGED block's tag-map slot (it does NOT require the tag
/// to be a tree node — see `LoroEngine::apply_add_tag`), so no engine seed is
/// needed, and keeping the tag OUT of the engine tree also keeps it out of
/// `PAGE_ID`'s child-order reprojection. Seeded IDENTICALLY into both B5 pools,
/// so it is symmetric in the LOCAL-vs-REMOTE comparison. Parent/page NULL so it
/// never appears as a sibling of the chain's `PAGE_ID` children — and, since
/// #4789 a tag may not be a tree parent, it is a LEAF the generator can never
/// pick as a `parent_id` (only pool ids are candidates).
///
/// Its name is a `date/YYYY-MM-DD` tag — the exact shape
/// `agaric_store::cache::agenda`'s tag arm selects (`LIKE 'date/%'`, length
/// 15) — so a generated tag edge is an `agenda_cache` source, not just a
/// `block_tags` row. Nothing here audits `agenda_cache`; `reconcile_all`
/// does.
async fn seed_tag(pool: &SqlitePool) {
    // dynamic-sql: test-only harness seed/readback (not a production query path)
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id, space_id) \
             VALUES (?, 'tag', 'date/2025-01-15', NULL, 0, NULL, ?)",
    )
    .bind(TAG_ID)
    .bind(SPACE_ID)
    .execute(pool)
    .await
    .expect("seed TAG_ID row");
}

/// Drives a prepared op chain through the production engine apply path.
struct ChainDriver {
    /// Device id every op is appended under — drives the engine's per-space Loro
    /// peer id (`for_space(space, device_id)`). Distinct device ids give B4's two
    /// peers distinct Loro op-spaces so their independent edits merge cleanly
    /// (a shared device id would fork — #792 — and request snapshot fallback).
    device_id: String,
    /// Per-op chain step, incremented on every `drive` / `drive_local`
    /// call. Each op is appended with `ts_for(step)` so its `created_at` — and,
    /// for `DeleteBlock`, the `deleted_at` it stamps — is DETERMINISTIC and
    /// identical across boots (B3) and across the LOCAL/REMOTE drives (B5). This
    /// is what makes a later `RestoreBlock`'s `deleted_at_ref` (minted by the
    /// harness as `ts_for(delete_step)`) match the stamped `deleted_at`, so the
    /// restore is a real cohort un-delete rather than a silent no-op. The
    /// counter is the driver's own POST-filter op index (`prepare_chain` drops
    /// some ops after the model resolved them, so this need not equal the
    /// harness `ChainModel::step`). Because of that decoupling the restore's
    /// `deleted_at_ref` is patched at drive time from [`Self::delete_ts`] rather
    /// than trusted from the payload.
    step: usize,
    /// The deterministic `deleted_at` (`ts_for(step)`) the driver stamped
    /// for the most recent `DeleteBlock` of each block id. A following
    /// `RestoreBlock` for that id has its `deleted_at_ref` OVERWRITTEN with this
    /// value so the SQL cohort restore's `WHERE deleted_at = ?` guard matches
    /// the row the delete actually stamped — turning the restore from a silent
    /// no-op into a real un-delete. Identical across boots (B3) and across the
    /// LOCAL/REMOTE drives (B5) because both replay the SAME filtered payload
    /// list with the SAME `ts_for(index)` schedule.
    delete_ts: BTreeMap<String, i64>,
}

impl ChainDriver {
    fn new(device_id: &str) -> Self {
        Self {
            device_id: device_id.to_owned(),
            step: 0,
            delete_ts: BTreeMap::new(),
        }
    }

    /// Assign the deterministic `created_at` for the next op (advancing the
    /// step), and reconcile delete/restore timestamps: record the stamp a
    /// `DeleteBlock` will apply, and patch a `RestoreBlock`'s `deleted_at_ref`
    /// to the stamp its target's delete used.
    fn next_ts(&mut self, payload: &mut OpPayload) -> i64 {
        let ts = ts_for(self.step);
        self.step += 1;
        match payload {
            OpPayload::DeleteBlock(p) => {
                self.delete_ts.insert(p.block_id.as_str().to_owned(), ts);
            }
            OpPayload::RestoreBlock(p) => {
                if let Some(&stamped) = self.delete_ts.get(p.block_id.as_str()) {
                    p.deleted_at_ref = stamped;
                }
            }
            _ => {}
        }
        ts
    }

    /// Append `payload` to the op_log and apply it through `apply_op_tx` in its
    /// own tx (the production engine path). After a create, stamp the new
    /// block's `parent_id`/`page_id` so the NEXT op resolves a space in-line
    /// (the discipline `move_convergence_tests` uses).
    ///
    /// Returns the appended [`OpRecord`] so a caller can drive the SAME op's
    /// production background fan-out (B6 does, for `page_link_cache` — the one
    /// derived artefact with no synchronous arm at all). Callers that only
    /// assert on settled SQL state ignore it.
    async fn drive(
        &mut self,
        pool: &SqlitePool,
        state: &agaric_engine::loro::shared::LoroState,
        mut payload: OpPayload,
    ) -> OpRecord {
        let ts = self.next_ts(&mut payload);
        let created: Option<(String, String)> = match &payload {
            OpPayload::CreateBlock(c) => Some((
                c.block_id.as_str().to_owned(),
                c.parent_id
                    .as_ref()
                    .map_or_else(|| PAGE_ID.to_owned(), |p| p.as_str().to_owned()),
            )),
            _ => None,
        };

        let record = append_local_op_at(pool, &self.device_id, payload, ts)
            .await
            .expect("append op");

        let mut tx = pool.begin().await.expect("begin apply");
        let effects = apply_op_tx(&mut tx, &record, None, state)
            .await
            .expect("apply op");
        tx.commit().await.expect("commit apply");

        // `apply_op`'s THREE post-commit FTS cohort fan-outs, mirrored
        // because the dispatch
        // table's `RemoveFtsBlock` / `UpdateFtsBlock` reach the seed alone, and
        // its `MoveBlock` arm enqueues nothing at all. Without these the oracle
        // reports every tombstoned descendant's retained row and every revived
        // descendant's missing one. The move arm matters HERE specifically:
        // this generator emits `MoveBlock` after `DeleteBlock`, which is the
        // un-sweep / sweep shape, and a driver missing that call would redden
        // `reconciliation_failure` on the chains that reach it.
        crate::materializer::remove_deleted_cohort_fts(pool, &effects.deleted_cohort).await;
        let restored: Vec<&str> = effects
            .restored_cohort
            .iter()
            .chain(effects.restored_ancestors.iter())
            .map(String::as_str)
            .collect();
        crate::materializer::reindex_restored_cohort_fts(pool, &restored).await;
        crate::materializer::reindex_restored_cohort_fts(pool, &effects.move_fts_cohort).await;

        if let Some((id, parent)) = created {
            // The engine read-back projected at create time can leave
            // `blocks.parent_id` / `page_id` NULL (the engine tracks parentage
            // in its Loro tree; these SQL columns are reconciled post-commit by
            // the deferred `SetBlockPageId` task in production). The next op on
            // this block must resolve a space in-line, so stamp them here. Every
            // harness block lives under PAGE_ID's subtree ⇒ page_id == PAGE_ID,
            // and `resolve_block_space` falls back to the owning page's
            // `space_id`, so the NEXT op takes the engine path.
            //
            // `space_id` is deliberately NOT stamped. It is derived
            // state the same deferred task fills (`set_block_space_id_from_parent`);
            // a harness write would be the thing an oracle over the column
            // diffs against. B6 settles it through production's fan-out table.
            // dynamic-sql: test-only harness seed/readback (not a production query path)
            sqlx::query("UPDATE blocks SET parent_id = ?, page_id = ? WHERE id = ?")
                .bind(&parent)
                .bind(PAGE_ID)
                .bind(&id)
                .execute(pool)
                .await
                .expect("stamp created block page");
        }
        record
    }

    /// Drive `payload` through the LOCAL command path: call the matching
    /// `apply_*_via_loro` helper DIRECTLY inside a tx — exactly as the command
    /// handlers do inside their `CommandTx` — instead of dispatching through
    /// `apply_op_tx`, and deliberately WITHOUT advancing the apply cursor.
    /// The op is still appended to the op_log (as the LOCAL path does
    /// in production) so both drivers see an identical log, but the projection
    /// is driven by the direct helper call. The post-create page stamp is
    /// identical to [`ChainDriver::drive`], so the two entry points resolve
    /// spaces the same way and any divergence must come from the apply path
    /// itself.
    ///
    /// A create or an edit goes through `apply_op_projected`, as those two
    /// commands do. That is the kernel [`ChainDriver::drive`] runs, and its
    /// in-tx link reindex is the only writer of `block_links` on either side:
    /// for these two ops the two drives are one function.
    async fn drive_local(
        &mut self,
        pool: &SqlitePool,
        state: &agaric_engine::loro::shared::LoroState,
        mut payload: OpPayload,
    ) {
        use agaric_engine::apply::loro_apply;

        let ts = self.next_ts(&mut payload);
        let created: Option<(String, String)> = match &payload {
            OpPayload::CreateBlock(c) => Some((
                c.block_id.as_str().to_owned(),
                c.parent_id
                    .as_ref()
                    .map_or_else(|| PAGE_ID.to_owned(), |p| p.as_str().to_owned()),
            )),
            _ => None,
        };

        // Append for parity with the REMOTE driver (keeps the op_log identical);
        // the LOCAL path does not consult the cursor and does not advance it.
        // Same deterministic `ts_for(step)` as `drive`, so a `DeleteBlock`
        // stamps an IDENTICAL `deleted_at` on both the LOCAL and REMOTE pools
        // (B5 compares that column byte-for-byte). `ts` was assigned (and the
        // restore ref patched) by `next_ts` above.
        let record = append_local_op_at(pool, &self.device_id, payload.clone(), ts)
            .await
            .expect("append op");

        let mut tx = pool.begin().await.expect("begin apply");
        // prepare_chain_b5 retains only these op kinds, mirroring the command
        // handlers that call the via_loro helpers directly on the LOCAL path.
        match &payload {
            OpPayload::CreateBlock(_) | OpPayload::EditBlock(_) => {
                apply_op_projected(&mut tx, &record, state, false)
                    .await
                    .expect("local create_block / edit_block");
            }
            OpPayload::MoveBlock(p) => {
                loro_apply::apply_move_block_via_loro(
                    &mut tx,
                    state,
                    &self.device_id,
                    p,
                    false,
                    None,
                )
                .await
                .expect("local move_block");
            }
            OpPayload::SetProperty(p) => {
                loro_apply::apply_set_property_via_loro(&mut tx, state, &self.device_id, p, None)
                    .await
                    .expect("local set_property");
            }
            OpPayload::DeleteProperty(p) => {
                loro_apply::apply_delete_property_via_loro(
                    &mut tx,
                    state,
                    &self.device_id,
                    p,
                    false,
                )
                .await
                .expect("local delete_property");
            }
            // Delete/restore on the LOCAL command path are bare
            // `apply_*_via_loro` calls too. `DeleteBlock` stamps `deleted_at`
            // from the passed `now` (the same deterministic `ts` the REMOTE
            // `apply_op_tx` reads off `record.created_at`), and `RestoreBlock`
            // reads its `deleted_at_ref` from the payload — identical to the
            // dispatcher path — so the projected `deleted_at` cascade is
            // byte-identical between LOCAL and REMOTE.
            OpPayload::DeleteBlock(p) => {
                loro_apply::apply_delete_block_via_loro(&mut tx, state, &self.device_id, p, ts)
                    .await
                    .expect("local delete_block");
            }
            OpPayload::RestoreBlock(p) => {
                loro_apply::apply_restore_block_via_loro(&mut tx, state, &self.device_id, p)
                    .await
                    .expect("local restore_block");
            }
            // The LOCAL AddTag/RemoveTag command path IS a bare
            // `apply_*_via_loro` call (now routed via `apply_op_projected`,
            // which for these `PreOpState::None` ops is exactly the via_loro
            // call + a no-op cursor/maintenance step), so driving the bare
            // helper here faithfully models it. Retained only by
            // `prepare_chain_b5`.
            OpPayload::AddTag(p) => {
                loro_apply::apply_add_tag_via_loro(&mut tx, state, &self.device_id, p, false)
                    .await
                    .expect("local add_tag");
            }
            OpPayload::RemoveTag(p) => {
                loro_apply::apply_remove_tag_via_loro(&mut tx, state, &self.device_id, p, false)
                    .await
                    .expect("local remove_tag");
            }
            other => panic!("drive_local: op not retained by prepare_chain_b5: {other:?}"),
        }
        tx.commit().await.expect("commit apply");

        if let Some((id, parent)) = created {
            // Same post-create page stamp as `drive` (see its comment).
            // dynamic-sql: test-only harness seed/readback (not a production query path)
            sqlx::query("UPDATE blocks SET parent_id = ?, page_id = ? WHERE id = ?")
                .bind(&parent)
                .bind(PAGE_ID)
                .bind(&id)
                .execute(pool)
                .await
                .expect("stamp created block page");
        }
    }
}

/// Read every block's `(parent_id, position)`, excluding the synthetic space
/// row, ordered by id — the canonical materialized shape compared across boots
/// / peers.
async fn read_block_positions(pool: &SqlitePool) -> Vec<(String, Option<String>, Option<i64>)> {
    // dynamic-sql: test-only harness seed/readback (not a production query path)
    sqlx::query_as::<_, (String, Option<String>, Option<i64>)>(
        "SELECT id, parent_id, position FROM blocks WHERE id <> ? ORDER BY id",
    )
    .bind(SPACE_ID)
    .fetch_all(pool)
    .await
    .expect("read block positions")
}

/// Read all `block_links` rows as `(source_id, target_id, kind)`, ordered —
/// compared across peers in B4 and across the two apply paths in B5.
async fn read_block_links(pool: &SqlitePool) -> Vec<(String, String, String)> {
    // dynamic-sql: test-only harness seed/readback (not a production query path)
    sqlx::query_as::<_, (String, String, String)>(
        "SELECT source_id, target_id, kind FROM block_links ORDER BY source_id, target_id",
    )
    .fetch_all(pool)
    .await
    .expect("read block_links")
}

/// Read every `block_tags` edge, ordered. Used by B5 to compare
/// direct tag projection across the LOCAL and REMOTE apply paths.
async fn read_block_tags(pool: &SqlitePool) -> Vec<(String, String)> {
    // dynamic-sql: test-only harness seed/readback (not a production query path)
    sqlx::query_as::<_, (String, String)>(
        "SELECT block_id, tag_id FROM block_tags ORDER BY block_id, tag_id",
    )
    .fetch_all(pool)
    .await
    .expect("read block_tags")
}

/// Read every `block_tag_inherited` row (the tag-inheritance
/// fan-out that propagates a parent's tag onto its descendant subtree),
/// ordered. Used by B5 to compare the inheritance fan-out across the LOCAL and
/// REMOTE apply paths.
async fn read_block_tag_inherited(pool: &SqlitePool) -> Vec<(String, String, String)> {
    // dynamic-sql: test-only harness seed/readback (not a production query path)
    sqlx::query_as::<_, (String, String, String)>(
        "SELECT block_id, tag_id, inherited_from FROM block_tag_inherited \
         ORDER BY block_id, tag_id, inherited_from",
    )
    .fetch_all(pool)
    .await
    .expect("read block_tag_inherited")
}

/// Read every block's full materialized shape (excluding the synthetic space
/// row), ordered by id — used by B5 to compare tree + position + content +
/// soft-delete state across the LOCAL and REMOTE apply paths.
#[allow(clippy::type_complexity)]
async fn read_blocks_full(
    pool: &SqlitePool,
) -> Vec<(
    String,
    Option<String>,
    Option<i64>,
    Option<String>,
    Option<i64>,
)> {
    // dynamic-sql: test-only harness seed/readback (not a production query path)
    sqlx::query_as::<
        _,
        (
            String,
            Option<String>,
            Option<i64>,
            Option<String>,
            Option<i64>,
        ),
    >(
        "SELECT id, parent_id, position, content, deleted_at FROM blocks \
         WHERE id <> ? ORDER BY id",
    )
    .bind(SPACE_ID)
    .fetch_all(pool)
    .await
    .expect("read blocks full")
}

/// Read every `block_properties` row (typed columns), ordered — used by B5 to
/// compare property projection across the LOCAL and REMOTE apply paths.
#[allow(clippy::type_complexity)]
async fn read_block_properties(
    pool: &SqlitePool,
) -> Vec<(
    String,
    String,
    Option<String>,
    Option<f64>,
    Option<String>,
    Option<String>,
)> {
    // dynamic-sql: test-only harness seed/readback (not a production query path)
    sqlx::query_as::<
        _,
        (
            String,
            String,
            Option<String>,
            Option<f64>,
            Option<String>,
            Option<String>,
        ),
    >(
        "SELECT block_id, key, value_text, value_num, value_date, value_ref \
         FROM block_properties ORDER BY block_id, key",
    )
    .fetch_all(pool)
    .await
    .expect("read block_properties")
}

/// The distinct set of parent groups present in SQL (including the NULL/root
/// group and PAGE_ID's group), used to check dense ranks.
async fn distinct_parents(pool: &SqlitePool) -> Vec<Option<String>> {
    // dynamic-sql: test-only harness seed/readback (not a production query path)
    sqlx::query_as::<_, (Option<String>,)>("SELECT DISTINCT parent_id FROM blocks WHERE id <> ?")
        .bind(SPACE_ID)
        .fetch_all(pool)
        .await
        .expect("distinct parents")
        .into_iter()
        .map(|r| r.0)
        .collect()
}

proptest! {
    #![proptest_config(ProptestConfig { cases: B2_CASES, .. ProptestConfig::default() })]

    /// **B2 — apply round-trip.** After driving a random op chain through the
    /// real apply+settle path, SQL `blocks.position` equals the engine's
    /// `children_ordered_block_ids` ranks within each sibling group (dense,
    /// gap-free, matching order). Proves the materializer's projected position
    /// is the engine's authoritative dense rank — the invariant.
    #[test]
    fn b2_apply_round_trip_position_matches_engine_rank(
        sketches in op_chain_strategy(CHAIN_LEN),
    ) {
        let rt = Runtime::new().unwrap();
        rt.block_on(async {
            let state = &agaric_engine::loro::shared::LoroState::new();

            let (pool, _dir) = fresh_pool("b2").await;
            seed_space_row(&pool, SPACE_ID).await;
            seed_page_via_engine(&pool, state, HARNESS_DEVICE).await;

            let fallback_before = sql_only_fallback::count();

            let payloads = prepare_chain(resolve_chain(&sketches));
            let mut driver = ChainDriver::new(HARNESS_DEVICE);
            for payload in payloads {
                driver.drive(&pool, state, payload).await;
            }

            // ENGINE-PATH GUARD: no op silently degraded to sql_only.
            prop_assert_eq!(
                sql_only_fallback::count() - fallback_before,
                0,
                "an op took the SQL-only FALLBACK — the test is false-green (not the engine path)"
            );

            // For every parent group, the engine's authoritative child order
            // must equal SQL position order, AND positions must be dense 1..=N.
            let space = SpaceId::from_trusted(SPACE_ID);
            let parents = distinct_parents(&pool).await;
            for parent in parents {
                let engine_order: Vec<String> = {
                    let mut guard = state.registry.for_space(&space, HARNESS_DEVICE)
                        .expect("for_space");
                    guard.engine_mut()
                        .children_ordered_block_ids(parent.as_deref())
                        .expect("children_ordered_block_ids")
                };
                if engine_order.is_empty() {
                    continue;
                }
                // SQL siblings of `parent`, ordered by position then id.
// dynamic-sql: test-only harness seed/readback (not a production query path)
                let sql_rows = sqlx::query_as::<_, (String, Option<i64>)>(
                    "SELECT id, position FROM blocks \
                     WHERE id <> ?1 \
                       AND ((?2 IS NULL AND parent_id IS NULL) OR parent_id = ?2) \
                     ORDER BY position ASC, id ASC",
                )
                .bind(SPACE_ID)
                .bind(parent.as_deref())
                .fetch_all(&pool)
                .await
                .expect("sql siblings");

                let sql_ids: Vec<String> = sql_rows.iter().map(|(id, _)| id.clone()).collect();
                prop_assert_eq!(
                    &sql_ids,
                    &engine_order,
                    "SQL sibling order != engine children_ordered for parent {:?}", parent
                );
                let sql_positions: Vec<i64> =
                    sql_rows.iter().map(|(_, p)| p.expect("every sibling has a position")).collect();
                let n = i64::try_from(sql_positions.len()).expect("sibling count fits in i64");
                let dense: Vec<i64> = (1..=n).collect();
                prop_assert_eq!(
                    sql_positions,
                    dense,
                    "SQL positions not dense 1..=N for parent {:?}", parent
                );
            }
            assert_projected_tables(&pool, &state.registry, "B2 end of chain").await?;
            Ok(())
        })?;
    }
}

// ---------------------------------------------------------------------------
// B6 — reconciliation oracle over the same generated op chains
// ---------------------------------------------------------------------------

/// A SECOND page, seeded into SQL only, used purely as a LINK TARGET.
///
/// `pages_cache.inbound_link_count` excludes same-page and self links, so a
/// chain whose blocks all live on [`PAGE_ID`] can never move that column off
/// zero — asserting on it would be asserting on an unreachable condition. A
/// distinct target page makes the column genuinely observable.
const LINK_PAGE_ID: &str = "01HZ0000000000000000LINKPG";

/// Seed [`LINK_PAGE_ID`] as a live page in SQL.
///
/// SQL only, deliberately: it is never a parent and never carries an op, so
/// the engine never needs to know about it. It DOES need
/// `space_id = SPACE_ID`, because `reindex_block_links_conn` refuses to record
/// an edge whose target sits in a different space — a NULL-space target would
/// silently drop every generated link and put the column back out of reach.
async fn seed_link_target_page(pool: &SqlitePool) {
    // dynamic-sql: test-only harness seed/readback (not a production query path)
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id, space_id) \
         VALUES (?, 'page', 'link target', NULL, 1, ?, ?)",
    )
    .bind(LINK_PAGE_ID)
    .bind(LINK_PAGE_ID)
    .bind(SPACE_ID)
    .execute(pool)
    .await
    .expect("seed link-target page row");
}

/// Sprinkle `[[LINK_PAGE_ID]]` tokens through a prepared chain so the
/// generated ops exercise the LINK half of `pages_cache` maintenance as well
/// as the child-count half.
///
/// The predicate is a function of the generator's own content, so the chain
/// contains blocks created WITH a link, blocks created without one, edits that
/// ADD a link to an unlinked block, and edits that REMOVE the link from a
/// linked one — i.e. both directions of the increment/decrement pair, rather
/// than only the direction that is easy to reach.
fn inject_link_tokens(payloads: Vec<OpPayload>) -> Vec<OpPayload> {
    fn decorate(text: &str) -> String {
        if text.len().is_multiple_of(2) {
            format!("{text} [[{LINK_PAGE_ID}]]")
        } else {
            text.to_owned()
        }
    }
    payloads
        .into_iter()
        .map(|p| match p {
            OpPayload::CreateBlock(mut c) => {
                c.content = decorate(&c.content);
                OpPayload::CreateBlock(c)
            }
            OpPayload::EditBlock(mut e) => {
                e.to_text = decorate(&e.to_text);
                OpPayload::EditBlock(e)
            }
            other => other,
        })
        .collect()
}

/// Read one materialised `pages_cache` count column for `page_id`, or 0 when
/// the page has no cache row. Used only by B6's non-vacuity tracking — the
/// oracle itself never reads a single column.
async fn page_count_column(pool: &SqlitePool, page_id: &str, column: &str) -> i64 {
    // dynamic-sql: test-only harness read-back over a FIXED two-value column
    // allowlist (no caller input reaches the SQL text).
    let sql = match column {
        "child_block_count" => "SELECT child_block_count FROM pages_cache WHERE page_id = ?",
        "inbound_link_count" => "SELECT inbound_link_count FROM pages_cache WHERE page_id = ?",
        other => panic!("page_count_column: unknown column {other}"),
    };
    sqlx::query_scalar::<_, i64>(sql)
        .bind(page_id)
        .fetch_optional(pool)
        .await
        .expect("pages_cache count read-back")
        .unwrap_or(0)
}

/// One block's materialised `blocks.page_id`, or `None` when the block has no
/// owning page (or no row). #3886: B6's move driver reads this before and after
/// each move, exactly as the LOCAL move command does, so it can feed
/// production's own `move_same_page_hint` instead of hard-coding the hint.
async fn block_page_id(pool: &SqlitePool, block_id: &str) -> Option<String> {
    // dynamic-sql: test-only harness read-back (not a production query path)
    sqlx::query_scalar::<_, Option<String>>("SELECT page_id FROM blocks WHERE id = ?")
        .bind(block_id)
        .fetch_optional(pool)
        .await
        .expect("page_id read-back")
        .flatten()
}

/// Whether a block is currently tombstoned. B6's move driver reads this
/// AFTER the apply, exactly as the LOCAL move command does, so the hint it
/// feeds `move_same_page_hint` carries the same "did #4112's sweep fire?" proof
/// production carries — rather than hard-coding `false` and modelling a
/// narrowing production would not take.
async fn block_is_tombstoned(pool: &SqlitePool, block_id: &str) -> bool {
    // dynamic-sql: test-only harness read-back (not a production query path)
    sqlx::query_scalar::<_, Option<i64>>("SELECT deleted_at FROM blocks WHERE id = ?")
        .bind(block_id)
        .fetch_optional(pool)
        .await
        .expect("deleted_at read-back")
        .flatten()
        .is_some()
}

/// Rows currently in `page_link_cache`. Used only by B6's non-vacuity
/// tracking (the PEAK across the chain — a chain may add a link and then edit
/// or delete it away, so the end-of-chain count is not evidence of what the
/// oracle observed mid-chain). The oracle itself never reads this count.
async fn page_link_cache_rows(pool: &SqlitePool) -> i64 {
    // dynamic-sql: test-only harness read-back (not a production query path)
    sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM page_link_cache")
        .fetch_one(pool)
        .await
        .expect("page_link_cache row count")
}

/// Does this op defer its `pages_cache` count maintenance to the background
/// `RebuildPagesCacheCounts` task?
///
/// `maintain_pages_cache_counts_after_op` returns early for every COHORT op
/// and `materializer::dispatch` enqueues the rebuild instead; a
/// `space` op re-homes the whole page group the same way. A driver
/// that skipped the deferred pass would be asserting against an un-settled
/// state; one that ran it after EVERY op would let the full-table rebuild
/// repair the synchronous arms and mask their bugs. So it runs exactly where
/// production runs it.
fn defers_pages_cache_counts(payload: &OpPayload) -> bool {
    match payload {
        OpPayload::DeleteBlock(_) | OpPayload::RestoreBlock(_) | OpPayload::PurgeBlock(_) => true,
        OpPayload::SetProperty(p) => p.key == SPACE_PROPERTY_KEY,
        OpPayload::DeleteProperty(p) => p.key == SPACE_PROPERTY_KEY,
        _ => false,
    }
}

proptest! {
    #![proptest_config(ProptestConfig { cases: B6_CASES, .. ProptestConfig::default() })]

    /// **B6 — reconciliation oracle.** After EVERY op of a random
    /// chain driven through the production apply path, the derived state must
    /// equal an independent from-base rebuild.
    ///
    /// This is the reconciliation gate: `pages_cache`'s two aggregate columns are
    /// hand-maintained per `PreOpState` arm, and until now nothing recomputed
    /// them from `blocks` + `block_links` and diffed the result. The oracle
    /// (`crate::reconciliation_oracle`) folds both columns in Rust over raw row
    /// dumps, sharing no code with the correlated-subquery UPDATE it audits.
    ///
    /// Asserting per-op rather than once at the end is deliberate: the first
    /// divergence then names the op that caused it, which is the whole point of
    /// an oracle over a generated sequence.
    #[test]
    fn b6_derived_state_reconciles_with_a_from_base_rebuild(
        sketches in op_chain_strategy(CHAIN_LEN),
    ) {
        let rt = Runtime::new().unwrap();
        rt.block_on(async {
            let state = &agaric_engine::loro::shared::LoroState::new();

            let (pool, _dir) = fresh_pool("b6").await;
            seed_space_row(&pool, SPACE_ID).await;
            // The second space a generated `SetProperty(space)` can
            // migrate the page group into, and the `date/…` tag the retained
            // tag edges point at.
            seed_space_row(&pool, SPACE_2_ID).await;
            seed_page_via_engine(&pool, state, HARNESS_DEVICE).await;
            seed_link_target_page(&pool).await;
            seed_tag(&pool).await;

            // Seed the `pages_cache` ROWS the way production does — via the
            // title/orphan rebuild, which inserts one row per live page block
            // and leaves both count columns at their DEFAULT 0. Without rows
            // there is nothing for the count arms to maintain and the oracle
            // would pass vacuously.
            agaric_store::cache::rebuild_pages_cache(&pool)
                .await
                .expect("seed pages_cache rows");

            // Same reason, for `fts_blocks` (#3345 Artefact 8): the three
            // seeds are written into `blocks` directly rather than through the
            // command path, so no dispatch task ever fired for them and the
            // index would start empty. `rebuild_fts_index` is production's own
            // vault-wide maintainer — the `RebuildFtsIndex` task, and what boot
            // runs — so this seeds the index the way production would, without
            // teaching the harness the membership rule. Only the SEEDS are
            // covered by it; every chain op below is still indexed solely by
            // whatever `invalidations_for_op` asks for.
            agaric_store::fts::rebuild_fts_index(&pool)
                .await
                .expect("seed the fts_blocks index");

            let fallback_before = sql_only_fallback::count();

            // `prepare_chain_b5` — tags retained (remapped onto the
            // seeded date tag) and `SetProperty(space)` retained (re-targeted
            // onto PAGE_ID), so the chain can reach `block_tags`, the date
            // columns and a `blocks.space_id` migration.
            let payloads = inject_link_tokens(prepare_chain_b5(resolve_chain(&sketches)));
            // What this particular chain is CAPABLE of driving. Used below to
            // turn "the oracle was green" into "the oracle was green about
            // something", per column.
            let chain_creates = payloads
                .iter()
                .filter(|p| matches!(p, OpPayload::CreateBlock(_)))
                .count();
            // A link token written while the page group sits in
            // SPACE_2_ID can never become an edge — LINK_PAGE_ID stays in
            // SPACE_ID and `reindex_block_links_conn` drops cross-space
            // targets — so only tokens written while the group is in SPACE_ID
            // count towards what this chain can drive. Edges written before a
            // migration survive it (nothing re-indexes an unchanged block), so
            // the PEAK counters below still see them.
            //
            // #3345 Artefact 9 rides the SAME walk: `chain_derived_spaces` is
            // how many spaces the chain carries a DERIVED row through — the
            // space the group sits in at each create, plus every space a
            // migration moves an already-created block into. A migration
            // before the first create moves nothing the oracle audits, so it
            // reads as one space.
            let (chain_links, chain_derived_spaces) = {
                let mut current_space = SPACE_ID;
                let mut n = 0usize;
                let mut derived_spaces: BTreeSet<&str> = BTreeSet::new();
                for p in &payloads {
                    match p {
                        OpPayload::SetProperty(sp) if sp.key == SPACE_PROPERTY_KEY => {
                            current_space = sp
                                .value_ref
                                .as_ref()
                                .map_or(SPACE_ID, |r| if r.as_str() == SPACE_2_ID { SPACE_2_ID } else { SPACE_ID });
                            if !derived_spaces.is_empty() {
                                derived_spaces.insert(current_space);
                            }
                        }
                        OpPayload::CreateBlock(c) => {
                            derived_spaces.insert(current_space);
                            if c.content.contains(LINK_PAGE_ID) && current_space == SPACE_ID {
                                n += 1;
                            }
                        }
                        OpPayload::EditBlock(e)
                            if e.to_text.contains(LINK_PAGE_ID) && current_space == SPACE_ID =>
                        {
                            n += 1;
                        }
                        _ => {}
                    }
                }
                (n, derived_spaces.len())
            };

            let chain_moves = payloads
                .iter()
                .filter(|p| matches!(p, OpPayload::MoveBlock(_)))
                .count();
            // What the chain can drive on the artefacts that still have
            // no oracle — a date column write and a tag edge.
            let chain_date_sets = payloads
                .iter()
                .filter(|p| matches!(p, OpPayload::SetProperty(sp)
                    if sp.key == "due_date" || sp.key == "scheduled_date"))
                .count();
            let chain_tag_adds = payloads
                .iter()
                .filter(|p| matches!(p, OpPayload::AddTag(_)))
                .count();

            let mut peak_child_count: i64 = 0;
            let mut peak_inbound_count: i64 = 0;
            let mut peak_page_link_rows: i64 = 0;
            let mut page_link_maintainers_run: usize = 0;
            let mut fts_maintainers_run: usize = 0;
            let mut same_page_move_hints: usize = 0;
            let mut peak_date_rows: i64 = 0;
            let mut peak_tag_edges: i64 = 0;
            let mut peak_derived_space_rows: i64 = 0;
            let mut derived_spaces_seen: BTreeSet<String> = BTreeSet::new();
            let mut space_maintainers_run: usize = 0;

            let mut driver = ChainDriver::new(HARNESS_DEVICE);
            for (index, payload) in payloads.into_iter().enumerate() {
                let op_type = payload.op_type().as_str();
                let deferred = defers_pages_cache_counts(&payload);
                // Model the LOCAL move command's `move_same_page` hint
                // instead of always passing `None`. Until now B6 drove every op
                // with `None`/`None`, so the `Some(true)` branch — the one that
                // actually SKIPS work — was never audited by the oracle at all,
                // and the bug that hid there (a page-less reparent moves the
                // `COALESCE(page_id, parent_id, id)` roll-up key while `page_id`
                // stays NULL) could not surface. The hint is computed by calling
                // production's OWN `move_same_page_hint` on the moved root's
                // `page_id` before and after the apply — the same two reads
                // `move_ops.rs` performs — rather than by re-deriving the rule
                // here, so the rule cannot drift out of sync with a mirror kept
                // in test code. It does NOT follow that every weakening of that
                // function reddens B6: `prepare_chain` puts every chain block
                // under `PAGE_ID`, so B6 generates no PAGE-LESS move and
                // reverting the hint to its pre-#3886 `old == new` form leaves
                // this property green — that shape is pinned by the dedicated
                // `*_3886` tests. What B6 adds is coverage of the skip WHEN
                // TAKEN.
                let moved_block = match &payload {
                    OpPayload::MoveBlock(m) => Some(m.block_id.to_string()),
                    _ => None,
                };
                let page_id_before = match &moved_block {
                    Some(id) => block_page_id(&pool, id).await,
                    None => None,
                };
                let record = driver.drive(&pool, state, payload).await;
                let move_same_page = match &moved_block {
                    Some(id) => {
                        let after = block_page_id(&pool, id).await;
                        Some(crate::materializer::move_same_page_hint(
                            page_id_before.as_deref(),
                            after.as_deref(),
                            block_is_tombstoned(&pool, id).await,
                        ))
                    }
                    None => None,
                };
                if move_same_page == Some(true) {
                    same_page_move_hints += 1;
                }

                // Every settle below fails through `TestCaseError` rather than
                // `.expect`: a dispatch-table error (an unparseable payload, a
                // maintainer that errors) is then a counter-example proptest can
                // SHRINK to the op that caused it, instead of a panic that
                // reports the whole 14-op chain.
                let settle_failed = |what: &str, e: AppError| {
                    TestCaseError::fail(format!("{what} at op #{index} ({op_type}): {e}"))
                };
                if deferred {
                    // Production's deferred cohort pass — the DECREMENT arm.
                    crate::reconciliation_oracle::settle_deferred_pages_cache_counts(&pool)
                        .await
                        .map_err(|e| settle_failed("deferred pages_cache count pass", e))?;
                }

                // `page_link_cache` has NO synchronous arm — its
                // only maintainers are background tasks the DISPATCH TABLE
                // decides to enqueue. Ask production's table which ones this op
                // needs and run exactly those, with the hints this driver's
                // path carries: `None` for `block_type_hint` (remote replay /
                // inbound sync / boot never carry it) and, since #3886, the
                // LOCAL move command's `move_same_page` hint for moves. An arm
                // that forgets to enqueue `ReindexBlockLinks` therefore runs
                // nothing and the oracle sees the missing roll-up row, instead
                // of a hand-written settle list quietly repairing it.
                page_link_maintainers_run +=
                    crate::reconciliation_oracle::settle_page_link_cache_for_op(
                        &pool, &record, None, move_same_page,
                    )
                    .await
                    .map_err(|e| settle_failed("page_link_cache fan-out", e))?;

                // #3345 Artefact 8: `fts_blocks` has no synchronous arm either
                // — the same dispatch table decides whether the four FTS tasks
                // that are its only writers get enqueued. Ask that table and
                // run exactly what it names, so an arm that forgets
                // `UpdateFtsBlock` leaves the block unsearchable and the oracle
                // reports it, instead of a fixed settle list quietly indexing
                // it anyway.
                fts_maintainers_run +=
                    crate::reconciliation_oracle::settle_fts_for_op(&pool, &record, None)
                        .await
                        .map_err(|e| settle_failed("fts_blocks fan-out", e))?;

                // The driver no longer stamps `blocks.space_id`,
                // so production's own writers are the only ones: the apply
                // kernel's in-tx stamp from the owning page
                // (`maintain_pages_cache_counts_after_op`'s Create arm) and
                // the post-commit `SetBlockPageId` re-stamp. Same rule for the
                // latter: ask the dispatch table, run what it names. See
                // `settle_block_space_ids_for_op` for why skipping either ONE
                // of the two writers leaves this property green.
                space_maintainers_run +=
                    crate::reconciliation_oracle::settle_block_space_ids_for_op(
                        &pool, &record, None,
                    )
                    .await
                    .map_err(|e| settle_failed("space_id fan-out", e))?;

                let context = format!("op #{index} ({op_type})");
                if let Some(report) =
                    crate::reconciliation_oracle::reconciliation_failure(&pool, &context).await
                {
                    prop_assert!(false, "{}", report);
                }

                peak_child_count = peak_child_count.max(page_count_column(&pool, PAGE_ID, "child_block_count").await);
                peak_inbound_count =
                    peak_inbound_count.max(page_count_column(&pool, LINK_PAGE_ID, "inbound_link_count").await);
                peak_page_link_rows = peak_page_link_rows.max(page_link_cache_rows(&pool).await);
                // Peaks, not end-of-chain values — a later
                // DeleteProperty / RemoveTag / migration back can undo each.
                // `TestCaseError` for the same reason as the three settles
                // above: a failure here shrinks to the op that caused it
                // instead of aborting the whole run at full chain length.
                let now = crate::reconciliation_oracle::oracle_coverage(&pool)
                    .await
                    .map_err(|e| TestCaseError::fail(format!("per-op oracle coverage: {e}")))?;
                peak_date_rows = peak_date_rows.max(now.date_column_rows);
                peak_tag_edges = peak_tag_edges.max(now.block_tag_edges);
                peak_derived_space_rows = peak_derived_space_rows.max(now.derived_space_rows);
                // The fold's VALUES, unioned across the chain: the one page
                // group is in exactly one space at any op, so a per-op peak of
                // `distinct_block_spaces` can never exceed 1 here.
                let derived = crate::reconciliation_oracle::rebuild_block_space_ids_from_base(&pool)
                    .await
                    .map_err(|e| settle_failed("space_id from-base fold", e))?;
                derived_spaces_seen.extend(derived.into_values().filter_map(|d| d.space_id));
            }

            // ENGINE-PATH GUARD: no op silently degraded to sql_only.
            prop_assert_eq!(
                sql_only_fallback::count() - fallback_before,
                0,
                "an op took the SQL-only FALLBACK — the test is false-green (not the engine path)"
            );
            assert_projected_tables(&pool, &state.registry, "B6 end of chain").await?;

            // NON-VACUITY: a green oracle over an empty artefact observes
            // nothing. Four live pages were seeded (the two space blocks, the
            // rooting page, the link target), so the count columns the oracle
            // diffs must actually exist.
            let coverage = crate::reconciliation_oracle::oracle_coverage(&pool)
                .await
                .expect("oracle coverage");
            prop_assert!(
                coverage.pages_cache_rows >= 4,
                "pages_cache must hold the seeded pages for the oracle to observe anything, got {:?}",
                coverage
            );
            // #3654 row membership: the key-set diff is only meaningful if the
            // from-base rebuild actually produced a non-empty set. Four live
            // page blocks were seeded (two spaces, rooting page, link target);
            // the chain's ops are all `content`-typed, so production's
            // `RebuildPagesCache` is narrowed out of their task sets (#2037
            // pt2) and membership must hold with NO settle — a stray cache-row
            // delete (an over-broad FK cascade, a bad orphan sweep) fires here.
            prop_assert!(
                coverage.live_page_blocks >= 4,
                "the row-membership rebuild folded fewer than the 4 seeded live page \
                 blocks, so the key-set diff compared near-empty sets, got {:?}",
                coverage
            );
            // #3654 page ownership: every page owns itself by DB CHECK, so a
            // fixture where nothing is owned by ANOTHER page makes the
            // parent_id walk a no-op and the ownership diff self-evident. A
            // chain that created blocks must leave at least one block whose
            // owner the walk had to climb to.
            prop_assert!(
                chain_creates == 0 || coverage.blocks_owned_by_another_page > 0,
                "chain created {} blocks under PAGE_ID but no block is structurally owned \
                 by another page — the ownership walk never climbed, so the oracle \
                 compared self-ownership against a DB CHECK",
                chain_creates
            );
            // Rows alone are not enough: both audited columns must actually
            // leave their DEFAULT 0 at some point in a chain that can move
            // them, or the oracle is diffing 0 against 0. This is what stops
            // the assertion from silently becoming unreachable if a future
            // harness change drops link injection or re-anchors creates.
            prop_assert!(
                chain_creates == 0 || peak_child_count > 0,
                "chain created {} blocks under PAGE_ID but pages_cache.child_block_count \
                 never left 0 — the oracle diffed 0 against 0",
                chain_creates
            );
            prop_assert!(
                chain_links == 0 || peak_inbound_count > 0,
                "chain wrote {} link tokens at LINK_PAGE_ID but its \
                 pages_cache.inbound_link_count never left 0 — the oracle diffed 0 against 0",
                chain_links
            );
            // #3296 page_link_cache non-vacuity, in three independent places so
            // no single harness regression can quietly empty the artefact:
            //
            //  1. production's fan-out table asked for at least one link
            //     maintainer across the chain (zero would mean the settle was a
            //     no-op loop and the roll-up was never even attempted);
            //  2. the from-base rebuild folded at least one edge (a zero here
            //     means the key-set diff compared `{}` against `{}`);
            //  3. the maintained table actually held rows at some point (a zero
            //     while (2) is non-zero is the bug itself, not vacuity —
            //     and it fails as a DIVERGENCE above, before reaching here).
            //
            // Two honest limits on what (1)-(3) prove, measured rather than
            // assumed (64-case instrumented run: 40/68 chains carried a link
            // token, and every one of those materialised a row):
            //
            //  * Check (1) is near-tautological POST-#3296: every create and
            //    every edit now enqueues `ReindexBlockLinks` unconditionally,
            //    so any chain with a link token satisfies it trivially. It is a
            //    future-proofing backstop against a later arm dropping the
            //    task, not an independent third observation.
            //  * This generator only ever reaches ONE `(source_page, target)`
            //    key — every chain block lives on `PAGE_ID` and the only link
            //    target is `LINK_PAGE_ID` — so `peak_page_link_rows` never
            //    exceeds 1. B6 therefore exercises `edge_count` and the three
            //    flags on a single row, and NEVER multi-page aggregation, the
            //    nested-page boundary, or the `COALESCE(page_id, parent_id,
            //    id)` attribution chain. Those come only from the hand-written
            //    `page_link_cache_reconciles_and_reports_an_unmaintained_rollup`
            //    in `reconciliation_oracle/tests.rs`. Do not read a green B6 as
            //    broad page-link coverage.
            prop_assert!(
                chain_links == 0 || page_link_maintainers_run > 0,
                "chain wrote {} link tokens but production's fan-out table asked for ZERO \
                 page_link_cache maintainers across the whole chain — the roll-up was never \
                 maintained, so the oracle audited an artefact nothing writes (#3296)",
                chain_links
            );
            // #3886 non-vacuity for the HINT itself. Every chain block lives
            // under `PAGE_ID`, so every generated move keeps a real, unchanged
            // `page_id` and `move_same_page_hint` returns true by construction —
            // which means a chain that moved anything must have driven the
            // `Some(true)` branch, the one that SKIPS `RebuildPageLinkCache`. A
            // zero here would mean the oracle is back to auditing only the
            // conservative fan-out: exactly the blind spot that let #3886 sit
            // undetected behind a green B6.
            prop_assert!(
                chain_moves == 0 || same_page_move_hints > 0,
                "chain drove {} moves but production's move_same_page_hint never \
                 returned true, so the #2700 skip branch went unaudited (#3886)",
                chain_moves
            );
            prop_assert!(
                chain_links == 0 || coverage.page_link_edges > 0 || peak_page_link_rows > 0,
                "chain wrote {} link tokens at LINK_PAGE_ID but no page_link_cache edge was \
                 ever folded from base OR materialised — the page-link diff compared empty \
                 against empty, got {:?}",
                chain_links,
                coverage
            );
            // #3345 Artefact 8 non-vacuity, the same three independent places
            // the page-link artefact uses:
            //
            //  1. production's fan-out table asked for at least one FTS
            //     maintainer (zero would mean the settle was a no-op loop and
            //     the index was never even attempted);
            //  2. the from-base rebuild folded at least one indexable block (a
            //     zero means the membership diff compared `{}` against `{}`);
            //  3. the maintained index actually held rows.
            //
            // The chain seeds three live titled pages, so (2) and (3) hold with
            // no ops at all; (1) needs a create.
            //
            // What B6 does NOT reach, stated so a green run is not over-read:
            // every generated block is `block_type: "content"`, and the seeded
            // pages and tag are never edited, so no chain renames a tag or
            // retitles a page. The `ReindexFtsReferences` propagation arm —
            // where a stale `stripped` outlives the name it resolved — is
            // exercised only by
            // `fts_index_reports_a_stale_reference_after_a_rename_3345` in
            // `reconciliation_oracle/tests.rs`.
            prop_assert!(
                chain_creates == 0 || fts_maintainers_run > 0,
                "chain created {} blocks but production's fan-out table asked for ZERO \
                 fts_blocks maintainers across the whole chain — the index was never \
                 maintained, so the oracle audited an artefact nothing writes",
                chain_creates
            );
            prop_assert!(
                coverage.fts_indexable_blocks >= 3,
                "the FTS rebuild folded fewer than the 3 seeded live blocks with content, \
                 so the index membership diff compared near-empty sets, got {:?}",
                coverage
            );
            prop_assert!(
                coverage.fts_blocks_rows >= 3,
                "fts_blocks must hold the seeded blocks for the oracle to observe anything, got {:?}",
                coverage
            );
            // #4679 non-vacuity for the two inputs it made reachable. What is
            // pinned is that the GENERATOR produces them, so the oracles over
            // them (`block_tags` against the engine) cannot pass
            // unconditionally the way they would have before:
            //
            //  * a date op leaves a non-NULL `due_date` / `scheduled_date`
            //    column (before #4679 it projected a column CLEAR, so this
            //    peak was provably 0 on every chain);
            //  * a tag op leaves a `block_tags` row (before #4679 B6 dropped
            //    every tag op).
            prop_assert!(
                chain_date_sets == 0 || peak_date_rows > 0,
                "chain set a reserved date key {} times but no live block ever carried a \
                 non-NULL due_date/scheduled_date — the date op projected a column clear",
                chain_date_sets
            );
            prop_assert!(
                chain_tag_adds == 0 || peak_tag_edges > 0,
                "chain added {} tag edges but block_tags never held a row",
                chain_tag_adds
            );
            // #3345 Artefact 9 non-vacuity, from the SAME fold the oracle
            // diffs: the rebuild assigned at least one chain block a space (a
            // zero means the diff compared `{}` against `{}`), and when the
            // chain both created a block and migrated the group with one
            // present, the folded values were seen in BOTH spaces. Per-op
            // `distinct_block_spaces` cannot say the latter — one page group
            // is in one space at a time — hence the union across the chain.
            prop_assert!(
                chain_creates == 0 || peak_derived_space_rows > 0,
                "chain created {} blocks but the from-base space fold never assigned any of \
                 them a space — the space_id diff compared empty against empty",
                chain_creates
            );
            prop_assert!(
                chain_derived_spaces < 2 || derived_spaces_seen.len() > 1,
                "chain blocks were carried through {} spaces but the from-base fold only ever \
                 assigned {:?} — the migration never reached a derived row",
                chain_derived_spaces,
                derived_spaces_seen
            );
            prop_assert!(
                chain_creates == 0 || space_maintainers_run > 0,
                "chain created {} blocks but production's fan-out table asked for ZERO \
                 SetBlockPageId tasks — the post-commit space re-stamp was never run, so \
                 the settle audited nothing",
                chain_creates
            );
            Ok(())
        })?;
    }
}

proptest! {
    #![proptest_config(ProptestConfig { cases: B3_CASES, .. ProptestConfig::default() })]

    /// **B3 — idempotent boot-replay.** The same op chain re-applied from a
    /// fresh boot (a cleared engine + a fresh DB, re-driven through the
    /// production `apply_op_tx` engine path) yields byte-identical materialized
    /// SQL `(parent_id, position)` for every block. A reprojection bug that
    /// depended on residual engine/SQL state from the first apply (rather than
    /// the op log alone — a #891-class divergence) would surface here.
    #[test]
    fn b3_boot_replay_is_idempotent(
        sketches in op_chain_strategy(CHAIN_LEN),
    ) {
        let rt = Runtime::new().unwrap();
        rt.block_on(async {
            let state = &agaric_engine::loro::shared::LoroState::new();

            // Resolve the op chain ONCE so both boots replay the IDENTICAL
            // payloads (same block ULIDs) — `resolve_chain` mints a fresh ULID
            // pool per call, so resolving twice would produce different ids and
            // the comparison would be meaningless.
            let payloads = prepare_chain(resolve_chain(&sketches));

            // --- First boot: apply the chain through the live pipeline. ---
            state.registry.clear();
            let (pool_a, _dir_a) = fresh_pool("b3a").await;
            seed_space_row(&pool_a, SPACE_ID).await;
            seed_page_via_engine(&pool_a, state, HARNESS_DEVICE).await;

            let fallback_before = sql_only_fallback::count();
            let mut driver_a = ChainDriver::new(HARNESS_DEVICE);
            for payload in payloads.clone() {
                driver_a.drive(&pool_a, state, payload).await;
            }
            prop_assert_eq!(
                sql_only_fallback::count() - fallback_before,
                0,
                "B3 first boot took the SQL-only fallback"
            );
            let first = read_block_positions(&pool_a).await;
            assert_projected_tables(&pool_a, &state.registry, "B3 first boot").await?;

            // --- Fresh boot: a clean DB + a CLEARED engine, then re-apply the
            //     SAME resolved op chain in seq order through the production
            //     engine apply path. This models a boot that rebuilds the
            //     per-space engine tree and re-materializes SQL from the op log,
            //     from scratch. A #891-class reprojection bug whose outcome
            //     depended on residual engine/SQL state from the first apply (as
            //     opposed to the op log alone) would surface here as a mismatch.
            //
            //     We re-drive through `append_and_apply` (the real `apply_op_tx`
            //     engine path) rather than `replay_unmaterialized_ops`: the
            //     foreground-only boot-replay walk runs no deferred
            //     space-propagation task mid-walk, so for this synthetic
            //     non-`is_space` page the replayed child ops cannot resolve a
            //     space in-line and would silently fall to the SQL-only fallback
            //     — making the comparison apply-path-vs-fallback, not a genuine
            //     idempotency check. Driving both boots through the identical
            //     engine path keeps the property honest (and the per-case
            //     fallback-count guard below proves neither boot degraded).
            state.registry.clear();
            let (pool_b, _dir_b) = fresh_pool("b3b").await;
            seed_space_row(&pool_b, SPACE_ID).await;
            seed_page_via_engine(&pool_b, state, HARNESS_DEVICE).await;

            let replay_fallback_before = sql_only_fallback::count();
            let mut driver_b = ChainDriver::new(HARNESS_DEVICE);
            for payload in payloads {
                driver_b.drive(&pool_b, state, payload).await;
            }
            prop_assert_eq!(
                sql_only_fallback::count() - replay_fallback_before,
                0,
                "B3 fresh boot took the SQL-only fallback"
            );

            let replayed = read_block_positions(&pool_b).await;
            assert_projected_tables(&pool_b, &state.registry, "B3 fresh boot").await?;

            prop_assert_eq!(
                first,
                replayed,
                "boot-replay produced different materialized SQL state than the live apply"
            );
            Ok(())
        })?;
    }
}

proptest! {
    #![proptest_config(ProptestConfig { cases: B4_CASES, .. ProptestConfig::default() })]

    /// **B4 — two-peer convergence to identical SQL.** Two peers each apply
    /// their own random chain through the production engine path and each edits
    /// [`SHARED_ID`], the one block both write, then exchange
    /// full snapshots through the production inbound-sync path
    /// (`apply_remote` → `import_and_project`, then the fan-out a session runs
    /// after an import). After both peers have imported the other's snapshot,
    /// their SQL `blocks` rows and `block_links` must be identical for every
    /// block, as the import left them: the test reprojects nothing itself.
    /// This is the #891-class merge property the engine-only convergence
    /// proptests cannot see (they never reproject SQL).
    #[test]
    fn b4_two_peer_snapshot_exchange_converges_sql(
        sketches_a in op_chain_strategy(CHAIN_LEN),
        sketches_b in op_chain_strategy(CHAIN_LEN),
        shared_a in "[a-z]{0,8}",
        shared_b in "[a-z]{0,8}",
    ) {
        let rt = Runtime::new().unwrap();
        rt.block_on(async {
            let state = &agaric_engine::loro::shared::LoroState::new();

            // --- Shared common ancestor: the rooting page, created ONCE. ---
            // Both peers start from this same base snapshot so the page node has
            // ONE Loro identity across peers. Without a shared base, each peer
            // would create its own page node with the same id but a different
            // (peer, counter) — an own-peer fork that `apply_remote`
            // answers with SnapshotFallbackRequested instead of merging.
            let base = build_base_snapshot(state).await;

            // --- Each peer applies its OWN chain on top of the shared base,
            //     under a DISTINCT device id (⇒ distinct Loro peer id). ---
            // Each peer's edit of the shared block names a link target of its
            // own, so the merged block owes both edges.
            let edit_a = format!("{shared_a} [[{LINK_PAGE_ID}]]");
            let edit_b = format!("{shared_b} (({PAGE_ID}))");
            let snap_a =
                build_peer_snapshot(state, "b4a", "peer-A", &base, &sketches_a, &edit_a).await?;
            let snap_b =
                build_peer_snapshot(state, "b4b", "peer-B", &base, &sketches_b, &edit_b).await?;

            // --- Peer A's final pool: import A then B through apply_remote. ---
            let (pool_a, _dir_a) = fresh_pool("b4-final-a").await;
            seed_space_row(&pool_a, SPACE_ID).await;
            seed_link_target_page(&pool_a).await;
            let mat_a = Materializer::new(pool_a.clone());
            merge_snapshot(&pool_a, &mat_a, "peer-A", &snap_a).await?;
            merge_snapshot(&pool_a, &mat_a, "peer-A", &snap_b).await?;

            // --- Peer B's final pool: import B then A through apply_remote. ---
            let (pool_b, _dir_b) = fresh_pool("b4-final-b").await;
            seed_space_row(&pool_b, SPACE_ID).await;
            seed_link_target_page(&pool_b).await;
            let mat_b = Materializer::new(pool_b.clone());
            merge_snapshot(&pool_b, &mat_b, "peer-B", &snap_b).await?;
            merge_snapshot(&pool_b, &mat_b, "peer-B", &snap_a).await?;
            let (reg_a, reg_b) = (&mat_a.loro_state().registry, &mat_b.loro_state().registry);
            assert_projected_tables(&pool_a, reg_a, "B4 peer A after both imports").await?;
            assert_projected_tables(&pool_b, reg_b, "B4 peer B after both imports").await?;

            let a_blocks = read_blocks_full(&pool_a).await;
            let b_blocks = read_blocks_full(&pool_b).await;
            prop_assert_eq!(
                &a_blocks,
                &b_blocks,
                "two peers diverged on blocks (parent/position/content/deleted_at) after \
                 snapshot exchange"
            );
            let shared_content = a_blocks
                .iter()
                .find(|row| row.0 == SHARED_ID)
                .and_then(|row| row.3.clone());
            prop_assert!(
                [format!("{edit_a}{edit_b}"), format!("{edit_b}{edit_a}")]
                    .map(Some)
                    .contains(&shared_content),
                "the block both peers edited must hold both edits whole, got {:?}",
                shared_content
            );

            let a_links = read_block_links(&pool_a).await;
            let b_links = read_block_links(&pool_b).await;
            prop_assert_eq!(
                &a_links,
                &b_links,
                "two peers diverged on block_links after snapshot exchange"
            );
            let shared_links: Vec<_> = a_links
                .iter()
                .filter(|(source, _, _)| source == SHARED_ID)
                .cloned()
                .collect();
            prop_assert_eq!(
                shared_links,
                [(PAGE_ID, "block_ref"), (LINK_PAGE_ID, "page_link")]
                    .map(|(target, kind)| (SHARED_ID.to_owned(), target.to_owned(), kind.to_owned())),
                "the block both peers edited must link to both peers' targets"
            );
            // Every live block whose content names the link page has its
            // edge, so a chain that kept a token compares a table with rows.
            // dynamic-sql: test-only harness seed/readback (not a production query path)
            let naming_the_link_page: Vec<String> = sqlx::query_scalar(
                "SELECT id FROM blocks WHERE deleted_at IS NULL AND instr(content, ?) > 0 \
                 ORDER BY id",
            )
            .bind(format!("[[{LINK_PAGE_ID}]]"))
            .fetch_all(&pool_a)
            .await
            .expect("read the blocks naming the link page");
            let linked_to_the_link_page: Vec<String> = a_links
                .iter()
                .filter(|(_, target, _)| target == LINK_PAGE_ID)
                .map(|(source, _, _)| source.clone())
                .collect();
            prop_assert_eq!(
                linked_to_the_link_page,
                naming_the_link_page,
                "block_links does not hold an edge for exactly the live blocks naming the link page"
            );
            mat_a.shutdown();
            mat_b.shutdown();
            Ok(())
        })?;
    }
}

/// A block of the shared base that BOTH peers edit, so the exchange has a
/// same-block merge to converge on. It starts empty: each peer's edit is then
/// one insert at the start, which a merge keeps whole.
const SHARED_ID: &str = "01HZ0000000000000000SHARED";

/// Build the shared common-ancestor snapshot: a single per-space Loro doc
/// containing the rooting page and [`SHARED_ID`] under it, created on the
/// GLOBAL engine (cleared first) under a dedicated base device id. Both peers
/// import this so each of its blocks has ONE Loro identity across them.
async fn build_base_snapshot(state: &agaric_engine::loro::shared::LoroState) -> Vec<u8> {
    state.registry.clear();
    let (pool, _dir) = fresh_pool("b4-base").await;
    seed_space_row(&pool, SPACE_ID).await;
    seed_page_via_engine(&pool, state, "base-peer").await;
    let space = SpaceId::from_trusted(SPACE_ID);
    let mut guard = state
        .registry
        .for_space(&space, "base-peer")
        .expect("for_space (base export)");
    guard
        .engine_mut()
        .apply_create_block(SHARED_ID, "content", "", Some(PAGE_ID), 1)
        .expect("seed the shared block into the base");
    guard.engine_mut().export_snapshot().expect("export base")
}

/// Apply a peer's chain, then its edit of [`SHARED_ID`] to `shared_edit`, on
/// top of the shared `base` snapshot through the production engine path
/// against the GLOBAL engine (cleared, then re-seeded from `base`) + a
/// throwaway pool, then export the per-space Loro snapshot.
/// The snapshot encodes the shared base PLUS this peer's full op history under
/// its own `device_id` (⇒ its own Loro peer id), which is what makes the two
/// peers' independent edits merge cleanly on cross-import.
async fn build_peer_snapshot(
    state: &agaric_engine::loro::shared::LoroState,
    name: &str,
    device_id: &str,
    base: &[u8],
    sketches: &[agaric_engine::proptest_db_harness::OpKind],
    shared_edit: &str,
) -> Result<Vec<u8>, TestCaseError> {
    state.registry.clear();
    let (pool, _dir) = fresh_pool(name).await;
    seed_space_row(&pool, SPACE_ID).await;
    let space = SpaceId::from_trusted(SPACE_ID);

    // Re-seed the global engine from the shared base, and mirror its blocks
    // into this pool's SQL so child creates and the shared edit resolve a
    // space.
    {
        let mut guard = state
            .registry
            .for_space(&space, device_id)
            .expect("for_space (peer base import)");
        guard.engine_mut().import(base).expect("import base");
    }
    // dynamic-sql: test-only harness seed/readback (not a production query path)
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id, space_id) \
             VALUES (?, 'page', 'page', NULL, 1, ?, ?)",
    )
    .bind(PAGE_ID)
    .bind(PAGE_ID)
    .bind(SPACE_ID)
    .execute(&pool)
    .await
    .expect("seed page row (peer)");
    // dynamic-sql: test-only harness seed/readback (not a production query path)
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id, space_id) \
             VALUES (?, 'content', '', ?, 1, ?, ?)",
    )
    .bind(SHARED_ID)
    .bind(PAGE_ID)
    .bind(PAGE_ID)
    .bind(SPACE_ID)
    .execute(&pool)
    .await
    .expect("seed shared block row (peer)");

    let fallback_before = sql_only_fallback::count();
    let mut payloads = inject_link_tokens(prepare_chain(resolve_chain(sketches)));
    payloads.push(OpPayload::EditBlock(EditBlockPayload {
        block_id: BlockId::from_trusted(SHARED_ID),
        to_text: shared_edit.to_owned(),
        prev_edit: None,
        prior_text: None,
    }));
    let mut driver = ChainDriver::new(device_id);
    for payload in payloads {
        driver.drive(&pool, state, payload).await;
    }
    prop_assert!(
        sql_only_fallback::count() - fallback_before == 0,
        "B4 peer build took the SQL-only fallback"
    );

    let msg = prepare_outgoing_for_pool(&pool, &state.registry, &space, device_id, None)
        .await
        .expect("prepare_outgoing")
        .expect("#1257 freshness gate must not refuse a consistent engine");
    let bytes = match msg {
        LoroSyncMessage::Snapshot { bytes, .. } => bytes,
        LoroSyncMessage::Update { bytes, .. } => bytes,
    };
    Ok(bytes)
}

/// Import a snapshot into `mat`'s per-space engine + project it to `pool`'s
/// SQL through the production inbound-sync path: `apply_remote`, then the
/// fan-out a pull session runs after an import, which is the only writer of
/// `block_links` on this path. The space row must already be registered in
/// `pool` (so `project_block_full_to_sql` can stamp `space_id`).
async fn merge_snapshot(
    pool: &SqlitePool,
    mat: &Materializer,
    device_id: &str,
    bytes: &[u8],
) -> Result<(), TestCaseError> {
    let space = SpaceId::from_trusted(SPACE_ID);
    let msg = LoroSyncMessage::Snapshot {
        protocol_version: LORO_SYNC_PROTOCOL_VERSION,
        space_id: space,
        bytes: bytes.to_vec(),
    };
    let outcome = apply_remote(pool, &mat.loro_state().registry, device_id, msg)
        .await
        .expect("apply_remote");
    match outcome {
        ApplyOutcome::Imported { changed_blocks, .. } => {
            mat.enqueue_inbound_sync_rebuilds(&changed_blocks, &[])
                .await
                .expect("enqueue the inbound fan-out");
            mat.flush_inbound_rebuilds()
                .await
                .expect("flush the inbound fan-out");
            Ok(())
        }
        ApplyOutcome::SnapshotFallbackRequested { reason, .. } => {
            prop_assert!(false, "apply_remote requested snapshot fallback: {reason}");
            unreachable!()
        }
    }
}

proptest! {
    #![proptest_config(ProptestConfig { cases: B5_CASES, .. ProptestConfig::default() })]

    /// **B5 — LOCAL command path == REMOTE (`apply_op_tx`) path.** The Stage-1
    /// safety net for the #2325/#2250 apply-path collapse. Every mutating op is
    /// projected to SQL through two entry points that MUST stay byte-identical:
    ///
    /// * the **LOCAL** command path calls `apply_*_via_loro` directly inside a
    ///   `CommandTx` and deliberately does NOT advance the apply cursor;
    /// * the **REMOTE** / boot-replay path (`apply_op_tx`) dispatches by op_type
    ///   (deserializing an `OpRecord`), advances the cursor, and does
    ///   count-maintenance / cohort capture around the SAME helpers.
    ///
    /// This drives the SAME resolved op chain through BOTH entry points on TWO
    /// independently-seeded pools + freshly-cleared engines (the B3 pattern),
    /// then asserts the projected `blocks` (id / parent_id / position / content
    /// / deleted_at) and `block_properties` rows are identical at the end, and
    /// the `block_links` rows after every op. A create or an edit runs the
    /// kernel on both sides, so the link rows can differ only if the kernel
    /// does not repeat itself; the check that some row exists is what fails
    /// when links stop being written.
    /// Today both entry points funnel into the same `apply_*_via_loro` helpers,
    /// so this pins that equivalence; when Stage 2 collapses the two paths into
    /// one `advance_cursor: bool` function, any accidental divergence (a
    /// cursor/count side-effect leaking into the projection, or a mis-mapped
    /// dispatch arm) fails here. It is not always-true: it round-trips each op
    /// through JSON serialize→deserialize→string-dispatch on the REMOTE side vs
    /// a typed direct call on the LOCAL side, on separate engines/DBs, and
    /// compares the full materialized state. The per-drive fallback-count guards
    /// assert BOTH paths ran on the engine, not the SQL-only fallback (the #891
    /// false-green trap), so the equivalence is genuinely exercised.
    #[test]
    fn b5_local_command_path_matches_remote_apply_op_tx(
        sketches in op_chain_strategy(CHAIN_LEN),
    ) {
        let rt = Runtime::new().unwrap();
        rt.block_on(async {
            let state = &agaric_engine::loro::shared::LoroState::new();

            // Resolve the chain ONCE so both entry points replay the IDENTICAL
            // payloads (same block ULIDs). `resolve_chain` mints a fresh ULID
            // pool per call, so resolving twice would make the comparison
            // meaningless.
            // `prepare_chain_b5` RETAINS AddTag/RemoveTag (remapped
            // to the seeded TAG_ID) so this property covers the tag projection +
            // inheritance fan-out too.
            let payloads = inject_link_tokens(prepare_chain_b5(resolve_chain(&sketches)));
            // A token written before any migration is an edge the moment its
            // op applies: the page group and the link target are both still in
            // SPACE_ID. (One written after a migration may be cross-space,
            // which the reindex drops.)
            let writes_a_link = payloads
                .iter()
                .take_while(|p| !matches!(p, OpPayload::SetProperty(sp) if sp.key == SPACE_PROPERTY_KEY))
                .any(|p| match p {
                    OpPayload::CreateBlock(c) => c.content.contains(LINK_PAGE_ID),
                    OpPayload::EditBlock(e) => e.to_text.contains(LINK_PAGE_ID),
                    _ => false,
                });

            // --- REMOTE path: dispatch via `apply_op_tx`. ---
            state.registry.clear();
            let (pool_remote, _dir_r) = fresh_pool("b5-remote").await;
            seed_space_row(&pool_remote, SPACE_ID).await;
            seed_space_row(&pool_remote, SPACE_2_ID).await;
            seed_page_via_engine(&pool_remote, state, HARNESS_DEVICE).await;
            seed_link_target_page(&pool_remote).await;
            seed_tag(&pool_remote).await;

            let fb_remote = sql_only_fallback::count();
            let mut driver_r = ChainDriver::new(HARNESS_DEVICE);
            // After every op, not once at the end: a later edit or delete
            // takes an edge away again, and the end state alone would then
            // compare two empty tables.
            let mut remote_links = Vec::new();
            for payload in payloads.clone() {
                driver_r.drive(&pool_remote, state, payload).await;
                remote_links.push(read_block_links(&pool_remote).await);
            }
            prop_assert_eq!(
                sql_only_fallback::count() - fb_remote,
                0,
                "B5 REMOTE (apply_op_tx) drive took the SQL-only fallback — not the engine path"
            );
            let remote_blocks = read_blocks_full(&pool_remote).await;
            let remote_props = read_block_properties(&pool_remote).await;
            let remote_tags = read_block_tags(&pool_remote).await;
            let remote_tag_inherited = read_block_tag_inherited(&pool_remote).await;
            assert_projected_tables(&pool_remote, &state.registry, "B5 REMOTE path").await?;

            // --- LOCAL path: `apply_*_via_loro` directly; the kernel for a
            // create or an edit. ---
            state.registry.clear();
            let (pool_local, _dir_l) = fresh_pool("b5-local").await;
            seed_space_row(&pool_local, SPACE_ID).await;
            seed_space_row(&pool_local, SPACE_2_ID).await;
            seed_page_via_engine(&pool_local, state, HARNESS_DEVICE).await;
            seed_link_target_page(&pool_local).await;
            seed_tag(&pool_local).await;

            let fb_local = sql_only_fallback::count();
            let mut driver_l = ChainDriver::new(HARNESS_DEVICE);
            let mut local_links = Vec::new();
            for payload in payloads {
                driver_l.drive_local(&pool_local, state, payload).await;
                local_links.push(read_block_links(&pool_local).await);
            }
            prop_assert_eq!(
                sql_only_fallback::count() - fb_local,
                0,
                "B5 LOCAL command path drive took the SQL-only fallback — not the engine path"
            );
            let local_blocks = read_blocks_full(&pool_local).await;
            let local_props = read_block_properties(&pool_local).await;
            let local_tags = read_block_tags(&pool_local).await;
            let local_tag_inherited = read_block_tag_inherited(&pool_local).await;
            assert_projected_tables(&pool_local, &state.registry, "B5 LOCAL path").await?;

            prop_assert_eq!(
                local_blocks,
                remote_blocks,
                "LOCAL vs REMOTE apply diverged on blocks (parent/position/content/deleted_at)"
            );
            prop_assert_eq!(
                local_props,
                remote_props,
                "LOCAL vs REMOTE apply diverged on block_properties"
            );
            prop_assert!(
                !writes_a_link || remote_links.iter().any(|links| !links.is_empty()),
                "the chain wrote a link token at LINK_PAGE_ID but block_links never held a \
                 row, so the comparison below is of empty tables"
            );
            prop_assert_eq!(
                local_links,
                remote_links,
                "LOCAL vs REMOTE apply diverged on block_links after some op"
            );
            // Tag projection (`block_tags`) + the inheritance
            // fan-out (`block_tag_inherited`, which propagates a parent's tag to
            // its descendant subtree) must be byte-identical between the LOCAL
            // command path and the REMOTE `apply_op_tx` path.
            prop_assert_eq!(
                local_tags,
                remote_tags,
                "LOCAL vs REMOTE apply diverged on block_tags"
            );
            prop_assert_eq!(
                local_tag_inherited,
                remote_tag_inherited,
                "LOCAL vs REMOTE apply diverged on block_tag_inherited (tag inheritance fan-out)"
            );
            Ok(())
        })?;
    }
}

// ---------------------------------------------------------------------------
// Delete/restore LOCAL-vs-REMOTE parity fixture.
// ---------------------------------------------------------------------------

/// A `read_blocks_full` row: `(id, parent_id, position, content, deleted_at)`.
type BlockFullRow = (
    String,
    Option<String>,
    Option<i64>,
    Option<String>,
    Option<i64>,
);

/// One drive's observed outcome, captured for cross-drive comparison.
struct DeleteRestoreObs {
    name: String,
    blocks: Vec<BlockFullRow>,
    links: Vec<(String, String, String)>,
    /// `ApplyEffects` the DeleteBlock apply returned (sorted for comparison).
    del_cohort: Vec<String>,
    del_space: Option<String>,
    /// `ApplyEffects` the RestoreBlock apply returned (sorted).
    restored_cohort: Vec<String>,
    restored_ancestors: Vec<String>,
    /// `blocks.deleted_at` for PARENT/CHILD BETWEEN the delete and the restore.
    post_delete_parent: Option<i64>,
    post_delete_child: Option<i64>,
    /// `blocks.deleted_at` for PARENT/CHILD AFTER the restore.
    post_restore_parent: Option<i64>,
    post_restore_child: Option<i64>,
    /// `sql_only_fallback::count()` delta across the delete+restore region.
    fallback_delta: u64,
    /// `materializer_apply_cursor.materialized_through_seq` after both ops.
    cursor: i64,
}

/// Build a synthetic [`OpRecord`] (the delete/restore ops are minted directly,
/// not appended to the op_log — `apply_op_projected` only reads the record's
/// fields, and a fixed `created_at` makes the stamped `deleted_at` deterministic
/// across the two independent drives).
fn synth_record(
    op_type: &str,
    payload: String,
    seq: i64,
    created_at: i64,
    block_id: &str,
) -> OpRecord {
    OpRecord {
        device_id: HARNESS_DEVICE.to_owned(),
        seq,
        parent_seqs: None,
        hash: String::new(),
        op_type: op_type.to_owned(),
        payload,
        created_at,
        block_id: Some(block_id.to_owned()),
    }
}

async fn deleted_at_of(pool: &SqlitePool, id: &str) -> Option<i64> {
    // dynamic-sql: test-only harness readback (not a production query path)
    sqlx::query_scalar::<_, Option<i64>>("SELECT deleted_at FROM blocks WHERE id = ?")
        .bind(id)
        .fetch_one(pool)
        .await
        .expect("read deleted_at")
}

/// Seed a PAGE -> PARENT -> CHILD hierarchy (identically on an independent pool)
/// and drive `DeleteBlock(PARENT)` then `RestoreBlock(PARENT, <real deleted_at>)`
/// through [`apply_op_projected`] with the given `advance_cursor`, running the
/// returned [`ApplyEffects`] fan-out on the engine exactly as `apply_op` does.
async fn run_delete_restore(
    state: &agaric_engine::loro::shared::LoroState,
    name: &str,
    parent_id: &str,
    child_id: &str,
    delete_ts: i64,
    advance_cursor: bool,
) -> DeleteRestoreObs {
    state.registry.clear();
    let (pool, _dir) = fresh_pool(name).await;
    seed_space_row(&pool, SPACE_ID).await;
    seed_page_via_engine(&pool, state, HARNESS_DEVICE).await;

    // PAGE -> PARENT -> CHILD through the production create path (append +
    // `apply_op_tx` + post-create stamp), identical on both pools. CHILD carries
    // a wiki-link to PAGE so `block_links` is non-empty (a real edge to compare).
    let mut driver = ChainDriver::new(HARNESS_DEVICE);
    driver
        .drive(
            &pool,
            state,
            OpPayload::CreateBlock(CreateBlockPayload {
                block_id: BlockId::from_trusted(parent_id),
                block_type: "content".to_owned(),
                parent_id: Some(BlockId::from_trusted(PAGE_ID)),
                position: Some(0),
                index: None,
                content: String::new(),
            }),
        )
        .await;
    driver
        .drive(
            &pool,
            state,
            OpPayload::CreateBlock(CreateBlockPayload {
                block_id: BlockId::from_trusted(child_id),
                block_type: "content".to_owned(),
                parent_id: Some(BlockId::from_trusted(parent_id)),
                position: Some(0),
                index: None,
                content: format!("[[{PAGE_ID}]]"),
            }),
        )
        .await;

    // Measured AFTER the creates, so only the delete+restore region counts.
    let fallback_before = sql_only_fallback::count();

    // --- DeleteBlock(PARENT) through the collapsed entry point. ---
    let del_record = synth_record(
        "delete_block",
        serde_json::to_string(&DeleteBlockPayload {
            block_id: BlockId::from_trusted(parent_id),
        })
        .unwrap(),
        3,
        delete_ts,
        parent_id,
    );
    let mut tx = pool.begin().await.expect("begin delete");
    let del_effects = apply_op_projected(&mut tx, &del_record, state, advance_cursor)
        .await
        .expect("delete apply_op_projected");
    tx.commit().await.expect("commit delete");

    let post_delete_parent = deleted_at_of(&pool, parent_id).await;
    let post_delete_child = deleted_at_of(&pool, child_id).await;
    // The REAL deleted_at the cascade stamped (== the delete op's created_at),
    // fed back as the restore guard.
    let stamped = post_delete_parent.expect("PARENT must be soft-deleted by DeleteBlock");

    // --- RestoreBlock(PARENT, <real deleted_at>) through the collapsed entry point. ---
    let restore_record = synth_record(
        "restore_block",
        serde_json::to_string(&RestoreBlockPayload {
            block_id: BlockId::from_trusted(parent_id),
            deleted_at_ref: stamped,
        })
        .unwrap(),
        4,
        delete_ts + 1,
        parent_id,
    );
    let mut tx = pool.begin().await.expect("begin restore");
    let restore_effects = apply_op_projected(&mut tx, &restore_record, state, advance_cursor)
        .await
        .expect("restore apply_op_projected");
    tx.commit().await.expect("commit restore");

    let post_restore_parent = deleted_at_of(&pool, parent_id).await;
    let post_restore_child = deleted_at_of(&pool, child_id).await;

    let fallback_delta = sql_only_fallback::count() - fallback_before;
    // dynamic-sql: test-only harness readback (not a production query path)
    let cursor: i64 = sqlx::query_scalar(
        "SELECT materialized_through_seq FROM materializer_apply_cursor WHERE id = 1",
    )
    .fetch_one(&pool)
    .await
    .expect("read apply cursor");

    let sort = |mut v: Vec<String>| {
        v.sort();
        v
    };

    DeleteRestoreObs {
        name: name.to_owned(),
        blocks: read_blocks_full(&pool).await,
        links: read_block_links(&pool).await,
        del_cohort: sort(del_effects.deleted_cohort),
        del_space: del_effects
            .delete_space_id
            .as_ref()
            .map(|s| s.as_str().to_owned()),
        restored_cohort: sort(restore_effects.restored_cohort),
        restored_ancestors: sort(restore_effects.restored_ancestors),
        post_delete_parent,
        post_delete_child,
        post_restore_parent,
        post_restore_child,
        fallback_delta,
        cursor,
    }
}

/// The delete/restore half of the LOCAL-vs-REMOTE collapse guard
/// (the B5 proptest cannot mint a valid runtime `deleted_at_ref`, so this
/// fixture owns delete/restore parity). Drives an identical PAGE->PARENT->CHILD
/// tree through `apply_op_projected` on two independently-seeded pools+engines —
/// `advance_cursor = true` (REMOTE/single-op) on one, `false` (LOCAL) on
/// the other, running the returned `ApplyEffects` cohort fan-out on both — and
/// asserts:
///   * identical `blocks` (incl. the `deleted_at` cascade over CHILD) +
///     `block_links`,
///   * identical returned effects (delete cohort/space, restore cohort/ancestors),
///   * ZERO `sql_only_fallback` delta (delete/restore stay on the engine path),
///   * the cursor advanced ONLY on the `advance_cursor = true` drive, and
///   * the EXPLICIT expected cascade (PARENT+CHILD deleted, then both cleared) on
///     BOTH drives — so it is a correctness test, not merely cross-drive equality.
#[tokio::test]
async fn delete_restore_local_matches_remote() {
    // 26-char digit-only ULIDs for a PAGE -> PARENT -> CHILD tree.
    const PARENT_ID: &str = "01HZ0000000000000000002222";
    const CHILD_ID: &str = "01HZ0000000000000000003333";
    // Fixed delete-op `created_at`: BOTH pools stamp the SAME `deleted_at`, so
    // the deleted_at cascade is byte-comparable across the two drives.
    const DELETE_TS: i64 = 1_900_000_000_000;

    let state = &agaric_engine::loro::shared::LoroState::new();
    let remote = run_delete_restore(state, "dr-remote", PARENT_ID, CHILD_ID, DELETE_TS, true).await;
    let local = run_delete_restore(state, "dr-local", PARENT_ID, CHILD_ID, DELETE_TS, false).await;

    // The collapse invariant: the ONLY permitted difference between the REMOTE
    // (advance_cursor=true) and LOCAL (advance_cursor=false) drives is the apply
    // cursor. Materialized SQL + returned effects must be byte-identical.
    assert_eq!(
        local.blocks, remote.blocks,
        "blocks (incl. deleted_at cascade) diverged LOCAL vs REMOTE"
    );
    assert_eq!(
        local.links, remote.links,
        "block_links diverged LOCAL vs REMOTE"
    );
    assert_eq!(
        local.del_cohort, remote.del_cohort,
        "DeleteBlock cohort diverged LOCAL vs REMOTE"
    );
    assert_eq!(
        local.del_space, remote.del_space,
        "DeleteBlock space diverged LOCAL vs REMOTE"
    );
    assert_eq!(
        local.restored_cohort, remote.restored_cohort,
        "RestoreBlock cohort diverged LOCAL vs REMOTE"
    );
    assert_eq!(
        local.restored_ancestors, remote.restored_ancestors,
        "RestoreBlock ancestors diverged LOCAL vs REMOTE"
    );

    // Neither drive may touch the sql_only fallback — delete/restore must stay on
    // the engine path (the whole point of the collapse; the failure mode).
    assert_eq!(
        remote.fallback_delta, 0,
        "REMOTE delete/restore took an sql_only fallback"
    );
    assert_eq!(
        local.fallback_delta, 0,
        "LOCAL delete/restore took an sql_only fallback"
    );

    // The cursor is the ONE thing that differs: REMOTE advances to the log's
    // head (2, the two creates: the minted delete and restore have no op_log
    // row for it to stand on); LOCAL leaves it at the migration seed (0) so
    // boot replay stays idempotent.
    assert_eq!(
        remote.cursor, 2,
        "REMOTE (advance_cursor=true) must advance the apply cursor"
    );
    assert_eq!(
        local.cursor, 0,
        "LOCAL (advance_cursor=false) must NOT advance the apply cursor"
    );

    // Non-vacuity: the effects carried the WHOLE PARENT+CHILD cohort and a
    // resolved space; no ancestor was deleted so the restored-ancestor set is
    // empty.
    let mut expected_cohort = vec![PARENT_ID.to_owned(), CHILD_ID.to_owned()];
    expected_cohort.sort();
    assert_eq!(
        remote.del_cohort, expected_cohort,
        "delete cohort must be exactly {{PARENT, CHILD}}"
    );
    assert_eq!(
        remote.restored_cohort, expected_cohort,
        "restore cohort must be exactly {{PARENT, CHILD}}"
    );
    assert!(
        remote.restored_ancestors.is_empty(),
        "no ancestor was deleted, so none restored"
    );
    assert_eq!(
        remote.del_space.as_deref(),
        Some(SPACE_ID),
        "delete space must resolve to SPACE_ID"
    );

    // Explicit EXPECTED cascade on BOTH drives (correctness, not just equality):
    // DeleteBlock(PARENT) soft-deletes PARENT *and* CHILD; RestoreBlock clears
    // both.
    for obs in [&remote, &local] {
        assert_eq!(
            obs.post_delete_parent,
            Some(DELETE_TS),
            "{}: PARENT must be soft-deleted",
            obs.name
        );
        assert_eq!(
            obs.post_delete_child,
            Some(DELETE_TS),
            "{}: CHILD must cascade-soft-delete",
            obs.name
        );
        assert_eq!(
            obs.post_restore_parent, None,
            "{}: PARENT must be restored",
            obs.name
        );
        assert_eq!(
            obs.post_restore_child, None,
            "{}: CHILD must cascade-restore",
            obs.name
        );
    }
}
