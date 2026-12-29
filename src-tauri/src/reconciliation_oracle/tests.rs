//! Tests for the reconciliation oracle (extended by #3654).
//!
//! Three things are proved here:
//!
//! 1. **The oracle observes something.** Every test asserts
//!    [`oracle_coverage`] is non-empty for the artefact it claims to cover, so
//!    a green run can never be a green vacuum. The directed tests additionally
//!    build the exact state each artefact exists for: the many-to-one dedup
//!    state (N `attachments` rows → 1 blob file), a page tree in which the
//!    ownership walk actually has to climb, and a `pages_cache` whose key set
//!    is genuinely non-empty.
//! 2. **Both arms of each symmetric pair are covered.** For the blob store
//!    that is `persist_attachment`'s INSERT and `cleanup_orphaned_attachments`'
//!    prune; the generated sequence drives both, in both orders. For row
//!    membership it is the missing row and the extra row; for ownership, a
//!    drifted owner and a lost one.
//! 3. **Each artefact FIRES.** Every artefact here is shown reporting a
//!    divergence with a report that names the row, both values and the owning
//!    arm — an oracle never seen to fail is not yet an oracle.
//!
//! The `pages_cache` COUNT wiring lives with the op-sequence generator it
//! belongs to — `materializer::handlers::apply_reproject_proptest::b6_*`;
//! that harness also carries the non-vacuity assertions for row membership and
//! ownership over generated chains.

use super::*;
use agaric_engine::loro::doc_key::doc_of;

use crate::commands::attachments::{add_attachment_with_bytes_inner, delete_attachment_inner};
use crate::materializer::Materializer;
use agaric_core::ulid::{AttachmentId, BlockId};
use proptest::prelude::*;
use tempfile::TempDir;
use tokio::runtime::Runtime;

const DEV: &str = "reconciliation-oracle-device";

/// Distinct byte payloads the generator draws from. A *small* pool is the
/// point: drawing the same index twice makes the second add DEDUP onto the
/// first add's canonical blob file, which is the many-to-one state
/// (`attachment_blobs` refcount > 1) the artefact exists to manage. A large
/// pool would make every add a fresh blob and the oracle would never see a
/// shared file.
const BYTE_POOL: &[&[u8]] = &[b"alpha-bytes", b"beta-bytes", b"gamma-bytes"];

/// Blocks attachments are attached to. Two are enough to exercise "the same
/// bytes attached to two different blocks", the shape #3259 was about.
const BLOCK_COUNT: usize = 2;

/// A fresh pool plus the TempDir that owns its app-data directory.
async fn test_env() -> (sqlx::SqlitePool, TempDir, Materializer, Vec<BlockId>) {
    let dir = TempDir::new().expect("tempdir");
    let pool = crate::db::init_pool(&dir.path().join("oracle.db"))
        .await
        .expect("init_pool");
    let mat = Materializer::new(pool.clone());
    mat.set_app_data_dir(dir.path().to_path_buf());

    let mut blocks = Vec::new();
    for i in 0..BLOCK_COUNT {
        let id = BlockId::new();
        let position = i64::try_from(i).unwrap_or(0) + 1;
        // dynamic-sql: test-only fixture seed (not a production query path).
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'content', 'holder', NULL, ?)",
        )
        .bind(id.as_str())
        .bind(position)
        .execute(&pool)
        .await
        .expect("seed holder block");
        blocks.push(id);
    }

    seed_fts_index(&pool).await;

    (pool, dir, mat, blocks)
}

/// Seed `fts_blocks` for a fixture that wrote its blocks straight into
/// `blocks` (#3345 Artefact 8).
///
/// No dispatch task ever fired for those rows, so the index would start empty
/// and `reconcile` would correctly report one missing row per block. This runs
/// production's own vault-wide maintainer — the `RebuildFtsIndex` task, and
/// what boot runs — so the FTS artefact starts reconciled and each fixture's
/// assertions stay about their own subject.
async fn seed_fts_index(pool: &sqlx::SqlitePool) {
    agaric_store::fts::rebuild_fts_index(pool)
        .await
        .expect("seed the fts_blocks index");
}

/// Run production's DEFERRED byte/blob reclamation pass — the background
/// `MaterializeTask::CleanupOrphanedAttachments` handler.
///
/// `delete_attachment_inner` and every purge path deliberately leave both the
/// bytes and the `attachment_blobs` row behind: unlinking under
/// a shared blob is only race-free inside the GC, where the reference test and
/// the unlink are colocated. So the settled state is the post-GC state, and a
/// driver asserts reconciliation after this call, not before it.
///
/// This is production code. Breaking its prune turns the oracle red — that is
/// what keeps the DECREMENT arm of the blob store covered rather than assumed.
async fn settle_attachment_gc(pool: &sqlx::SqlitePool, app_data_dir: &std::path::Path) {
    // Settled means the reap window has passed too.
    let attachments = app_data_dir.join("attachments");
    if attachments.exists() {
        crate::materializer::age_past_reap_window(&attachments);
    }
    crate::materializer::cleanup_orphaned_attachments(pool, None, app_data_dir)
        .await
        .expect("cleanup_orphaned_attachments never propagates errors");
}

// ---------------------------------------------------------------------------
// Directed coverage: the many-to-one dedup state the artefact exists for
// ---------------------------------------------------------------------------

/// Two blocks, one set of bytes: the second add must dedup onto the first
/// add's canonical file, so ONE `attachment_blobs` row is referenced by TWO
/// live `attachments` rows. Then drop them one at a time and settle.
///
/// This pins the whole lifecycle of the artefact — refcount 2 → 1 → 0 — and
/// asserts reconciliation at each step, so both the INSERT arm
/// (`persist_attachment`) and the prune arm (`cleanup_orphaned_attachments`)
/// are exercised, and the intermediate refcount-1 state (where an over-eager
/// prune would destroy bytes a survivor still references) is a state the
/// oracle actually visits rather than one it merely could.
#[tokio::test]
async fn blob_refcount_reconciles_across_shared_blob_lifecycle() {
    let (pool, dir, mat, blocks) = test_env().await;
    let app_data_dir = dir.path();

    let first = add_attachment_with_bytes_inner(
        &pool,
        DEV,
        &mat,
        app_data_dir,
        blocks[0].clone(),
        "shared.png".into(),
        "image/png".into(),
        BYTE_POOL[0].to_vec(),
    )
    .await
    .expect("first add");
    let second = add_attachment_with_bytes_inner(
        &pool,
        DEV,
        &mat,
        app_data_dir,
        blocks[1].clone(),
        "shared.png".into(),
        "image/png".into(),
        BYTE_POOL[0].to_vec(),
    )
    .await
    .expect("second add");

    // Precondition, not decoration: without dedup there is no many-to-one
    // state and every assertion below is about a degenerate 1:1 store.
    assert_eq!(
        second.fs_path, first.fs_path,
        "#1993 dedup precondition: the second add of identical bytes must point \
         at the FIRST add's canonical blob file, otherwise this test proves nothing"
    );

    let coverage = oracle_coverage(&pool).await.expect("coverage");
    assert_eq!(
        coverage.attachment_blob_rows, 1,
        "two live rows must share exactly ONE blob row, got {coverage:?}"
    );
    assert_eq!(
        coverage.hashed_attachment_rows, 2,
        "both rows must carry a content_hash, got {coverage:?}"
    );

    assert_reconciled(&pool, "after two adds sharing one blob").await;

    // Refcount 2 -> 1. The blob and its bytes must survive; a prune here is
    // the data-loss shape.
    delete_attachment_inner(&pool, DEV, &mat, app_data_dir, first.id.clone())
        .await
        .expect("delete first");
    settle_attachment_gc(&pool, app_data_dir).await;
    assert_reconciled(&pool, "after dropping one of two referrers, GC settled").await;
    let after_one = oracle_coverage(&pool).await.expect("coverage");
    assert_eq!(
        after_one.attachment_blob_rows, 1,
        "the surviving referrer must keep its blob row alive, got {after_one:?}"
    );
    assert!(
        app_data_dir.join(&second.fs_path).exists(),
        "the surviving row's bytes must still be on disk"
    );

    // Refcount 1 -> 0. Now the blob row MUST be pruned; leaving it is a leak
    // and a stale dedup target pointing at bytes the GC is about to unlink.
    delete_attachment_inner(&pool, DEV, &mat, app_data_dir, second.id.clone())
        .await
        .expect("delete second");
    settle_attachment_gc(&pool, app_data_dir).await;
    assert_reconciled(&pool, "after dropping the last referrer, GC settled").await;
    let after_all = oracle_coverage(&pool).await.expect("coverage");
    assert_eq!(
        after_all.attachment_blob_rows, 0,
        "the last referrer is gone, so the blob row must be pruned, got {after_all:?}"
    );
}

/// The oracle must actually FAIL on a broken blob store, not merely pass on a
/// healthy one. Injecting the divergence directly (rather than by editing a
/// production arm) pins the detector itself: if `reconcile` stopped reading
/// `attachment_blobs`, this test goes green-and-silent and would be caught.
///
/// Both divergence directions are asserted — an orphan blob (a decrement that
/// never happened) and a missing blob (an increment that never happened) — so
/// neither half of the pair can rot into a no-op.
#[tokio::test]
async fn oracle_reports_both_blob_divergence_directions() {
    let (pool, dir, mat, blocks) = test_env().await;
    let app_data_dir = dir.path();

    let row = add_attachment_with_bytes_inner(
        &pool,
        DEV,
        &mat,
        app_data_dir,
        blocks[0].clone(),
        "solo.png".into(),
        "image/png".into(),
        BYTE_POOL[1].to_vec(),
    )
    .await
    .expect("add");
    assert_reconciled(&pool, "healthy single attachment").await;

    // The blob names a file no row references, so the GC unlinks the bytes.
    // dynamic-sql: test-only fault injection (not a production query path).
    sqlx::query("UPDATE attachment_blobs SET on_disk_path = 'attachments/ELSEWHERE'")
        .execute(&pool)
        .await
        .expect("repoint the blob row");
    let moved = reconciliation_failure(&pool, "moved-blob injection")
        .await
        .expect("oracle must report the path no row references");
    assert!(
        moved.contains("attachment_blobs.on_disk_path") && moved.contains("attachments/ELSEWHERE"),
        "expected an on_disk_path divergence, got:\n{moved}"
    );

    // Direction 1 — MISSING blob: a live row carries a hash with no blob row.
    // This is what a `persist_attachment` that forgot its INSERT produces.
    // dynamic-sql: test-only fault injection (not a production query path).
    sqlx::query("DELETE FROM attachment_blobs")
        .execute(&pool)
        .await
        .expect("drop blob row");
    let missing = reconciliation_failure(&pool, "missing-blob injection")
        .await
        .expect("oracle must report a missing blob row");
    assert!(
        missing.contains("attachment_blobs.refcount") && missing.contains("no blob row"),
        "expected a missing-blob divergence, got:\n{missing}"
    );

    // Direction 2 — ORPHAN blob: a blob row no live row references. This is
    // what a delete/purge arm that dropped the last referrer without the GC
    // ever running produces.
    // dynamic-sql: test-only fault injection (not a production query path).
    sqlx::query(
        "INSERT INTO attachment_blobs (content_hash, on_disk_path, size_bytes, created_at) \
         VALUES ('deadbeef', 'attachments/ORPHANED', 1, 1)",
    )
    .execute(&pool)
    .await
    .expect("inject orphan blob");
    // dynamic-sql: test-only fault injection (not a production query path).
    sqlx::query("DELETE FROM attachments WHERE id = ?")
        .bind(row.id.as_str())
        .execute(&pool)
        .await
        .expect("drop the only referrer");
    let orphan = reconciliation_failure(&pool, "orphan-blob injection")
        .await
        .expect("oracle must report an orphan blob row");
    assert!(
        orphan.contains("attachment_blobs.refcount") && orphan.contains("refcount 0"),
        "expected an orphan-blob divergence, got:\n{orphan}"
    );
}

// ---------------------------------------------------------------------------
// Generated action sequences over the production attachment path
// ---------------------------------------------------------------------------

/// One step of a generated attachment-lifecycle sequence. Indices are raw
/// `usize` reduced modulo the live set at drive time — the same trick
/// `proptest_db_harness::OpKind` uses, so the generator never needs to know
/// the set size up front.
#[derive(Debug, Clone)]
enum BlobAction {
    /// Attach `BYTE_POOL[bytes_index]` to `blocks[block_index]` through the
    /// production ingest command (hash + dedup + blob INSERT).
    Add {
        block_index: usize,
        bytes_index: usize,
    },
    /// Drop a still-present attachment row through the production delete
    /// command (which deliberately touches neither disk nor `attachment_blobs`).
    Delete { attachment_index: usize },
    /// Run production's deferred reclamation pass.
    Gc,
}

fn blob_action_strategy() -> impl Strategy<Value = BlobAction> {
    prop_oneof![
        // Add-heavy so the live set warms up and dedup collisions happen.
        3 => (any::<usize>(), any::<usize>()).prop_map(|(block_index, bytes_index)| {
            BlobAction::Add { block_index, bytes_index }
        }),
        2 => any::<usize>().prop_map(|attachment_index| BlobAction::Delete { attachment_index }),
        2 => Just(BlobAction::Gc),
    ]
}

/// Drive one generated sequence, asserting reconciliation after every step.
///
/// Asserting per-step (rather than once at the end) is what makes the report
/// name the arm: the `context` carries the step index and the action that just
/// ran, so the first divergence identifies the operation that caused it.
///
/// Every step runs the GC before asserting, because production defers byte and
/// blob reclamation to it. A `Gc` action is therefore not "the only place the
/// GC runs" — it is an explicitly generated *extra* pass, which is what
/// exercises the GC's own idempotence (a second pass over an already-clean
/// tree takes the empty-directory early return).
async fn drive_blob_sequence(actions: &[BlobAction]) -> Result<OracleCoverage, String> {
    let (pool, dir, mat, blocks) = test_env().await;
    let app_data_dir = dir.path();
    let mut live: Vec<AttachmentId> = Vec::new();
    // PEAK coverage, not final coverage: a sequence that ends in
    // Add/Delete/Gc legitimately leaves the store empty, so the question the
    // caller must be able to answer is "did the audited artefact ever hold a
    // row at all", not "does it hold one now".
    let mut peak = OracleCoverage {
        pages_cache_rows: 0,
        live_page_blocks: 0,
        blocks_owned_by_another_page: 0,
        hashed_attachment_rows: 0,
        attachment_blob_rows: 0,
        page_link_cache_rows: 0,
        page_link_edges: 0,
        fts_blocks_rows: 0,
        fts_indexable_blocks: 0,
        fts_tombstoned_blocks: 0,
        date_column_rows: 0,
        block_tag_edges: 0,
        derived_space_rows: 0,
        distinct_block_spaces: 0,
    };

    for (step, action) in actions.iter().enumerate() {
        let label = match action {
            BlobAction::Add {
                block_index,
                bytes_index,
            } => {
                let block = &blocks[block_index % blocks.len()];
                let bytes = BYTE_POOL[bytes_index % BYTE_POOL.len()];
                let row = add_attachment_with_bytes_inner(
                    &pool,
                    DEV,
                    &mat,
                    app_data_dir,
                    block.clone(),
                    "gen.png".into(),
                    "image/png".into(),
                    bytes.to_vec(),
                )
                .await
                .map_err(|e| format!("step {step}: add_attachment failed: {e}"))?;
                live.push(row.id);
                format!("step {step}: Add(bytes#{})", bytes_index % BYTE_POOL.len())
            }
            BlobAction::Delete { attachment_index } => {
                if live.is_empty() {
                    continue;
                }
                let idx = attachment_index % live.len();
                let id = live.remove(idx);
                delete_attachment_inner(&pool, DEV, &mat, app_data_dir, id)
                    .await
                    .map_err(|e| format!("step {step}: delete_attachment failed: {e}"))?;
                format!("step {step}: Delete")
            }
            BlobAction::Gc => format!("step {step}: Gc"),
        };

        // Settle production's deferred reclamation, then diff.
        settle_attachment_gc(&pool, app_data_dir).await;
        if let Some(report) = reconciliation_failure(&pool, &label).await {
            return Err(report);
        }
        let now = oracle_coverage(&pool)
            .await
            .map_err(|e| format!("step {step}: oracle_coverage failed: {e}"))?;
        peak.pages_cache_rows = peak.pages_cache_rows.max(now.pages_cache_rows);
        peak.live_page_blocks = peak.live_page_blocks.max(now.live_page_blocks);
        peak.blocks_owned_by_another_page = peak
            .blocks_owned_by_another_page
            .max(now.blocks_owned_by_another_page);
        peak.hashed_attachment_rows = peak.hashed_attachment_rows.max(now.hashed_attachment_rows);
        peak.attachment_blob_rows = peak.attachment_blob_rows.max(now.attachment_blob_rows);
    }
    Ok(peak)
}

/// Low case count keeps the suite fast (each case builds a pool, writes real
/// files and runs a real directory-walking GC per step). Raise it locally
/// for a deeper search.
const BLOB_CASES: u32 = 12;

proptest! {
    #![proptest_config(ProptestConfig::with_cases(BLOB_CASES))]

    /// A generated sequence of production attachment operations must leave the
    /// blob store reconciled with a from-base rebuild after every step.
    ///
    /// The sequence covers BOTH arms of the store's only symmetric pair:
    /// `persist_attachment`'s blob INSERT and `cleanup_orphaned_attachments`'
    /// prune. Interleaving them under a 3-payload pool means the same bytes are
    /// repeatedly re-added, deduped, and dropped. The refcount-2 state itself is
    /// pinned deterministically by
    /// [`blob_refcount_reconciles_across_shared_blob_lifecycle`] rather than
    /// left to the generator, which can only make it *likely*.
    ///
    /// The closing assertion is on the PEAK
    /// [`OracleCoverage`] the sequence reached, not on the number of actions
    /// the driver performed: "the driver did the add I prepended" restates a
    /// precondition this test itself established and would stay true if
    /// `persist_attachment` stopped writing a hash or a blob row entirely,
    /// leaving the oracle diffing an empty map against an empty map.
    #[test]
    fn blob_refcount_reconciles_after_every_generated_action(
        seed_block in any::<usize>(),
        seed_bytes in any::<usize>(),
        rest in proptest::collection::vec(blob_action_strategy(), 0..=9),
    ) {
        // The sequence ALWAYS starts with an add: a generated chain with no
        // add would leave the blob store empty and every assertion in it
        // vacuous. Prepending (rather than filtering after the fact) makes
        // non-vacuity structural instead of probabilistic.
        let mut actions = vec![BlobAction::Add {
            block_index: seed_block,
            bytes_index: seed_bytes,
        }];
        actions.extend(rest);

        let rt = Runtime::new().expect("tokio runtime");
        match rt.block_on(drive_blob_sequence(&actions)) {
            Ok(peak) => {
                prop_assert!(
                    peak.hashed_attachment_rows > 0,
                    "no step ever left a live attachments row carrying a content_hash, \
                     so the blob rebuild folded an empty input: {peak:?}"
                );
                prop_assert!(
                    peak.attachment_blob_rows > 0,
                    "attachment_blobs was empty at every step, so the oracle diffed \
                     an empty map against an empty map: {peak:?}"
                );
            }
            Err(report) => prop_assert!(false, "{}", report),
        }
    }
}

// ---------------------------------------------------------------------------
// `pages_cache` row membership and page ownership
// ---------------------------------------------------------------------------

/// A page tree shaped so that every branch of the ownership walk is exercised
/// by SOME block: self-ownership, a one-step climb, a two-step climb, a nested
/// page boundary the walk must stop at, and a block with no page ancestor at
/// all.
///
/// ```text
/// PAGE_A  (page, "Alpha")            owns itself
///  └─ A_CHILD    (content)           climbs 1 → PAGE_A
///      ├─ A_GRAND (content)          climbs 2 → PAGE_A
///      └─ NESTED_PAGE (page, "Nest") owns itself — the walk STOPS here
///          └─ N_CHILD (content)      climbs 1 → NESTED_PAGE, not PAGE_A
/// PAGE_B  (page, "Beta")             owns itself
/// ORPHAN  (content, no parent)       no page ancestor → NULL
/// ```
const PAGE_A: &str = "PAGE_A";
const PAGE_B: &str = "PAGE_B";
const NESTED_PAGE: &str = "NESTED_PAGE";
const A_CHILD: &str = "A_CHILD";
const A_GRAND: &str = "A_GRAND";
const N_CHILD: &str = "N_CHILD";
const ORPHAN: &str = "ORPHAN";

/// Blocks whose structurally-derived owner is some OTHER block: `A_CHILD`,
/// `A_GRAND` (both → `PAGE_A`) and `N_CHILD` (→ `NESTED_PAGE`). Pinning the
/// exact number is what makes the nested-page boundary and the orphan part of
/// the assertion rather than incidental fixture decoration.
const OWNED_BY_ANOTHER_PAGE: i64 = 3;

async fn insert_page_block(pool: &sqlx::SqlitePool, id: &str, title: &str, parent: Option<&str>) {
    // `page_id = id` is not a choice: the `page_id_self_for_pages` CHECK
    // (migration 0085) rejects any other value for a page block.
    // dynamic-sql: test-only fixture seed (not a production query path).
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id) \
         VALUES (?, 'page', ?, ?, 1, ?)",
    )
    .bind(id)
    .bind(title)
    .bind(parent)
    .bind(id)
    .execute(pool)
    .await
    .expect("seed page block");
}

async fn insert_content_block(
    pool: &sqlx::SqlitePool,
    id: &str,
    parent: Option<&str>,
    page_id: Option<&str>,
) {
    // dynamic-sql: test-only fixture seed (not a production query path).
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id) \
         VALUES (?, 'content', 'body', ?, 1, ?)",
    )
    .bind(id)
    .bind(parent)
    .bind(page_id)
    .execute(pool)
    .await
    .expect("seed content block");
}

/// Seed the fixture above into a fresh pool. `blocks` only — `pages_cache` is
/// left EMPTY on purpose so the first thing the membership artefact sees is a
/// vault whose `RebuildPagesCache` has never run.
async fn page_fixture() -> (sqlx::SqlitePool, TempDir) {
    let dir = TempDir::new().expect("tempdir");
    let pool = crate::db::init_pool(&dir.path().join("pages.db"))
        .await
        .expect("init_pool");

    insert_page_block(&pool, PAGE_A, "Alpha", None).await;
    insert_page_block(&pool, PAGE_B, "Beta", None).await;
    insert_content_block(&pool, A_CHILD, Some(PAGE_A), Some(PAGE_A)).await;
    insert_content_block(&pool, A_GRAND, Some(A_CHILD), Some(PAGE_A)).await;
    insert_page_block(&pool, NESTED_PAGE, "Nest", Some(A_CHILD)).await;
    insert_content_block(&pool, N_CHILD, Some(NESTED_PAGE), Some(NESTED_PAGE)).await;
    insert_content_block(&pool, ORPHAN, None, None).await;

    seed_fts_index(&pool).await;

    (pool, dir)
}

/// Run both deferred `pages_cache` passes, in production's order: the row
/// rebuild first (it inserts the rows), the count recompute second (it only
/// touches rows that already exist). `materializer::dispatch` orders its task
/// list the same way, and says so.
async fn settle_pages_cache(pool: &sqlx::SqlitePool) {
    settle_pages_cache_rows(pool).await.expect("row rebuild");
    settle_deferred_pages_cache_counts(pool)
        .await
        .expect("count rebuild");
}

/// **Row membership.** The key set of `pages_cache` must equal the set of live
/// page blocks carrying a title — both directions.
///
/// Every state below is a real one production reaches, not an injected
/// corruption: a vault whose `RebuildPagesCache` has not run yet, a page
/// soft-deleted before its rebuild lands, and a page whose title was cleared.
/// Each is asserted to make the oracle FIRE before the settle repairs it, so
/// the artefact is observed working in both directions rather than merely
/// observed green.
#[tokio::test]
async fn pages_cache_row_membership_reconciles_in_both_directions() {
    let (pool, _dir) = page_fixture().await;

    // NON-VACUITY: the rebuild must fold a non-empty set, or the key-set diff
    // is `{} == {}` and passes whatever broke.
    let coverage = oracle_coverage(&pool).await.expect("coverage");
    assert_eq!(
        coverage.live_page_blocks, 3,
        "the fixture must contain PAGE_A, PAGE_B and NESTED_PAGE, got {coverage:?}"
    );
    assert_eq!(
        coverage.pages_cache_rows, 0,
        "pages_cache must start empty so the MISSING-row direction is reachable, got {coverage:?}"
    );
    // The set itself, not just its size: a rebuild that admitted content
    // blocks (or the orphan) would still report "3" against a fixture with
    // three of anything.
    let expected_rows = rebuild_pages_cache_rows_from_base(&pool)
        .await
        .expect("row rebuild");
    assert_eq!(
        expected_rows,
        [PAGE_A, PAGE_B, NESTED_PAGE]
            .into_iter()
            .map(str::to_owned)
            .collect::<std::collections::BTreeSet<_>>(),
        "the membership rebuild must fold exactly the live titled page blocks"
    );

    // Direction 1 — MISSING row: three live titled pages, no cache rows.
    let missing = reconciliation_failure(&pool, "pages_cache never rebuilt")
        .await
        .expect("oracle must report the missing cache rows");
    assert!(
        missing.contains("pages_cache.row") && missing.contains("no row in pages_cache"),
        "expected a missing-row divergence, got:\n{missing}"
    );
    assert!(
        missing.contains("in 3 place(s)"),
        "all three live pages must be reported, got:\n{missing}"
    );

    settle_pages_cache(&pool).await;
    assert_reconciled(&pool, "after the production row rebuild").await;
    let settled = oracle_coverage(&pool).await.expect("coverage");
    assert_eq!(
        settled.pages_cache_rows, 3,
        "the row rebuild must insert one row per live titled page, got {settled:?}"
    );

    // Direction 2 — EXTRA row: a soft-deleted page keeps its cache row until
    // the orphan sweep runs. Its counts stay reconciled (it has no children),
    // so the row itself is the only thing the oracle can be reporting.
    soft_delete_block(&pool, PAGE_B).await;
    // A delete de-indexes its cohort. This fixture tombstones the row
    // by hand, so it must run that maintainer by hand too — otherwise the FTS
    // artefact reports the leftover row and masks the pages_cache divergence
    // this test is about.
    settle_fts_for_block(&pool, PAGE_B).await;
    let extra = reconciliation_failure(&pool, "page soft-deleted before the sweep")
        .await
        .expect("oracle must report the stale cache row");
    assert!(
        extra.contains("pages_cache.row") && extra.contains(PAGE_B),
        "expected an extra-row divergence naming the soft-deleted page, got:\n{extra}"
    );
    assert!(
        extra.contains("a row in pages_cache"),
        "expected the EXTRA-row direction, got:\n{extra}"
    );
    settle_pages_cache(&pool).await;
    assert_reconciled(&pool, "after the orphan sweep dropped the deleted page").await;

    // Direction 2 again, via the other exit from the set: a page whose title
    // was cleared is no longer a cache row's subject even though it is live.
    // dynamic-sql: test-only state transition (not a production query path).
    sqlx::query("UPDATE blocks SET content = NULL WHERE id = ?")
        .bind(NESTED_PAGE)
        .execute(&pool)
        .await
        .expect("clear the nested page's title");
    let cleared = reconciliation_failure(&pool, "page title cleared before the sweep")
        .await
        .expect("oracle must report the title-cleared page's stale row");
    assert!(
        cleared.contains("pages_cache.row") && cleared.contains(NESTED_PAGE),
        "expected an extra-row divergence naming the title-cleared page, got:\n{cleared}"
    );
    settle_pages_cache(&pool).await;
    settle_fts_for_block(&pool, NESTED_PAGE).await;
    assert_reconciled(&pool, "after the sweep dropped the title-cleared page").await;
    let end = oracle_coverage(&pool).await.expect("coverage");
    assert_eq!(
        (end.live_page_blocks, end.pages_cache_rows),
        (1, 1),
        "only PAGE_A should remain a live titled page, got {end:?}"
    );
}

/// Re-index one block the way production's fan-out would, after a fixture
/// mutated it by direct SQL.
///
/// The fixtures below tombstone a block or clear its content without an op, so
/// no dispatch task fires and `fts_blocks` keeps the stale row — which
/// [`reconcile`] reports, as Artefact 8 should. A test auditing some OTHER
/// artefact settles this one the way it settles its own: through production's
/// maintainer, so a broken one still turns those tests red.
///
/// `update_fts_for_block` (the `UpdateFtsBlock` task) covers every state on its
/// own — it DELETEs for a block that is absent, tombstoned or content-less, and
/// upserts otherwise — so one call serves both shapes.
async fn settle_fts_for_block(pool: &sqlx::SqlitePool, block_id: &str) {
    agaric_store::fts::update_fts_for_block(pool, block_id)
        .await
        .expect("update_fts_for_block");
}

/// Soft-delete a block the way a cohort delete does — `deleted_at` in epoch ms
/// (migration 0080), no row removal.
async fn soft_delete_block(pool: &sqlx::SqlitePool, id: &str) {
    // dynamic-sql: test-only state transition (not a production query path).
    sqlx::query("UPDATE blocks SET deleted_at = 1735689600000 WHERE id = ?")
        .bind(id)
        .execute(pool)
        .await
        .expect("soft-delete block");
}

