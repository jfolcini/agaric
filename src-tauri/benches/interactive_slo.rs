// Test and bench bodies are exempt from the 70-code-line ceiling.
#![allow(clippy::too_many_lines)]
// Bench helpers cast small loop indices between usize/i64 freely.
#![allow(clippy::cast_possible_wrap)]
#![allow(clippy::cast_precision_loss)]

//! Interactive-command latency gate supporting the product performance SLO
//! documented in `docs/architecture/operations.md` (§ Product SLO).
//!
//! Re-runs the 100K-scale measurements for every user-facing Tauri command
//! and `panic!`s if the accumulated mean elapsed wall-clock exceeds the
//! command's budget. Individual budgets are listed inline beside each bench
//! function (this file is their source of truth). The product target remains
//! "interactive commands ≤ 200 ms p95 @ 100K", but this harness does not
//! directly measure or enforce a per-call p95.
//!
//! ## Running
//!
//! ```text
//! cargo bench --features test-util --bench interactive_slo
//! ```
//!
//! Uses `sample_size(10)` and is intended to be run **once in CI**
//! (release profile, single-thread, fixed seed). Total runtime: ~1-2 min
//! including the 100K fixture build.
//!
//! ## Problem-command gating
//!
//! The gated measurement tier holds the tags/pages-cache direct-query
//! probes, the MostLinked cache/counterfactual probes, the
//! #5422 backlink-panel probes (`list_unlinked_references` at `limit = 1` on a
//! common title, `count_unlinked_references` on the same fixture,
//! `list_backlinks_grouped` on a 5k-backlink target), behind
//! `SLO_INCLUDE_PROBLEM` so they don't fail CI. `list_projected_agenda` was
//! promoted to the green tier after the nightly lane confirmed it under
//! budget. To run the gated probes locally:
//!
//! ```text
//! SLO_INCLUDE_PROBLEM=1 cargo bench --features test-util --bench interactive_slo
//! ```
//!
//! Remove a probe's gate only after a warm run demonstrates that its purpose
//! and budget belong in the default-enforced set.
//!
//! ## Why bench-internal `assert!` rather than Criterion thresholds?
//!
//! Criterion has no native "fail if mean > X" API. The two clean
//! alternatives are (a) parse `target/criterion/<group>/new/estimates.json`
//! post-run, or (b) time manually via `iter_custom` and assert at the
//! end of the bench fn. We use (b) because `iter_custom` is already
//! the dominant pattern in this tree (`compaction_bench.rs`,
//! `attachment_bench.rs`, `property_bench.rs`) and avoids depending on
//! Criterion's filesystem layout.
//!
//! `iter_custom` times each Criterion invocation as one batch, and [`Acc`]
//! accumulates those batch totals and iteration counts into one overall mean.
//! It does not retain individual-call latencies. Computing a percentile over
//! batch means would therefore dilute the same slow-call tail rather than
//! enforce the product p95; genuine p95 enforcement would require per-call
//! timing and is intentionally outside this gate's design.
//!
//! Every default-enforced read probe also executes one untimed call and
//! asserts its fixture/result shape before registering the Criterion loop.
//! Keep those assertions outside `iter_custom`: they prevent an empty or
//! wrong-shape fixture from looking like a speedup without charging the check
//! to the command's measured latency. Mutators must not change the measured
//! fixture with a preflight call; `create_block` instead asserts the exact
//! post-loop block and op-log growth outside the timed region.

use criterion::{Criterion, criterion_group, criterion_main};

use agaric_engine::loro::registry::LoroEngineRegistry;
use agaric_lib::commands::pages::{
    ListPagesWithMetadataFilter, PageSort, PageSubtree, list_pages_with_metadata_inner,
};
use agaric_lib::commands::{
    PAGE_LINKS_EDGE_CAP, PropertyFilter, PropertyLoss, PropertyTypeTarget, ResolvedBlock,
    SearchBlockRow, SearchFilter, batch_resolve_inner, count_agenda_batch_by_source_inner,
    count_backlinks_batch_inner, count_property_usage_inner, create_block_inner,
    delete_block_inner, export_page_markdown_inner, filtered_blocks_query_inner,
    get_batch_properties_inner, get_block_inner, get_properties_inner,
    list_all_tags_in_space_inner, list_attachments_batch_inner, list_backlinks_grouped_inner,
    list_blocks_inner, list_journal_pages_in_range_inner, list_page_attachments_inner,
    list_page_links_inner, list_projected_agenda_inner, list_unlinked_references_inner,
    load_page_subtree_inner, preview_property_type_change_inner, preview_space_move_inner,
    query_by_property_inner, restore_block_inner, revert_ops_inner, search_blocks_inner,
};
use agaric_lib::db::{init_pool, init_pools};
use agaric_lib::materializer::Materializer;
use agaric_store::cache::{
    rebuild_block_tag_refs_cache, rebuild_projected_agenda_cache, rebuild_tags_cache,
    reindex_block_links,
};
use agaric_store::filters::FilterExpr;
use agaric_store::filters::primitive::FilterPrimitive;
use agaric_store::fts::{rebuild_fts_index, reindex_fts_references};
use agaric_store::op::OpRef;
use agaric_store::pagination::{BlockRow, MAX_BATCH_BLOCK_IDS, PageResponse};
use agaric_store::query::{AdvancedQueryRequest, SortColumn, SortKey, SortSource, compile_and_run};
use agaric_store::search_types::SearchScope;
use agaric_store::space::{SpaceId, SpaceScope};
use agaric_sync::sync_protocol::loro_sync::sweep_deferred_purges;

use sqlx::SqlitePool;
use std::cell::{Cell, RefCell};
use std::rc::Rc;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tempfile::TempDir;
use tokio::runtime::Runtime;

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/// 100K-block fixture scale — the SLO is defined at this size.
const FIXTURE_SIZE: usize = 100_000;

/// Sample count per bench — the plan calls for `sample_size(10)` to keep
/// total runtime under 2 min on a CI runner.
const SAMPLE_SIZE: usize = 10;

/// Space ULID used by every bench that exercises a space-scoped command.
/// Mirrors the `TEST_SPACE_ID` constant in `commands_bench.rs`.
const SLO_SPACE_ID: &str = "01SLOSPACE0000000000000001";

/// Device id used by `bench_revert_ops_50op_at_100k` — paired with
/// `seed_single_page_history` so the most-recent-50 op selector can
/// build `OpRef`s without querying the op_log.
const HISTORY_BENCH_DEVICE: &str = "bench-device";

/// Base `op_log.created_at` value, epoch milliseconds (2025-01-15T12:00:00Z).
/// `created_at` is INTEGER-NOT-NULL since migration 0079; the
/// STRICT table rejects the RFC-3339 TEXT this bench used to bind. Seeders add
/// a monotonic per-op offset so ordering matches the old string ordering.
const SLO_BASE_TS_MS: i64 = 1_736_942_400_000;

/// Shape of the `seed_agenda_blocks` fixture: block `i` gets due date
/// `AGENDA_SEED_BASE_YMD + (i % AGENDA_SEED_WINDOW_DAYS)` days. Both the seeder
/// and `bench_count_agenda_batch_by_source`'s untimed probe read these, so the probe's
/// expected per-date count is *derived* from the distribution instead of
/// restating a literal that only happens to match it.
const AGENDA_SEED_WINDOW_DAYS: usize = 30;
const AGENDA_SEED_BASE_YMD: (i32, u32, u32) = (2025, 7, 1);

/// #2508 scope item 1 — distinct tag count for `bench_tags_cache_direct_query`'s
/// fixture. Spreading `FIXTURE_SIZE` tagged blocks across this many tags gives
/// `DESIRED_TAGS_SQL`'s `GROUP BY tag_id` a realistic number of groups (not one
/// dominant tag skewing the scan).
const TAGS_CACHE_TAG_COUNT: usize = 500;

/// #2508 scope item 1 — page/children shape for
/// `bench_pages_cache_counts_direct_query`'s fixture.
/// `PAGES_CACHE_FIXTURE_PAGES * (PAGES_CACHE_CHILDREN_PER_PAGE + 1) == FIXTURE_SIZE`
/// (10_000 pages × 10 blocks/page = 100_000) so the DB is at the same
/// 100K-block SLO scale as every other bench in this file.
const PAGES_CACHE_FIXTURE_PAGES: usize = 10_000;
const PAGES_CACHE_CHILDREN_PER_PAGE: usize = 9;

/// #2508 scope item 1 — "a representative page set (e.g. 50 pages like a
/// Pages-view page)" per the issue's scope description.
const PAGES_CACHE_SAMPLE_SIZE: usize = 50;

/// First-page size for the whole-space `MostLinked` sort probes,
/// mirroring a real Pages-view first page. The temp-B-tree sort evaluates the
/// key for every space page regardless of this `LIMIT`; it only bounds the
/// returned row count. `+ 1` is the production probe-for-more pattern.
const PAGES_MOSTLINKED_PAGE_LIMIT: usize = 50;
const PAGES_MOSTLINKED_LIMIT_PLUS_ONE: i64 = PAGES_MOSTLINKED_PAGE_LIMIT as i64 + 1;

/// The ids the sweep probe purges per call: a big page moved to
/// another space, whose old doc dropped it while the new one has yet to land.
const SWEEP_DEFERRED_IDS: usize = 10_000;

/// Page/children shape for the backlink-panel probes:
/// `BACKLINK_PANEL_PAGES * (BACKLINK_PANEL_CHILDREN_PER_PAGE + 1) == FIXTURE_SIZE`.
const BACKLINK_PANEL_PAGES: usize = 1_000;
const BACKLINK_PANEL_CHILDREN_PER_PAGE: usize = 99;

/// The unlinked probe's target. Every third fixture child mentions
/// its title, so the match set overflows the FTS row cap.
const UNLINKED_PANEL_TARGET: &str = "01NTSTARGET000000000000001";
const UNLINKED_PANEL_TITLE: &str = "Notes";
const UNLINKED_PANEL_MENTION_STRIDE: usize = 3;

/// Mirrors the crate-private `agaric_store::backlink::FTS_ROW_CAP`. The
/// unlinked probe asserts its fixture fills it exactly.
const UNLINKED_FTS_ROW_CAP: usize = 10_000;

/// The linked probe's target: the first `LINKED_PANEL_PER_SOURCE_PAGE`
/// children of every `LINKED_PANEL_SOURCE_PAGE_STRIDE`-th page link to it, read
/// one `LINKED_PANEL_GROUP_LIMIT`-group page at a time as the expanded panel does.
const LINKED_PANEL_TARGET: &str = "01BKTARGET0000000000000001";
const LINKED_PANEL_SOURCE_PAGE_STRIDE: usize = 10;
const LINKED_PANEL_PER_SOURCE_PAGE: usize = 50;
const LINKED_PANEL_GROUP_LIMIT: usize = 50;

// ---------------------------------------------------------------------------
// Accumulator type
// ---------------------------------------------------------------------------

/// Shared elapsed/iters counter, cloned into every `iter_custom` closure.
/// Cell + Rc rather than RefCell because Criterion calls the
/// `bench_function` closure multiple times (once per sample), and the
/// closure must move-capture its accumulator clone each call.
#[derive(Clone, Default)]
struct Acc {
    total: Rc<Cell<Duration>>,
    iters: Rc<Cell<u64>>,
}

impl Acc {
    fn new() -> Self {
        Self {
            total: Rc::new(Cell::new(Duration::ZERO)),
            iters: Rc::new(Cell::new(0)),
        }
    }
    fn record(&self, elapsed: Duration, iters: u64) {
        self.total.set(self.total.get() + elapsed);
        self.iters.set(self.iters.get() + iters);
    }
    fn total(&self) -> Duration {
        self.total.get()
    }
    fn iters(&self) -> u64 {
        self.iters.get()
    }
}

// ---------------------------------------------------------------------------
// Fixture helpers — mirror `commands_bench.rs::seed_blocks_bulk` and
// `commands_bench.rs::assign_all_to_test_space`. Duplicated rather than
// extracted to a shared module because Cargo's bench-target layout makes
// cross-bench module sharing painful (each `[[bench]]` is its own crate
// root) and the helpers are small. Keep these in sync with the
// `commands_bench.rs`/`agenda_bench.rs`/`graph_bench.rs`/`export_bench.rs`
// / `backlink_query_bench.rs` copies if either side changes.
// ---------------------------------------------------------------------------

async fn fresh_pool(dir: &TempDir, name: &str) -> SqlitePool {
    let db_path = dir.path().join(format!("{name}.db"));
    init_pool(&db_path).await.unwrap()
}

/// Bulk-seed `n` blocks directly via SQL in a single transaction.
/// Populates both `blocks` and `op_log` tables for realistic DB state.
async fn seed_blocks_bulk(pool: &SqlitePool, n: usize) -> Vec<String> {
    let mut ids = Vec::with_capacity(n);
    let mut tx = pool.begin().await.unwrap();
    for i in 0..n {
        let id = format!("SEED{i:020}");
        let content = format!("Seeded block {i} with some placeholder content.");
        let ts = SLO_BASE_TS_MS + i as i64;
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, position) \
             VALUES (?, 'content', ?, ?)",
        )
        .bind(&id)
        .bind(&content)
        .bind(i as i64 + 1)
        .execute(&mut *tx)
        .await
        .unwrap();

        sqlx::query(
            "INSERT INTO op_log (device_id, seq, hash, op_type, payload, created_at) \
             VALUES ('dev-bench', ?, 'fakehash', 'create_block', ?, ?)",
        )
        .bind(i as i64 + 1)
        .bind(format!(
            r#"{{"block_id":"{id}","block_type":"content","content":"{content}"}}"#,
        ))
        .bind(ts)
        .execute(&mut *tx)
        .await
        .unwrap();

        ids.push(id);
    }
    tx.commit().await.unwrap();
    ids
}

/// Assign every seeded block to `SLO_SPACE_ID` so space-scoped commands
/// see a non-empty result set.
async fn assign_all_to_slo_space(pool: &SqlitePool) {
    // A 'page' block must have `page_id = id` (migration 0073's
    // `page_id_self_for_pages` CHECK); omitting it makes INSERT OR IGNORE
    // silently drop the row, leaving SLO_SPACE_ID absent and the space_id FK
    // below unsatisfiable.
    sqlx::query(
        "INSERT OR IGNORE INTO blocks (id, block_type, content, parent_id, position, page_id) \
         VALUES (?, 'page', 'SloSpace', NULL, NULL, ?)",
    )
    .bind(SLO_SPACE_ID)
    .bind(SLO_SPACE_ID)
    .execute(pool)
    .await
    .unwrap();
    // Register the page in the `spaces` registry (migration 0089):
    // `blocks.space_id` now REFERENCES spaces(id), so the space owner must
    // exist there before any block can point its space_id at it.
    sqlx::query("INSERT OR IGNORE INTO spaces (id) VALUES (?)")
        .bind(SLO_SPACE_ID)
        .execute(pool)
        .await
        .unwrap();
    // Space membership is the first-class `blocks.space_id` column (#533,
    // migration 0086); the canonical filter is `b.space_id = ?` and `space`
    // is a reserved key that the 0088 CHECK forbids in `block_properties`.
    // Assign every block (except the space-owner page itself) to the space.
    sqlx::query("UPDATE blocks SET space_id = ? WHERE id <> ?")
        .bind(SLO_SPACE_ID)
        .bind(SLO_SPACE_ID)
        .execute(pool)
        .await
        .unwrap();
}

/// First day of the `seed_agenda_blocks` window. `NaiveDate::from_ymd_opt` is
/// not `const`, so the date itself cannot be a constant; the y/m/d triple is.
fn agenda_seed_base_date() -> chrono::NaiveDate {
    let (y, m, d) = AGENDA_SEED_BASE_YMD;
    chrono::NaiveDate::from_ymd_opt(y, m, d).unwrap()
}

/// Seed `n` agenda_cache entries spread round-robin across an
/// `AGENDA_SEED_WINDOW_DAYS`-day window from `AGENDA_SEED_BASE_YMD`. Mirrors
/// `agenda_bench.rs::seed_agenda_blocks` (which keeps the literals inline; the
/// constants here exist so the SLO probe can derive its expectation — see
/// `bench_count_agenda_batch_by_source`).
async fn seed_agenda_blocks(pool: &SqlitePool, n: usize) {
    let base_date = agenda_seed_base_date();
    let mut tx = pool.begin().await.unwrap();
    for i in 0..n {
        let id = format!("AGD{i:021}");
        let date = base_date + chrono::Duration::days((i % AGENDA_SEED_WINDOW_DAYS) as i64);
        let date_str = date.format("%Y-%m-%d").to_string();
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, position, due_date) \
             VALUES (?, 'content', ?, ?, ?)",
        )
        .bind(&id)
        .bind(format!("Task {i}"))
        .bind(i as i64 + 1)
        .bind(&date_str)
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO agenda_cache (date, block_id, source) VALUES (?, ?, 'property:due_date')",
        )
        .bind(&date_str)
        .bind(&id)
        .execute(&mut *tx)
        .await
        .unwrap();
    }
    tx.commit().await.unwrap();
}

/// Seed `n` repeating-task blocks. Mirrors
/// `agenda_bench.rs::seed_repeating_blocks`.
async fn seed_repeating_blocks(pool: &SqlitePool, n: usize) {
    // Anchor base dates in the PAST so the projected-agenda cache rebuild
    // actually materializes occurrences inside the near-term query window the
    // bench measures — the warm-cache index-scan path.
    //
    // This seeder previously spread base dates over the next 30 days,
    // which materialized NOTHING inside the measured `[today, today+6]` window
    // and so measured the exact opposite of what the bench documents.
    // `project_block_into` projects the occurrences AFTER the base date (the
    // base occurrence itself is the block's own `due_date`, served by
    // `agenda_cache`, not by the projection), so a weekly rule based at
    // `today + k` first projects at `today + k + 7` — past the end of a 7-day
    // window for every k ≥ 0. The fixture reported 9.1M cache rows and 0 of
    // them in range, so every iteration hit the empty-cache fallback and
    // measured the O(vault) on-the-fly projector (217 ms at 100K locally)
    // instead of the cache read.
    //
    // Basing at `today - (i % 30 + 1)` puts each block's first projected
    // occurrence inside `[today, today+6]` and spreads the 30 offsets evenly
    // over the 7 days of the window, which is what a real vault of
    // long-running weekly tasks looks like.
    let base_date = chrono::Local::now().date_naive();
    let mut tx = pool.begin().await.unwrap();
    for i in 0..n {
        let id = format!("RPT{i:021}");
        let date = base_date - chrono::Duration::days((i % 30) as i64 + 1);
        let date_str = date.format("%Y-%m-%d").to_string();
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, position, due_date, todo_state) \
             VALUES (?, 'content', ?, ?, ?, 'TODO')",
        )
        .bind(&id)
        .bind(format!("Repeating task {i}"))
        .bind(i as i64 + 1)
        .bind(&date_str)
        .execute(&mut *tx)
        .await
        .unwrap();
        // `weekly` is a parseable base-anchored rule that projects forward, so
        // every seeded block contributes rows to the cache.
        sqlx::query(
            "INSERT INTO block_properties (block_id, key, value_text) \
             VALUES (?, 'repeat', 'weekly')",
        )
        .bind(&id)
        .execute(&mut *tx)
        .await
        .unwrap();
    }
    tx.commit().await.unwrap();
}

/// Seed `n` pages + child content + ~3 cross-page links per source.
/// Mirrors `graph_bench.rs::seed_pages_with_links`.
async fn seed_pages_with_links(pool: &SqlitePool, n: usize) {
    let mut tx = pool.begin().await.unwrap();
    for i in 0..n {
        let page_id = format!("PG{i:022}");
        let child_id = format!("CH{i:022}");
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, position, page_id) \
             VALUES (?, 'page', ?, ?, ?)",
        )
        .bind(&page_id)
        .bind(format!("Page {i}"))
        .bind(i as i64 + 1)
        .bind(&page_id)
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'content', ?, ?, 1)",
        )
        .bind(&child_id)
        .bind(format!("Content of page {i}"))
        .bind(&page_id)
        .execute(&mut *tx)
        .await
        .unwrap();
    }
    for i in 0..n {
        let child_id = format!("CH{i:022}");
        for offset in 1..=3 {
            let target_idx = (i + offset) % n;
            if target_idx == i {
                continue;
            }
            let target_page_id = format!("PG{target_idx:022}");
            sqlx::query("INSERT OR IGNORE INTO block_links (source_id, target_id) VALUES (?, ?)")
                .bind(&child_id)
                .bind(&target_page_id)
                .execute(&mut *tx)
                .await
                .unwrap();
        }
    }
    tx.commit().await.unwrap();
}

/// Seed an export-target page with `n` child blocks of varying length.
/// Mirrors `export_bench.rs::seed_page_with_children`. Returns the child ids
/// in position order.
async fn seed_export_page(pool: &SqlitePool, page_id: &str, n: usize) -> Vec<String> {
    let mut ids = Vec::with_capacity(n);
    let mut tx = pool.begin().await.unwrap();
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, position, page_id) \
         VALUES (?, 'page', 'SLO Export Page', 1, ?)",
    )
    .bind(page_id)
    .bind(page_id)
    .execute(&mut *tx)
    .await
    .unwrap();
    for i in 0..n {
        let id = format!("EX{i:022}");
        let content = if i % 2 == 0 {
            format!("Short content block {i}.")
        } else {
            format!(
                "Longer content block {i}: Lorem ipsum dolor sit amet, \
                 consectetur adipiscing elit. Sed do eiusmod tempor incididunt \
                 ut labore et dolore magna aliqua."
            )
        };
        // Export discovers the full subtree through the denormalized page_id
        // column; parent_id alone makes this fixture export zero children.
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id) \
             VALUES (?, 'content', ?, ?, ?, ?)",
        )
        .bind(&id)
        .bind(&content)
        .bind(page_id)
        .bind(i as i64 + 1)
        .bind(page_id)
        .execute(&mut *tx)
        .await
        .unwrap();
        ids.push(id);
    }
    tx.commit().await.unwrap();
    ids
}

/// Seed a production-realistic 100K shape for `batch_resolve`:
/// `PAGE_COUNT` pages (each `page_id = id`) and `n` content blocks
/// distributed round-robin across those pages with `page_id` set to
/// their owning page's id. Every seeded block carries the first-class
/// `blocks.space_id = SLO_SPACE_ID` column (migration 0086) so the
/// canonical `b.space_id = ?` filter matches it.
///
/// ## Why this seeder exists separately from `seed_blocks_bulk`
///
/// The space filter is `(?N IS NULL OR b.space_id = ?N)`: space membership is the `blocks.space_id`
/// column, not a `block_properties` row (`space` is a reserved key the
/// migration-0088 CHECK forbids there). A block only passes the filter if
/// its own `space_id` is set, so this seeder assigns it on every page and
/// content block; `batch_resolve` then measures real interactive-resolve
/// cost over a populated space rather than an empty result set.
///
/// Other benches in this file (`bench_list_blocks`, `bench_get_block`,
/// etc.) use `seed_blocks_bulk` + `assign_all_to_slo_space` (which now
/// sets `space_id` via UPDATE) because they either don't space-filter
/// (`get_block`) or paginate with `LIMIT 50` (`list_blocks`).
async fn seed_resolve_fixture(pool: &SqlitePool, n: usize) -> Vec<String> {
    // Density chosen to match the real-world shape: ~1 page per 100
    // content blocks gives 1000 pages at 100K total — close to the
    // Upper end of what telemetry sees in active vaults. Keep
    // PAGE_COUNT < FIXTURE_SIZE so the round-robin distribution
    // produces ≥1 block per page.
    const PAGE_COUNT: usize = 1_000;
    let blocks_per_page = n.div_ceil(PAGE_COUNT);

    let mut tx = pool.begin().await.unwrap();

    // The space-owner page + its `spaces` registry row (mirrors
    // `assign_all_to_slo_space`). `blocks.space_id` REFERENCES spaces(id)
    // (migration 0089), so the owner must exist in `spaces` before the
    // pages/content below point their space_id at it.
    sqlx::query(
        "INSERT OR IGNORE INTO blocks (id, block_type, content, parent_id, position, page_id) \
         VALUES (?, 'page', 'SloSpace', NULL, NULL, ?)",
    )
    .bind(SLO_SPACE_ID)
    .bind(SLO_SPACE_ID)
    .execute(&mut *tx)
    .await
    .unwrap();
    sqlx::query("INSERT OR IGNORE INTO spaces (id) VALUES (?)")
        .bind(SLO_SPACE_ID)
        .execute(&mut *tx)
        .await
        .unwrap();

    // Seed PAGE_COUNT pages. `page_id = id` matches the invariant
    // migration 0066 backfilled (every page-create path now sets this).
    let mut page_ids: Vec<String> = Vec::with_capacity(PAGE_COUNT);
    for p in 0..PAGE_COUNT {
        let page_id = format!("SLPG{p:020}");
        // Space membership is the first-class `blocks.space_id` column (#533,
        // migration 0086) — the canonical filter is `b.space_id = ?`; `space`
        // is a reserved key the 0088 CHECK forbids in `block_properties`.
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id, space_id) \
             VALUES (?, 'page', ?, NULL, ?, ?, ?)",
        )
        .bind(&page_id)
        .bind(format!("Resolve fixture page {p}"))
        .bind(p as i64 + 1)
        .bind(&page_id)
        .bind(SLO_SPACE_ID)
        .execute(&mut *tx)
        .await
        .unwrap();
        page_ids.push(page_id);
    }

    // Seed n content blocks distributed across the pages.
    let mut ids = Vec::with_capacity(n);
    for i in 0..n {
        let id = format!("SEED{i:020}");
        let content = format!("Seeded block {i} with some placeholder content.");
        let ts = SLO_BASE_TS_MS + i as i64;
        let owning_page = &page_ids[i % PAGE_COUNT];
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id, space_id) \
             VALUES (?, 'content', ?, ?, ?, ?, ?)",
        )
        .bind(&id)
        .bind(&content)
        .bind(owning_page)
        .bind(i as i64 + 1)
        .bind(owning_page)
        .bind(SLO_SPACE_ID)
        .execute(&mut *tx)
        .await
        .unwrap();

        sqlx::query(
            "INSERT INTO op_log (device_id, seq, hash, op_type, payload, created_at) \
             VALUES ('dev-bench', ?, 'fakehash', 'create_block', ?, ?)",
        )
        .bind(i as i64 + 1)
        .bind(format!(
            r#"{{"block_id":"{id}","block_type":"content","parent_id":"{owning_page}","content":"{content}"}}"#,
        ))
        .bind(ts)
        .execute(&mut *tx)
        .await
        .unwrap();

        ids.push(id);
    }
    tx.commit().await.unwrap();
    // `blocks_per_page` is computed for symmetry / debugging only; the
    // round-robin loop above does not need it. Silence the unused
    // binding without dragging an `#[allow]` attribute through the
    // helper.
    let _ = blocks_per_page;
    ids
}

/// Seed `n` source content blocks linking round-robin to 10 target pages.
/// Mirrors `backlink_query_bench.rs::seed_backlinks_for_batch`.
async fn seed_backlinks_for_batch(pool: &SqlitePool, n: usize) {
    let mut tx = pool.begin().await.unwrap();
    for p in 0..10 {
        let page_id = format!("BLP{p:021}");
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, page_id) VALUES (?, 'page', ?, ?)",
        )
        .bind(&page_id)
        .bind(format!("Page {p}"))
        .bind(&page_id)
        .execute(&mut *tx)
        .await
        .unwrap();
    }
    for i in 0..n {
        let src_id = format!("BLS{i:021}");
        let target_page = format!("BLP{:021}", i % 10);
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id) \
             VALUES (?, 'content', ?, ?)",
        )
        .bind(&src_id)
        .bind(format!("Source block {i}"))
        .bind(&target_page)
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query("INSERT INTO block_links (source_id, target_id) VALUES (?, ?)")
            .bind(&src_id)
            .bind(&target_page)
            .execute(&mut *tx)
            .await
            .unwrap();
    }
    tx.commit().await.unwrap();
}

/// #2508 scope item 1 — attach `TAGS_CACHE_TAG_COUNT` tag blocks to the given
/// (already-seeded) content block ids, split across BOTH `block_tags`
/// (explicit tagging) and `block_tag_refs` (inline `#[ULID]` refs) so
/// `DESIRED_TAGS_SQL`'s `UNION` in `bench_tags_cache_direct_query` scans real
/// rows from both source tables, not just one. Even-indexed blocks get a
/// `block_tags` row, odd-indexed blocks get a `block_tag_refs` row; every tag
/// ends up with nonzero usage spread over many distinct blocks (round-robin
/// assignment), matching the "no cache row is a lonely zero-usage tag" shape
/// `DESIRED_TAGS_SQL`'s `LEFT JOIN … COALESCE` has to handle either way.
async fn seed_tags_with_usage(
    pool: &SqlitePool,
    block_ids: &[String],
    n_tags: usize,
) -> Vec<String> {
    let mut tx = pool.begin().await.unwrap();
    let mut tag_ids = Vec::with_capacity(n_tags);
    for i in 0..n_tags {
        let tag_id = format!("SLOTAG{i:018}");
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, position) VALUES (?, 'tag', ?, ?)",
        )
        .bind(&tag_id)
        .bind(format!("tag{i}"))
        .bind(i as i64 + 1)
        .execute(&mut *tx)
        .await
        .unwrap();
        tag_ids.push(tag_id);
    }
    for (i, block_id) in block_ids.iter().enumerate() {
        let tag_id = &tag_ids[i % n_tags];
        if i % 2 == 0 {
            sqlx::query("INSERT INTO block_tags (block_id, tag_id) VALUES (?, ?)")
                .bind(block_id)
                .bind(tag_id)
                .execute(&mut *tx)
                .await
                .unwrap();
        } else {
            sqlx::query("INSERT INTO block_tag_refs (source_id, tag_id) VALUES (?, ?)")
                .bind(block_id)
                .bind(tag_id)
                .execute(&mut *tx)
                .await
                .unwrap();
        }
    }
    tx.commit().await.unwrap();
    tag_ids
}

/// #2508 scope item 1 — fixture for `bench_pages_cache_counts_direct_query`.
/// Seeds `n_pages` page blocks, each with `children_per_page` child blocks
/// whose `page_id` points back at the owning page (the column the
/// `child_block_count` subselect in
/// `agaric_engine::apply::pages_cache::recompute_pages_cache_counts_for_pages` filters on — plain
/// `seed_pages_with_links`-style children don't set `page_id`, which would
/// make that subselect scan zero rows). Every page's first child also links
/// to 3 OTHER pages' own block ids (round-robin), so `inbound_link_count`
/// sees real cross-page `block_links` rows with a live, non-NULL,
/// different-page `src.page_id` — the exact shape that subselect's `WHERE
/// src.page_id != pages_cache.page_id` filter is selecting for. Returns the
/// page ids in seed order.
async fn seed_pages_cache_fixture(
    pool: &SqlitePool,
    n_pages: usize,
    children_per_page: usize,
) -> Vec<String> {
    let mut tx = pool.begin().await.unwrap();
    let mut page_ids = Vec::with_capacity(n_pages);
    let mut first_child_of = Vec::with_capacity(n_pages);
    let mut child_counter: usize = 0;
    for i in 0..n_pages {
        let page_id = format!("SLOPGC{i:018}");
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, position, page_id) \
             VALUES (?, 'page', ?, ?, ?)",
        )
        .bind(&page_id)
        .bind(format!("Page {i}"))
        .bind(i as i64 + 1)
        .bind(&page_id)
        .execute(&mut *tx)
        .await
        .unwrap();

        let mut first_child: Option<String> = None;
        for c in 0..children_per_page {
            let child_id = format!("SLOCHC{child_counter:018}");
            child_counter += 1;
            sqlx::query(
                "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id) \
                 VALUES (?, 'content', ?, ?, ?, ?)",
            )
            .bind(&child_id)
            .bind(format!("Child {c} of page {i}"))
            .bind(&page_id)
            .bind(c as i64 + 1)
            .bind(&page_id)
            .execute(&mut *tx)
            .await
            .unwrap();
            if first_child.is_none() {
                first_child = Some(child_id);
            }
        }
        first_child_of.push(first_child);
        page_ids.push(page_id);
    }
    for (i, first_child) in first_child_of.iter().enumerate() {
        let Some(source_child) = first_child else {
            continue;
        };
        for offset in 1..=3 {
            let target_idx = (i + offset) % n_pages;
            if target_idx == i {
                continue;
            }
            sqlx::query("INSERT OR IGNORE INTO block_links (source_id, target_id) VALUES (?, ?)")
                .bind(source_child)
                .bind(&page_ids[target_idx])
                .execute(&mut *tx)
                .await
                .unwrap();
        }
    }
    tx.commit().await.unwrap();
    page_ids
}

/// Fixture for the whole-space `MostLinked` sort probes. Reuses
/// `seed_pages_cache_fixture` (10K pages x 9 children + cross-page links),
/// assigns every block to `SLO_SPACE_ID` so the production `pc.space_id = ?1`
/// filter selects the whole set, and populates `pages_cache` for the
/// cache-backed probe. The `pages_cache` counts are computed with the exact
/// subqueries the columns denormalize (`recompute_pages_cache_counts_of` /
/// migration 0069), so the materialised sort key equals what production would
/// store — the `_LIVE` probe recomputes the same values on the fly. The
/// space-owner page (`SLO_SPACE_ID`, `space_id IS NULL`) is excluded from both
/// the cache fill and the queries, so it never pollutes the sorted set.
/// Returns the space's page ids in seed (= id) order.
async fn seed_pages_mostlinked_fixture(pool: &SqlitePool) -> Vec<String> {
    let page_ids = seed_pages_cache_fixture(
        pool,
        PAGES_CACHE_FIXTURE_PAGES,
        PAGES_CACHE_CHILDREN_PER_PAGE,
    )
    .await;
    assign_all_to_slo_space(pool).await;
    sqlx::query(
        "INSERT INTO pages_cache \
             (page_id, title, title_sort_key, updated_at, inbound_link_count, child_block_count, \
              space_id) \
         SELECT p.id, p.content, lower(p.content), 0, \
             ( \
                 SELECT COUNT(DISTINCT bl.source_id) FROM block_links bl \
                     JOIN blocks descendant ON bl.target_id = descendant.id \
                     JOIN blocks src ON src.id = bl.source_id \
                     WHERE descendant.page_id = p.id \
                       AND descendant.deleted_at IS NULL \
                       AND src.deleted_at IS NULL \
                       AND src.page_id IS NOT NULL \
                       AND src.page_id != p.id \
             ), \
             ( \
                 SELECT COUNT(*) FROM blocks descendant \
                     WHERE descendant.page_id = p.id \
                       AND descendant.deleted_at IS NULL \
                       AND descendant.id != p.id \
             ), \
             p.space_id \
         FROM blocks p \
         WHERE p.block_type = 'page' AND p.deleted_at IS NULL AND p.space_id = ?",
    )
    .bind(SLO_SPACE_ID)
    .execute(pool)
    .await
    .unwrap();
    page_ids
}

