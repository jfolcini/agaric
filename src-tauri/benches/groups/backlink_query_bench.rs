//! Criterion benchmarks for the backlink query pipeline:
//!   - `eval_backlink_query`  — core filtered/sorted/paginated backlink lookup
//!   - `list_property_keys`   — distinct property key listing
//!   - `count_backlinks_batch_inner` / `list_unlinked_references_inner` — the
//!     command wrappers over the same edges

use criterion::{BenchmarkId, Criterion, criterion_group};

use agaric_lib::commands::{count_backlinks_batch_inner, list_unlinked_references_inner};
use agaric_lib::db::init_pool;
use agaric_store::backlink::{
    BacklinkFilter, BacklinkSort, CompareOp, SortDir, eval_backlink_query, list_property_keys,
};
use agaric_store::pagination::PageRequest;

use sqlx::SqlitePool;
use tempfile::TempDir;
use tokio::runtime::Runtime;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/// Spin up a fresh SQLite pool (with migrations) in a temp directory.
async fn fresh_pool(dir: &TempDir, name: &str) -> SqlitePool {
    let db_path = dir.path().join(format!("{name}.db"));
    init_pool(&db_path).await.unwrap()
}

/// The space every block the scoped benches read lives in.
const BENCH_SPACE_ID: &str = "01BENCHSPACE00000000000001";

/// Register [`BENCH_SPACE_ID`] and move every seeded block into it.
async fn put_every_block_in_bench_space(pool: &SqlitePool) {
    for sql in [
        "INSERT OR IGNORE INTO blocks (id, block_type, content, page_id) \
         VALUES (?1, 'page', 'Bench', ?1)",
        "INSERT OR IGNORE INTO spaces (id) VALUES (?1)",
        "UPDATE blocks SET space_id = ?1 WHERE id <> ?1",
    ] {
        sqlx::query(sql)
            .bind(BENCH_SPACE_ID)
            .execute(pool)
            .await
            .unwrap();
    }
}

// ---------------------------------------------------------------------------
// Seed helpers — raw SQL in transactions for speed
// ---------------------------------------------------------------------------