/// **Page ownership.** `blocks.page_id` must equal the page the `parent_id`
/// tree says owns the block.
///
/// This is the artefact the count rules used to have to ASSUME: both they and
/// the incremental UPDATE they audit read `page_id`, so a drifted column made
/// them agree with each other and with nothing else.
///
/// The injected divergence is the real shape, not a scribble: a block is
/// reparented onto another page and its `page_id` is left behind, which is
/// exactly what a cross-page move whose re-derivation was missed leaves in the
/// table (a MOVE deliberately does not enqueue the vault-wide `RebuildPageIds`
/// — #2200 — so the in-tx `rederive_page_and_space_ids` is the only thing
/// standing between that op and this state).
///
/// Production's own re-derivation then repairs it, which is the other half of
/// the claim: the oracle's structural walk agrees with `rebuild_page_ids` on a
/// tree with self-owned pages, multi-level climbs, a nested page boundary and
/// an orphan — so it can be trusted to be reporting a bug rather than a
/// different opinion.
#[tokio::test]
async fn page_ownership_reconciles_and_reports_a_missed_rederivation() {
    let (pool, _dir) = page_fixture().await;
    settle_pages_cache(&pool).await;
    assert_reconciled(&pool, "fixture as seeded").await;

    // NON-VACUITY: every page owns itself by DB CHECK, so a fixture in which
    // nothing is owned by another page makes the walk a no-op. Pinning the
    // exact count also pins the two edges the walk could get wrong — it must
    // NOT climb past NESTED_PAGE to PAGE_A, and it must NOT invent an owner
    // for ORPHAN.
    let coverage = oracle_coverage(&pool).await.expect("coverage");
    assert_eq!(
        coverage.blocks_owned_by_another_page, OWNED_BY_ANOTHER_PAGE,
        "expected A_CHILD + A_GRAND (→ PAGE_A) and N_CHILD (→ NESTED_PAGE), got {coverage:?}"
    );
    // The derived owners themselves, so the walk's every branch is pinned by
    // value rather than by a count that several wrong walks would also hit.
    let derived = rebuild_page_ownership_from_base(&pool)
        .await
        .expect("ownership rebuild");
    let owner = |id: &str| derived.get(id).cloned().flatten();
    assert_eq!(owner(PAGE_A).as_deref(), Some(PAGE_A), "a page owns itself");
    assert_eq!(
        owner(A_CHILD).as_deref(),
        Some(PAGE_A),
        "one climb reaches the page"
    );
    assert_eq!(
        owner(A_GRAND).as_deref(),
        Some(PAGE_A),
        "two climbs reach the same page"
    );
    assert_eq!(
        owner(NESTED_PAGE).as_deref(),
        Some(NESTED_PAGE),
        "a nested page owns itself, it does not belong to its host page"
    );
    assert_eq!(
        owner(N_CHILD).as_deref(),
        Some(NESTED_PAGE),
        "the walk must STOP at the nearest page, not climb through to PAGE_A"
    );
    assert_eq!(
        owner(ORPHAN),
        None,
        "a block with no page ancestor is owned by nothing"
    );

    // Injection — a cross-page reparent whose page_id re-derivation never ran.
    reparent_block(&pool, A_GRAND, Some(PAGE_B)).await;
    let drift = reconciliation_failure(&pool, "cross-page move without re-derivation")
        .await
        .expect("oracle must report the ownership drift");
    assert!(
        drift.contains("blocks.page_id") && drift.contains(A_GRAND),
        "expected an ownership divergence naming the moved block, got:\n{drift}"
    );
    assert!(
        drift.contains(&format!("rebuilt-from-base: {PAGE_B}"))
            && drift.contains(&format!("incremental state: {PAGE_A}")),
        "the report must name both pages so the reader knows which way it drifted, got:\n{drift}"
    );

    // Production's re-derivation repairs it — the oracle agrees with
    // `rebuild_page_ids`, it does not merely disagree with the column.
    settle_derived_page_ids(&pool)
        .await
        .expect("page_id re-derivation");
    settle_pages_cache(&pool).await;
    assert_reconciled(&pool, "after the production page_id rebuild").await;

    // The other direction: a block that loses its page ancestor entirely must
    // fall back to NULL, not keep its stale owner.
    reparent_block(&pool, A_CHILD, None).await;
    let orphaned = reconciliation_failure(&pool, "block reparented out of every page")
        .await
        .expect("oracle must report the orphaned block");
    assert!(
        orphaned.contains("blocks.page_id") && orphaned.contains(A_CHILD),
        "expected an ownership divergence naming the orphaned block, got:\n{orphaned}"
    );
    assert!(
        orphaned.contains("NULL (no page ancestor via parent_id)"),
        "expected the NULL-owner direction, got:\n{orphaned}"
    );

    settle_derived_page_ids(&pool)
        .await
        .expect("page_id re-derivation");
    settle_pages_cache(&pool).await;
    assert_reconciled(&pool, "after re-deriving the orphaned subtree").await;
    let end = oracle_coverage(&pool).await.expect("coverage");
    assert_eq!(
        end.blocks_owned_by_another_page, 2,
        "A_GRAND now sits under PAGE_B and A_CHILD under no page, leaving A_GRAND \
         and N_CHILD as the climbing blocks, got {end:?}"
    );
}

/// Reparent a block WITHOUT touching its `page_id` — the residue of a move
/// whose ownership re-derivation was missed.
async fn reparent_block(pool: &sqlx::SqlitePool, id: &str, new_parent: Option<&str>) {
    // dynamic-sql: test-only fault injection (not a production query path).
    sqlx::query("UPDATE blocks SET parent_id = ? WHERE id = ?")
        .bind(new_parent)
        .bind(id)
        .execute(pool)
        .await
        .expect("reparent block");
}

// ---------------------------------------------------------------------------
// `blocks.space_id` — the derived space column (#3345 Artefact 9)
// ---------------------------------------------------------------------------

const SPACE_X: &str = "SPACE_X";
const SPACE_Y: &str = "SPACE_Y";
/// A block already carrying its page's space — the settled state a create
/// reaches once its `SetBlockPageId` has run.
const B_CHILD: &str = "B_CHILD";
/// A top-level tag OWNS its `space_id` (no page to derive from); the fold must
/// leave it alone, or a rebuild written the same way would null it.
const SPACE_TAG: &str = "SPACE_TAG";

/// Write one block's `space_id` directly. The fixture's way of giving a page
/// its authoritative value, and the fault injection for a `space` op whose
/// page-group write reached the page row and nothing under it.
async fn set_block_space(pool: &sqlx::SqlitePool, id: &str, space: Option<&str>) {
    // dynamic-sql: test-only fixture seed / fault injection (not a production query path).
    sqlx::query("UPDATE blocks SET space_id = ? WHERE id = ?")
        .bind(space)
        .bind(id)
        .execute(pool)
        .await
        .expect("set block space");
}

async fn stored_space(pool: &sqlx::SqlitePool, id: &str) -> Option<String> {
    // dynamic-sql: static SQL, test-only read-back.
    sqlx::query_scalar("SELECT space_id FROM blocks WHERE id = ?")
        .bind(id)
        .fetch_one(pool)
        .await
        .expect("read space_id")
}

/// [`page_fixture`] with spaces. `PAGE_A` is in `SPACE_X`; `PAGE_B` and
/// `NESTED_PAGE` are in `SPACE_Y`, so the nested-page boundary changes the
/// answer, not just the owner. The content blocks under them are left with the
/// NULL `space_id` a fresh create carries until its post-commit stamp runs —
/// except `B_CHILD`, already stamped. `ORPHAN` keeps a stale value and
/// `SPACE_TAG` its own: both must be tolerated, and are asserted to be.
async fn space_fixture() -> (sqlx::SqlitePool, TempDir) {
    let (pool, dir) = page_fixture().await;
    for space in [SPACE_X, SPACE_Y] {
        bl_insert_page(&pool, space, None).await;
        bl_register_space(&pool, space).await;
    }
    set_block_space(&pool, PAGE_A, Some(SPACE_X)).await;
    set_block_space(&pool, PAGE_B, Some(SPACE_Y)).await;
    set_block_space(&pool, NESTED_PAGE, Some(SPACE_Y)).await;
    set_block_space(&pool, ORPHAN, Some(SPACE_X)).await;
    bl_insert_content(&pool, B_CHILD, PAGE_B, Some(SPACE_Y), "body").await;
    // dynamic-sql: test-only fixture seed (not a production query path).
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id, space_id) \
         VALUES (?, 'tag', 'urgent', NULL, 0, NULL, ?)",
    )
    .bind(SPACE_TAG)
    .bind(SPACE_Y)
    .execute(&pool)
    .await
    .expect("seed tag block");
    seed_fts_index(&pool).await;
    settle_pages_cache(&pool).await;
    (pool, dir)
}

/// **`blocks.space_id`.** Every non-page block with a page ancestor must carry
/// its owning page's `space_id` — both directions of the value, NULL included.
///
/// The injected states are the real ones. A created block's column is NULL
/// until the post-commit `SetBlockPageId` task stamps it, so a task that never
/// runs (or a create arm that never enqueues it) leaves exactly the first
/// state. The second is a `space` op whose page-group write reached the page
/// row and not the rows under it; the third is the same op clearing the page.
/// Production's own arms repair each — the create arm's
/// `set_block_space_id_from_parent` and the vault-wide `rebuild_space_ids` —
/// which is the other half of the claim: the fold agrees with production on a
/// tree with a two-level climb, a nested-page boundary in a DIFFERENT space,
/// an orphan and a top-level tag, so a report from it is a bug and not an
/// opinion.
#[tokio::test]
async fn block_space_ids_reconcile_and_report_a_missed_stamp_3345() {
    let (pool, _dir) = space_fixture().await;

    // NON-VACUITY, by value: the derived set must be exactly the four content
    // blocks under a page, each attributed to its NEAREST page's space — a
    // fold that climbed through NESTED_PAGE to PAGE_A would still count 4.
    let expect = |page: &str, space: &str| DerivedSpace {
        owning_page: page.to_owned(),
        space_id: Some(space.to_owned()),
    };
    let derived = rebuild_block_space_ids_from_base(&pool)
        .await
        .expect("space rebuild");
    assert_eq!(
        derived,
        [
            (A_CHILD, expect(PAGE_A, SPACE_X)),
            (A_GRAND, expect(PAGE_A, SPACE_X)),
            (B_CHILD, expect(PAGE_B, SPACE_Y)),
            (N_CHILD, expect(NESTED_PAGE, SPACE_Y)),
        ]
        .into_iter()
        .map(|(id, d)| (id.to_owned(), d))
        .collect::<std::collections::BTreeMap<_, _>>(),
        "the fold must derive exactly the content blocks under a page, from the nearest \
         page, and leave pages, the orphan and the tag out"
    );
    let coverage = oracle_coverage(&pool).await.expect("coverage");
    assert_eq!(
        (coverage.derived_space_rows, coverage.distinct_block_spaces),
        (4, 2),
        "four derived rows across two spaces, got {coverage:?}"
    );

    // Direction 1 — MISSING stamp: three created blocks whose SetBlockPageId
    // never ran. The report names the block, the page it should have
    // inherited from, and the NULL it holds.
    let missing = reconciliation_failure(&pool, "created blocks whose SetBlockPageId never ran")
        .await
        .expect("oracle must report the unstamped blocks");
    assert!(
        missing.contains(&format!("blocks.space_id [{A_CHILD}]")),
        "expected a space divergence naming the first unstamped block, got:\n{missing}"
    );
    assert!(
        missing.contains(&format!(
            "rebuilt-from-base: {SPACE_X} (owning page {PAGE_A}'s space_id)"
        )) && missing.contains("incremental state: NULL"),
        "the report must name the page's space and the NULL, got:\n{missing}"
    );
    assert!(
        missing.contains("in 3 place(s)"),
        "A_CHILD, A_GRAND and N_CHILD are all unstamped; B_CHILD is not, got:\n{missing}"
    );

    // Production's create arm, in production's order: a child copies its
    // PARENT's column, so the parent must be stamped first.
    for id in [A_CHILD, A_GRAND, N_CHILD] {
        agaric_store::cache::set_block_space_id_from_parent(&pool, id)
            .await
            .expect("set_block_space_id_from_parent");
    }
    assert_reconciled(
        &pool,
        "after the SetBlockPageId space half ran for each block",
    )
    .await;
    assert_eq!(
        stored_space(&pool, N_CHILD).await.as_deref(),
        Some(SPACE_Y),
        "the block under the nested page inherits the NESTED page's space, not PAGE_A's"
    );

    // Direction 2 — STALE value: PAGE_A moved to SPACE_Y but its group did
    // not follow. Both spaces are named so the reader sees which way it
    // drifted.
    set_block_space(&pool, PAGE_A, Some(SPACE_Y)).await;
    let stale = reconciliation_failure(&pool, "page moved space, group left behind")
        .await
        .expect("oracle must report the stale group");
    assert!(
        stale.contains(&format!("blocks.space_id [{A_CHILD}]"))
            && stale.contains(&format!(
                "rebuilt-from-base: {SPACE_Y} (owning page {PAGE_A}'s space_id)"
            ))
            && stale.contains(&format!("incremental state: {SPACE_X}")),
        "expected a stale-space divergence naming both spaces, got:\n{stale}"
    );
    assert!(
        stale.contains("in 2 place(s)"),
        "A_CHILD and A_GRAND follow PAGE_A; N_CHILD follows NESTED_PAGE and must not be \
         reported, got:\n{stale}"
    );
    settle_block_space_ids_rebuild(&pool)
        .await
        .expect("rebuild_space_ids");
    assert_reconciled(
        &pool,
        "after the vault-wide rebuild propagated the page's new space",
    )
    .await;

    // Direction 3 — the page LOST its space (a DeleteProperty(space) that
    // stopped at the page row): the child must go NULL too.
    set_block_space(&pool, PAGE_B, None).await;
    let cleared = reconciliation_failure(&pool, "page space cleared, child still stamped")
        .await
        .expect("oracle must report the child that outlived its page's space");
    assert!(
        cleared.contains(&format!("blocks.space_id [{B_CHILD}]"))
            && cleared.contains(&format!(
                "rebuilt-from-base: NULL (owning page {PAGE_B} carries no space_id)"
            ))
            && cleared.contains(&format!("incremental state: {SPACE_Y}")),
        "expected the NULL-expected direction, got:\n{cleared}"
    );
    assert!(
        cleared.contains("in 1 place(s)"),
        "only B_CHILD hangs off PAGE_B, got:\n{cleared}"
    );
    settle_block_space_ids_rebuild(&pool)
        .await
        .expect("rebuild_space_ids");
    assert_reconciled(&pool, "after the rebuild cleared the child").await;

    // Out of scope, and shown to be rather than assumed: the orphan's stale
    // value and the tag's own survived every rebuild above (production leaves
    // them alone) and the oracle never reported either.
    assert_eq!(stored_space(&pool, ORPHAN).await.as_deref(), Some(SPACE_X));
    assert_eq!(
        stored_space(&pool, SPACE_TAG).await.as_deref(),
        Some(SPACE_Y)
    );
    let end = oracle_coverage(&pool).await.expect("coverage");
    assert_eq!(
        (end.derived_space_rows, end.distinct_block_spaces),
        (3, 1),
        "B_CHILD now derives NULL and everything else is in SPACE_Y, got {end:?}"
    );
}

// ---------------------------------------------------------------------------
// `page_link_cache` — the page-level `block_links` roll-up
// ---------------------------------------------------------------------------

/// Record one outbound edge the way the in-tx `reindex_block_links_conn` arm
/// does — a `block_links` row, and nothing else. `page_link_cache` is
/// deliberately left alone: NOTHING inside `apply_op_tx` maintains it, so this
/// is exactly the state a vault is in between the edge landing and whichever
/// background task the dispatch table decided to enqueue.
async fn insert_block_link(pool: &sqlx::SqlitePool, source: &str, target: &str) {
    // dynamic-sql: test-only fixture seed (not a production query path).
    sqlx::query("INSERT OR IGNORE INTO block_links (source_id, target_id) VALUES (?, ?)")
        .bind(source)
        .bind(target)
        .execute(pool)
        .await
        .expect("seed block_links edge");
}

/// **`page_link_cache`.** The roll-up must equal a from-base fold of
/// `block_links` — in both key-set directions AND by value, flags included.
///
/// Every state below is one production reaches. The starting state is the
/// #3296 bug itself: edges written by an op whose arm enqueued no link
/// maintainer, so the roll-up the Graph view reads never learns about them.
/// The later ones are a source block soft-deleted before its page's rebuild
/// lands, and a link TARGET soft-deleted — which must flip a denormalised flag
/// the read path filters on, not merely leave `edge_count` alone.
///
/// Production's own rebuild repairs each one, which is the other half of the
/// claim: this fold agrees with `rebuild_page_link_cache` on a tree with a
/// two-block roll-up, a nested-page boundary and a tombstone, so it can be
/// trusted to be reporting a bug rather than holding a different opinion.
#[tokio::test]
async fn page_link_cache_reconciles_and_reports_an_unmaintained_rollup() {
    let (pool, _dir) = page_fixture().await;
    settle_pages_cache(&pool).await;
    assert_reconciled(&pool, "fixture as seeded, before any link exists").await;

    // Two blocks on PAGE_A link to PAGE_B (so the roll-up must AGGREGATE), and
    // one block behind the nested-page boundary links there too (so the
    // roll-up must attribute it to NESTED_PAGE, not to the host page).
    insert_block_link(&pool, A_CHILD, PAGE_B).await;
    insert_block_link(&pool, A_GRAND, PAGE_B).await;
    insert_block_link(&pool, N_CHILD, PAGE_B).await;
    // The counts artefact reads the same `block_links` rows; settle it so the
    // page-link divergence below is the FIRST one and cannot be a side effect.
    settle_pages_cache(&pool).await;

    // NON-VACUITY, by value not just by size: a fold that ignored the nested
    // page boundary would report ONE row of edge_count 3 and still be
    // "non-empty".
    let expected =
        rebuild_page_link_cache_from_base(&pool, &dump_blocks(&pool).await.expect("dump"))
            .await
            .expect("page-link rebuild");
    assert_eq!(
        expected,
        [
            (
                (PAGE_A.to_owned(), PAGE_B.to_owned()),
                PageLinkEdge {
                    edge_count: 2,
                    src_deleted: false,
                    tgt_deleted: false,
                    tgt_is_page: true,
                    space_id: None,
                },
            ),
            (
                (NESTED_PAGE.to_owned(), PAGE_B.to_owned()),
                PageLinkEdge {
                    edge_count: 1,
                    src_deleted: false,
                    tgt_deleted: false,
                    tgt_is_page: true,
                    space_id: None,
                },
            ),
        ]
        .into_iter()
        .collect::<std::collections::BTreeMap<_, _>>(),
        "the roll-up must aggregate the two PAGE_A blocks into ONE row and stop at \
         the nested page boundary"
    );
    let coverage = oracle_coverage(&pool).await.expect("coverage");
    assert_eq!(
        (coverage.page_link_edges, coverage.page_link_cache_rows),
        (2, 0),
        "the fold must see 2 edges while the cache is still empty, so the \
         MISSING-row direction is reachable, got {coverage:?}"
    );

    // Direction 1 — MISSING row: this is #3296. The edges are in `block_links`
    // (the in-tx arm wrote them) but no background link maintainer ever ran.
    let missing = reconciliation_failure(&pool, "edges written, no link maintainer enqueued")
        .await
        .expect("oracle must report the unmaintained roll-up");
    assert!(
        missing.contains("page_link_cache.row") && missing.contains("no row in page_link_cache"),
        "expected a missing-row divergence, got:\n{missing}"
    );
    assert!(
        missing.contains("in 2 place(s)"),
        "both source pages must be reported, got:\n{missing}"
    );

    settle_page_link_cache_rebuild(&pool)
        .await
        .expect("page_link_cache rebuild");
    assert_reconciled(&pool, "after the production roll-up rebuild").await;
    let settled = oracle_coverage(&pool).await.expect("coverage");
    assert_eq!(
        (settled.page_link_edges, settled.page_link_cache_rows),
        (2, 2),
        "the rebuild must materialise exactly the folded edges, got {settled:?}"
    );

    // Direction 2 — WRONG VALUE: a soft-deleted SOURCE block stops holding its
    // edge up, so PAGE_A's row must drop to 1 while the cache still says 2.
    soft_delete_block(&pool, A_GRAND).await;
    settle_fts_for_block(&pool, A_GRAND).await; // #4733, see above
    settle_pages_cache(&pool).await;
    let stale_count = reconciliation_failure(&pool, "source block deleted before the rebuild")
        .await
        .expect("oracle must report the stale edge_count");
    assert!(
        stale_count.contains("page_link_cache.edge") && stale_count.contains(PAGE_A),
        "expected an edge divergence naming the source page, got:\n{stale_count}"
    );
    assert!(
        stale_count.contains("edge_count: 1") && stale_count.contains("edge_count: 2"),
        "the report must name both counts so the reader knows which way it drifted, \
         got:\n{stale_count}"
    );
    settle_page_link_cache_rebuild(&pool)
        .await
        .expect("page_link_cache rebuild");
    assert_reconciled(&pool, "after the rebuild dropped the deleted source's edge").await;

    // Direction 3 — EXTRA row: delete the LAST live source on PAGE_A and its
    // row must go entirely, not merely drop to zero.
    soft_delete_block(&pool, A_CHILD).await;
    settle_fts_for_block(&pool, A_CHILD).await; // #4733, see above
    settle_pages_cache(&pool).await;
    let extra = reconciliation_failure(&pool, "last source on the page deleted")
        .await
        .expect("oracle must report the orphaned roll-up row");
    assert!(
        extra.contains("page_link_cache.row") && extra.contains("a row in page_link_cache"),
        "expected the EXTRA-row direction, got:\n{extra}"
    );
    settle_page_link_cache_rebuild(&pool)
        .await
        .expect("page_link_cache rebuild");
    assert_reconciled(&pool, "after the rebuild dropped the emptied page's row").await;

    // Direction 4 — a stale FLAG. `tgt_deleted` is not decoration: the hot
    // unscoped read filters on it with a partial index and ZERO `blocks`
    // joins, so a flag left at 0 is a link to a tombstone the Graph view keeps
    // drawing. `edge_count` is unchanged here, so the flag is the only thing
    // this divergence can be about.
    soft_delete_block(&pool, PAGE_B).await;
    settle_fts_for_block(&pool, PAGE_B).await; // #4733, see above
    settle_pages_cache(&pool).await;
    let stale_flag = reconciliation_failure(&pool, "link target soft-deleted")
        .await
        .expect("oracle must report the stale tgt_deleted flag");
    assert!(
        stale_flag.contains("page_link_cache.edge")
            && stale_flag.contains("tgt_deleted: true")
            && stale_flag.contains("tgt_deleted: false"),
        "expected a flag divergence naming both states of tgt_deleted, got:\n{stale_flag}"
    );
    settle_page_link_cache_rebuild(&pool)
        .await
        .expect("page_link_cache rebuild");
    assert_reconciled(&pool, "after the rebuild refreshed the denormalised flags").await;
    let end = oracle_coverage(&pool).await.expect("coverage");
    assert_eq!(
        (end.page_link_edges, end.page_link_cache_rows),
        (1, 1),
        "only NESTED_PAGE -> PAGE_B should survive, flagged tgt_deleted, got {end:?}"
    );
}

/// Re-home a page group the way a `space` op's projection does
/// (`project_set_property_to_sql`): the page and every block it owns.
async fn move_page_group(pool: &sqlx::SqlitePool, page: &str, space: &str) {
    // dynamic-sql: test-only fault injection (not a production query path).
    sqlx::query("UPDATE blocks SET space_id = ? WHERE id = ? OR page_id = ?")
        .bind(space)
        .bind(page)
        .bind(page)
        .execute(pool)
        .await
        .expect("move page group");
}

/// **`page_link_cache.space_id`**. The column must equal the fold for
/// an edge that becomes same-space AND for one that stops being, because the
/// scoped graph read filters on it alone.
///
/// The injected state is the real one: a `space` op re-homes a page group in
/// its own transaction, and every edge of that group keeps its old answer
/// until the `RebuildPageLinkCache` the op's dispatch enqueues has run. The
/// `pages_cache` counts move with the same op, so they are settled first and
/// the page-link row is the divergence reported.
#[tokio::test]
async fn page_link_cache_space_id_follows_a_page_between_spaces_5426() {
    let (pool, _dir) = space_fixture().await;
    for id in [A_CHILD, A_GRAND, N_CHILD] {
        agaric_store::cache::set_block_space_id_from_parent(&pool, id)
            .await
            .expect("set_block_space_id_from_parent");
    }
    // PAGE_A (SPACE_X) -> PAGE_B (SPACE_Y) crosses spaces; NESTED_PAGE ->
    // PAGE_B stays inside SPACE_Y, and so does NESTED_PAGE -> B_CHILD, whose
    // target is not a page.
    insert_block_link(&pool, A_CHILD, PAGE_B).await;
    insert_block_link(&pool, N_CHILD, PAGE_B).await;
    insert_block_link(&pool, N_CHILD, B_CHILD).await;
    settle_pages_cache(&pool).await;
    settle_page_link_cache_rebuild(&pool)
        .await
        .expect("page_link_cache rebuild");
    assert_reconciled(&pool, "the edges rolled up").await;

    // NON-VACUITY, by value: the fold must tell the three edges apart.
    let folded = rebuild_page_link_cache_from_base(&pool, &dump_blocks(&pool).await.expect("dump"))
        .await
        .expect("page-link rebuild");
    let shared_space = |source: &str, target: &str| {
        folded[&(source.to_owned(), target.to_owned())]
            .space_id
            .clone()
    };
    assert_eq!(
        (
            shared_space(PAGE_A, PAGE_B),
            shared_space(NESTED_PAGE, PAGE_B),
            shared_space(NESTED_PAGE, B_CHILD)
        ),
        (None, Some(SPACE_Y.to_owned()), None),
        "only the page-to-page edge inside SPACE_Y carries a space"
    );

    // Direction 1 — the edge BECOMES same-space: PAGE_A joins SPACE_Y.
    move_page_group(&pool, PAGE_A, SPACE_Y).await;
    settle_pages_cache(&pool).await;
    let joined = reconciliation_failure(&pool, "page moved into its target's space")
        .await
        .expect("oracle must report the space_id the move left behind");
    assert!(
        joined.contains("page_link_cache.edge")
            && joined.contains(&format!("{PAGE_A} -> {PAGE_B}"))
            && joined.contains(&format!("space_id: Some(\"{SPACE_Y}\")"))
            && joined.contains("space_id: None"),
        "expected a space_id divergence on PAGE_A -> PAGE_B naming both values, got:\n{joined}"
    );
    settle_page_link_cache_rebuild(&pool)
        .await
        .expect("page_link_cache rebuild");
    assert_reconciled(&pool, "after the rebuild the space op enqueues").await;

    // Direction 2 — the edge STOPS being same-space: NESTED_PAGE leaves SPACE_Y.
    move_page_group(&pool, NESTED_PAGE, SPACE_X).await;
    settle_pages_cache(&pool).await;
    let left = reconciliation_failure(&pool, "page moved out of its target's space")
        .await
        .expect("oracle must report the space_id the move left behind");
    assert!(
        left.contains("page_link_cache.edge")
            && left.contains(&format!("{NESTED_PAGE} -> {PAGE_B}"))
            && left.contains(&format!("space_id: Some(\"{SPACE_Y}\")"))
            && left.contains("space_id: None"),
        "expected a space_id divergence on NESTED_PAGE -> PAGE_B naming both values, got:\n{left}"
    );
    settle_page_link_cache_rebuild(&pool)
        .await
        .expect("page_link_cache rebuild");
    assert_reconciled(&pool, "after the rebuild the second space op enqueues").await;
}

// ---------------------------------------------------------------------------
// `block_links` ITSELF — the base table, audited against block CONTENT
// ---------------------------------------------------------------------------
//
// Every other artefact in this module folds `block_links` as ground truth, so
// a wrong row in it produced a CONSISTENT wrong answer on both sides of their
// diffs. These tests cover the artefact that gives it an independent expected
// side, and — per the issue's acceptance criterion — the state #3903 was
// about: a same-space link whose target `space_id` is not yet stamped.
//
// Ids are 26-char Crockford base-32 because the link grammar demands it:
// `[[…]]` around anything other than exactly 26 uppercase alphanumerics is not
// a token, so a fixture with short ids would parse to ZERO tokens and every
// assertion below would pass vacuously.

const BL_SPACE: &str = "01SPACE3955000000000000000";
const BL_SRC_PAGE: &str = "01SRCPAGE39550000000000000";
const BL_SRC: &str = "01SRCBLOCK3955000000000000";
const BL_TGT_PAGE: &str = "01TGTPAGE39550000000000000";
/// The target: on a page in the source's space, but its OWN `space_id`
/// column is still NULL — the window between the block committing and
/// `SetBlockPageId`'s `set_block_space_id_from_parent` stamping it.
const BL_TGT_PENDING: &str = "01TGTPEND39550000000000000";
/// The control: same page, `space_id` already materialised. This one survived
/// the pre-#3894 filter, which is why a fixture containing only this target
/// cannot tell the broken subquery from the fixed one.
const BL_TGT_STAMPED: &str = "01TGTSTMP39550000000000000";
const BL_OTHER_SPACE: &str = "01XSPACE395500000000000000";
const BL_OTHER_PAGE: &str = "01XPAGE3955000000000000000";
const BL_OTHER_BLOCK: &str = "01XBLOCK395500000000000000";

/// A page block. `page_id = id` is forced by the `page_id_self_for_pages`
/// CHECK (migration 0085).
async fn bl_insert_page(pool: &sqlx::SqlitePool, id: &str, space: Option<&str>) {
    // dynamic-sql: test-only fixture seed (not a production query path).
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id, space_id) \
         VALUES (?, 'page', ?, NULL, 1, ?, ?)",
    )
    .bind(id)
    .bind(id)
    .bind(id)
    .bind(space)
    .execute(pool)
    .await
    .expect("seed page block");
}

/// Register a space the way production does: flag it `is_space = 'true'`, and
/// migration 0089's trigger writes the `spaces` row. `blocks.space_id
/// REFERENCES spaces(id)` and `spaces.id REFERENCES blocks(id)`, so the block
/// must already exist and the registry row must exist before anything points
/// at it.
async fn bl_register_space(pool: &sqlx::SqlitePool, id: &str) {
    // dynamic-sql: test-only fixture seed (not a production query path).
    sqlx::query(
        "INSERT OR IGNORE INTO block_properties (block_id, key, value_text) \
         VALUES (?, 'is_space', 'true')",
    )
    .bind(id)
    .execute(pool)
    .await
    .expect("register space");
}

async fn bl_insert_content(
    pool: &sqlx::SqlitePool,
    id: &str,
    page: &str,
    space: Option<&str>,
    content: &str,
) {
    // dynamic-sql: test-only fixture seed (not a production query path).
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id, space_id) \
         VALUES (?, 'content', ?, ?, 1, ?, ?)",
    )
    .bind(id)
    .bind(content)
    .bind(page)
    .bind(page)
    .bind(space)
    .execute(pool)
    .await
    .expect("seed content block");
}

/// Overwrite a block's content WITHOUT running any reindex — the state between
/// the apply landing and whichever maintainer the dispatch table enqueued.
async fn bl_set_content(pool: &sqlx::SqlitePool, id: &str, content: &str) {
    // dynamic-sql: test-only fault injection (not a production query path).
    sqlx::query("UPDATE blocks SET content = ? WHERE id = ?")
        .bind(content)
        .bind(id)
        .execute(pool)
        .await
        .expect("rewrite block content");
}

/// Read the stored edge set, so a test can assert on the TABLE and not only on
/// the oracle's opinion of it.
async fn bl_stored_targets(pool: &sqlx::SqlitePool, source: &str) -> Vec<String> {
    // dynamic-sql: static SQL, test-only read-back.
    let mut rows: Vec<String> =
        sqlx::query_scalar("SELECT target_id FROM block_links WHERE source_id = ?")
            .bind(source)
            .fetch_all(pool)
            .await
            .expect("read block_links");
    rows.sort();
    rows
}

/// The fixture: one source in a space linking three targets — one whose
/// space resolves only through the owning-page fallback, one already stamped,
/// and one genuinely in another space.
///
/// Nothing is reindexed here: the vault starts in the state a `block_links`
/// oracle must be able to see through, i.e. content that names edges the table
/// does not hold.
async fn bl_fixture() -> (sqlx::SqlitePool, TempDir) {
    let dir = TempDir::new().expect("tempdir");
    let pool = crate::db::init_pool(&dir.path().join("block_links.db"))
        .await
        .expect("init_pool");

    // The space markers are themselves blocks (spaces.id REFERENCES blocks).
    bl_insert_page(&pool, BL_SPACE, None).await;
    bl_register_space(&pool, BL_SPACE).await;
    bl_insert_page(&pool, BL_OTHER_SPACE, None).await;
    bl_register_space(&pool, BL_OTHER_SPACE).await;

    bl_insert_page(&pool, BL_SRC_PAGE, Some(BL_SPACE)).await;
    bl_insert_page(&pool, BL_TGT_PAGE, Some(BL_SPACE)).await;
    bl_insert_page(&pool, BL_OTHER_PAGE, Some(BL_OTHER_SPACE)).await;

    // `space_id` LEFT NULL on purpose — the pre-`SetBlockPageId` window.
    bl_insert_content(&pool, BL_TGT_PENDING, BL_TGT_PAGE, None, "pending").await;
    bl_insert_content(
        &pool,
        BL_TGT_STAMPED,
        BL_TGT_PAGE,
        Some(BL_SPACE),
        "stamped",
    )
    .await;
    bl_insert_content(
        &pool,
        BL_OTHER_BLOCK,
        BL_OTHER_PAGE,
        Some(BL_OTHER_SPACE),
        "elsewhere",
    )
    .await;

    bl_insert_content(
        &pool,
        BL_SRC,
        BL_SRC_PAGE,
        Some(BL_SPACE),
        &format!("see [[{BL_TGT_PENDING}]] and (({BL_TGT_STAMPED})) and [[{BL_OTHER_BLOCK}]]"),
    )
    .await;

    seed_fts_index(&pool).await;

    (pool, dir)
}