/// The backlink panels' 100K shape: the panel's target page plus
/// `BACKLINK_PANEL_PAGES` pages of `BACKLINK_PANEL_CHILDREN_PER_PAGE` children,
/// all in `SLO_SPACE_ID`. Every block carries `page_id` (both panels group by
/// it and drop orphans) and an `fts_blocks` row (the unlinked panel's base set
/// is an FTS match). `child(page, child)` returns a child's content and
/// whether it links to the target.
async fn seed_backlink_panel_fixture(
    pool: &SqlitePool,
    target_id: &str,
    target_title: &str,
    child: &dyn Fn(usize, usize) -> (String, bool),
) {
    let mut tx = pool.begin().await.unwrap();
    insert_indexed_block(&mut tx, target_id, "page", target_title, None, 0, target_id).await;
    for p in 0..BACKLINK_PANEL_PAGES {
        let page_id = format!("01BP{p:022}");
        let title = format!("Page {p}");
        insert_indexed_block(&mut tx, &page_id, "page", &title, None, p + 1, &page_id).await;
        for c in 0..BACKLINK_PANEL_CHILDREN_PER_PAGE {
            let id = format!("01BC{:022}", p * BACKLINK_PANEL_CHILDREN_PER_PAGE + c);
            let (content, links_target) = child(p, c);
            let parent = Some(page_id.as_str());
            insert_indexed_block(&mut tx, &id, "content", &content, parent, c + 1, &page_id).await;
            if links_target {
                sqlx::query("INSERT INTO block_links (source_id, target_id) VALUES (?, ?)")
                    .bind(&id)
                    .bind(target_id)
                    .execute(&mut *tx)
                    .await
                    .unwrap();
            }
        }
    }
    tx.commit().await.unwrap();
    assign_all_to_slo_space(pool).await;
}

/// One `blocks` row plus the `fts_blocks` row the materializer would index
/// for it.
async fn insert_indexed_block(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    id: &str,
    block_type: &str,
    content: &str,
    parent_id: Option<&str>,
    position: usize,
    page_id: &str,
) {
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id) \
         VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(id)
    .bind(block_type)
    .bind(content)
    .bind(parent_id)
    .bind(position as i64)
    .bind(page_id)
    .execute(&mut **tx)
    .await
    .unwrap();
    sqlx::query("INSERT INTO fts_blocks (block_id, stripped) VALUES (?, ?)")
        .bind(id)
        .bind(content)
        .execute(&mut **tx)
        .await
        .unwrap();
}

/// The unlinked probe's fixture: every `UNLINKED_PANEL_MENTION_STRIDE`-th
/// child mentions `UNLINKED_PANEL_TITLE` without linking to it.
async fn seed_unlinked_panel_fixture(pool: &SqlitePool) {
    seed_backlink_panel_fixture(
        pool,
        UNLINKED_PANEL_TARGET,
        UNLINKED_PANEL_TITLE,
        &|_: usize, c: usize| {
            let content = if c.is_multiple_of(UNLINKED_PANEL_MENTION_STRIDE) {
                format!("Meeting {UNLINKED_PANEL_TITLE} item {c}")
            } else {
                format!("Seeded child {c} with placeholder content.")
            };
            (content, false)
        },
    )
    .await;
}

/// The linked probe's fixture: see `LINKED_PANEL_TARGET`.
async fn seed_linked_panel_fixture(pool: &SqlitePool) {
    seed_backlink_panel_fixture(
        pool,
        LINKED_PANEL_TARGET,
        "Linked Target",
        &|p: usize, c: usize| {
            if p.is_multiple_of(LINKED_PANEL_SOURCE_PAGE_STRIDE) && c < LINKED_PANEL_PER_SOURCE_PAGE
            {
                (
                    format!("See [[{LINKED_PANEL_TARGET}]] from child {c}"),
                    true,
                )
            } else {
                (format!("Seeded child {c} with placeholder content."), false)
            }
        },
    )
    .await;
}

/// Deterministic, monotonic `op_log.created_at` (epoch ms) from a seq counter.
/// INTEGER since migration 0079 — see `SLO_BASE_TS_MS`. Strictly increasing in
/// `seq` so the most-recent-N op selectors see a stable order.
fn slo_history_ts_for(seq: i64) -> i64 {
    SLO_BASE_TS_MS + seq
}

/// Seed a single page with exactly `total_ops` ops in its history.
/// Duplicated verbatim from `history_bench.rs::seed_single_page_history`
/// per the inline-helper convention this file already uses; keep the
/// two copies in sync if either side changes. Layout: seq=1 page create,
/// seq=2 child create, seq=3..=total_ops edit_block ops against that
/// child. Returns `(page_id, child_block_id, last_seq)`.
async fn seed_single_page_history(pool: &SqlitePool, total_ops: usize) -> (String, String, i64) {
    assert!(
        total_ops >= 52,
        "seed_single_page_history needs >=52 ops (2 creates + 50-op revert window)"
    );

    let page_id = format!("PAGE{:020}", 0);
    let block_id = format!("BLK{:020}", 0);
    let mut seq: i64 = 0;

    let mut tx = pool.begin().await.unwrap();

    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, position, page_id) \
         VALUES (?, 'page', 'Bench Page', 1, ?)",
    )
    .bind(&page_id)
    .bind(&page_id)
    .execute(&mut *tx)
    .await
    .unwrap();

    seq += 1;
    let page_create_json = format!(
        r#"{{"block_id":"{page_id}","block_type":"page","parent_id":null,"position":1,"content":"Bench Page"}}"#
    );
    // op_log.block_id (indexed, migration 0030) must be set: the revert path's
    // `find_prior_text` filters edit/create ops by this column, not by
    // json_extract(payload). Unset → NULL → "no prior text found".
    sqlx::query(
        "INSERT INTO op_log (device_id, seq, hash, op_type, payload, created_at, block_id) \
         VALUES (?, ?, 'fakehash', 'create_block', ?, ?, ?)",
    )
    .bind(HISTORY_BENCH_DEVICE)
    .bind(seq)
    .bind(&page_create_json)
    .bind(slo_history_ts_for(seq))
    .bind(&page_id)
    .execute(&mut *tx)
    .await
    .unwrap();

    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position) \
         VALUES (?, 'content', 'initial', ?, 1)",
    )
    .bind(&block_id)
    .bind(&page_id)
    .execute(&mut *tx)
    .await
    .unwrap();

    seq += 1;
    let child_create_json = format!(
        r#"{{"block_id":"{block_id}","block_type":"content","parent_id":"{page_id}","position":1,"content":"initial"}}"#
    );
    sqlx::query(
        "INSERT INTO op_log (device_id, seq, hash, op_type, payload, created_at, block_id) \
         VALUES (?, ?, 'fakehash', 'create_block', ?, ?, ?)",
    )
    .bind(HISTORY_BENCH_DEVICE)
    .bind(seq)
    .bind(&child_create_json)
    .bind(slo_history_ts_for(seq))
    .bind(&block_id)
    .execute(&mut *tx)
    .await
    .unwrap();

    let remaining = (total_ops as i64) - seq;
    for j in 0..remaining {
        seq += 1;
        let edit_json =
            format!(r#"{{"block_id":"{block_id}","to_text":"edit-{j}","prev_edit":null}}"#);
        sqlx::query(
            "INSERT INTO op_log (device_id, seq, hash, op_type, payload, created_at, block_id) \
             VALUES (?, ?, 'fakehash', 'edit_block', ?, ?, ?)",
        )
        .bind(HISTORY_BENCH_DEVICE)
        .bind(seq)
        .bind(&edit_json)
        .bind(slo_history_ts_for(seq))
        .bind(&block_id)
        .execute(&mut *tx)
        .await
        .unwrap();
    }

    if remaining > 0 {
        sqlx::query("UPDATE blocks SET content = ? WHERE id = ?")
            .bind(format!("edit-{}", remaining - 1))
            .bind(&block_id)
            .execute(&mut *tx)
            .await
            .unwrap();
    }

    tx.commit().await.unwrap();
    assert_eq!(seq, total_ops as i64);
    (page_id, block_id, seq)
}

// ---------------------------------------------------------------------------
// Assertion + gating helpers
// ---------------------------------------------------------------------------

/// `acc`'s mean in ms, or `None` for a probe that ran no iterations: a name
/// filter left it out, and the reporters run in the outer bench body, which
/// every run reaches.
fn mean_ms_if_selected(cmd: &str, acc: &Acc) -> Option<f64> {
    let iters = acc.iters();
    if iters == 0 {
        println!("interactive_slo: {cmd} not selected");
        return None;
    }
    Some((acc.total().as_secs_f64() * 1000.0) / iters as f64)
}

/// Compute mean ms from an `Acc` and panic with a grep-friendly message
/// if it exceeds the budget. The message format is stable; PR reviewers
/// and `grep interactive_slo:` consumers depend on it.
fn assert_under_budget(cmd: &str, acc: &Acc, budget_ms: f64) {
    let Some(mean_ms) = mean_ms_if_selected(cmd, acc) else {
        return;
    };
    assert!(
        mean_ms <= budget_ms,
        "interactive_slo: {cmd} = {mean_ms:.2} ms > budget {budget_ms} ms \
         (regression — see docs/architecture/operations.md § Product SLO)"
    );
    println!("interactive_slo: {cmd} = {mean_ms:.2} ms <= budget {budget_ms} ms (PASS)");
}

/// Skip-gate keyed on an env var. Returns `true` (skip) unless `env_var`
/// is set. The message names the exact variable so the log tells a reader
/// how to enable the bench.
fn gate_skipped(cmd: &str, env_var: &str) -> bool {
    if std::env::var(env_var).is_err() {
        println!(
            "interactive_slo: {cmd} SKIPPED (set {env_var}=1 to run; \
             aspirational budget — see docs/architecture/operations.md § Product SLO)"
        );
        true
    } else {
        false
    }
}

/// Skip-gate for the cache direct-query and #2585 MostLinked
/// cache/counterfactual probes that the `bench-slo` workflow measures via
/// `slo_include_problem`. Set `SLO_INCLUDE_PROBLEM=1` to run.
fn problem_skipped(cmd: &str) -> bool {
    gate_skipped(cmd, "SLO_INCLUDE_PROBLEM")
}

/// Problem-tier budget failures deferred to `problem_tier_verdict` so ONE
/// `slo_include_problem=true` dispatch measures EVERY probe before the bench
/// fails (previously the first over-budget probe panicked and the
/// remaining probes were never measured).
static PROBLEM_TIER_FAILURES: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

/// Like `assert_under_budget`, but records an over-budget result instead of
/// panicking, so later problem-tier probes still run. The over-budget line is
/// still printed immediately in the exact grep-stable
/// `interactive_slo: {cmd} = … > budget …` format log consumers depend on;
/// `problem_tier_verdict` fails the bench at the end if anything was recorded.
fn assert_under_budget_deferred(cmd: &str, acc: &Acc, budget_ms: f64) {
    let Some(mean_ms) = mean_ms_if_selected(cmd, acc) else {
        return;
    };
    if mean_ms <= budget_ms {
        println!("interactive_slo: {cmd} = {mean_ms:.2} ms <= budget {budget_ms} ms (PASS)");
    } else {
        let line = format!(
            "interactive_slo: {cmd} = {mean_ms:.2} ms > budget {budget_ms} ms (regression — see docs/architecture/operations.md § Product SLO)"
        );
        println!("{line}");
        PROBLEM_TIER_FAILURES.lock().unwrap().push(line);
    }
}

/// Print-only reporter for a probe with no budget: the counterfactual
/// (`_LIVE` MostLinked, expected to be slow) and the backlink-panel
/// probes (no budget until CI has measured them). It must never fail the
/// bench. Still emits the same grep-stable `interactive_slo: {cmd} = … ms`
/// prefix the nightly lane keys on, so the number is captured alongside the
/// budgeted probes.
fn report_measurement_only(cmd: &str, acc: &Acc) {
    let Some(mean_ms) = mean_ms_if_selected(cmd, acc) else {
        return;
    };
    println!("interactive_slo: {cmd} = {mean_ms:.2} ms (measurement only — no budget)");
}

/// Final member of the `slo_problem` group: fails the bench run iff any
/// deferred problem-tier probe exceeded its budget. Runs after every probe,
/// so a single dispatch yields the complete problem-tier dataset.
fn problem_tier_verdict(_c: &mut Criterion) {
    let failures = PROBLEM_TIER_FAILURES.lock().unwrap();
    assert!(
        failures.is_empty(),
        "interactive_slo: {n} problem-tier probe(s) over budget:\n{list}",
        n = failures.len(),
        list = failures.join("\n")
    );
}

/// Skip-gate for `revert_ops @ 100K`. This is a *permanently* known-over-budget
/// bench (~6× the 200 ms ceiling; see its doc) with no near-term promotion path,
/// so it must NOT ride the shared `SLO_INCLUDE_PROBLEM` flag — otherwise
/// enabling the cache/counterfactual probes would drag this bench in and
/// guarantee a red job (both a pool-saturation panic and the budget breach).
/// It gets its own dedicated `SLO_INCLUDE_REVERT` gate, which the scheduled
/// workflow never sets.
fn revert_gate_skipped(cmd: &str) -> bool {
    gate_skipped(cmd, "SLO_INCLUDE_REVERT")
}

// ===========================================================================
// Green tier — budgets enforced
// ===========================================================================

// Every default-enforced read probe in this section must observe one
// command result before the timed loop and assert the fixture's intended
// shape. Exact expectations are preferred; use only a nonempty/invariant
// check when the production response is intentionally variable. Mutators must
// keep the measured fixture unchanged and assert exact durable growth after
// `group.finish()` instead (`create_block` below is the model).

/// `get_block` — single-row lookup by id. Budget: 1 ms @ 100K.
fn bench_get_block(c: &mut Criterion) {
    const BUDGET_MS: f64 = 1.0;
    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "slo_get_block"));
    let ids = rt.block_on(seed_blocks_bulk(&pool, FIXTURE_SIZE));
    let target_id = ids[FIXTURE_SIZE / 2].clone();

    let observed = rt.block_on(get_block_inner(&pool, target_id.clone().into()));
    let observed = observed.unwrap();
    assert_eq!(
        observed.id.as_str(),
        target_id,
        "get_block @ 100K: untimed probe must return the requested fixture row (#3304)"
    );
    assert_eq!(
        observed.content.as_deref(),
        Some("Seeded block 50000 with some placeholder content."),
        "get_block @ 100K: untimed probe returned the wrong fixture payload (#3304)"
    );

    let mut group = c.benchmark_group("interactive_slo");
    group.sample_size(SAMPLE_SIZE);
    let acc = Acc::new();
    let acc_for_bench = acc.clone();

    group.bench_function("get_block_100k", move |b| {
        let acc = acc_for_bench.clone();
        let pool = pool.clone();
        let target_id = target_id.clone();
        b.to_async(&rt).iter_custom(move |iters| {
            let pool = pool.clone();
            let target_id = target_id.clone();
            let acc = acc.clone();
            async move {
                let start = Instant::now();
                for _ in 0..iters {
                    let _ = get_block_inner(&pool, target_id.clone().into())
                        .await
                        .unwrap();
                }
                let elapsed = start.elapsed();
                acc.record(elapsed, iters);
                elapsed
            }
        });
    });
    group.finish();

    assert_under_budget("get_block @ 100K", &acc, BUDGET_MS);
}

/// `get_properties` — all properties for one block. Budget: 1 ms @ 100K.
fn bench_get_properties(c: &mut Criterion) {
    const BUDGET_MS: f64 = 1.0;
    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "slo_get_props"));
    let ids = rt.block_on(seed_blocks_bulk(&pool, FIXTURE_SIZE));
    rt.block_on(async {
        // Free-form keys only: `priority` (and the other fixed props) are
        // column-backed on `blocks` and the 0088 CHECK forbids them here.
        for (k, v) in [("category", "high"), ("status", "active")] {
            sqlx::query(
                "INSERT INTO block_properties (block_id, key, value_text) VALUES (?, ?, ?)",
            )
            .bind(&ids[FIXTURE_SIZE / 2])
            .bind(k)
            .bind(v)
            .execute(&pool)
            .await
            .unwrap();
        }
    });
    let target_id = ids[FIXTURE_SIZE / 2].clone();

    let observed = rt
        .block_on(get_properties_inner(&pool, target_id.clone().into()))
        .unwrap();
    let mut observed_shape: Vec<(&str, Option<&str>)> = observed
        .iter()
        .map(|property| (property.key.as_str(), property.value_text.as_deref()))
        .collect();
    observed_shape.sort_unstable();
    assert_eq!(
        observed_shape,
        vec![("category", Some("high")), ("status", Some("active"))],
        "get_properties @ 100K: untimed probe must return exactly the two fixture properties (#3304)"
    );

    let mut group = c.benchmark_group("interactive_slo");
    group.sample_size(SAMPLE_SIZE);
    let acc = Acc::new();
    let acc_for_bench = acc.clone();

    group.bench_function("get_properties_100k", move |b| {
        let acc = acc_for_bench.clone();
        let pool = pool.clone();
        let target_id = target_id.clone();
        b.to_async(&rt).iter_custom(move |iters| {
            let pool = pool.clone();
            let target_id = target_id.clone();
            let acc = acc.clone();
            async move {
                let start = Instant::now();
                for _ in 0..iters {
                    let _ = get_properties_inner(&pool, target_id.clone().into())
                        .await
                        .unwrap();
                }
                let elapsed = start.elapsed();
                acc.record(elapsed, iters);
                elapsed
            }
        });
    });
    group.finish();

    assert_under_budget("get_properties @ 100K", &acc, BUDGET_MS);
}

/// `list_blocks` — first paginated page of 50 in a 100K DB. Budget: 30 ms.
fn bench_list_blocks(c: &mut Criterion) {
    const BUDGET_MS: f64 = 30.0;
    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "slo_list_blocks"));
    rt.block_on(seed_blocks_bulk(&pool, FIXTURE_SIZE));
    rt.block_on(assign_all_to_slo_space(&pool));

    let observed = rt
        .block_on(list_blocks_inner(
            &pool,
            None,
            None,
            None,
            None,
            None,
            None,
            None,
            None,
            None,
            Some(50),
            SLO_SPACE_ID.into(),
        ))
        .unwrap();
    assert_eq!(
        observed.items.len(),
        50,
        "list_blocks @ 100K: untimed probe must fill the requested first page (#3304)"
    );
    assert!(
        observed.next_cursor.is_some(),
        "list_blocks @ 100K: 100K-row fixture must advertise another page (#3304)"
    );

    let mut group = c.benchmark_group("interactive_slo");
    group.sample_size(SAMPLE_SIZE);
    let acc = Acc::new();
    let acc_for_bench = acc.clone();

    group.bench_function("list_blocks_100k", move |b| {
        let acc = acc_for_bench.clone();
        let pool = pool.clone();
        b.to_async(&rt).iter_custom(move |iters| {
            let pool = pool.clone();
            let acc = acc.clone();
            async move {
                let start = Instant::now();
                for _ in 0..iters {
                    let _ = list_blocks_inner(
                        &pool,
                        None,
                        None,
                        None,
                        None,
                        None,
                        None,
                        None,
                        None,
                        None,
                        Some(50),
                        SLO_SPACE_ID.into(),
                    )
                    .await
                    .unwrap();
                }
                let elapsed = start.elapsed();
                acc.record(elapsed, iters);
                elapsed
            }
        });
    });
    group.finish();

    assert_under_budget("list_blocks (paginated) @ 100K", &acc, BUDGET_MS);
}

/// `batch_resolve` — resolve 50 ids in a 100K DB. Budget: 1 ms.
///
/// Commit `4a4128fd` tightened the space filter
/// from `COALESCE(b.page_id, b.id) IN (...)` to `b.page_id IN (...)`,
/// matching the invariant migration 0066 backfilled. The fixture must
/// therefore set `page_id` to a non-NULL page that carries the `space`
/// property — `seed_resolve_fixture` produces this shape; the legacy
/// `seed_blocks_bulk` + `assign_all_to_slo_space` pair (still used by
/// other benches in this file) does not, and would silently make this
/// bench measure an empty-result path that runs ~12 ms because the
/// planner re-evaluates the unindexed `b.page_id IS NULL` filter for
/// every `json_each(?1)` row.
fn bench_batch_resolve(c: &mut Criterion) {
    const BUDGET_MS: f64 = 1.0;
    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "slo_batch_resolve"));
    let ids = rt.block_on(seed_resolve_fixture(&pool, FIXTURE_SIZE));

    // 50 ids spread across the seed range — same shape as a typical
    // chip-rehydration request.
    let request_ids: Vec<String> = ids
        .iter()
        .step_by(FIXTURE_SIZE / 50)
        .take(50)
        .cloned()
        .collect();
    let scope = SpaceScope::Active(SpaceId::from_trusted(SLO_SPACE_ID));

    let observed = rt
        .block_on(batch_resolve_inner(
            &pool,
            request_ids
                .clone()
                .into_iter()
                .map(Into::into)
                .collect::<Vec<_>>(),
            &scope,
        ))
        .unwrap();
    let mut observed_ids: Vec<String> = observed.into_iter().map(|row| row.id).collect();
    observed_ids.sort_unstable();
    let mut expected_ids = request_ids.clone();
    expected_ids.sort_unstable();
    assert_eq!(
        observed_ids, expected_ids,
        "batch_resolve @ 100K: untimed probe must resolve exactly all 50 requested ids (#3304)"
    );

    let mut group = c.benchmark_group("interactive_slo");
    group.sample_size(SAMPLE_SIZE);
    let acc = Acc::new();
    let acc_for_bench = acc.clone();

    group.bench_function("batch_resolve_100k", move |b| {
        let acc = acc_for_bench.clone();
        let pool = pool.clone();
        let request_ids = request_ids.clone();
        let scope = scope.clone();
        b.to_async(&rt).iter_custom(move |iters| {
            let pool = pool.clone();
            let request_ids = request_ids.clone();
            let scope = scope.clone();
            let acc = acc.clone();
            async move {
                let start = Instant::now();
                for _ in 0..iters {
                    let _ = batch_resolve_inner(
                        &pool,
                        request_ids
                            .clone()
                            .into_iter()
                            .map(Into::into)
                            .collect::<Vec<_>>(),
                        &scope,
                    )
                    .await
                    .unwrap();
                }
                let elapsed = start.elapsed();
                acc.record(elapsed, iters);
                elapsed
            }
        });
    });
    group.finish();

    assert_under_budget("batch_resolve @ 100K", &acc, BUDGET_MS);
}

/// `count_agenda_batch_by_source` — weekly badge counts over 100K agenda
/// rows, the query the journal calendar and `useBatchCounts` issue.
/// Budget: 40 ms.
fn bench_count_agenda_batch_by_source(c: &mut Criterion) {
    const BUDGET_MS: f64 = 40.0;
    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "slo_count_agenda"));
    rt.block_on(seed_agenda_blocks(&pool, FIXTURE_SIZE));
    rt.block_on(assign_all_to_slo_space(&pool));

    // The probed week starts at the seeding window's first day, so the date at
    // index `k` is exactly the day of seeding bucket `k` — the correspondence
    // the expectation below relies on.
    let dates: Vec<String> = (0..7)
        .map(|d| {
            let date = agenda_seed_base_date() + chrono::Duration::days(d);
            date.format("%Y-%m-%d").to_string()
        })
        .collect();

    let observed: std::collections::HashMap<String, usize> = rt
        .block_on(count_agenda_batch_by_source_inner(
            &pool,
            dates.clone(),
            &SpaceScope::Active(SpaceId::from_trusted(SLO_SPACE_ID)),
        ))
        .unwrap()
        .into_iter()
        .map(|(date, by_source)| (date, by_source.values().sum()))
        .collect();
    assert_eq!(
        observed.len(),
        dates.len(),
        "count_agenda_batch_by_source @ 100K: untimed probe must return every requested date (#3304)"
    );
    // Derive the per-date count from the seeding distribution rather than
    // hardcoding it. `seed_agenda_blocks` is round-robin over
    // `AGENDA_SEED_WINDOW_DAYS`, so bucket `k` holds `FIXTURE_SIZE /
    // AGENDA_SEED_WINDOW_DAYS` rows, plus one more while
    // `k < FIXTURE_SIZE % AGENDA_SEED_WINDOW_DAYS`. The
    // former flat `FIXTURE_SIZE.div_ceil(30)` was right only because
    // `100_000 % 30 == 10` happens to exceed the seven probed dates. Any
    // `FIXTURE_SIZE` whose remainder falls below `dates.len()` — 90_003, say,
    // with a remainder of 3 — would have made the expectation wrong for four of
    // the seven dates, with nothing on the page explaining why.
    assert!(
        dates.len() <= AGENDA_SEED_WINDOW_DAYS,
        "count_agenda_batch_by_source @ 100K: date index k maps to seeding bucket k only \
         while the probed window ({}) fits inside the {AGENDA_SEED_WINDOW_DAYS}-day \
         seeding window",
        dates.len()
    );
    for (bucket, date) in dates.iter().enumerate() {
        let expected_per_date = FIXTURE_SIZE / AGENDA_SEED_WINDOW_DAYS
            + usize::from(bucket < FIXTURE_SIZE % AGENDA_SEED_WINDOW_DAYS);
        assert_eq!(
            observed.get(date),
            Some(&expected_per_date),
            "count_agenda_batch_by_source @ 100K: wrong fixture count for {date} (#3304)"
        );
    }

    let mut group = c.benchmark_group("interactive_slo");
    group.sample_size(SAMPLE_SIZE);
    let acc = Acc::new();
    let acc_for_bench = acc.clone();

    group.bench_function("count_agenda_batch_by_source_100k", move |b| {
        let acc = acc_for_bench.clone();
        let pool = pool.clone();
        let dates = dates.clone();
        b.to_async(&rt).iter_custom(move |iters| {
            let pool = pool.clone();
            let dates = dates.clone();
            let acc = acc.clone();
            async move {
                let start = Instant::now();
                for _ in 0..iters {
                    let _ = count_agenda_batch_by_source_inner(
                        &pool,
                        dates.clone(),
                        &SpaceScope::Active(SpaceId::from_trusted(SLO_SPACE_ID)),
                    )
                    .await
                    .unwrap();
                }
                let elapsed = start.elapsed();
                acc.record(elapsed, iters);
                elapsed
            }
        });
    });
    group.finish();

    assert_under_budget("count_agenda_batch_by_source @ 100K", &acc, BUDGET_MS);
}

/// `count_backlinks_batch` — 10 target pages, 100K source blocks.
/// Budget: 160 ms.
fn bench_count_backlinks_batch(c: &mut Criterion) {
    const BUDGET_MS: f64 = 160.0;
    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "slo_backlinks_batch"));
    rt.block_on(seed_backlinks_for_batch(&pool, FIXTURE_SIZE));
    rt.block_on(assign_all_to_slo_space(&pool));

    let page_ids: Vec<String> = (0..10).map(|p| format!("BLP{p:021}")).collect();

    let observed = rt
        .block_on(count_backlinks_batch_inner(
            &pool,
            page_ids
                .clone()
                .into_iter()
                .map(Into::into)
                .collect::<Vec<agaric_core::ulid::PageId>>(),
            &SpaceScope::Active(SpaceId::from_trusted(SLO_SPACE_ID)),
        ))
        .unwrap();
    assert_eq!(
        observed.len(),
        page_ids.len(),
        "count_backlinks_batch @ 100K: untimed probe must return all 10 target pages (#3304)"
    );
    let expected_per_page = FIXTURE_SIZE / page_ids.len();
    for page_id in &page_ids {
        assert_eq!(
            observed.get(page_id),
            Some(&expected_per_page),
            "count_backlinks_batch @ 100K: wrong fixture count for {page_id} (#3304)"
        );
    }

    let mut group = c.benchmark_group("interactive_slo");
    group.sample_size(SAMPLE_SIZE);
    let acc = Acc::new();
    let acc_for_bench = acc.clone();

    group.bench_function("count_backlinks_batch_100k", move |b| {
        let acc = acc_for_bench.clone();
        let pool = pool.clone();
        let page_ids = page_ids.clone();
        b.to_async(&rt).iter_custom(move |iters| {
            let pool = pool.clone();
            let page_ids = page_ids.clone();
            let acc = acc.clone();
            async move {
                let start = Instant::now();
                for _ in 0..iters {
                    let _ = count_backlinks_batch_inner(
                        &pool,
                        page_ids
                            .clone()
                            .into_iter()
                            .map(Into::into)
                            .collect::<Vec<agaric_core::ulid::PageId>>(),
                        &SpaceScope::Active(SpaceId::from_trusted(SLO_SPACE_ID)),
                    )
                    .await
                    .unwrap();
                }
                let elapsed = start.elapsed();
                acc.record(elapsed, iters);
                elapsed
            }
        });
    });
    group.finish();

    assert_under_budget("count_backlinks_batch @ 100K", &acc, BUDGET_MS);
}

/// `export_page_markdown` — serialise a page with 2K children on top of
/// a 100K background DB. Budget: 30 ms; #3304 showed that the former 10 ms
/// baseline measured only the page heading because the fixture children had
/// no `page_id`. The scale parameter is *children of the exported page*.
///
/// 30 ms is evidenced by CI, not a developer box: the `bench-slo`
/// lane measured 21.39 ms on 2026-08-17 (run 31996097300, job 95287893266)
/// and 16.44 ms on 2026-08-24 (run 32691919690, job 97326992053), 1.40× and
/// 1.83× headroom. Rebaseline only from CI observations; a dev-box sample
/// says nothing about the runner the budget is enforced on.
fn bench_export_page_markdown(c: &mut Criterion) {
    const BUDGET_MS: f64 = 30.0;
    // Must be a valid ULID (Crockford base32, no I/L/O/U): export_page_markdown_inner
    // parses the page id as a ULID. "SLOEXPORT…" had invalid chars (L, O).
    const EXPORT_PAGE_ID: &str = "01SEXPRTPG0000000000000001";
    const CHILD_COUNT: usize = 2_000;

    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "slo_export"));
    rt.block_on(seed_blocks_bulk(&pool, FIXTURE_SIZE));
    rt.block_on(seed_export_page(&pool, EXPORT_PAGE_ID, CHILD_COUNT));

    let observed = rt
        .block_on(export_page_markdown_inner(&pool, EXPORT_PAGE_ID))
        .unwrap();
    // Read by the format's own reader, so a dialect change cannot break the
    // probe; the `# Title` heading reads as the first block, hence `+ 1`.
    let exported = agaric_engine::import::parse_markdown_file(&observed).blocks;
    assert_eq!(
        exported.first().map(|block| block.content.as_str()),
        Some("# SLO Export Page"),
        "export_page_markdown @ 100K: untimed probe must export the fixture page (#3304)"
    );
    assert_eq!(
        exported.len(),
        CHILD_COUNT + 1,
        "export_page_markdown @ 100K: untimed probe must serialize all 2K fixture children (#3304)"
    );

    let mut group = c.benchmark_group("interactive_slo");
    group.sample_size(SAMPLE_SIZE);
    let acc = Acc::new();
    let acc_for_bench = acc.clone();

    group.bench_function("export_page_markdown_2k_in_100k", move |b| {
        let acc = acc_for_bench.clone();
        let pool = pool.clone();
        b.to_async(&rt).iter_custom(move |iters| {
            let pool = pool.clone();
            let acc = acc.clone();
            async move {
                let start = Instant::now();
                for _ in 0..iters {
                    let _ = export_page_markdown_inner(&pool, EXPORT_PAGE_ID)
                        .await
                        .unwrap();
                }
                let elapsed = start.elapsed();
                acc.record(elapsed, iters);
                elapsed
            }
        });
    });
    group.finish();

    assert_under_budget("export_page_markdown (2K children) @ 100K", &acc, BUDGET_MS);
}

/// `load_page_subtree` — open a 500-block page on top of a 100K background
/// DB; runs on every page open. Budget: 20 ms, 2x the worst dev-box sample
/// (4.67-10.31 ms); provisional until a `bench-slo` run measures it.
fn bench_load_page_subtree(c: &mut Criterion) {
    const BUDGET_MS: f64 = 20.0;
    // Must be a valid ULID: load_page_subtree_inner parses the root id.
    const PAGE_ID: &str = "01SSVBTREEPG00000000000001";
    const CHILD_COUNT: usize = 500;

    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "slo_load_page_subtree"));
    rt.block_on(seed_blocks_bulk(&pool, FIXTURE_SIZE));
    let child_ids = rt.block_on(seed_export_page(&pool, PAGE_ID, CHILD_COUNT));
    rt.block_on(assign_all_to_slo_space(&pool));

    let observed = rt
        .block_on(load_page_subtree_inner(&pool, PAGE_ID, SLO_SPACE_ID))
        .unwrap();
    let observed_ids: Vec<&str> = observed.blocks.iter().map(|row| row.id.as_str()).collect();
    assert_eq!(
        observed_ids, child_ids,
        "load_page_subtree @ 100K: untimed probe must return exactly the 500 fixture children (#3304)"
    );

    let mut group = c.benchmark_group("interactive_slo");
    group.sample_size(SAMPLE_SIZE);
    let acc = Acc::new();
    let acc_for_bench = acc.clone();

    group.bench_function("load_page_subtree_500_in_100k", move |b| {
        let acc = acc_for_bench.clone();
        let pool = pool.clone();
        b.to_async(&rt).iter_custom(move |iters| {
            let pool = pool.clone();
            let acc = acc.clone();
            async move {
                let start = Instant::now();
                for _ in 0..iters {
                    let _ = load_page_subtree_inner(&pool, PAGE_ID, SLO_SPACE_ID)
                        .await
                        .unwrap();
                }
                let elapsed = start.elapsed();
                acc.record(elapsed, iters);
                elapsed
            }
        });
    });
    group.finish();

    assert_under_budget("load_page_subtree (500 blocks) @ 100K", &acc, BUDGET_MS);
}

/// Blocks under each `seed_journal_week` day page.
const JOURNAL_WEEK_CHILDREN_PER_DAY: usize = 20;

/// The ids `seed_journal_week` wrote, in day order.
struct JournalWeek {
    dates: Vec<String>,
    /// A window the size of the month grid `useCalendarPageDates` asks for.
    grid_start: String,
    grid_end: String,
    page_ids: Vec<String>,
    child_ids: Vec<Vec<String>>,
    /// The `((ref))` target in each day's first child: the uncached link the
    /// day's `useBlockLinkResolve` sends to `batch_resolve`.
    ref_ids: Vec<String>,
}

/// Seven consecutive journal pages from `agenda_seed_base_date()`, so each day
/// carries its `seed_agenda_blocks` bucket of agenda rows. Each day's first
/// child references that day's first agenda block and, from the second day on,
/// links the previous day's page, so the badge backlink count has rows to find.
/// Seed before `assign_all_to_slo_space`, which puts these blocks in the space.
async fn seed_journal_week(pool: &SqlitePool) -> JournalWeek {
    let base = agenda_seed_base_date();
    let ymd = |offset: i64| {
        (base + chrono::Duration::days(offset))
            .format("%Y-%m-%d")
            .to_string()
    };
    let dates: Vec<String> = (0..7).map(ymd).collect();
    let page_ids: Vec<String> = (0..7).map(|d| format!("01JWKPAGE{d:017}")).collect();
    let mut child_ids = Vec::with_capacity(page_ids.len());
    let mut ref_ids = Vec::with_capacity(page_ids.len());

    let mut tx = pool.begin().await.unwrap();
    for (d, (date, page_id)) in dates.iter().zip(&page_ids).enumerate() {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id) \
             VALUES (?, 'page', ?, NULL, ?, ?)",
        )
        .bind(page_id)
        .bind(date)
        .bind(d as i64 + 1)
        .bind(page_id)
        .execute(&mut *tx)
        .await
        .unwrap();

        let ref_id = format!("AGD{d:021}");
        let mut ids = Vec::with_capacity(JOURNAL_WEEK_CHILDREN_PER_DAY);
        for k in 0..JOURNAL_WEEK_CHILDREN_PER_DAY {
            let id = format!("01JWKCHD{d:02}{k:016}");
            let content = match (k, d.checked_sub(1)) {
                (0, Some(prev)) => format!("Follow up (({ref_id})) from [[{}]]", page_ids[prev]),
                (0, None) => format!("Follow up (({ref_id}))"),
                _ => format!("Journal note {k} for {date}"),
            };
            sqlx::query(
                "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id) \
                 VALUES (?, 'content', ?, ?, ?, ?)",
            )
            .bind(&id)
            .bind(&content)
            .bind(page_id)
            .bind(k as i64 + 1)
            .bind(page_id)
            .execute(&mut *tx)
            .await
            .unwrap();
            ids.push(id);
        }
        if let Some(prev) = d.checked_sub(1) {
            sqlx::query("INSERT INTO block_links (source_id, target_id) VALUES (?, ?)")
                .bind(&ids[0])
                .bind(&page_ids[prev])
                .execute(&mut *tx)
                .await
                .unwrap();
        }
        child_ids.push(ids);
        ref_ids.push(ref_id);
    }
    tx.commit().await.unwrap();

    JournalWeek {
        grid_start: dates[0].clone(),
        grid_end: ymd(41),
        dates,
        page_ids,
        child_ids,
        ref_ids,
    }
}