/// Seed a target block + `n` source blocks that link to it with full metadata.
///
/// Data distribution:
/// - Every 10th source includes "benchmark" in content (10% FTS match rate)
/// - Every 5th source has parent_id set to TARGET (20% parent relationship)
/// - Every 4th source is tagged with TAG01 (25% tag match rate)
/// - Every 3rd source has severity="high" (33% property match rate)
/// - All sources have `score` (num) and `duedate` (date) properties
///
/// This distribution is designed to test realistic filter selectivity.
///
/// Note: the free-form property keys are deliberately `severity`/`duedate`
/// rather than the column-backed `priority`/`due_date`, which migration
/// 0088's `key_not_reserved` CHECK forbids in `block_properties`. The keys
/// are arbitrary for what this bench measures (free-form property-filter
/// selectivity), so non-reserved names keep the seed valid.
async fn seed_backlinks_full(pool: &SqlitePool, n: usize) {
    let mut tx = pool.begin().await.unwrap();

    // Target block
    sqlx::query(
        // A 'page' block must set `page_id = id` (migration 0073's
        // `page_id_self_for_pages` CHECK).
        "INSERT INTO blocks (id, block_type, content, page_id) VALUES ('TARGET', 'page', 'Target Page', 'TARGET')",
    )
    .execute(&mut *tx)
    .await
    .unwrap();

    // Tag block for HasTag filter benchmarks
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content) VALUES ('TAG01', 'tag', 'bench-tag')",
    )
    .execute(&mut *tx)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO tags_cache (tag_id, name, usage_count, updated_at) \
         VALUES ('TAG01', 'bench-tag', 0, '2025-01-01T00:00:00Z')",
    )
    .execute(&mut *tx)
    .await
    .unwrap();

    for i in 0..n {
        let id = format!("SRC{i:020}");
        let extra = if i % 10 == 0 { " benchmark" } else { "" };
        let content = format!("Source block {i} with some content{extra}");
        let parent = if i % 5 == 0 { Some("TARGET") } else { None };

        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id) \
             VALUES (?, 'content', ?, ?)",
        )
        .bind(&id)
        .bind(&content)
        .bind(parent)
        .execute(&mut *tx)
        .await
        .unwrap();

        // Link source → target
        sqlx::query("INSERT INTO block_links (source_id, target_id) VALUES (?, 'TARGET')")
            .bind(&id)
            .execute(&mut *tx)
            .await
            .unwrap();

        // FTS entry (stripped content = content itself for bench purposes)
        sqlx::query("INSERT INTO fts_blocks (block_id, stripped) VALUES (?, ?)")
            .bind(&id)
            .bind(&content)
            .execute(&mut *tx)
            .await
            .unwrap();

        // Properties
        sqlx::query(
            "INSERT INTO block_properties (block_id, key, value_text) VALUES (?, 'severity', ?)",
        )
        .bind(&id)
        .bind(if i % 3 == 0 { "high" } else { "low" })
        .execute(&mut *tx)
        .await
        .unwrap();

        sqlx::query(
            "INSERT INTO block_properties (block_id, key, value_num) VALUES (?, 'score', ?)",
        )
        .bind(&id)
        .bind(i as f64)
        .execute(&mut *tx)
        .await
        .unwrap();

        sqlx::query(
            "INSERT INTO block_properties (block_id, key, value_date) VALUES (?, 'duedate', ?)",
        )
        .bind(&id)
        .bind(format!("2025-{:02}-{:02}", (i % 12) + 1, (i % 28) + 1))
        .execute(&mut *tx)
        .await
        .unwrap();

        // Tag every 4th block
        if i % 4 == 0 {
            sqlx::query("INSERT INTO block_tags (block_id, tag_id) VALUES (?, 'TAG01')")
                .bind(&id)
                .execute(&mut *tx)
                .await
                .unwrap();
        }
    }

    tx.commit().await.unwrap();
}

/// Lightweight seed: target + `n` source blocks with links only (no FTS/props/tags).
async fn seed_backlinks_minimal(pool: &SqlitePool, n: usize) {
    let mut tx = pool.begin().await.unwrap();

    sqlx::query(
        // A 'page' block must set `page_id = id` (migration 0073's
        // `page_id_self_for_pages` CHECK).
        "INSERT INTO blocks (id, block_type, content, page_id) VALUES ('TARGET', 'page', 'Target Page', 'TARGET')",
    )
    .execute(&mut *tx)
    .await
    .unwrap();

    for i in 0..n {
        let id = format!("SRC{i:020}");
        let content = format!("Source block {i}");
        sqlx::query("INSERT INTO blocks (id, block_type, content) VALUES (?, 'content', ?)")
            .bind(&id)
            .bind(&content)
            .execute(&mut *tx)
            .await
            .unwrap();

        sqlx::query("INSERT INTO block_links (source_id, target_id) VALUES (?, 'TARGET')")
            .bind(&id)
            .execute(&mut *tx)
            .await
            .unwrap();
    }

    tx.commit().await.unwrap();
}

/// Seed `n` blocks with 2 properties each (for list_property_keys bench).
async fn seed_blocks_with_properties(pool: &SqlitePool, n: usize) {
    let mut tx = pool.begin().await.unwrap();

    for i in 0..n {
        let id = format!("BLK{i:020}");
        sqlx::query("INSERT INTO blocks (id, block_type, content) VALUES (?, 'content', ?)")
            .bind(&id)
            .bind(format!("Block {i}"))
            .execute(&mut *tx)
            .await
            .unwrap();

        sqlx::query(
            "INSERT INTO block_properties (block_id, key, value_text) VALUES (?, 'severity', 'high')",
        )
        .bind(&id)
        .execute(&mut *tx)
        .await
        .unwrap();

        sqlx::query(
            "INSERT INTO block_properties (block_id, key, value_num) VALUES (?, 'score', ?)",
        )
        .bind(&id)
        .bind(i as f64)
        .execute(&mut *tx)
        .await
        .unwrap();
    }

    tx.commit().await.unwrap();
}