/// **The acceptance criterion of #3955.** `block_links` is a BASE table to
/// every other artefact here, so the only thing that can make it auditable is
/// an expected side derived from something else — the link tokens in
/// `blocks.content`, resolved the way `reindex_block_links` resolves them.
///
/// Everything this pins:
///
/// * the MISSING arm fires on content that names edges the table does not hold
///   (#3903's shape, and #3296's, and any forgotten `ReindexBlockLinks`
///   enqueue);
/// * production's own writer settles it — the fold agrees with
///   `reindex_block_links` on a vault with a page-fallback target, a stamped
///   target and a cross-space target, so it can be trusted to report a bug
///   rather than hold a different opinion;
/// * the cross-space target is expected to be ABSENT, so an oracle that simply
///   forgot the filter would report a false MISSING here rather than passing;
/// * the coverage counters make the fixture's relevance an ASSERTION:
///   `page_fallback_space_targets` is the one number that distinguishes the
///   pre-#3894 subquery from the post-#3894 one, and a fixture with zero of
///   them audits nothing about this defect however many edges it checks.
///
/// **Reverting #3894 reddens this test at the final
/// `assert_block_links_reconciled`** — the pre-fix target subquery reads only
/// `blocks.space_id`, resolves `BL_TGT_PENDING` to NULL, `NULL = ?3` is falsy,
/// and the same-space edge is dropped from the table while the from-content
/// rebuild still expects it. That is the whole point: before this artefact
/// existed, that loss was invisible to `reconcile`, because the missing row was
/// missing from the expected AND the actual side of every diff that folded
/// `block_links`.
#[tokio::test]
async fn block_links_oracle_audits_the_base_table_against_content_3955() {
    let (pool, _dir) = bl_fixture().await;

    // NON-VACUITY, by value. Three tokens are parsed; two are derivable edges
    // (the cross-space one is correctly not); exactly one of them can only
    // resolve through the owning-page fallback.
    let before = block_links_coverage(&pool).await.expect("coverage");
    assert_eq!(
        before,
        BlockLinksCoverage {
            block_links_rows: 0,
            content_link_tokens: 3,
            derivable_edges: 2,
            space_filtered_sources: 1,
            page_fallback_space_targets: 1,
        },
        "the fixture must arm the cross-space filter AND contain a target whose space \
         resolves ONLY through the owning-page fallback — without that last one the \
         pre-#3894 subquery and the post-#3894 one are indistinguishable"
    );

    // NON-VACUITY by VALUE, not just by size: a fold that dropped the space
    // filter would still report "2 edges" if it also dropped the page-fallback
    // target, so the identities are pinned.
    assert_eq!(
        rebuild_block_links_from_content(&pool)
            .await
            .expect("from-content rebuild"),
        [
            (BL_SRC.to_owned(), BL_TGT_PENDING.to_owned()),
            (BL_SRC.to_owned(), BL_TGT_STAMPED.to_owned()),
        ]
        .into_iter()
        .collect::<std::collections::BTreeSet<_>>(),
        "the expected side must contain BOTH same-space targets — including the one \
         whose space resolves only through its owning page — and NOT the cross-space one"
    );

    // Direction 1 — MISSING. The edges are in the content; no maintainer ran.
    let missing = block_links_reconciliation_failure(&pool, "content written, no reindex ran")
        .await
        .expect("oracle must report the unmaintained edges");
    assert!(
        missing.contains("block_links.row") && missing.contains("no row in block_links"),
        "expected a missing-row divergence, got:\n{missing}"
    );
    assert!(
        missing.contains("in 2 place(s)"),
        "both derivable edges must be reported — and the CROSS-SPACE token must not \
         be, got:\n{missing}"
    );
    // Asserted over the DIVERGENCE SET, not the formatted report: the report
    // renders only `divergences.first()`, and `BL_OTHER_BLOCK` sorts after
    // `BL_TGT_PENDING`, so a fold that dropped the cross-space filter would
    // still produce a string not containing it. Checking the string here would
    // be vacuous with respect to the claim this comment makes.
    let divergences = reconcile_block_links(&pool, &dump_blocks(&pool).await.expect("dump"))
        .await
        .expect("reconcile_block_links");
    assert!(
        !divergences.iter().any(|d| d.key.contains(BL_OTHER_BLOCK)),
        "the cross-space target is correctly absent from block_links; reporting it \
         would mean the oracle dropped the filter it is auditing, got:\n{divergences:#?}"
    );

    // Production's writer settles it. This is the whole claim: a from-CONTENT
    // rebuild and `reindex_block_links` agree.
    agaric_store::cache::reindex_block_links(&pool, BL_SRC)
        .await
        .expect("reindex_block_links");

    // THE BLIND SPOT ITSELF, asserted rather than described. Settle every
    // roll-up production would settle and the PRE-EXISTING oracle is green on
    // every link artefact — and it stays green with #3894 reverted, because
    // `block_links` is a base table to both of them: the dropped row is
    // missing from the expected AND the actual side, so the wrong answer is
    // consistent. That is why the assertion below cannot be replaced by
    // `assert_block_links_reconciled`.
    //
    // The ONE thing `reconcile` does see is `BL_TGT_PENDING`'s NULL
    // `space_id` — the stamping window this fixture deliberately holds open,
    // which Artefact 9 exists to name. Pinning it as the ONLY
    // divergence keeps both claims exact: the link roll-ups reconcile, and the
    // space artefact reports the window rather than being silenced by a
    // stamp that would also erase the page-fallback target the counters above
    // assert on.
    settle_pages_cache(&pool).await;
    settle_page_link_cache_rebuild(&pool)
        .await
        .expect("page_link_cache rebuild");
    let seen: Vec<(&str, String)> = reconcile(&pool, &dump_blocks(&pool).await.expect("dump"))
        .await
        .expect("reconcile")
        .into_iter()
        .map(|d| (d.artefact, d.key))
        .collect();
    assert_eq!(
        seen,
        vec![("blocks.space_id", BL_TGT_PENDING.to_owned())],
        "every roll-up settled — reconcile() must see nothing but the deliberately \
         unstamped target's space window"
    );

    // #3955 ACCEPTANCE, and FIRST on purpose: this must be the assertion that
    // fires on a tree with #3894 reverted, naming `BL_SRC -> BL_TGT_PENDING`
    // as a row the content demands and the table does not hold. A raw
    // read-back of `block_links` would catch the same regression, but catching
    // it is not the claim — the claim is that the ORACLE can express it, so the
    // oracle has to be what speaks first.
    assert_block_links_reconciled(&pool, "after production's own reindex").await;

    // Corroboration: the same fact read straight off the table, so a green
    // oracle here cannot be a bug in the oracle agreeing with a bug in the
    // writer.
    assert_eq!(
        bl_stored_targets(&pool, BL_SRC).await,
        // `bl_stored_targets` sorts; "…PEND…" sorts before "…STMP…".
        vec![BL_TGT_PENDING.to_owned(), BL_TGT_STAMPED.to_owned()],
        "both same-space targets must land — the unstamped one via the owning-page \
         fallback (#3903) — and the cross-space one must not"
    );

    let after = block_links_coverage(&pool).await.expect("coverage");
    assert_eq!(
        (after.block_links_rows, after.derivable_edges),
        (2, 2),
        "the writer must materialise exactly the folded edges, got {after:?}"
    );
}

/// **The EXTRA arm.** A row the live source's content no longer names.
///
/// Scoped to production's DELETE rule exactly — `old_targets` MINUS the parsed
/// tokens, with no existence and no space predicate — so this is the one
/// direction the writer is unconditionally responsible for. The state is a
/// real one: an `EditBlock` landed and its `ReindexBlockLinks` has not run (or
/// was never enqueued, the shape one arm over).
#[tokio::test]
async fn block_links_oracle_reports_a_row_the_content_no_longer_names_3955() {
    let (pool, _dir) = bl_fixture().await;
    agaric_store::cache::reindex_block_links(&pool, BL_SRC)
        .await
        .expect("reindex_block_links");
    assert_block_links_reconciled(&pool, "settled fixture").await;

    // Drop ONE token; keep the other, so the divergence cannot be "the whole
    // source went away" and has to name the individual edge.
    bl_set_content(&pool, BL_SRC, &format!("only (({BL_TGT_STAMPED})) now")).await;

    let extra = block_links_reconciliation_failure(&pool, "token removed, no reindex ran")
        .await
        .expect("oracle must report the stale edge");
    assert!(
        extra.contains("in 1 place(s)"),
        "exactly the de-referenced edge must be reported, got:\n{extra}"
    );
    assert!(
        extra.contains(&format!("{BL_SRC} -> {BL_TGT_PENDING}"))
            && extra.contains("a row in block_links")
            && extra.contains("no block_links row"),
        "expected an EXTRA-row divergence naming the de-referenced pair, got:\n{extra}"
    );

    agaric_store::cache::reindex_block_links(&pool, BL_SRC)
        .await
        .expect("reindex_block_links");
    assert_block_links_reconciled(&pool, "after the reindex dropped the stale edge").await;
    assert_eq!(
        bl_stored_targets(&pool, BL_SRC).await,
        vec![BL_TGT_STAMPED.to_owned()],
        "the reindex must delete exactly the token that left the content"
    );
}

/// **The two windows the artefact deliberately leaves open**, pinned so they
/// are a decision rather than an accident.
///
/// Production's writer runs on ONE trigger: a change to the source's content.
/// Nothing re-runs it when the world around the source changes, so a
/// soft-deleted TARGET and a soft-deleted SOURCE both leave rows behind that
/// no maintainer will ever remove. Those rows are the SETTLED state — the
/// roll-up is built to carry them (`rebuild_page_link_cache` flags
/// `tgt_deleted` rather than dropping the edge, and excludes deleted sources
/// with its own `WHERE sb.deleted_at IS NULL`) — so an artefact that reported
/// them would fire on every ordinary block deletion and be muted within a week.
///
/// Both halves are independently falsifiable, and by the SPECIFIC mistake each
/// exists to prevent — not by an arbitrary break:
///
/// * scoping the EXTRA arm's token read by liveness (i.e. "faithfully"
///   transcribing production's `SELECT content … WHERE deleted_at IS NULL`,
///   which is the obvious refactor) makes a tombstoned source derive zero
///   tokens and reddens the second half with its whole outbound set;
/// * dropping the target-liveness guard from the from-content fold makes the
///   dead target's edge derivable again — silently repairing the first half —
///   which the `derivable_edges` assertions catch by value.
#[tokio::test]
async fn block_links_oracle_leaves_the_unreindexed_windows_alone_3955() {
    let (pool, _dir) = bl_fixture().await;
    agaric_store::cache::reindex_block_links(&pool, BL_SRC)
        .await
        .expect("reindex_block_links");
    assert_block_links_reconciled(&pool, "settled fixture").await;

    // Window 1 — the TARGET is soft-deleted. The from-content rebuild stops
    // deriving the edge (the writer's EXISTS guard requires a live target),
    // but the row survives and must NOT be reported.
    soft_delete_block(&pool, BL_TGT_PENDING).await;
    assert_eq!(
        bl_stored_targets(&pool, BL_SRC).await.len(),
        2,
        "a soft delete leaves block_links alone — only a PURGE cascades (0061)"
    );
    let coverage = block_links_coverage(&pool).await.expect("coverage");
    assert_eq!(
        (coverage.block_links_rows, coverage.derivable_edges),
        (2, 1),
        "the rebuild must genuinely stop deriving the dead target's edge, so this is a \
         real asymmetry the arms are choosing not to report, got {coverage:?}"
    );
    assert_block_links_reconciled(&pool, "link target soft-deleted, row retained").await;

    // Window 2 — the SOURCE is soft-deleted. No delete arm enqueues
    // `ReindexBlockLinks`, so both of its rows stay; the EXTRA arm must skip
    // them rather than report the source's whole outbound set.
    soft_delete_block(&pool, BL_SRC).await;
    let coverage = block_links_coverage(&pool).await.expect("coverage");
    assert_eq!(
        (coverage.block_links_rows, coverage.derivable_edges),
        (2, 0),
        "a tombstoned source derives nothing, so its two surviving rows are exactly \
         what an unscoped EXTRA arm would (wrongly) report, got {coverage:?}"
    );
    assert_block_links_reconciled(&pool, "link source soft-deleted, rows retained").await;
}

/// The oracle's link grammar is a TRANSCRIPTION of
/// `agaric_store::cache::ULID_LINK_RE`, not a call to it — that is what stops
/// a production grammar change from moving the expected side with it silently.
///
/// The cost of a transcription is drift, so it is pinned: if the two ever
/// disagree on any of these, the fix is to update the oracle's literal
/// DELIBERATELY, not to discover it as a wave of unexplained divergences on a
/// real vault.
///
/// The corpus is the edge cases, not the happy path: exact length (25 and 27
/// characters must NOT match), lowercase, mixed delimiters, and the `#[ULID]`
/// tag-ref form that is a DIFFERENT artefact's token and must not be captured
/// here.
#[test]
fn oracle_link_grammar_matches_production_3955() {
    const OK: &str = "01ABCDEFGHJKMNPQRSTVWXYZ00";
    const SHORT: &str = "01ABCDEFGHJKMNPQRSTVWXYZ0";
    const LONG: &str = "01ABCDEFGHJKMNPQRSTVWXYZ000";
    let corpus = [
        format!("[[{OK}]]"),
        format!("(({OK}))"),
        format!("[[{OK}))"),
        format!("(({OK}]]"),
        format!("[[{SHORT}]]"),
        format!("[[{LONG}]]"),
        format!("[[{}]]", OK.to_lowercase()),
        format!("#[{OK}]"),
        format!("[{OK}]"),
        format!("prefix [[{OK}]] infix (({OK})) suffix"),
        format!("[[{OK}]][[{OK}]]"),
        format!("[[{OK}|a label]] and [[{OK}|]]"),
        format!("[[{OK}|no\nnewline]]"),
        String::new(),
    ];
    for text in &corpus {
        let mine: Vec<String> = super::ORACLE_LINK_TOKEN_RE
            .captures_iter(text)
            .map(|c| c[1].to_owned())
            .collect();
        let theirs: Vec<String> = agaric_store::cache::ULID_LINK_RE
            .captures_iter(text)
            .map(|c| c[1].to_owned())
            .collect();
        assert_eq!(
            mine, theirs,
            "the oracle's transcribed link grammar has drifted from \
             agaric_store::cache::ULID_LINK_RE on {text:?} — update the oracle's literal \
             deliberately (see ORACLE_LINK_TOKEN_RE's rustdoc)"
        );
    }
    // The corpus is only worth anything if it distinguishes: assert the two
    // NEGATIVE shapes really are negative, so a regex that matched everything
    // would fail here rather than agreeing with production vacuously.
    assert!(super::ORACLE_LINK_TOKEN_RE.captures(&corpus[4]).is_none());
    assert_eq!(
        super::ORACLE_LINK_TOKEN_RE
            .captures_iter(&corpus[9])
            .count(),
        2
    );
    // A label rides along; a newline in it makes the token text.
    assert_eq!(
        super::ORACLE_LINK_TOKEN_RE
            .captures_iter(&corpus[11])
            .count(),
        2
    );
    assert!(super::ORACLE_LINK_TOKEN_RE.captures(&corpus[12]).is_none());
}

/// A table cell writes a labelled link as `[[ULID\|label]]`; the oracle reads
/// it as production does, and an escaped backslash before a bare pipe is no
/// separator for either.
#[test]
fn oracle_link_grammar_reads_a_table_cells_escaped_pipe() {
    const OK: &str = "01ABCDEFGHJKMNPQRSTVWXYZ00";
    for (text, expected) in [
        (format!(r"| [[{OK}\|a\|b]] | x |"), vec![OK]),
        (format!(r"[[{OK}\\|x]]"), vec![]),
    ] {
        let mine: Vec<String> = super::ORACLE_LINK_TOKEN_RE
            .captures_iter(&text)
            .map(|c| c[1].to_owned())
            .collect();
        let theirs: Vec<String> = agaric_store::cache::ULID_LINK_RE
            .captures_iter(&text)
            .map(|c| c[1].to_owned())
            .collect();
        assert_eq!(mine, expected, "the oracle's targets in {text:?}");
        assert_eq!(theirs, expected, "production's targets in {text:?}");
    }
}

/// The measurement behind the LANE decision, kept `#[ignore]`d so the
/// per-PR suite does not pay for it — `scheduled-deep-checks.yml`'s
/// `--run-ignored=only` sweep runs it, where it is expected to PASS.
///
/// Every other rebuild in this module folds columns; this one runs a regex over
/// every block's full content, which is why the artefact is a separate entry
/// point rather than another arm of `reconcile` (called after EVERY op of
/// EVERY generated chain in the B6 property). This seeds a vault an order of
/// magnitude larger than any directed fixture and prints the cost so the claim
/// is a number rather than an intuition.
///
/// No wall-clock budget is asserted: a weekly lane on shared CI runners is the
/// wrong place for a timing gate (see the existing perf gates, which are sized
/// against measured values on dedicated runs). What IS asserted is that the
/// sweep is non-vacuous and green at scale, which is what would catch a fold
/// that only happens to be right on a seven-block fixture.
#[tokio::test]
#[ignore = "deep-checks lane: seeds a 2000-block vault to measure the content re-parse"]
async fn block_links_oracle_scale_sweep_3955() {
    const PAGES: usize = 20;
    const BLOCKS_PER_PAGE: usize = 100;

    let dir = TempDir::new().expect("tempdir");
    let pool = crate::db::init_pool(&dir.path().join("scale.db"))
        .await
        .expect("init_pool");

    bl_insert_page(&pool, BL_SPACE, None).await;
    bl_register_space(&pool, BL_SPACE).await;

    let mut ids = Vec::new();
    for p in 0..PAGES {
        let page = format!("01PAGE{p:020}");
        bl_insert_page(&pool, &page, Some(BL_SPACE)).await;
        for b in 0..BLOCKS_PER_PAGE {
            let id = format!("01BLK{p:03}{b:018}");
            assert_eq!(id.len(), 26, "seed ids must be token-shaped");
            // Half the blocks leave `space_id` NULL, so the owning-page
            // fallback is on the hot path of the sweep rather than an edge case.
            let space = if b % 2 == 0 { Some(BL_SPACE) } else { None };
            bl_insert_content(&pool, &id, &page, space, "body").await;
            ids.push(id);
        }
    }
    // Chain every block to the next: one token each, so the edge count scales
    // with the vault instead of being a constant handful.
    for (i, id) in ids.iter().enumerate() {
        let target = &ids[(i + 1) % ids.len()];
        bl_set_content(&pool, id, &format!("body [[{target}]]")).await;
        agaric_store::cache::reindex_block_links(&pool, id)
            .await
            .expect("reindex_block_links");
    }

    let started = std::time::Instant::now();
    let divergences = reconcile_block_links(&pool, &dump_blocks(&pool).await.expect("dump"))
        .await
        .expect("block_links reconcile");
    let elapsed = started.elapsed();

    let coverage = block_links_coverage(&pool).await.expect("coverage");
    println!(
        "block_links oracle scale sweep: {} blocks, {} edges, reconcile_block_links took {:?} \
         ({coverage:?})",
        ids.len() + PAGES + 1,
        coverage.derivable_edges,
        elapsed,
    );
    assert_eq!(
        (coverage.derivable_edges, coverage.block_links_rows),
        (
            i64::try_from(ids.len()).unwrap(),
            i64::try_from(ids.len()).unwrap()
        ),
        "every chained block must contribute exactly one audited edge, got {coverage:?}"
    );
    assert!(
        coverage.page_fallback_space_targets > 0,
        "half the targets must resolve only through the owning-page fallback, got {coverage:?}"
    );
    assert!(
        divergences.is_empty(),
        "a vault settled by production's own writer must reconcile; first: {:?}",
        divergences.first()
    );
}

// ===========================================================================
// `block_links_unresolved` — the OBLIGATIONS artefact
// ===========================================================================

/// Read the obligation index, so a test can assert on the TABLE and not only
/// on the oracle's opinion of it.
async fn blu_stored(pool: &sqlx::SqlitePool) -> Vec<(String, String)> {
    // dynamic-sql: static SQL, test-only read-back.
    let mut rows: Vec<(String, String)> =
        sqlx::query_as("SELECT source_id, target_id FROM block_links_unresolved")
            .fetch_all(pool)
            .await
            .expect("read block_links_unresolved");
    rows.sort();
    rows
}

/// Plant an obligation row directly — a debt the writers would never have
/// recorded.
async fn blu_insert(pool: &sqlx::SqlitePool, source: &str, target: &str) {
    // dynamic-sql: test-only fault injection (not a production query path).
    sqlx::query("INSERT INTO block_links_unresolved (source_id, target_id) VALUES (?, ?)")
        .bind(source)
        .bind(target)
        .execute(pool)
        .await
        .expect("plant block_links_unresolved row");
}

/// Erase an obligation row directly — the loss the artefact exists to see.
async fn blu_delete(pool: &sqlx::SqlitePool, source: &str, target: &str) {
    // dynamic-sql: test-only fault injection (not a production query path).
    sqlx::query("DELETE FROM block_links_unresolved WHERE source_id = ? AND target_id = ?")
        .bind(source)
        .bind(target)
        .execute(pool)
        .await
        .expect("erase block_links_unresolved row");
}

/// **The acceptance criterion of #4229.** `block_links_unresolved` was shipped
/// (for #4118) as derived state with NO auditor: nothing re-derived it,
/// nothing compared it against what block content implies, and nothing would
/// have noticed if it silently went wrong.
///
/// The failure mode is what makes this worth an artefact of its own. A drifted
/// `block_links` is a backlink a user can see is missing. A drifted obligation
/// index is a repair that silently never happens, on a vault whose visible
/// state is identical to the state it already had — and nothing else in the
/// system reads the table, so nothing else can notice.
///
/// Everything this pins:
///
/// * the MISSING arm fires on content that owes edges no row records;
/// * production's OWN writer settles it — `reindex_block_links` and the fold
///   agree on a vault holding a resolvable target, a page-fallback target and
///   a cross-space target, so the artefact can be trusted to report a bug
///   rather than hold a different opinion;
/// * an obligation erased AFTER the writer recorded it — the loss, and
///   the exact shape #4218 found on the restore path — is reported by name;
/// * production's vault-wide arm (`rebuild_block_links_unresolved`, the
///   snapshot-RESET rebuild) puts it back, which is the ONE place the
///   independently-transcribed fold and the production derivation are pinned
///   against each other;
/// * the coverage counters make the fixture's relevance an ASSERTION:
///   `owed_with_a_live_target` is what distinguishes a fold that understands
///   the space window from one that only handles absent targets.
#[tokio::test]
async fn block_links_unresolved_oracle_audits_the_obligation_index_4229() {
    let (pool, _dir) = bl_fixture().await;

    // NON-VACUITY, by value. Nothing has been reindexed: three tokens are
    // named, none is an edge, so all three are owed — and every one of them
    // has a LIVE target, which is the shape a fold that quietly assumed
    // "unresolved means the target is absent" would get wrong.
    assert_eq!(
        block_links_unresolved_coverage(&pool)
            .await
            .expect("coverage"),
        BlockLinksUnresolvedCoverage {
            unresolved_rows: 0,
            owed_by_content: 3,
            owed_with_a_live_target: 3,
        },
        "the fixture must owe every one of its tokens before any writer runs"
    );

    // NON-VACUITY by VALUE, not just by count: a fold that owed the wrong
    // three pairs would satisfy the counters above.
    assert_eq!(
        rebuild_block_links_unresolved_from_content(&pool)
            .await
            .expect("re-derivation from content"),
        [
            (BL_SRC.to_owned(), BL_OTHER_BLOCK.to_owned()),
            (BL_SRC.to_owned(), BL_TGT_PENDING.to_owned()),
            (BL_SRC.to_owned(), BL_TGT_STAMPED.to_owned()),
        ]
        .into_iter()
        .collect::<std::collections::BTreeSet<_>>(),
        "every token the source names is owed while no edge carries it — including the \
         cross-space one, which is owed precisely because it will never be an edge \
         until something about the TARGET changes"
    );

    // Direction 1 — MISSING. The debts are implied by the content; no
    // maintainer ran.
    let missing = block_links_unresolved_reconciliation_failure(&pool, "no reindex ran")
        .await
        .expect("oracle must report the unrecorded obligations");
    assert!(
        missing.contains("block_links_unresolved.row") && missing.contains("in 3 place(s)"),
        "every owed edge must be reported, got:\n{missing}"
    );
    assert!(
        missing.contains("no row in block_links_unresolved"),
        "expected a missing-row divergence, got:\n{missing}"
    );

    // Production's writer settles it. This is the whole claim: an
    // independently-transcribed re-derivation and `sync_unresolved_links`
    // agree.
    agaric_store::cache::reindex_block_links(&pool, BL_SRC)
        .await
        .expect("reindex_block_links");
    assert_block_links_unresolved_reconciled(&pool, "after production's own reindex").await;

    // Corroboration, read straight off the table: two tokens became edges, so
    // exactly the CROSS-SPACE one is still owed. A green oracle here cannot be
    // a bug in the oracle agreeing with a bug in the writer.
    assert_eq!(
        blu_stored(&pool).await,
        vec![(BL_SRC.to_owned(), BL_OTHER_BLOCK.to_owned())],
        "the token the cross-space filter declined is the one still owed — and the two \
         that became edges must have stopped being owed"
    );
    assert_eq!(
        block_links_unresolved_coverage(&pool)
            .await
            .expect("coverage"),
        BlockLinksUnresolvedCoverage {
            unresolved_rows: 1,
            owed_by_content: 1,
            owed_with_a_live_target: 1,
        },
        "the surviving obligation's target is present and LIVE — it is owed because of \
         the space filter, not because the target is missing"
    );

    // Direction 2 — the loss the artefact exists for. A row that IS owed and
    // WAS recorded is gone: a repair that will now silently never happen. The
    // vault's visible state — an edge absent from `block_links` — is unchanged,
    // which is exactly why nothing else can see this.
    blu_delete(&pool, BL_SRC, BL_OTHER_BLOCK).await;
    let lost = block_links_unresolved_reconciliation_failure(&pool, "obligation erased")
        .await
        .expect("oracle must report the erased obligation");
    assert!(
        lost.contains(&format!("{BL_SRC} -> {BL_OTHER_BLOCK}")) && lost.contains("in 1 place(s)"),
        "the erased obligation must be named, and nothing else, got:\n{lost}"
    );

    // And the vault-wide arm puts it back — `rebuild_block_links_unresolved`
    // (its production caller went in #4699). This
    // is the pin between the two derivations: the fold above is a
    // transcription, not a call, so a rebuild that disagreed with it would
    // redden here rather than agree with itself.
    settle_block_links_unresolved(&pool)
        .await
        .expect("vault-wide unresolved rebuild");
    assert_block_links_unresolved_reconciled(&pool, "after the vault-wide rebuild").await;
    assert_eq!(
        blu_stored(&pool).await,
        vec![(BL_SRC.to_owned(), BL_OTHER_BLOCK.to_owned())],
        "the rebuild must restore exactly the obligation the incremental writer had, \
         with no extra rows for the two tokens that are already edges"
    );
}

/// **The EXTRA arm, both of its clauses.** A row nothing owes.
///
/// `sync_unresolved_links`' DELETE removes a source's row for two distinct
/// reasons — the content no longer names the target, or `block_links` now
/// carries the edge — and the arm is scoped to exactly those two. Covering
/// only one would leave the other's divergence invisible, which is the same
/// half-covered-symmetric-pair mistake the artefact exists to prevent.
#[tokio::test]
async fn block_links_unresolved_oracle_reports_a_debt_nothing_owes_4229() {
    let (pool, _dir) = bl_fixture().await;
    agaric_store::cache::reindex_block_links(&pool, BL_SRC)
        .await
        .expect("reindex_block_links");
    assert_block_links_unresolved_reconciled(&pool, "settled fixture").await;

    // Clause 1 — the content names no such token. (`BL_TGT_PAGE` is a real
    // block, so this is not merely "an id nobody has heard of".)
    blu_insert(&pool, BL_SRC, BL_TGT_PAGE).await;
    let unnamed = block_links_unresolved_reconciliation_failure(&pool, "token never named")
        .await
        .expect("oracle must report the un-named debt");
    assert!(
        unnamed.contains(&format!("{BL_SRC} -> {BL_TGT_PAGE}"))
            && unnamed.contains("names no such")
            && unnamed.contains("in 1 place(s)"),
        "expected the NOT-IN-tokens clause to be named, got:\n{unnamed}"
    );

    // Clause 2 — the edge EXISTS. This is the dangerous one: the obligation is
    // discharged, and a row left behind re-drives a repair on every future
    // reindex of a target that needs none.
    blu_insert(&pool, BL_SRC, BL_TGT_STAMPED).await;
    let already = block_links_unresolved_reconciliation_failure(&pool, "edge already exists")
        .await
        .expect("oracle must report the discharged debt");
    assert!(
        already.contains("in 2 place(s)"),
        "both planted rows must be reported, got:\n{already}"
    );
    let divergences =
        reconcile_block_links_unresolved(&pool, &dump_blocks(&pool).await.expect("dump"))
            .await
            .expect("reconcile_block_links_unresolved");
    assert!(
        divergences
            .iter()
            .any(|d| d.key == format!("{BL_SRC} -> {BL_TGT_STAMPED}")
                && d.expected.contains("block_links now carries the edge")),
        "the ALREADY-LINKED clause must be reported with its own reason rather than \
         collapsing into the not-named one, got:\n{divergences:#?}"
    );

    // Production's own DELETE arm clears both, and the artefact goes clean —
    // the other half of the pair. An artefact that only ever fires is as
    // useless as one that never does.
    agaric_store::cache::reindex_block_links(&pool, BL_SRC)
        .await
        .expect("reindex_block_links");
    assert_block_links_unresolved_reconciled(&pool, "after the reindex dropped both rows").await;
    assert_eq!(
        blu_stored(&pool).await,
        vec![(BL_SRC.to_owned(), BL_OTHER_BLOCK.to_owned())],
        "the reindex must delete exactly the two planted rows and keep the real debt"
    );
}

/// **The window this artefact deliberately leaves open**, pinned so it is a
/// decision rather than an accident.
///
/// No delete arm enqueues `ReindexBlockLinks`, so a soft-deleted source keeps
/// both its edges and its obligations — nothing will ever remove them. Those
/// rows are the SETTLED state, so an EXTRA arm that reported them would fire on
/// every ordinary block deletion and be muted within a week.
///
/// Falsifiable by the SPECIFIC mistake it exists to prevent: liveness-scoping
/// the EXTRA arm's token read — i.e. "faithfully" transcribing production's
/// `SELECT content … WHERE deleted_at IS NULL`, which is the obvious refactor —
/// makes a tombstoned source derive zero tokens and reddens this with its whole
/// outstanding debt.
#[tokio::test]
async fn block_links_unresolved_oracle_leaves_a_tombstoned_source_alone_4229() {
    let (pool, _dir) = bl_fixture().await;
    agaric_store::cache::reindex_block_links(&pool, BL_SRC)
        .await
        .expect("reindex_block_links");
    assert_block_links_unresolved_reconciled(&pool, "settled fixture").await;

    soft_delete_block(&pool, BL_SRC).await;

    let coverage = block_links_unresolved_coverage(&pool)
        .await
        .expect("coverage");
    assert_eq!(
        (coverage.unresolved_rows, coverage.owed_by_content),
        (1, 0),
        "a tombstoned source owes nothing, so its surviving row is exactly what a \
         liveness-scoped EXTRA arm would (wrongly) report, got {coverage:?}"
    );
    assert_block_links_unresolved_reconciled(&pool, "source soft-deleted, obligation retained")
        .await;
}