/// The results the shape probe checks; the timed loop drops them.
struct WeekOpenReads {
    journal_pages: Vec<BlockRow>,
    agenda_counts: std::collections::HashMap<String, std::collections::HashMap<String, usize>>,
    backlink_counts: std::collections::HashMap<String, usize>,
    subtrees: Vec<PageSubtree>,
    resolved: Vec<Vec<ResolvedBlock>>,
}

/// Every read the journal opens a week with: once per week, the month grid's
/// journal pages (`useCalendarPageDates`) and the badge counts
/// (`useBatchCounts`); per day, the mounted `BlockTree`'s subtree, its
/// windowed rows' properties and attachments, and its uncached link targets.
async fn open_journal_week(pool: &SqlitePool, week: &JournalWeek) -> WeekOpenReads {
    let scope = SpaceScope::Active(SpaceId::from_trusted(SLO_SPACE_ID));
    let journal_pages =
        list_journal_pages_in_range_inner(pool, &week.grid_start, &week.grid_end, SLO_SPACE_ID)
            .await
            .unwrap();
    let agenda_counts = count_agenda_batch_by_source_inner(pool, week.dates.clone(), &scope)
        .await
        .unwrap();
    let backlink_counts = count_backlinks_batch_inner(
        pool,
        week.page_ids.iter().cloned().map(Into::into).collect(),
        &scope,
    )
    .await
    .unwrap();
    let mut subtrees = Vec::with_capacity(week.page_ids.len());
    let mut resolved = Vec::with_capacity(week.page_ids.len());
    for (page_id, ref_id) in week.page_ids.iter().zip(&week.ref_ids) {
        let subtree = load_page_subtree_inner(pool, page_id, SLO_SPACE_ID)
            .await
            .unwrap();
        let row_ids: Vec<agaric_core::ulid::BlockId> =
            subtree.blocks.iter().map(|row| row.id.clone()).collect();
        get_batch_properties_inner(pool, row_ids.clone())
            .await
            .unwrap();
        list_attachments_batch_inner(pool, row_ids).await.unwrap();
        resolved.push(
            batch_resolve_inner(pool, vec![ref_id.clone().into()], &scope)
                .await
                .unwrap(),
        );
        subtrees.push(subtree);
    }
    WeekOpenReads {
        journal_pages,
        agenda_counts,
        backlink_counts,
        subtrees,
        resolved,
    }
}

/// Journal week open — every read `WeeklyView` issues for seven day pages
/// over the 100K agenda fixture. Budget: 200 ms. #5421: bundling these reads
/// into one IPC is warranted only if this misses its budget. The calls run
/// serially, a conservative upper bound: the frontend fires them concurrently
/// and lazy-mounts only the days near the viewport.
fn bench_journal_week_open(c: &mut Criterion) {
    const BUDGET_MS: f64 = 200.0;
    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "slo_journal_week"));
    rt.block_on(seed_agenda_blocks(&pool, FIXTURE_SIZE));
    let week = rt.block_on(seed_journal_week(&pool));
    rt.block_on(assign_all_to_slo_space(&pool));

    let observed = rt.block_on(open_journal_week(&pool, &week));
    let journal_page_ids: Vec<&str> = observed
        .journal_pages
        .iter()
        .map(|row| row.id.as_str())
        .collect();
    assert_eq!(
        journal_page_ids, week.page_ids,
        "journal week open @ 100K: the month grid must list exactly the seven fixture days (#3304)"
    );
    for (bucket, date) in week.dates.iter().enumerate() {
        let expected_per_date = FIXTURE_SIZE / AGENDA_SEED_WINDOW_DAYS
            + usize::from(bucket < FIXTURE_SIZE % AGENDA_SEED_WINDOW_DAYS);
        let observed_per_date: Option<usize> = observed
            .agenda_counts
            .get(date)
            .map(|by_source| by_source.values().sum());
        assert_eq!(
            observed_per_date,
            Some(expected_per_date),
            "journal week open @ 100K: wrong agenda badge count for {date} (#3304)"
        );
    }
    let expected_backlinks: std::collections::HashMap<String, usize> = week.page_ids
        [..week.page_ids.len() - 1]
        .iter()
        .map(|page_id| (page_id.clone(), 1))
        .collect();
    assert_eq!(
        observed.backlink_counts, expected_backlinks,
        "journal week open @ 100K: every day but the last must have one backlink (#3304)"
    );
    for ((subtree, child_ids), date) in observed
        .subtrees
        .iter()
        .zip(&week.child_ids)
        .zip(&week.dates)
    {
        let observed_ids: Vec<&str> = subtree.blocks.iter().map(|row| row.id.as_str()).collect();
        assert_eq!(
            observed_ids, *child_ids,
            "journal week open @ 100K: {date} must load exactly its fixture children (#3304)"
        );
    }
    for (rows, ref_id) in observed.resolved.iter().zip(&week.ref_ids) {
        let resolved_ids: Vec<&str> = rows.iter().map(|row| row.id.as_str()).collect();
        assert_eq!(
            resolved_ids,
            vec![ref_id.as_str()],
            "journal week open @ 100K: each day's link target must resolve (#3304)"
        );
    }

    let week = Rc::new(week);
    let mut group = c.benchmark_group("interactive_slo");
    group.sample_size(SAMPLE_SIZE);
    let acc = Acc::new();
    let acc_for_bench = acc.clone();

    group.bench_function("journal_week_open_7d_in_100k", move |b| {
        let acc = acc_for_bench.clone();
        let pool = pool.clone();
        let week = week.clone();
        b.to_async(&rt).iter_custom(move |iters| {
            let pool = pool.clone();
            let week = week.clone();
            let acc = acc.clone();
            async move {
                let start = Instant::now();
                for _ in 0..iters {
                    let _ = open_journal_week(&pool, &week).await;
                }
                let elapsed = start.elapsed();
                acc.record(elapsed, iters);
                elapsed
            }
        });
    });
    group.finish();

    assert_under_budget("journal week open (7 days) @ 100K", &acc, BUDGET_MS);
}

/// `PAGE_MODE_BLOCK_CAP` in `src/editor/page-mode/page-mode-fit.ts`: the
/// largest page page mode opens.
const PAGE_MODE_BLOCK_CAP: usize = 5_000;
/// Must be a valid ULID: `load_page_subtree_inner` parses the root id.
const PAGE_MODE_PAGE_ID: &str = "01PGMDPAGE0000000000000001";
const PAGE_MODE_PROPERTY_EVERY: usize = 5;
const PAGE_MODE_TASK_EVERY: usize = 10;
const PAGE_MODE_ATTACHMENT_EVERY: usize = 20;

/// The blocks of `seed_page_mode_page`'s page in position order, and the
/// block each one links.
struct PageModePage {
    blocks: Vec<agaric_core::ulid::BlockId>,
    targets: Vec<agaric_core::ulid::BlockId>,
}

/// The 100K vault plus a page of `n` blocks, all in [`SLO_SPACE_ID`]. Each
/// block links its own background block, so `resolveLinks` sends `n` ids (a
/// page whose blocks hold several links each sends more). Every
/// [`PAGE_MODE_PROPERTY_EVERY`]th block holds a property, every
/// [`PAGE_MODE_TASK_EVERY`]th is a `TODO`, and every
/// [`PAGE_MODE_ATTACHMENT_EVERY`]th has an attachment.
async fn seed_page_mode_page(pool: &SqlitePool, n: usize) -> PageModePage {
    let background = seed_blocks_bulk(pool, FIXTURE_SIZE).await;
    let blocks = seed_export_page(pool, PAGE_MODE_PAGE_ID, n).await;
    let targets: Vec<String> = background
        .into_iter()
        .step_by(FIXTURE_SIZE / n)
        .take(n)
        .collect();
    let mut tx = pool.begin().await.unwrap();
    for (i, (id, target)) in blocks.iter().zip(&targets).enumerate() {
        sqlx::query("UPDATE blocks SET content = content || ?, todo_state = ? WHERE id = ?")
            .bind(format!(" [[{target}]]"))
            .bind((i % PAGE_MODE_TASK_EVERY == 0).then_some("TODO"))
            .bind(id)
            .execute(&mut *tx)
            .await
            .unwrap();
        if i % PAGE_MODE_PROPERTY_EVERY == 0 {
            sqlx::query(
                "INSERT INTO block_properties (block_id, key, value_text) \
                 VALUES (?, 'slo_status', 'open')",
            )
            .bind(id)
            .execute(&mut *tx)
            .await
            .unwrap();
        }
        if i % PAGE_MODE_ATTACHMENT_EVERY == 0 {
            // Migration 0108's triggers refuse an `fs_path` outside `attachments/`.
            sqlx::query(
                "INSERT INTO attachments \
                 (id, block_id, mime_type, filename, size_bytes, fs_path, created_at) \
                 VALUES (?, ?, 'image/png', 'figure.png', 1024, ?, ?)",
            )
            .bind(format!("ATT{id}"))
            .bind(id)
            .bind(format!("attachments/ATT{id}.png"))
            .bind(SLO_BASE_TS_MS)
            .execute(&mut *tx)
            .await
            .unwrap();
        }
    }
    tx.commit().await.unwrap();
    assign_all_to_slo_space(pool).await;
    PageModePage {
        blocks: blocks.into_iter().map(Into::into).collect(),
        targets: targets.into_iter().map(Into::into).collect(),
    }
}

/// One batch read page mode makes of `page`, returning what its shape probe
/// counts: the rows `load_page_subtree` returns, the blocks or targets each
/// batch read answers for. Ids go in chunks of [`MAX_BATCH_BLOCK_IDS`], which
/// every batch command rejects past, so a page past it costs one call per chunk.
async fn page_mode_read(pool: &SqlitePool, read: PageModeRead, page: &PageModePage) -> usize {
    let scope = SpaceScope::Active(SpaceId::from_trusted(SLO_SPACE_ID));
    let mut answered = 0;
    match read {
        PageModeRead::Subtree => {
            let subtree = load_page_subtree_inner(pool, PAGE_MODE_PAGE_ID, SLO_SPACE_ID).await;
            answered = subtree.unwrap().blocks.len();
        }
        PageModeRead::Properties => {
            for chunk in page.blocks.chunks(MAX_BATCH_BLOCK_IDS) {
                answered += get_batch_properties_inner(pool, chunk.to_vec())
                    .await
                    .unwrap()
                    .len();
            }
        }
        PageModeRead::Attachments => {
            for chunk in page.blocks.chunks(MAX_BATCH_BLOCK_IDS) {
                answered += list_attachments_batch_inner(pool, chunk.to_vec())
                    .await
                    .unwrap()
                    .len();
            }
        }
        PageModeRead::Resolve => {
            for chunk in page.targets.chunks(MAX_BATCH_BLOCK_IDS) {
                answered += batch_resolve_inner(pool, chunk.to_vec(), &scope)
                    .await
                    .unwrap()
                    .len();
            }
        }
    }
    answered
}

#[derive(Clone, Copy)]
enum PageModeRead {
    Subtree,
    Properties,
    Attachments,
    Resolve,
}

/// The batch reads page mode makes of a page of `n` blocks in the 100K
/// vault, when it opens the page and again after each save (`bringIn`): the
/// store's `load` (`load_page_subtree`), `readPageFit` (`get_batch_properties`,
/// `list_attachments_batch`) and `resolveLinks` (`batch_resolve`). Measurement
/// only: no budget until `bench-slo` has measured them.
fn time_page_mode_reads(c: &mut Criterion, n: usize) {
    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, &format!("slo_page_mode_reads_{n}")));
    let page = rt.block_on(seed_page_mode_page(&pool, n));
    let reads = [
        ("load_page_subtree", PageModeRead::Subtree, n),
        (
            "get_batch_properties",
            PageModeRead::Properties,
            n.div_ceil(PAGE_MODE_PROPERTY_EVERY),
        ),
        (
            "list_attachments_batch",
            PageModeRead::Attachments,
            n.div_ceil(PAGE_MODE_ATTACHMENT_EVERY),
        ),
        ("batch_resolve", PageModeRead::Resolve, n),
    ];
    for (command, read, expected) in reads {
        assert_eq!(
            rt.block_on(page_mode_read(&pool, read, &page)),
            expected,
            "{command} @ {n}-block page: untimed probe must answer for every seeded block (#5691)"
        );
    }

    let (pool_ref, page_ref) = (&pool, &page);
    let accs = reads.map(|_| Acc::new());
    let mut group = c.benchmark_group("interactive_slo");
    group.sample_size(SAMPLE_SIZE);
    for ((command, read, _), acc) in reads.into_iter().zip(&accs) {
        group.bench_function(format!("{command}_{n}_page_in_100k"), |b| {
            b.to_async(&rt).iter_custom(|iters| async move {
                let start = Instant::now();
                for _ in 0..iters {
                    page_mode_read(pool_ref, read, page_ref).await;
                }
                let elapsed = start.elapsed();
                acc.record(elapsed, iters);
                elapsed
            });
        });
    }
    group.finish();

    for ((command, _, _), acc) in reads.into_iter().zip(&accs) {
        report_measurement_only(&format!("{command} @ {n}-block page"), acc);
    }
}

fn bench_page_mode_reads_at_cap(c: &mut Criterion) {
    time_page_mode_reads(c, PAGE_MODE_BLOCK_CAP);
}

/// Past the cap: how page-mode reads grow beyond it.
fn bench_page_mode_reads_at_twice_cap(c: &mut Criterion) {
    time_page_mode_reads(c, 2 * PAGE_MODE_BLOCK_CAP);
}

/// MCP `list_attachments` by `page_id`: the first page of the
/// attachments on a [`PAGE_MODE_BLOCK_CAP`]-block page in the 100K vault, at
/// the tool's cap. Measurement only: no budget until `bench-slo` has measured
/// it.
fn bench_list_page_attachments(c: &mut Criterion) {
    const CMD: &str = "list_page_attachments @ 5000-block page in 100K";
    const LIMIT: i64 = 100;
    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "slo_list_page_attachments"));
    rt.block_on(seed_page_mode_page(&pool, PAGE_MODE_BLOCK_CAP));
    let page_id = agaric_core::ulid::BlockId::from_trusted(PAGE_MODE_PAGE_ID);
    let observed = rt
        .block_on(list_page_attachments_inner(
            &pool,
            &page_id,
            None,
            Some(LIMIT),
        ))
        .unwrap();
    assert_eq!(
        observed.items.len(),
        PAGE_MODE_BLOCK_CAP
            .div_ceil(PAGE_MODE_ATTACHMENT_EVERY)
            .min(usize::try_from(LIMIT).unwrap()),
        "{CMD}: untimed probe must fill the first page"
    );

    let mut group = c.benchmark_group("interactive_slo");
    group.sample_size(SAMPLE_SIZE);
    let acc = Acc::new();
    let (pool_ref, page_ref, acc_ref) = (&pool, &page_id, &acc);
    group.bench_function("list_page_attachments_5000_page_in_100k", |b| {
        b.to_async(&rt).iter_custom(|iters| async move {
            let start = Instant::now();
            for _ in 0..iters {
                list_page_attachments_inner(pool_ref, page_ref, None, Some(LIMIT))
                    .await
                    .unwrap();
            }
            let elapsed = start.elapsed();
            acc_ref.record(elapsed, iters);
            elapsed
        });
    });
    group.finish();

    report_measurement_only(CMD, &acc);
}

/// `list_pages_with_metadata` — the pages view's first page over 10K pages /
/// 100K blocks; runs on every pages-view open, under the view's default
/// `alphabetical` sort. The fixture's titles are ASCII, so `lower()` is their
/// title sort key.
/// Budget: 10 ms, 2x the worst dev-box sample (4.67-4.92 ms); provisional
/// until a `bench-slo` run measures it.
fn bench_list_pages_with_metadata(c: &mut Criterion) {
    const BUDGET_MS: f64 = 10.0;
    const PAGE_SIZE: usize = 50;

    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "slo_list_pages_with_metadata"));
    let page_ids = rt.block_on(seed_pages_mostlinked_fixture(&pool));
    let filter = ListPagesWithMetadataFilter {
        sort: PageSort::Alphabetical,
        space_id: SLO_SPACE_ID.to_owned(),
        filters: vec![],
    };

    let observed = rt
        .block_on(list_pages_with_metadata_inner(
            &pool,
            filter.clone(),
            None,
            Some(PAGE_SIZE as i64),
        ))
        .unwrap();
    let observed_ids: Vec<&str> = observed.items.iter().map(|row| row.id.as_str()).collect();
    // The fixture titles page `i` `Page {i}`: key order is byte order of
    // `page {i}`, so `page 10` precedes `page 2`.
    let mut by_key: Vec<(String, &str)> = page_ids
        .iter()
        .enumerate()
        .map(|(i, id)| (format!("page {i}"), id.as_str()))
        .collect();
    by_key.sort_unstable();
    let expected_ids: Vec<&str> = by_key[..PAGE_SIZE].iter().map(|(_, id)| *id).collect();
    assert_eq!(
        observed_ids, expected_ids,
        "list_pages_with_metadata @ 100K: untimed probe must return the first 50 fixture pages in title-key order (#3304)"
    );
    assert_eq!(
        observed.total_count,
        Some(PAGES_CACHE_FIXTURE_PAGES as i64),
        "list_pages_with_metadata @ 100K: untimed probe must count every fixture page (#3304)"
    );

    let mut group = c.benchmark_group("interactive_slo");
    group.sample_size(SAMPLE_SIZE);
    let acc = Acc::new();
    let acc_for_bench = acc.clone();

    group.bench_function("list_pages_with_metadata_100k", move |b| {
        let acc = acc_for_bench.clone();
        let pool = pool.clone();
        let filter = filter.clone();
        b.to_async(&rt).iter_custom(move |iters| {
            let pool = pool.clone();
            let filter = filter.clone();
            let acc = acc.clone();
            async move {
                let start = Instant::now();
                for _ in 0..iters {
                    let _ = list_pages_with_metadata_inner(
                        &pool,
                        filter.clone(),
                        None,
                        Some(PAGE_SIZE as i64),
                    )
                    .await
                    .unwrap();
                }
                let elapsed = start.elapsed();
                acc.record(elapsed, iters);
                elapsed
            }
        });
    });
    group.finish();

    assert_under_budget(
        "list_pages_with_metadata (first page) @ 100K",
        &acc,
        BUDGET_MS,
    );
}

/// Free-form keys for the `filtered_blocks_query` probes: a reserved key would
/// route to a `blocks` column, and 0088's CHECK keeps it out of `block_properties`.
const FILTERED_RARE_KEY: &str = "slo_rare_key";
const FILTERED_RARE_KEY_BLOCKS: usize = 20;
const FILTERED_BROAD_KEY: &str = "slo_broad_key";
const FILTERED_PAGE_SIZE: usize = 50;

/// The 100K space fixture with `FILTERED_RARE_KEY` on 20 blocks spread across
/// the id range. Returns those 20 ids in id order.
async fn seed_filtered_blocks_fixture(pool: &SqlitePool) -> Vec<String> {
    let ids = seed_blocks_bulk(pool, FIXTURE_SIZE).await;
    assign_all_to_slo_space(pool).await;
    let keyed_ids: Vec<String> = ids
        .into_iter()
        .step_by(FIXTURE_SIZE / FILTERED_RARE_KEY_BLOCKS)
        .collect();
    for id in &keyed_ids {
        sqlx::query("INSERT INTO block_properties (block_id, key, value_text) VALUES (?, ?, 'v')")
            .bind(id)
            .bind(FILTERED_RARE_KEY)
            .execute(pool)
            .await
            .unwrap();
    }
    keyed_ids
}

fn key_presence_filter(key: &str) -> PropertyFilter {
    PropertyFilter {
        key: key.to_owned(),
        value_text: None,
        value_text_in: Vec::new(),
        value_date: None,
        value_date_range: None,
        operator: "eq".to_owned(),
    }
}

/// Time `filtered_blocks_query_inner` presence-filtering on `key`, first page.
fn time_filtered_blocks_query(
    c: &mut Criterion,
    rt: Runtime,
    pool: SqlitePool,
    scope: SpaceScope,
    bench_name: &str,
    key: &'static str,
) -> Acc {
    let mut group = c.benchmark_group("interactive_slo");
    group.sample_size(SAMPLE_SIZE);
    let acc = Acc::new();
    let acc_for_bench = acc.clone();

    group.bench_function(bench_name, move |b| {
        let acc = acc_for_bench.clone();
        let pool = pool.clone();
        let scope = scope.clone();
        b.to_async(&rt).iter_custom(move |iters| {
            let pool = pool.clone();
            let scope = scope.clone();
            let acc = acc.clone();
            async move {
                let start = Instant::now();
                for _ in 0..iters {
                    let _ = filtered_blocks_query_inner(
                        &pool,
                        vec![key_presence_filter(key)],
                        None,
                        None,
                        &scope,
                        None,
                        Some(FILTERED_PAGE_SIZE as i64),
                    )
                    .await
                    .unwrap();
                }
                let elapsed = start.elapsed();
                acc.record(elapsed, iters);
                elapsed
            }
        });
    });
    group.finish();
    acc
}

/// `filtered_blocks_query` — the agenda / query-block filter on a key present
/// on 20 of 100K blocks. Budget: 1 ms.
fn bench_filtered_blocks_query(c: &mut Criterion) {
    const BUDGET_MS: f64 = 1.0;

    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "slo_filtered_blocks_query"));
    let keyed_ids = rt.block_on(seed_filtered_blocks_fixture(&pool));
    let scope = SpaceScope::Active(SpaceId::from_trusted(SLO_SPACE_ID));

    let observed = rt
        .block_on(filtered_blocks_query_inner(
            &pool,
            vec![key_presence_filter(FILTERED_RARE_KEY)],
            None,
            None,
            &scope,
            None,
            Some(FILTERED_PAGE_SIZE as i64),
        ))
        .unwrap();
    let observed_ids: Vec<&str> = observed.items.iter().map(|row| row.id.as_str()).collect();
    assert_eq!(
        observed_ids, keyed_ids,
        "filtered_blocks_query @ 100K: untimed probe must return exactly the 20 keyed blocks in id order (#3304)"
    );
    assert!(
        !observed.has_more,
        "filtered_blocks_query @ 100K: 20 matches fit one page of 50 (#3304)"
    );

    let acc = time_filtered_blocks_query(
        c,
        rt,
        pool,
        scope,
        "filtered_blocks_query_rare_key_100k",
        FILTERED_RARE_KEY,
    );

    assert_under_budget(
        "filtered_blocks_query (key on 20 blocks) @ 100K",
        &acc,
        BUDGET_MS,
    );
}

const QUERY_PAGE_SIZE: i64 = 50;
/// One content block in this many is a TODO.
const QUERY_TODO_EVERY: usize = 4;

/// `run_advanced_query` with a filter and a sort no index serves together: the
/// first page of the space's TODO blocks by the title of the page they are on,
/// with its count. No budget until CI has measured it.
fn bench_advanced_query_sorted(c: &mut Criterion) {
    const CMD: &str = "run_advanced_query (filter, page-title sort) @ 100K";

    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "slo_advanced_query"));
    rt.block_on(seed_pages_mostlinked_fixture(&pool));
    rt.block_on(
        sqlx::query(
            "UPDATE blocks SET todo_state = 'TODO' \
             WHERE block_type = 'content' AND rowid % ?1 = 0",
        )
        .bind(QUERY_TODO_EVERY as i64)
        .execute(&pool),
    )
    .unwrap();
    let todos: i64 = rt
        .block_on(
            sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE todo_state = 'TODO'")
                .fetch_one(&pool),
        )
        .unwrap();
    let request = AdvancedQueryRequest {
        space_id: SLO_SPACE_ID.to_owned(),
        filter: FilterExpr::leaf(FilterPrimitive::State {
            values: vec!["TODO".to_owned()],
            is_null: false,
            exclude: false,
        }),
        sort: vec![SortKey {
            source: SortSource::Column {
                name: SortColumn::Title,
            },
            desc: false,
        }],
        cursor: None,
        limit: Some(QUERY_PAGE_SIZE),
        fulltext: None,
        group_by: None,
        aggregates: Vec::new(),
    };

    let observed = rt
        .block_on(compile_and_run(&pool, request.clone()))
        .unwrap();
    assert!(todos > 20_000, "{CMD}: the fixture has {todos} tasks");
    assert_eq!(observed.total_count, Some(todos), "{CMD}: the count");
    assert_eq!(
        observed.rows.len() as i64,
        QUERY_PAGE_SIZE,
        "{CMD}: the page"
    );
    // Ids run in another order than the titles, `Page 10` before `Page 2`.
    let by_title: Vec<String> = rt
        .block_on(
            sqlx::query_scalar(
                "SELECT id FROM blocks WHERE block_type = 'page' ORDER BY lower(content)",
            )
            .fetch_all(&pool),
        )
        .unwrap();
    let mut on: Vec<&str> = observed
        .rows
        .iter()
        .map(|row| row.block.page_id.as_ref().unwrap().as_str())
        .collect();
    on.dedup();
    assert!(
        on.len() > 2,
        "{CMD}: one page of rows covers {} pages",
        on.len()
    );
    assert_eq!(on, by_title[..on.len()], "{CMD}: the order");

    let mut group = c.benchmark_group("interactive_slo");
    group.sample_size(SAMPLE_SIZE);
    let acc = Acc::new();
    let acc_for_bench = acc.clone();
    group.bench_function("run_advanced_query_sorted_100k", move |b| {
        b.to_async(&rt).iter_custom(|iters| {
            let (pool, request, acc) = (pool.clone(), request.clone(), acc_for_bench.clone());
            async move {
                let start = Instant::now();
                for _ in 0..iters {
                    let _ = compile_and_run(&pool, request.clone()).await.unwrap();
                }
                let elapsed = start.elapsed();
                acc.record(elapsed, iters);
                elapsed
            }
        });
    });
    group.finish();

    report_measurement_only(CMD, &acc);
}

/// `list_pages_with_metadata` with `PathGlob "Notes/*"` — `PagesTreeSection`'s
/// descendant lookup on every page open (no sort, so `Alphabetical`; the
/// 100-row page limit), over 100K pages of which 20 sit under `Notes/`. The
/// first page also runs the COUNT. Budget: 5 ms.
fn bench_list_pages_with_metadata_namespace(c: &mut Criterion) {
    const BUDGET_MS: f64 = 5.0;
    const PAGE_SIZE: i64 = 100;
    const NAMESPACE_CHILDREN: usize = 20;

    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "slo_list_pages_with_metadata_namespace"));
    let page_ids = rt.block_on(seed_pages_cache_fixture(&pool, FIXTURE_SIZE, 0));
    rt.block_on(assign_all_to_slo_space(&pool));
    let stride = FIXTURE_SIZE / NAMESPACE_CHILDREN;
    let mut child_ids: Vec<String> = Vec::with_capacity(NAMESPACE_CHILDREN);
    for n in 0..NAMESPACE_CHILDREN {
        let id = &page_ids[n * stride];
        rt.block_on(
            sqlx::query("UPDATE blocks SET content = ? WHERE id = ?")
                .bind(format!("Notes/child {n}"))
                .bind(id)
                .execute(&pool),
        )
        .unwrap();
        child_ids.push(id.clone());
    }
    rt.block_on(
        sqlx::query(
            "INSERT INTO pages_cache \
                 (page_id, title, updated_at, inbound_link_count, child_block_count, space_id) \
             SELECT id, content, 0, 0, 0, space_id FROM blocks \
             WHERE block_type = 'page' AND space_id = ?",
        )
        .bind(SLO_SPACE_ID)
        .execute(&pool),
    )
    .unwrap();
    let filter = ListPagesWithMetadataFilter {
        sort: PageSort::Alphabetical,
        space_id: SLO_SPACE_ID.to_owned(),
        filters: vec![agaric_store::filters::FilterPrimitive::PathGlob {
            pattern: "Notes/*".to_owned(),
            exclude: false,
        }],
    };

    let observed = rt
        .block_on(list_pages_with_metadata_inner(
            &pool,
            filter.clone(),
            None,
            Some(PAGE_SIZE),
        ))
        .unwrap();
    let mut observed_ids: Vec<String> = observed
        .items
        .iter()
        .map(|row| row.id.as_str().to_owned())
        .collect();
    observed_ids.sort();
    assert_eq!(
        observed_ids, child_ids,
        "list_pages_with_metadata Notes/* @ 100K: untimed probe must return exactly the 20 Notes/ pages"
    );
    assert!(
        !observed.has_more,
        "list_pages_with_metadata Notes/* @ 100K: 20 rows fit one page"
    );
    assert_eq!(
        observed.total_count,
        Some(NAMESPACE_CHILDREN as i64),
        "list_pages_with_metadata Notes/* @ 100K: untimed probe must count the 20 Notes/ pages"
    );

    let mut group = c.benchmark_group("interactive_slo");
    group.sample_size(SAMPLE_SIZE);
    let acc = Acc::new();
    let acc_for_bench = acc.clone();

    group.bench_function("list_pages_with_metadata_namespace_100k", move |b| {
        let acc = acc_for_bench.clone();
        let pool = pool.clone();
        let filter = filter.clone();
        b.to_async(&rt).iter_custom(move |iters| {
            let pool = pool.clone();
            let filter = filter.clone();
            let acc = acc.clone();
            async move {
                let start = Instant::now();
                for _ in 0..iters {
                    let _ = list_pages_with_metadata_inner(
                        &pool,
                        filter.clone(),
                        None,
                        Some(PAGE_SIZE),
                    )
                    .await
                    .unwrap();
                }
                let elapsed = start.elapsed();
                acc.record(elapsed, iters);
                elapsed
            }
        });
    });
    group.finish();

    assert_under_budget(
        "list_pages_with_metadata (Notes/* namespace) @ 100K",
        &acc,
        BUDGET_MS,
    );
}

/// `create_block` — one new content block on top of a 100K DB. Budget: 10 ms.
fn bench_create_block(c: &mut Criterion) {
    const BUDGET_MS: f64 = 10.0;
    let rt = Rc::new(Runtime::new().unwrap());
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "slo_create_block"));
    let materializer = rt.block_on(async { Materializer::new(pool.clone()) });
    rt.block_on(seed_blocks_bulk(&pool, FIXTURE_SIZE));

    let mut group = c.benchmark_group("interactive_slo");
    group.sample_size(SAMPLE_SIZE);
    let acc = Acc::new();
    let acc_for_bench = acc.clone();

    {
        let pool_outer = pool.clone();
        let rt_for_bench = rt.clone();
        group.bench_function("create_block_100k", move |b| {
            let acc = acc_for_bench.clone();
            let pool = pool_outer.clone();
            let materializer_ref = &materializer;
            b.to_async(rt_for_bench.as_ref()).iter_custom(move |iters| {
                let pool = pool.clone();
                let acc = acc.clone();
                async move {
                    let start = Instant::now();
                    for _ in 0..iters {
                        let _ = create_block_inner(
                            &pool,
                            "dev-bench",
                            materializer_ref,
                            "content".into(),
                            "SLO bench block".into(),
                            None,
                            None,
                        )
                        .await
                        .unwrap();
                    }
                    let elapsed = start.elapsed();
                    acc.record(elapsed, iters);
                    elapsed
                }
            });
        });
    }
    group.finish();

    let created: i64 = rt.block_on(async {
        sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE content = 'SLO bench block'")
            .fetch_one(&pool)
            .await
            .unwrap()
    });
    assert_eq!(
        u64::try_from(created).unwrap(),
        acc.iters(),
        "create_block @ 100K: every represented timed call must persist exactly one block (#3304)"
    );
    let create_ops: i64 = rt.block_on(async {
        sqlx::query_scalar(
            "SELECT COUNT(*) FROM op_log \
             WHERE device_id = 'dev-bench' AND op_type = 'create_block'",
        )
        .fetch_one(&pool)
        .await
        .unwrap()
    });
    assert_eq!(
        u64::try_from(create_ops).unwrap(),
        u64::try_from(FIXTURE_SIZE).unwrap() + acc.iters(),
        "create_block @ 100K: every represented timed call must append exactly one op (#3304)"
    );

    assert_under_budget("create_block @ 100K", &acc, BUDGET_MS);
}

// ---------------------------------------------------------------------------
// Write-path probes: edit_block / set_property / move_block on one
// 2K-block page of a 100K-block vault
// ---------------------------------------------------------------------------

/// The page the write-path probes write to. It and its children carry
/// 26-character Crockford ULIDs, which every command path accepts.
const WRITE_PATH_PAGE_ID: &str = "01SWRTPATHPG00000000000001";

/// Children of [`WRITE_PATH_PAGE_ID`]: the 2K-block page #5423 names.
const WRITE_PATH_PAGE_CHILDREN: usize = 2_000;

/// Repeating tasks in the `set_property` probe's vault, so a `todo_state` write
/// that rebuilt the whole projected agenda instead of refreshing its own block
/// would show in the settled time.
const WRITE_PATH_REPEATING_BLOCKS: usize = 200;