// ===========================================================================
// 1. eval_query group — varying DB sizes, no filters
// ===========================================================================

fn bench_eval_query(c: &mut Criterion) {
    let rt = Runtime::new().unwrap();
    let mut group = c.benchmark_group("eval_query");

    let page = PageRequest::new(None, None).unwrap();

    for count in [10, 100, 1_000] {
        let dir = TempDir::new().unwrap();
        let pool = rt.block_on(fresh_pool(&dir, &format!("eval_{count}")));
        rt.block_on(seed_backlinks_minimal(&pool, count));

        group.bench_with_input(BenchmarkId::from_parameter(count), &count, |b, _| {
            b.to_async(&rt)
                .iter(|| eval_backlink_query(&pool, "TARGET", None, None, &page, None));
        });
    }
    group.finish();
}

// ===========================================================================
// 2. filter group — different filter types (~100 backlinks)
// ===========================================================================

fn bench_filter(c: &mut Criterion) {
    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "filter"));
    rt.block_on(seed_backlinks_full(&pool, 100));

    let page = PageRequest::new(None, None).unwrap();

    let mut group = c.benchmark_group("filter");

    // Contains (FTS)
    group.bench_function("contains", |b| {
        b.to_async(&rt).iter(|| {
            let filters = vec![BacklinkFilter::Contains {
                query: "benchmark".into(),
            }];
            eval_backlink_query(&pool, "TARGET", Some(filters), None, &page, None)
        });
    });

    // BlockType
    group.bench_function("block_type", |b| {
        b.to_async(&rt).iter(|| {
            let filters = vec![BacklinkFilter::BlockType {
                block_type: "content".into(),
            }];
            eval_backlink_query(&pool, "TARGET", Some(filters), None, &page, None)
        });
    });

    // HasTag
    group.bench_function("has_tag", |b| {
        b.to_async(&rt).iter(|| {
            let filters = vec![BacklinkFilter::HasTag {
                tag_id: "TAG01".into(),
            }];
            eval_backlink_query(&pool, "TARGET", Some(filters), None, &page, None)
        });
    });

    // PropertyText Eq
    group.bench_function("property_text_eq", |b| {
        b.to_async(&rt).iter(|| {
            let filters = vec![BacklinkFilter::PropertyText {
                key: "severity".into(),
                op: CompareOp::Eq,
                value: "high".into(),
            }];
            eval_backlink_query(&pool, "TARGET", Some(filters), None, &page, None)
        });
    });

    // And compound (BlockType + Contains)
    group.bench_function("and_compound", |b| {
        b.to_async(&rt).iter(|| {
            let filters = vec![BacklinkFilter::And {
                filters: vec![
                    BacklinkFilter::BlockType {
                        block_type: "content".into(),
                    },
                    BacklinkFilter::Contains {
                        query: "benchmark".into(),
                    },
                ],
            }];
            eval_backlink_query(&pool, "TARGET", Some(filters), None, &page, None)
        });
    });

    // Or compound (HasTag | PropertyText)
    group.bench_function("or_compound", |b| {
        b.to_async(&rt).iter(|| {
            let filters = vec![BacklinkFilter::Or {
                filters: vec![
                    BacklinkFilter::HasTag {
                        tag_id: "TAG01".into(),
                    },
                    BacklinkFilter::PropertyText {
                        key: "severity".into(),
                        op: CompareOp::Eq,
                        value: "high".into(),
                    },
                ],
            }];
            eval_backlink_query(&pool, "TARGET", Some(filters), None, &page, None)
        });
    });

    // PropertyNum Gt
    group.bench_function("property_num_gt", |b| {
        b.to_async(&rt).iter(|| {
            let filters = vec![BacklinkFilter::PropertyNum {
                key: "score".into(),
                op: CompareOp::Gt,
                value: 50.0,
            }];
            eval_backlink_query(&pool, "TARGET", Some(filters), None, &page, None)
        });
    });

    // PropertyDate Eq
    group.bench_function("property_date_eq", |b| {
        b.to_async(&rt).iter(|| {
            let filters = vec![BacklinkFilter::PropertyDate {
                key: "duedate".into(),
                op: CompareOp::Eq,
                value: "2025-06-15".into(),
            }];
            eval_backlink_query(&pool, "TARGET", Some(filters), None, &page, None)
        });
    });

    // PropertyIsSet
    group.bench_function("property_is_set", |b| {
        b.to_async(&rt).iter(|| {
            let filters = vec![BacklinkFilter::PropertyIsSet {
                key: "severity".into(),
            }];
            eval_backlink_query(&pool, "TARGET", Some(filters), None, &page, None)
        });
    });

    // PropertyIsEmpty
    group.bench_function("property_is_empty", |b| {
        b.to_async(&rt).iter(|| {
            let filters = vec![BacklinkFilter::PropertyIsEmpty {
                key: "nonexistent_key".into(),
            }];
            eval_backlink_query(&pool, "TARGET", Some(filters), None, &page, None)
        });
    });

    // Not compound
    group.bench_function("not_compound", |b| {
        b.to_async(&rt).iter(|| {
            let filters = vec![BacklinkFilter::Not {
                filter: Box::new(BacklinkFilter::BlockType {
                    block_type: "tag".into(),
                }),
            }];
            eval_backlink_query(&pool, "TARGET", Some(filters), None, &page, None)
        });
    });

    // HasTagPrefix
    group.bench_function("has_tag_prefix", |b| {
        b.to_async(&rt).iter(|| {
            let filters = vec![BacklinkFilter::HasTagPrefix {
                prefix: "bench".into(),
            }];
            eval_backlink_query(&pool, "TARGET", Some(filters), None, &page, None)
        });
    });

    // CreatedInRange
    group.bench_function("created_in_range", |b| {
        b.to_async(&rt).iter(|| {
            let filters = vec![BacklinkFilter::CreatedInRange {
                after: Some("2025-01-01T00:00:00Z".into()),
                before: Some("2025-12-31T23:59:59Z".into()),
            }];
            eval_backlink_query(&pool, "TARGET", Some(filters), None, &page, None)
        });
    });

    // Empty result (filter that matches nothing)
    group.bench_function("empty_result", |b| {
        b.to_async(&rt).iter(|| {
            let filters = vec![BacklinkFilter::Contains {
                query: "nonexistent_word_xyz".into(),
            }];
            eval_backlink_query(&pool, "TARGET", Some(filters), None, &page, None)
        });
    });

    group.finish();
}