/// **#4241 part 2.** The MISSING arm's irreducible purge window, made
/// TRIAGEABLE rather than merely documented: a divergence whose target was
/// hard-deleted by a `PurgeBlock` (permanent residue, not a defect), a
/// divergence whose target is live right now (an actively repairable debt),
/// and a divergence whose target is soft-deleted (a dormant debt) must render
/// DISTINGUISHABLY, so a triager reading the report does not have to
/// re-derive which one it is by hand.
///
/// All three are produced in the SAME vault and read off ONE
/// `reconcile_block_links_unresolved` call, so this is not three tests
/// asserting three unrelated strings — it is one call whose report must let a
/// reader tell all three apart, pairwise:
///
/// * `PW_SRC_LIVE -> PW_TGT_LIVE` never gets reindexed at all — the plain
///   "no maintainer has run yet" shape, with a target that exists and is LIVE
///   right now. Actively repairable: reindexing the source today would
///   resolve it immediately.
/// * `PW_SRC_PURGE -> PW_TGT_DOOMED` DOES get reindexed while the target is
///   live (so the edge lands in `block_links`, not here) — and the target is
///   THEN hard-deleted, which `ON DELETE CASCADE` (migration 0061) takes the
///   `block_links` row with it. Nothing reindexes `PW_SRC_PURGE` afterward
///   (no delete/purge arm enqueues `ReindexBlockLinks`), so its content still
///   names the token and the fold reports it MISSING — on a vault where every
///   writer behaved exactly as designed. This is the window the MISSING arm's
///   doc enumerates as irreducible.
/// * `PW_SRC_DORMANT -> PW_TGT_DORMANT` never gets reindexed either, and its
///   target is SOFT-deleted (still a `blocks` row, `deleted_at` set) rather
///   than purged or live — the third `target_state` arm, otherwise untested:
///   a match with only its first two arms covered would still pass every
///   assertion above while this one silently fell back to whichever of the
///   other two branches came first in a broken rewrite.
#[tokio::test]
async fn block_links_unresolved_oracle_distinguishes_all_three_target_states_4241() {
    const PW_SPACE: &str = "01SPACE4241000000000000000";
    const PW_PAGE: &str = "01PAGE42410000000000000000";
    const PW_SRC_LIVE: &str = "01SRCLIVE42410000000000000";
    const PW_TGT_LIVE: &str = "01TGTLIVE42410000000000000";
    const PW_SRC_PURGE: &str = "01SRCPURGE4241000000000000";
    const PW_TGT_DOOMED: &str = "01TGTDOOM42410000000000000";
    const PW_SRC_DORMANT: &str = "01SRCDORM42410000000000000";
    const PW_TGT_DORMANT: &str = "01TGTDORM42410000000000000";

    let dir = TempDir::new().expect("tempdir");
    let pool = crate::db::init_pool(&dir.path().join("purge_window.db"))
        .await
        .expect("init_pool");

    bl_insert_page(&pool, PW_SPACE, None).await;
    bl_register_space(&pool, PW_SPACE).await;
    bl_insert_page(&pool, PW_PAGE, Some(PW_SPACE)).await;

    bl_insert_content(&pool, PW_TGT_LIVE, PW_PAGE, Some(PW_SPACE), "a live target").await;
    bl_insert_content(
        &pool,
        PW_TGT_DOOMED,
        PW_PAGE,
        Some(PW_SPACE),
        "a doomed target",
    )
    .await;
    bl_insert_content(
        &pool,
        PW_TGT_DORMANT,
        PW_PAGE,
        Some(PW_SPACE),
        "a dormant target",
    )
    .await;
    bl_insert_content(
        &pool,
        PW_SRC_LIVE,
        PW_PAGE,
        Some(PW_SPACE),
        &format!("see [[{PW_TGT_LIVE}]]"),
    )
    .await;
    bl_insert_content(
        &pool,
        PW_SRC_PURGE,
        PW_PAGE,
        Some(PW_SPACE),
        &format!("see [[{PW_TGT_DOOMED}]]"),
    )
    .await;
    bl_insert_content(
        &pool,
        PW_SRC_DORMANT,
        PW_PAGE,
        Some(PW_SPACE),
        &format!("see [[{PW_TGT_DORMANT}]]"),
    )
    .await;

    // PW_SRC_LIVE and PW_SRC_DORMANT are deliberately left un-reindexed — the
    // plain unmaintained shape, against a live target and a soft-deleted one
    // respectively. PW_SRC_PURGE IS reindexed while its target is still live,
    // so the edge lands in `block_links` exactly like production would settle
    // it.
    agaric_store::cache::reindex_block_links(&pool, PW_SRC_PURGE)
        .await
        .expect("reindex_block_links");
    assert_eq!(
        bl_stored_targets(&pool, PW_SRC_PURGE).await,
        vec![PW_TGT_DOOMED.to_owned()],
        "the target must resolve into block_links BEFORE it is purged, or this fixture is not \
         exercising the purge window at all"
    );

    // The purge itself: a hard DELETE under the connection's standing
    // `PRAGMA foreign_keys = ON` (agaric-store/src/db/mod.rs), so
    // `block_links.target_id REFERENCES blocks(id) ON DELETE CASCADE`
    // (migration 0061) removes the edge in the same statement. Nothing
    // reindexes PW_SRC_PURGE afterward — this IS the production shape, not a
    // fault injection standing in for one.
    sqlx::query("DELETE FROM blocks WHERE id = ?")
        .bind(PW_TGT_DOOMED)
        .execute(&pool)
        .await
        .expect("purge the target");
    assert_eq!(
        bl_stored_targets(&pool, PW_SRC_PURGE).await,
        Vec::<String>::new(),
        "the cascade must have taken the block_links edge with the purged target"
    );

    // A SOFT delete of the dormant target — the row survives, only
    // `deleted_at` is set, exactly what `DeleteBlock` does (migration 0080's
    // epoch-ms column).
    sqlx::query("UPDATE blocks SET deleted_at = 1735689600000 WHERE id = ?")
        .bind(PW_TGT_DORMANT)
        .execute(&pool)
        .await
        .expect("soft-delete the dormant target");

    let divergences =
        reconcile_block_links_unresolved(&pool, &dump_blocks(&pool).await.expect("dump"))
            .await
            .expect("reconcile_block_links_unresolved");
    let live_case = divergences
        .iter()
        .find(|d| d.key == format!("{PW_SRC_LIVE} -> {PW_TGT_LIVE}"))
        .unwrap_or_else(|| {
            panic!("the unmaintained live-target debt must be reported, got:\n{divergences:#?}")
        });
    let purge_case = divergences
        .iter()
        .find(|d| d.key == format!("{PW_SRC_PURGE} -> {PW_TGT_DOOMED}"))
        .unwrap_or_else(|| {
            panic!("the purge-residue debt must be reported, got:\n{divergences:#?}")
        });
    let dormant_case = divergences
        .iter()
        .find(|d| d.key == format!("{PW_SRC_DORMANT} -> {PW_TGT_DORMANT}"))
        .unwrap_or_else(|| {
            panic!("the soft-deleted-target debt must be reported, got:\n{divergences:#?}")
        });

    // THE CLAIM: distinguishable PAIRWISE across all three — each one's text
    // carries a marker the OTHER TWO do not. Collapsing any two of the three
    // `target_state` branches back into one arm (the mistake #4241 exists to
    // catch) reddens this: the collapsed pair's `expected` strings become
    // byte-identical, so each would then also contain the other's
    // now-shared marker, and the `!contains` assertions below would fail.
    assert!(
        live_case.expected.contains("LIVE right now")
            && live_case.expected.contains("actively repairable"),
        "the live-target case must name the target as live and repairable, got:\n{}",
        live_case.expected
    );
    assert!(
        purge_case.expected.contains("does NOT exist")
            && purge_case.expected.contains("PurgeBlock hard-deleted"),
        "the purge-residue case must name the target as absent and mention the purge, got:\n{}",
        purge_case.expected
    );
    assert!(
        dormant_case.expected.contains("SOFT-deleted")
            && dormant_case
                .expected
                .contains("dormant unless the target is restored"),
        "the soft-deleted-target case must name the target as soft-deleted and dormant, got:\n{}",
        dormant_case.expected
    );
    for (name, this, others) in [
        (
            "live",
            &live_case.expected,
            [&purge_case.expected, &dormant_case.expected],
        ),
        (
            "purge",
            &purge_case.expected,
            [&live_case.expected, &dormant_case.expected],
        ),
        (
            "dormant",
            &dormant_case.expected,
            [&live_case.expected, &purge_case.expected],
        ),
    ] {
        for marker in ["LIVE right now", "does NOT exist", "SOFT-deleted"] {
            let this_has = this.contains(marker);
            let others_share_it = others.iter().any(|o| o.contains(marker));
            assert!(
                !(this_has && others_share_it),
                "the {name} case's marker {marker:?} must not also appear in either of the \
                 other two cases' text — got this=\n{this}\nothers={others:#?}"
            );
        }
    }
    assert_ne!(live_case.expected, purge_case.expected);
    assert_ne!(live_case.expected, dormant_case.expected);
    assert_ne!(
        purge_case.expected, dormant_case.expected,
        "a real, repairable debt, permanent purge residue, and a dormant soft-deleted-target \
         debt must not render as the same text"
    );
}

/// The measurement behind the LANE decision, mirroring
/// [`block_links_oracle_scale_sweep_3955`]: `reconcile_block_links_unresolved`
/// runs the SAME shape of cost — two `dump_*` passes and a fold over every
/// block — and had no equivalent sweep pinning it at scale.
///
/// Same bound style as the sibling: `#[ignore]`d so the per-PR suite does not
/// pay for it (`scheduled-deep-checks.yml`'s `--run-ignored=only` sweep runs
/// it) and no wall-clock budget asserted in the test body — a weekly lane on
/// shared CI runners is the wrong place for an in-test timing assertion, so
/// the elapsed time is printed, not bounded.
///
/// # Scale, and why THIS scale
///
/// Printing an unbounded number is only worth a weekly lane's minutes if the
/// harness *itself* fails on a real regression, and that failure comes from
/// nextest's slow-timeout, not from an assertion here. So the scale has to be
/// large enough that a plausible O(n²) defect breaches that timeout — which
/// makes the scale the actual gate, and therefore something to measure rather
/// than inherit.
///
/// **The timeout in force.** The lane runs `cargo nextest run --workspace
/// --run-ignored=only` with NO `--profile`, so it uses `profile.default` from
/// `src-tauri/.config/nextest.toml`: `slow-timeout = { period = "30s",
/// terminate-after = 2 }` — flagged SLOW at 30s, **TERMINATED at 60s**. (Not
/// the 120s of `profile.ci`; `bench-slo` never passes that profile.)
/// This test carries no per-test override, so 60s is the number to beat.
///
/// **The defect measured against.** The realistic O(n²) shape for this fold
/// is losing the "load once, fold over the slice" property: re-running the
/// unfiltered `dump_blocks` full-table scan once per source block instead of
/// reusing the already-loaded `blocks`. It is behaviour-preserving — every
/// assertion below still passes — so wall-clock is the only thing that can
/// catch it. Injected into `reconcile_block_links_unresolved` and measured
/// on one unloaded dev box (`cargo test --lib -- --ignored`, so nextest's
/// timeout could not truncate the defective runs):
///
/// | scale | reconcile, clean | wall, clean | reconcile, O(n²) | wall, O(n²) |
/// |---|---|---|---|---|
/// | 20 x 100 (2,043 rows, the scale this shipped at) | 27ms | 1.7s | 20.1s | 21.6s |
/// | 50 x 100 (5,103 rows, current) | 66ms | 4.1s | 138.3s | 142.3s |
///
/// At the original 20x100 the defective fold finished in 21.6s — comfortably
/// GREEN against a 60s kill, so a 740x reconcile regression would have
/// shipped silently. That is the whole reason the scale moved.
///
/// **Why 50 and not less.** 40x100 was measured too: 102.0s reconcile /
/// 113.9s wall, only ~1.9x over the kill — inside the range where a loaded or
/// slower runner could drag a real regression back under the line and make
/// the guard flakily green. 50x100 lands at 142.3s, **2.4x** over the 60s
/// kill, which survives ordinary machine-to-machine variance. Confirmed
/// end-to-end under nextest at 50x100: the defective run is TERMINATED on
/// both the first try and the retry (`Summary [120.024s] 1 test run: 0
/// passed, 1 timed out`), i.e. it reddens the lane rather than merely
/// crawling.
///
/// **And the clean side stays far from the line.** 4.1s wall at 50x100 is
/// ~15x under the 60s kill — a sweep that is itself near its own timeout is a
/// flaky test, which is worse than a loose one. The cost of the bigger
/// fixture is ~2.4s of extra WEEKLY wall-clock (1.7s -> 4.1s); it is not on
/// the per-PR path.
///
/// **Read every number above as a dev-box number, not a CI margin.** All of
/// them were measured unloaded, in debug, on one machine. This sweep issues
/// ~15,000 individual statements (insert + set_content + reindex per block),
/// 2.5x the sibling `..._3955` sweep's ~6,000, and `bench-slo` runs
/// `--no-fail-fast` at full core parallelism on a shared runner. A 4-7x
/// I/O-bound slowdown would put the CLEAN side near the 30s SLOW flag while
/// leaving the defective side comfortably over the kill — so "15x under" is
/// headroom on this box, not headroom on CI.
///
/// If the lane starts flagging SLOW, the fix is a `[[profile.default.overrides]]`
/// leash in `.config/nextest.toml` alongside the ones already there — NOT
/// shrinking the scale back, which is the one change that would stop the
/// guard biting at all (see the 40x100 row above: only ~1.9x over the kill,
/// inside the range where a loaded runner drags a real regression back under
/// the line).
///
/// **But leash THIS test only once it is actually flagging, and with the
/// price in view.** The 60s terminate is this test's ONLY failure mode — it
/// asserts no wall-clock bound — so a 4x30s=120s leash would take the
/// defective run's margin from 2.4x (142.3s / 60s) down to 1.19x. That is
/// the reason #4282 leashed the three `..._residency_at_*_blocks_4242`
/// measurement tests, which share this lane and this 60s window but assert
/// nothing about time, and deliberately left this one on the default. See
/// that override's comment in `.config/nextest.toml`.
///
/// The two clean and two defective numbers are recorded above so the next
/// person can re-derive the choice instead of re-guessing it: re-inject the
/// same one-scan-per-source-block defect and the ratios should hold.
///
/// # Non-vacuity
///
/// Chaining every block to "the next one" the way the sibling does would
/// settle EVERY token into `block_links` and leave zero obligations standing
/// at the end — a green `owed_by_content: 0` that cannot tell a correct fold
/// from one that forgot the OWED side entirely. So the last block of EACH
/// page instead links to a page-count worth of blocks planted in a SEPARATE
/// space: a live, existing, correctly-resolvable target whose space simply
/// does not match, exactly [`BlockLinksUnresolvedCoverage`]'s
/// `owed_with_a_live_target` case. Those `PAGES` edges can never become
/// `block_links` rows, so they are still-standing obligations at the vault's
/// SETTLED state — non-vacuous by the same discipline as the sibling's
/// `page_fallback_space_targets > 0` check.
#[tokio::test]
#[ignore = "deep-checks lane: seeds a 5000-block vault to measure the obligation-index re-derivation"]
async fn block_links_unresolved_oracle_scale_sweep_4241() {
    // 50 x 100 = 5,000 seeded blocks (5,103 rows including the fixture's
    // pages and cross-space targets). Chosen by measurement, not taste — see
    // the "# Scale" section of this test's doc comment.
    const PAGES: usize = 50;
    const BLOCKS_PER_PAGE: usize = 100;

    let dir = TempDir::new().expect("tempdir");
    let pool = crate::db::init_pool(&dir.path().join("scale_unresolved.db"))
        .await
        .expect("init_pool");

    bl_insert_page(&pool, BL_SPACE, None).await;
    bl_register_space(&pool, BL_SPACE).await;
    bl_insert_page(&pool, BL_OTHER_SPACE, None).await;
    bl_register_space(&pool, BL_OTHER_SPACE).await;
    bl_insert_page(&pool, BL_OTHER_PAGE, Some(BL_OTHER_SPACE)).await;

    // One permanently-cross-space target per page — planted, live, and never
    // going to resolve, so the obligation it eventually owes is the
    // `owed_with_a_live_target` shape rather than #4118 case 1's absent one.
    let mut cross_ids = Vec::new();
    for p in 0..PAGES {
        let xid = format!("01XTGT{p:020}");
        assert_eq!(xid.len(), 26, "seed ids must be token-shaped");
        bl_insert_content(
            &pool,
            &xid,
            BL_OTHER_PAGE,
            Some(BL_OTHER_SPACE),
            "cross target",
        )
        .await;
        cross_ids.push(xid);
    }

    let mut ids = Vec::new();
    for p in 0..PAGES {
        let page = format!("01PAGE{p:020}");
        bl_insert_page(&pool, &page, Some(BL_SPACE)).await;
        for b in 0..BLOCKS_PER_PAGE {
            let id = format!("01BLK{p:03}{b:018}");
            assert_eq!(id.len(), 26, "seed ids must be token-shaped");
            // Half the blocks leave `space_id` NULL, so the owning-page
            // fallback is on the hot path here too, same as the sibling sweep.
            let space = if b % 2 == 0 { Some(BL_SPACE) } else { None };
            bl_insert_content(&pool, &id, &page, space, "body").await;
            ids.push(id);
        }
    }

    // Chain every block to the next one, EXCEPT the last block of each page,
    // which points at that page's planted cross-space target instead — one
    // unresolvable edge per page, `PAGES` in total, the rest resolving exactly
    // like the sibling sweep's chain.
    //
    // The chaining arm indexes `ids[i + 1]` with no wrap-around, because there
    // is no wrap-around edge to handle: `ids.len()` is `PAGES *
    // BLOCKS_PER_PAGE`, so the only `i` for which `i + 1 == ids.len()` is the
    // final one — and that `i` satisfies `(i + 1) % BLOCKS_PER_PAGE == 0` and
    // takes the cross-space branch. The `else` arm is therefore reached only
    // when `i + 1 < ids.len()`. (It read `ids[(i + 1) % ids.len()]` until
    // #4282; the modulo was dead and invited the reader to reason about a
    // wrap that cannot occur.)
    for (i, id) in ids.iter().enumerate() {
        let target = if (i + 1) % BLOCKS_PER_PAGE == 0 {
            &cross_ids[i / BLOCKS_PER_PAGE]
        } else {
            &ids[i + 1]
        };
        bl_set_content(&pool, id, &format!("body [[{target}]]")).await;
        agaric_store::cache::reindex_block_links(&pool, id)
            .await
            .expect("reindex_block_links");
    }

    let started = std::time::Instant::now();
    let divergences =
        reconcile_block_links_unresolved(&pool, &dump_blocks(&pool).await.expect("dump"))
            .await
            .expect("block_links_unresolved reconcile");
    let elapsed = started.elapsed();

    let coverage = block_links_unresolved_coverage(&pool)
        .await
        .expect("coverage");
    println!(
        "block_links_unresolved oracle scale sweep: {} blocks, {} obligations, \
         reconcile_block_links_unresolved took {:?} ({coverage:?})",
        ids.len() + cross_ids.len() + PAGES + 3,
        coverage.owed_by_content,
        elapsed,
    );
    assert_eq!(
        (
            coverage.owed_by_content,
            coverage.owed_with_a_live_target,
            coverage.unresolved_rows,
        ),
        (
            i64::try_from(PAGES).unwrap(),
            i64::try_from(PAGES).unwrap(),
            i64::try_from(PAGES).unwrap(),
        ),
        "exactly the {PAGES} planted cross-space edges must still be owed, every one of them \
         against a LIVE target, and production's writer must have recorded exactly that \
         many rows, got {coverage:?}"
    );
    assert!(
        divergences.is_empty(),
        "a vault settled by production's own writer must reconcile; first: {:?}",
        divergences.first()
    );
}

// ---------------------------------------------------------------------------
// Artefact 8 — `fts_blocks`
// ---------------------------------------------------------------------------

const FTS_PAGE: &str = "01FTSPAGE3345000000000000A";
const FTS_TAG: &str = "01FTSTAG334500000000000000";
const FTS_PLAIN: &str = "01FTSPLAIN33450000000000AA";
const FTS_TAGGER: &str = "01FTSTAGGER3345000000000AA";
const FTS_EMPTY: &str = "01FTSEMPTY33450000000000AA";

/// Seed a block of any type with explicit content, WITHOUT touching
/// `fts_blocks` — the state a vault is in between an apply landing and
/// whichever maintainer the dispatch table enqueued.
async fn fts_insert(
    pool: &sqlx::SqlitePool,
    id: &str,
    block_type: &str,
    content: Option<&str>,
    parent: Option<&str>,
) {
    let page_id = if block_type == "page" {
        Some(id)
    } else {
        parent
    };
    // dynamic-sql: test-only fixture seed (not a production query path).
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id) \
         VALUES (?, ?, ?, ?, 1, ?)",
    )
    .bind(id)
    .bind(block_type)
    .bind(content)
    .bind(parent)
    .bind(page_id)
    .execute(pool)
    .await
    .expect("seed block");
}

/// The index as it stands, `block_id` → every row it holds.
async fn fts_stored(pool: &sqlx::SqlitePool, block_id: &str) -> Vec<String> {
    // dynamic-sql: static SQL, test-only read-back.
    sqlx::query_scalar("SELECT stripped FROM fts_blocks WHERE block_id = ?")
        .bind(block_id)
        .fetch_all(pool)
        .await
        .expect("read fts_blocks")
}

/// The divergences this artefact reported, in `reconcile`'s stable order.
async fn fts_divergences(pool: &sqlx::SqlitePool) -> Vec<Divergence> {
    reconcile(pool, &dump_blocks(pool).await.expect("dump"))
        .await
        .expect("reconcile")
        .into_iter()
        .filter(|d| d.artefact.starts_with("fts_blocks"))
        .collect()
}

/// A page, a tag, a plain block, a block that references the tag, and a block
/// with NULL content. Nothing is indexed: the fixture starts in the state a
/// vault is in before any FTS maintainer has run.
async fn fts_fixture() -> (sqlx::SqlitePool, TempDir) {
    let dir = TempDir::new().expect("tempdir");
    let pool = crate::db::init_pool(&dir.path().join("fts.db"))
        .await
        .expect("init_pool");

    fts_insert(&pool, FTS_PAGE, "page", Some("Notes"), None).await;
    fts_insert(&pool, FTS_TAG, "tag", Some("urgent"), None).await;
    fts_insert(
        &pool,
        FTS_PLAIN,
        "content",
        Some("plain body"),
        Some(FTS_PAGE),
    )
    .await;
    fts_insert(
        &pool,
        FTS_TAGGER,
        "content",
        Some(&format!("ship it #[{FTS_TAG}]")),
        Some(FTS_PAGE),
    )
    .await;
    fts_insert(&pool, FTS_EMPTY, "content", None, Some(FTS_PAGE)).await;

    (pool, dir)
}

/// **Membership, both directions.** The key set of `fts_blocks` must equal the
/// set of live blocks with non-NULL content.
///
/// Every state below is one production reaches, not an injected corruption: a
/// vault whose FTS index has never been built, a block soft-deleted before its
/// `RemoveFtsBlock` lands, and a block whose content was cleared. Each is
/// asserted to make the oracle FIRE before production's own rebuild repairs
/// it, so the artefact is observed working rather than merely observed green.
#[tokio::test]
async fn fts_index_reconciles_membership_in_both_directions_3345() {
    let (pool, _dir) = fts_fixture().await;

    // 1. Nothing indexed yet: four blocks carry content, so four rows are owed.
    let missing = fts_divergences(&pool).await;
    assert_eq!(
        missing.len(),
        4,
        "an unbuilt index owes one row per block with content, got {missing:#?}"
    );
    assert!(
        missing
            .iter()
            .all(|d| d.artefact == "fts_blocks.row" && d.actual.starts_with("no row")),
        "every divergence must be a MISSING row, got {missing:#?}"
    );
    assert!(
        !missing.iter().any(|d| d.key == FTS_EMPTY),
        "a NULL-content block owes no row, got {missing:#?}"
    );

    // 2. Production's own vault-wide rebuild settles it.
    agaric_store::fts::rebuild_fts_index(&pool)
        .await
        .expect("rebuild_fts_index");
    assert_eq!(
        fts_divergences(&pool).await,
        vec![],
        "a freshly rebuilt index must reconcile"
    );
    // The tag reference resolved to the tag's NAME, not its ULID — the
    // rebuild's ref maps and the oracle's fold agree on what the token means.
    assert_eq!(
        fts_stored(&pool, FTS_TAGGER).await,
        vec!["ship it urgent".to_owned()],
        "the tag ref must strip to the tag name"
    );

    // 3. A tombstoned block owes NO row, in the shape a delete really leaves:
    // the seed AND a descendant of it. `FTS_PLAIN` is a child of `FTS_PAGE`,
    // so this is the cascade's cohort. `FTS_TAGGER` is left LIVE and is the
    // control for the pass below — see there for what it actually pins.
    soft_delete_block(&pool, FTS_PAGE).await;
    soft_delete_block(&pool, FTS_PLAIN).await;
    let tombstoned = fts_divergences(&pool).await;
    assert_eq!(
        tombstoned.len(),
        2,
        "both tombstoned blocks owe no row, got {tombstoned:#?}"
    );
    assert!(
        tombstoned
            .iter()
            .all(|d| d.artefact == "fts_blocks.row" && d.expected.starts_with("no indexed row")),
        "every divergence must be an EXTRA row, got {tombstoned:#?}"
    );
    assert_eq!(
        oracle_coverage(&pool)
            .await
            .expect("coverage")
            .fts_tombstoned_blocks,
        2,
        "the removal half's obligations must be COUNTED, not silent"
    );

    // Production's per-block remover — the `RemoveFtsBlock` arm — reaches the
    // SEED alone. The descendant's row survives it: that is #4733, and it is
    // why the delete arm enqueues the cohort pass as well.
    agaric_store::fts::remove_fts_for_block(&pool, FTS_PAGE)
        .await
        .expect("remove_fts_for_block");
    let seed_only = fts_divergences(&pool).await;
    assert_eq!(
        seed_only.len(),
        1,
        "the seed-only remover leaves the descendant behind, got {seed_only:#?}"
    );
    assert_eq!(seed_only[0].key, FTS_PLAIN);

    // Production's cohort pass — the post-commit `remove_deleted_cohort_fts`
    // over the list the cascade consumed — clears the descendant.
    //
    // `remove_fts_for_blocks` is a plain batched DELETE: no `deleted_at` term,
    // no walk, no re-derivation. It removes exactly the ids it is handed, and
    // the `FTS_TAGGER` assertion below is what pins that "exactly" — it is not
    // in the literal, and a DELETE that over-reached (dropping the table,
    // keying on the parent, or ignoring its `json_each` filter) would take it
    // with the rest. Which ids belong in the list is the CALLER's obligation,
    // pinned at the command sites in `commands/blocks/crud.rs` and on the
    // reverse path in `commands/history.rs`.
    agaric_store::fts::remove_fts_for_blocks(&pool, &[FTS_PAGE.to_owned(), FTS_PLAIN.to_owned()])
        .await
        .expect("remove_fts_for_blocks");
    assert_eq!(
        fts_stored(&pool, FTS_PLAIN).await,
        Vec::<String>::new(),
        "the cohort pass must drop a tombstoned descendant's row"
    );
    assert_eq!(
        fts_stored(&pool, FTS_TAGGER).await,
        vec!["ship it urgent".to_owned()],
        "the DELETE must touch only the ids it was handed"
    );
    assert_eq!(fts_divergences(&pool).await, vec![]);

    // And the vault-wide rebuild must NOT put it back. Running it with a
    // tombstone already in `blocks` is what makes its `deleted_at IS NULL` term
    // part of this test rather than incidental.
    agaric_store::fts::rebuild_fts_index(&pool)
        .await
        .expect("rebuild over a vault holding a tombstone");
    assert_eq!(
        fts_stored(&pool, FTS_PLAIN).await,
        Vec::<String>::new(),
        "the rebuild must not resurrect a tombstoned block's row"
    );
    assert_eq!(fts_divergences(&pool).await, vec![]);

    // 4. Content cleared to NULL is the same shape through a different column.
    // dynamic-sql: test-only fault injection (not a production query path).
    sqlx::query("UPDATE blocks SET content = NULL WHERE id = ?")
        .bind(FTS_TAGGER)
        .execute(&pool)
        .await
        .expect("clear content");
    let cleared = fts_divergences(&pool).await;
    assert_eq!(cleared.len(), 1, "one stale row expected, got {cleared:#?}");
    assert_eq!(cleared[0].key, FTS_TAGGER);
    assert!(cleared[0].expected.starts_with("no indexed row"));

    agaric_store::fts::update_fts_for_block(&pool, FTS_TAGGER)
        .await
        .expect("update_fts_for_block");
    assert_eq!(fts_divergences(&pool).await, vec![]);
}

/// **Freshness.** Renaming a tag changes what every referencing block's
/// `stripped` must say. Production propagates that with
/// `ReindexFtsReferences`; an arm that forgets leaves the OLD name indexed,
/// and the block stops being findable by its new one.
///
/// This is the artefact's reason for re-reading the reference maps on every
/// call rather than caching them, and it is the arm B6 cannot reach — every
/// generated block is `block_type: "content"`, so no chain renames a tag.
#[tokio::test]
async fn fts_index_reports_a_stale_reference_after_a_rename_3345() {
    let (pool, _dir) = fts_fixture().await;
    agaric_store::fts::rebuild_fts_index(&pool)
        .await
        .expect("rebuild_fts_index");
    assert_eq!(fts_divergences(&pool).await, vec![]);

    // Rename the tag. The referencing block's own content is untouched — only
    // what its `#[ULID]` token RESOLVES TO has changed.
    bl_set_content(&pool, FTS_TAG, "blocked").await;
    agaric_store::fts::update_fts_for_block(&pool, FTS_TAG)
        .await
        .expect("reindex the tag block itself");

    let stale = fts_divergences(&pool).await;
    assert_eq!(
        stale.len(),
        1,
        "the referencing block's stripped text is stale, got {stale:#?}"
    );
    assert_eq!(stale[0].artefact, "fts_blocks.stripped");
    assert_eq!(stale[0].key, FTS_TAGGER);
    assert_eq!(stale[0].expected, "\"ship it blocked\"");
    assert_eq!(stale[0].actual, "\"ship it urgent\"");
    // The index still answers to the OLD name: this is the user-visible half.
    assert_eq!(
        fts_stored(&pool, FTS_TAGGER).await,
        vec!["ship it urgent".to_owned()]
    );

    // Production's propagation arm — the task `invalidations_for_op` enqueues
    // for an edit to a tag block — closes it.
    agaric_store::fts::reindex_fts_references(&pool, FTS_TAG)
        .await
        .expect("reindex_fts_references");
    assert_eq!(fts_divergences(&pool).await, vec![]);
    assert_eq!(
        fts_stored(&pool, FTS_TAGGER).await,
        vec!["ship it blocked".to_owned()]
    );
}