/// The write-path probes' vault: the [`FIXTURE_SIZE`] background blocks,
/// each with one outbound `block_links` row (a vault that size carries about as
/// many link rows as blocks, and the link maintenance a write pays reads that
/// table), plus [`WRITE_PATH_PAGE_ID`] and its [`WRITE_PATH_PAGE_CHILDREN`]
/// children. Everything joins [`SLO_SPACE_ID`], `pages_cache` takes its rows and
/// counts from the production rebuilds, the search index is built by the
/// production rebuild, and the production `space` write
/// hydrates the page into its space's Loro engine, so the timed
/// commands take the engine path a real vault takes rather than the SQL-only
/// fallback. Returns the page's children in position order.
async fn seed_write_path_fixture(pool: &SqlitePool, materializer: &Materializer) -> Vec<String> {
    let background = seed_blocks_bulk(pool, FIXTURE_SIZE).await;
    let mut tx = pool.begin().await.unwrap();
    for (i, source) in background.iter().enumerate() {
        sqlx::query("INSERT INTO block_links (source_id, target_id) VALUES (?, ?)")
            .bind(source)
            .bind(&background[(i + 1) % background.len()])
            .execute(&mut *tx)
            .await
            .unwrap();
    }
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, page_id) \
         VALUES (?, 'page', 'Write Path Page', ?)",
    )
    .bind(WRITE_PATH_PAGE_ID)
    .bind(WRITE_PATH_PAGE_ID)
    .execute(&mut *tx)
    .await
    .unwrap();
    let mut children = Vec::with_capacity(WRITE_PATH_PAGE_CHILDREN);
    for i in 0..WRITE_PATH_PAGE_CHILDREN {
        let id = format!("01SWRTPATHCH{i:014}");
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id) \
             VALUES (?, 'content', ?, ?, ?, ?)",
        )
        .bind(&id)
        .bind(format!("Write path child {i}"))
        .bind(WRITE_PATH_PAGE_ID)
        .bind(i as i64 + 1)
        .bind(WRITE_PATH_PAGE_ID)
        .execute(&mut *tx)
        .await
        .unwrap();
        children.push(id);
    }
    tx.commit().await.unwrap();
    assign_all_to_slo_space(pool).await;
    agaric_store::cache::rebuild_pages_cache(pool)
        .await
        .unwrap();
    agaric_store::cache::rebuild_pages_cache_counts(pool)
        .await
        .unwrap();
    agaric_lib::commands::set_property_inner(
        pool,
        "dev-bench",
        materializer,
        WRITE_PATH_PAGE_ID.into(),
        "space".into(),
        None,
        None,
        None,
        Some(SLO_SPACE_ID.into()),
        None,
        None,
    )
    .await
    .unwrap();
    materializer.flush_background().await.unwrap();
    rebuild_fts_index(pool).await.unwrap();

    // Untimed shape probe: the link rows are what a write's link
    // maintenance reads, the page's `pages_cache` row is what its
    // in-transaction count recompute updates, and the search index is what a
    // settled write's FTS update replaces a row in. Without any of
    // them, the probes time a cheaper write than a real vault's.
    let (indexed, indexable): (i64, i64) = sqlx::query_as(
        "SELECT (SELECT COUNT(*) FROM fts_blocks), \
                (SELECT COUNT(*) FROM blocks WHERE deleted_at IS NULL AND content IS NOT NULL)",
    )
    .fetch_one(pool)
    .await
    .unwrap();
    assert_eq!(
        indexed, indexable,
        "write-path fixture: every live block with content must be indexed (#6534)"
    );
    assert!(
        indexed >= FIXTURE_SIZE as i64,
        "write-path fixture: the search index must hold the whole vault, got {indexed} (#6534)"
    );
    let links: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM block_links")
        .fetch_one(pool)
        .await
        .unwrap();
    assert_eq!(
        links, FIXTURE_SIZE as i64,
        "write-path fixture: one link row per background block (#5423)"
    );
    let child_count: i64 =
        sqlx::query_scalar("SELECT child_block_count FROM pages_cache WHERE page_id = ?")
            .bind(WRITE_PATH_PAGE_ID)
            .fetch_one(pool)
            .await
            .unwrap();
    assert_eq!(
        child_count, WRITE_PATH_PAGE_CHILDREN as i64,
        "write-path fixture: the page's pages_cache row must count its 2K children (#5423)"
    );
    children
}

/// Time one write command twice in the `interactive_slo` group: alone
/// (`id`, the interactive latency its probe budgets) and followed by
/// `flush_background` (`{id}_settled`), which adds the write-lock work its
/// background tasks do after it returns. `op(n)` makes the n-th call; `n`
/// counts across both loops, so a probe derives each call's payload, and the
/// state the last call left, from it.
fn time_write_probe<F, Fut>(
    c: &mut Criterion,
    rt: &Runtime,
    materializer: &Materializer,
    id: &str,
    op: F,
) -> (Acc, Acc)
where
    F: Fn(u64) -> Fut,
    Fut: std::future::Future<Output = ()>,
{
    let calls = &Cell::new(0_u64);
    let op = &op;
    let (command, settled) = (Acc::new(), Acc::new());
    let mut group = c.benchmark_group("interactive_slo");
    group.sample_size(SAMPLE_SIZE);
    for (name, acc, settle) in [
        (id.to_owned(), &command, false),
        (format!("{id}_settled"), &settled, true),
    ] {
        group.bench_function(name, |b| {
            b.to_async(rt).iter_custom(|iters| async move {
                let start = Instant::now();
                for _ in 0..iters {
                    let n = calls.get();
                    calls.set(n + 1);
                    op(n).await;
                    if settle {
                        materializer.flush_background().await.unwrap();
                    }
                }
                let elapsed = start.elapsed();
                acc.record(elapsed, iters);
                elapsed
            });
        });
    }
    group.finish();
    (command, settled)
}

/// Print-only reporter for a write probe's `_settled` loop, in the
/// grep-stable `interactive_slo: {cmd} = … ms` shape. Unbudgeted: the SLO is
/// the command's own latency, which the probe budgets beside it.
fn report_settled(cmd: &str, acc: &Acc) {
    let Some(mean_ms) = mean_ms_if_selected(cmd, acc) else {
        return;
    };
    println!("interactive_slo: {cmd} = {mean_ms:.2} ms (settled, with background — no budget)");
}

/// `edit_block` — a content save on one child of the 2K-block page.
/// Budget: the first `bench-slo` mean × 2. The settled loop has one too:
/// its background work replaces the block's row in the 100K-row
/// search index, which scanned that index until the delete went by rowid.
fn bench_edit_block(c: &mut Criterion) {
    const BUDGET_MS: f64 = 4.0;
    const SETTLED_BUDGET_MS: f64 = 20.0;
    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "slo_edit_block"));
    let materializer = rt.block_on(async { Materializer::new(pool.clone()) });
    let children = rt.block_on(seed_write_path_fixture(&pool, &materializer));
    let target = children[WRITE_PATH_PAGE_CHILDREN / 2].clone();
    let fallbacks = agaric_lib::materializer::sql_only_fallback_count();

    let materializer_ref = &materializer;
    let (acc, settled) = time_write_probe(
        c,
        &rt,
        materializer_ref,
        "edit_block_2k_page_in_100k",
        |n| {
            let pool = pool.clone();
            let target = target.clone();
            async move {
                agaric_lib::commands::edit_block_inner(
                    &pool,
                    "dev-bench",
                    materializer_ref,
                    target.into(),
                    format!("Write path edit {n}"),
                )
                .await
                .unwrap();
            }
        },
    );

    let calls = acc.iters() + settled.iters();
    let (edit_ops, content) = rt.block_on(async {
        let ops: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM op_log WHERE op_type = 'edit_block' AND block_id = ?",
        )
        .bind(&target)
        .fetch_one(&pool)
        .await
        .unwrap();
        let content: Option<String> = sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
            .bind(&target)
            .fetch_one(&pool)
            .await
            .unwrap();
        (ops, content)
    });
    assert_eq!(
        u64::try_from(edit_ops).unwrap(),
        calls,
        "edit_block @ 100K: every timed call must append exactly one edit_block op (#3304)"
    );
    if calls > 0 {
        assert_eq!(
            content,
            Some(format!("Write path edit {}", calls - 1)),
            "edit_block @ 100K: the block must hold the last timed edit (#3304)"
        );
    }
    assert_eq!(
        agaric_lib::materializer::sql_only_fallback_count(),
        fallbacks,
        "edit_block @ 100K: the timed edits must take the engine path, not the SQL-only fallback"
    );

    assert_under_budget("edit_block (2K-block page) @ 100K", &acc, BUDGET_MS);
    assert_under_budget(
        "edit_block (2K-block page) settled @ 100K",
        &settled,
        SETTLED_BUDGET_MS,
    );
}

/// `set_property` — a `todo_state` write on one child of the 2K-block page:
/// the todo cycle, which the command routes through
/// `set_todo_state_inner`. Each write refreshes only its own block's
/// projected-agenda rows; the vault's [`WRITE_PATH_REPEATING_BLOCKS`] repeating
/// tasks are the rows a whole-vault rebuild would rewrite instead. Budget: the
/// first `bench-slo` mean × 2.
fn bench_set_property(c: &mut Criterion) {
    const BUDGET_MS: f64 = 5.0;
    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "slo_set_property"));
    let materializer = rt.block_on(async { Materializer::new(pool.clone()) });
    rt.block_on(seed_repeating_blocks(&pool, WRITE_PATH_REPEATING_BLOCKS));
    let children = rt.block_on(seed_write_path_fixture(&pool, &materializer));
    let projected: i64 = rt.block_on(async {
        rebuild_projected_agenda_cache(&pool).await.unwrap();
        sqlx::query_scalar("SELECT COUNT(*) FROM projected_agenda_cache")
            .fetch_one(&pool)
            .await
            .unwrap()
    });
    assert!(
        projected
            >= (WRITE_PATH_REPEATING_BLOCKS * agaric_store::cache::HORIZON_OCCURRENCES) as i64,
        "set_property @ 100K: every repeating task must project its forward horizon, or a \
         whole-vault rebuild would have nothing to rewrite and the probe could not show it (#5423)"
    );
    let target = children[WRITE_PATH_PAGE_CHILDREN / 2].clone();
    let fallbacks = agaric_lib::materializer::sql_only_fallback_count();
    // The cycle's two open states: no write completes the task, so none spawns
    // a recurrence sibling or a completion stamp.
    let state_for = |n: u64| if n.is_multiple_of(2) { "TODO" } else { "DOING" };

    let materializer_ref = &materializer;
    let (acc, settled) = time_write_probe(
        c,
        &rt,
        materializer_ref,
        "set_property_2k_page_in_100k",
        |n| {
            let pool = pool.clone();
            let target = target.clone();
            let state = state_for(n);
            async move {
                agaric_lib::commands::set_property_inner(
                    &pool,
                    "dev-bench",
                    materializer_ref,
                    target.into(),
                    "todo_state".into(),
                    Some(state.into()),
                    None,
                    None,
                    None,
                    None,
                    None,
                )
                .await
                .unwrap();
            }
        },
    );

    let calls = acc.iters() + settled.iters();
    let (state_ops, state) = rt.block_on(async {
        let ops: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM op_log WHERE op_type = 'set_property' AND block_id = ? \
             AND json_extract(payload, '$.key') = 'todo_state'",
        )
        .bind(&target)
        .fetch_one(&pool)
        .await
        .unwrap();
        let state: Option<String> =
            sqlx::query_scalar("SELECT todo_state FROM blocks WHERE id = ?")
                .bind(&target)
                .fetch_one(&pool)
                .await
                .unwrap();
        (ops, state)
    });
    assert_eq!(
        u64::try_from(state_ops).unwrap(),
        calls,
        "set_property @ 100K: every timed call must append exactly one todo_state op (#3304)"
    );
    if calls > 0 {
        assert_eq!(
            state.as_deref(),
            Some(state_for(calls - 1)),
            "set_property @ 100K: the block must hold the last timed state (#3304)"
        );
    }
    assert_eq!(
        agaric_lib::materializer::sql_only_fallback_count(),
        fallbacks,
        "set_property @ 100K: the timed writes must take the engine path, not the SQL-only fallback"
    );

    report_settled(
        "set_property (todo_state, 2K-block page) settled @ 100K",
        &settled,
    );
    assert_under_budget(
        "set_property (todo_state, 2K-block page) @ 100K",
        &acc,
        BUDGET_MS,
    );
}

/// `move_block` — indent one child of the 2K-block page under its previous
/// sibling, then outdent it back to its slot. Every call is a reparent
/// inside the page: the move that still pays the in-transaction page-id and
/// count maintenance a same-parent reorder skips. Budget: the first
/// `bench-slo` mean × 2.
fn bench_move_block(c: &mut Criterion) {
    const BUDGET_MS: f64 = 18.0;
    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "slo_move_block"));
    let materializer = rt.block_on(async { Materializer::new(pool.clone()) });
    let children = rt.block_on(seed_write_path_fixture(&pool, &materializer));
    let slot = WRITE_PATH_PAGE_CHILDREN / 2;
    let moved = children[slot].clone();
    let sibling = children[slot - 1].clone();
    let fallbacks = agaric_lib::materializer::sql_only_fallback_count();
    // Even calls make `moved` the sibling's only child; odd calls put it back.
    let parent_for = |n: u64| {
        if n.is_multiple_of(2) {
            sibling.as_str()
        } else {
            WRITE_PATH_PAGE_ID
        }
    };

    let materializer_ref = &materializer;
    let (acc, settled) = time_write_probe(
        c,
        &rt,
        materializer_ref,
        "move_block_2k_page_in_100k",
        |n| {
            let pool = pool.clone();
            let moved = moved.clone();
            let parent = parent_for(n).to_owned();
            let index = if n % 2 == 0 { 0 } else { slot as i64 };
            async move {
                agaric_lib::commands::move_block_inner(
                    &pool,
                    "dev-bench",
                    materializer_ref,
                    moved.into(),
                    Some(parent.into()),
                    index,
                )
                .await
                .unwrap();
            }
        },
    );

    let calls = acc.iters() + settled.iters();
    let (move_ops, parent, child_count) = rt.block_on(async {
        let ops: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM op_log WHERE op_type = 'move_block' AND block_id = ?",
        )
        .bind(&moved)
        .fetch_one(&pool)
        .await
        .unwrap();
        let parent: Option<String> =
            sqlx::query_scalar("SELECT parent_id FROM blocks WHERE id = ?")
                .bind(&moved)
                .fetch_one(&pool)
                .await
                .unwrap();
        let child_count: i64 =
            sqlx::query_scalar("SELECT child_block_count FROM pages_cache WHERE page_id = ?")
                .bind(WRITE_PATH_PAGE_ID)
                .fetch_one(&pool)
                .await
                .unwrap();
        (ops, parent, child_count)
    });
    assert_eq!(
        u64::try_from(move_ops).unwrap(),
        calls,
        "move_block @ 100K: every timed call must append exactly one move_block op (#3304)"
    );
    if calls > 0 {
        assert_eq!(
            parent.as_deref(),
            Some(parent_for(calls - 1)),
            "move_block @ 100K: the block must sit where the last timed move put it (#3304)"
        );
    }
    assert_eq!(
        child_count, WRITE_PATH_PAGE_CHILDREN as i64,
        "move_block @ 100K: a reparent inside the page leaves its child count unchanged"
    );
    assert_eq!(
        agaric_lib::materializer::sql_only_fallback_count(),
        fallbacks,
        "move_block @ 100K: the timed moves must take the engine path, not the SQL-only fallback"
    );

    report_settled("move_block (2K-block page) settled @ 100K", &settled);
    assert_under_budget("move_block (2K-block page) @ 100K", &acc, BUDGET_MS);
}

/// The cross-page move's other end, a second page of the write-path vault.
const WRITE_PATH_OTHER_PAGE_ID: &str = "01SWRTPATHPG00000000000002";

/// Tags of the cross-page move and `add_tag` probes' vault, one on every
/// [`WRITE_PATH_TAGGED_EVERY`]-th background block, round-robin.
const WRITE_PATH_TAGS: usize = 500;
const WRITE_PATH_TAGGED_EVERY: usize = 10;

fn write_path_tag_id(i: usize) -> String {
    format!("01SWRTPATHTG{i:014}")
}

/// Tag the write-path vault: [`WRITE_PATH_TAGS`] tags in [`SLO_SPACE_ID`] on
/// every [`WRITE_PATH_TAGGED_EVERY`]-th background block, and the first tag on
/// [`WRITE_PATH_PAGE_ID`] too, so the tag-inheritance rebuild walks its 2K
/// children. Both caches start from the production rebuilds.
async fn seed_write_path_tags(pool: &SqlitePool) {
    let mut tx = pool.begin().await.unwrap();
    for i in 0..WRITE_PATH_TAGS {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, space_id) VALUES (?, 'tag', ?, ?)",
        )
        .bind(write_path_tag_id(i))
        .bind(format!("write-path-tag-{i}"))
        .bind(SLO_SPACE_ID)
        .execute(&mut *tx)
        .await
        .unwrap();
    }
    let tagged = (0..FIXTURE_SIZE)
        .step_by(WRITE_PATH_TAGGED_EVERY)
        .enumerate()
        .map(|(n, i)| {
            (
                format!("SEED{i:020}"),
                write_path_tag_id(n % WRITE_PATH_TAGS),
            )
        });
    for (block, tag) in tagged.chain([(WRITE_PATH_PAGE_ID.to_owned(), write_path_tag_id(0))]) {
        sqlx::query("INSERT INTO block_tags (block_id, tag_id) VALUES (?, ?)")
            .bind(block)
            .bind(tag)
            .execute(&mut *tx)
            .await
            .unwrap();
    }
    tx.commit().await.unwrap();
    rebuild_tags_cache(pool).await.unwrap();
    agaric_store::tag_inheritance::rebuild_all(pool)
        .await
        .unwrap();
    let inherited: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM block_tag_inherited")
        .fetch_one(pool)
        .await
        .unwrap();
    assert_eq!(
        inherited, WRITE_PATH_PAGE_CHILDREN as i64,
        "write-path tags: the page's 2K children inherit its tag, and nothing else inherits"
    );
}

/// `move_block` across pages: one child of the 2K-block page moves to the top
/// of [`WRITE_PATH_OTHER_PAGE_ID`] and the next call moves it back to its slot.
/// A move that changes the block's page enqueues the whole-vault tags, pages,
/// page-link, agenda and projected-agenda rebuilds an in-page move skips
/// (`push_move_block_invalidations`), which the settled loop pays; the vault
/// carries the `set_property` probe's repeating tasks and the write-path tags,
/// so they have rows to rewrite. Measurement only: no budget until `bench-slo`
/// has measured it.
fn bench_move_block_cross_page(c: &mut Criterion) {
    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "slo_move_block_cross_page"));
    let materializer = rt.block_on(async { Materializer::new(pool.clone()) });
    let children = rt.block_on(async {
        seed_repeating_blocks(&pool, WRITE_PATH_REPEATING_BLOCKS).await;
        let children = seed_write_path_fixture(&pool, &materializer).await;
        seed_write_path_tags(&pool).await;
        rebuild_projected_agenda_cache(&pool).await.unwrap();
        // Into SQL and then into the space's engine through the production
        // `space` write, as the fixture does for its own page.
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, page_id, space_id) \
             VALUES (?, 'page', 'Write Path Other Page', ?, ?)",
        )
        .bind(WRITE_PATH_OTHER_PAGE_ID)
        .bind(WRITE_PATH_OTHER_PAGE_ID)
        .bind(SLO_SPACE_ID)
        .execute(&pool)
        .await
        .unwrap();
        agaric_lib::commands::set_property_inner(
            &pool,
            "dev-bench",
            &materializer,
            WRITE_PATH_OTHER_PAGE_ID.into(),
            "space".into(),
            None,
            None,
            None,
            Some(SLO_SPACE_ID.into()),
            None,
            None,
        )
        .await
        .unwrap();
        materializer.flush_background().await.unwrap();
        children
    });
    let slot = WRITE_PATH_PAGE_CHILDREN / 2;
    let moved = children[slot].clone();
    let fallbacks = agaric_lib::materializer::sql_only_fallback_count();
    // Even calls move the block to the other page; odd calls bring it back.
    let page_for = |n: u64| {
        if n.is_multiple_of(2) {
            WRITE_PATH_OTHER_PAGE_ID
        } else {
            WRITE_PATH_PAGE_ID
        }
    };

    let materializer_ref = &materializer;
    let (acc, settled) = time_write_probe(
        c,
        &rt,
        materializer_ref,
        "move_block_cross_page_in_100k",
        |n| {
            let pool = pool.clone();
            let moved = moved.clone();
            let page = page_for(n);
            let index = if n.is_multiple_of(2) { 0 } else { slot as i64 };
            async move {
                agaric_lib::commands::move_block_inner(
                    &pool,
                    "dev-bench",
                    materializer_ref,
                    moved.into(),
                    Some(page.into()),
                    index,
                )
                .await
                .unwrap();
            }
        },
    );

    let calls = acc.iters() + settled.iters();
    let (move_ops, moves_out, placement) = rt.block_on(async {
        let counts: (i64, i64) = sqlx::query_as(
            "SELECT COUNT(*), \
                    COALESCE(SUM(json_extract(payload, '$.new_parent_id') = ?), 0) \
             FROM op_log WHERE op_type = 'move_block' AND block_id = ?",
        )
        .bind(WRITE_PATH_OTHER_PAGE_ID)
        .bind(&moved)
        .fetch_one(&pool)
        .await
        .unwrap();
        let placement: (Option<String>, Option<String>) =
            sqlx::query_as("SELECT parent_id, page_id FROM blocks WHERE id = ?")
                .bind(&moved)
                .fetch_one(&pool)
                .await
                .unwrap();
        (counts.0, counts.1, placement)
    });
    assert_eq!(
        (
            u64::try_from(move_ops).unwrap(),
            u64::try_from(moves_out).unwrap()
        ),
        (calls, calls.div_ceil(2)),
        "move_block (cross-page) @ 100K: every timed call must append one move_block op, \
         every even one to the other page (#3304)"
    );
    if calls > 0 {
        let page = page_for(calls - 1).to_owned();
        assert_eq!(
            placement,
            (Some(page.clone()), Some(page)),
            "move_block (cross-page) @ 100K: the block's parent and page must be the page the \
             last timed move put it on (#3304)"
        );
    }
    assert_eq!(
        agaric_lib::materializer::sql_only_fallback_count(),
        fallbacks,
        "move_block (cross-page) @ 100K: the timed moves must take the engine path, not the \
         SQL-only fallback"
    );

    report_measurement_only("move_block (cross-page, 2K-block page) @ 100K", &acc);
    report_settled(
        "move_block (cross-page, 2K-block page) settled @ 100K",
        &settled,
    );
}

/// `add_tag` — each call puts the next new (block, tag) pair of the write-path
/// tags on a child of the 2K-block page, whose page carries the first tag.
/// Every `add_tag` op enqueues the whole-vault tag-inheritance rebuild, so
/// every settled sample pays it. The children are leaves, so no call grows
/// `block_tag_inherited` and later samples rebuild the vault earlier ones did.
/// Measurement only: no budget until `bench-slo` has measured it.
fn bench_add_tag(c: &mut Criterion) {
    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "slo_add_tag"));
    let materializer = rt.block_on(async { Materializer::new(pool.clone()) });
    let children = rt.block_on(async {
        let children = seed_write_path_fixture(&pool, &materializer).await;
        seed_write_path_tags(&pool).await;
        children
    });
    let seeded_tags: i64 = rt.block_on(async {
        sqlx::query_scalar("SELECT COUNT(*) FROM block_tags")
            .fetch_one(&pool)
            .await
            .unwrap()
    });
    let fallbacks = agaric_lib::materializer::sql_only_fallback_count();
    // The page's own tag is not in the cycle: a child already inherits it.
    let cycle = (WRITE_PATH_TAGS - 1) as u64;

    let materializer_ref = &materializer;
    let (acc, settled) =
        time_write_probe(c, &rt, materializer_ref, "add_tag_2k_page_in_100k", |n| {
            let pool = pool.clone();
            let block = children[usize::try_from(n / cycle).unwrap()].clone();
            let tag = write_path_tag_id(1 + usize::try_from(n % cycle).unwrap());
            async move {
                agaric_lib::commands::add_tag_inner(
                    &pool,
                    "dev-bench",
                    materializer_ref,
                    block.into(),
                    tag.into(),
                )
                .await
                .unwrap();
            }
        });

    let calls = acc.iters() + settled.iters();
    let (tag_ops, tag_rows, inherited) = rt.block_on(async {
        materializer.flush_background().await.unwrap();
        sqlx::query_as::<_, (i64, i64, i64)>(
            "SELECT (SELECT COUNT(*) FROM op_log WHERE op_type = 'add_tag'), \
                    (SELECT COUNT(*) FROM block_tags), \
                    (SELECT COUNT(*) FROM block_tag_inherited)",
        )
        .fetch_one(&pool)
        .await
        .unwrap()
    });
    assert_eq!(
        (
            u64::try_from(tag_ops).unwrap(),
            u64::try_from(tag_rows - seeded_tags).unwrap()
        ),
        (calls, calls),
        "add_tag @ 100K: every timed call must append one add_tag op and one block_tags row \
         (#3304)"
    );
    assert_eq!(
        inherited, WRITE_PATH_PAGE_CHILDREN as i64,
        "add_tag @ 100K: tagging leaves must leave the inherited rows the rebuild writes unchanged"
    );
    assert_eq!(
        agaric_lib::materializer::sql_only_fallback_count(),
        fallbacks,
        "add_tag @ 100K: the timed calls must take the engine path, not the SQL-only fallback"
    );

    report_measurement_only("add_tag (2K-block page) @ 100K", &acc);
    report_settled("add_tag (2K-block page) settled @ 100K", &settled);
}

/// `delete_block` and `restore_block` — the commands page mode's save calls
/// when a block leaves or comes back to the page (`PageModeEditor`'s `remove`
/// and `restore`), on one leaf of the 2K-block page. Each iteration
/// deletes the leaf and restores it, so every iteration deletes and restores
/// the same shape. One probe times the delete and the other the restore; the
/// other call of the pair and the shape check run untimed. Each probe also
/// reports its call with the `flush_background` after it (`settled`): the
/// write-lock work the call's whole-vault rebuilds do once it has returned.
/// The materializer has the app's read pool, so its rebuilds run the
/// forms the app runs, and each settle also reports the slowest foreground
/// write issued while it drained ([`worst_write_during_settle`]). The shape
/// check runs per call, not once before the loop, because a mutator must not
/// preflight the measured fixture.
/// Measurement only: no budget until `bench-slo` has measured them.
fn bench_delete_restore_block(c: &mut Criterion) {
    const DELETE: &str = "delete_block (leaf of 2K-block page) @ 100K";
    const RESTORE: &str = "restore_block (leaf of 2K-block page) @ 100K";
    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pools = rt
        .block_on(init_pools(&dir.path().join("slo_delete_restore_block.db")))
        .unwrap();
    let pool = pools.write.clone();
    let materializer =
        rt.block_on(async { Materializer::with_read_pool(pool.clone(), pools.read.clone()) });
    let children = rt.block_on(seed_write_path_fixture(&pool, &materializer));
    let target = children[WRITE_PATH_PAGE_CHILDREN / 2].clone();
    let fallbacks = agaric_lib::materializer::sql_only_fallback_count();

    let (pool_ref, materializer_ref, target_ref) = (&pool, &materializer, &target);
    let (delete_acc, restore_acc) = (Acc::new(), Acc::new());
    let (delete_settled, restore_settled) = (Acc::new(), Acc::new());
    let (delete_write, restore_write) = (Acc::new(), Acc::new());
    let mut group = c.benchmark_group("interactive_slo");
    group.sample_size(SAMPLE_SIZE);
    for (name, acc, settled_acc, write_acc, times_delete) in [
        (
            "delete_block_2k_page_in_100k",
            &delete_acc,
            &delete_settled,
            &delete_write,
            true,
        ),
        (
            "restore_block_2k_page_in_100k",
            &restore_acc,
            &restore_settled,
            &restore_write,
            false,
        ),
    ] {
        group.bench_function(name, |b| {
            b.to_async(&rt).iter_custom(|iters| async move {
                let mut elapsed = Duration::ZERO;
                let mut settled = Duration::ZERO;
                let mut worst_write = Duration::ZERO;
                for _ in 0..iters {
                    let start = Instant::now();
                    let deleted = delete_block_inner(
                        pool_ref,
                        "dev-bench",
                        materializer_ref,
                        target_ref.clone().into(),
                    )
                    .await
                    .unwrap();
                    let delete_time = start.elapsed();
                    let delete_write_time =
                        worst_write_during_settle(pool_ref, materializer_ref).await;
                    let delete_settled_time = start.elapsed();
                    let start = Instant::now();
                    let restored = restore_block_inner(
                        pool_ref,
                        "dev-bench",
                        materializer_ref,
                        target_ref.clone().into(),
                        deleted.deleted_at,
                    )
                    .await
                    .unwrap();
                    let restore_time = start.elapsed();
                    let restore_write_time =
                        worst_write_during_settle(pool_ref, materializer_ref).await;
                    let restore_settled_time = start.elapsed();
                    assert_eq!(
                        (
                            deleted.block_id.as_str(),
                            deleted.descendants_affected,
                            deleted.affected_page_ids.len()
                        ),
                        (target_ref.as_str(), 1, 0),
                        "delete_block @ 100K: a leaf delete tombstones the leaf alone (#5691)"
                    );
                    assert_eq!(
                        (restored.block_id.as_str(), restored.restored_count),
                        (target_ref.as_str(), 1),
                        "restore_block @ 100K: a leaf restore revives the leaf alone (#5691)"
                    );
                    let (command_time, settled_time, write_time) = if times_delete {
                        (delete_time, delete_settled_time, delete_write_time)
                    } else {
                        (restore_time, restore_settled_time, restore_write_time)
                    };
                    elapsed += command_time;
                    settled += settled_time;
                    worst_write += write_time;
                }
                acc.record(elapsed, iters);
                settled_acc.record(settled, iters);
                write_acc.record(worst_write, iters);
                elapsed
            });
        });
    }
    group.finish();

    let calls = delete_acc.iters() + restore_acc.iters();
    let (delete_ops, restore_ops, deleted_at, child_count) = rt.block_on(async {
        let ops = |op_type: &'static str| {
            sqlx::query_scalar::<_, i64>(
                "SELECT COUNT(*) FROM op_log WHERE op_type = ? AND block_id = ?",
            )
            .bind(op_type)
            .bind(&target)
            .fetch_one(&pool)
        };
        let deleted_at: Option<i64> =
            sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = ?")
                .bind(&target)
                .fetch_one(&pool)
                .await
                .unwrap();
        let child_count: i64 =
            sqlx::query_scalar("SELECT child_block_count FROM pages_cache WHERE page_id = ?")
                .bind(WRITE_PATH_PAGE_ID)
                .fetch_one(&pool)
                .await
                .unwrap();
        (
            ops("delete_block").await.unwrap(),
            ops("restore_block").await.unwrap(),
            deleted_at,
            child_count,
        )
    });
    // Both probes run the whole pair per iteration, so each op count is the
    // sum of both probes' iterations.
    assert_eq!(
        (
            u64::try_from(delete_ops).unwrap(),
            u64::try_from(restore_ops).unwrap()
        ),
        (calls, calls),
        "delete_block / restore_block @ 100K: every call must append exactly one op (#5691)"
    );
    assert_eq!(
        (deleted_at, child_count),
        (None, WRITE_PATH_PAGE_CHILDREN as i64),
        "delete_block / restore_block @ 100K: the leaf ends live and the page keeps its 2K children"
    );
    assert_eq!(
        agaric_lib::materializer::sql_only_fallback_count(),
        fallbacks,
        "delete_block / restore_block @ 100K: the calls must take the engine path, not the SQL-only fallback"
    );

    report_measurement_only(DELETE, &delete_acc);
    report_measurement_only(RESTORE, &restore_acc);
    report_settled(
        "delete_block (leaf of 2K-block page) settled @ 100K",
        &delete_settled,
    );
    report_settled(
        "restore_block (leaf of 2K-block page) settled @ 100K",
        &restore_settled,
    );
    report_measurement_only(
        "delete_block (leaf of 2K-block page) slowest write during settle @ 100K",
        &delete_write,
    );
    report_measurement_only(
        "restore_block (leaf of 2K-block page) slowest write during settle @ 100K",
        &restore_write,
    );
}

/// How often [`worst_write_during_settle`] issues its write: often enough to
/// land inside any writer-lock hold worth reporting, rarely enough that the
/// writes themselves leave the lock free for the rebuilds being measured.
const SETTLE_WRITE_INTERVAL: Duration = Duration::from_millis(2);

/// Drain the background queue while a one-row write lands on `write_pool`
/// every [`SETTLE_WRITE_INTERVAL`], and return the longest any of those
/// writes took: how long a foreground write waits for the writer lock behind
/// the rebuilds a command left. The settled time cannot show that,
/// because nothing else asks for the lock while it is measured.
async fn worst_write_during_settle(
    write_pool: &SqlitePool,
    materializer: &Materializer,
) -> Duration {
    let settled = Cell::new(false);
    let settle = async {
        materializer.flush_background().await.unwrap();
        settled.set(true);
    };
    let writes = async {
        let mut worst = Duration::ZERO;
        while !settled.get() {
            let start = Instant::now();
            sqlx::query(
                "INSERT INTO app_settings (key, value, updated_at) \
                 VALUES ('bench.settle_write', '', 0) \
                 ON CONFLICT(key) DO UPDATE SET updated_at = updated_at + 1",
            )
            .execute(write_pool)
            .await
            .unwrap();
            worst = worst.max(start.elapsed());
            tokio::time::sleep(SETTLE_WRITE_INTERVAL).await;
        }
        worst
    };
    tokio::join!(settle, writes).1
}

/// One call's wait at the median and the 95th percentile, for a probe whose
/// question is how long a person waits rather than a budget.
fn report_percentiles(cmd: &str, samples: &RefCell<Vec<Duration>>) {
    let mut samples = samples.borrow_mut();
    if samples.is_empty() {
        return;
    }
    samples.sort_unstable();
    let at = |percent: usize| {
        let rank = (samples.len() * percent).div_ceil(100).max(1);
        samples[rank - 1].as_secs_f64() * 1000.0
    };
    println!(
        "interactive_slo: {cmd} p50 = {:.2} ms, p95 = {:.2} ms, max = {:.2} ms over {} calls",
        at(50),
        at(95),
        at(100),
        samples.len()
    );
}