// ===========================================================================
// 3. sort group — different sort types (~100 backlinks)
// ===========================================================================

fn bench_sort(c: &mut Criterion) {
    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "sort"));
    rt.block_on(seed_backlinks_full(&pool, 100));

    let page = PageRequest::new(None, None).unwrap();

    let mut group = c.benchmark_group("sort");

    // Created Asc
    group.bench_function("created_asc", |b| {
        b.to_async(&rt).iter(|| {
            let sort = BacklinkSort::Created { dir: SortDir::Asc };
            eval_backlink_query(&pool, "TARGET", None, Some(sort), &page, None)
        });
    });

    // Created Desc
    group.bench_function("created_desc", |b| {
        b.to_async(&rt).iter(|| {
            let sort = BacklinkSort::Created { dir: SortDir::Desc };
            eval_backlink_query(&pool, "TARGET", None, Some(sort), &page, None)
        });
    });

    // PropertyText sort
    group.bench_function("property_text", |b| {
        b.to_async(&rt).iter(|| {
            let sort = BacklinkSort::PropertyText {
                key: "severity".into(),
                dir: SortDir::Asc,
            };
            eval_backlink_query(&pool, "TARGET", None, Some(sort), &page, None)
        });
    });

    // PropertyNum sort
    group.bench_function("property_num", |b| {
        b.to_async(&rt).iter(|| {
            let sort = BacklinkSort::PropertyNum {
                key: "score".into(),
                dir: SortDir::Asc,
            };
            eval_backlink_query(&pool, "TARGET", None, Some(sort), &page, None)
        });
    });

    // PropertyDate sort
    group.bench_function("property_date", |b| {
        b.to_async(&rt).iter(|| {
            let sort = BacklinkSort::PropertyDate {
                key: "duedate".into(),
                dir: SortDir::Asc,
            };
            eval_backlink_query(&pool, "TARGET", None, Some(sort), &page, None)
        });
    });

    group.finish();
}