/// **Row multiplicity (#345 / C6).** `fts_blocks` is an FTS5 virtual table, so
/// SQLite accepts no `UNIQUE` constraint on `block_id`. "Exactly one row per
/// block" holds only because every writer DELETEs before it INSERTs, and a
/// writer that forgets fails silently — the user sees the block twice in
/// search results and its `bm25` weight doubled.
///
/// The two guards that exist are narrow: `debug_assert_single_fts_row` is
/// compiled out of release, and `assert_no_duplicate_fts_rows` is invoked from
/// one targeted test on one write path. This pins the oracle as the general
/// one, on whatever path a caller drives.
#[tokio::test]
async fn fts_index_reports_a_duplicate_row_3345() {
    let (pool, _dir) = fts_fixture().await;
    agaric_store::fts::rebuild_fts_index(&pool)
        .await
        .expect("rebuild_fts_index");
    assert_eq!(fts_divergences(&pool).await, vec![]);

    // Exactly what a DELETE-less writer leaves behind. The value is CORRECT —
    // only the multiplicity is wrong, so nothing but a row count can see it.
    // dynamic-sql: test-only fault injection (not a production query path).
    sqlx::query("INSERT INTO fts_blocks(block_id, stripped) VALUES(?, ?)")
        .bind(FTS_PLAIN)
        .bind("plain body")
        .execute(&pool)
        .await
        .expect("insert a duplicate row");

    let dupes = fts_divergences(&pool).await;
    assert_eq!(dupes.len(), 1, "one duplicate expected, got {dupes:#?}");
    assert_eq!(dupes[0].artefact, "fts_blocks.duplicate_row");
    assert_eq!(dupes[0].key, FTS_PLAIN);
    assert!(
        dupes[0].actual.starts_with("2 rows"),
        "the report must name the multiplicity, got {:#?}",
        dupes[0]
    );

    // Production's per-block upsert is DELETE-then-INSERT, so it repairs it.
    agaric_store::fts::update_fts_for_block(&pool, FTS_PLAIN)
        .await
        .expect("update_fts_for_block");
    assert_eq!(fts_stored(&pool, FTS_PLAIN).await.len(), 1);
    assert_eq!(fts_divergences(&pool).await, vec![]);
}

/// The non-vacuity counters must count the artefact, not a constant.
#[tokio::test]
async fn fts_coverage_counts_the_index_and_its_obligations_3345() {
    let (pool, _dir) = fts_fixture().await;

    let before = oracle_coverage(&pool).await.expect("coverage");
    assert_eq!(
        before.fts_indexable_blocks, 4,
        "four of the five seeded blocks carry content"
    );
    assert_eq!(before.fts_blocks_rows, 0, "nothing is indexed yet");

    agaric_store::fts::rebuild_fts_index(&pool)
        .await
        .expect("rebuild_fts_index");
    let after = oracle_coverage(&pool).await.expect("coverage");
    assert_eq!(after.fts_indexable_blocks, 4);
    assert_eq!(after.fts_blocks_rows, 4);

    // ROWS, not distinct blocks — which is what lets a duplicate show up here
    // as well as in the divergence list.
    // dynamic-sql: test-only fault injection (not a production query path).
    sqlx::query("INSERT INTO fts_blocks(block_id, stripped) VALUES(?, ?)")
        .bind(FTS_PLAIN)
        .bind("plain body")
        .execute(&pool)
        .await
        .expect("insert a duplicate row");
    let dupe = oracle_coverage(&pool).await.expect("coverage");
    assert_eq!(dupe.fts_blocks_rows, 5);
    assert_eq!(dupe.fts_indexable_blocks, 4);
    assert_eq!(dupe.fts_tombstoned_blocks, 0);

    // A tombstone moves a block from "must be indexed" to "must NOT be"
    // — the two counters must not both claim it.
    soft_delete_block(&pool, FTS_PLAIN).await;
    let tombstoned = oracle_coverage(&pool).await.expect("coverage");
    assert_eq!(tombstoned.fts_indexable_blocks, 3);
    assert_eq!(tombstoned.fts_tombstoned_blocks, 1);
}

// ---------------------------------------------------------------------------
// Artefact 12 — `block_tag_refs`
// ---------------------------------------------------------------------------

const BTR_SPACE: &str = "01SPACE3345000000000000000";
const BTR_OTHER_SPACE: &str = "01XSPACE334500000000000000";
const BTR_SRC_PAGE: &str = "01SRCPAGE33450000000000000";
const BTR_SRC: &str = "01SRCBLOCK3345000000000000";
const BTR_TAG_PAGE: &str = "01TAGPAGE33450000000000000";
const BTR_OTHER_PAGE: &str = "01XPAGE3345000000000000000";
const BTR_TAG_SAME: &str = "01TAGSAME33450000000000000";
const BTR_TAG_PENDING: &str = "01TAGPEND33450000000000000";
const BTR_TAG_OTHER: &str = "01TAGXSPC33450000000000000";
const BTR_TAG_DEAD: &str = "01TAGDEAD33450000000000000";
const BTR_NOT_A_TAG: &str = "01NOTATAG33450000000000000";

/// Seed a tag block. `space` is written to the RAW `blocks.space_id` column,
/// which is the one production's INSERT subquery compares against — see
/// `fold_block_tag_refs_from_content`.
async fn btr_insert_tag(
    pool: &sqlx::SqlitePool,
    id: &str,
    page: &str,
    space: Option<&str>,
    deleted_at: Option<i64>,
) {
    // dynamic-sql: test-only fixture seed (not a production query path).
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id, space_id, \
         deleted_at) VALUES (?, 'tag', ?, ?, 1, ?, ?, ?)",
    )
    .bind(id)
    .bind(id)
    .bind(page)
    .bind(page)
    .bind(space)
    .bind(deleted_at)
    .execute(pool)
    .await
    .expect("seed tag block");
}

/// Read the stored rows, so a test can assert on the TABLE and not only on the
/// oracle's opinion of it.
async fn btr_stored_tags(pool: &sqlx::SqlitePool, source: &str) -> Vec<String> {
    // dynamic-sql: static SQL, test-only read-back.
    let mut rows: Vec<String> =
        sqlx::query_scalar("SELECT tag_id FROM block_tag_refs WHERE source_id = ?")
            .bind(source)
            .fetch_all(pool)
            .await
            .expect("read block_tag_refs");
    rows.sort();
    rows
}

/// One source naming FIVE `#[ULID]` tokens, of which exactly ONE is an edge.
/// Every filter production's INSERT applies is armed by a token that must fail
/// it: a cross-space tag, a tag whose own `space_id` is NULL, a soft-deleted
/// tag, and an id that is a content block rather than a tag.
///
/// Nothing is reindexed here: the vault starts in the state the oracle must be
/// able to see through — content naming rows the table does not hold.
async fn btr_fixture() -> (sqlx::SqlitePool, TempDir) {
    let dir = TempDir::new().expect("tempdir");
    let pool = crate::db::init_pool(&dir.path().join("block_tag_refs.db"))
        .await
        .expect("init_pool");

    bl_insert_page(&pool, BTR_SPACE, None).await;
    bl_register_space(&pool, BTR_SPACE).await;
    bl_insert_page(&pool, BTR_OTHER_SPACE, None).await;
    bl_register_space(&pool, BTR_OTHER_SPACE).await;

    bl_insert_page(&pool, BTR_SRC_PAGE, Some(BTR_SPACE)).await;
    bl_insert_page(&pool, BTR_TAG_PAGE, Some(BTR_SPACE)).await;
    bl_insert_page(&pool, BTR_OTHER_PAGE, Some(BTR_OTHER_SPACE)).await;

    btr_insert_tag(&pool, BTR_TAG_SAME, BTR_TAG_PAGE, Some(BTR_SPACE), None).await;
    // `space_id` NULL, under a page that IS in the space. This is the sharpest
    // token here: production compares the source's RESOLVED space against the
    // tag's RAW column, so this tag is NOT an edge — but an oracle that
    // symmetrically resolved the tag through its owning page would call it one.
    btr_insert_tag(&pool, BTR_TAG_PENDING, BTR_TAG_PAGE, None, None).await;
    btr_insert_tag(
        &pool,
        BTR_TAG_OTHER,
        BTR_OTHER_PAGE,
        Some(BTR_OTHER_SPACE),
        None,
    )
    .await;
    btr_insert_tag(&pool, BTR_TAG_DEAD, BTR_TAG_PAGE, Some(BTR_SPACE), Some(1)).await;
    // A live block in the right space that is simply not a tag.
    bl_insert_content(&pool, BTR_NOT_A_TAG, BTR_TAG_PAGE, Some(BTR_SPACE), "plain").await;

    bl_insert_content(
        &pool,
        BTR_SRC,
        BTR_SRC_PAGE,
        Some(BTR_SPACE),
        &format!(
            "see #[{BTR_TAG_SAME}] #[{BTR_TAG_PENDING}] #[{BTR_TAG_OTHER}] \
             #[{BTR_TAG_DEAD}] #[{BTR_NOT_A_TAG}]"
        ),
    )
    .await;

    seed_fts_index(&pool).await;

    (pool, dir)
}

/// **The acceptance criterion.** `block_tag_refs` is auditable against the one
/// thing in the schema that says what its rows must be: `blocks.content`.
#[tokio::test]
async fn block_tag_refs_oracle_audits_the_base_table_against_content_3345() {
    let (pool, _dir) = btr_fixture().await;

    // NON-VACUITY by VALUE, not by size. Five tokens are parsed and exactly one
    // survives every filter; asserting the identity is what stops a fold that
    // dropped one filter and gained a different row from passing on a count.
    assert_eq!(
        fold_content_tag_targets(Some(&format!(
            "see #[{BTR_TAG_SAME}] #[{BTR_TAG_PENDING}] #[{BTR_TAG_OTHER}] \
                 #[{BTR_TAG_DEAD}] #[{BTR_NOT_A_TAG}]"
        )))
        .len(),
        5,
        "the fixture must arm every filter — five tokens parsed"
    );
    assert_eq!(
        rebuild_block_tag_refs_from_content(&pool)
            .await
            .expect("from-content rebuild"),
        [(BTR_SRC.to_owned(), BTR_TAG_SAME.to_owned())]
            .into_iter()
            .collect::<std::collections::BTreeSet<_>>(),
        "only the live, same-space TAG is an edge: not the cross-space tag, not the \
         soft-deleted one, not the content block, and NOT the tag whose own space_id \
         is NULL (production compares the raw column, with no owning-page fallback)"
    );

    // Direction 1 — MISSING. The token is in the content; no maintainer ran.
    let missing = block_tag_refs_reconciliation_failure(&pool, "content written, no reindex ran")
        .await
        .expect("oracle must report the unmaintained row");
    assert!(
        missing.contains("block_tag_refs.row") && missing.contains("no row in block_tag_refs"),
        "expected a missing-row divergence, got:\n{missing}"
    );
    assert!(
        missing.contains("in 1 place(s)"),
        "exactly one token is an edge; reporting more means a filter was dropped, \
         got:\n{missing}"
    );
    // Asserted over the DIVERGENCE SET, not the rendered report: the report
    // shows only `divergences.first()`, so a string check here would pass
    // vacuously for any token that sorts after the first.
    let divergences = reconcile_block_tag_refs(&pool, &dump_blocks(&pool).await.expect("dump"))
        .await
        .expect("reconcile_block_tag_refs");
    for excluded in [BTR_TAG_PENDING, BTR_TAG_OTHER, BTR_TAG_DEAD, BTR_NOT_A_TAG] {
        assert!(
            !divergences.iter().any(|d| d.key.contains(excluded)),
            "{excluded} is correctly not an edge; reporting it would mean the oracle \
             dropped the filter it is auditing, got:\n{divergences:#?}"
        );
    }

    // Production's own writer settles it. This is the whole claim: a
    // from-CONTENT rebuild and `reindex_block_tag_refs` agree.
    agaric_store::cache::reindex_block_tag_refs(&pool, BTR_SRC)
        .await
        .expect("reindex_block_tag_refs");

    // The TABLE, not just the oracle's opinion of it.
    assert_eq!(
        btr_stored_tags(&pool, BTR_SRC).await,
        vec![BTR_TAG_SAME.to_owned()],
        "production must have written exactly the one edge the fold predicted"
    );
    assert_block_tag_refs_reconciled(&pool, "after production's own reindex").await;
}

/// Direction 2 — EXTRA: the token goes, the row does not.
#[tokio::test]
async fn block_tag_refs_oracle_reports_a_row_the_content_no_longer_names_3345() {
    let (pool, _dir) = btr_fixture().await;
    agaric_store::cache::reindex_block_tag_refs(&pool, BTR_SRC)
        .await
        .expect("reindex_block_tag_refs");
    assert_block_tag_refs_reconciled(&pool, "settled fixture").await;

    // The apply landed and the reindex has not run yet.
    bl_set_content(&pool, BTR_SRC, "the tag is gone now").await;

    let extra = block_tag_refs_reconciliation_failure(&pool, "token removed, no reindex ran")
        .await
        .expect("oracle must report the stale row");
    assert!(
        extra.contains("a row in block_tag_refs") && extra.contains(BTR_TAG_SAME),
        "expected an extra-row divergence naming the stale tag, got:\n{extra}"
    );

    agaric_store::cache::reindex_block_tag_refs(&pool, BTR_SRC)
        .await
        .expect("reindex_block_tag_refs");
    assert_eq!(
        btr_stored_tags(&pool, BTR_SRC).await,
        Vec::<String>::new(),
        "the reindexer's DELETE arm must have taken the row"
    );
    assert_block_tag_refs_reconciled(&pool, "after the reindex dropped the stale row").await;
}

/// The deliberate departure, pinned. A soft delete does not touch `content` and
/// no delete arm enqueues `ReindexBlockTagRefs`, so a tombstoned source KEEPS
/// its rows by design. Scope [`fold_content_tag_targets`] by liveness — i.e.
/// transcribe production's read literally — and this test reddens, because the
/// EXTRA arm then fires on every ordinary block deletion.
#[tokio::test]
async fn block_tag_refs_oracle_leaves_the_tombstoned_source_alone_3345() {
    let (pool, _dir) = btr_fixture().await;
    agaric_store::cache::reindex_block_tag_refs(&pool, BTR_SRC)
        .await
        .expect("reindex_block_tag_refs");
    assert_block_tag_refs_reconciled(&pool, "settled fixture").await;

    // dynamic-sql: test-only fault injection (not a production query path).
    sqlx::query("UPDATE blocks SET deleted_at = 1 WHERE id = ?")
        .bind(BTR_SRC)
        .execute(&pool)
        .await
        .expect("soft-delete the source");

    assert_eq!(
        btr_stored_tags(&pool, BTR_SRC).await,
        vec![BTR_TAG_SAME.to_owned()],
        "the row survives the soft delete — that is the window, not a bug"
    );
    assert_block_tag_refs_reconciled(&pool, "tombstoned source, rows not reindexed away").await;
}

/// The two grammars are independent copies ON PURPOSE, so drift has to be a
/// named failure rather than a wave of unexplained divergences.
#[test]
fn oracle_tag_grammar_matches_production_3345() {
    let corpus = [
        format!("plain #[{BTR_TAG_SAME}] token"),
        format!("two #[{BTR_TAG_SAME}] and #[{BTR_TAG_OTHER}]"),
        // Near-misses production rejects: lowercase, wrong length, the
        // page-link and block-ref delimiters, and a bare `#` word.
        "#[abcdefghijklmnopqrstuvwxyz]".to_owned(),
        "#[0123456789]".to_owned(),
        format!("[[{BTR_TAG_SAME}]]"),
        format!("(({BTR_TAG_SAME}))"),
        "#hashtag".to_owned(),
        String::new(),
    ];
    for text in &corpus {
        let ours = fold_content_tag_targets(Some(text));
        let theirs: std::collections::BTreeSet<String> = agaric_store::cache::TAG_REF_RE
            .captures_iter(text)
            .map(|cap| cap[1].to_owned())
            .collect();
        assert_eq!(
            ours, theirs,
            "oracle and production tag grammars disagree on {text:?}"
        );
    }
}

// ---------------------------------------------------------------------------
// Artefact 13 — `tags_cache`
// ---------------------------------------------------------------------------

const TC_PAGE: &str = "01TCPAGE334500000000000000";
const TC_SRC_A: &str = "01TCSRCA334500000000000000";
const TC_SRC_B: &str = "01TCSRCB334500000000000000";
const TC_SRC_DEAD: &str = "01TCSRCDEAD334500000000000";
const TC_TAG_USED: &str = "01TCTAGUSED334500000000000";
const TC_TAG_ZERO: &str = "01TCTAGZERO334500000000000";
const TC_TAG_NULL: &str = "01TCTAGNULL334500000000000";
const TC_TAG_DEAD: &str = "01TCTAGDEAD334500000000000";
const TC_DUP_LO: &str = "01TCDUPAA33450000000000000";
const TC_DUP_HI: &str = "01TCDUPZZ33450000000000000";

/// Seed a tag block with explicit content (or NULL) and liveness.
async fn tc_insert_tag(
    pool: &sqlx::SqlitePool,
    id: &str,
    content: Option<&str>,
    deleted_at: Option<i64>,
) {
    // dynamic-sql: test-only fixture seed (not a production query path).
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id, deleted_at) \
         VALUES (?, 'tag', ?, ?, 1, ?, ?)",
    )
    .bind(id)
    .bind(content)
    .bind(TC_PAGE)
    .bind(TC_PAGE)
    .bind(deleted_at)
    .execute(pool)
    .await
    .expect("seed tag block");
}

async fn tc_tag_edge(pool: &sqlx::SqlitePool, block_id: &str, tag_id: &str) {
    // dynamic-sql: test-only fixture seed (not a production query path).
    sqlx::query("INSERT INTO block_tags (block_id, tag_id) VALUES (?, ?)")
        .bind(block_id)
        .bind(tag_id)
        .execute(pool)
        .await
        .expect("seed block_tags");
}

async fn tc_inline_ref(pool: &sqlx::SqlitePool, source_id: &str, tag_id: &str) {
    // dynamic-sql: test-only fixture seed (not a production query path).
    sqlx::query("INSERT INTO block_tag_refs (source_id, tag_id) VALUES (?, ?)")
        .bind(source_id)
        .bind(tag_id)
        .execute(pool)
        .await
        .expect("seed block_tag_refs");
}

/// Every rule in `DESIRED_TAGS_SQL` plus the #626/#1990 dedup, each armed by a
/// case that must fail it.
async fn tc_fixture() -> (sqlx::SqlitePool, TempDir) {
    let dir = TempDir::new().expect("tempdir");
    let pool = crate::db::init_pool(&dir.path().join("tags_cache.db"))
        .await
        .expect("init_pool");

    bl_insert_page(&pool, TC_PAGE, None).await;
    bl_insert_content(&pool, TC_SRC_A, TC_PAGE, None, "a").await;
    bl_insert_content(&pool, TC_SRC_B, TC_PAGE, None, "b").await;
    bl_insert_content(&pool, TC_SRC_DEAD, TC_PAGE, None, "gone").await;
    // dynamic-sql: test-only fixture seed.
    sqlx::query("UPDATE blocks SET deleted_at = 1 WHERE id = ?")
        .bind(TC_SRC_DEAD)
        .execute(&pool)
        .await
        .expect("tombstone the source");

    tc_insert_tag(&pool, TC_TAG_USED, Some("used"), None).await;
    tc_insert_tag(&pool, TC_TAG_ZERO, Some("zero"), None).await;
    // NULL content → no row at all (`b.content IS NOT NULL`).
    tc_insert_tag(&pool, TC_TAG_NULL, None, None).await;
    // Deleted → no row (`b.deleted_at IS NULL`).
    tc_insert_tag(&pool, TC_TAG_DEAD, Some("dead"), Some(1)).await;
    // A NON-ASCII case pair. `normalize_tag_name` folds these to one
    // key; SQLite's `COLLATE NOCASE` folds ASCII only and would keep both,
    // which is the exact latent hazard #1990 fixed. Smallest id wins.
    tc_insert_tag(&pool, TC_DUP_LO, Some("Σigma"), None).await;
    tc_insert_tag(&pool, TC_DUP_HI, Some("σigma"), None).await;

    // TC_SRC_A tags TC_TAG_USED BOTH explicitly and inline: the `UNION` dedups
    // the pair, so this is ONE usage, not two.
    tc_tag_edge(&pool, TC_SRC_A, TC_TAG_USED).await;
    tc_inline_ref(&pool, TC_SRC_A, TC_TAG_USED).await;
    // A second, distinct live source.
    tc_inline_ref(&pool, TC_SRC_B, TC_TAG_USED).await;
    // A DEAD source must not count.
    tc_tag_edge(&pool, TC_SRC_DEAD, TC_TAG_USED).await;

    seed_fts_index(&pool).await;
    (pool, dir)
}

/// The dedup key is `(space_id, normalized name)`: the same name in
/// two spaces is two rows, each carrying its own space, and production's
/// rebuild writes exactly what the fold derives. A fold that still deduped
/// vault-wide would drop the larger-id space's row and diverge here.
#[tokio::test]
async fn tags_cache_keeps_one_row_per_space_for_a_shared_name_5237() {
    let (pool, _dir) = tc_fixture().await;
    const WORK: &str = "01TCSPACEWORK5237000000000";
    const HOME: &str = "01TCSPACEHOME5237000000000";
    const TODO_WORK: &str = "01TCTODOWORK52370000000000";
    const TODO_HOME: &str = "01TCTODOHOME52370000000000";
    for space in [WORK, HOME] {
        bl_insert_page(&pool, space, None).await;
        bl_register_space(&pool, space).await;
    }
    for (id, space) in [(TODO_WORK, WORK), (TODO_HOME, HOME)] {
        tc_insert_tag(&pool, id, Some("todo"), None).await;
        // dynamic-sql: test-only fixture seed.
        sqlx::query("UPDATE blocks SET space_id = ? WHERE id = ?")
            .bind(space)
            .bind(id)
            .execute(&pool)
            .await
            .expect("stamp the tag's space");
    }

    let expected = rebuild_tags_cache_from_base(&pool, &dump_blocks(&pool).await.expect("dump"))
        .await
        .expect("from-base rebuild");
    assert_eq!(
        expected[TODO_WORK],
        DerivedTagRow {
            name: "todo".to_owned(),
            usage_count: 0,
            space_id: Some(WORK.to_owned()),
        },
        "Work's `todo` is its own row"
    );
    assert_eq!(
        expected[TODO_HOME],
        DerivedTagRow {
            name: "todo".to_owned(),
            usage_count: 0,
            space_id: Some(HOME.to_owned()),
        },
        "Home's `todo` is its own row, not the loser of a vault-wide tie-break"
    );

    agaric_store::cache::rebuild_tags_cache(&pool)
        .await
        .expect("rebuild_tags_cache");
    assert_tags_cache_reconciled(&pool, "two spaces sharing a tag name").await;
}

/// A holder on a template page, and the template page itself, do not
/// count: the fold leaves them out, and production's rebuild writes exactly
/// what the fold derives.
#[tokio::test]
async fn tags_cache_leaves_out_template_pages_and_their_blocks_6659() {
    let (pool, _dir) = tc_fixture().await;
    const TEMPLATE: &str = "01TCTEMPLATE66590000000000";
    const SLOT: &str = "01TCSLOT665900000000000000";
    bl_insert_page(&pool, TEMPLATE, None).await;
    bl_insert_content(&pool, SLOT, TEMPLATE, None, "placeholder").await;
    // dynamic-sql: test-only fixture seed.
    sqlx::query(
        "INSERT INTO block_properties (block_id, key, value_text) VALUES (?, 'template', 'true')",
    )
    .bind(TEMPLATE)
    .execute(&pool)
    .await
    .expect("mark the template page");
    tc_tag_edge(&pool, TEMPLATE, TC_TAG_USED).await;
    tc_tag_edge(&pool, SLOT, TC_TAG_USED).await;
    tc_inline_ref(&pool, SLOT, TC_TAG_ZERO).await;

    let expected = rebuild_tags_cache_from_base(&pool, &dump_blocks(&pool).await.expect("dump"))
        .await
        .expect("from-base rebuild");
    assert_eq!(
        (
            expected[TC_TAG_USED].usage_count,
            expected[TC_TAG_ZERO].usage_count
        ),
        (2, 0),
        "the fixture's two live holders, and neither the template page nor its block"
    );

    agaric_store::cache::rebuild_tags_cache(&pool)
        .await
        .expect("rebuild_tags_cache");
    assert_tags_cache_reconciled(&pool, "holders on a template page").await;
}

/// **The acceptance criterion.** `tags_cache` reconciles against a from-base
/// fold, and every rule the fold transcribes is armed.
#[tokio::test]
async fn tags_cache_reconciles_and_reports_a_stale_count_3345() {
    let (pool, _dir) = tc_fixture().await;

    // NON-VACUITY by VALUE. The expected set is exactly three rows, and the
    // count is 2 — one deduped double-tagged source plus one inline-only
    // source, with the dead source excluded.
    let expected = rebuild_tags_cache_from_base(&pool, &dump_blocks(&pool).await.expect("dump"))
        .await
        .expect("from-base rebuild");
    assert_eq!(
        expected.keys().collect::<Vec<_>>(),
        vec![TC_DUP_LO, TC_TAG_USED, TC_TAG_ZERO],
        "a NULL-content tag, a deleted tag, and the LOSER of the duplicate-name \
         tie-break all get no row; got {expected:#?}"
    );
    assert_eq!(
        expected[TC_TAG_USED].usage_count, 2,
        "the double-tagged source counts ONCE (UNION, not UNION ALL) and the \
         tombstoned source not at all"
    );
    assert_eq!(
        expected[TC_TAG_ZERO].usage_count, 0,
        "an unused tag still gets a row, via the LEFT JOIN + COALESCE arm"
    );
    assert_eq!(
        expected[TC_DUP_LO].name, "Σigma",
        "the surviving row keeps the raw content column, not the normalised key"
    );

    // Production's own writer settles it.
    agaric_store::cache::rebuild_tags_cache(&pool)
        .await
        .expect("rebuild_tags_cache");
    assert_tags_cache_reconciled(&pool, "after production's own rebuild").await;

    // Direction 1 — a drifted column. The tag is in no space, and the
    // `tags_cache.space_id` it drifts to is a registered one.
    // dynamic-sql: test-only fault injection.
    sqlx::query("INSERT INTO spaces (id) VALUES (?)")
        .bind(TC_TAG_ZERO)
        .execute(&pool)
        .await
        .expect("register a space");
    for (column, wrong) in [
        ("name", "renamed"),
        ("usage_count", "99"),
        ("space_id", TC_TAG_ZERO),
    ] {
        // dynamic-sql: test-only fault injection.
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "UPDATE tags_cache SET {column} = ? WHERE tag_id = ?"
        )))
        .bind(wrong)
        .bind(TC_TAG_USED)
        .execute(&pool)
        .await
        .expect("drift the column");
        let drift = tags_cache_reconciliation_failure(&pool, "column drifted")
            .await
            .expect("oracle must report the drifted column");
        assert!(
            drift.contains(&format!("tags_cache.{column}")) && drift.contains(TC_TAG_USED),
            "expected a {column} divergence naming the tag, got:\n{drift}"
        );
        agaric_store::cache::rebuild_tags_cache(&pool)
            .await
            .expect("rebuild_tags_cache");
    }

    // Direction 2 — a row the base rows do not justify.
    // dynamic-sql: test-only fault injection.
    sqlx::query(
        "INSERT INTO tags_cache (tag_id, name, usage_count, updated_at) \
         VALUES (?, 'ghost', 0, '2026-01-01T00:00:00Z')",
    )
    .bind(TC_TAG_DEAD)
    .execute(&pool)
    .await
    .expect("insert a ghost row");
    let extra = tags_cache_reconciliation_failure(&pool, "ghost row")
        .await
        .expect("oracle must report the ghost row");
    assert!(
        extra.contains("tags_cache.row") && extra.contains(TC_TAG_DEAD),
        "expected an extra-row divergence naming the deleted tag, got:\n{extra}"
    );
}

/// #1990, pinned on its own: identity is `normalize_tag_name`, not
/// `COLLATE NOCASE`. Fold the pair with an ASCII-only rule and both survive,
/// which is the multi-device hazard — the sync engine merges them under one
/// key while the cache splits them into two rows.
#[tokio::test]
async fn tags_cache_dedup_folds_non_ascii_case_variants_3345() {
    let (pool, _dir) = tc_fixture().await;
    let expected = rebuild_tags_cache_from_base(&pool, &dump_blocks(&pool).await.expect("dump"))
        .await
        .expect("from-base rebuild");

    assert!(
        expected.contains_key(TC_DUP_LO) && !expected.contains_key(TC_DUP_HI),
        "`Σigma` and `σigma` are ONE tag under normalize_tag_name, and the smaller \
         id survives; got {expected:#?}"
    );
    // The claim this test exists for, as the pair that discriminates it. Full
    // Unicode lowercasing folds `Σ`/`σ` — so normalize_tag_name merges them —
    // while NOCASE folds ASCII ONLY, so a rule based on it would emit two rows
    // and collide on UNIQUE(name). Both halves are needed: the first alone
    // passes for an ASCII pair too, and rewriting the fixture to `Aigma`/`aigma`
    // would leave it green while the test stopped discriminating.
    assert_eq!(
        "Σigma".to_lowercase(),
        "σigma",
        "the pair must be a genuine case variant for normalize_tag_name to fold"
    );
    assert_ne!(
        "Σigma".to_ascii_lowercase(),
        "σigma",
        "the pair must be NON-ASCII, or NOCASE would fold it too and this proves nothing"
    );
}

// ---------------------------------------------------------------------------
// Artefact 14 — `block_tag_inherited`
// ---------------------------------------------------------------------------

const TI_PAGE: &str = "01TIPAGE562800000000000000";
const TI_A: &str = "01TIBLKAA56280000000000000";
const TI_B: &str = "01TIBLKBB56280000000000000";
const TI_C: &str = "01TIBLKCC56280000000000000";
const TI_DEAD: &str = "01TIDEAD562800000000000000";
const TI_UNDER: &str = "01TIUNDER56280000000000000";
const TI_TAG: &str = "01TITAG5628000000000000000";
const TI_TAG_DEAD: &str = "01TITAGDEAD562800000000000";

/// Every rule in `tag_inheritance::rebuild_all`'s definition, each armed by a
/// row that fails it:
///
/// ```text
/// TI_PAGE [#TAG_DEAD]          a soft-deleted tag still propagates
/// ├ TI_TAG                     a tag block inherits like any block
/// ├ TI_TAG_DEAD (deleted)
/// └ TI_A [#TAG]                no row for its own tag
///   ├ TI_B [#TAG]              holds the tag AND inherits it from A
///   │ └ TI_C                   nearest tagger wins: B, not A
///   └ TI_DEAD (deleted) [#TAG] a tombstone gets no row and is no source
///     └ TI_UNDER               the climb stops at the tombstone
/// ```
async fn ti_fixture() -> (sqlx::SqlitePool, TempDir) {
    let dir = TempDir::new().expect("tempdir");
    let pool = crate::db::init_pool(&dir.path().join("inherited.db"))
        .await
        .expect("init_pool");

    insert_page_block(&pool, TI_PAGE, "Inherit", None).await;
    btr_insert_tag(&pool, TI_TAG, TI_PAGE, None, None).await;
    btr_insert_tag(&pool, TI_TAG_DEAD, TI_PAGE, None, Some(1)).await;
    insert_content_block(&pool, TI_A, Some(TI_PAGE), Some(TI_PAGE)).await;
    insert_content_block(&pool, TI_B, Some(TI_A), Some(TI_PAGE)).await;
    insert_content_block(&pool, TI_C, Some(TI_B), Some(TI_PAGE)).await;
    insert_content_block(&pool, TI_DEAD, Some(TI_A), Some(TI_PAGE)).await;
    insert_content_block(&pool, TI_UNDER, Some(TI_DEAD), Some(TI_PAGE)).await;
    soft_delete_block(&pool, TI_DEAD).await;

    tc_tag_edge(&pool, TI_PAGE, TI_TAG_DEAD).await;
    tc_tag_edge(&pool, TI_A, TI_TAG).await;
    tc_tag_edge(&pool, TI_B, TI_TAG).await;
    tc_tag_edge(&pool, TI_DEAD, TI_TAG).await;

    (pool, dir)
}