/// Enter in the middle of a block and the Backspace-merge that undoes it, as
/// the block editor sends them: one `split_block` (the text after the
/// caret created in the next sibling slot, the text before it kept) and one
/// `merge_blocks` (the joined text written, the emptied block deleted). Each
/// iteration splits one child of the 2K-block page and merges the pair back,
/// settling the background work after each half as an idle app would have, so
/// every split and every merge meets the same page. One probe times the split
/// and the other the merge; the percentiles are over every pair either probe
/// ran. Measurement only. Before #6531 each was two commands, which is what
/// the numbers on #6559 timed.
fn bench_enter_split_and_merge(c: &mut Criterion) {
    const SPLIT: &str = "Enter split: split_block (2K-block page) @ 100K";
    const MERGE: &str = "Backspace merge: merge_blocks (2K-block page) @ 100K";
    const JOINED: &str = "Write path joined text";
    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "slo_enter_split_and_merge"));
    let materializer = rt.block_on(async { Materializer::new(pool.clone()) });
    let children = rt.block_on(seed_write_path_fixture(&pool, &materializer));
    let target_slot = WRITE_PATH_PAGE_CHILDREN / 2;
    let target = children[target_slot].clone();
    let fallbacks = agaric_lib::materializer::sql_only_fallback_count();

    let (pool_ref, materializer_ref, target_ref) = (&pool, &materializer, &target);
    let (split_acc, merge_acc) = (Acc::new(), Acc::new());
    let (split_samples, merge_samples) = (&RefCell::new(Vec::new()), &RefCell::new(Vec::new()));
    let mut group = c.benchmark_group("interactive_slo");
    group.sample_size(SAMPLE_SIZE);
    for (name, acc, times_split) in [
        ("enter_split_2k_page_in_100k", &split_acc, true),
        ("backspace_merge_2k_page_in_100k", &merge_acc, false),
    ] {
        group.bench_function(name, |b| {
            b.to_async(&rt).iter_custom(|iters| async move {
                let mut elapsed = Duration::ZERO;
                for _ in 0..iters {
                    let start = Instant::now();
                    let split = agaric_lib::commands::split_block_inner(
                        pool_ref,
                        "dev-bench",
                        materializer_ref,
                        agaric_lib::commands::SplitBlockRequest {
                            block_id: target_ref.clone().into(),
                            before: "Write path".into(),
                            after: " joined text".into(),
                            new_block_id: agaric_core::ulid::BlockId::new(),
                            base_text: None,
                        },
                    )
                    .await
                    .unwrap();
                    let split_time = start.elapsed();
                    materializer_ref.flush_background().await.unwrap();

                    let start = Instant::now();
                    agaric_lib::commands::merge_blocks_inner(
                        pool_ref,
                        "dev-bench",
                        materializer_ref,
                        agaric_lib::commands::MergeBlocksRequest {
                            block_id: split.created.id,
                            into_id: target_ref.clone().into(),
                            merged_text: JOINED.into(),
                            base_text: None,
                        },
                    )
                    .await
                    .unwrap();
                    let merge_time = start.elapsed();
                    materializer_ref.flush_background().await.unwrap();

                    split_samples.borrow_mut().push(split_time);
                    merge_samples.borrow_mut().push(merge_time);
                    elapsed += if times_split { split_time } else { merge_time };
                }
                acc.record(elapsed, iters);
                elapsed
            });
        });
    }
    group.finish();

    // Both probes run the whole pair per iteration.
    let calls = split_acc.iters() + merge_acc.iters();
    let (creates, deletes, edits, content, child_count) = rt.block_on(async {
        let ops = |op_type: &'static str| {
            sqlx::query_scalar::<_, i64>(
                "SELECT COUNT(*) FROM op_log WHERE device_id = 'dev-bench' AND op_type = ?",
            )
            .bind(op_type)
            .fetch_one(&pool)
        };
        let content: Option<String> = sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
            .bind(&target)
            .fetch_one(&pool)
            .await
            .unwrap();
        let child_count: i64 =
            sqlx::query_scalar("SELECT child_block_count FROM pages_cache WHERE page_id = ?")
                .bind(WRITE_PATH_PAGE_ID)
                .fetch_one(&pool)
                .await
                .unwrap();
        (
            ops("create_block").await.unwrap(),
            ops("delete_block").await.unwrap(),
            ops("edit_block").await.unwrap(),
            content,
            child_count,
        )
    });
    assert_eq!(
        [creates - FIXTURE_SIZE as i64, deletes, edits].map(|n| u64::try_from(n).unwrap()),
        [calls, calls, 2 * calls],
        "split / merge @ 100K: each pair appends one create, one delete and two edits, \
         beside the seeded creates (#6559)"
    );
    if calls > 0 {
        assert_eq!(
            content.as_deref(),
            Some(JOINED),
            "split / merge @ 100K: the block ends holding the joined text (#6559)"
        );
    }
    assert_eq!(
        child_count, WRITE_PATH_PAGE_CHILDREN as i64,
        "split / merge @ 100K: every split-off block is merged away again (#6559)"
    );
    assert_eq!(
        agaric_lib::materializer::sql_only_fallback_count(),
        fallbacks,
        "split / merge @ 100K: the calls must take the engine path, not the SQL-only fallback"
    );

    report_measurement_only(SPLIT, &split_acc);
    report_percentiles(SPLIT, split_samples);
    report_measurement_only(MERGE, &merge_acc);
    report_percentiles(MERGE, merge_samples);
}

/// `preview_space_move` — the cross-space move's confirmation read: one page
/// whose 2K children each hold a property the target space does not define the
/// same way, so the preview counts every row of the page group. Its
/// SQL joins `block_properties` over `id = root OR page_id = root`, so the cost
/// grows with the page. Not a save-path command (the move dialog calls it).
/// Measurement only: no budget until `bench-slo` has measured it.
fn bench_preview_space_move(c: &mut Criterion) {
    const NAME: &str = "preview_space_move (2K-block page) @ 100K";
    const KEY: &str = "slo_move_key";
    const TARGET_SPACE: &str = "01SLOMOVETARGET00000000001";
    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "slo_preview_space_move"));
    let materializer = rt.block_on(async { Materializer::new(pool.clone()) });
    rt.block_on(seed_write_path_fixture(&pool, &materializer));
    // The source space defines `KEY` and the target does not, so every value
    // is a loss.
    rt.block_on(async {
        sqlx::query(
            "INSERT INTO property_definitions (space_id, key, value_type, created_at) \
             VALUES (?, ?, 'text', '2025-01-01T00:00:00Z')",
        )
        .bind(SLO_SPACE_ID)
        .bind(KEY)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO block_properties (block_id, key, value_text) \
             SELECT id, ?, 'v' FROM blocks WHERE page_id = ? AND id <> ?",
        )
        .bind(KEY)
        .bind(WRITE_PATH_PAGE_ID)
        .bind(WRITE_PATH_PAGE_ID)
        .execute(&pool)
        .await
        .unwrap();
    });
    let preview =
        || preview_space_move_inner(&pool, vec![WRITE_PATH_PAGE_ID.into()], TARGET_SPACE.into());

    let losses = rt.block_on(preview()).unwrap();
    assert_eq!(
        losses,
        vec![PropertyLoss {
            key: KEY.into(),
            count: WRITE_PATH_PAGE_CHILDREN as i64
        }],
        "preview_space_move @ 100K: every child's value is a loss, and nothing else is"
    );

    let mut group = c.benchmark_group("interactive_slo");
    group.sample_size(SAMPLE_SIZE);
    let acc = Acc::new();
    group.bench_function("preview_space_move_2k_page_in_100k", |b| {
        b.to_async(&rt).iter_custom(|iters| {
            let (preview, acc) = (&preview, &acc);
            async move {
                let start = Instant::now();
                for _ in 0..iters {
                    let _ = preview().await.unwrap();
                }
                let elapsed = start.elapsed();
                acc.record(elapsed, iters);
                elapsed
            }
        });
    });
    group.finish();

    report_measurement_only(NAME, &acc);
}

/// `count_property_usage` — the Settings › Properties usage badges (#5841
/// S0): every key of a 100K-block space's vocabulary in one call. Every 10th
/// block holds the user key, every 7th a `todo_state`, and every 100th is
/// trashed, so the shape probe pins the live filter and the column read. No
/// budget until `bench-slo` has measured it.
fn bench_count_property_usage(c: &mut Criterion) {
    const NAME: &str = "count_property_usage @ 100K";
    const KEY: &str = "slo_usage_key";
    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "slo_count_property_usage"));
    rt.block_on(async {
        seed_blocks_bulk(&pool, FIXTURE_SIZE).await;
        assign_all_to_slo_space(&pool).await;
        sqlx::query(
            "INSERT INTO property_definitions (space_id, key, value_type, created_at) \
             VALUES (?, ?, 'text', '2025-01-01T00:00:00Z')",
        )
        .bind(SLO_SPACE_ID)
        .bind(KEY)
        .execute(&pool)
        .await
        .unwrap();
        // `seed_blocks_bulk` positions are its index + 1.
        sqlx::query(
            "INSERT INTO block_properties (block_id, key, value_text) \
             SELECT id, ?, 'v' FROM blocks WHERE id <> ? AND (position - 1) % 10 = 0",
        )
        .bind(KEY)
        .bind(SLO_SPACE_ID)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "UPDATE blocks SET todo_state = 'TODO' WHERE id <> ? AND (position - 1) % 7 = 0",
        )
        .bind(SLO_SPACE_ID)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query("UPDATE blocks SET deleted_at = ? WHERE id <> ? AND (position - 1) % 100 = 0")
            .bind(SLO_BASE_TS_MS)
            .bind(SLO_SPACE_ID)
            .execute(&pool)
            .await
            .unwrap();
    });
    let live = |every: usize| {
        (0..FIXTURE_SIZE)
            .filter(|i| i % every == 0 && i % 100 != 0)
            .count() as i64
    };
    let count = || count_property_usage_inner(&pool, SLO_SPACE_ID);

    let rows = rt.block_on(count()).unwrap();
    let of = |key: &str| rows.iter().find(|row| row.key == key).map(|row| row.count);
    assert_eq!(
        (of(KEY), of("todo_state")),
        (Some(live(10)), Some(live(7))),
        "count_property_usage @ 100K: the live values of the key and the column"
    );

    let mut group = c.benchmark_group("interactive_slo");
    group.sample_size(SAMPLE_SIZE);
    let acc = Acc::new();
    group.bench_function("count_property_usage_100k", |b| {
        b.to_async(&rt).iter_custom(|iters| {
            let (count, acc) = (&count, &acc);
            async move {
                let start = Instant::now();
                for _ in 0..iters {
                    let _ = count().await.unwrap();
                }
                let elapsed = start.elapsed();
                acc.record(elapsed, iters);
                elapsed
            }
        });
    });
    group.finish();

    report_measurement_only(NAME, &acc);
}

/// `preview_property_type_change` — what the Change type dialog shows (#5841
/// S3): changing a text key 100K blocks hold to number. Every 10th value is
/// "abc", the rest numbers as text, so the shape probe pins both counts. No
/// budget until `bench-slo` has measured it.
fn bench_preview_property_type_change(c: &mut Criterion) {
    const NAME: &str = "preview_property_type_change @ 100K";
    const KEY: &str = "slo_type_key";
    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "slo_preview_property_type_change"));
    rt.block_on(async {
        seed_blocks_bulk(&pool, FIXTURE_SIZE).await;
        assign_all_to_slo_space(&pool).await;
        sqlx::query(
            "INSERT INTO property_definitions (space_id, key, value_type, created_at) \
             VALUES (?, ?, 'text', '2025-01-01T00:00:00Z')",
        )
        .bind(SLO_SPACE_ID)
        .bind(KEY)
        .execute(&pool)
        .await
        .unwrap();
        // `seed_blocks_bulk` positions are its index + 1.
        sqlx::query(
            "INSERT INTO block_properties (block_id, key, value_text) \
             SELECT id, ?, CASE WHEN (position - 1) % 10 = 0 THEN 'abc' \
                                ELSE CAST(position AS TEXT) END \
             FROM blocks WHERE id <> ?",
        )
        .bind(KEY)
        .bind(SLO_SPACE_ID)
        .execute(&pool)
        .await
        .unwrap();
    });
    let preview = || {
        let target = PropertyTypeTarget {
            key: KEY.into(),
            value_type: "number".into(),
            options: None,
            multiple: None,
            separator: None,
        };
        preview_property_type_change_inner(&pool, SLO_SPACE_ID, target)
    };

    let counts = rt.block_on(preview()).unwrap();
    let unfit = (0..FIXTURE_SIZE).filter(|i| i % 10 == 0).count() as i64;
    assert_eq!(
        (counts.converted, counts.unfit),
        (FIXTURE_SIZE as i64 - unfit, unfit),
        "preview_property_type_change @ 100K: the numbers convert, every 10th value does not fit"
    );

    let mut group = c.benchmark_group("interactive_slo");
    group.sample_size(SAMPLE_SIZE);
    let acc = Acc::new();
    group.bench_function("preview_property_type_change_100k", |b| {
        b.to_async(&rt).iter_custom(|iters| {
            let (preview, acc) = (&preview, &acc);
            async move {
                let start = Instant::now();
                for _ in 0..iters {
                    let _ = preview().await.unwrap();
                }
                let elapsed = start.elapsed();
                acc.record(elapsed, iters);
                elapsed
            }
        });
    });
    group.finish();

    report_measurement_only(NAME, &acc);
}

/// `revert_ops_inner` — 50-op batch revert against a single page with
/// 100K total ops in its history. Aspirational budget: 200 ms.
///
/// PROBLEM TIER (gated behind its OWN `SLO_INCLUDE_REVERT`, NOT the shared
/// `SLO_INCLUDE_PROBLEM`): a faithful single "50-op revert at 100K" measures
/// ~1.2 s, ~6× over the 200 ms interactive ceiling. The cost is dominated by
/// the per-op `compute_reverse` walk + the recursive-CTE op-log read, both
/// O(log size). Until that read is made sublinear (mirrors the
/// `list_projected_agenda` gate), this stays gated so the green tier isn't
/// blocked by a known, tracked perf gap.
///
/// It gets a dedicated gate so that enabling `SLO_INCLUDE_PROBLEM` to measure
/// the #2508/#2585 cache and MostLinked probes does not also un-gate this
/// permanently-over-budget bench — which would both saturate the bench pool
/// (`PoolTimedOut`) and breach the budget, guaranteeing a red job every time
/// someone gathers those measurements.
///
/// Phase 2 §B.1 gate for `history_bench::bench_revert_ops_50op`; `revert` is
/// bulk-write but user-initiated (Cmd+Z over a selection), so it belongs in
/// the interactive tier once its read path is optimized.
fn bench_revert_ops_50op_at_100k(c: &mut Criterion) {
    const BUDGET_MS: f64 = 200.0;
    const TOTAL_OPS: usize = 100_000;

    if revert_gate_skipped("revert_ops (50op) @ 100K") {
        return;
    }

    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "slo_revert_ops"));
    let materializer = rt.block_on(async { Materializer::new(pool.clone()) });
    let (_page_id, _block_id, last_seq) = rt.block_on(seed_single_page_history(&pool, TOTAL_OPS));

    // Most-recent-50 ops = [last_seq - 49 .. last_seq], all edit_block
    // against the same child (see `seed_single_page_history` doc).
    let ops: Vec<OpRef> = (0..50)
        .map(|i| OpRef {
            device_id: HISTORY_BENCH_DEVICE.to_string(),
            seq: last_seq - i,
        })
        .collect();

    let mut group = c.benchmark_group("interactive_slo");
    group.sample_size(SAMPLE_SIZE);
    let acc = Acc::new();
    let acc_for_bench = acc.clone();

    {
        let pool_outer = pool.clone();
        group.bench_function("revert_ops_50op_at_100k", move |b| {
            let acc = acc_for_bench.clone();
            let pool = pool_outer.clone();
            let ops = ops.clone();
            let materializer_ref = &materializer;
            b.to_async(&rt).iter_custom(move |iters| {
                let pool = pool.clone();
                let ops = ops.clone();
                let acc = acc.clone();
                async move {
                    let start = Instant::now();
                    for _ in 0..iters {
                        let _ = revert_ops_inner(
                            &pool,
                            HISTORY_BENCH_DEVICE,
                            materializer_ref,
                            ops.clone(),
                        )
                        .await
                        .unwrap();
                    }
                    let elapsed = start.elapsed();
                    acc.record(elapsed, iters);
                    elapsed
                }
            });
        });
    }
    group.finish();

    assert_under_budget("revert_ops (50op) @ 100K", &acc, BUDGET_MS);
}

// ---------------------------------------------------------------------------
// Positional undo and page History on an op log spread over many pages: both
// filter `op_log` with one predicate whose attachment arm the `block_id` index
// cannot serve, so their cost follows the whole log, not the page.
// ---------------------------------------------------------------------------

/// The op-log-spread vault: this many pages of [`SPREAD_CHILDREN_PER_PAGE`]
/// children, [`FIXTURE_SIZE`] blocks.
const SPREAD_PAGES: usize = 1_000;
const SPREAD_CHILDREN_PER_PAGE: usize = 99;

/// Seeded ops sit this far apart, past [`SPREAD_UNDO_WINDOW_MS`], so every
/// positional undo group holds one op.
const SPREAD_OP_SPACING_MS: i64 = 1_000;

/// `UNDO_GROUP_WINDOW_MS` in `src/lib/constants.ts`, the window the frontend
/// passes to `undo_page_group`.
const SPREAD_UNDO_WINDOW_MS: i64 = 500;

/// The undo page's ops, spread evenly through the log: more than Criterion's
/// warm-up and samples reverse at one op per call, so no timed call meets an
/// empty group.
const SPREAD_UNDO_PAGE_OPS: usize = 2_500;

/// The undo page's children: its oldest ops create them with content and the
/// rest edit them, so every timed undo reverses an edit to a prior text.
const SPREAD_UNDO_PAGE_EDITED: usize = 10;

/// The sparse page's ops, spread evenly through the log: fewer than one
/// History page, so its first page cannot stop early.
const SPREAD_SPARSE_PAGE_OPS: usize = 40;

/// The dense page's ops: every other op of the newest `2 *` this many.
const SPREAD_DENSE_PAGE_OPS: usize = 200;

/// One op in this many is an attachment delete or rename (no `block_id`, as
/// production writes them), for the predicate's attachment arm to evaluate; its
/// `add_attachment` sits a quarter of this many ops earlier on a background page.
const SPREAD_ATTACHMENT_EVERY: usize = 200;

/// The History panel's page size.
const SPREAD_HISTORY_PAGE_SIZE: usize = 50;

/// The measured pages; every page from [`SPREAD_FIRST_BACKGROUND_PAGE`] on
/// takes the background ops.
const SPREAD_UNDO_PAGE: usize = 0;
const SPREAD_SPARSE_PAGE: usize = 1;
const SPREAD_DENSE_PAGE: usize = 2;
const SPREAD_FIRST_BACKGROUND_PAGE: usize = 3;

fn spread_page_id(p: usize) -> String {
    format!("01SPRDPG{p:018}")
}

fn spread_child_id(p: usize, c: usize) -> String {
    format!("01SPRDCH{p:014}{c:04}")
}

fn spread_background_block(n: usize) -> String {
    let pages = SPREAD_PAGES - SPREAD_FIRST_BACKGROUND_PAGE;
    spread_child_id(
        SPREAD_FIRST_BACKGROUND_PAGE + n % pages,
        (n / pages) % SPREAD_CHILDREN_PER_PAGE,
    )
}

/// One spread `op_log` row: `(op_type, payload, block_id, attachment_id)`.
type SpreadOp = (&'static str, String, Option<String>, Option<String>);

fn spread_edit(block: String, text: &str) -> SpreadOp {
    let payload = format!(r#"{{"block_id":"{block}","to_text":"{text}","prev_edit":null}}"#);
    ("edit_block", payload, Some(block), None)
}

/// The op at `seq` (from 1) of a `total`-op spread log. The roles take
/// disjoint seqs; `seed_oplog_spread_vault` asserts each role's count.
fn spread_op(seq: usize, total: usize) -> SpreadOp {
    let undo_stride = total / SPREAD_UNDO_PAGE_OPS;
    let sparse_stride = total / SPREAD_SPARSE_PAGE_OPS;
    let attachment = seq / SPREAD_ATTACHMENT_EVERY;
    let attachment_id = format!("01SPRDAT{attachment:018}");
    if seq > total - 2 * SPREAD_DENSE_PAGE_OPS && seq.is_multiple_of(2) {
        let block = spread_child_id(SPREAD_DENSE_PAGE, seq % SPREAD_CHILDREN_PER_PAGE);
        spread_edit(block, &format!("dense-{seq}"))
    } else if seq % undo_stride == 1 {
        let j = seq / undo_stride;
        let c = j % SPREAD_UNDO_PAGE_EDITED;
        let block = spread_child_id(SPREAD_UNDO_PAGE, c);
        if j < SPREAD_UNDO_PAGE_EDITED {
            let page = spread_page_id(SPREAD_UNDO_PAGE);
            let payload = format!(
                r#"{{"block_id":"{block}","block_type":"content","parent_id":"{page}","position":{},"content":"undo-{j}"}}"#,
                c + 1
            );
            ("create_block", payload, Some(block), None)
        } else {
            spread_edit(block, &format!("undo-{j}"))
        }
    } else if seq % sparse_stride == 3 {
        let block = spread_child_id(SPREAD_SPARSE_PAGE, seq / sparse_stride);
        spread_edit(block, &format!("sparse-{seq}"))
    } else if seq % SPREAD_ATTACHMENT_EVERY == SPREAD_ATTACHMENT_EVERY / 4 + 1 {
        let block = spread_background_block(attachment);
        let payload = format!(
            r#"{{"attachment_id":"{attachment_id}","block_id":"{block}","mime_type":"text/plain","filename":"file-{attachment}.txt","size_bytes":1,"fs_path":"attachments/{attachment_id}"}}"#
        );
        ("add_attachment", payload, Some(block), Some(attachment_id))
    } else if seq % SPREAD_ATTACHMENT_EVERY == SPREAD_ATTACHMENT_EVERY / 2 + 1 {
        let (op_type, payload) = if attachment.is_multiple_of(2) {
            let payload = format!(
                r#"{{"attachment_id":"{attachment_id}","fs_path":"attachments/{attachment_id}","filename":"file-{attachment}.txt"}}"#
            );
            ("delete_attachment", payload)
        } else {
            let payload = format!(
                r#"{{"attachment_id":"{attachment_id}","old_filename":"file-{attachment}.txt","new_filename":"renamed-{attachment}.txt"}}"#
            );
            ("rename_attachment", payload)
        };
        (op_type, payload, None, Some(attachment_id))
    } else {
        spread_edit(spread_background_block(seq), &format!("edit-{seq}"))
    }
}

/// The op-log-spread vault with a `total_ops`-op log laid out by [`spread_op`],
/// one device, [`SPREAD_OP_SPACING_MS`] apart. Every block joins
/// [`SLO_SPACE_ID`], and the production `space` write hydrates the undo page
/// into the space's Loro engine, so its undos take the engine path. Returns the
/// undo, sparse and dense pages.
async fn seed_oplog_spread_vault(
    pool: &SqlitePool,
    materializer: &Materializer,
    total_ops: usize,
) -> [String; 3] {
    const OPS_PER_STATEMENT: usize = 1_000;
    let mut tx = pool.begin().await.unwrap();
    let blocks_sql = format!(
        "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id) VALUES {}",
        vec!["(?, ?, ?, ?, ?, ?)"; 1 + SPREAD_CHILDREN_PER_PAGE].join(", ")
    );
    for p in 0..SPREAD_PAGES {
        let page = spread_page_id(p);
        let mut blocks = sqlx::query(sqlx::AssertSqlSafe(blocks_sql.as_str()))
            .bind(page.clone())
            .bind("page")
            .bind(format!("Spread page {p}"))
            .bind(None::<String>)
            .bind(p as i64 + 1)
            .bind(page.clone());
        for c in 0..SPREAD_CHILDREN_PER_PAGE {
            blocks = blocks
                .bind(spread_child_id(p, c))
                .bind("content")
                .bind(format!("Spread block {c} of page {p}"))
                .bind(Some(page.clone()))
                .bind(c as i64 + 1)
                .bind(page.clone());
        }
        blocks.execute(&mut *tx).await.unwrap();
    }
    for start in (1..=total_ops).step_by(OPS_PER_STATEMENT) {
        let seqs = start..=(start + OPS_PER_STATEMENT - 1).min(total_ops);
        let ops_sql = format!(
            "INSERT INTO op_log \
             (device_id, seq, hash, op_type, payload, created_at, block_id, attachment_id) \
             VALUES {}",
            vec!["(?, ?, 'fakehash', ?, ?, ?, ?, ?)"; seqs.clone().count()].join(", ")
        );
        let mut ops = sqlx::query(sqlx::AssertSqlSafe(ops_sql.as_str()));
        for seq in seqs {
            let (op_type, payload, block_id, attachment_id) = spread_op(seq, total_ops);
            ops = ops
                .bind(HISTORY_BENCH_DEVICE)
                .bind(seq as i64)
                .bind(op_type)
                .bind(payload)
                .bind(SLO_BASE_TS_MS + seq as i64 * SPREAD_OP_SPACING_MS)
                .bind(block_id)
                .bind(attachment_id);
        }
        ops.execute(&mut *tx).await.unwrap();
    }
    tx.commit().await.unwrap();
    assign_all_to_slo_space(pool).await;
    let pages = [SPREAD_UNDO_PAGE, SPREAD_SPARSE_PAGE, SPREAD_DENSE_PAGE].map(spread_page_id);
    agaric_lib::commands::set_property_inner(
        pool,
        HISTORY_BENCH_DEVICE,
        materializer,
        pages[0].clone().into(),
        "space".into(),
        None,
        None,
        None,
        Some(SLO_SPACE_ID.into()),
        None,
        None,
    )
    .await
    .unwrap();
    materializer.flush_background().await.unwrap();

    // Untimed shape probe: a role that lost seqs to another changes what the
    // probes time, and an attachment op without its add leaves the attachment
    // arm's second EXISTS nothing to find.
    for (page, ops) in pages.iter().zip([
        SPREAD_UNDO_PAGE_OPS,
        SPREAD_SPARSE_PAGE_OPS,
        SPREAD_DENSE_PAGE_OPS,
    ]) {
        let owned: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM op_log \
             WHERE block_id IN (SELECT id FROM blocks WHERE page_id = ?1 AND id <> ?1)",
        )
        .bind(page)
        .fetch_one(pool)
        .await
        .unwrap();
        assert_eq!(
            owned, ops as i64,
            "op-log-spread vault @ {total_ops} ops: page {page} must own exactly its seeded ops"
        );
    }
    let (attachment_ops, unpaired): (i64, i64) = sqlx::query_as(
        "SELECT COUNT(*), \
                SUM(NOT EXISTS (SELECT 1 FROM op_log a WHERE a.op_type = 'add_attachment' \
                    AND a.attachment_id = e.attachment_id AND a.seq < e.seq)) \
         FROM op_log e WHERE e.op_type IN ('delete_attachment', 'rename_attachment')",
    )
    .fetch_one(pool)
    .await
    .unwrap();
    assert_eq!(
        (attachment_ops, unpaired),
        ((total_ops / SPREAD_ATTACHMENT_EVERY) as i64, 0),
        "op-log-spread vault @ {total_ops} ops: one attachment delete or rename per \
         {SPREAD_ATTACHMENT_EVERY} ops, each after its add_attachment"
    );
    pages
}

/// Positional undo (`undo_page_group`, the frontend's fallback when its stack
/// holds no refs for the page) and the History panel's first page, on the
/// op-log-spread vault with a `total_ops`-op log. History reads a page with
/// recent ops (dense) and one with fewer ops than a page (sparse); undo reverses
/// one op of the undo page per call, each older than the last. The History
/// probes run first, so the undo ops are not in the log they read. Measurement
/// only: no budget until `bench-slo` has measured them.
fn time_oplog_spread_probes(c: &mut Criterion, total_ops: usize) {
    let scale = format!("{}K ops", total_ops / 1_000);
    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, &format!("slo_oplog_spread_{total_ops}")));
    let materializer = rt.block_on(async { Materializer::new(pool.clone()) });
    let [undo_page, sparse_page, dense_page] =
        rt.block_on(seed_oplog_spread_vault(&pool, &materializer, total_ops));
    let scope = SpaceScope::Active(SpaceId::from_trusted(SLO_SPACE_ID));
    let history = &|page: String| {
        let pool = pool.clone();
        let scope = scope.clone();
        async move {
            agaric_lib::commands::list_page_history_inner(
                &pool,
                page,
                None,
                &scope,
                None,
                Some(SPREAD_HISTORY_PAGE_SIZE as i64),
            )
            .await
            .unwrap()
        }
    };

    // Untimed shape probe: the dense page fills a page and has more,
    // the sparse page returns all of its ops on one.
    let (dense, sparse) = rt.block_on(async {
        (
            history(dense_page.clone()).await,
            history(sparse_page.clone()).await,
        )
    });
    assert_eq!(
        (dense.items.len(), dense.next_cursor.is_some()),
        (SPREAD_HISTORY_PAGE_SIZE, true),
        "list_page_history (dense page) @ {scale}: a full first page with a next cursor"
    );
    assert_eq!(
        (sparse.items.len(), sparse.next_cursor.is_some()),
        (SPREAD_SPARSE_PAGE_OPS, false),
        "list_page_history (sparse page) @ {scale}: every op of the page, no next cursor"
    );

    let (dense_acc, sparse_acc, undo_acc) = (Acc::new(), Acc::new(), Acc::new());
    let fallbacks = agaric_lib::materializer::sql_only_fallback_count();
    let (pool_ref, materializer_ref, undo_page_ref) = (&pool, &materializer, &undo_page);
    let mut group = c.benchmark_group("interactive_slo");
    group.sample_size(SAMPLE_SIZE);
    for (density, page, acc) in [
        ("dense", &dense_page, &dense_acc),
        ("sparse", &sparse_page, &sparse_acc),
    ] {
        group.bench_function(
            format!("list_page_history_{density}_page_{total_ops}_ops"),
            |b| {
                b.to_async(&rt).iter_custom(|iters| async move {
                    let start = Instant::now();
                    for _ in 0..iters {
                        history(page.clone()).await;
                    }
                    let elapsed = start.elapsed();
                    acc.record(elapsed, iters);
                    elapsed
                });
            },
        );
    }
    group.bench_function(format!("undo_page_group_positional_{total_ops}_ops"), |b| {
        let acc = &undo_acc;
        b.to_async(&rt).iter_custom(|iters| async move {
            let start = Instant::now();
            for _ in 0..iters {
                agaric_lib::commands::undo_page_group_inner(
                    pool_ref,
                    HISTORY_BENCH_DEVICE,
                    materializer_ref,
                    undo_page_ref.clone(),
                    0,
                    SPREAD_UNDO_WINDOW_MS,
                )
                .await
                .unwrap();
            }
            let elapsed = start.elapsed();
            acc.record(elapsed, iters);
            elapsed
        });
    });
    group.finish();

    let undone: i64 = rt.block_on(async {
        sqlx::query_scalar(
            "SELECT COUNT(*) FROM op_log \
             WHERE is_undo = 1 AND block_id IN (SELECT id FROM blocks WHERE page_id = ?)",
        )
        .bind(&undo_page)
        .fetch_one(&pool)
        .await
        .unwrap()
    });
    assert_eq!(
        u64::try_from(undone).unwrap(),
        undo_acc.iters(),
        "undo_page_group @ {scale}: every timed call must reverse exactly one op (#3304)"
    );
    assert!(
        undo_acc.iters() <= (SPREAD_UNDO_PAGE_OPS - SPREAD_UNDO_PAGE_EDITED) as u64,
        "undo_page_group @ {scale}: {} timed calls reversed past the undo page's edits; \
         raise SPREAD_UNDO_PAGE_OPS",
        undo_acc.iters()
    );
    assert_eq!(
        agaric_lib::materializer::sql_only_fallback_count(),
        fallbacks,
        "undo_page_group @ {scale}: the timed undos must take the engine path, not the \
         SQL-only fallback"
    );

    report_measurement_only(
        &format!("list_page_history (dense page) @ {scale} / 100K blocks"),
        &dense_acc,
    );
    report_measurement_only(
        &format!("list_page_history (sparse page) @ {scale} / 100K blocks"),
        &sparse_acc,
    );
    report_measurement_only(
        &format!("undo_page_group (positional fallback) @ {scale} / 100K blocks"),
        &undo_acc,
    );
}

fn bench_oplog_spread_100k_ops(c: &mut Criterion) {
    time_oplog_spread_probes(c, 100_000);
}

fn bench_oplog_spread_300k_ops(c: &mut Criterion) {
    time_oplog_spread_probes(c, 300_000);
}

/// `list_page_links` — graph-view roll-up, read for one space: the only form
/// the graph sends, and since #5415 the only one the command has. Budget:
/// 200 ms @ 100K. The scoped read that checked both endpoints of every edge
/// against the space's pages was over budget on this fixture; it now ranges
/// `page_link_cache.space_id` and is green again. The fixture stamps
/// every block's space before the rebuild that copies it into the cache.
fn bench_list_page_links(c: &mut Criterion) {
    const BUDGET_MS: f64 = 200.0;

    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "slo_page_links"));
    rt.block_on(seed_pages_with_links(&pool, FIXTURE_SIZE));
    rt.block_on(assign_all_to_slo_space(&pool));
    // The fixture seeds `block_links` directly,
    // bypassing the materializer's per-`ReindexBlockLinks` rollup. Run
    // a single `rebuild_page_link_cache` so the read path can hit the
    // cache (the production hot path is populated incrementally; this
    // wholesale rebuild is the same code FULL_CACHE_REBUILD_TASKS runs
    // on delete/restore/purge, just hoisted to fixture time).
    rt.block_on(agaric_store::cache::rebuild_page_link_cache(&pool))
        .unwrap();

    let observed = rt
        .block_on(list_page_links_inner(
            &pool,
            &SpaceScope::Active(SpaceId::from_trusted(SLO_SPACE_ID)),
            None,
        ))
        .unwrap();
    assert_eq!(
        observed.edges.len(),
        PAGE_LINKS_EDGE_CAP,
        "list_page_links @ 100K: untimed probe must fill the exact production cap (#3304)"
    );
    assert_eq!(
        observed.total,
        i64::try_from(FIXTURE_SIZE * 3).unwrap(),
        "list_page_links @ 100K: untimed probe must observe all three edges per fixture page (#3304)"
    );
    assert!(
        observed.truncated,
        "list_page_links @ 100K: fixture must exercise the truncated response shape (#3304)"
    );

    let mut group = c.benchmark_group("interactive_slo");
    group.sample_size(SAMPLE_SIZE);
    let acc = Acc::new();
    let acc_for_bench = acc.clone();

    group.bench_function("list_page_links_100k", move |b| {
        let acc = acc_for_bench.clone();
        let pool = pool.clone();
        b.to_async(&rt).iter_custom(move |iters| {
            let pool = pool.clone();
            let acc = acc.clone();
            async move {
                let start = Instant::now();
                for _ in 0..iters {
                    // Returns `PageLinksResponse` — the edge set is
                    // capped at PAGE_LINKS_EDGE_CAP (count-then-cap), so at
                    // 100K this measures the capped read + true-total COUNT.
                    let _ = list_page_links_inner(
                        &pool,
                        &SpaceScope::Active(SpaceId::from_trusted(SLO_SPACE_ID)),
                        None,
                    )
                    .await
                    .unwrap();
                }
                let elapsed = start.elapsed();
                acc.record(elapsed, iters);
                elapsed
            }
        });
    });
    group.finish();

    assert_under_budget("list_page_links @ 100K", &acc, BUDGET_MS);
}