// ===========================================================================
// 4. pagination group — cursor-based paging (~500 backlinks)
// ===========================================================================

fn bench_pagination(c: &mut Criterion) {
    let rt = Runtime::new().unwrap();
    let dir = TempDir::new().unwrap();
    let pool = rt.block_on(fresh_pool(&dir, "pagination"));
    rt.block_on(seed_backlinks_minimal(&pool, 500));

    let mut group = c.benchmark_group("pagination");

    // First page (limit=20, no cursor)
    let first_page = PageRequest::new(None, Some(20)).unwrap();
    group.bench_function("first_page", |b| {
        b.to_async(&rt)
            .iter(|| eval_backlink_query(&pool, "TARGET", None, None, &first_page, None));
    });

    // Sequential 3-page walk
    group.bench_function("three_page_walk", |b| {
        b.to_async(&rt).iter(|| {
            let pool = pool.clone();
            async move {
                // Page 1
                let page1 = PageRequest::new(None, Some(20)).unwrap();
                let resp1 = eval_backlink_query(&pool, "TARGET", None, None, &page1, None)
                    .await
                    .unwrap();

                // Page 2
                if let Some(cursor) = resp1.next_cursor {
                    let page2 = PageRequest::new(Some(cursor), Some(20)).unwrap();
                    let resp2 = eval_backlink_query(&pool, "TARGET", None, None, &page2, None)
                        .await
                        .unwrap();

                    // Page 3
                    if let Some(cursor2) = resp2.next_cursor {
                        let page3 = PageRequest::new(Some(cursor2), Some(20)).unwrap();
                        eval_backlink_query(&pool, "TARGET", None, None, &page3, None)
                            .await
                            .unwrap();
                    }
                }
            }
        });
    });

    group.finish();
}

// ===========================================================================
// 5. list_property_keys group
// ===========================================================================

fn bench_list_property_keys(c: &mut Criterion) {
    let rt = Runtime::new().unwrap();
    let mut group = c.benchmark_group("list_property_keys");

    for count in [100, 1_000] {
        let dir = TempDir::new().unwrap();
        let pool = rt.block_on(fresh_pool(&dir, &format!("props_{count}")));
        rt.block_on(seed_blocks_with_properties(&pool, count));
        rt.block_on(put_every_block_in_bench_space(&pool));

        group.bench_with_input(BenchmarkId::from_parameter(count), &count, |b, _| {
            b.to_async(&rt)
                .iter(|| list_property_keys(&pool, BENCH_SPACE_ID));
        });
    }
    group.finish();
}

// ===========================================================================
// 6. scale group — eval_backlink_query at scale with filter + sort
// ===========================================================================

fn bench_scale(c: &mut Criterion) {
    let rt = Runtime::new().unwrap();
    let mut group = c.benchmark_group("scale");

    for count in [100, 1_000, 10_000, 100_000] {
        let dir = TempDir::new().unwrap();
        let pool = rt.block_on(fresh_pool(&dir, &format!("scale_{count}")));
        rt.block_on(seed_backlinks_full(&pool, count));

        group.bench_with_input(BenchmarkId::from_parameter(count), &count, |b, _| {
            let page = PageRequest::new(None, None).unwrap();
            b.to_async(&rt).iter(|| {
                let filters = vec![BacklinkFilter::Contains {
                    query: "benchmark".into(),
                }];
                let sort = BacklinkSort::Created { dir: SortDir::Asc };
                eval_backlink_query(&pool, "TARGET", Some(filters), Some(sort), &page, None)
            });
        });
    }
    group.finish();
}