/// Run a block_tag_inherited write the way a corrupting arm would leave it.
async fn ti_exec(pool: &sqlx::SqlitePool, sql: &'static str, binds: &[&str]) {
    // dynamic-sql: test-only fault injection.
    let mut query = sqlx::query(sql);
    for bind in binds {
        query = query.bind(*bind);
    }
    query.execute(pool).await.expect("fault injection");
}

/// The `block_tag_inherited.*` divergences, as `(artefact, key, expected,
/// actual)`, from the per-op gate or from the whole-vault sweep.
async fn ti_divergences(
    pool: &sqlx::SqlitePool,
    whole_vault: bool,
) -> Vec<(&'static str, String, String, String)> {
    let divergences = if whole_vault {
        reconcile_all(
            pool,
            &agaric_engine::loro::shared::LoroState::new(),
            None,
            eq_today(),
        )
        .await
        .expect("reconcile_all")
    } else {
        reconcile(pool, &dump_blocks(pool).await.expect("dump"))
            .await
            .expect("reconcile")
    };
    divergences
        .into_iter()
        .filter(|d| d.artefact.starts_with("block_tag_inherited"))
        .map(|d| (d.artefact, d.key, d.expected, d.actual))
        .collect()
}

/// **#5628 acceptance.** The fold agrees with production's arbiter on every
/// armed rule; then one stale row, one missing row and one stale ancestor are
/// each reported by name, membership through the per-op gate and provenance
/// through the whole-vault sweep only.
#[tokio::test]
async fn block_tag_inherited_reconciles_and_reports_each_drift_5628() {
    let (pool, _dir) = ti_fixture().await;

    let blocks = dump_blocks(&pool).await.expect("dump");
    let folded = rebuild_block_tag_inherited_from_base(&pool, &blocks)
        .await
        .expect("fold");
    let row =
        |block: &str, tag: &str, from: &str| ((block.to_owned(), tag.to_owned()), from.to_owned());
    let want: BTreeMap<(String, String), String> = [
        row(TI_A, TI_TAG_DEAD, TI_PAGE),
        row(TI_B, TI_TAG, TI_A),
        row(TI_B, TI_TAG_DEAD, TI_PAGE),
        row(TI_C, TI_TAG, TI_B),
        row(TI_C, TI_TAG_DEAD, TI_PAGE),
        row(TI_TAG, TI_TAG_DEAD, TI_PAGE),
    ]
    .into_iter()
    .collect();
    assert_eq!(folded, want, "the fold must apply every armed rule");

    agaric_store::tag_inheritance::rebuild_all(&pool)
        .await
        .expect("production rebuild_all");
    assert_eq!(
        ti_divergences(&pool, true).await,
        Vec::new(),
        "production's arbiter and the fold agree on every armed rule"
    );

    // A missed cohort, a row a tombstone should have cleared, and the #2669
    // shape: C still credited to the farther tagger A.
    ti_exec(
        &pool,
        "DELETE FROM block_tag_inherited WHERE block_id = ? AND tag_id = ?",
        &[TI_B, TI_TAG_DEAD],
    )
    .await;
    ti_exec(
        &pool,
        "INSERT INTO block_tag_inherited (block_id, tag_id, inherited_from) VALUES (?, ?, ?)",
        &[TI_UNDER, TI_TAG, TI_A],
    )
    .await;
    ti_exec(
        &pool,
        "UPDATE block_tag_inherited SET inherited_from = ? WHERE block_id = ? AND tag_id = ?",
        &[TI_A, TI_C, TI_TAG],
    )
    .await;

    let missing = (
        "block_tag_inherited.row",
        format!("{TI_B} -> {TI_TAG_DEAD}"),
    );
    let extra = ("block_tag_inherited.row", format!("{TI_UNDER} -> {TI_TAG}"));
    let keys = |found: &[(&'static str, String, String, String)]| {
        found
            .iter()
            .map(|(artefact, key, _, _)| (*artefact, key.clone()))
            .collect::<Vec<_>>()
    };
    assert_eq!(
        keys(&ti_divergences(&pool, false).await),
        vec![missing.clone(), extra.clone()],
        "the per-op gate reports membership, missing first, and never provenance"
    );
    let swept = ti_divergences(&pool, true).await;
    assert_eq!(
        keys(&swept),
        vec![
            missing,
            extra,
            (
                "block_tag_inherited.inherited_from",
                format!("{TI_C} -> {TI_TAG}")
            ),
        ],
        "the sweep adds the stale ancestor after the gate's rows"
    );
    assert_eq!(
        (swept[2].2.as_str(), swept[2].3.as_str()),
        (TI_B, TI_A),
        "the nearest tagger is expected; the farther one is held"
    );

    agaric_store::tag_inheritance::rebuild_all(&pool)
        .await
        .expect("production rebuild_all");
    assert_eq!(
        ti_divergences(&pool, true).await,
        Vec::new(),
        "production's rebuild clears every reported drift"
    );
}

// ---------------------------------------------------------------------------
// Artefact 15 — `blocks` against the Loro engine; the column and
// membership arms are driven through the command path in
// `commands::reconciliation`'s tests.
// ---------------------------------------------------------------------------

/// A doc that cannot be read fails the run rather than reading as an engine
/// that holds nothing, which would report every block in its space missing.
#[test]
fn an_unreadable_engine_doc_fails_the_run_5628() {
    let err = read_engine_space(b"not a loro snapshot")
        .err()
        .expect("garbage bytes are not a doc");
    assert!(
        matches!(err, AppError::Validation { .. }),
        "the import error surfaces, got {err:?}"
    );
}

/// Two devices can each make a node for one block id; a block with one node is
/// not reported.
#[test]
fn a_block_with_two_nodes_is_reported_and_one_with_a_single_node_is_not() {
    let nodes = |spaces: &[&str]| spaces.iter().map(ToString::to_string).collect();
    let view = EngineView {
        nodes: BTreeMap::from([
            ("ONE".to_owned(), nodes(&["S"])),
            ("TWO".to_owned(), nodes(&["S", "S"])),
        ]),
        ..EngineView::default()
    };
    let mut out = Vec::new();
    diff_engine_copies(&view, &mut out);
    let reported: Vec<_> = out.iter().map(|d| (d.artefact, d.key.as_str())).collect();
    assert_eq!(reported, [("engine.blocks.copies", "TWO")]);
}

// ---------------------------------------------------------------------------
// Artefact 10 — `agenda_cache`
// ---------------------------------------------------------------------------

const AG_PAGE: &str = "01AGPAGE334500000000000000";
const AG_TPAGE: &str = "01AGTPAGE33450000000000000";
const AG_JTPAGE: &str = "01AGJTPAGE3345000000000000";
const AG_JTCHILD: &str = "01AGJTCHILD334500000000000";
const AG_PROP: &str = "01AGPROP334500000000000000";
const AG_TWOPROP: &str = "01AGTWOPROP334500000000000";
const AG_TAGGED: &str = "01AGTAGGED3345000000000000";
const AG_WINNER: &str = "01AGWINNER3345000000000000";
const AG_DUE: &str = "01AGDUE3345000000000000000";
const AG_SCHED: &str = "01AGSCHED33450000000000000";
const AG_BOTHCOL: &str = "01AGBTHCX33450000000000000";
const AG_DEAD: &str = "01AGDEAD334500000000000000";
const AG_TCHILD: &str = "01AGTCHD334500000000000000";
const AG_LIFE: &str = "01AGLIFE507400000000000000";
const AG_TAG_D3: &str = "01AGTAGD333450000000000000";
const AG_TAG_D4: &str = "01AGTAGD433450000000000000";
const AG_TAG_DEAD: &str = "01AGTAGDEAD334500000000000";
const AG_TAG_PLAIN: &str = "01AGTAGPN33450000000000000";
const AG_TAG_SLASHED: &str = "01AGTAGPN33450000000000009";
const AG_TAG_UPPER: &str = "01AGTAGPPR3345000000000000";

/// `tc_insert_tag` hardcodes the tags_cache fixture's page as the parent, so
/// this fixture needs its own.
async fn ag_insert_tag(pool: &sqlx::SqlitePool, id: &str, content: &str, deleted_at: Option<i64>) {
    // dynamic-sql: test-only fixture seed (not a production query path).
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id, deleted_at) \
         VALUES (?, 'tag', ?, ?, 1, ?, ?)",
    )
    .bind(id)
    .bind(content)
    .bind(AG_PAGE)
    .bind(AG_PAGE)
    .bind(deleted_at)
    .execute(pool)
    .await
    .expect("seed tag block");
}

async fn ag_date_property(pool: &sqlx::SqlitePool, block_id: &str, key: &str, date: &str) {
    // dynamic-sql: test-only fixture seed (not a production query path).
    sqlx::query("INSERT INTO block_properties (block_id, key, value_date) VALUES (?, ?, ?)")
        .bind(block_id)
        .bind(key)
        .bind(date)
        .execute(pool)
        .await
        .expect("seed date property");
}

/// `due_date` and `scheduled_date` are `blocks` COLUMNS — the
/// `key_not_reserved` CHECK on `block_properties` forbids them as property
/// rows, which is why they are a separate agenda arm at all.
async fn ag_set_columns(
    pool: &sqlx::SqlitePool,
    block_id: &str,
    due: Option<&str>,
    scheduled: Option<&str>,
) {
    // dynamic-sql: test-only fixture seed (not a production query path).
    sqlx::query("UPDATE blocks SET due_date = ?, scheduled_date = ? WHERE id = ?")
        .bind(due)
        .bind(scheduled)
        .bind(block_id)
        .execute(pool)
        .await
        .expect("seed agenda columns");
}

/// Every rule in `DESIRED_AGENDA_SQL`, each armed by a case that must fail it.
async fn ag_fixture() -> (sqlx::SqlitePool, TempDir) {
    let dir = TempDir::new().expect("tempdir");
    let pool = crate::db::init_pool(&dir.path().join("agenda_cache.db"))
        .await
        .expect("init_pool");

    bl_insert_page(&pool, AG_PAGE, None).await;
    bl_insert_page(&pool, AG_TPAGE, None).await;
    // The template markers.
    pa_text_property(&pool, AG_TPAGE, "template", "true").await;
    bl_insert_page(&pool, AG_JTPAGE, None).await;
    pa_text_property(&pool, AG_JTPAGE, "journal-template", "true").await;
    // Another value, or `true` under another key, makes no template.
    pa_text_property(&pool, AG_PAGE, "template", "Daily").await;
    pa_text_property(&pool, AG_PAGE, "archived", "true").await;

    // Arm 0 — a property with a non-NULL value_date.
    bl_insert_content(&pool, AG_PROP, AG_PAGE, None, "prop").await;
    ag_date_property(&pool, AG_PROP, "deadline", "2026-03-01").await;

    // Arm 0, AMBIGUOUS — two properties, one date, one block. `ORDER BY date,
    // block_id, prio` leaves these two in unspecified order and the dedup keeps
    // whichever came first, so BOTH sources are correct.
    bl_insert_content(&pool, AG_TWOPROP, AG_PAGE, None, "two").await;
    ag_date_property(&pool, AG_TWOPROP, "alpha", "2026-03-02").await;
    ag_date_property(&pool, AG_TWOPROP, "beta", "2026-03-02").await;

    // Arm 1 — a `date/YYYY-MM-DD` tag.
    ag_insert_tag(&pool, AG_TAG_D3, "date/2026-03-03", None).await;
    ag_insert_tag(&pool, AG_TAG_D4, "date/2026-03-04", None).await;
    // Deleted tag → contributes nothing (`t.deleted_at IS NULL`).
    ag_insert_tag(&pool, AG_TAG_DEAD, "date/2026-03-08", Some(1)).await;
    // Not date-shaped → contributes nothing.
    ag_insert_tag(&pool, AG_TAG_PLAIN, "project", None).await;
    ag_insert_tag(&pool, AG_TAG_SLASHED, "date/2026-03/15", None).await;
    // `LIKE 'date/%'` is ASCII case-insensitive, so this IS a date tag.
    ag_insert_tag(&pool, AG_TAG_UPPER, "DATE/2026-03-09", None).await;

    bl_insert_content(&pool, AG_TAGGED, AG_PAGE, None, "tagged").await;
    tc_tag_edge(&pool, AG_TAGGED, AG_TAG_D3).await;
    tc_tag_edge(&pool, AG_TAGGED, AG_TAG_DEAD).await;
    tc_tag_edge(&pool, AG_TAGGED, AG_TAG_PLAIN).await;
    tc_tag_edge(&pool, AG_TAGGED, AG_TAG_SLASHED).await;
    tc_tag_edge(&pool, AG_TAGGED, AG_TAG_UPPER).await;

    // PRECEDENCE — a tag and a due_date naming the SAME day. prio 1 beats 2, so
    // the tag wins; swap the two prios and this row changes source.
    bl_insert_content(&pool, AG_WINNER, AG_PAGE, None, "winner").await;
    tc_tag_edge(&pool, AG_WINNER, AG_TAG_D4).await;
    ag_set_columns(&pool, AG_WINNER, Some("2026-03-04"), None).await;

    // Arms 2 and 3, uncontested, then contested against each other.
    bl_insert_content(&pool, AG_DUE, AG_PAGE, None, "due").await;
    ag_set_columns(&pool, AG_DUE, Some("2026-03-05"), None).await;
    bl_insert_content(&pool, AG_SCHED, AG_PAGE, None, "sched").await;
    ag_set_columns(&pool, AG_SCHED, None, Some("2026-03-06")).await;
    bl_insert_content(&pool, AG_BOTHCOL, AG_PAGE, None, "both").await;
    ag_set_columns(&pool, AG_BOTHCOL, Some("2026-03-07"), Some("2026-03-07")).await;

    // Deleted source block → nothing, from any arm.
    bl_insert_content(&pool, AG_DEAD, AG_PAGE, None, "dead").await;
    ag_date_property(&pool, AG_DEAD, "deadline", "2026-03-10").await;
    ag_set_columns(&pool, AG_DEAD, Some("2026-03-10"), None).await;
    // dynamic-sql: test-only fixture seed.
    sqlx::query("UPDATE blocks SET deleted_at = 1 WHERE id = ?")
        .bind(AG_DEAD)
        .execute(&pool)
        .await
        .expect("tombstone the source");

    // A live block whose OWNING PAGE is a template → nothing.
    bl_insert_content(&pool, AG_TCHILD, AG_TPAGE, None, "tchild").await;
    ag_set_columns(&pool, AG_TCHILD, Some("2026-03-11"), None).await;
    bl_insert_content(&pool, AG_JTCHILD, AG_JTPAGE, None, "jtchild").await;
    ag_set_columns(&pool, AG_JTCHILD, Some("2026-03-11"), None).await;

    // Lifecycle timestamps → nothing, from arm 0.
    bl_insert_content(&pool, AG_LIFE, AG_PAGE, None, "life").await;
    ag_date_property(&pool, AG_LIFE, "created_at", "2026-03-12").await;
    ag_date_property(&pool, AG_LIFE, "completed_at", "2026-03-13").await;
    ag_date_property(&pool, AG_LIFE, "repeat-until", "2026-03-14").await;

    (pool, dir)
}

fn ag_key(date: &str, block: &str) -> (String, String) {
    (date.to_owned(), block.to_owned())
}

/// **The acceptance criterion.** `agenda_cache` reconciles against a from-base
/// fold, and every rule the fold transcribes is armed.
#[tokio::test]
async fn agenda_cache_reconciles_and_reports_a_stale_row_3345() {
    let (pool, _dir) = ag_fixture().await;

    // NON-VACUITY by VALUE: the whole expected map, not a subset. A block that
    // is deleted, or lives under a template page, or carries a tag that is
    // deleted or not date-shaped, is absent — and absence is only meaningful
    // against a keyset asserted in full.
    let expected = rebuild_agenda_cache_from_base(&pool, &dump_blocks(&pool).await.expect("dump"))
        .await
        .expect("from-base rebuild");
    let keys: Vec<(String, String)> = expected.keys().cloned().collect();
    assert_eq!(
        keys,
        vec![
            ag_key("2026-03-01", AG_PROP),
            ag_key("2026-03-02", AG_TWOPROP),
            ag_key("2026-03-03", AG_TAGGED),
            ag_key("2026-03-04", AG_WINNER),
            ag_key("2026-03-05", AG_DUE),
            ag_key("2026-03-06", AG_SCHED),
            ag_key("2026-03-07", AG_BOTHCOL),
            ag_key("2026-03-09", AG_TAGGED),
        ],
        "the deleted block (2026-03-10), the template page's child (2026-03-11), \
         the deleted tag's day (2026-03-08) and the lifecycle timestamps \
         (2026-03-12..14) must all be absent; got {expected:#?}"
    );

    let one = |date: &str, block: &str| -> String {
        let set = &expected[&ag_key(date, block)];
        assert_eq!(
            set.len(),
            1,
            "{date}/{block} should be unambiguous: {set:?}"
        );
        set.iter().next().expect("one source").clone()
    };
    assert_eq!(one("2026-03-01", AG_PROP), "property:deadline");
    assert_eq!(one("2026-03-03", AG_TAGGED), format!("tag:{AG_TAG_D3}"));
    assert_eq!(
        one("2026-03-04", AG_WINNER),
        format!("tag:{AG_TAG_D4}"),
        "a tag (prio 1) outranks a due_date (prio 2) on the same day"
    );
    assert_eq!(one("2026-03-05", AG_DUE), "column:due_date");
    assert_eq!(one("2026-03-06", AG_SCHED), "column:scheduled_date");
    assert_eq!(
        one("2026-03-07", AG_BOTHCOL),
        "column:due_date",
        "due_date (prio 2) outranks scheduled_date (prio 3) on the same day"
    );
    assert_eq!(
        one("2026-03-09", AG_TAGGED),
        format!("tag:{AG_TAG_UPPER}"),
        "`LIKE 'date/%'` is ASCII case-insensitive, so `DATE/…` is a date tag"
    );
    assert_eq!(
        expected[&ag_key("2026-03-02", AG_TWOPROP)],
        BTreeSet::from(["property:alpha".to_owned(), "property:beta".to_owned()]),
        "two properties on one day are a genuine tie, so both sources are correct"
    );

    // Production's own writer settles it.
    agaric_store::cache::rebuild_agenda_cache(&pool)
        .await
        .expect("rebuild_agenda_cache");
    assert_agenda_cache_reconciled(&pool, "after production's own rebuild").await;

    // The tie is accepted from EITHER side, not just whichever production
    // happened to store. Without this the set-valued expectation would be
    // untested in one direction.
    for source in ["property:alpha", "property:beta"] {
        // dynamic-sql: test-only fault injection.
        sqlx::query(
            "UPDATE agenda_cache SET source = ? WHERE date = '2026-03-02' AND block_id = ?",
        )
        .bind(source)
        .bind(AG_TWOPROP)
        .execute(&pool)
        .await
        .expect("swap the tied source");
        assert_agenda_cache_reconciled(&pool, source).await;
    }

    // Direction 1 — a source from a LOSING prio is still a divergence.
    // dynamic-sql: test-only fault injection.
    sqlx::query("UPDATE agenda_cache SET source = 'column:due_date' WHERE block_id = ?")
        .bind(AG_WINNER)
        .execute(&pool)
        .await
        .expect("demote the source");
    let drift = agenda_cache_reconciliation_failure(&pool, "source demoted")
        .await
        .expect("oracle must report the demoted source");
    assert!(
        drift.contains("agenda_cache.source") && drift.contains(AG_WINNER),
        "expected a source divergence naming the block, got:\n{drift}"
    );

    // Direction 2 — a row the base rows do not justify.
    agaric_store::cache::rebuild_agenda_cache(&pool)
        .await
        .expect("rebuild_agenda_cache");
    // dynamic-sql: test-only fault injection.
    sqlx::query("INSERT INTO agenda_cache (date, block_id, source) VALUES ('2026-03-11', ?, 'column:due_date')")
        .bind(AG_TCHILD)
        .execute(&pool)
        .await
        .expect("insert a ghost row");
    let extra = agenda_cache_reconciliation_failure(&pool, "ghost row")
        .await
        .expect("oracle must report the ghost row");
    assert!(
        extra.contains("agenda_cache.row") && extra.contains(AG_TCHILD),
        "expected an extra-row divergence naming the template page's child, got:\n{extra}"
    );

    // Direction 3 — a row production should have written and did not.
    // dynamic-sql: test-only fault injection.
    sqlx::query("DELETE FROM agenda_cache WHERE block_id = ?")
        .bind(AG_DUE)
        .execute(&pool)
        .await
        .expect("drop a row");
    let missing = agenda_cache_reconciliation_failure(&pool, "row dropped")
        .await
        .expect("oracle must report the missing row");
    assert!(
        missing.contains("agenda_cache.row") && missing.contains(AG_DUE),
        "expected a missing-row divergence naming the block, got:\n{missing}"
    );
}

// ---------------------------------------------------------------------------
// Artefact 11 — `projected_agenda_cache`
// ---------------------------------------------------------------------------

const PA_PAGE: &str = "01PAPAGE334500000000000000";
const PA_TPAGE: &str = "01PATPAGE33450000000000000";
const PA_JTPAGE: &str = "01PAJTPAGE3345000000000000";
const PA_JTCHILD: &str = "01PAJTCHILD334500000000000";
const PA_DAILY: &str = "01PADAILY33450000000000000";
const PA_DONE: &str = "01PADONE334500000000000000";
const PA_CANCELLED: &str = "01PACANCELLED3345000000000";
const PA_DEAD: &str = "01PADEAD334500000000000000";
const PA_TCHILD: &str = "01PATCHD334500000000000000";
const PA_NORULE: &str = "01PANORXLE3345000000000000";
const PA_EMPTY: &str = "01PAEMPTY33450000000000000";
const PA_NODATE: &str = "01PANODATE3345000000000000";
const PA_FINISHED: &str = "01PAFNSHED3345000000000000";
const PA_LIMITED: &str = "01PAXLMTED3345000000000000";
const PA_BOTH: &str = "01PABOTH334500000000000000";
const PA_PAST: &str = "01PAPAST542100000000000000";

/// The pinned reference date. Production reads `Local::now()`; every assertion
/// here passes this same date to both the rebuild and the oracle, which is the
/// whole reason both take it.
fn pa_today() -> chrono::NaiveDate {
    chrono::NaiveDate::from_ymd_opt(2026, 1, 1).expect("valid date")
}

async fn pa_text_property(pool: &sqlx::SqlitePool, block_id: &str, key: &str, value: &str) {
    // dynamic-sql: test-only fixture seed (not a production query path).
    sqlx::query("INSERT INTO block_properties (block_id, key, value_text) VALUES (?, ?, ?)")
        .bind(block_id)
        .bind(key)
        .bind(value)
        .execute(pool)
        .await
        .expect("seed text property");
}

async fn pa_num_property(pool: &sqlx::SqlitePool, block_id: &str, key: &str, value: f64) {
    // dynamic-sql: test-only fixture seed (not a production query path).
    sqlx::query("INSERT INTO block_properties (block_id, key, value_num) VALUES (?, ?, ?)")
        .bind(block_id)
        .bind(key)
        .bind(value)
        .execute(pool)
        .await
        .expect("seed num property");
}

/// Every eligibility rule the projected-agenda source `SELECT` and
/// `project_block_into` apply, each armed by a case that must fail it.
async fn pa_fixture() -> (sqlx::SqlitePool, TempDir) {
    let dir = TempDir::new().expect("tempdir");
    let pool = crate::db::init_pool(&dir.path().join("projected.db"))
        .await
        .expect("init_pool");

    bl_insert_page(&pool, PA_PAGE, None).await;
    bl_insert_page(&pool, PA_TPAGE, None).await;
    pa_text_property(&pool, PA_TPAGE, "template", "true").await;
    bl_insert_page(&pool, PA_JTPAGE, None).await;
    pa_text_property(&pool, PA_JTPAGE, "journal-template", "true").await;

    // The happy path: one source, a daily rule.
    bl_insert_content(&pool, PA_DAILY, PA_PAGE, None, "daily").await;
    ag_set_columns(&pool, PA_DAILY, Some("2026-01-01"), None).await;
    pa_text_property(&pool, PA_DAILY, "repeat", "+1d").await;

    // BOTH sources — the horizon cap is per source, not per block.
    bl_insert_content(&pool, PA_BOTH, PA_PAGE, None, "both").await;
    ag_set_columns(&pool, PA_BOTH, Some("2026-01-01"), Some("2026-01-01")).await;
    pa_text_property(&pool, PA_BOTH, "repeat", "+1d").await;

    // Based before the backward window, so it fills that window too.
    bl_insert_content(&pool, PA_PAST, PA_PAGE, None, "past").await;
    ag_set_columns(&pool, PA_PAST, Some("2025-09-03"), None).await;
    pa_text_property(&pool, PA_PAST, "repeat", "+1d").await;

    // `repeat-count` bounds the series.
    bl_insert_content(&pool, PA_LIMITED, PA_PAGE, None, "limited").await;
    ag_set_columns(&pool, PA_LIMITED, Some("2026-01-01"), None).await;
    pa_text_property(&pool, PA_LIMITED, "repeat", "+1d").await;
    pa_num_property(&pool, PA_LIMITED, "repeat-count", 3.0).await;

    // count <= seq → `remaining = 0` → a finished series emits nothing.
    bl_insert_content(&pool, PA_FINISHED, PA_PAGE, None, "finished").await;
    ag_set_columns(&pool, PA_FINISHED, Some("2026-01-01"), None).await;
    pa_text_property(&pool, PA_FINISHED, "repeat", "+1d").await;
    pa_num_property(&pool, PA_FINISHED, "repeat-count", 3.0).await;
    pa_num_property(&pool, PA_FINISHED, "repeat-seq", 5.0).await;

    // A finished `todo_state` removes the block.
    for (id, state) in [(PA_DONE, "DONE"), (PA_CANCELLED, "CANCELLED")] {
        bl_insert_content(&pool, id, PA_PAGE, None, "finished task").await;
        ag_set_columns(&pool, id, Some("2026-01-01"), None).await;
        pa_text_property(&pool, id, "repeat", "+1d").await;
        // dynamic-sql: test-only fixture seed.
        sqlx::query("UPDATE blocks SET todo_state = ? WHERE id = ?")
            .bind(state)
            .bind(id)
            .execute(&pool)
            .await
            .expect("finish the task");
    }

    // Deleted → nothing.
    bl_insert_content(&pool, PA_DEAD, PA_PAGE, None, "dead").await;
    ag_set_columns(&pool, PA_DEAD, Some("2026-01-01"), None).await;
    pa_text_property(&pool, PA_DEAD, "repeat", "+1d").await;
    // dynamic-sql: test-only fixture seed.
    sqlx::query("UPDATE blocks SET deleted_at = 1 WHERE id = ?")
        .bind(PA_DEAD)
        .execute(&pool)
        .await
        .expect("tombstone");

    // Owning page is a template → nothing.
    bl_insert_content(&pool, PA_TCHILD, PA_TPAGE, None, "tchild").await;
    ag_set_columns(&pool, PA_TCHILD, Some("2026-01-01"), None).await;
    pa_text_property(&pool, PA_TCHILD, "repeat", "+1d").await;
    bl_insert_content(&pool, PA_JTCHILD, PA_JTPAGE, None, "jtchild").await;
    ag_set_columns(&pool, PA_JTCHILD, Some("2026-01-01"), None).await;
    pa_text_property(&pool, PA_JTCHILD, "repeat", "+1d").await;

    // No `repeat` row at all → nothing (the JOIN drops it).
    bl_insert_content(&pool, PA_NORULE, PA_PAGE, None, "norule").await;
    ag_set_columns(&pool, PA_NORULE, Some("2026-01-01"), None).await;

    // An EMPTY rule. `value_text IS NOT NULL` ADMITS this row — the SQL cannot
    // reject it — so something downstream must drop it, and both sides rely on
    // the SAME thing: `project_block_dates` normalises the rule and returns on
    // an empty one (`recurrence_math.rs:495`). Kept as a contract pin, NOT as
    // proof of an independent gate; falsification showed a fold-side
    // `!is_empty()` check is dead code.
    bl_insert_content(&pool, PA_EMPTY, PA_PAGE, None, "empty").await;
    ag_set_columns(&pool, PA_EMPTY, Some("2026-01-01"), None).await;
    pa_text_property(&pool, PA_EMPTY, "repeat", "").await;

    // A rule but no date to anchor it → nothing.
    bl_insert_content(&pool, PA_NODATE, PA_PAGE, None, "nodate").await;
    pa_text_property(&pool, PA_NODATE, "repeat", "+1d").await;

    (pool, dir)
}

fn pa_count(rows: &BTreeSet<(String, String, String)>, block: &str) -> usize {
    rows.iter().filter(|(b, _, _)| b == block).count()
}

/// The fold takes the month's day from the first task of the series, as
/// production does (#8023).
#[tokio::test]
async fn projected_agenda_reconciles_for_a_series_begun_on_a_month_end_8023() {
    let (pool, _dir) = pa_fixture().await;
    let today = pa_today();
    ag_set_columns(&pool, PA_DONE, Some("2025-12-31"), Some("2025-12-30")).await;
    ag_set_columns(&pool, PA_NORULE, Some("2026-02-28"), Some("2026-02-28")).await;
    pa_text_property(&pool, PA_NORULE, "repeat", "+1m").await;
    pa_text_property(&pool, PA_NORULE, "repeat-origin", PA_DONE).await;

    agaric_store::cache::rebuild_projected_agenda_cache_with_today(&pool, today)
        .await
        .expect("rebuild");
    let days: Vec<(String, String)> = sqlx::query_as(
        "SELECT projected_date, source FROM projected_agenda_cache \
         WHERE block_id = ? ORDER BY 1, 2 LIMIT 2",
    )
    .bind(PA_NORULE)
    .fetch_all(&pool)
    .await
    .expect("rows");
    assert_eq!(
        days,
        [("2026-03-30", "scheduled_date"), ("2026-03-31", "due_date")]
            .map(|(day, source)| (day.to_owned(), source.to_owned()))
    );
    assert_projected_agenda_reconciled(&pool, today, "a month-end series").await;
}