/// `list_projected_agenda` — the steady-state WARM-CACHE read.
///
/// **History.** Was ~620 ms as an O(n×m) in-memory expansion, then improved
/// by the date-overlap prefilter but still straddled the 200 ms budget
/// on runner variance (181 / 216 ms same-week), so it lived behind
/// `SLO_INCLUDE_PROBLEM`. The root cause was that this bench measured the
/// COLD-cache on-the-fly fallback: it seeded repeating blocks but never
/// populated `projected_agenda_cache`, so every iteration re-ran the full
/// recurrence expansion.
///
/// **#2601.** Production keeps the cache warm via the materializer, so the
/// real interactive read is a bounded index scan over the near-term window —
/// NOT recurrence expansion. This bench measures that path: it rebuilds
/// the cache once (expansion happens here, off the interactive path), then
/// times a 7-day query anchored at `today` that sits inside the guaranteed
/// materialization horizon, so it is served purely from the cache. Because
/// the read is O(window) rather than O(repeating_blocks × horizon), it clears
/// the budget with margin at every fixture size — hence the graduation to the
/// green tier (hard `assert_under_budget`, ungated).
///
/// **#3160.** …except it did not, until this issue. The fixture seeded base
/// dates in the FUTURE, and a base-anchored rule projects only the
/// occurrences AFTER its base, so the 9.1M-row cache held 0 rows inside the
/// measured window. Every iteration fell through the empty-cache probe to the
/// on-the-fly projector, and the "O(window) cache read" was in fact the
/// O(vault) expansion — hence a measurement that scaled perfectly linearly
/// with fixture size (0.20 / 1.68 / 12.99 / 133.75 ms) and sat over budget on
/// CI runners. Two things changed: `seed_repeating_blocks` now bases in the
/// past so the window really is served from the cache, and
/// `list_projected_agenda_inner` no longer answers an empty-but-complete
/// window with a full expansion. The remaining cost is the cache read itself,
/// which migration 0104's `(projected_date, block_id, source)` index turns
/// from a sort of every row sharing the window's first date into an
/// index-ordered scan of one page.
///
/// The recurrence grammar itself (sticky monthly clamp, `.+`/`++`
/// today-anchored catch-up, 10K safety bound) is still stateful Rust and thus
/// un-pushable into SQL; #2601's win is moving that expansion to write time
/// behind a bounded horizon, not translating it to a CTE.
///
/// Budget: 10 ms at every size.
fn bench_list_projected_agenda(c: &mut Criterion) {
    const BUDGET_MS: f64 = 10.0;

    // Near-term query window anchored at the device `today` the rebuild also
    // anchors to, so every seeded block's projected occurrences land in the
    // cache and are read by index (inside the guaranteed horizon).
    let today = chrono::Local::now().date_naive();
    let start_str = today.format("%Y-%m-%d").to_string();
    let end_str = (today + chrono::Duration::days(6))
        .format("%Y-%m-%d")
        .to_string();

    // #2601 acceptance: exercise the full scaling ladder, not just 100K.
    // The warm-cache read is O(window), so latency stays flat across sizes.
    for &size in &[100usize, 1_000, 10_000, 100_000] {
        let rt = Runtime::new().unwrap();
        let dir = TempDir::new().unwrap();
        let pool = rt.block_on(fresh_pool(&dir, "slo_projected_agenda"));
        rt.block_on(seed_repeating_blocks(&pool, size));
        rt.block_on(assign_all_to_slo_space(&pool));
        // Warm the cache — recurrence expansion happens HERE, off the read
        // path — so the timed loop below is a pure index scan.
        rt.block_on(async {
            rebuild_projected_agenda_cache(&pool).await.unwrap();
        });

        // Assert the fixture actually feeds the path under test.
        // This bench used to measure an empty window: the cache held 9.1M
        // rows and not one of them was in range, so the timed call was really
        // the on-the-fly fallback returning nothing. A read that returns no
        // rows is fast for the wrong reason, and neither the budget assertion
        // nor the `--test` smoke gate could tell. Each seeded block projects
        // exactly one occurrence into the 7-day window, so the page must hold
        // `min(size, limit)` rows — which pins the fixture to the warm-cache
        // read this bench claims to measure.
        rt.block_on(async {
            let page = list_projected_agenda_inner(
                &pool,
                start_str.clone(),
                end_str.clone(),
                None,
                Some(200),
                &SpaceScope::Active(SpaceId::from_trusted(SLO_SPACE_ID)),
            )
            .await
            .unwrap();
            assert_eq!(
                page.items.len(),
                size.min(200),
                "list_projected_agenda @ {size}: fixture must fill the page from \
                 projected_agenda_cache — an empty/short window measures the \
                 wrong path (#3160)"
            );
        });

        let mut group = c.benchmark_group("interactive_slo");
        group.sample_size(SAMPLE_SIZE);
        let acc = Acc::new();
        let acc_for_bench = acc.clone();
        let start_owned = start_str.clone();
        let end_owned = end_str.clone();

        group.bench_function(format!("list_projected_agenda_{size}"), move |b| {
            let acc = acc_for_bench.clone();
            let pool = pool.clone();
            let start_str = start_owned.clone();
            let end_str = end_owned.clone();
            b.to_async(&rt).iter_custom(move |iters| {
                let pool = pool.clone();
                let start_str = start_str.clone();
                let end_str = end_str.clone();
                let acc = acc.clone();
                async move {
                    let start = Instant::now();
                    for _ in 0..iters {
                        let _ = list_projected_agenda_inner(
                            &pool,
                            start_str.clone(),
                            end_str.clone(),
                            None,
                            Some(200),
                            &SpaceScope::Active(SpaceId::from_trusted(SLO_SPACE_ID)),
                        )
                        .await
                        .unwrap();
                    }
                    let elapsed = start.elapsed();
                    acc.record(elapsed, iters);
                    elapsed
                }
            });
        });
        group.finish();

        assert_under_budget(&format!("list_projected_agenda @ {size}"), &acc, BUDGET_MS);
    }
}

/// `list_projected_agenda` for one PAST day — the Due panel on a past journal
/// page. Before #5421 any `range_start < today` expanded every
/// repeating block on the fly; the rebuild now also materializes the
/// `BACKWARD_WINDOW_DAYS` before its reference date, so a day inside that
/// window is the same index scan as the forward read above. Budget: 5 ms.
fn bench_list_projected_agenda_past_day(c: &mut Criterion) {
    const BUDGET_MS: f64 = 5.0;

    // `seed_repeating_blocks` bases block `i` at `today - k`, `k = i % 30 + 1`,
    // weekly. `today - 10` is an occurrence of the bases `k = 17` and `k = 24`
    // (`k - 10` a positive multiple of 7), enough rows that the page is full.
    let day = (chrono::Local::now().date_naive() - chrono::Duration::days(10))
        .format("%Y-%m-%d")
        .to_string();

    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "slo_projected_agenda_past_day"));
    rt.block_on(seed_repeating_blocks(&pool, FIXTURE_SIZE));
    rt.block_on(assign_all_to_slo_space(&pool));
    rt.block_on(async {
        rebuild_projected_agenda_cache(&pool).await.unwrap();
    });

    rt.block_on(async {
        let page = list_projected_agenda_inner(
            &pool,
            day.clone(),
            day.clone(),
            None,
            Some(200),
            &SpaceScope::Active(SpaceId::from_trusted(SLO_SPACE_ID)),
        )
        .await
        .unwrap();
        assert_eq!(
            page.items.len(),
            200,
            "list_projected_agenda past day @ 100K: fixture must fill the page"
        );
        assert!(
            page.items.iter().all(|e| e.projected_date == day),
            "list_projected_agenda past day @ 100K: every row must be on {day}"
        );
    });

    let mut group = c.benchmark_group("interactive_slo");
    group.sample_size(SAMPLE_SIZE);
    let acc = Acc::new();
    let acc_for_bench = acc.clone();

    group.bench_function("list_projected_agenda_past_day_100000", move |b| {
        let acc = acc_for_bench.clone();
        let pool = pool.clone();
        let day = day.clone();
        b.to_async(&rt).iter_custom(move |iters| {
            let pool = pool.clone();
            let day = day.clone();
            let acc = acc.clone();
            async move {
                let start = Instant::now();
                for _ in 0..iters {
                    let _ = list_projected_agenda_inner(
                        &pool,
                        day.clone(),
                        day.clone(),
                        None,
                        Some(200),
                        &SpaceScope::Active(SpaceId::from_trusted(SLO_SPACE_ID)),
                    )
                    .await
                    .unwrap();
                }
                let elapsed = start.elapsed();
                acc.record(elapsed, iters);
                elapsed
            }
        });
    });
    group.finish();

    assert_under_budget("list_projected_agenda past day @ 100K", &acc, BUDGET_MS);
}

/// A free-form key every fixture block carries: a reserved key would route to
/// a `blocks` column, and 0088's CHECK keeps it out of `block_properties`.
const QBP_BROAD_KEY: &str = "slo_qbp_status";
const QBP_COMMON_VALUE: &str = "common";
const QBP_RARE_VALUE: &str = "rare";
const QBP_RARE_BLOCKS: usize = 20;
const QBP_PAGE_SIZE: usize = 50;

/// The 100K space fixture with `QBP_BROAD_KEY` on every block, valued
/// `QBP_RARE_VALUE` on 20 blocks spread across the id range and
/// `QBP_COMMON_VALUE` on the rest. Returns the 20 rare ids in id order.
async fn seed_query_by_property_fixture(pool: &SqlitePool) -> Vec<String> {
    let ids = seed_blocks_bulk(pool, FIXTURE_SIZE).await;
    assign_all_to_slo_space(pool).await;
    sqlx::query(
        "INSERT INTO block_properties (block_id, key, value_text) \
         SELECT id, ?, ? FROM blocks WHERE id <> ?",
    )
    .bind(QBP_BROAD_KEY)
    .bind(QBP_COMMON_VALUE)
    .bind(SLO_SPACE_ID)
    .execute(pool)
    .await
    .unwrap();
    let rare_ids: Vec<String> = ids
        .into_iter()
        .step_by(FIXTURE_SIZE / QBP_RARE_BLOCKS)
        .collect();
    for id in &rare_ids {
        sqlx::query("UPDATE block_properties SET value_text = ? WHERE block_id = ? AND key = ?")
            .bind(QBP_RARE_VALUE)
            .bind(id)
            .bind(QBP_BROAD_KEY)
            .execute(pool)
            .await
            .unwrap();
    }
    rare_ids
}

/// `query_by_property` — a key every one of 100K blocks carries, filtered to a
/// value 20 of them hold. Budget: 1 ms.
fn bench_query_by_property_selective_value(c: &mut Criterion) {
    const BUDGET_MS: f64 = 1.0;

    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "slo_query_by_property"));
    let rare_ids = rt.block_on(seed_query_by_property_fixture(&pool));
    let scope = SpaceScope::Active(SpaceId::from_trusted(SLO_SPACE_ID));

    let observed = rt
        .block_on(query_by_property_inner(
            &pool,
            QBP_BROAD_KEY.to_owned(),
            Some(QBP_RARE_VALUE.to_owned()),
            None,
            None,
            None,
            Some(QBP_PAGE_SIZE as i64),
            &scope,
            None,
            false,
            None,
            None,
            None,
            None,
        ))
        .unwrap();
    let observed_ids: Vec<&str> = observed.items.iter().map(|row| row.id.as_str()).collect();
    assert_eq!(
        observed_ids, rare_ids,
        "query_by_property @ 100K: untimed probe must return exactly the 20 rare-valued blocks in id order (#3304)"
    );
    assert!(
        !observed.has_more,
        "query_by_property @ 100K: 20 matches fit one page of 50 (#3304)"
    );

    let mut group = c.benchmark_group("interactive_slo");
    group.sample_size(SAMPLE_SIZE);
    let acc = Acc::new();
    let acc_for_bench = acc.clone();

    group.bench_function("query_by_property_selective_value_100k", move |b| {
        let acc = acc_for_bench.clone();
        let pool = pool.clone();
        let scope = scope.clone();
        b.to_async(&rt).iter_custom(move |iters| {
            let pool = pool.clone();
            let scope = scope.clone();
            let acc = acc.clone();
            async move {
                let start = Instant::now();
                for _ in 0..iters {
                    let _ = query_by_property_inner(
                        &pool,
                        QBP_BROAD_KEY.to_owned(),
                        Some(QBP_RARE_VALUE.to_owned()),
                        None,
                        None,
                        None,
                        Some(QBP_PAGE_SIZE as i64),
                        &scope,
                        None,
                        false,
                        None,
                        None,
                        None,
                        None,
                    )
                    .await
                    .unwrap();
                }
                let elapsed = start.elapsed();
                acc.record(elapsed, iters);
                elapsed
            }
        });
    });
    group.finish();

    assert_under_budget(
        "query_by_property (broad key, value on 20 blocks) @ 100K",
        &acc,
        BUDGET_MS,
    );
}

// Each starts at the 30 ms list tier; if a warm run is over, measured × 2, never > 200 ms.
const TAGS_1K_BUDGET_MS: f64 = 30.0;
const TAGS_10K_BUDGET_MS: f64 = 64.0;
const SEARCH_SHORT_BUDGET_MS: f64 = 30.0;
const SEARCH_WORD_BUDGET_MS: f64 = 10.0;

/// `list_all_tags_in_space` — the Tags view's open read of `tags_cache`, with
/// `n_tags` tags spread round-robin over the 100K blocks.
fn time_list_all_tags_in_space(c: &mut Criterion, n_tags: usize, budget_ms: f64) {
    let cmd = format!("list_all_tags_in_space ({}K tags) @ 100K", n_tags / 1_000);
    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, &format!("slo_list_all_tags_{n_tags}")));
    let ids = rt.block_on(seed_blocks_bulk(&pool, FIXTURE_SIZE));
    let tag_ids = rt.block_on(seed_tags_with_usage(&pool, &ids, n_tags));
    rt.block_on(assign_all_to_slo_space(&pool));
    rt.block_on(rebuild_tags_cache(&pool)).unwrap();

    let usage = (FIXTURE_SIZE / n_tags) as i64;
    let mut expected: Vec<(String, String, i64)> = tag_ids
        .into_iter()
        .enumerate()
        .map(|(i, id)| (format!("tag{i}"), id, usage))
        .collect();
    expected.sort_unstable();
    let observed: Vec<(String, String, i64)> = rt
        .block_on(list_all_tags_in_space_inner(&pool, SLO_SPACE_ID))
        .unwrap()
        .into_iter()
        .map(|row| (row.name, row.tag_id, row.usage_count))
        .collect();
    assert_eq!(
        observed, expected,
        "{cmd}: untimed probe must return every seeded tag, by name, with its usage (#3304)"
    );

    let mut group = c.benchmark_group("interactive_slo");
    group.sample_size(SAMPLE_SIZE);
    let acc = Acc::new();
    let acc_for_bench = acc.clone();

    group.bench_function(
        format!("list_all_tags_in_space_{n_tags}_tags_100k"),
        move |b| {
            let acc = acc_for_bench.clone();
            let pool = pool.clone();
            b.to_async(&rt).iter_custom(move |iters| {
                let pool = pool.clone();
                let acc = acc.clone();
                async move {
                    let start = Instant::now();
                    for _ in 0..iters {
                        let _ = list_all_tags_in_space_inner(&pool, SLO_SPACE_ID)
                            .await
                            .unwrap();
                    }
                    let elapsed = start.elapsed();
                    acc.record(elapsed, iters);
                    elapsed
                }
            });
        },
    );
    group.finish();

    assert_under_budget(&cmd, &acc, budget_ms);
}

fn bench_list_all_tags_in_space_1k(c: &mut Criterion) {
    time_list_all_tags_in_space(c, 1_000, TAGS_1K_BUDGET_MS);
}

fn bench_list_all_tags_in_space_10k(c: &mut Criterion) {
    time_list_all_tags_in_space(c, 10_000, TAGS_10K_BUDGET_MS);
}

/// The Search panel fixture. Every `SEARCH_SHORT_STRIDE`-th block reads
/// `Meeting notes {i:06}`: equal length and one hit each, so all 10K share one
/// rank and the first page is the first 50 in id order. `SEARCH_WORD_BLOCKS`
/// other blocks carry `SEARCH_WORD_QUERY`, whose leading trigrams the
/// "placeholder" in every remaining block also carries.
const SEARCH_SHORT_QUERY: &str = "mee";
const SEARCH_SHORT_STRIDE: usize = 10;
const SEARCH_WORD_QUERY: &str = "placeholders";
const SEARCH_WORD_BLOCKS: usize = 20;
const SEARCH_PAGE_SIZE: usize = 50;

/// Returns the short-query and the word-query matches, each in id order.
async fn seed_search_fixture(pool: &SqlitePool) -> (Vec<String>, Vec<String>) {
    let ids = seed_blocks_bulk(pool, FIXTURE_SIZE).await;
    assign_all_to_slo_space(pool).await;
    let word_stride = FIXTURE_SIZE / SEARCH_WORD_BLOCKS;
    let mut short_ids = Vec::new();
    let mut word_ids = Vec::new();
    let mut tx = pool.begin().await.unwrap();
    for (i, id) in ids.into_iter().enumerate() {
        let (content, matches) = if i.is_multiple_of(SEARCH_SHORT_STRIDE) {
            (format!("Meeting notes {i:06}"), &mut short_ids)
        } else if i % word_stride == 1 {
            (
                format!("Renamed the {SEARCH_WORD_QUERY} in block {i}"),
                &mut word_ids,
            )
        } else {
            continue;
        };
        sqlx::query("UPDATE blocks SET content = ? WHERE id = ?")
            .bind(content)
            .bind(&id)
            .execute(&mut *tx)
            .await
            .unwrap();
        matches.push(id);
    }
    tx.commit().await.unwrap();
    rebuild_fts_index(pool).await.unwrap();
    (short_ids, word_ids)
}

/// The Search panel's filter with no tokens: the active space only.
fn slo_search_filter() -> SearchFilter {
    SearchFilter {
        parent_id: None,
        tag_ids: Vec::new(),
        scope: SearchScope::Spaces(vec![SpaceId::from_trusted(SLO_SPACE_ID)]),
        include_page_globs: Vec::new(),
        exclude_page_globs: Vec::new(),
        case_sensitive: false,
        whole_word: false,
        is_regex: false,
        block_type_filter: None,
        state_filter: Vec::new(),
        priority_filter: Vec::new(),
        due_filter: None,
        scheduled_filter: None,
        property_filters: Vec::new(),
        excluded_property_filters: Vec::new(),
        excluded_state_filter: Vec::new(),
        excluded_priority_filter: Vec::new(),
        last_edited: None,
        tags_match_inline_and_inherited: false,
        tag_any_of: Vec::new(),
        excluded_tag_ids: Vec::new(),
        filter_expr: None,
        week_starts_on_sunday: false,
    }
}

/// The first page of `query`, as the Search panel asks for it.
async fn search_first_page(
    pool: &SqlitePool,
    query: &str,
    filter: SearchFilter,
) -> PageResponse<SearchBlockRow> {
    search_blocks_inner(
        pool,
        query.to_owned(),
        None,
        Some(SEARCH_PAGE_SIZE as i64),
        filter,
        None,
    )
    .await
    .unwrap()
}

/// Time `search_first_page` for `query` under `filter`.
fn time_search_blocks(
    c: &mut Criterion,
    rt: &Runtime,
    pool: SqlitePool,
    bench_name: &str,
    query: &'static str,
    filter: SearchFilter,
) -> Acc {
    let mut group = c.benchmark_group("interactive_slo");
    group.sample_size(SAMPLE_SIZE);
    let acc = Acc::new();
    let acc_for_bench = acc.clone();

    group.bench_function(bench_name, move |b| {
        let acc = acc_for_bench.clone();
        let pool = pool.clone();
        let filter = filter.clone();
        b.to_async(rt).iter_custom(move |iters| {
            let pool = pool.clone();
            let acc = acc.clone();
            let filter = filter.clone();
            async move {
                let start = Instant::now();
                for _ in 0..iters {
                    let _ = search_first_page(&pool, query, filter.clone()).await;
                }
                let elapsed = start.elapsed();
                acc.record(elapsed, iters);
                elapsed
            }
        });
    });
    group.finish();
    acc
}

/// `search_blocks` — a 3-character query matching 10K of 100K blocks.
fn bench_search_blocks_short_query(c: &mut Criterion) {
    const CMD: &str = "search_blocks (3-char query, 10K matches) @ 100K";
    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "slo_search_short"));
    let (short_ids, _) = rt.block_on(seed_search_fixture(&pool));

    let observed = rt.block_on(search_first_page(
        &pool,
        SEARCH_SHORT_QUERY,
        slo_search_filter(),
    ));
    let observed_ids: Vec<&str> = observed.items.iter().map(|row| row.id.as_str()).collect();
    assert_eq!(
        observed_ids,
        &short_ids[..SEARCH_PAGE_SIZE],
        "{CMD}: untimed probe must return the first 50 matches in id order (#3304)"
    );
    assert!(
        observed.has_more,
        "{CMD}: 10K matches overflow one page of 50 (#3304)"
    );

    let acc = time_search_blocks(
        c,
        &rt,
        pool,
        "search_blocks_short_query_100k",
        SEARCH_SHORT_QUERY,
        slo_search_filter(),
    );
    assert_under_budget(CMD, &acc, SEARCH_SHORT_BUDGET_MS);
}

/// `search_blocks` — a word query matching 20 of 100K blocks.
fn bench_search_blocks_word_query(c: &mut Criterion) {
    const CMD: &str = "search_blocks (word query, 20 matches) @ 100K";
    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "slo_search_word"));
    let (_, word_ids) = rt.block_on(seed_search_fixture(&pool));

    let observed = rt.block_on(search_first_page(
        &pool,
        SEARCH_WORD_QUERY,
        slo_search_filter(),
    ));
    let mut observed_ids: Vec<&str> = observed.items.iter().map(|row| row.id.as_str()).collect();
    observed_ids.sort_unstable();
    assert_eq!(
        observed_ids, word_ids,
        "{CMD}: untimed probe must return exactly the 20 blocks holding the word (#3304)"
    );
    assert!(
        !observed.has_more,
        "{CMD}: 20 matches fit one page of 50 (#3304)"
    );

    let acc = time_search_blocks(
        c,
        &rt,
        pool,
        "search_blocks_word_query_100k",
        SEARCH_WORD_QUERY,
        slo_search_filter(),
    );
    assert_under_budget(CMD, &acc, SEARCH_WORD_BUDGET_MS);
}

/// `search_blocks` on a term under the trigram floor, which tests each
/// block's indexed text newest first: `re` is in the `SEARCH_WORD_BLOCKS` blocks alone, so
/// the scan reads the whole vault; `ee` is in nearly every block, so it reads
/// one page; and beside `meeting` the term narrows that word's 10K rows.
/// Each budget is the smallest 1-2-5 step at least 3x its `bench-slo` mean, but
/// the rare scan's is held at the 200 ms product target that step would pass.
fn bench_search_blocks_short_terms(c: &mut Criterion) {
    const RARE: &str = "search_blocks (2-char term, 20 matches) @ 100K";
    const COMMON: &str = "search_blocks (2-char term, 100K matches) @ 100K";
    const BESIDE_WORD: &str = "search_blocks (word + 2-char term, 10K candidates) @ 100K";
    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "slo_search_short_terms"));
    let (short_ids, word_ids) = rt.block_on(seed_search_fixture(&pool));
    let page_of = |query| rt.block_on(search_first_page(&pool, query, slo_search_filter()));
    let ids_of = |page: &PageResponse<SearchBlockRow>| -> Vec<String> {
        page.items
            .iter()
            .map(|row| row.id.as_str().to_owned())
            .collect()
    };

    let rare = page_of("re");
    let mut rare_ids = ids_of(&rare);
    rare_ids.sort_unstable();
    assert_eq!(
        rare_ids, word_ids,
        "{RARE}: untimed probe must return exactly the 20 blocks holding the term"
    );
    assert!(!rare.has_more, "{RARE}: 20 matches fit one page of 50");

    let common = page_of("ee");
    let newest: Vec<String> = (FIXTURE_SIZE - SEARCH_PAGE_SIZE..FIXTURE_SIZE)
        .rev()
        .map(|i| format!("SEED{i:020}"))
        .collect();
    assert_eq!(
        ids_of(&common),
        newest,
        "{COMMON}: untimed probe must return the newest 50 blocks"
    );
    assert!(
        common.has_more,
        "{COMMON}: the matches overflow one page of 50"
    );

    let beside_word = page_of("meeting 99");
    let with_99: Vec<&String> = short_ids
        .iter()
        .enumerate()
        .filter(|(k, _)| format!("{:06}", k * SEARCH_SHORT_STRIDE).contains("99"))
        .map(|(_, id)| id)
        .collect();
    assert_eq!(
        ids_of(&beside_word).iter().collect::<Vec<_>>(),
        &with_99[..SEARCH_PAGE_SIZE],
        "{BESIDE_WORD}: untimed probe must return the first 50 meeting blocks holding `99`, in id order"
    );
    assert!(
        beside_word.has_more,
        "{BESIDE_WORD}: the matches overflow one page of 50"
    );

    for (cmd, bench_name, query, budget_ms) in [
        (RARE, "search_blocks_short_term_rare_100k", "re", 200.0),
        (COMMON, "search_blocks_short_term_common_100k", "ee", 2.0),
        (
            BESIDE_WORD,
            "search_blocks_short_term_beside_word_100k",
            "meeting 99",
            100.0,
        ),
    ] {
        let acc = time_search_blocks(c, &rt, pool.clone(), bench_name, query, slo_search_filter());
        assert_under_budget(cmd, &acc, budget_ms);
    }
}

/// The Tags view's "Search everything under #tag": the tag attached
/// to `UNDER_ATTACHED` blocks, inherited by `UNDER_CHILDREN` children of each,
/// and written inline in `UNDER_ATTACHED` more.
const UNDER_TAG_ID: &str = "SLOTAG00000000000000UNDER";
const UNDER_ATTACHED: usize = 100;
const UNDER_CHILDREN: usize = 9;

/// Returns the blocks `under:#tag` matches and the ones `tag:#tag` matches,
/// each newest first, the filter-only scan's `b.id DESC`.
async fn seed_under_tag_fixture(pool: &SqlitePool) -> (Vec<String>, Vec<String>) {
    let ids = seed_blocks_bulk(pool, FIXTURE_SIZE).await;
    assign_all_to_slo_space(pool).await;
    let mut under = Vec::new();
    let mut direct = Vec::new();
    let mut tx = pool.begin().await.unwrap();
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, position) VALUES (?, 'tag', 'under', 1)",
    )
    .bind(UNDER_TAG_ID)
    .execute(&mut *tx)
    .await
    .unwrap();
    let stride = FIXTURE_SIZE / UNDER_ATTACHED;
    for k in 0..UNDER_ATTACHED {
        let parent = &ids[k * stride];
        sqlx::query("INSERT INTO block_tags (block_id, tag_id) VALUES (?, ?)")
            .bind(parent)
            .bind(UNDER_TAG_ID)
            .execute(&mut *tx)
            .await
            .unwrap();
        for child in &ids[k * stride + 1..=k * stride + UNDER_CHILDREN] {
            sqlx::query("UPDATE blocks SET parent_id = ? WHERE id = ?")
                .bind(parent)
                .bind(child)
                .execute(&mut *tx)
                .await
                .unwrap();
            under.push(child.clone());
        }
        let inline = &ids[k * stride + stride / 2];
        sqlx::query("INSERT INTO block_tag_refs (source_id, tag_id) VALUES (?, ?)")
            .bind(inline)
            .bind(UNDER_TAG_ID)
            .execute(&mut *tx)
            .await
            .unwrap();
        for id in [inline, parent] {
            under.push(id.clone());
            direct.push(id.clone());
        }
    }
    tx.commit().await.unwrap();
    agaric_store::tag_inheritance::rebuild_all(pool)
        .await
        .unwrap();
    under.sort_unstable_by(|a, b| b.cmp(a));
    direct.sort_unstable_by(|a, b| b.cmp(a));
    (under, direct)
}

/// `search_blocks` on `under:#tag` alone, the query the Tags view's link
/// opens, beside `tag:#tag` on the same fixture. Measurement only: no budget
/// until `bench-slo` has measured them.
fn bench_search_blocks_under_tag(c: &mut Criterion) {
    const UNDER: &str = "search_blocks (under:#tag, 1.1K of 100K) @ 100K";
    const DIRECT: &str = "search_blocks (tag:#tag, 200 of 100K) @ 100K";
    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "slo_search_under_tag"));
    let (under_ids, direct_ids) = rt.block_on(seed_under_tag_fixture(&pool));
    let tag_filter = |widen: bool| SearchFilter {
        tag_ids: vec![UNDER_TAG_ID.to_owned()],
        tags_match_inline_and_inherited: widen,
        tag_any_of: Vec::new(),
        excluded_tag_ids: Vec::new(),
        filter_expr: None,
        ..slo_search_filter()
    };

    for (cmd, widen, expected) in [(UNDER, true, &under_ids), (DIRECT, false, &direct_ids)] {
        let observed = rt.block_on(search_first_page(&pool, "", tag_filter(widen)));
        let observed_ids: Vec<&str> = observed.items.iter().map(|row| row.id.as_str()).collect();
        assert_eq!(
            observed_ids,
            &expected[..SEARCH_PAGE_SIZE],
            "{cmd}: untimed probe must return the newest 50 matches"
        );
        assert!(
            observed.has_more,
            "{cmd}: the matches overflow one page of 50"
        );
    }

    let acc_direct = time_search_blocks(
        c,
        &rt,
        pool.clone(),
        "search_blocks_tag_100k",
        "",
        tag_filter(false),
    );
    let acc_under = time_search_blocks(
        c,
        &rt,
        pool,
        "search_blocks_under_tag_100k",
        "",
        tag_filter(true),
    );
    report_measurement_only(UNDER, &acc_under);
    report_measurement_only(DIRECT, &acc_direct);
}

/// What the sweep that ends every completed pull
/// (`loro_sync::sweep_deferred_purges`) costs at 100K blocks, which no command
/// probe times because sync is not a command. Two cases on one fixture, both
/// measurement only: no budget until `bench-slo` has measured them.
///
/// - `empty`: nothing deferred, which is what almost every pull pays.
/// - `10k`: [`SWEEP_DEFERRED_IDS`] ids no engine holds, which a pull that
///   brings the purge of a 10K-block page pays once, where the import paid
///   it inline before. The engine registry is empty, so every deferred id is
///   unheld.
///
/// The 10K case puts its rows back, untimed, after each sweep: the shape check
/// runs per call rather than before the loop, because a mutator must not
/// preflight the measured fixture.
fn bench_sweep_deferred_purges(c: &mut Criterion) {
    const EMPTY: &str = "sweep_deferred_purges (nothing deferred) @ 100K";
    const TEN_K: &str = "sweep_deferred_purges (10K unheld ids) @ 100K";
    let rt = Rc::new(Runtime::new().unwrap());
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "slo_sweep_deferred_purges"));
    let ids = rt.block_on(seed_blocks_bulk(&pool, FIXTURE_SIZE));
    rt.block_on(assign_all_to_slo_space(&pool));
    let registry = Arc::new(LoroEngineRegistry::new());

    // The rows a 10K sweep deletes, kept to put back after each timed call.
    let swept_ids = serde_json::to_string(&ids[..SWEEP_DEFERRED_IDS]).unwrap();
    rt.block_on(async {
        sqlx::query(
            "CREATE TABLE bench_swept AS SELECT * FROM blocks \
             WHERE id IN (SELECT value FROM json_each(?))",
        )
        .bind(&swept_ids)
        .execute(&pool)
        .await
        .unwrap();
    });
    let count = |sql: &'static str| -> i64 {
        rt.block_on(async { sqlx::query_scalar(sql).fetch_one(&pool).await.unwrap() })
    };
    assert_eq!(
        (
            count("SELECT COUNT(*) FROM blocks"),
            count("SELECT COUNT(*) FROM bench_swept"),
            count("SELECT COUNT(*) FROM sync_deferred_purges"),
        ),
        (FIXTURE_SIZE as i64 + 1, SWEEP_DEFERRED_IDS as i64, 0),
        "sweep_deferred_purges @ 100K: the vault holds 100K blocks and its space, \
         a copy of the 10K rows, and nothing deferred"
    );
    // Nothing is deferred, so this deletes nothing (an empty sweep is no mutator).
    let swept = rt
        .block_on(sweep_deferred_purges(&pool, &registry))
        .unwrap();
    assert!(
        swept.is_empty(),
        "{EMPTY}: the untimed probe must sweep nothing"
    );

    let mut group = c.benchmark_group("interactive_slo");
    group.sample_size(SAMPLE_SIZE);
    let (acc_empty, acc_10k) = (Acc::new(), Acc::new());

    {
        let (pool, registry, acc, rt_for_bench) = (
            pool.clone(),
            Arc::clone(&registry),
            acc_empty.clone(),
            rt.clone(),
        );
        group.bench_function("sweep_deferred_purges_empty_100k", move |b| {
            let (pool, registry, acc) = (pool.clone(), Arc::clone(&registry), acc.clone());
            b.to_async(rt_for_bench.as_ref()).iter_custom(move |iters| {
                let (pool, registry, acc) = (pool.clone(), Arc::clone(&registry), acc.clone());
                async move {
                    let start = Instant::now();
                    for _ in 0..iters {
                        let _ = sweep_deferred_purges(&pool, &registry).await.unwrap();
                    }
                    let elapsed = start.elapsed();
                    acc.record(elapsed, iters);
                    elapsed
                }
            });
        });
    }
    {
        let (pool, registry, acc, rt_for_bench) = (
            pool.clone(),
            Arc::clone(&registry),
            acc_10k.clone(),
            rt.clone(),
        );
        group.bench_function("sweep_deferred_purges_10k_100k", move |b| {
            let (pool, registry, acc) = (pool.clone(), Arc::clone(&registry), acc.clone());
            b.to_async(rt_for_bench.as_ref()).iter_custom(move |iters| {
                let (pool, registry, acc) = (pool.clone(), Arc::clone(&registry), acc.clone());
                async move {
                    let mut elapsed = Duration::ZERO;
                    for _ in 0..iters {
                        sqlx::query(
                            "INSERT INTO sync_deferred_purges (block_id) SELECT id FROM bench_swept",
                        )
                        .execute(&pool)
                        .await
                        .unwrap();
                        let start = Instant::now();
                        let swept = sweep_deferred_purges(&pool, &registry).await.unwrap();
                        elapsed += start.elapsed();
                        assert_eq!(
                            swept.len(),
                            SWEEP_DEFERRED_IDS,
                            "sweep_deferred_purges @ 100K: every deferred id is unheld, so all are purged"
                        );
                        sqlx::query("INSERT INTO blocks SELECT * FROM bench_swept")
                            .execute(&pool)
                            .await
                            .unwrap();
                    }
                    acc.record(elapsed, iters);
                    elapsed
                }
            });
        });
    }
    group.finish();

    assert_eq!(
        (
            count("SELECT COUNT(*) FROM blocks"),
            count("SELECT COUNT(*) FROM sync_deferred_purges"),
        ),
        (FIXTURE_SIZE as i64 + 1, 0),
        "sweep_deferred_purges @ 100K: every timed sweep's rows were put back and its table cleared"
    );

    report_measurement_only(EMPTY, &acc_empty);
    report_measurement_only(TEN_K, &acc_10k);
}

#[derive(Clone, Copy)]
enum MentionProbe {
    Tag,
    Page,
    TagRefsRebuild,
}

const MENTION_TAG: &str = "01BENCHTAG0000000000000001";
const MENTION_PAGE: &str = "01BENCHPAGE000000000000001";
const MENTION_SPACE: &str = "01BENCHSPACE20000000000001";
const MENTION_NOTES: usize = 10;

async fn run_mention_probe(pool: &SqlitePool, probe: MentionProbe) {
    match probe {
        MentionProbe::Tag => reindex_fts_references(pool, MENTION_TAG).await.unwrap(),
        MentionProbe::Page => reindex_fts_references(pool, MENTION_PAGE).await.unwrap(),
        MentionProbe::TagRefsRebuild => rebuild_block_tag_refs_cache(pool).await.unwrap(),
    }
}

async fn seed_mention_fixture(pool: &SqlitePool) -> Vec<String> {
    seed_blocks_bulk(pool, FIXTURE_SIZE).await;
    assign_all_to_slo_space(pool).await;
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, page_id) VALUES (?1, 'page', 'Other', ?1)",
    )
    .bind(MENTION_SPACE)
    .execute(pool)
    .await
    .unwrap();
    sqlx::query("INSERT INTO spaces (id) VALUES (?)")
        .bind(MENTION_SPACE)
        .execute(pool)
        .await
        .unwrap();
    for (id, block_type, content) in [
        (MENTION_TAG, "tag", "mention-tag"),
        (MENTION_PAGE, "page", "mention-page"),
    ] {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, page_id, space_id) \
             VALUES (?1, ?2, ?3, CASE WHEN ?2 = 'page' THEN ?1 END, ?4)",
        )
        .bind(id)
        .bind(block_type)
        .bind(content)
        .bind(SLO_SPACE_ID)
        .execute(pool)
        .await
        .unwrap();
    }
    let mut notes = Vec::new();
    for i in 0..MENTION_NOTES {
        let id = format!("01BENCHN0TE{i:015}");
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, page_id, space_id) \
             VALUES (?, 'content', ?, ?3, ?3, ?3)",
        )
        .bind(&id)
        .bind(format!("mentions #[{MENTION_TAG}] and [[{MENTION_PAGE}]]"))
        .bind(MENTION_SPACE)
        .execute(pool)
        .await
        .unwrap();
        reindex_block_links(pool, &id).await.unwrap();
        notes.push(id);
    }
    rebuild_block_tag_refs_cache(pool).await.unwrap();
    rebuild_fts_index(pool).await.unwrap();
    notes
}