// ===========================================================================
// 7. count_backlinks_batch — batch backlink counting for multiple pages
// ===========================================================================

/// Seed N content blocks with links pointing to 10 target pages.
async fn seed_backlinks_for_batch(pool: &SqlitePool, n: usize) {
    let mut tx = pool.begin().await.unwrap();

    // Create 10 target pages. A 'page' block must set `page_id = id`
    // (migration 0073's `page_id_self_for_pages` CHECK).
    for p in 0..10 {
        let page_id = format!("PAGE{p:020}");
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

    // Create N source blocks, each linking to one of the 10 pages (round-robin)
    for i in 0..n {
        let src_id = format!("BSRC{i:019}");
        let target_page = format!("PAGE{:020}", i % 10);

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

fn bench_count_backlinks_batch(c: &mut Criterion) {
    let rt = Runtime::new().unwrap();
    let mut group = c.benchmark_group("count_backlinks_batch");

    for count in [100, 1_000, 10_000] {
        let dir = TempDir::new().unwrap();
        let pool = rt.block_on(fresh_pool(&dir, &format!("batch_{count}")));
        rt.block_on(seed_backlinks_for_batch(&pool, count));
        rt.block_on(put_every_block_in_bench_space(&pool));

        let page_ids: Vec<String> = (0..10).map(|p| format!("PAGE{p:020}")).collect();

        group.bench_with_input(BenchmarkId::from_parameter(count), &count, |b, _| {
            let scope = agaric_store::space::SpaceScope::Active(
                agaric_store::space::SpaceId::from_trusted(BENCH_SPACE_ID),
            );
            b.to_async(&rt).iter(|| {
                count_backlinks_batch_inner(
                    &pool,
                    page_ids
                        .clone()
                        .into_iter()
                        .map(Into::into)
                        .collect::<Vec<agaric_core::ulid::PageId>>(),
                    &scope,
                )
            });
        });
    }
    group.finish();
}

// ===========================================================================
// 8. list_unlinked_references — unlinked mention search
// ===========================================================================

/// Seed N content blocks; some contain the target page title as an unlinked mention.
/// Also seeds FTS entries so the unlinked-references query can find them.
async fn seed_unlinked_refs(pool: &SqlitePool, n: usize) {
    let mut tx = pool.begin().await.unwrap();

    // Target page whose title we search for as unlinked mentions. A 'page'
    // block must set `page_id = id` (migration 0073's `page_id_self_for_pages`
    // CHECK).
    let page_id = "UNLINK_TARGET_0000000000";
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, page_id) VALUES (?, 'page', 'Benchmark Topic', ?)",
    )
    .bind(page_id)
    .bind(page_id)
    .execute(&mut *tx)
    .await
    .unwrap();

    for i in 0..n {
        let src_id = format!("USRC{i:019}");
        // Every 5th block mentions the page title text (20% mention rate)
        let content = if i % 5 == 0 {
            format!("This block mentions Benchmark Topic somewhere in block {i}")
        } else {
            format!("Unrelated content in block {i}")
        };

        sqlx::query("INSERT INTO blocks (id, block_type, content) VALUES (?, 'content', ?)")
            .bind(&src_id)
            .bind(&content)
            .execute(&mut *tx)
            .await
            .unwrap();

        // FTS entry for content search
        sqlx::query("INSERT INTO fts_blocks (block_id, stripped) VALUES (?, ?)")
            .bind(&src_id)
            .bind(&content)
            .execute(&mut *tx)
            .await
            .unwrap();
    }

    tx.commit().await.unwrap();
}

fn bench_list_unlinked_references(c: &mut Criterion) {
    let rt = Runtime::new().unwrap();
    let mut group = c.benchmark_group("list_unlinked_references");

    for count in [100, 1_000, 10_000] {
        let dir = TempDir::new().unwrap();
        let pool = rt.block_on(fresh_pool(&dir, &format!("unlinked_{count}")));
        rt.block_on(seed_unlinked_refs(&pool, count));
        rt.block_on(put_every_block_in_bench_space(&pool));

        group.bench_with_input(BenchmarkId::from_parameter(count), &count, |b, _| {
            let scope = agaric_store::space::SpaceScope::Active(
                agaric_store::space::SpaceId::from_trusted(BENCH_SPACE_ID),
            );
            let target = agaric_core::ulid::PageId::from("UNLINK_TARGET_0000000000");
            b.to_async(&rt).iter(|| {
                list_unlinked_references_inner(&pool, &target, None, None, None, Some(50), &scope)
            });
        });
    }
    group.finish();
}

// ===========================================================================
// Criterion harness
// ===========================================================================

// ===========================================================================
// 9. property_sort_scale — #2602 B2: keyset pagination for non-Created sorts.
//    The keyset path fetches one page (LIMIT+1) per request instead of
//    materialising the whole filtered set into Rust, sorting it, and
//    O(n)-`.position()`-scanning to the cursor. `first_page` measures the
//    per-request floor; `deep_page` seeks ~90% through the set — the case the
//    old linear scan paid O(n) for and the keyset seeks past.
// ===========================================================================

fn bench_property_sort_scale(c: &mut Criterion) {
    let rt = Runtime::new().unwrap();
    let mut group = c.benchmark_group("property_sort_scale");

    let sort = || BacklinkSort::PropertyNum {
        key: "score".into(),
        dir: SortDir::Desc,
    };

    for count in [100, 1_000, 10_000, 100_000] {
        let dir = TempDir::new().unwrap();
        let pool = rt.block_on(fresh_pool(&dir, &format!("propsort_{count}")));
        rt.block_on(seed_backlinks_full(&pool, count));

        // First page (no cursor): the per-request floor.
        let first = PageRequest::new(None, Some(50)).unwrap();
        group.bench_with_input(BenchmarkId::new("first_page", count), &count, |b, _| {
            b.to_async(&rt)
                .iter(|| eval_backlink_query(&pool, "TARGET", None, Some(sort()), &first, None));
        });

        // Deep page: walk (once, in setup) to a cursor ~90% through the set,
        // then time fetching the page after it — where the removed linear scan
        // used to cost O(n).
        let deep_cursor: Option<String> = rt.block_on(async {
            let target_depth = count * 9 / 10;
            let mut cursor: Option<String> = None;
            let mut seen = 0usize;
            while seen < target_depth {
                let pr = PageRequest::new(cursor.clone(), Some(200)).unwrap();
                let resp = eval_backlink_query(&pool, "TARGET", None, Some(sort()), &pr, None)
                    .await
                    .unwrap();
                seen += resp.items.len();
                match resp.next_cursor {
                    Some(c) => cursor = Some(c),
                    None => break,
                }
            }
            cursor
        });
        let deep = PageRequest::new(deep_cursor.clone(), Some(50)).unwrap();
        group.bench_with_input(BenchmarkId::new("deep_page", count), &count, |b, _| {
            b.to_async(&rt)
                .iter(|| eval_backlink_query(&pool, "TARGET", None, Some(sort()), &deep, None));
        });
    }
    group.finish();
}

criterion_group!(eval_query_benches, bench_eval_query,);

criterion_group!(filter_benches, bench_filter,);

criterion_group!(sort_benches, bench_sort,);

criterion_group!(pagination_benches, bench_pagination,);

criterion_group!(property_keys_benches, bench_list_property_keys,);

criterion_group!(scale_benches, bench_scale,);

criterion_group!(batch_benches, bench_count_backlinks_batch,);

criterion_group!(unlinked_benches, bench_list_unlinked_references,);

criterion_group!(property_sort_scale_benches, bench_property_sort_scale,);