/// **The acceptance criterion.** `projected_agenda_cache` reconciles against a
/// from-base fold, and every eligibility rule is armed.
#[tokio::test]
async fn projected_agenda_reconciles_and_reports_a_dropped_occurrence_3345() {
    let (pool, _dir) = pa_fixture().await;
    let today = pa_today();
    let horizon = agaric_store::cache::HORIZON_OCCURRENCES;

    let expected =
        rebuild_projected_agenda_from_base(&pool, &dump_blocks(&pool).await.expect("dump"), today)
            .await
            .expect("from-base rebuild");

    // NON-VACUITY by VALUE, and by the exact set of blocks that contribute.
    let mut blocks: Vec<&str> = expected.iter().map(|(b, _, _)| b.as_str()).collect();
    blocks.sort_unstable();
    blocks.dedup();
    assert_eq!(
        blocks,
        vec![PA_BOTH, PA_DAILY, PA_PAST, PA_LIMITED],
        "DONE, CANCELLED, deleted, template-owned, rule-less, EMPTY-rule and date-less blocks \
         must all contribute nothing; got {blocks:?}"
    );
    assert_eq!(
        pa_count(&expected, PA_DAILY),
        horizon,
        "one source, capped at HORIZON_OCCURRENCES"
    );
    assert_eq!(
        pa_count(&expected, PA_BOTH),
        horizon * 2,
        "the cap is per SOURCE, so due_date and scheduled_date each get a full horizon"
    );
    assert_eq!(
        pa_count(&expected, PA_PAST),
        usize::try_from(agaric_store::cache::BACKWARD_WINDOW_DAYS).expect("fits usize") + horizon,
        "a series based before the backward window fills all of it, then the horizon"
    );
    assert_eq!(
        pa_count(&expected, PA_LIMITED),
        3,
        "repeat-count bounds the series well inside the horizon"
    );
    assert_eq!(
        pa_count(&expected, PA_EMPTY),
        0,
        "an EMPTY repeat rule passes `value_text IS NOT NULL`; project_block_dates \
         normalises it away on both sides"
    );

    // Production's own writer settles it, with the SAME pinned date.
    agaric_store::cache::rebuild_projected_agenda_cache_with_today(&pool, today)
        .await
        .expect("rebuild_projected_agenda_cache_with_today");
    assert_projected_agenda_reconciled(&pool, today, "after production's own rebuild").await;

    // Direction 1 — an occurrence production should have written and did not.
    // dynamic-sql: test-only fault injection.
    sqlx::query("DELETE FROM projected_agenda_cache WHERE block_id = ? AND projected_date = ?")
        .bind(PA_LIMITED)
        .bind("2026-01-02")
        .execute(&pool)
        .await
        .expect("drop an occurrence");
    let missing = projected_agenda_reconciliation_failure(&pool, today, "occurrence dropped")
        .await
        .expect("oracle must report the dropped occurrence");
    assert!(
        missing.contains("projected_agenda_cache.row") && missing.contains(PA_LIMITED),
        "expected a missing-row divergence naming the block, got:\n{missing}"
    );

    // Direction 2 — a row the base rows do not justify.
    agaric_store::cache::rebuild_projected_agenda_cache_with_today(&pool, today)
        .await
        .expect("rebuild");
    // dynamic-sql: test-only fault injection.
    sqlx::query(
        "INSERT INTO projected_agenda_cache (block_id, projected_date, source) \
         VALUES (?, '2026-02-01', 'due_date')",
    )
    .bind(PA_DONE)
    .execute(&pool)
    .await
    .expect("insert a ghost row");
    let extra = projected_agenda_reconciliation_failure(&pool, today, "ghost row")
        .await
        .expect("oracle must report the ghost row");
    assert!(
        extra.contains("projected_agenda_cache.row") && extra.contains(PA_DONE),
        "expected an extra-row divergence naming the DONE block, got:\n{extra}"
    );
}

// ===========================================================================
// `reconcile_all` — the release sweep, one `blocks` dump
// ===========================================================================

const EQ_SPACE: &str = "01EQSPACE49010000000000000";
const EQ_PAGE_P: &str = "01EQPAGEP49010000000000000";
const EQ_PAGE_Q: &str = "01EQPAGEQ49010000000000000";
/// Live, on P: links B and the never-created Z, names tag G inline.
const EQ_LIVE_A: &str = "01EQBLKAA49010000000000000";
/// Live, on Q: the link target.
const EQ_LIVE_B: &str = "01EQBLKBB49010000000000000";
/// TOMBSTONED, structurally under P but stored as owned by Q, holding a
/// `block_links` row its content never named. Both of its divergences exist
/// only because the dump is unfiltered: a live-only slice folds neither.
const EQ_DEAD_T: &str = "01EQDEADT49010000000000000";
/// A top-level tag (no page ancestor) that also holds a stale link row.
const EQ_TAG_G: &str = "01EQTAGGG49010000000000000";
/// Repeating, bounded by `repeat-count` MINUS `repeat-seq`.
const EQ_REPEAT_L: &str = "01EQRPTLL49010000000000000";
/// Repeating, bounded by `repeat-until`; links A on its OWN page.
const EQ_REPEAT_R: &str = "01EQRPTRR49010000000000000";
const EQ_GHOST_Z: &str = "01EQGHOSTZ4901000000000000";
/// A space [`eq_engines`] gives a doc, and its one page, which both sides hold.
const EQ_SPACE_E: &str = "01EQSPACEE6206000000000000";
const EQ_PAGE_S: &str = "01EQPAGES62060000000000000";

fn eq_today() -> chrono::NaiveDate {
    chrono::NaiveDate::from_ymd_opt(2026, 1, 1).expect("valid date")
}

/// One vault that diverges in EVERY artefact [`reconcile_all`] sweeps, with
/// every rule the two restructured folds carry armed by a row that must fail
/// it. Nothing here is a pure corruption: each state is one production reaches
/// between an apply landing and its maintainer draining, except the count
/// UPDATE, which stands in for a missed increment, and the engine-held
/// space's value and definition, which stand in for missed projections.
async fn eq_fixture() -> (sqlx::SqlitePool, TempDir) {
    let dir = TempDir::new().expect("tempdir");
    let pool = crate::db::init_pool(&dir.path().join("reconcile_all.db"))
        .await
        .expect("init_pool");

    bl_insert_page(&pool, EQ_SPACE, None).await;
    bl_register_space(&pool, EQ_SPACE).await;
    bl_insert_page(&pool, EQ_PAGE_P, Some(EQ_SPACE)).await;
    bl_insert_page(&pool, EQ_PAGE_Q, Some(EQ_SPACE)).await;
    btr_insert_tag(&pool, EQ_TAG_G, EQ_PAGE_P, Some(EQ_SPACE), None).await;
    // A top-level tag: no parent, no owning page — outside the space fold's
    // scope and an ORPHAN source for the inbound-count rule.
    // dynamic-sql: test-only fixture seed.
    sqlx::query("UPDATE blocks SET parent_id = NULL, page_id = NULL, content = 'g' WHERE id = ?")
        .bind(EQ_TAG_G)
        .execute(&pool)
        .await
        .expect("detach the tag");

    bl_insert_content(&pool, EQ_LIVE_B, EQ_PAGE_Q, Some(EQ_SPACE), "hello").await;
    bl_insert_content(
        &pool,
        EQ_LIVE_A,
        EQ_PAGE_P,
        Some(EQ_SPACE),
        &format!("see [[{EQ_LIVE_B}]] and [[{EQ_GHOST_Z}]] #[{EQ_TAG_G}]"),
    )
    .await;
    bl_insert_content(&pool, EQ_DEAD_T, EQ_PAGE_P, Some(EQ_SPACE), "gone").await;

    // The four `repeat*` keys, each deciding the row count of its block.
    bl_insert_content(&pool, EQ_REPEAT_L, EQ_PAGE_P, Some(EQ_SPACE), "limited").await;
    ag_set_columns(&pool, EQ_REPEAT_L, Some("2026-01-01"), None).await;
    pa_text_property(&pool, EQ_REPEAT_L, "repeat", "+1d").await;
    pa_num_property(&pool, EQ_REPEAT_L, "repeat-count", 3.0).await;
    pa_num_property(&pool, EQ_REPEAT_L, "repeat-seq", 1.0).await;
    bl_insert_content(
        &pool,
        EQ_REPEAT_R,
        EQ_PAGE_P,
        Some(EQ_SPACE),
        &format!("[[{EQ_LIVE_A}]]"),
    )
    .await;
    ag_set_columns(&pool, EQ_REPEAT_R, Some("2026-01-01"), None).await;
    pa_text_property(&pool, EQ_REPEAT_R, "repeat", "+1d").await;
    ag_date_property(&pool, EQ_REPEAT_R, "repeat-until", "2026-01-05").await;

    // `block_links` as the in-tx arm leaves it: two edges content names, one
    // SAME-page edge, and two stale rows (a tombstoned source, an orphan
    // source) that arm the inbound count's three exclusions.
    insert_block_link(&pool, EQ_LIVE_A, EQ_LIVE_B).await;
    insert_block_link(&pool, EQ_REPEAT_R, EQ_LIVE_A).await;
    insert_block_link(&pool, EQ_DEAD_T, EQ_LIVE_B).await;
    insert_block_link(&pool, EQ_TAG_G, EQ_LIVE_B).await;
    tc_tag_edge(&pool, EQ_LIVE_B, EQ_TAG_G).await;

    // The engine-held space: its page's date-typed value sits in
    // `value_text`, and its doc declares a key SQL does not (`eq_engines`).
    bl_insert_page(&pool, EQ_SPACE_E, None).await;
    bl_register_space(&pool, EQ_SPACE_E).await;
    bl_insert_page(&pool, EQ_PAGE_S, Some(EQ_SPACE_E)).await;
    pa_text_property(&pool, EQ_PAGE_S, "due2", "2026-01-05").await;
    // dynamic-sql: test-only fixture seed.
    sqlx::query(
        "INSERT INTO property_definitions (space_id, key, value_type, created_at) \
         VALUES (?, 'due2', 'date', 'T')",
    )
    .bind(EQ_SPACE_E)
    .execute(&pool)
    .await
    .expect("declare due2");

    // FTS indexed while T is live, so its row survives the tombstone.
    seed_fts_index(&pool).await;
    // T: soft-deleted, and its owner drifted to Q while its parent is P.
    // dynamic-sql: test-only fault injection.
    sqlx::query("UPDATE blocks SET deleted_at = 1, page_id = ? WHERE id = ?")
        .bind(EQ_PAGE_Q)
        .bind(EQ_DEAD_T)
        .execute(&pool)
        .await
        .expect("tombstone and drift T");

    // Production settles the `pages_cache` rows and both counts; one missed
    // increment is then injected on P.
    settle_pages_cache(&pool).await;
    // dynamic-sql: test-only fault injection.
    sqlx::query("UPDATE pages_cache SET child_block_count = 0 WHERE page_id = ?")
        .bind(EQ_PAGE_P)
        .execute(&pool)
        .await
        .expect("zero P's child count");
    // A registry row with no `is_space` row.
    // dynamic-sql: test-only fault injection.
    sqlx::query("INSERT INTO spaces (id) VALUES (?)")
        .bind(EQ_PAGE_Q)
        .execute(&pool)
        .await
        .expect("register Q without its flag");

    (pool, dir)
}

/// The engines [`eq_fixture`] runs against: one doc, for `EQ_SPACE_E`,
/// holding the page SQL holds, its `due2` value, and a definition SQL lacks.
fn eq_engines() -> agaric_engine::loro::shared::LoroState {
    let state = agaric_engine::loro::shared::LoroState::new();
    {
        let space = agaric_store::space::SpaceId::from_trusted(EQ_SPACE_E);
        let mut guard = state
            .registry
            .for_doc(&doc_of(&space), DEV)
            .expect("for_doc");
        let engine = guard.engine_mut();
        engine
            .apply_create_block(EQ_PAGE_S, "page", EQ_PAGE_S, None, 1)
            .expect("seed the page");
        engine
            .place_in_space(EQ_PAGE_S, EQ_SPACE_E, 1)
            .expect("place the page");
        engine
            .apply_set_property(EQ_PAGE_S, "due2", Some("2026-01-05"))
            .expect("seed the value");
        for (key, value_type) in [("due2", "date"), ("extra", "text")] {
            let def = PropertyDefState {
                value_type: value_type.to_owned(),
                options: None,
                multiple: false,
                description: None,
            };
            engine
                .apply_set_property_def(EQ_SPACE_E, key, Some(&def))
                .expect("seed a definition");
        }
    }
    state
}

/// **The equivalence pin for #4901.** `reconcile_all` reports exactly this
/// list, in this order, for the fixture above — the same list the pre-#4901
/// sweep produced when every artefact read `blocks` for itself.
///
/// Two entries (`blocks.page_id [T]`, `block_links.row [T -> B]`) exist ONLY
/// because the threaded dump is the unfiltered one every artefact used to
/// take for itself; a live-only slice drops both. The six projected rows pin
/// all four `repeat*` keys of the indexed property lookup (losing `repeat`
/// projects nothing, losing `repeat-until` or `repeat-count` projects the
/// full horizon, losing `repeat-seq` projects three). The count divergence
/// and the ABSENCE of any other count divergence pin the restructured fold:
/// Q's inbound count is 1 only if the tombstoned source, the orphan source
/// and the same-page edge are all excluded, as production excludes them.
#[tokio::test]
async fn reconcile_all_reports_every_artefact_from_one_unfiltered_dump_4901() {
    let (pool, _dir) = eq_fixture().await;

    let divergences = reconcile_all(&pool, &eq_engines(), None, eq_today())
        .await
        .expect("reconcile_all");

    let got: Vec<(&str, &str)> = divergences
        .iter()
        .map(|d| (d.artefact, d.key.as_str()))
        .collect();
    let g_to_b = format!("{EQ_TAG_G} -> {EQ_LIVE_B}");
    let p_to_a = format!("{EQ_PAGE_P} -> {EQ_LIVE_A}");
    let p_to_b = format!("{EQ_PAGE_P} -> {EQ_LIVE_B}");
    let t_to_b = format!("{EQ_DEAD_T} -> {EQ_LIVE_B}");
    let a_to_z = format!("{EQ_LIVE_A} -> {EQ_GHOST_Z}");
    let a_to_g = format!("{EQ_LIVE_A} -> {EQ_TAG_G}");
    let l_day1 = format!("2026-01-01 / {EQ_REPEAT_L}");
    let r_day1 = format!("2026-01-01 / {EQ_REPEAT_R}");
    // `repeat-until` is a dated PROPERTY but a lifecycle one, so agenda arm 0
    // skips it: R's 2026-01-05 is a projected occurrence only.
    let l_rows: Vec<String> = ["2026-01-02", "2026-01-03"]
        .iter()
        .map(|d| format!("{EQ_REPEAT_L} / {d} / due_date"))
        .collect();
    let r_rows: Vec<String> = ["2026-01-02", "2026-01-03", "2026-01-04", "2026-01-05"]
        .iter()
        .map(|d| format!("{EQ_REPEAT_R} / {d} / due_date"))
        .collect();
    let mut want: Vec<(&str, &str)> = vec![
        ("blocks.page_id", EQ_DEAD_T),
        ("pages_cache.child_block_count", EQ_PAGE_P),
        ("page_link_cache.row", &p_to_a),
        ("page_link_cache.row", &p_to_b),
        ("page_link_cache.row", &g_to_b),
        ("fts_blocks.row", EQ_DEAD_T),
        ("spaces.row", EQ_PAGE_Q),
        ("block_links.row", &t_to_b),
        ("block_links.row", &g_to_b),
        ("block_links_unresolved.row", &a_to_z),
        ("block_tag_refs.row", &a_to_g),
        ("tags_cache.row", EQ_TAG_G),
        ("agenda_cache.row", &l_day1),
        ("agenda_cache.row", &r_day1),
    ];
    want.extend(
        l_rows
            .iter()
            .map(|k| ("projected_agenda_cache.row", k.as_str())),
    );
    want.extend(
        r_rows
            .iter()
            .map(|k| ("projected_agenda_cache.row", k.as_str())),
    );
    let s_props = format!("{EQ_SPACE_E} / {EQ_PAGE_S}");
    want.extend([
        ("engine.block_properties.row", s_props.as_str()),
        ("engine.property_definitions.row", EQ_SPACE_E),
    ]);
    assert_eq!(
        got, want,
        "the sweep must report exactly these, in this order"
    );

    let ownership = &divergences[0];
    assert_eq!(
        (ownership.expected.as_str(), ownership.actual.as_str()),
        (EQ_PAGE_P, EQ_PAGE_Q),
        "T's owner is derived through the tombstone's parent_id"
    );
    let count = &divergences[1];
    assert_eq!(
        (count.expected.as_str(), count.actual.as_str()),
        ("3", "0"),
        "P's live children are A, L and R — the tombstone is not one"
    );
}

/// The measurement behind #4901, mirroring the two sibling sweeps: seeds a
/// vault, settles it with production's own rebuilds, and prints what the
/// release sweep costs — `#[ignore]`d for the weekly `--run-ignored=only` lane,
/// no wall-clock bound asserted, non-vacuity asserted exactly.
///
/// The vault is shaped for the two superlinear terms the issue named: every
/// block carries one property row (so the property dump is vault-sized), one
/// block in fifty repeats (the dated blocks the projected fold looks up), and
/// every block links to the next across page boundaries (so `block_links` and
/// the inbound count are vault-sized too). No tags: the tag artefacts fold
/// empty sets here and are pinned by their own fixtures.
///
/// Measured at 1000 x 100 (101,001 rows: 100,000 content blocks, 104,000
/// property rows, 100,000 links — the size the performance baseline is stated
/// at) on one 16-core dev box, load 2-6 except where noted. The two named
/// terms are timed on their own; before #4901 each of those calls also paid
/// its own `blocks` dump:
///
/// | build | `dump_blocks` x1 | projected rebuild | counts rebuild | `reconcile_all` |
/// |---|---|---|---|---|
/// | debug, before | — | 17.8 s | 66.2 s | 316.8 s |
/// | debug, after | 0.67 s | 0.46 s | 0.46 s | 8.3 s |
/// | release, before | 0.37 s | 5.3 s | 14.7 s | 57.4 s |
/// | release, after | 0.36 s | 0.24 s | 0.17 s | 2.4 s |
///
/// The release `before` row ran straight after its own LTO build with the box
/// swapping; its seven entry points timed one by one summed to 25 s, so the
/// 57 s carries contention and 25 s is the floor of that comparison.
#[tokio::test]
#[ignore = "deep-checks lane: seeds a 100K-block vault to measure the release sweep"]
async fn reconcile_all_scale_sweep_4901() {
    const PAGES: usize = 1000;
    const BLOCKS_PER_PAGE: usize = 100;
    const REPEAT_EVERY: usize = 50;
    let today = eq_today();

    let dir = TempDir::new().expect("tempdir");
    let pool = crate::db::init_pool(&dir.path().join("scale_all.db"))
        .await
        .expect("init_pool");
    bl_insert_page(&pool, EQ_SPACE, None).await;
    bl_register_space(&pool, EQ_SPACE).await;

    let ids: Vec<String> = (0..PAGES * BLOCKS_PER_PAGE)
        .map(|i| format!("01SWP{i:021}"))
        .collect();
    assert_eq!(ids[0].len(), 26, "seed ids must be token-shaped");

    // One transaction: 300K autocommits would dominate the wall clock.
    let mut tx = pool.begin().await.expect("begin");
    for p in 0..PAGES {
        let page = format!("01SWPAGE{p:018}");
        // dynamic-sql: test-only fixture seed (not a production query path).
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id, \
             space_id) VALUES (?, 'page', ?, NULL, ?, ?, ?)",
        )
        .bind(&page)
        .bind(format!("Page {p}"))
        .bind(i64::try_from(p + 1).unwrap())
        .bind(&page)
        .bind(EQ_SPACE)
        .execute(&mut *tx)
        .await
        .expect("seed page");
        for b in 0..BLOCKS_PER_PAGE {
            let i = p * BLOCKS_PER_PAGE + b;
            let next = &ids[(i + 1) % ids.len()];
            let repeats = i.is_multiple_of(REPEAT_EVERY);
            // dynamic-sql: test-only fixture seed (not a production query path).
            sqlx::query(
                "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id, \
                 space_id, due_date) VALUES (?, 'content', ?, ?, ?, ?, ?, ?)",
            )
            .bind(&ids[i])
            .bind(format!("body {b} [[{next}]]"))
            .bind(&page)
            .bind(i64::try_from(b + 1).unwrap())
            .bind(&page)
            .bind(EQ_SPACE)
            .bind(repeats.then_some("2026-01-01"))
            .execute(&mut *tx)
            .await
            .expect("seed block");
            // dynamic-sql: test-only fixture seed (not a production query path).
            sqlx::query(
                "INSERT INTO block_properties (block_id, key, value_text) VALUES (?, 'note', 'n')",
            )
            .bind(&ids[i])
            .execute(&mut *tx)
            .await
            .expect("seed property");
            if repeats {
                // dynamic-sql: test-only fixture seed (not a production query path).
                sqlx::query(
                    "INSERT INTO block_properties (block_id, key, value_text) VALUES (?, 'repeat', '+1d')",
                )
                .bind(&ids[i])
                .execute(&mut *tx)
                .await
                .expect("seed repeat");
                // dynamic-sql: test-only fixture seed (not a production query path).
                sqlx::query(
                    "INSERT INTO block_properties (block_id, key, value_num) VALUES (?, 'repeat-count', 3.0)",
                )
                .bind(&ids[i])
                .execute(&mut *tx)
                .await
                .expect("seed repeat-count");
            }
        }
    }
    // Links second: the target of every edge is the block seeded after it.
    for (i, id) in ids.iter().enumerate() {
        // dynamic-sql: test-only fixture seed (not a production query path).
        sqlx::query("INSERT INTO block_links (source_id, target_id) VALUES (?, ?)")
            .bind(id)
            .bind(&ids[(i + 1) % ids.len()])
            .execute(&mut *tx)
            .await
            .expect("seed link");
    }
    tx.commit().await.expect("commit seed");

    // Production's own maintainers settle every artefact the sweep covers.
    settle_pages_cache(&pool).await;
    settle_page_link_cache_rebuild(&pool)
        .await
        .expect("page_link_cache rebuild");
    agaric_store::cache::rebuild_agenda_cache(&pool)
        .await
        .expect("rebuild_agenda_cache");
    agaric_store::cache::rebuild_projected_agenda_cache_with_today(&pool, today)
        .await
        .expect("rebuild_projected_agenda_cache_with_today");
    seed_fts_index(&pool).await;

    let started = std::time::Instant::now();
    let blocks = dump_blocks(&pool).await.expect("dump_blocks");
    let dump_took = started.elapsed();
    let started = std::time::Instant::now();
    let projected = rebuild_projected_agenda_from_base(&pool, &blocks, today)
        .await
        .expect("projected rebuild");
    let projected_took = started.elapsed();
    let started = std::time::Instant::now();
    let counts = rebuild_pages_cache_counts_from_base(&pool, &blocks)
        .await
        .expect("counts rebuild");
    let counts_took = started.elapsed();
    let started = std::time::Instant::now();
    let divergences = reconcile_all(
        &pool,
        &agaric_engine::loro::shared::LoroState::new(),
        None,
        today,
    )
    .await
    .expect("reconcile_all");
    let all_took = started.elapsed();

    let coverage = oracle_coverage(&pool).await.expect("coverage");
    println!(
        "reconcile_all scale sweep: {} blocks; dump_blocks {dump_took:?}, projected rebuild \
         {projected_took:?}, counts rebuild {counts_took:?}, reconcile_all {all_took:?} \
         ({coverage:?})",
        ids.len() + PAGES + 1,
    );
    let dated = i64::try_from(ids.len() / REPEAT_EVERY).unwrap();
    assert_eq!(
        (
            coverage.pages_cache_rows,
            coverage.page_link_edges,
            coverage.fts_indexable_blocks,
            coverage.date_column_rows,
        ),
        (
            i64::try_from(PAGES + 1).unwrap(),
            i64::try_from(ids.len()).unwrap(),
            i64::try_from(ids.len() + PAGES + 1).unwrap(),
            dated,
        ),
        "every page has a cache row, every block is a distinct link target and is indexed, \
         and one block in {REPEAT_EVERY} is dated; got {coverage:?}"
    );
    assert_eq!(
        projected.len(),
        ids.len() / REPEAT_EVERY * 3,
        "every dated block projects exactly its repeat-count of occurrences"
    );
    assert_eq!(
        counts
            .values()
            .filter(|c| *c
                == &PageCounts {
                    inbound_link_count: 1,
                    child_block_count: i64::try_from(BLOCKS_PER_PAGE).unwrap()
                })
            .count(),
        PAGES,
        "every seeded page has a full complement of children and one inbound page"
    );
    assert_eq!(
        divergences.len(),
        0,
        "a vault settled by production's own maintainers must reconcile; first: {:?}",
        divergences.first()
    );
}

/// The limit [`reconcile_all`]'s doc states, pinned so it cannot rot: one
/// `blocks` dump is not a snapshot. A block written AFTER the dump and settled
/// by production's maintainers is counted by `pages_cache` and indexed by
/// `fts_blocks`, yet absent from the slice the folds read, so the sweep reports
/// two divergences that a fresh run does not. Closing this needs a read
/// transaction around every read; when that lands, this test reddens and the
/// doc paragraph goes with it.
#[tokio::test]
async fn a_write_after_the_blocks_dump_still_reads_as_a_divergence_4901() {
    const LATE: &str = "01EQLATE49010000000000000A";
    let (pool, _dir) = page_fixture().await;
    settle_pages_cache(&pool).await;
    assert_reconciled(&pool, "settled fixture").await;

    let stale = dump_blocks(&pool).await.expect("dump");
    insert_content_block(&pool, LATE, Some(PAGE_A), Some(PAGE_A)).await;
    settle_deferred_pages_cache_counts(&pool)
        .await
        .expect("count rebuild");
    settle_fts_for_block(&pool, LATE).await;

    let divergences = reconcile(&pool, &stale).await.expect("reconcile");
    let keys: Vec<(&str, &str)> = divergences
        .iter()
        .map(|d| (d.artefact, d.key.as_str()))
        .collect();
    assert_eq!(
        keys,
        vec![
            ("pages_cache.child_block_count", PAGE_A),
            ("fts_blocks.row", LATE),
        ],
        "the stale slice knows neither the third child of A nor the indexed row"
    );
    assert_eq!(
        (
            divergences[0].expected.as_str(),
            divergences[0].actual.as_str()
        ),
        ("2", "3"),
        "the stale slice still holds two children of A; the settled table holds three"
    );
    assert_reconciled(&pool, "a fresh dump sees the new block").await;
}

// ===========================================================================
// Artefact 16 — `block_tags` and `page_aliases` against the engine
// ===========================================================================

/// A user space holding two pages and a child of the first, a tag on that
/// child and an alias on the first page, all built through the command path
/// so the engine and SQL hold what production writes. Returns the space, the
/// two pages, the child and the tag, in that order.
async fn pr_vault() -> (sqlx::SqlitePool, TempDir, Materializer, [String; 5]) {
    use crate::commands::{
        add_tag_inner, create_block_inner, create_page_in_space_inner, create_space_inner,
        set_page_aliases_inner,
    };
    let dir = TempDir::new().expect("tempdir");
    let pool = crate::db::init_pool(&dir.path().join("projected.db"))
        .await
        .expect("init_pool");
    let mat = Materializer::new(pool.clone());
    let space = create_space_inner(&pool, DEV, &mat, "Projected".to_owned(), None)
        .await
        .expect("create space")
        .to_string();
    let mut pages = Vec::new();
    for title in ["First page", "Second page"] {
        let page =
            create_page_in_space_inner(&pool, DEV, &mat, None, title.to_owned(), space.clone())
                .await
                .expect("create page");
        pages.push(page.to_string());
    }
    let child = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".to_owned(),
        "a tagged child".to_owned(),
        Some(BlockId::from_trusted(&pages[0])),
        None,
    )
    .await
    .expect("create child");
    let tag = create_block_inner(&pool, DEV, &mat, "tag".into(), "topic".into(), None, None)
        .await
        .expect("create tag");
    add_tag_inner(&pool, DEV, &mat, child.id.clone(), tag.id.clone())
        .await
        .expect("add tag");
    set_page_aliases_inner(&pool, DEV, &mat, &pages[0], vec!["Alpha".to_owned()])
        .await
        .expect("set aliases");
    mat.flush_background().await.expect("flush_background");
    let ids = [
        space,
        pages[0].clone(),
        pages[1].clone(),
        child.id.to_string(),
        tag.id.to_string(),
    ];
    (pool, dir, mat, ids)
}

/// `reconcile_all`'s divergences whose artefact starts with `prefix`, as
/// `(artefact, key, expected, actual)`.
async fn pr_divergences(
    pool: &sqlx::SqlitePool,
    mat: &Materializer,
    prefix: &str,
) -> Vec<(&'static str, String, String, String)> {
    reconcile_all(pool, mat.loro_state(), None, eq_today())
        .await
        .expect("reconcile_all")
        .into_iter()
        .filter(|d| d.artefact.starts_with(prefix))
        .map(|d| (d.artefact, d.key, d.expected, d.actual))
        .collect()
}

/// Run one `block_tags` / `page_aliases` write behind the engine's back.
async fn pr_exec(pool: &sqlx::SqlitePool, sql: &'static str, binds: &[&str]) {
    // dynamic-sql: test-only fault injection.
    let mut query = sqlx::query(sql);
    for bind in binds {
        query = query.bind(*bind);
    }
    query.execute(pool).await.expect("fault injection");
}

/// Write an alias claim into `page`'s engine map alone, as a merged peer's
/// claim lands before anything projects it.
fn pr_engine_claim(mat: &Materializer, space: &str, page: &str, alias: &str) {
    let space = agaric_store::space::SpaceId::from_trusted(space);
    let mut guard = mat
        .loro_state()
        .registry
        .for_doc(&doc_of(&space), DEV)
        .expect("for_doc");
    guard
        .engine_mut()
        .apply_add_page_alias(page, alias)
        .expect("engine alias claim");
}

/// **#6207 `block_tags`.** The tag the command path wrote agrees with the
/// engine; a row dropped behind the engine's back and a row the engine never
/// held are each reported, keyed by ids.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn block_tags_reconcile_with_the_engine_and_report_each_drift_6207() {
    let (pool, _dir, mat, [space, page_a, _, child, tag]) = pr_vault().await;
    assert_eq!(
        pr_divergences(&pool, &mat, "engine.block_tags").await,
        Vec::new(),
        "a tag added through the command path agrees with the engine's tag map"
    );
    assert_eq!(
        dump_block_tags(&pool).await.expect("dump block_tags"),
        vec![(child.clone(), tag.clone())],
        "the fixture holds the one tag edge the check compares"
    );

    pr_exec(
        &pool,
        "DELETE FROM block_tags WHERE block_id = ? AND tag_id = ?",
        &[&child, &tag],
    )
    .await;
    pr_exec(
        &pool,
        "INSERT INTO block_tags (block_id, tag_id) VALUES (?, ?)",
        &[&page_a, &tag],
    )
    .await;
    let drift: Vec<(&str, String, String)> = pr_divergences(&pool, &mat, "engine.block_tags")
        .await
        .into_iter()
        .map(|(artefact, key, _, actual)| (artefact, key, actual))
        .collect();
    assert_eq!(
        drift,
        vec![
            (
                "engine.block_tags.row",
                format!("{space} / {child} -> {tag}"),
                "no row in block_tags".to_owned(),
            ),
            (
                "engine.block_tags.row",
                format!("{space} / {page_a} -> {tag}"),
                "a row in block_tags".to_owned(),
            ),
        ],
        "the dropped edge reports missing and the stray edge extra"
    );
    mat.shutdown();
}

/// **#6207 `block_tags`, the purged tag.** Purging a tag removes its rows
/// while its id stays in the tagged block's engine map: that is not a
/// divergence.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_purged_tag_left_in_the_engine_tag_map_is_not_a_divergence_6207() {
    use crate::commands::{delete_block_inner, purge_block_inner};
    let (pool, _dir, mat, [space, _, _, child, tag]) = pr_vault().await;
    delete_block_inner(&pool, DEV, &mat, BlockId::from_trusted(&tag))
        .await
        .expect("delete tag");
    purge_block_inner(&pool, DEV, &mat, BlockId::from_trusted(&tag))
        .await
        .expect("purge tag");
    mat.flush_background().await.expect("flush_background");

    let held = {
        let space = agaric_store::space::SpaceId::from_trusted(&space);
        let mut guard = mat
            .loro_state()
            .registry
            .for_doc(&doc_of(&space), DEV)
            .expect("for_doc");
        guard.engine_mut().read_tags(&child).expect("read_tags")
    };
    assert_eq!(
        (held, dump_block_tags(&pool).await.expect("dump block_tags")),
        (vec![tag.clone()], Vec::new()),
        "the engine keeps the purged tag's id on the child; SQL keeps no row"
    );
    assert_eq!(
        pr_divergences(&pool, &mat, "engine.block_tags").await,
        Vec::new(),
        "a purged tag's id is dropped before the comparison"
    );
    mat.shutdown();
}