/// The tag-mention reindex: `MENTION_NOTES` notes in a second space
/// mention one tag and one page in `SLO_SPACE_ID`, so neither
/// `block_tag_refs` nor `block_links` holds their edge. `Tag` pays the
/// content scan, `Page` the same re-strips through `block_links_unresolved`,
/// and `TagRefsRebuild` is the whole-table read a tag-carrying sync import
/// already pays. Read the scan (`Tag` − `Page`) against that rebuild,
/// not as an absolute: the fixture's content is shorter than a real vault's.
fn bench_reindex_fts_references(c: &mut Criterion) {
    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "slo_reindex_fts_references"));
    let notes = rt.block_on(seed_mention_fixture(&pool));

    let count = |sql: &'static str, id: &str| -> i64 {
        rt.block_on(async {
            sqlx::query_scalar(sql)
                .bind(id)
                .fetch_one(&pool)
                .await
                .unwrap()
        })
    };
    assert_eq!(
        (
            count(
                "SELECT COUNT(*) FROM block_tag_refs WHERE tag_id = ?",
                MENTION_TAG
            ),
            count(
                "SELECT COUNT(*) FROM block_links WHERE target_id = ?",
                MENTION_PAGE
            ),
            count(
                "SELECT COUNT(*) FROM block_links_unresolved WHERE target_id = ?",
                MENTION_PAGE
            ),
        ),
        (0, 0, MENTION_NOTES as i64),
        "reindex_fts_references @ 100K: every mention crosses spaces, so no cache edge holds it"
    );
    let hits = |needle: &str| -> Vec<String> {
        rt.block_on(async {
            let mut ids: Vec<String> =
                sqlx::query_scalar("SELECT block_id FROM fts_blocks WHERE fts_blocks MATCH ?")
                    .bind(format!("\"{needle}\""))
                    .fetch_all(&pool)
                    .await
                    .unwrap();
            ids.sort();
            ids
        })
    };
    for (id, renamed, probe) in [
        (MENTION_TAG, "renamed-tag", MentionProbe::Tag),
        (MENTION_PAGE, "renamed-page", MentionProbe::Page),
    ] {
        rt.block_on(async {
            sqlx::query("UPDATE blocks SET content = ? WHERE id = ?")
                .bind(renamed)
                .bind(id)
                .execute(&pool)
                .await
                .unwrap();
            run_mention_probe(&pool, probe).await;
        });
        assert_eq!(
            hits(renamed),
            notes,
            "reindex_fts_references @ 100K: one reindex re-strips every mention of {id}"
        );
    }

    let probes = [
        (
            "reindex_fts_references (tag, 10 cross-space mentions) @ 100K",
            "reindex_fts_references_tag_100k",
            MentionProbe::Tag,
        ),
        (
            "reindex_fts_references (page, 10 cross-space mentions) @ 100K",
            "reindex_fts_references_page_100k",
            MentionProbe::Page,
        ),
        (
            "rebuild_block_tag_refs_cache (no change) @ 100K",
            "rebuild_block_tag_refs_cache_100k",
            MentionProbe::TagRefsRebuild,
        ),
    ];
    let pool_ref = &pool;
    let accs = probes.map(|_| Acc::new());
    let mut group = c.benchmark_group("interactive_slo");
    group.sample_size(SAMPLE_SIZE);
    for ((_, id, probe), acc) in probes.into_iter().zip(&accs) {
        group.bench_function(id, |b| {
            b.to_async(&rt).iter_custom(|iters| async move {
                let start = Instant::now();
                for _ in 0..iters {
                    run_mention_probe(pool_ref, probe).await;
                }
                let elapsed = start.elapsed();
                acc.record(elapsed, iters);
                elapsed
            });
        });
    }
    group.finish();

    for ((command, _, _), acc) in probes.into_iter().zip(&accs) {
        report_measurement_only(command, acc);
    }
}

/// `query_by_property` on `todo_state = 'TODO'`, which half of 100K
/// blocks carry. PROBLEM TIER, report-only: equality reads its value index and
/// sorts every match before the LIMIT, where an id-order walk stops after one
/// page, so this is the shape the pushdown makes slower.
fn bench_query_by_property_broad_value(c: &mut Criterion) {
    if problem_skipped("query_by_property (todo_state on half the blocks) @ 100K") {
        return;
    }
    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "slo_query_by_property_broad_value"));
    rt.block_on(seed_blocks_bulk(&pool, FIXTURE_SIZE));
    rt.block_on(assign_all_to_slo_space(&pool));
    rt.block_on(
        sqlx::query(
            "UPDATE blocks SET todo_state = CASE WHEN position % 2 = 0 THEN 'TODO' ELSE 'DONE' END \
             WHERE id <> ?",
        )
        .bind(SLO_SPACE_ID)
        .execute(&pool),
    )
    .unwrap();
    let scope = SpaceScope::Active(SpaceId::from_trusted(SLO_SPACE_ID));

    let observed = rt
        .block_on(query_by_property_inner(
            &pool,
            "todo_state".to_owned(),
            Some("TODO".to_owned()),
            None,
            None,
            None,
            Some(QBP_PAGE_SIZE as i64),
            &scope,
            None,
            false,
            None,
            None,
            None,
            None,
        ))
        .unwrap();
    assert_eq!(
        observed.items.len(),
        QBP_PAGE_SIZE,
        "query_by_property broad value @ 100K: untimed probe must fill the page"
    );
    assert!(
        observed.has_more
            && observed
                .items
                .iter()
                .all(|row| row.todo_state.as_deref() == Some("TODO")),
        "query_by_property broad value @ 100K: 50K TODO blocks must leave more pages, all TODO"
    );

    let mut group = c.benchmark_group("interactive_slo");
    group.sample_size(SAMPLE_SIZE);
    let acc = Acc::new();
    let acc_for_bench = acc.clone();

    group.bench_function("query_by_property_broad_value_100k", move |b| {
        let acc = acc_for_bench.clone();
        let pool = pool.clone();
        let scope = scope.clone();
        b.to_async(&rt).iter_custom(move |iters| {
            let pool = pool.clone();
            let scope = scope.clone();
            let acc = acc.clone();
            async move {
                let start = Instant::now();
                for _ in 0..iters {
                    let _ = query_by_property_inner(
                        &pool,
                        "todo_state".to_owned(),
                        Some("TODO".to_owned()),
                        None,
                        None,
                        None,
                        Some(QBP_PAGE_SIZE as i64),
                        &scope,
                        None,
                        false,
                        None,
                        None,
                        None,
                        None,
                    )
                    .await
                    .unwrap();
                }
                let elapsed = start.elapsed();
                acc.record(elapsed, iters);
                elapsed
            }
        });
    });
    group.finish();

    report_measurement_only(
        "query_by_property (todo_state on half the blocks) @ 100K",
        &acc,
    );
}

/// #2508 scope item 1 — the `DESIRED_TAGS_SQL` projection from
/// `src/cache/tags.rs:70-87`, copied VERBATIM (that const is private to the
/// crate's `cache::tags` module, so a bench binary — a separate crate root —
/// cannot `use` it directly; keep this in sync with the source if it
/// changes). This is the query `tags_cache` denormalizes: a `GROUP BY` over
/// `block_tags ∪ block_tag_refs` joined to live tag blocks.
///
/// **Direction of measurement**: this times the query as a plain read — it
/// never writes `tags_cache` — so the nightly 100K lane can compare this
/// number against the cache's read/write-amplification cost and produce the
/// #2508 keep-vs-drop verdict on whether `tags_cache` is still worth
/// maintaining or whether callers could just run this SELECT live.
const SLO_TAGS_CACHE_DIRECT_SQL: &str = "SELECT b.id, b.content, COALESCE(t.cnt, 0) AS cnt
             FROM blocks b
             LEFT JOIN (
                 SELECT tag_id, COUNT(*) AS cnt FROM (
                     SELECT bt.tag_id, bt.block_id
                     FROM block_tags bt
                     JOIN blocks blk ON blk.id = bt.block_id
                     WHERE blk.deleted_at IS NULL
                     UNION
                     SELECT btr.tag_id, btr.source_id AS block_id
                     FROM block_tag_refs btr
                     JOIN blocks blk ON blk.id = btr.source_id
                     WHERE blk.deleted_at IS NULL
                 )
                 GROUP BY tag_id
             ) t ON t.tag_id = b.id
             WHERE b.block_type = 'tag' AND b.deleted_at IS NULL AND b.content IS NOT NULL
             ORDER BY b.id ASC";

/// #2508 scope item 1 — the two `pages_cache` count subselects from
/// `agaric_engine::apply::pages_cache::recompute_pages_cache_counts_for_pages`, adapted from an `UPDATE
/// pages_cache SET … WHERE page_id IN (…)` into a plain `SELECT … FROM
/// blocks p WHERE p.id IN (…)` — same two correlated subqueries, same
/// predicates, just read instead of written, and rooted on `blocks` (the
/// live source of truth) instead of the cache table itself so this measures
/// the direct computation `pages_cache.inbound_link_count` /
/// `child_block_count` denormalize. The `json_each(?)` id-list binding
/// mirrors the production function's own batching idiom.
const SLO_PAGES_CACHE_COUNTS_DIRECT_SQL: &str = "SELECT p.id AS page_id, \
    ( \
        SELECT COUNT(DISTINCT bl.source_id) FROM block_links bl \
            JOIN blocks descendant ON bl.target_id = descendant.id \
            JOIN blocks src ON src.id = bl.source_id \
            WHERE descendant.page_id = p.id \
              AND descendant.deleted_at IS NULL \
              AND src.deleted_at IS NULL \
              AND src.page_id IS NOT NULL \
              AND src.page_id != p.id \
    ) AS inbound_link_count, \
    ( \
        SELECT COUNT(*) FROM blocks descendant \
            WHERE descendant.page_id = p.id \
              AND descendant.deleted_at IS NULL \
              AND descendant.id != p.id \
    ) AS child_block_count \
    FROM blocks p \
    WHERE p.id IN (SELECT value FROM json_each(?))";

// ---------------------------------------------------------------------------
// Whole-space MostLinked sort probes (cache vs. live subquery)
//
// The probe above times a 50-page `WHERE page_id IN (…)` sample — the
// `↗N` badge-render cost for one visible page. It does NOT measure the axis
// that justifies the `pages_cache.{inbound_link_count,child_block_count}`
// columns existing: the `MostLinked`/`MostContent` sort keys the ORDER BY on
// the count. These two probes measure exactly that:
//
//   * `_CACHE` is production's `MostLinked` first page: a range of
//     `idx_pages_cache_space_linked` (migration 0124) that stops at the
//     `LIMIT`, and
//   * `_LIVE` inlines the pre-0069 `COUNT(DISTINCT) FROM block_links`
//     correlated subquery that dropping the columns would revert to: nothing
//     to index, so SQLite evaluates it for EVERY space page and sorts them
//     (the subquery lands in BOTH the SELECT column and the ORDER BY).
//
// `_LIVE` − `_CACHE` is the whole-space cost the columns actually buy — the
// number #2508 needed and that the badge probe cannot produce.
//
// `_CACHE` mirrors `commands/pages/metadata.rs`'s `PAGES_METADATA_COLUMNS` +
// `PAGES_METADATA_FROM` + the `MostLinked` first-page (`cursor = None`)
// keyset; keep it in step with that source (the file's hand-copied-SQL
// convention). `?1` = space_id, `?2` = limit-plus-one.
// ---------------------------------------------------------------------------

/// Production's `MostLinked` first page, reading the materialised
/// `pc.inbound_link_count` in index order.
const SLO_PAGES_MOSTLINKED_CACHE_SQL: &str = "SELECT \
       b.id, b.block_type, b.content, b.parent_id, b.position, \
       b.deleted_at, b.todo_state, b.priority, b.due_date, \
       b.scheduled_date, b.page_id, \
       pc.last_edited_ms AS last_modified_at, \
       pc.inbound_link_count, \
       pc.child_block_count, \
       pc.title_sort_key, \
       COALESCE(po.opened_ms, -1) AS opened_ms \
   FROM pages_cache pc \
   CROSS JOIN blocks b ON b.id = pc.page_id \
   LEFT JOIN page_opens po ON po.page_id = pc.page_id \
   WHERE pc.space_id = ?1 AND b.block_type = 'page' AND b.deleted_at IS NULL \
   ORDER BY pc.inbound_link_count DESC, pc.page_id ASC \
   LIMIT ?2";

/// The same whole-space `MostLinked` first page, but with the count
/// read live via the pre-0069 `COUNT(DISTINCT) FROM block_links` correlated
/// subquery (no `pages_cache` join) — the shape dropping the columns reverts
/// to. The subquery is the exact one `pages_cache.inbound_link_count`
/// denormalizes (`SLO_PAGES_CACHE_COUNTS_DIRECT_SQL` / migration 0069), rooted
/// on `b.id`, and appears in both the SELECT and the ORDER BY, as a keyset
/// that inlines the sort expression would evaluate it.
const SLO_PAGES_MOSTLINKED_LIVE_SQL: &str = "SELECT \
       b.id, b.block_type, b.content, b.parent_id, b.position, \
       b.deleted_at, b.todo_state, b.priority, b.due_date, \
       b.scheduled_date, b.page_id, \
       (SELECT MAX(created_at) FROM op_log WHERE block_id = b.id) AS last_modified_at, \
       ( \
           SELECT COUNT(DISTINCT bl.source_id) FROM block_links bl \
               JOIN blocks descendant ON bl.target_id = descendant.id \
               JOIN blocks src ON src.id = bl.source_id \
               WHERE descendant.page_id = b.id \
                 AND descendant.deleted_at IS NULL \
                 AND src.deleted_at IS NULL \
                 AND src.page_id IS NOT NULL \
                 AND src.page_id != b.id \
       ) AS inbound_link_count, \
       ( \
           SELECT COUNT(*) FROM blocks descendant \
               WHERE descendant.page_id = b.id \
                 AND descendant.deleted_at IS NULL \
                 AND descendant.id != b.id \
       ) AS child_block_count \
   FROM blocks b \
   WHERE b.block_type = 'page' AND b.deleted_at IS NULL AND b.space_id = ?1 \
   ORDER BY ( \
           SELECT COUNT(DISTINCT bl.source_id) FROM block_links bl \
               JOIN blocks descendant ON bl.target_id = descendant.id \
               JOIN blocks src ON src.id = bl.source_id \
               WHERE descendant.page_id = b.id \
                 AND descendant.deleted_at IS NULL \
                 AND src.deleted_at IS NULL \
                 AND src.page_id IS NOT NULL \
                 AND src.page_id != b.id \
       ) DESC, b.id ASC \
   LIMIT ?2";

// ===========================================================================
// Problem tier — measurement probes, gated behind SLO_INCLUDE_PROBLEM
// ===========================================================================

/// `tags_cache` direct query — #2508 scope item 1. PROBLEM TIER (gated
/// behind `SLO_INCLUDE_PROBLEM`, same `#2178`-style "confirmable probe"
/// idiom as the other probes in this tier): this is
/// a NEW measurement probe, not a known-over-budget command, but #2508
/// notes the 100K fixture isn't runnable in this dev sandbox, so it rides
/// the same nightly-only gate rather than claiming an unverified green
/// pass. `SLO_INCLUDE_PROBLEM=1 cargo bench --features test-util --bench interactive_slo` (the
/// scheduled `bench-slo` workflow) produces the real 100K measurement this
/// scope item asks for.
fn bench_tags_cache_direct_query(c: &mut Criterion) {
    const BUDGET_MS: f64 = 200.0;

    if problem_skipped("tags_cache direct query @ 100K") {
        return;
    }
    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "slo_tags_cache_direct"));
    let ids = rt.block_on(seed_blocks_bulk(&pool, FIXTURE_SIZE));
    rt.block_on(seed_tags_with_usage(&pool, &ids, TAGS_CACHE_TAG_COUNT));

    let mut group = c.benchmark_group("interactive_slo");
    group.sample_size(SAMPLE_SIZE);
    let acc = Acc::new();
    let acc_for_bench = acc.clone();

    group.bench_function("tags_cache_direct_query_100k", move |b| {
        let acc = acc_for_bench.clone();
        let pool = pool.clone();
        b.to_async(&rt).iter_custom(move |iters| {
            let pool = pool.clone();
            let acc = acc.clone();
            async move {
                let start = Instant::now();
                for _ in 0..iters {
                    let rows = sqlx::query(SLO_TAGS_CACHE_DIRECT_SQL)
                        .fetch_all(&pool)
                        .await
                        .unwrap();
                    assert!(
                        !rows.is_empty(),
                        "tags_cache direct query returned no rows — seeding bug"
                    );
                }
                let elapsed = start.elapsed();
                acc.record(elapsed, iters);
                elapsed
            }
        });
    });
    group.finish();

    assert_under_budget_deferred("tags_cache direct query @ 100K", &acc, BUDGET_MS);
}

/// `pages_cache` counts direct query — #2508 scope item 1. PROBLEM TIER
/// (gated behind `SLO_INCLUDE_PROBLEM`; see `bench_tags_cache_direct_query`
/// doc for why a new #2508 probe rides this gate rather than an unverified
/// green claim). Runs the live `inbound_link_count` +
/// `child_block_count` computation as a plain `SELECT` (never an `UPDATE`)
/// for a 50-page sample — "a representative page set … like a Pages-view
/// page" per the issue's scope description.
fn bench_pages_cache_counts_direct_query(c: &mut Criterion) {
    const BUDGET_MS: f64 = 200.0;

    if problem_skipped("pages_cache counts direct query @ 100K") {
        return;
    }
    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "slo_pages_cache_counts_direct"));
    let page_ids = rt.block_on(seed_pages_cache_fixture(
        &pool,
        PAGES_CACHE_FIXTURE_PAGES,
        PAGES_CACHE_CHILDREN_PER_PAGE,
    ));
    let stride = page_ids.len() / PAGES_CACHE_SAMPLE_SIZE;
    let sample_pages: Vec<&String> = page_ids
        .iter()
        .step_by(stride)
        .take(PAGES_CACHE_SAMPLE_SIZE)
        .collect();
    let sample_json = serde_json::to_string(&sample_pages).unwrap();

    let mut group = c.benchmark_group("interactive_slo");
    group.sample_size(SAMPLE_SIZE);
    let acc = Acc::new();
    let acc_for_bench = acc.clone();

    group.bench_function("pages_cache_counts_direct_query_100k", move |b| {
        let acc = acc_for_bench.clone();
        let pool = pool.clone();
        let sample_json = sample_json.clone();
        b.to_async(&rt).iter_custom(move |iters| {
            let pool = pool.clone();
            let acc = acc.clone();
            let sample_json = sample_json.clone();
            async move {
                let start = Instant::now();
                for _ in 0..iters {
                    let rows = sqlx::query(SLO_PAGES_CACHE_COUNTS_DIRECT_SQL)
                        .bind(&sample_json)
                        .fetch_all(&pool)
                        .await
                        .unwrap();
                    assert_eq!(
                        rows.len(),
                        PAGES_CACHE_SAMPLE_SIZE,
                        "pages_cache counts direct query returned unexpected row count"
                    );
                }
                let elapsed = start.elapsed();
                acc.record(elapsed, iters);
                elapsed
            }
        });
    });
    group.finish();

    assert_under_budget_deferred("pages_cache counts direct query @ 100K", &acc, BUDGET_MS);
}

/// `MostLinked` first page reading the materialised `pages_cache`
/// column in index order (production shape). PROBLEM TIER (gated behind
/// `SLO_INCLUDE_PROBLEM`; see `bench_tags_cache_direct_query` doc). This is the
/// axis that actually justifies the count columns — without them the sort
/// evaluates the key for every space page before `LIMIT` — as opposed to the
/// 50-page badge sample `bench_pages_cache_counts_direct_query` times. Pairs
/// with `bench_pages_mostlinked_sort_live`: the delta is the columns' value.
fn bench_pages_mostlinked_sort_cache(c: &mut Criterion) {
    const BUDGET_MS: f64 = 200.0;

    if problem_skipped("pages MostLinked sort (cache) @ 100K") {
        return;
    }
    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "slo_pages_mostlinked_cache"));
    rt.block_on(seed_pages_mostlinked_fixture(&pool));

    let mut group = c.benchmark_group("interactive_slo");
    group.sample_size(SAMPLE_SIZE);
    let acc = Acc::new();
    let acc_for_bench = acc.clone();

    group.bench_function("pages_mostlinked_sort_cache_100k", move |b| {
        let acc = acc_for_bench.clone();
        let pool = pool.clone();
        b.to_async(&rt).iter_custom(move |iters| {
            let pool = pool.clone();
            let acc = acc.clone();
            async move {
                let start = Instant::now();
                for _ in 0..iters {
                    let rows = sqlx::query(SLO_PAGES_MOSTLINKED_CACHE_SQL)
                        .bind(SLO_SPACE_ID)
                        .bind(PAGES_MOSTLINKED_LIMIT_PLUS_ONE)
                        .fetch_all(&pool)
                        .await
                        .unwrap();
                    assert_eq!(
                        rows.len(),
                        PAGES_MOSTLINKED_PAGE_LIMIT + 1,
                        "MostLinked cache sort returned unexpected row count \
                         (fixture must hold > limit space pages)"
                    );
                }
                let elapsed = start.elapsed();
                acc.record(elapsed, iters);
                elapsed
            }
        });
    });
    group.finish();

    assert_under_budget_deferred("pages MostLinked sort (cache) @ 100K", &acc, BUDGET_MS);
}

/// The same whole-space `MostLinked` first page, but computing the
/// inbound-link count live via the pre-0069 `COUNT(DISTINCT) FROM block_links`
/// correlated subquery (the shape dropping the count columns reverts to).
/// PROBLEM TIER. This is a **counterfactual**, expected to be slow, so it uses
/// `report_measurement_only` (no budget — it must never fail the bench); its
/// value is the delta against `bench_pages_mostlinked_sort_cache`, which is
/// the whole-space cost the materialised columns actually buy.
fn bench_pages_mostlinked_sort_live(c: &mut Criterion) {
    if problem_skipped("pages MostLinked sort (live subquery) @ 100K") {
        return;
    }
    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "slo_pages_mostlinked_live"));
    rt.block_on(seed_pages_mostlinked_fixture(&pool));

    let mut group = c.benchmark_group("interactive_slo");
    group.sample_size(SAMPLE_SIZE);
    let acc = Acc::new();
    let acc_for_bench = acc.clone();

    group.bench_function("pages_mostlinked_sort_live_100k", move |b| {
        let acc = acc_for_bench.clone();
        let pool = pool.clone();
        b.to_async(&rt).iter_custom(move |iters| {
            let pool = pool.clone();
            let acc = acc.clone();
            async move {
                let start = Instant::now();
                for _ in 0..iters {
                    let rows = sqlx::query(SLO_PAGES_MOSTLINKED_LIVE_SQL)
                        .bind(SLO_SPACE_ID)
                        .bind(PAGES_MOSTLINKED_LIMIT_PLUS_ONE)
                        .fetch_all(&pool)
                        .await
                        .unwrap();
                    assert_eq!(
                        rows.len(),
                        PAGES_MOSTLINKED_PAGE_LIMIT + 1,
                        "MostLinked live sort returned unexpected row count \
                         (fixture must hold > limit space pages)"
                    );
                }
                let elapsed = start.elapsed();
                acc.record(elapsed, iters);
                elapsed
            }
        });
    });
    group.finish();

    report_measurement_only("pages MostLinked sort (live subquery) @ 100K", &acc);
}

/// `list_unlinked_references` at `limit = 1`, for a title common
/// enough that the FTS row cap fires.
/// PROBLEM TIER, measurement only: no budget until CI has measured it.
fn bench_list_unlinked_references_collapsed(c: &mut Criterion) {
    const CMD: &str = "list_unlinked_references (limit 1, capped FTS) @ 100K";
    if problem_skipped(CMD) {
        return;
    }
    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "slo_unlinked_collapsed"));
    rt.block_on(seed_unlinked_panel_fixture(&pool));

    let observed = rt
        .block_on(list_unlinked_references_inner(
            &pool,
            &agaric_core::ulid::PageId::from(UNLINKED_PANEL_TARGET),
            None,
            None,
            None,
            Some(1),
            &SpaceScope::Active(SpaceId::from_trusted(SLO_SPACE_ID)),
        ))
        .unwrap();
    assert_eq!(
        observed.total_count, UNLINKED_FTS_ROW_CAP,
        "{CMD}: untimed probe must count the whole capped match set"
    );
    assert!(
        observed.truncated,
        "{CMD}: fixture must overflow the FTS row cap"
    );
    assert_eq!(
        observed.groups.len(),
        1,
        "{CMD}: untimed probe must return the one requested group"
    );
    assert!(
        observed.has_more,
        "{CMD}: fixture must hold more than one group"
    );

    let mut group = c.benchmark_group("interactive_slo");
    group.sample_size(SAMPLE_SIZE);
    let acc = Acc::new();
    let acc_for_bench = acc.clone();

    group.bench_function("list_unlinked_references_limit1_100k", move |b| {
        let acc = acc_for_bench.clone();
        let pool = pool.clone();
        b.to_async(&rt).iter_custom(move |iters| {
            let pool = pool.clone();
            let acc = acc.clone();
            async move {
                let start = Instant::now();
                for _ in 0..iters {
                    let _ = list_unlinked_references_inner(
                        &pool,
                        &agaric_core::ulid::PageId::from(UNLINKED_PANEL_TARGET),
                        None,
                        None,
                        None,
                        Some(1),
                        &SpaceScope::Active(SpaceId::from_trusted(SLO_SPACE_ID)),
                    )
                    .await
                    .unwrap();
                }
                let elapsed = start.elapsed();
                acc.record(elapsed, iters);
                elapsed
            }
        });
    });
    group.finish();

    report_measurement_only(CMD, &acc);
}

/// The expanded linked-references panel's first page: 50 groups of a
/// target with 5,000 backlinks over 100 source pages. PROBLEM TIER,
/// measurement only: no budget until CI has measured it.
fn bench_list_backlinks_grouped_5k(c: &mut Criterion) {
    const CMD: &str = "list_backlinks_grouped (5k backlinks, 50 groups) @ 100K";
    if problem_skipped(CMD) {
        return;
    }
    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "slo_backlinks_grouped"));
    rt.block_on(seed_linked_panel_fixture(&pool));

    let observed = rt
        .block_on(list_backlinks_grouped_inner(
            &pool,
            agaric_core::ulid::BlockId::from_trusted(LINKED_PANEL_TARGET),
            None,
            None,
            None,
            Some(LINKED_PANEL_GROUP_LIMIT as i64),
            &SpaceScope::Active(SpaceId::from_trusted(SLO_SPACE_ID)),
            None,
        ))
        .unwrap();
    let source_pages = BACKLINK_PANEL_PAGES / LINKED_PANEL_SOURCE_PAGE_STRIDE;
    assert_eq!(
        observed.total_count,
        source_pages * LINKED_PANEL_PER_SOURCE_PAGE,
        "{CMD}: untimed probe must count every seeded backlink"
    );
    assert_eq!(
        observed.groups.len(),
        LINKED_PANEL_GROUP_LIMIT,
        "{CMD}: untimed probe must return one full page of groups"
    );
    assert!(
        observed.has_more,
        "{CMD}: fixture must hold more than one page of groups"
    );
    for g in &observed.groups {
        assert_eq!(
            g.blocks.len(),
            LINKED_PANEL_PER_SOURCE_PAGE,
            "{CMD}: group {} must carry every backlink of its source page",
            g.page_id
        );
    }

    let mut group = c.benchmark_group("interactive_slo");
    group.sample_size(SAMPLE_SIZE);
    let acc = Acc::new();
    let acc_for_bench = acc.clone();

    group.bench_function("list_backlinks_grouped_5k_100k", move |b| {
        let acc = acc_for_bench.clone();
        let pool = pool.clone();
        b.to_async(&rt).iter_custom(move |iters| {
            let pool = pool.clone();
            let acc = acc.clone();
            async move {
                let start = Instant::now();
                for _ in 0..iters {
                    let _ = list_backlinks_grouped_inner(
                        &pool,
                        agaric_core::ulid::BlockId::from_trusted(LINKED_PANEL_TARGET),
                        None,
                        None,
                        None,
                        Some(LINKED_PANEL_GROUP_LIMIT as i64),
                        &SpaceScope::Active(SpaceId::from_trusted(SLO_SPACE_ID)),
                        None,
                    )
                    .await
                    .unwrap();
                }
                let elapsed = start.elapsed();
                acc.record(elapsed, iters);
                elapsed
            }
        });
    });
    group.finish();

    report_measurement_only(CMD, &acc);
}

/// The collapsed unlinked panel's count-only read, on the fixture
/// `bench_list_unlinked_references_collapsed` measures, so one run prints
/// both. PROBLEM TIER, measurement only.
fn bench_count_unlinked_references(c: &mut Criterion) {
    const CMD: &str = "count_unlinked_references (capped FTS) @ 100K";
    if problem_skipped(CMD) {
        return;
    }
    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "slo_unlinked_count"));
    rt.block_on(seed_unlinked_panel_fixture(&pool));

    let target = agaric_core::ulid::PageId::from(UNLINKED_PANEL_TARGET);
    let scope = SpaceScope::Active(SpaceId::from_trusted(SLO_SPACE_ID));
    let listed = rt
        .block_on(list_unlinked_references_inner(
            &pool,
            &target,
            None,
            None,
            None,
            Some(1),
            &scope,
        ))
        .unwrap();
    let counted = rt
        .block_on(agaric_lib::commands::count_unlinked_references_inner(
            &pool, &target, &scope,
        ))
        .unwrap();
    assert_eq!(
        (counted.total_count, counted.truncated),
        (listed.total_count, listed.truncated),
        "{CMD}: the count path must agree with the list path"
    );
    assert_eq!(
        counted.total_count, UNLINKED_FTS_ROW_CAP,
        "{CMD}: untimed probe must count the whole capped match set"
    );

    let mut group = c.benchmark_group("interactive_slo");
    group.sample_size(SAMPLE_SIZE);
    let acc = Acc::new();
    let acc_for_bench = acc.clone();

    group.bench_function("count_unlinked_references_100k", move |b| {
        let acc = acc_for_bench.clone();
        let pool = pool.clone();
        b.to_async(&rt).iter_custom(move |iters| {
            let pool = pool.clone();
            let acc = acc.clone();
            async move {
                let start = Instant::now();
                for _ in 0..iters {
                    let _ = agaric_lib::commands::count_unlinked_references_inner(
                        &pool,
                        &agaric_core::ulid::PageId::from(UNLINKED_PANEL_TARGET),
                        &SpaceScope::Active(SpaceId::from_trusted(SLO_SPACE_ID)),
                    )
                    .await
                    .unwrap();
                }
                let elapsed = start.elapsed();
                acc.record(elapsed, iters);
                elapsed
            }
        });
    });
    group.finish();

    report_measurement_only(CMD, &acc);
}

/// `filtered_blocks_query` filtering on mere presence of a key every
/// block carries. PROBLEM TIER, report-only: an id-set pushdown reads every
/// row with the key before its LIMIT, where a per-row `EXISTS` stops after one
/// page, so this is the shape the pushdown makes slower.
fn bench_filtered_blocks_query_broad_key(c: &mut Criterion) {
    if problem_skipped("filtered_blocks_query (broad key, presence only) @ 100K") {
        return;
    }
    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "slo_filtered_blocks_broad_key"));
    rt.block_on(seed_filtered_blocks_fixture(&pool));
    rt.block_on(
        sqlx::query(
            "INSERT INTO block_properties (block_id, key, value_text) \
             SELECT id, ?, 'v' FROM blocks WHERE id <> ?",
        )
        .bind(FILTERED_BROAD_KEY)
        .bind(SLO_SPACE_ID)
        .execute(&pool),
    )
    .unwrap();
    let scope = SpaceScope::Active(SpaceId::from_trusted(SLO_SPACE_ID));

    let observed = rt
        .block_on(filtered_blocks_query_inner(
            &pool,
            vec![key_presence_filter(FILTERED_BROAD_KEY)],
            None,
            None,
            &scope,
            None,
            Some(FILTERED_PAGE_SIZE as i64),
        ))
        .unwrap();
    assert_eq!(
        observed.items.len(),
        FILTERED_PAGE_SIZE,
        "filtered_blocks_query broad key @ 100K: untimed probe must fill the page"
    );
    assert!(
        observed.has_more,
        "filtered_blocks_query broad key @ 100K: 100K matches must leave more pages"
    );

    let acc = time_filtered_blocks_query(
        c,
        rt,
        pool,
        scope,
        "filtered_blocks_query_broad_key_100k",
        FILTERED_BROAD_KEY,
    );

    report_measurement_only(
        "filtered_blocks_query (broad key, presence only) @ 100K",
        &acc,
    );
}

// ===========================================================================
// MCP read paths — each tool as an agent calls it, through the
// read-only registry: argument parsing, the space check, the read and the
// JSON result.
// ===========================================================================

mod mcp_reads {
    use super::*;
    use agaric_lib::mcp::registry::ToolRegistry;
    use agaric_lib::mcp::tools_ro::ReadOnlyTools;
    use agaric_store::task_locals::{Actor, ActorContext};
    use serde_json::{Value, json};

    /// The MCP tools parse `space_id` strictly, so the space is a valid ULID,
    /// unlike [`SLO_SPACE_ID`].
    const SPACE_ID: &str = "01MCPSPACE0000000000000001";
    const PAGE_ID: &str = "01MCPPAGE00000000000000001";
    /// Under the read's byte cap, so the shape probe sees the whole page.
    const PAGE_CHILDREN: usize = 250;
    const JOURNAL_ID: &str = "01MCPJRNA00000000000000001";
    const JOURNAL_DATE: &str = "2025-07-01";
    const JOURNAL_CHILDREN: usize = 50;
    const TAG_COUNT: usize = 20;
    /// Every this-many seeded block is a `TODO`: the `query` probe's matches.
    const TODO_EVERY: usize = 100;
    /// One budget for every MCP probe here, sized by the slowest of them.
    const BUDGET_MS: f64 = 10.0;

    fn tag_id(i: usize) -> String {
        format!("01MCPTAG{i:018}")
    }

    fn agent() -> ActorContext {
        ActorContext {
            actor: Actor::Agent {
                name: "slo-bench".into(),
            },
            request_id: "slo".into(),
        }
    }