/// **#6207 `page_aliases`.** The alias the command path wrote agrees with
/// the engine. A second page's engine claim on it is legitimate while the
/// lower page id holds the row; once the higher page holds the row instead,
/// the check names both pages, and production's merge projection settles it
/// the same way the check does.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn page_aliases_reconcile_with_the_engine_under_the_lower_page_id_rule_6207() {
    let (pool, _dir, mat, [space, page_a, page_b, _, _]) = pr_vault().await;
    assert_eq!(
        pr_divergences(&pool, &mat, "engine.page_aliases").await,
        Vec::new(),
        "an alias set through the command path agrees with the engine"
    );
    assert_eq!(
        dump_page_aliases(&pool).await.expect("dump page_aliases"),
        vec![(page_a.clone(), "Alpha".to_owned())],
        "the fixture holds the one alias row the check compares"
    );

    // The two pages contest the alias in the engine, as after a merge; the
    // lower id must hold the row, spelled as its own map holds it.
    let (low, high) = if page_a < page_b {
        (page_a.clone(), page_b.clone())
    } else {
        (page_b.clone(), page_a.clone())
    };
    pr_engine_claim(&mat, &space, &page_b, "ALPHA");
    pr_exec(&pool, "DELETE FROM page_aliases", &[]).await;
    pr_exec(
        &pool,
        "INSERT INTO page_aliases (page_id, alias) VALUES (?, ?)",
        &[&high, if high == page_a { "Alpha" } else { "ALPHA" }],
    )
    .await;
    let drift: Vec<(String, String)> = pr_divergences(&pool, &mat, "engine.page_aliases")
        .await
        .into_iter()
        .map(|(_, key, _, actual)| (key, actual))
        .collect();
    let spelled = |page: &str| if page == page_a { "Alpha" } else { "ALPHA" };
    assert_eq!(
        drift,
        vec![
            (
                format!("{space} / {low}"),
                format!("no row for {:?} on this page", spelled(&low)),
            ),
            (
                format!("{space} / {high}"),
                format!("a page_aliases row for {:?}", spelled(&high)),
            ),
        ],
        "a contested alias held by the higher page id reports both pages"
    );

    // Production's import projection, run for the lower page with its engine
    // claims, hands it the row: the check and the projection agree.
    let mut conn = pool.acquire().await.expect("acquire");
    agaric_engine::loro::projection::reproject_page_aliases_from_engine(
        &mut conn,
        &low,
        &[spelled(&low).to_owned()],
    )
    .await
    .expect("reproject the lower page");
    drop(conn);
    assert_eq!(
        pr_divergences(&pool, &mat, "engine.page_aliases").await,
        Vec::new(),
        "after the merge projection the lower page id holds the alias, the higher page's \
         claim staying unprojected in its engine"
    );
    mat.shutdown();
}

/// [`pr_vault`] after a merge left its two pages contesting the alias: the
/// second page's engine map claims it too, as `ALPHA`, and the import
/// projection has run for that page, so the lower page id holds the row.
/// Returns `[low, high]`, each page with the spelling its own map holds.
async fn pr_contested_vault() -> (
    sqlx::SqlitePool,
    TempDir,
    Materializer,
    [(String, &'static str); 2],
) {
    let (pool, dir, mat, [space, page_a, page_b, _, _]) = pr_vault().await;
    pr_engine_claim(&mat, &space, &page_b, "ALPHA");
    let mut conn = pool.acquire().await.expect("acquire");
    agaric_engine::loro::projection::reproject_page_aliases_from_engine(
        &mut conn,
        &page_b,
        &["ALPHA".to_owned()],
    )
    .await
    .expect("reproject the second page");
    drop(conn);
    let mut pages = [(page_a, "Alpha"), (page_b, "ALPHA")];
    pages.sort_unstable();
    assert_eq!(
        dump_page_aliases(&pool).await.expect("dump page_aliases"),
        vec![(pages[0].0.clone(), pages[0].1.to_owned())],
        "the lower page id holds the contested alias"
    );
    (pool, dir, mat, pages)
}

/// **#6229, a removal.** Once the page holding a contested alias drops it, the
/// other claimant holds it, as the check and an engine-first recovery give it.
/// Re-casing the alias on its holder keeps it there: that edit removes the old
/// spelling before it adds the new one, and the hand-off waits for the commit.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn dropping_a_contested_alias_hands_it_to_the_other_claimant_6229() {
    use crate::commands::set_page_aliases_inner;
    let (pool, _dir, mat, [(low, _), (high, high_spelling)]) = pr_contested_vault().await;

    set_page_aliases_inner(&pool, DEV, &mat, &low, vec!["alpha".to_owned()])
        .await
        .expect("re-case the alias");
    assert_eq!(
        dump_page_aliases(&pool).await.expect("dump page_aliases"),
        vec![(low.clone(), "alpha".to_owned())],
        "a re-cased alias stays on its holder"
    );

    set_page_aliases_inner(&pool, DEV, &mat, &low, Vec::new())
        .await
        .expect("drop the alias");
    mat.flush_background().await.expect("flush_background");
    assert_eq!(
        dump_page_aliases(&pool).await.expect("dump page_aliases"),
        vec![(high.clone(), high_spelling.to_owned())],
        "the other claimant holds the alias, spelled as its map holds it"
    );
    assert_eq!(
        pr_divergences(&pool, &mat, "engine.page_aliases").await,
        Vec::new(),
        "the rows agree with the engine claims"
    );
    mat.shutdown();
}

/// **#6229, a purge.** A holder in the Trash keeps a contested alias, since its
/// page still has a row; purging it hands the alias to the other claimant.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn purging_a_contested_alias_holder_hands_it_to_the_other_claimant_6229() {
    use crate::commands::{delete_block_inner, purge_block_inner};
    let (pool, _dir, mat, [(low, low_spelling), (high, high_spelling)]) =
        pr_contested_vault().await;

    delete_block_inner(&pool, DEV, &mat, BlockId::from_trusted(&low))
        .await
        .expect("delete the holder");
    mat.flush_background().await.expect("flush_background");
    assert_eq!(
        dump_page_aliases(&pool).await.expect("dump page_aliases"),
        vec![(low.clone(), low_spelling.to_owned())],
        "a holder in the Trash keeps the alias"
    );
    assert_eq!(
        pr_divergences(&pool, &mat, "engine.page_aliases").await,
        Vec::new(),
        "and the check expects it to"
    );

    purge_block_inner(&pool, DEV, &mat, BlockId::from_trusted(&low))
        .await
        .expect("purge the holder");
    mat.flush_background().await.expect("flush_background");
    assert_eq!(
        dump_page_aliases(&pool).await.expect("dump page_aliases"),
        vec![(high.clone(), high_spelling.to_owned())],
        "the other claimant holds the alias once the holder is purged"
    );
    assert_eq!(
        pr_divergences(&pool, &mat, "engine.page_aliases").await,
        Vec::new(),
        "the rows agree with the engine claims"
    );
    mat.shutdown();
}

// ===========================================================================
// Artefact 17 — the `spaces` registry
// ===========================================================================

const SR_SPACE: &str = "01SRSPACE62070000000000000";
const SR_TRASHED: &str = "01SRTRASH62070000000000000";
const SR_UNREGISTERED: &str = "01SRUNREG62070000000000000";
const SR_UNFLAGGED: &str = "01SRUNFLAG6207000000000000";

/// The `spaces.*` divergences of the per-op gate, as `(key, actual)`.
async fn sr_divergences(pool: &sqlx::SqlitePool) -> Vec<(String, String)> {
    reconcile(pool, &dump_blocks(pool).await.expect("dump"))
        .await
        .expect("reconcile")
        .into_iter()
        .filter(|d| d.artefact == "spaces.row")
        .map(|d| (d.key, d.actual))
        .collect()
}

/// **#6207 `spaces`.** Two flagged blocks, one soft-deleted, are registered
/// by the 0089 trigger and agree with the registry through the per-op gate;
/// a flagged block whose row went missing and a row with no flagged block
/// are each reported.
#[tokio::test]
async fn spaces_registry_reconciles_with_is_space_and_reports_each_drift_6207() {
    let dir = TempDir::new().expect("tempdir");
    let pool = crate::db::init_pool(&dir.path().join("spaces.db"))
        .await
        .expect("init_pool");
    for id in [SR_SPACE, SR_TRASHED, SR_UNREGISTERED, SR_UNFLAGGED] {
        bl_insert_page(&pool, id, None).await;
    }
    for id in [SR_SPACE, SR_TRASHED, SR_UNREGISTERED] {
        bl_register_space(&pool, id).await;
    }
    soft_delete_block(&pool, SR_TRASHED).await;
    assert_eq!(
        sr_divergences(&pool).await,
        Vec::new(),
        "the registry agrees with is_space, and a soft-deleted space keeps its row"
    );
    assert_eq!(
        dump_spaces(&pool).await.expect("dump spaces"),
        [SR_SPACE, SR_TRASHED, SR_UNREGISTERED]
            .into_iter()
            .map(str::to_owned)
            .collect(),
        "the trigger registered every flagged block, the soft-deleted one included"
    );

    pr_exec(&pool, "DELETE FROM spaces WHERE id = ?", &[SR_UNREGISTERED]).await;
    pr_exec(&pool, "INSERT INTO spaces (id) VALUES (?)", &[SR_UNFLAGGED]).await;
    assert_eq!(
        sr_divergences(&pool).await,
        vec![
            (SR_UNREGISTERED.to_owned(), "no row in spaces".to_owned()),
            (SR_UNFLAGGED.to_owned(), "a row in spaces".to_owned()),
        ],
        "the flagged block with no row reports missing, the unflagged row extra"
    );
}

// ===========================================================================
// Artefact 18 — `block_properties` and `property_definitions` against the
// engine
// ===========================================================================

/// The blocks [`pp_vault`] writes to, by role.
struct PpVault {
    space: String,
    /// A value of each typed form, written locally, and the `stage` value a
    /// type change moved to `value_date`.
    typed: String,
    /// A ref under a text key and a date under an undeclared key, each in the
    /// slot the local write named, and the `stage` value that does not fit.
    local: String,
    /// A ref to a purged block.
    dangling: String,
    /// The block the refs of `typed` and `local` name.
    target: String,
}

/// One `set_property` through the command path, `slot` naming the payload's
/// field.
async fn pp_set(
    pool: &sqlx::SqlitePool,
    mat: &Materializer,
    block: &str,
    key: &str,
    slot: &str,
    value: &str,
) {
    crate::commands::set_property_inner(
        pool,
        DEV,
        mat,
        block.into(),
        key.to_owned(),
        (slot == "text").then(|| value.to_owned()),
        (slot == "num").then(|| value.parse::<f64>().expect("a number")),
        (slot == "date").then(|| value.to_owned()),
        (slot == "ref").then(|| value.to_owned()),
        (slot == "bool").then(|| value == "true"),
        None,
    )
    .await
    .expect("set_property");
}

/// A user space whose blocks hold every form a property row takes, all
/// written through the command path: typed values, a ref under a text key,
/// a date under an undeclared key, a `stage`
/// key a type change re-projected from the engine (one value fits the new
/// type, one does not), a ref whose block was purged, and a select whose
/// options were edited.
async fn pp_vault() -> (sqlx::SqlitePool, TempDir, Materializer, PpVault) {
    use crate::commands::{
        PropertyTypeTarget, change_property_type_inner, create_block_inner,
        create_page_in_space_inner, create_property_def_inner, create_space_inner,
        delete_block_inner, preview_property_type_change_inner, purge_block_inner,
        update_property_def_options_inner,
    };
    let dir = TempDir::new().expect("tempdir");
    let pool = crate::db::init_pool(&dir.path().join("properties.db"))
        .await
        .expect("init_pool");
    let mat = Materializer::new(pool.clone());
    let space = create_space_inner(&pool, DEV, &mat, "Typed".to_owned(), None)
        .await
        .expect("create space")
        .to_string();
    let page =
        create_page_in_space_inner(&pool, DEV, &mat, None, "Holder".to_owned(), space.clone())
            .await
            .expect("create page");
    let mut ids = Vec::new();
    for content in ["typed", "local", "dangling", "target", "gone"] {
        let block = create_block_inner(
            &pool,
            DEV,
            &mat,
            "content".to_owned(),
            content.to_owned(),
            Some(page.clone()),
            None,
        )
        .await
        .expect("create block");
        ids.push(block.id.to_string());
    }
    let [typed, local, dangling, target, gone] = <[String; 5]>::try_from(ids).expect("five ids");
    for (key, value_type) in [
        ("when", "date"),
        ("count", "number"),
        ("done", "boolean"),
        ("link", "ref"),
        ("note", "text"),
        ("stage", "text"),
        ("starts", "datetime"),
    ] {
        create_property_def_inner(
            &pool,
            DEV,
            &mat,
            &space,
            key.to_owned(),
            value_type.to_owned(),
            None,
        )
        .await
        .expect("create definition");
    }
    for (block, key, slot, value) in [
        (&typed, "when", "date", "2026-01-05"),
        (&typed, "count", "num", "3"),
        (&typed, "done", "bool", "true"),
        (&typed, "link", "ref", target.as_str()),
        (&typed, "note", "text", "hello"),
        (&typed, "stage", "text", "2026-04-04"),
        (&typed, "starts", "date", "2026-11-14T08:30Z"),
        (&local, "note", "ref", target.as_str()),
        (&local, "owner", "date", "2026-02-01"),
        (&local, "stage", "text", "soon"),
        (&dangling, "link", "ref", gone.as_str()),
    ] {
        pp_set(&pool, &mat, block, key, slot, value).await;
    }
    let to_date = PropertyTypeTarget {
        key: "stage".to_owned(),
        value_type: "date".to_owned(),
        options: None,
        multiple: None,
        separator: None,
    };
    let counts = preview_property_type_change_inner(&pool, &space, to_date.clone())
        .await
        .expect("preview the type change");
    change_property_type_inner(&pool, DEV, &mat, &space, to_date, counts)
        .await
        .expect("change stage to a date");
    update_property_def_options_inner(
        &pool,
        DEV,
        &mat,
        &space,
        "effort".to_owned(),
        r#"["1h","1d"]"#.to_owned(),
    )
    .await
    .expect("edit effort's options");
    delete_block_inner(&pool, DEV, &mat, BlockId::from_trusted(&gone))
        .await
        .expect("delete the ref target");
    purge_block_inner(&pool, DEV, &mat, BlockId::from_trusted(&gone))
        .await
        .expect("purge the ref target");
    mat.flush_background().await.expect("flush_background");
    let vault = PpVault {
        space,
        typed,
        local,
        dangling,
        target,
    };
    (pool, dir, mat, vault)
}

/// `block`'s rows as `(key, cell)`, by key.
async fn pp_cells(pool: &sqlx::SqlitePool, block: &str) -> Vec<(String, String)> {
    let mut cells: Vec<(String, String)> = dump_block_properties(pool)
        .await
        .expect("dump block_properties")
        .iter()
        .filter(|row| row.block_id == block)
        .map(|row| {
            let cell = stored_cell(row).map_or_else(|| "no value".to_owned(), |c| c.to_string());
            (row.key.clone(), cell)
        })
        .collect();
    cells.sort();
    cells
}

/// `(key, cell)` pairs, owned.
fn pp_want(pairs: &[(&str, &str)]) -> Vec<(String, String)> {
    pairs
        .iter()
        .map(|(key, cell)| ((*key).to_owned(), (*cell).to_owned()))
        .collect()
}

/// `reconcile_all`'s divergences named `artefact`, as `(key, expected,
/// actual, owner)`.
async fn pp_drift(
    pool: &sqlx::SqlitePool,
    mat: &Materializer,
    artefact: &str,
) -> Vec<(String, String, String, &'static str)> {
    reconcile_all(pool, mat.loro_state(), None, eq_today())
        .await
        .expect("reconcile_all")
        .into_iter()
        .filter(|d| d.artefact == artefact)
        .map(|d| (d.key, d.expected, d.actual, d.owner))
        .collect()
}

/// The row an engine value admits, for the values the vault below does not
/// hold: a string that a peer's older type left under a typed key, and a list
/// under a ref key.
#[tokio::test]
async fn an_engine_value_admits_the_row_its_keys_type_gives_it() {
    use agaric_store::op::{PropertyList, PropertyListItem as Item};

    let (pool, _dir) = ag_fixture().await;
    let blocks = dump_blocks(&pool).await.expect("dump");
    let by_id: BTreeMap<&str, &BaseBlock> = blocks.iter().map(|b| (b.id.as_str(), b)).collect();
    let text = |s: &str| PropertyValue::Str(s.to_owned());
    let list = |items: &[Item]| PropertyValue::List(PropertyList(items.to_vec()));
    let (held, gone) = (Item::Text(AG_PAGE.into()), Item::Text("GONE".into()));

    for (value, value_type, admitted) in [
        (text(" 12 "), "number", "value_num 12"),
        (text("twelve"), "number", r#"value_text "twelve""#),
        (text("true"), "boolean", "value_bool true"),
        (text("yes"), "boolean", r#"value_text "yes""#),
        (text("2026-05-06"), "date", r#"value_date "2026-05-06""#),
        (text("2026-02-30"), "date", r#"value_text "2026-02-30""#),
        (
            text("2026-05-06T07:08Z"),
            "datetime",
            r#"value_date "2026-05-06T07:08Z""#,
        ),
        (
            text("2026-05-06 at 7am"),
            "datetime",
            r#"value_text "2026-05-06 at 7am""#,
        ),
    ] {
        let rows: Vec<String> = admissible_rows(&value, Some(value_type), &by_id)
            .into_iter()
            .map(|cell| cell.expect("a row").to_string())
            .collect();
        assert_eq!(rows, [admitted], "{value:?} under {value_type}");
    }

    let mixed = [held.clone(), gone, Item::Num(1.0)];
    assert_eq!(
        admissible_rows(&list(&mixed), Some("ref"), &by_id),
        [Some(PropertyCell::List(PropertyList(vec![held])))],
        "a ref list keeps the blocks that exist"
    );
    assert_eq!(
        admissible_rows(&list(&mixed), Some("text"), &by_id),
        [Some(PropertyCell::List(PropertyList(mixed.to_vec())))],
        "any other list keeps every item"
    );
}

/// **#6206 rows.** Every form the command path writes agrees with the
/// engine: a typed value in its own column, a date a type change moved to
/// `value_date`, a value that does not fit kept in `value_text`, a ref under
/// a text key and a date under an undeclared key as text, and no row for a
/// ref whose block was purged. The import projection then writes the same
/// rows.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn property_rows_reconcile_with_the_engine_in_every_form_6206() {
    let (pool, _dir, mat, v) = pp_vault().await;
    assert_eq!(
        pp_drift(&pool, &mat, "engine.block_properties.row").await,
        Vec::new(),
        "every row the command path wrote is one its engine value admits"
    );
    let target_ref = format!("value_ref {}", v.target);
    let target_text = format!("value_text {:?}", v.target);
    assert_eq!(
        pp_cells(&pool, &v.typed).await,
        pp_want(&[
            ("count", "value_num 3"),
            ("done", "value_bool true"),
            ("link", &target_ref),
            ("note", r#"value_text "hello""#),
            ("stage", r#"value_date "2026-04-04""#),
            ("starts", r#"value_date "2026-11-14T08:30Z""#),
            ("when", r#"value_date "2026-01-05""#),
        ]),
        "the typed block holds each value in its type's column"
    );
    assert_eq!(
        pp_cells(&pool, &v.local).await,
        pp_want(&[
            ("note", &target_text),
            ("owner", r#"value_text "2026-02-01""#),
            ("stage", r#"value_text "soon""#),
        ]),
        "the ref under a text key, the undeclared date and the value that does not fit are text"
    );
    assert_eq!(
        pp_cells(&pool, &v.dangling).await,
        Vec::new(),
        "the purge took the dangling ref's row with its target"
    );
    let engine_props = |block: &str| {
        let space = agaric_store::space::SpaceId::from_trusted(&v.space);
        let mut guard = mat
            .loro_state()
            .registry
            .for_doc(&doc_of(&space), DEV)
            .expect("for_doc");
        guard
            .engine_mut()
            .read_all_properties_typed(block)
            .expect("read properties")
    };
    assert!(
        engine_props(&v.dangling)
            .iter()
            .any(|(key, value)| key == "link" && matches!(value, PropertyValue::Str(_))),
        "the engine keeps the purged block's id under the dangling ref"
    );

    let local_props = engine_props(&v.local);
    let mut conn = pool.acquire().await.expect("acquire");
    let value_types = agaric_engine::block_ops::load_value_types(&mut conn, &v.space)
        .await
        .expect("load value types");
    agaric_engine::loro::projection::reproject_block_properties_from_engine(
        &mut conn,
        &BlockId::from_trusted(&v.local),
        &local_props,
        &value_types,
    )
    .await
    .expect("import projection");
    drop(conn);
    assert_eq!(
        pp_cells(&pool, &v.local).await,
        pp_want(&[
            ("note", &target_text),
            ("owner", r#"value_text "2026-02-01""#),
            ("stage", r#"value_text "soon""#),
        ]),
        "the import projection writes the rows the command path wrote"
    );
    mat.shutdown();
}

/// **#6206 rows.** A row dropped, moved to another column, a date under an
/// undeclared key and a ref under a text key among them, holding another
/// value, or with no engine value behind it is each reported, keyed by ids,
/// the property key and both values in expected / actual.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn each_property_row_drift_is_reported_by_column_and_value_6206() {
    let (pool, _dir, mat, v) = pp_vault().await;
    for (sql, block) in [
        (
            "DELETE FROM block_properties WHERE block_id = ? AND key = 'count'",
            &v.typed,
        ),
        (
            "UPDATE block_properties SET value_text = value_date, value_date = NULL \
             WHERE block_id = ? AND key = 'when'",
            &v.typed,
        ),
        (
            "UPDATE block_properties SET value_bool = 0 WHERE block_id = ? AND key = 'done'",
            &v.typed,
        ),
        (
            "INSERT INTO block_properties (block_id, key, value_text) VALUES (?, 'ghost', 'boo')",
            &v.local,
        ),
        (
            "UPDATE block_properties SET value_date = value_text, value_text = NULL \
             WHERE block_id = ? AND key = 'owner'",
            &v.local,
        ),
        (
            "UPDATE block_properties SET value_ref = value_text, value_text = NULL \
             WHERE block_id = ? AND key = 'note'",
            &v.local,
        ),
    ] {
        pr_exec(&pool, sql, &[block]).await;
    }
    let drift: Vec<(String, String, String)> = pp_drift(&pool, &mat, "engine.block_properties.row")
        .await
        .into_iter()
        .map(|(key, expected, actual, _)| (key, expected, actual))
        .collect();
    let typed = format!("{} / {}", v.space, v.typed);
    let local = format!("{} / {}", v.space, v.local);
    let note_text = format!(r#""note" (text): value_text {:?}"#, v.target);
    let note_ref = format!(r#""note" (text): value_ref {}"#, v.target);
    // By block, then by property key, as the check reports them.
    let mut want: Vec<(String, String, String)> = [
        (
            &typed,
            r#""count" (number): value_num 3"#,
            r#""count" (number): no row"#,
        ),
        (
            &typed,
            r#""done" (boolean): value_bool true"#,
            r#""done" (boolean): value_bool false"#,
        ),
        (
            &typed,
            r#""when" (date): value_date "2026-01-05""#,
            r#""when" (date): value_text "2026-01-05""#,
        ),
        (
            &local,
            r#""ghost" (undeclared): no row"#,
            r#""ghost" (undeclared): value_text "boo""#,
        ),
        (&local, note_text.as_str(), note_ref.as_str()),
        (
            &local,
            r#""owner" (undeclared): value_text "2026-02-01""#,
            r#""owner" (undeclared): value_date "2026-02-01""#,
        ),
    ]
    .into_iter()
    .map(|(key, expected, actual)| (key.clone(), expected.to_owned(), actual.to_owned()))
    .collect();
    want.sort();
    assert_eq!(
        drift, want,
        "each drifted row reports exactly once, as predicted"
    );
    mat.shutdown();
}

const PP_NO_ENGINE_SPACE: &str = "01PPNOENGINE62060000000000";

/// **#6206 definitions.** The space's definitions, its defaults, its own and
/// an edited select's options, agree with its doc's root, and a space with no
/// engine is no divergence. A row dropped, a row the doc lacks and options SQL
/// alone changed are each reported, the SQL-only row naming the boot backfill.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn each_property_definition_drift_is_reported_against_the_doc_6206() {
    let (pool, _dir, mat, v) = pp_vault().await;
    let stored = dump_property_definitions(&pool)
        .await
        .expect("dump definitions");
    let mut keys: Vec<&str> = stored
        .iter()
        .filter(|def| def.space_id == v.space)
        .map(|def| def.key.as_str())
        .collect();
    keys.sort_unstable();
    assert_eq!(
        keys,
        [
            "assignee", "count", "done", "effort", "link", "location", "note", "stage", "starts",
            "status", "url", "when"
        ],
        "the space holds its defaults and its own definitions for the check to compare"
    );
    pr_exec(
        &pool,
        "INSERT INTO property_definitions (space_id, key, value_type, created_at) \
         VALUES (?, 'when', 'date', 'T')",
        &[PP_NO_ENGINE_SPACE],
    )
    .await;
    assert_eq!(
        pp_drift(&pool, &mat, "engine.property_definitions.row").await,
        Vec::new(),
        "the definitions agree with the doc, and a space with no engine is left out"
    );

    for sql in [
        "DELETE FROM property_definitions WHERE space_id = ? AND key = 'when'",
        "INSERT INTO property_definitions (space_id, key, value_type, created_at) \
         VALUES (?, 'legacy', 'text', 'T')",
        r#"UPDATE property_definitions SET options = '["1h"]' WHERE space_id = ? AND key = 'effort'"#,
        "UPDATE property_definitions SET multiple = 1 WHERE space_id = ? AND key = 'note'",
        "UPDATE property_definitions SET description = 'how many' \
         WHERE space_id = ? AND key = 'count'",
    ] {
        pr_exec(&pool, sql, &[&v.space]).await;
    }
    let owned = |expected: &str, actual: &str, owner| {
        (
            v.space.clone(),
            expected.to_owned(),
            actual.to_owned(),
            owner,
        )
    };
    assert_eq!(
        pp_drift(&pool, &mat, "engine.property_definitions.row").await,
        vec![
            owned(
                r#""count": number"#,
                r#""count": number described "how many""#,
                ENGINE_PROPERTY_DEFINITIONS_OWNER,
            ),
            owned(
                r#""effort": select ["1h","1d"]"#,
                r#""effort": select ["1h"]"#,
                ENGINE_PROPERTY_DEFINITIONS_OWNER,
            ),
            owned(
                r#""legacy": no definition (the doc's root does not declare it)"#,
                r#""legacy": text"#,
                ENGINE_PROPERTY_DEFINITIONS_SQL_ONLY_OWNER,
            ),
            owned(
                r#""note": text"#,
                r#""note": text list"#,
                ENGINE_PROPERTY_DEFINITIONS_OWNER,
            ),
            owned(
                r#""when": date"#,
                r#""when": no row in property_definitions"#,
                ENGINE_PROPERTY_DEFINITIONS_OWNER,
            ),
        ],
        "each drifted definition reports once, by key, keyed by its space"
    );
    mat.shutdown();
}

// ===========================================================================
// Undo and redo
// ===========================================================================

/// Undo and redo write through `commands::history`, not the apply kernel the
/// generated chains (`b6_*`) drive. After each one, whatever it reverses, both
/// `pages_cache` counts are what a rebuild gives.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn page_counts_reconcile_after_every_kind_of_undo_and_redo() {
    use crate::commands::{
        create_block_inner, delete_block_inner, edit_block_inner, move_block_inner,
        redo_page_op_inner, restore_page_to_op_inner, undo_op_inner, undo_ops_inner,
    };
    use agaric_store::op::OpRef;

    let (pool, _dir, mat, [_, page, other, child, _]) = pr_vault().await;
    let id = BlockId::from_trusted;
    let mut wrong: Vec<String> = Vec::new();
    // Counts the last step left wrong are named after it and then rebuilt, so
    // each step is judged by itself.
    let mut check = async |step: &str| {
        mat.flush_background().await.unwrap();
        for (artefact, key, expected, actual) in pr_divergences(&pool, &mat, "pages_cache.").await {
            let on = if key == page { "page" } else { "other" };
            wrong.push(format!(
                "{step}: {artefact} of {on} is {actual}, not {expected}"
            ));
        }
        settle_deferred_pages_cache_counts(&pool).await.unwrap();
    };
    let last_op = async || -> OpRef {
        let seq = sqlx::query_scalar("SELECT MAX(seq) FROM op_log WHERE device_id = ?")
            .bind(DEV)
            .fetch_one(&pool)
            .await
            .unwrap();
        OpRef {
            device_id: DEV.to_owned(),
            seq,
        }
    };
    let create = async |text: String, parent: &str| -> String {
        let parent = Some(id(parent));
        create_block_inner(&pool, DEV, &mat, "content".into(), text, parent, None)
            .await
            .unwrap()
            .id
            .to_string()
    };
    let drag = async |block: &str, parent: &str| -> OpRef {
        move_block_inner(&pool, DEV, &mat, id(block), Some(id(parent)), 0)
            .await
            .unwrap();
        last_op().await
    };
    let undo = async |op: OpRef| -> OpRef {
        undo_op_inner(&pool, DEV, &mat, op)
            .await
            .unwrap()
            .new_op_ref
    };
    let redo = async |undo: OpRef| {
        redo_page_op_inner(&pool, DEV, &mat, undo.device_id, undo.seq)
            .await
            .unwrap();
    };

    // `linking`, with a block under it, links to the page it is dragged to: a
    // link from another page counts, one from the page itself does not.
    let linking = create(format!("see [[{other}]]"), &page).await;
    let created = last_op().await;
    create("under it".to_owned(), &linking).await;
    let on_other = create("on the other page".to_owned(), &other).await;
    check("the vault").await;

    let undone = undo(drag(&linking, &other).await).await;
    check("undo of a drag").await;
    redo(undone).await;
    check("redo of a drag").await;
    drag(&linking, &page).await;

    let undone = undo(drag(&linking, &on_other).await).await;
    check("undo of an indent under a block of the other page").await;
    redo(undone).await;
    check("redo of an indent under a block of the other page").await;
    let target = drag(&linking, &page).await;

    let drags = vec![drag(&linking, &other).await, drag(&child, &other).await];
    undo_ops_inner(&pool, DEV, &mat, drags).await.unwrap();
    check("undo of two drags at once").await;

    drag(&linking, &other).await;
    restore_page_to_op_inner(&pool, DEV, &mat, other.clone(), DEV.into(), target.seq)
        .await
        .unwrap();
    check("restore of the other page to before a drag").await;

    edit_block_inner(&pool, DEV, &mat, id(&linking), "no link".into())
        .await
        .unwrap();
    let undone = undo(last_op().await).await;
    check("undo of an edit").await;
    redo(undone).await;
    check("redo of an edit").await;
    undo(last_op().await).await;

    delete_block_inner(&pool, DEV, &mat, id(&linking))
        .await
        .unwrap();
    let undone = undo(last_op().await).await;
    check("undo of a delete").await;
    redo(undone).await;
    check("redo of a delete").await;
    undo(last_op().await).await;

    let undone = undo(created).await;
    check("undo of a create").await;
    redo(undone).await;
    check("redo of a create").await;

    assert_eq!(wrong, Vec::<String>::new());
}