    /// The 100K vault, plus a 250-block page, a journal day, tags and
    /// `TODO`s, all in [`SPACE_ID`].
    async fn seed(pool: &SqlitePool) {
        seed_blocks_bulk(pool, FIXTURE_SIZE).await;
        seed_export_page(pool, PAGE_ID, PAGE_CHILDREN).await;
        let mut tx = pool.begin().await.unwrap();
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, position, page_id) \
             VALUES (?, 'page', ?, 2, ?)",
        )
        .bind(JOURNAL_ID)
        .bind(JOURNAL_DATE)
        .bind(JOURNAL_ID)
        .execute(&mut *tx)
        .await
        .unwrap();
        for i in 0..JOURNAL_CHILDREN {
            sqlx::query(
                "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id) \
                 VALUES (?, 'content', ?, ?, ?, ?)",
            )
            .bind(format!("MJ{i:024}"))
            .bind(format!("Journal note {i}"))
            .bind(JOURNAL_ID)
            .bind(i as i64 + 1)
            .bind(JOURNAL_ID)
            .execute(&mut *tx)
            .await
            .unwrap();
        }
        for i in 0..TAG_COUNT {
            sqlx::query(
                "INSERT INTO blocks (id, block_type, content, position) VALUES (?, 'tag', ?, ?)",
            )
            .bind(tag_id(i))
            .bind(format!("mcp-tag-{i}"))
            .bind(i as i64 + 1)
            .execute(&mut *tx)
            .await
            .unwrap();
        }
        sqlx::query(
            "UPDATE blocks SET todo_state = 'TODO' \
             WHERE id LIKE 'SEED%' AND CAST(substr(id, 5) AS INTEGER) % ? = 0",
        )
        .bind(TODO_EVERY as i64)
        .execute(&mut *tx)
        .await
        .unwrap();
        // The space owner, its `spaces` row, then every block's `space_id`, as
        // `assign_all_to_slo_space` does.
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id) \
             VALUES (?, 'page', 'McpSpace', NULL, NULL, ?)",
        )
        .bind(SPACE_ID)
        .bind(SPACE_ID)
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query("INSERT INTO spaces (id) VALUES (?)")
            .bind(SPACE_ID)
            .execute(&mut *tx)
            .await
            .unwrap();
        sqlx::query("UPDATE blocks SET space_id = ? WHERE id <> ?")
            .bind(SPACE_ID)
            .bind(SPACE_ID)
            .execute(&mut *tx)
            .await
            .unwrap();
        tx.commit().await.unwrap();
    }

    /// The seeded vault behind a read-only registry. The `TempDir` must
    /// outlive the bench.
    fn fixture(rt: &Runtime, name: &str) -> (TempDir, SqlitePool, Rc<ReadOnlyTools>) {
        let dir = TempDir::new().unwrap();
        let pool = rt.block_on(fresh_pool(&dir, name));
        rt.block_on(seed(&pool));
        let materializer = rt.block_on(async { Materializer::new(pool.clone()) });
        let tools = ReadOnlyTools::new(
            pool.clone(),
            pool.clone(),
            materializer,
            "slo".into(),
            dir.path().to_path_buf(),
        );
        (dir, pool, Rc::new(tools))
    }

    fn call(rt: &Runtime, tools: &ReadOnlyTools, tool: &str, args: &Value) -> Value {
        rt.block_on(tools.call_tool(tool, args.clone(), &agent()))
            .unwrap()
    }

    /// Blocks in a page read, counted by the format's own reader.
    fn blocks_read(result: &Value) -> usize {
        agaric_engine::import::parse_markdown_file(result["markdown"].as_str().unwrap())
            .blocks
            .len()
    }

    /// Time `tool` with `args`, one call per iteration.
    fn time(
        c: &mut Criterion,
        rt: Runtime,
        tools: Rc<ReadOnlyTools>,
        id: &str,
        tool: &'static str,
        args: Value,
    ) -> Acc {
        let mut group = c.benchmark_group("interactive_slo");
        group.sample_size(SAMPLE_SIZE);
        let acc = Acc::new();
        let acc_for_bench = acc.clone();
        group.bench_function(id, move |b| {
            let acc = acc_for_bench.clone();
            let tools = tools.clone();
            let args = args.clone();
            b.to_async(&rt).iter_custom(move |iters| {
                let acc = acc.clone();
                let tools = tools.clone();
                let args = args.clone();
                async move {
                    let ctx = agent();
                    let start = Instant::now();
                    for _ in 0..iters {
                        tools.call_tool(tool, args.clone(), &ctx).await.unwrap();
                    }
                    let elapsed = start.elapsed();
                    acc.record(elapsed, iters);
                    elapsed
                }
            });
        });
        group.finish();
        acc
    }

    /// `get_page_markdown` — a 250-block page as Markdown on top of 100K
    /// blocks. Budget: 30 ms.
    pub fn bench_mcp_get_page_markdown(c: &mut Criterion) {
        let rt = Runtime::new().unwrap();
        let (_dir, _pool, tools) = fixture(&rt, "slo_mcp_page_markdown");
        let args = json!({"page_id": PAGE_ID, "space_id": SPACE_ID});
        let observed = call(&rt, &tools, "get_page_markdown", &args);
        // The read carries the page in its own fields; its `markdown` is the
        // page buffer, which has no `# Title` line.
        assert_eq!(
            (&observed["page_id"], &observed["title"]),
            (&json!(PAGE_ID), &json!("SLO Export Page")),
            "mcp get_page_markdown @ 100K: untimed probe must read the fixture page"
        );
        assert_eq!(
            blocks_read(&observed),
            PAGE_CHILDREN,
            "mcp get_page_markdown @ 100K: untimed probe must read every fixture block"
        );
        let acc = time(
            c,
            rt,
            tools,
            "mcp_get_page_markdown_250_in_100k",
            "get_page_markdown",
            args,
        );
        assert_under_budget("mcp get_page_markdown (250 blocks) @ 100K", &acc, BUDGET_MS);
    }

    /// `get_journal` — one day's page as Markdown. Budget: 30 ms.
    pub fn bench_mcp_get_journal(c: &mut Criterion) {
        let rt = Runtime::new().unwrap();
        let (_dir, _pool, tools) = fixture(&rt, "slo_mcp_journal");
        let args = json!({"space_id": SPACE_ID, "date": JOURNAL_DATE});
        let observed = call(&rt, &tools, "get_journal", &args);
        assert_eq!(
            observed["page_id"],
            json!(JOURNAL_ID),
            "mcp get_journal @ 100K: untimed probe must find the fixture day"
        );
        assert_eq!(
            blocks_read(&observed),
            JOURNAL_CHILDREN,
            "mcp get_journal @ 100K: untimed probe must read every block of the day"
        );
        let acc = time(c, rt, tools, "mcp_get_journal_100k", "get_journal", args);
        assert_under_budget("mcp get_journal @ 100K", &acc, BUDGET_MS);
    }

    /// `resolve` — a page title, a journal day, a tag name and a miss.
    /// Budget: 30 ms.
    pub fn bench_mcp_resolve(c: &mut Criterion) {
        let rt = Runtime::new().unwrap();
        let (_dir, _pool, tools) = fixture(&rt, "slo_mcp_resolve");
        let args = json!({
            "names": ["SLO Export Page", JOURNAL_DATE, "mcp-tag-7", "No such page"],
            "space_id": SPACE_ID,
        });
        let observed = call(&rt, &tools, "resolve", &args);
        let answers: Vec<(Value, Value)> = observed
            .as_array()
            .unwrap()
            .iter()
            .map(|a| (a["page_id"].clone(), a["tag_id"].clone()))
            .collect();
        assert_eq!(
            answers,
            vec![
                (json!(PAGE_ID), Value::Null),
                (json!(JOURNAL_ID), Value::Null),
                (Value::Null, json!(tag_id(7))),
                (Value::Null, Value::Null),
            ],
            "mcp resolve @ 100K: untimed probe must resolve each fixture name"
        );
        let acc = time(c, rt, tools, "mcp_resolve_100k", "resolve", args);
        assert_under_budget("mcp resolve @ 100K", &acc, BUDGET_MS);
    }

    /// `query` — the space's open tasks, first page of 50 of 1K.
    /// Budget: 30 ms.
    pub fn bench_mcp_query(c: &mut Criterion) {
        let rt = Runtime::new().unwrap();
        let (_dir, _pool, tools) = fixture(&rt, "slo_mcp_query");
        let args = json!({
            "space_id": SPACE_ID,
            "where": { "type": "Leaf", "primitive": { "type": "State", "values": ["TODO"] } },
            "limit": 50,
        });
        let observed = call(&rt, &tools, "query", &args);
        assert_eq!(
            (
                observed["rows"].as_array().map(Vec::len),
                observed["total_count"].as_u64()
            ),
            (
                Some(50),
                Some(u64::try_from(FIXTURE_SIZE / TODO_EVERY).unwrap())
            ),
            "mcp query @ 100K: untimed probe must page the fixture's open tasks"
        );
        let acc = time(c, rt, tools, "mcp_query_100k", "query", args);
        assert_under_budget("mcp query @ 100K", &acc, BUDGET_MS);
    }

    /// `search` — a trigram term in a few hundred of the 100K blocks, first
    /// page of 50.
    pub fn bench_mcp_search(c: &mut Criterion) {
        let rt = Runtime::new().unwrap();
        let (_dir, pool, tools) = fixture(&rt, "slo_mcp_search");
        rt.block_on(agaric_store::fts::rebuild_fts_index(&pool))
            .unwrap();
        let args = json!({"query": "777", "space_id": SPACE_ID});
        let observed = call(&rt, &tools, "search", &args);
        assert_eq!(
            (
                observed["items"].as_array().map(Vec::len),
                &observed["has_more"]
            ),
            (Some(50), &json!(true)),
            "mcp search @ 100K: untimed probe must page the fixture's matches"
        );
        let acc = time(c, rt, tools, "mcp_search_100k", "search", args);
        assert_under_budget("mcp search @ 100K", &acc, BUDGET_MS);
    }
}

// ===========================================================================
// Harness
// ===========================================================================

// ===========================================================================
// The page-heavy vault: many pages, few blocks each
// ===========================================================================

/// The second vault shape (`docs/architecture/operations.md` § Product SLO): a
/// vault imported from Obsidian, where the 100K fixtures above are an
/// outliner's. Only the probes whose cost grows with the number of pages run
/// on it. No budgets until `bench-slo` has measured them.
mod page_heavy {
    use super::*;
    use agaric_lib::commands::{
        create_page_in_space_inner, create_space_inner, import_markdown_inner,
        list_all_pages_in_space_inner, resolve_page_title_inner,
    };

    const PAGES: usize = 33_000;
    const BLOCKS_PER_PAGE: usize = 2;
    const PAGE_SIZE: usize = 50;
    const DEVICE: &str = "dev-bench";

    fn page_id(i: usize) -> String {
        format!("01PGHV{i:020}")
    }

    fn block_id(i: usize, c: usize) -> String {
        format!("01PGHB{i:018}{c:02}")
    }

    fn title(i: usize) -> String {
        format!("Note {i:05}")
    }

    /// `cmd`'s report label, naming the fixture's size.
    fn at_scale(cmd: &str) -> String {
        format!("{cmd} @ {}K pages", PAGES / 1000)
    }

    /// A seeded `blocks` row.
    struct Row {
        id: String,
        block_type: &'static str,
        content: String,
        parent: Option<String>,
        position: i64,
        page: String,
    }

    /// Page `i` and its blocks.
    fn page_rows(i: usize) -> Vec<Row> {
        let page = page_id(i);
        let mut rows = vec![Row {
            id: page.clone(),
            block_type: "page",
            content: title(i),
            parent: None,
            // Rank 1 is the space's own block, there before any page.
            position: i as i64 + 2,
            page: page.clone(),
        }];
        for c in 0..BLOCKS_PER_PAGE {
            rows.push(Row {
                id: block_id(i, c),
                block_type: "content",
                content: format!("Line {c} of note {i} with some placeholder content."),
                parent: Some(page.clone()),
                position: c as i64 + 1,
                page: page.clone(),
            });
        }
        rows
    }

    /// [`PAGES`] root pages of [`BLOCKS_PER_PAGE`] blocks in one space, in SQL
    /// and in the space's Loro engine, as that many page creates leave them:
    /// dense ranks after the space's own block, each engine node stamped with
    /// its rank. One `create_block` op per block, then the
    /// production rebuilds of `pages_cache` and the FTS index. Returns the
    /// space.
    async fn seed(pool: &SqlitePool, materializer: &Materializer) -> String {
        let space = create_space_inner(pool, DEVICE, materializer, "Page-heavy".into(), None)
            .await
            .unwrap()
            .into_string();
        const PAGES_PER_STATEMENT: usize = 100;
        let mut tx = pool.begin().await.unwrap();
        let mut seq = 0_i64;
        for start in (0..PAGES).step_by(PAGES_PER_STATEMENT) {
            let rows: Vec<_> = (start..(start + PAGES_PER_STATEMENT).min(PAGES))
                .flat_map(page_rows)
                .collect();
            let blocks_sql = format!(
                "INSERT INTO blocks \
                 (id, block_type, content, parent_id, position, page_id, space_id) VALUES {}",
                vec!["(?, ?, ?, ?, ?, ?, ?)"; rows.len()].join(", ")
            );
            let ops_sql = format!(
                "INSERT INTO op_log \
                 (device_id, seq, hash, op_type, payload, created_at, block_id) VALUES {}",
                vec!["('dev-seed', ?, 'fakehash', 'create_block', ?, ?, ?)"; rows.len()].join(", ")
            );
            let mut blocks = sqlx::query(sqlx::AssertSqlSafe(blocks_sql.as_str()));
            let mut ops = sqlx::query(sqlx::AssertSqlSafe(ops_sql.as_str()));
            for row in rows {
                let Row {
                    id,
                    block_type,
                    content,
                    parent,
                    position,
                    page,
                } = row;
                seq += 1;
                ops = ops
                    .bind(seq)
                    .bind(format!(
                        r#"{{"block_id":"{id}","block_type":"{block_type}","content":"{content}"}}"#
                    ))
                    .bind(SLO_BASE_TS_MS + seq)
                    .bind(id.clone());
                blocks = blocks
                    .bind(id)
                    .bind(block_type)
                    .bind(content)
                    .bind(parent)
                    .bind(position)
                    .bind(page)
                    .bind(&space);
            }
            blocks.execute(&mut *tx).await.unwrap();
            ops.execute(&mut *tx).await.unwrap();
        }
        tx.commit().await.unwrap();
        {
            let state = materializer.loro_state();
            let mut guard = state
                .registry
                .for_space(&SpaceId::from_trusted(&space), DEVICE)
                .unwrap();
            let engine = guard.engine_mut();
            for i in 0..PAGES {
                for (slot, row) in page_rows(i).into_iter().enumerate() {
                    // The page takes the root slot after the space's block and
                    // the pages before it; its blocks slots `0..`.
                    let slot = if row.parent.is_none() {
                        i + 1
                    } else {
                        slot - 1
                    };
                    engine
                        .seed_block_at_slot(
                            &row.id,
                            row.block_type,
                            &row.content,
                            row.parent.as_deref(),
                            slot,
                            row.position,
                        )
                        .unwrap();
                }
            }
        }
        agaric_store::cache::rebuild_pages_cache(pool)
            .await
            .unwrap();
        agaric_store::cache::rebuild_pages_cache_counts(pool)
            .await
            .unwrap();
        rebuild_fts_index(pool).await.unwrap();
        materializer.flush_background().await.unwrap();
        space
    }

    /// The fixture is the vault it claims to be: every page in
    /// `pages_cache` and its blocks in the FTS index, and the engine's root
    /// order the SQL one, so a create takes the engine path and finds its
    /// siblings at their ranks.
    async fn assert_shape(pool: &SqlitePool, materializer: &Materializer, space: &str) {
        let cached: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM pages_cache WHERE child_block_count = ?")
                .bind(BLOCKS_PER_PAGE as i64)
                .fetch_one(pool)
                .await
                .unwrap();
        assert_eq!(
            cached, PAGES as i64,
            "page-heavy fixture: a pages_cache row counting its blocks for every page (#6527)"
        );
        let indexed: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM fts_blocks")
            .fetch_one(pool)
            .await
            .unwrap();
        assert_eq!(
            indexed,
            (PAGES * (BLOCKS_PER_PAGE + 1)) as i64 + 1,
            "page-heavy fixture: the FTS index holds every seeded block and the space's (#6527)"
        );
        let sql_roots: Vec<String> = sqlx::query_scalar(
            "SELECT id FROM blocks WHERE parent_id IS NULL AND (space_id = ?1 OR id = ?1) \
             ORDER BY position",
        )
        .bind(space)
        .fetch_all(pool)
        .await
        .unwrap();
        let engine_roots = materializer
            .loro_state()
            .registry
            .for_space(&SpaceId::from_trusted(space), DEVICE)
            .unwrap()
            .engine_mut()
            .children_ordered_block_ids(None)
            .unwrap();
        assert_eq!(engine_roots.len(), PAGES + 1);
        assert_eq!(
            engine_roots, sql_roots,
            "page-heavy fixture: the engine ranks the space's roots as SQL does (#6527)"
        );
    }

    fn time_read<F, Fut>(c: &mut Criterion, rt: &Runtime, id: &str, op: F) -> Acc
    where
        F: Fn() -> Fut,
        Fut: std::future::Future<Output = ()>,
    {
        let acc = Acc::new();
        let (op, acc_ref) = (&op, &acc);
        let mut group = c.benchmark_group("interactive_slo");
        group.sample_size(SAMPLE_SIZE);
        group.bench_function(id, |b| {
            b.to_async(rt).iter_custom(|iters| async move {
                let start = Instant::now();
                for _ in 0..iters {
                    op().await;
                }
                let elapsed = start.elapsed();
                acc_ref.record(elapsed, iters);
                elapsed
            });
        });
        group.finish();
        acc
    }

    async fn live_pages(pool: &SqlitePool, space: &str) -> u64 {
        let count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM blocks \
             WHERE block_type = 'page' AND space_id = ? AND deleted_at IS NULL",
        )
        .bind(space)
        .fetch_one(pool)
        .await
        .unwrap();
        u64::try_from(count).unwrap()
    }

    /// The three reads, each observed once untimed before its loop.
    fn bench_reads(c: &mut Criterion, rt: &Runtime, pool: &SqlitePool, space: &str) {
        let all = rt
            .block_on(list_all_pages_in_space_inner(pool, space, None))
            .unwrap();
        assert_eq!(
            all.len(),
            PAGES,
            "list_all_pages_in_space on the page-heavy fixture"
        );
        let acc = time_read(c, rt, "page_heavy_list_all_pages_in_space", || async {
            let _ = list_all_pages_in_space_inner(pool, space, None)
                .await
                .unwrap();
        });
        report_measurement_only(&at_scale("list_all_pages_in_space"), &acc);

        let filter = ListPagesWithMetadataFilter {
            sort: PageSort::Alphabetical,
            space_id: space.to_owned(),
            filters: vec![],
        };
        let first = rt
            .block_on(list_pages_with_metadata_inner(
                pool,
                filter.clone(),
                None,
                Some(PAGE_SIZE as i64),
            ))
            .unwrap();
        let first_ids: Vec<String> = first.items.iter().map(|row| row.id.to_string()).collect();
        let expected: Vec<String> = (0..PAGE_SIZE).map(page_id).collect();
        assert_eq!(
            first_ids, expected,
            "the first page is the first titles in key order"
        );
        assert_eq!(first.total_count, Some(PAGES as i64));
        let acc = time_read(c, rt, "page_heavy_list_pages_with_metadata", || async {
            let _ =
                list_pages_with_metadata_inner(pool, filter.clone(), None, Some(PAGE_SIZE as i64))
                    .await
                    .unwrap();
        });
        report_measurement_only(&at_scale("list_pages_with_metadata (first page)"), &acc);

        let wanted = title(PAGES / 2).to_lowercase();
        let held = rt
            .block_on(resolve_page_title_inner(pool, space, &wanted))
            .unwrap();
        assert_eq!(held.page_id, Some(page_id(PAGES / 2)));
        let acc = time_read(c, rt, "page_heavy_resolve_page_title", || async {
            let _ = resolve_page_title_inner(pool, space, &wanted)
                .await
                .unwrap();
        });
        report_measurement_only(&at_scale("resolve_page_title"), &acc);
    }

    /// `create_page_in_space` and a one-block file import, the unit of a folder
    /// import. Each call adds one page; the growth is asserted after the loops.
    fn bench_writes(
        c: &mut Criterion,
        rt: &Runtime,
        pool: &SqlitePool,
        materializer: &Materializer,
        dir: &TempDir,
        space: &str,
    ) {
        let before = rt.block_on(live_pages(pool, space));
        let (create, create_settled) = time_write_probe(
            c,
            rt,
            materializer,
            "page_heavy_create_page_in_space",
            |n| async move {
                create_page_in_space_inner(
                    pool,
                    DEVICE,
                    materializer,
                    None,
                    format!("Created {n}"),
                    space.to_owned(),
                )
                .await
                .unwrap();
            },
        );
        let (import, import_settled) = time_write_probe(
            c,
            rt,
            materializer,
            "page_heavy_import_markdown_file",
            |n| async move {
                let imported = import_markdown_inner(
                    pool,
                    DEVICE,
                    materializer,
                    dir.path(),
                    "- one line\n".into(),
                    Some(format!("Imported {n}.md")),
                    space.to_owned(),
                    None,
                )
                .await
                .unwrap();
                assert_eq!(imported.blocks_created, 1);
            },
        );
        rt.block_on(materializer.flush_background()).unwrap();
        let calls =
            create.iters() + create_settled.iters() + import.iters() + import_settled.iters();
        assert_eq!(
            rt.block_on(live_pages(pool, space)),
            before + calls,
            "page-heavy writes: every timed call must add exactly one page (#3304)"
        );
        report_measurement_only(&at_scale("create_page_in_space"), &create);
        report_settled(&at_scale("create_page_in_space"), &create_settled);
        report_measurement_only(&at_scale("import_markdown (one-block file)"), &import);
        report_settled(
            &at_scale("import_markdown (one-block file)"),
            &import_settled,
        );
    }

    pub(super) fn bench_page_heavy_vault(c: &mut Criterion) {
        let rt = Runtime::new().unwrap();
        let dir = TempDir::new().unwrap();
        let pool = rt.block_on(fresh_pool(&dir, "slo_page_heavy"));
        let materializer = rt.block_on(async { Materializer::new(pool.clone()) });
        let space = rt.block_on(seed(&pool, &materializer));
        rt.block_on(assert_shape(&pool, &materializer, &space));

        bench_reads(c, &rt, &pool, &space);
        bench_writes(c, &rt, &pool, &materializer, &dir, &space);

        rt.block_on(async { materializer.shutdown() });
    }
}

// ===========================================================================
// The Loro engine: what a boot, a save and a sync wait on
// ===========================================================================

/// One space's Loro engine where a user waits on it: the export a save and a
/// snapshot catch-up write, the rehydrate boot runs per space, the cold first
/// sync one dispatch must finish inside `HANDSHAKE_TIMEOUT`, and two devices
/// editing one block between syncs. The 100K scale, the heap and snapshot
/// sizes, the attachment scan and the pulled vault stay unbudgeted criterion
/// groups in `engine_bench` (`loro_snapshot`, `pulled_vault`).
mod loro_engine {
    use super::*;
    use agaric_engine::loro::engine::LoroEngine;
    use agaric_sync::sync_protocol::loro_sync::{ApplyOutcome, apply_remote};
    use agaric_sync::sync_protocol::loro_sync_types::{
        LORO_SYNC_PROTOCOL_VERSION, LoroSyncMessage,
    };
    use criterion::SamplingMode;
    use std::hint::black_box;

    const DEVICE_A: &str = "01SLOLORODEVICEA0000000001";
    const DEVICE_B: &str = "01SLOLORODEVICEB0000000001";
    const SPACE: &str = "01SLOLOROSPACE000000000001";
    /// `loro_snapshot_bench`'s 10K scale after ten rounds of one edit to every
    /// block, so the history outweighs the live text. Its 100K scale costs a
    /// cold first sync of about half a minute a sample, too long for this lane.
    const BLOCKS: usize = 10_000;
    const EDIT_ROUNDS: usize = 10;
    const SCALE: &str = "10Kx10";
    const BLOCKS_PER_PAGE: usize = 100;
    const EDIT: &str = "word ";
    /// Sync rounds of the merge probe. The probe keeps the block's text a fixed
    /// size, so a round costs the same at any history unless the merge itself
    /// grows with it; at this many rounds such growth outweighs the constant
    /// cost of a round many times over.
    const MERGE_ROUNDS: usize = 1_000;
    const EXPORT_BUDGET_MS: f64 = 10.0;
    const REHYDRATE_BUDGET_MS: f64 = 500.0;
    /// Far inside the `HANDSHAKE_TIMEOUT` a dispatch must finish in.
    const COLD_FIRST_SYNC_BUDGET_MS: f64 = 10_000.0;
    const MERGE_BUDGET_MS: f64 = 500.0;

    fn block_id(i: usize) -> String {
        format!("01SLOLOROBLOCK{i:012}")
    }

    /// A's engine holding [`BLOCKS`] blocks after [`EDIT_ROUNDS`] edits to each,
    /// written through the engine's create and edit paths.
    fn seed_engine() -> (LoroEngine, Vec<String>) {
        let mut engine = LoroEngine::with_peer_id(DEVICE_A).expect("engine");
        let ids: Vec<String> = (0..BLOCKS).map(block_id).collect();
        for (i, id) in ids.iter().enumerate() {
            let slot = i % BLOCKS_PER_PAGE;
            if slot == 0 {
                engine
                    .apply_create_block_at(id, "page", "page", None, i / BLOCKS_PER_PAGE)
                    .expect("seed page");
            } else {
                let page = &ids[i - slot];
                engine
                    .apply_create_block_at(id, "content", "block content", Some(page), slot - 1)
                    .expect("seed block");
            }
        }
        for _ in 0..EDIT_ROUNDS {
            for id in &ids {
                engine.apply_edit_content(id, 0, 0, EDIT).expect("edit");
            }
        }
        (engine, ids)
    }

    /// Boot's rehydrate of one space on B, ending with one block read so a
    /// lazily decoded doc pays its decode here.
    fn rehydrate(snapshot: &[u8], read_id: &str) -> LoroEngine {
        let mut engine = LoroEngine::with_peer_id(DEVICE_B).expect("engine");
        engine.import_deferring_index(snapshot).expect("import");
        engine.rebuild_index_after_import();
        black_box(engine.read_block(read_id).expect("read"));
        engine
    }

    /// A vault on B that has never seen the space: a fresh database and no
    /// engine. The `TempDir` must outlive the pool.
    struct ColdVault {
        pool: SqlitePool,
        registry: LoroEngineRegistry,
        _dir: TempDir,
    }

    async fn cold_vault() -> ColdVault {
        let dir = TempDir::new().unwrap();
        let pool = fresh_pool(&dir, "slo_loro_cold").await;
        ColdVault {
            pool,
            registry: LoroEngineRegistry::new(),
            _dir: dir,
        }
    }

    /// One sync dispatch carrying the whole space: the inbox write, the import
    /// and the SQL projection of every block.
    async fn cold_first_sync(vault: &ColdVault, snapshot: &[u8]) {
        let msg = LoroSyncMessage::Snapshot {
            protocol_version: LORO_SYNC_PROTOCOL_VERSION,
            space_id: SpaceId::from_trusted(SPACE),
            bytes: snapshot.to_vec(),
        };
        let outcome = apply_remote(&vault.pool, &vault.registry, DEVICE_B, msg)
            .await
            .expect("apply_remote");
        assert!(
            matches!(outcome, ApplyOutcome::Imported { .. }),
            "the snapshot imports, got {outcome:?}"
        );
    }

    /// Export, rehydrate and cold first sync of the seeded space.
    pub(super) fn bench_loro_space_paths(c: &mut Criterion) {
        let rt = Runtime::new().unwrap();
        let (engine, ids) = seed_engine();
        // A content block, not a page: `BLOCKS / 2` starts a page.
        let read_id = ids[BLOCKS / 2 + 1].clone();
        let snapshot = engine.export_snapshot().expect("export snapshot");

        // Shape probe: the rehydrated doc holds every block, with every edit.
        let probe = rehydrate(&snapshot, &read_id);
        assert_eq!(
            probe.read_block_content(&read_id).expect("read").as_deref(),
            Some(format!("{}block content", EDIT.repeat(EDIT_ROUNDS)).as_str())
        );
        assert_eq!(
            ids.iter().filter(|id| probe.contains_block(id)).count(),
            BLOCKS,
            "the rehydrated index holds every seeded block"
        );
        drop(probe);

        // Shape probe: a cold first sync projects every block into SQL.
        let projected: i64 = rt.block_on(async {
            let vault = cold_vault().await;
            cold_first_sync(&vault, &snapshot).await;
            sqlx::query_scalar("SELECT COUNT(*) FROM blocks")
                .fetch_one(&vault.pool)
                .await
                .unwrap()
        });
        assert_eq!(
            projected, BLOCKS as i64,
            "a cold first sync projects every block"
        );

        let (export, rehydrated, cold) = (Acc::new(), Acc::new(), Acc::new());
        let mut group = c.benchmark_group("interactive_slo");
        group.sample_size(SAMPLE_SIZE);
        // A cold first sync takes seconds; linear sampling would run it 55 times.
        group.sampling_mode(SamplingMode::Flat);
        group.bench_function(format!("loro export @ {SCALE}"), |b| {
            b.iter_custom(|iters| {
                let start = Instant::now();
                for _ in 0..iters {
                    black_box(engine.export_snapshot().expect("export snapshot"));
                }
                let elapsed = start.elapsed();
                export.record(elapsed, iters);
                elapsed
            });
        });
        group.bench_function(format!("loro rehydrate @ {SCALE}"), |b| {
            b.iter_custom(|iters| {
                let mut total = Duration::ZERO;
                for _ in 0..iters {
                    let start = Instant::now();
                    let engine = rehydrate(&snapshot, &read_id);
                    total += start.elapsed();
                    drop(engine);
                }
                rehydrated.record(total, iters);
                total
            });
        });
        group.bench_function(format!("loro cold_first_sync @ {SCALE}"), |b| {
            b.iter_custom(|iters| {
                let mut total = Duration::ZERO;
                for _ in 0..iters {
                    let vault = rt.block_on(cold_vault());
                    let start = Instant::now();
                    rt.block_on(cold_first_sync(&vault, &snapshot));
                    total += start.elapsed();
                }
                cold.record(total, iters);
                total
            });
        });
        group.finish();

        assert_under_budget(&format!("loro export @ {SCALE}"), &export, EXPORT_BUDGET_MS);
        assert_under_budget(
            &format!("loro rehydrate @ {SCALE}"),
            &rehydrated,
            REHYDRATE_BUDGET_MS,
        );
        assert_under_budget(
            &format!("loro cold_first_sync @ {SCALE}"),
            &cold,
            COLD_FIRST_SYNC_BUDGET_MS,
        );
    }

    /// A and B, both holding one block whose text is two words.
    fn merge_pair() -> (LoroEngine, LoroEngine) {
        let mut a = LoroEngine::with_peer_id(DEVICE_A).expect("engine");
        let page = block_id(0);
        a.apply_create_block_at(&page, "page", "page", None, 0)
            .expect("page");
        a.apply_create_block_at(&block_id(1), "content", "a b", Some(&page), 0)
            .expect("block");
        let mut b = LoroEngine::with_peer_id(DEVICE_B).expect("engine");
        b.import(&a.export_snapshot().expect("export"))
            .expect("import");
        (a, b)
    }

    /// [`MERGE_ROUNDS`] syncs between A and B. Before each, A rewrites the
    /// block's first word and B its last, through the edit path an `EditBlock`
    /// takes; then each exports what the other lacks and imports the other's
    /// update through the path a received sync message takes.
    fn merge_rounds(a: &mut LoroEngine, b: &mut LoroEngine) {
        let id = block_id(1);
        for round in 0..MERGE_ROUNDS {
            let text = a.read_block_content(&id).expect("read").expect("block");
            let (_, last) = text.split_once(' ').expect("two words");
            a.apply_edit_via_diff_splice(&id, &format!("a{round} {last}"))
                .expect("edit on A");
            let text = b.read_block_content(&id).expect("read").expect("block");
            let (first, _) = text.split_once(' ').expect("two words");
            b.apply_edit_via_diff_splice(&id, &format!("{first} b{round}"))
                .expect("edit on B");
            let to_b = a
                .export_update_since(&b.version_vector())
                .expect("export A");
            let to_a = b
                .export_update_since(&a.version_vector())
                .expect("export B");
            a.import_with_changed_purged_tagscope(&to_a)
                .expect("import on A");
            b.import_with_changed_purged_tagscope(&to_b)
                .expect("import on B");
        }
    }

    /// Two devices editing the same block between syncs, the shape whose cost
    /// grew with its history in loro 1.13.7.
    pub(super) fn bench_loro_concurrent_edit_merge(c: &mut Criterion) {
        let cmd = format!("loro concurrent_edit_merge @ {MERGE_ROUNDS} rounds");

        // Shape probe: every round merged both edits, on both devices.
        let (mut a, mut b) = merge_pair();
        merge_rounds(&mut a, &mut b);
        let last = MERGE_ROUNDS - 1;
        let merged = Some(format!("a{last} b{last}"));
        assert_eq!(a.read_block_content(&block_id(1)).expect("read"), merged);
        assert_eq!(b.read_block_content(&block_id(1)).expect("read"), merged);

        let acc = Acc::new();
        let mut group = c.benchmark_group("interactive_slo");
        group.sample_size(SAMPLE_SIZE);
        group.sampling_mode(SamplingMode::Flat);
        group.bench_function(&cmd, |bencher| {
            bencher.iter_custom(|iters| {
                let mut total = Duration::ZERO;
                for _ in 0..iters {
                    let (mut a, mut b) = merge_pair();
                    let start = Instant::now();
                    merge_rounds(&mut a, &mut b);
                    total += start.elapsed();
                }
                acc.record(total, iters);
                total
            });
        });
        group.finish();
        assert_under_budget(&cmd, &acc, MERGE_BUDGET_MS);
    }
}

// Probes in alphabetical order, so a new one lands beside its neighbours; each documents itself.
criterion_group!(
    slo_green,
    bench_add_tag,
    bench_advanced_query_sorted,
    bench_batch_resolve,
    bench_count_agenda_batch_by_source,
    bench_count_backlinks_batch,
    bench_count_property_usage,
    bench_create_block,
    bench_delete_restore_block,
    bench_edit_block,
    bench_enter_split_and_merge,
    bench_export_page_markdown,
    bench_filtered_blocks_query,
    bench_get_block,
    bench_get_properties,
    bench_journal_week_open,
    bench_list_all_tags_in_space_10k,
    bench_list_all_tags_in_space_1k,
    bench_list_blocks,
    bench_list_page_attachments,
    bench_list_page_links,
    bench_list_pages_with_metadata,
    bench_list_pages_with_metadata_namespace,
    bench_list_projected_agenda,
    bench_list_projected_agenda_past_day,
    bench_load_page_subtree,
    bench_move_block,
    bench_move_block_cross_page,
    bench_oplog_spread_100k_ops,
    bench_oplog_spread_300k_ops,
    bench_page_mode_reads_at_cap,
    bench_page_mode_reads_at_twice_cap,
    bench_preview_property_type_change,
    bench_preview_space_move,
    bench_query_by_property_selective_value,
    bench_reindex_fts_references,
    bench_revert_ops_50op_at_100k,
    bench_search_blocks_short_query,
    bench_search_blocks_short_terms,
    bench_search_blocks_under_tag,
    bench_search_blocks_word_query,
    bench_set_property,
    bench_sweep_deferred_purges,
    loro_engine::bench_loro_concurrent_edit_merge,
    loro_engine::bench_loro_space_paths,
    mcp_reads::bench_mcp_get_journal,
    mcp_reads::bench_mcp_get_page_markdown,
    mcp_reads::bench_mcp_query,
    mcp_reads::bench_mcp_resolve,
    mcp_reads::bench_mcp_search,
    page_heavy::bench_page_heavy_vault,
);

criterion_group!(
    slo_problem,
    bench_tags_cache_direct_query,
    bench_query_by_property_broad_value,
    bench_pages_cache_counts_direct_query,
    bench_pages_mostlinked_sort_cache,
    bench_pages_mostlinked_sort_live,
    bench_list_unlinked_references_collapsed,
    bench_list_backlinks_grouped_5k,
    bench_count_unlinked_references,
    bench_filtered_blocks_query_broad_key,
    problem_tier_verdict,
);

criterion_main!(slo_green, slo_problem);
