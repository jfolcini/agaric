//! DB-level tests for the advanced-query engine.
//!
//! Seeds blocks (varied tags / state / dates / space) into a fresh
//! migrated pool, builds [`AdvancedQueryRequest`]s with [`FilterExpr`]
//! trees, and asserts the matched id set, pagination, cursor resume, and
//! `total_count`. Validation tests cover depth-exceeded, unsupported leaf,
//! and the empty-filter (all-in-space) case.

use super::*;
use crate::filters::FilterExpr;
use crate::filters::primitive::{DatePredicate, FilterPrimitive};
use crate::query::engine::MAX_LIMIT;
use agaric_core::error::AppError;
use sqlx::SqlitePool;
use std::collections::BTreeSet;
use tempfile::TempDir;

const SPACE: &str = "01SPACE00000000000000000A";
const OTHER_SPACE: &str = "01SPACE00000000000000000B";

async fn test_pool() -> (SqlitePool, TempDir) {
    crate::test_support::test_pool().await
}

/// Insert a content block with explicit metadata columns.
#[allow(clippy::too_many_arguments)]
async fn insert_block(
    pool: &SqlitePool,
    id: &str,
    space_id: Option<&str>,
    block_type: &str,
    todo_state: Option<&str>,
    due_date: Option<&str>,
    position: Option<i64>,
) {
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, space_id, todo_state, due_date, position) \
         VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(id)
    .bind(block_type)
    .bind(format!("content {id}"))
    .bind(space_id)
    .bind(todo_state)
    .bind(due_date)
    .bind(position)
    .execute(pool)
    .await
    .unwrap();
}

async fn insert_tag(pool: &SqlitePool, block_id: &str, tag_id: &str) {
    // The tag block must exist (FK) — insert a tag-typed block, ignore dupes.
    sqlx::query("INSERT OR IGNORE INTO blocks (id, block_type, space_id) VALUES (?, 'tag', ?)")
        .bind(tag_id)
        .bind(SPACE)
        .execute(pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO block_tags (block_id, tag_id) VALUES (?, ?)")
        .bind(block_id)
        .bind(tag_id)
        .execute(pool)
        .await
        .unwrap();
}

const TAG_RED: &str = "01TAGRED0000000000000000R";
const TAG_BLUE: &str = "01TAGBLUE000000000000000B";

async fn insert_spaces(pool: &SqlitePool) {
    // `blocks.space_id` is an FK to a block id; insert the space blocks first.
    // The space block itself is unscoped (`space_id` NULL) so it does not
    // self-reference before it exists and stays out of `b.space_id = ?`
    // results.
    for sp in [SPACE, OTHER_SPACE] {
        // A 'page' block must satisfy `page_id = id` (migration 0073 CHECK).
        sqlx::query(
            "INSERT INTO blocks (id, block_type, page_id, space_id) VALUES (?, 'page', ?, NULL)",
        )
        .bind(sp)
        .bind(sp)
        .execute(pool)
        .await
        .unwrap();
        // `blocks.space_id` REFERENCES `spaces(id)` (migration 0089); register
        // the space block in the registry before any member references it.
        sqlx::query("INSERT INTO spaces (id) VALUES (?)")
            .bind(sp)
            .execute(pool)
            .await
            .unwrap();
    }
}

/// Seed a small fixture:
///   B1 — space A, todo TODO,  tag RED,            due 2026-03-01, pos 1
///   B2 — space A, todo DONE,  tag RED + BLUE,     due 2026-03-05, pos 2
///   B3 — space A, todo TODO,  tag BLUE,           due NULL,       pos 3
///   B4 — space A, todo NULL,  (no tags),          due 2026-01-01, pos 4
///   BX — space B, todo TODO,  tag RED,            due 2026-03-01, pos 1
async fn seed(pool: &SqlitePool) {
    insert_spaces(pool).await;
    insert_block(
        pool,
        "01B1000000000000000000000",
        Some(SPACE),
        "content",
        Some("TODO"),
        Some("2026-03-01"),
        Some(1),
    )
    .await;
    insert_block(
        pool,
        "01B2000000000000000000000",
        Some(SPACE),
        "content",
        Some("DONE"),
        Some("2026-03-05"),
        Some(2),
    )
    .await;
    insert_block(
        pool,
        "01B3000000000000000000000",
        Some(SPACE),
        "content",
        Some("TODO"),
        None,
        Some(3),
    )
    .await;
    insert_block(
        pool,
        "01B4000000000000000000000",
        Some(SPACE),
        "content",
        None,
        Some("2026-01-01"),
        Some(4),
    )
    .await;
    insert_block(
        pool,
        "01BX000000000000000000000",
        Some(OTHER_SPACE),
        "content",
        Some("TODO"),
        Some("2026-03-01"),
        Some(1),
    )
    .await;

    insert_tag(pool, "01B1000000000000000000000", TAG_RED).await;
    insert_tag(pool, "01B2000000000000000000000", TAG_RED).await;
    insert_tag(pool, "01B2000000000000000000000", TAG_BLUE).await;
    insert_tag(pool, "01B3000000000000000000000", TAG_BLUE).await;
    insert_tag(pool, "01BX000000000000000000000", TAG_RED).await;
}

fn req(filter: FilterExpr) -> AdvancedQueryRequest {
    AdvancedQueryRequest {
        space_id: SPACE.to_string(),
        filter,
        sort: Vec::new(),
        cursor: None,
        limit: None,
        fulltext: None,
        group_by: None,
        aggregates: Vec::new(),
        in_groups: Vec::new(),
        week_starts_sunday: false,
    }
}

fn leaf(p: FilterPrimitive) -> FilterExpr {
    FilterExpr::Leaf { primitive: p }
}

fn ids(resp: &AdvancedQueryResponse) -> BTreeSet<String> {
    resp.rows
        .iter()
        .map(|r| r.block.id.as_str().to_string())
        .collect()
}

fn set(items: &[&str]) -> BTreeSet<String> {
    items.iter().map(|s| (*s).to_string()).collect()
}

#[tokio::test]
async fn empty_filter_returns_all_blocks_in_space() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;

    // Default filter = And{children:[]} = TRUE.
    let request = req(default_filter());
    let resp = compile_and_run(&pool, request).await.unwrap();

    // All content blocks in SPACE (B1..B4) + the RED tag block (also in SPACE).
    // The tag block is a real block in the space, so it is returned too.
    let got = ids(&resp);
    assert!(got.contains("01B1000000000000000000000"));
    assert!(got.contains("01B2000000000000000000000"));
    assert!(got.contains("01B3000000000000000000000"));
    assert!(got.contains("01B4000000000000000000000"));
    // The other-space block is excluded.
    assert!(!got.contains("01BX000000000000000000000"));
    // total_count is computed on the first page and matches row count.
    assert_eq!(resp.total_count, Some(i64::try_from(got.len()).unwrap()));
    assert!(!resp.has_more);
}

#[tokio::test]
async fn single_leaf_tag_filters_to_tagged_blocks() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;

    let resp = compile_and_run(
        &pool,
        req(leaf(FilterPrimitive::Tag {
            tag: TAG_RED.to_string(),
        })),
    )
    .await
    .unwrap();

    // RED-tagged blocks in SPACE: B1, B2 (BX is in OTHER_SPACE).
    assert_eq!(
        ids(&resp),
        set(&["01B1000000000000000000000", "01B2000000000000000000000"])
    );
    assert_eq!(resp.total_count, Some(2));
}

#[tokio::test]
async fn and_of_two_leaves_intersects() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;

    // tag RED AND state TODO → only B1.
    let f = FilterExpr::And {
        children: vec![
            leaf(FilterPrimitive::Tag {
                tag: TAG_RED.to_string(),
            }),
            leaf(FilterPrimitive::State {
                values: vec!["TODO".to_string()],
                is_null: false,
                exclude: false,
            }),
        ],
    };
    let resp = compile_and_run(&pool, req(f)).await.unwrap();
    assert_eq!(ids(&resp), set(&["01B1000000000000000000000"]));
}

#[tokio::test]
async fn or_of_two_leaves_unions() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;

    // tag RED OR tag BLUE → B1, B2, B3.
    let f = FilterExpr::Or {
        children: vec![
            leaf(FilterPrimitive::Tag {
                tag: TAG_RED.to_string(),
            }),
            leaf(FilterPrimitive::Tag {
                tag: TAG_BLUE.to_string(),
            }),
        ],
    };
    let resp = compile_and_run(&pool, req(f)).await.unwrap();
    assert_eq!(
        ids(&resp),
        set(&[
            "01B1000000000000000000000",
            "01B2000000000000000000000",
            "01B3000000000000000000000"
        ])
    );
}

#[tokio::test]
async fn not_complements_within_space() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;

    // NOT (state TODO) → blocks whose state is not TODO: B2 (DONE), B4 (NULL),
    // plus the RED tag block (state NULL). Crucially B1, B3 (TODO) excluded.
    let f = FilterExpr::Not {
        child: Box::new(leaf(FilterPrimitive::State {
            values: vec!["TODO".to_string()],
            is_null: false,
            exclude: false,
        })),
    };
    let resp = compile_and_run(&pool, req(f)).await.unwrap();
    let got = ids(&resp);
    assert!(got.contains("01B2000000000000000000000"));
    assert!(got.contains("01B4000000000000000000000"));
    assert!(!got.contains("01B1000000000000000000000"));
    assert!(!got.contains("01B3000000000000000000000"));
}

#[tokio::test]
async fn date_leaf_due_before() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;

    // due-date Before 2026-03-01 → only B4 (2026-01-01). NULL due (B3) is
    // guarded out by the `IS NOT NULL` predicate.
    let f = leaf(FilterPrimitive::DueDate {
        predicate: DatePredicate::Before {
            date: "2026-03-01".to_string(),
        },
    });
    let resp = compile_and_run(&pool, req(f)).await.unwrap();
    assert_eq!(ids(&resp), set(&["01B4000000000000000000000"]));
}

/// `has-property` on a column-backed key reads its `blocks` column,
/// where migration 0088 keeps it, instead of matching no `block_properties`
/// row.
#[tokio::test]
async fn has_property_on_a_column_backed_key_reads_its_blocks_column() {
    use crate::filters::primitive::{PropertyPredicate, PropertyValue};
    let (pool, _d) = test_pool().await;
    seed(&pool).await;
    let has = |key: &str, predicate: PropertyPredicate| {
        req(leaf(FilterPrimitive::HasProperty {
            key: key.to_string(),
            predicate,
        }))
    };

    let resp = compile_and_run(&pool, has("todo_state", PropertyPredicate::Exists))
        .await
        .unwrap();
    assert_eq!(
        ids(&resp),
        set(&[
            "01B1000000000000000000000",
            "01B2000000000000000000000",
            "01B3000000000000000000000"
        ])
    );

    let before_march_2 = PropertyPredicate::Lt {
        value: PropertyValue::Date {
            value: "2026-03-02".to_string(),
        },
    };
    let resp = compile_and_run(&pool, has("due_date", before_march_2))
        .await
        .unwrap();
    assert_eq!(
        ids(&resp),
        set(&["01B1000000000000000000000", "01B4000000000000000000000"])
    );

    // `space` is `blocks.space_id`, which the two tag blocks carry as well.
    let in_space = PropertyPredicate::Eq {
        value: PropertyValue::Ref {
            value: SPACE.to_string(),
        },
    };
    let resp = compile_and_run(&pool, has("space", in_space))
        .await
        .unwrap();
    assert_eq!(
        ids(&resp),
        set(&[
            "01B1000000000000000000000",
            "01B2000000000000000000000",
            "01B3000000000000000000000",
            "01B4000000000000000000000",
            TAG_RED,
            TAG_BLUE
        ])
    );
}

/// `Contains` and `StartsWith` on a column-backed key match the text the
/// `blocks` column holds, as they do a property row's text: case ignored, the
/// substring anywhere for one and only at the start for the other.
#[tokio::test]
async fn has_property_substring_on_a_column_backed_key_reads_its_blocks_column() {
    use crate::filters::primitive::{PropertyPredicate, PropertyValue};
    let (pool, _d) = test_pool().await;
    seed(&pool).await;
    let matching = |predicate: PropertyPredicate| {
        req(leaf(FilterPrimitive::HasProperty {
            key: "todo_state".to_string(),
            predicate,
        }))
    };
    let text = |value: &str| PropertyValue::Text {
        value: value.to_string(),
    };

    // B1 and B3 are `TODO`, B2 is `DONE`, B4 holds no state.
    let resp = compile_and_run(
        &pool,
        matching(PropertyPredicate::Contains { value: text("on") }),
    )
    .await
    .unwrap();
    assert_eq!(ids(&resp), set(&["01B2000000000000000000000"]));

    let resp = compile_and_run(
        &pool,
        matching(PropertyPredicate::StartsWith { value: text("to") }),
    )
    .await
    .unwrap();
    assert_eq!(
        ids(&resp),
        set(&["01B1000000000000000000000", "01B3000000000000000000000"])
    );

    let resp = compile_and_run(
        &pool,
        matching(PropertyPredicate::StartsWith { value: text("on") }),
    )
    .await
    .unwrap();
    assert_eq!(
        ids(&resp),
        set(&[]),
        "`on` sits inside `DONE`, not at its start"
    );
}

#[tokio::test]
async fn pagination_page_through_equals_one_big_page() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;

    // One big page (limit covers everything).
    let mut big = req(default_filter());
    big.limit = Some(50);
    let big_resp = compile_and_run(&pool, big).await.unwrap();
    let all: Vec<String> = big_resp
        .rows
        .iter()
        .map(|r| r.block.id.as_str().to_string())
        .collect();
    assert!(!big_resp.has_more);

    // Page through with limit 2.
    let mut collected: Vec<String> = Vec::new();
    let mut cursor: Option<String> = None;
    let mut first = true;
    loop {
        let mut page = req(default_filter());
        page.limit = Some(2);
        page.cursor = cursor.clone();
        let resp = compile_and_run(&pool, page).await.unwrap();
        // total_count present on first page only.
        if first {
            assert_eq!(resp.total_count, Some(i64::try_from(all.len()).unwrap()));
            first = false;
        } else {
            assert_eq!(resp.total_count, None);
        }
        for r in &resp.rows {
            collected.push(r.block.id.as_str().to_string());
        }
        if resp.has_more {
            cursor = resp.next_cursor.clone();
            assert!(cursor.is_some());
        } else {
            assert!(resp.next_cursor.is_none());
            break;
        }
    }

    assert_eq!(
        collected, all,
        "page-through order/content must equal one big page"
    );
    // No duplicates / omissions.
    let uniq: BTreeSet<&String> = collected.iter().collect();
    assert_eq!(
        uniq.len(),
        collected.len(),
        "no duplicate rows across pages"
    );
}

#[tokio::test]
async fn sort_by_position_ascending_with_cursor_resume() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;

    let make = |cursor: Option<String>| AdvancedQueryRequest {
        space_id: SPACE.to_string(),
        filter: leaf(FilterPrimitive::State {
            values: vec!["TODO".to_string(), "DONE".to_string()],
            is_null: true,
            exclude: false,
        }),
        sort: vec![SortKey {
            source: SortSource::Column {
                name: SortColumn::Position,
            },
            desc: false,
        }],
        cursor,
        limit: Some(2),
        fulltext: None,
        group_by: None,
        aggregates: Vec::new(),
        in_groups: Vec::new(),
        week_starts_sunday: false,
    };

    let p1 = compile_and_run(&pool, make(None)).await.unwrap();
    assert!(p1.has_more);
    let first_ids: Vec<String> = p1
        .rows
        .iter()
        .map(|r| r.block.id.as_str().to_string())
        .collect();

    let p2 = compile_and_run(&pool, make(p1.next_cursor.clone()))
        .await
        .unwrap();
    let second_ids: Vec<String> = p2
        .rows
        .iter()
        .map(|r| r.block.id.as_str().to_string())
        .collect();

    // The content blocks have positions 1..4; sorted ascending B1,B2,B3,B4.
    // The tag block has NULL position → sorts last. Page 1 = B1,B2.
    assert_eq!(first_ids[0], "01B1000000000000000000000");
    assert_eq!(first_ids[1], "01B2000000000000000000000");
    // No overlap between pages.
    let s1: BTreeSet<_> = first_ids.iter().collect();
    let s2: BTreeSet<_> = second_ids.iter().collect();
    assert!(s1.is_disjoint(&s2), "cursor resume must not repeat rows");
}

#[tokio::test]
async fn sort_by_last_edited_desc() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;

    // Seed op_log so B3 is most-recently edited, B1 oldest.
    let insert_oplog = |bid: &'static str, seq: i64, ms: i64| {
        let pool = pool.clone();
        async move {
            sqlx::query(
                "INSERT INTO op_log (device_id, seq, hash, op_type, payload, created_at, block_id) \
                 VALUES ('dev', ?, ?, 'edit', '{}', ?, ?)",
            )
            .bind(seq)
            .bind(format!("h{seq}"))
            .bind(ms)
            .bind(bid)
            .execute(&pool)
            .await
            .unwrap();
        }
    };
    insert_oplog("01B1000000000000000000000", 1, 1000).await;
    insert_oplog("01B2000000000000000000000", 2, 2000).await;
    insert_oplog("01B3000000000000000000000", 3, 3000).await;

    let request = AdvancedQueryRequest {
        space_id: SPACE.to_string(),
        filter: FilterExpr::Or {
            children: vec![
                leaf(FilterPrimitive::Tag {
                    tag: TAG_RED.to_string(),
                }),
                leaf(FilterPrimitive::Tag {
                    tag: TAG_BLUE.to_string(),
                }),
            ],
        },
        sort: vec![SortKey {
            source: SortSource::Column {
                name: SortColumn::LastEdited,
            },
            desc: true,
        }],
        cursor: None,
        limit: Some(50),
        fulltext: None,
        group_by: None,
        aggregates: Vec::new(),
        in_groups: Vec::new(),
        week_starts_sunday: false,
    };
    let resp = compile_and_run(&pool, request).await.unwrap();
    let order: Vec<String> = resp
        .rows
        .iter()
        .map(|r| r.block.id.as_str().to_string())
        .collect();
    // B3 (3000) > B2 (2000) > B1 (1000).
    assert_eq!(
        order,
        vec![
            "01B3000000000000000000000".to_string(),
            "01B2000000000000000000000".to_string(),
            "01B1000000000000000000000".to_string(),
        ]
    );
}

async fn cache_title(pool: &SqlitePool, page: &str, title: &str) {
    sqlx::query(
        "INSERT INTO pages_cache (page_id, title, title_sort_key, updated_at) VALUES (?, ?, ?, 0)",
    )
    .bind(page)
    .bind(title)
    .bind(agaric_core::title_sort::title_sort_key(title))
    .execute(pool)
    .await
    .unwrap();
}

#[tokio::test]
async fn sort_by_title_ascending_with_keyset_pagination() {
    // The sort key must drive the ORDER BY and the keyset WHERE identically
    // across page boundaries.
    let (pool, _d) = test_pool().await;

    // Register the space (blocks.space_id REFERENCES spaces(id)).
    sqlx::query(
        "INSERT INTO blocks (id, block_type, page_id, space_id) VALUES (?, 'page', ?, NULL)",
    )
    .bind(SPACE)
    .bind(SPACE)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query("INSERT INTO spaces (id) VALUES (?)")
        .bind(SPACE)
        .execute(&pool)
        .await
        .unwrap();

    // Three page blocks (page_id == id, per migration 0073 CHECK) with titles
    // that sort Apple < Banana < Cherry — deliberately NOT in id order so the
    // primary sort key, not the id tiebreak, decides ordering.
    let pages = [
        ("01PAGE000000000000000000C", "Cherry"),
        ("01PAGE000000000000000000A", "Apple"),
        ("01PAGE000000000000000000B", "Banana"),
    ];
    for (id, title) in pages {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, page_id, space_id) \
             VALUES (?1, 'page', ?2, ?1, ?3)",
        )
        .bind(id)
        .bind(title)
        .bind(SPACE)
        .execute(&pool)
        .await
        .unwrap();
        cache_title(&pool, id, title).await;
    }

    let make = |cursor: Option<String>| AdvancedQueryRequest {
        space_id: SPACE.to_string(),
        filter: default_filter(),
        sort: vec![SortKey {
            source: SortSource::Column {
                name: SortColumn::Title,
            },
            desc: false,
        }],
        cursor,
        limit: Some(2),
        fulltext: None,
        group_by: None,
        aggregates: Vec::new(),
        in_groups: Vec::new(),
        week_starts_sunday: false,
    };

    // Page 1: the two lowest titles, in order — Apple then Banana.
    let p1 = compile_and_run(&pool, make(None)).await.unwrap();
    let p1_ids: Vec<String> = p1
        .rows
        .iter()
        .map(|r| r.block.id.as_str().to_string())
        .collect();
    assert_eq!(
        p1_ids,
        vec![
            "01PAGE000000000000000000A".to_string(), // Apple
            "01PAGE000000000000000000B".to_string(), // Banana
        ],
        "Title-ascending page 1 must order by the title"
    );
    assert!(p1.has_more, "third page (Cherry) remains");

    // Page 2 resumes after the keyset boundary: Cherry, no overlap with page 1.
    let p2 = compile_and_run(&pool, make(p1.next_cursor.clone()))
        .await
        .unwrap();
    let p2_ids: Vec<String> = p2
        .rows
        .iter()
        .map(|r| r.block.id.as_str().to_string())
        .collect();
    assert_eq!(
        p2_ids,
        vec!["01PAGE000000000000000000C".to_string()], // Cherry
        "keyset WHERE must resume strictly after Banana"
    );
    let s1: BTreeSet<_> = p1_ids.iter().collect();
    let s2: BTreeSet<_> = p2_ids.iter().collect();
    assert!(
        s1.is_disjoint(&s2),
        "Title keyset pagination must not repeat rows across the page boundary"
    );
}

/// A block sorts by the page it is on, in the order the Pages view lists the
/// pages; the tags, on no page, come last.
#[tokio::test]
async fn sort_by_title_places_each_block_by_its_page() {
    let (pool, _d) = test_pool().await;
    seed_with_template_page(&pool).await;
    cache_title(&pool, PLAIN_PAGE, "apple").await;
    // B2 is on the page "Zoo", and the rest of the seed on none.
    let zoo = "01ZOO00000000000000000000";
    sqlx::query("INSERT INTO blocks (id, block_type, page_id, space_id) VALUES (?, 'page', ?, ?)")
        .bind(zoo)
        .bind(zoo)
        .bind(SPACE)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("UPDATE blocks SET page_id = ? WHERE id = ?")
        .bind(zoo)
        .bind(B2)
        .execute(&pool)
        .await
        .unwrap();
    cache_title(&pool, zoo, "Zoo").await;

    let mut request = req(default_filter());
    request.sort = vec![SortKey {
        source: SortSource::Column {
            name: SortColumn::Title,
        },
        desc: false,
    }];
    request.limit = Some(1);
    let mut in_order = Vec::new();
    for _ in 0..5 {
        let resp = compile_and_run(&pool, request.clone()).await.unwrap();
        in_order.push(resp.rows[0].block.id.as_str().to_owned());
        request.cursor = resp.next_cursor;
    }
    assert_eq!(in_order, [PLAIN_PAGE, PLAIN_CHILD, zoo, B2, TAG_RED]);
}

#[tokio::test]
async fn score_is_none_in_structural_only_pr() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;
    let resp = compile_and_run(&pool, req(default_filter())).await.unwrap();
    assert!(resp.rows.iter().all(|r| r.score.is_none()));
}

// ── Validation ──────────────────────────────────────────────────────────

#[tokio::test]
async fn depth_exceeded_is_rejected() {
    let (pool, _d) = test_pool().await;

    // Build a tree deeper than MAX_DEPTH via nested Not.
    let mut f = leaf(FilterPrimitive::State {
        values: vec!["TODO".to_string()],
        is_null: false,
        exclude: false,
    });
    for _ in 0..(FilterExpr::MAX_DEPTH + 2) {
        f = FilterExpr::Not { child: Box::new(f) };
    }
    let err = compile_and_run(&pool, req(f)).await.unwrap_err();
    assert!(
        matches!(err, AppError::Validation { .. }),
        "depth-exceeded must be a Validation error, got {err:?}"
    );
}

#[tokio::test]
async fn unsupported_leaf_orphan_is_rejected() {
    let (pool, _d) = test_pool().await;

    // Orphan is a Pages-only physical leaf — not in QUERY_ALLOWED_KEYS.
    let err = compile_and_run(&pool, req(leaf(FilterPrimitive::Orphan)))
        .await
        .unwrap_err();
    match err {
        AppError::Validation { message: msg, .. } => assert!(
            msg.contains("orphan"),
            "rejection message should name the offending key, got: {msg}"
        ),
        other => panic!("expected Validation, got {other:?}"),
    }
}

#[tokio::test]
async fn unsupported_leaf_nested_in_and_is_rejected() {
    let (pool, _d) = test_pool().await;

    // A supported leaf AND an unsupported one → whole tree rejected.
    let f = FilterExpr::And {
        children: vec![
            leaf(FilterPrimitive::State {
                values: vec!["TODO".to_string()],
                is_null: false,
                exclude: false,
            }),
            leaf(FilterPrimitive::Stub),
        ],
    };
    let err = compile_and_run(&pool, req(f)).await.unwrap_err();
    assert!(matches!(err, AppError::Validation { .. }));
}

#[tokio::test]
async fn limit_out_of_range_is_rejected() {
    let (pool, _d) = test_pool().await;
    let mut request = req(default_filter());
    request.limit = Some(0);
    assert!(matches!(
        compile_and_run(&pool, request).await.unwrap_err(),
        AppError::Validation { .. }
    ));

    let mut request = req(default_filter());
    request.limit = Some(MAX_LIMIT + 1);
    assert!(matches!(
        compile_and_run(&pool, request).await.unwrap_err(),
        AppError::Validation { .. }
    ));
}

#[tokio::test]
async fn cursor_sort_mismatch_is_rejected() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;

    // Get a cursor from a position-sorted query.
    let p1 = compile_and_run(
        &pool,
        AdvancedQueryRequest {
            space_id: SPACE.to_string(),
            filter: default_filter(),
            sort: vec![SortKey {
                source: SortSource::Column {
                    name: SortColumn::Position,
                },
                desc: false,
            }],
            cursor: None,
            limit: Some(2),
            fulltext: None,
            group_by: None,
            aggregates: Vec::new(),
            in_groups: Vec::new(),
            week_starts_sunday: false,
        },
    )
    .await
    .unwrap();
    let cursor = p1.next_cursor.expect("should have more");

    // Resume with a DIFFERENT sort shape (extra key) → cursor length mismatch.
    let resumed = AdvancedQueryRequest {
        space_id: SPACE.to_string(),
        filter: default_filter(),
        sort: vec![
            SortKey {
                source: SortSource::Column {
                    name: SortColumn::Position,
                },
                desc: false,
            },
            SortKey {
                source: SortSource::Column {
                    name: SortColumn::Priority,
                },
                desc: false,
            },
        ],
        cursor: Some(cursor),
        limit: Some(2),
        fulltext: None,
        group_by: None,
        aggregates: Vec::new(),
        in_groups: Vec::new(),
        week_starts_sunday: false,
    };
    assert!(matches!(
        compile_and_run(&pool, resumed).await.unwrap_err(),
        AppError::Validation { .. }
    ));
}

// ── Full-text composition (#1280 fulltext fast-follow) ───────────────────

use crate::fts::rebuild_fts_index;

/// Insert a content block with explicit FTS content + space.
async fn insert_ft_block(pool: &SqlitePool, id: &str, space_id: &str, content: &str) {
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, space_id) VALUES (?, 'content', ?, ?)",
    )
    .bind(id)
    .bind(content)
    .bind(space_id)
    .execute(pool)
    .await
    .unwrap();
}

const F1: &str = "01F1000000000000000000000";
const F2: &str = "01F2000000000000000000000";
const F3: &str = "01F3000000000000000000000";
const F4: &str = "01F4000000000000000000000";
const FX: &str = "01FX000000000000000000000";

/// Seed FTS content + structural attributes, then rebuild the FTS index.
///   F1 — space A, "alpha beta gamma quick brown fox", tag RED
///   F2 — space A, "alpha delta epsilon quick",        tag RED
///   F3 — space A, "alpha zeta solo passage",          (no tag)
///   F4 — space A, "unrelated content passage here",   tag RED
///   FX — space B, "alpha beta other space",           tag RED
async fn seed_ft(pool: &SqlitePool) {
    for sp in [SPACE, OTHER_SPACE] {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, page_id, space_id) VALUES (?, 'page', ?, NULL)",
        )
        .bind(sp)
        .bind(sp)
        .execute(pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO spaces (id) VALUES (?)")
            .bind(sp)
            .execute(pool)
            .await
            .unwrap();
    }
    insert_ft_block(pool, F1, SPACE, "alpha beta gamma quick brown fox").await;
    insert_ft_block(pool, F2, SPACE, "alpha delta epsilon quick").await;
    insert_ft_block(pool, F3, SPACE, "alpha zeta solo passage").await;
    insert_ft_block(pool, F4, SPACE, "unrelated content passage here").await;
    insert_ft_block(pool, FX, OTHER_SPACE, "alpha beta other space").await;

    insert_tag(pool, F1, TAG_RED).await;
    insert_tag(pool, F2, TAG_RED).await;
    insert_tag(pool, F4, TAG_RED).await;
    insert_tag(pool, FX, TAG_RED).await;

    rebuild_fts_index(pool).await.unwrap();
}

fn ft_req(fulltext: &str) -> AdvancedQueryRequest {
    AdvancedQueryRequest {
        space_id: SPACE.to_string(),
        filter: default_filter(),
        sort: Vec::new(),
        cursor: None,
        limit: None,
        fulltext: Some(fulltext.to_string()),
        group_by: None,
        aggregates: Vec::new(),
        in_groups: Vec::new(),
        week_starts_sunday: false,
    }
}

#[tokio::test]
async fn fulltext_only_returns_matching_set_in_space() {
    let (pool, _d) = test_pool().await;
    seed_ft(&pool).await;

    // "alpha" matches F1, F2, F3 in SPACE; FX is in OTHER_SPACE (excluded);
    // F4 has no "alpha".
    let resp = compile_and_run(&pool, ft_req("alpha")).await.unwrap();
    assert_eq!(ids(&resp), set(&[F1, F2, F3]));
    assert_eq!(resp.total_count, Some(3));
    // Every row carries a bm25 score on the full-text path.
    assert!(
        resp.rows.iter().all(|r| r.score.is_some()),
        "fulltext rows must carry a score"
    );
}

/// The text of a query block names the word it looks for, so without the guard
/// each block with a query for "alpha" would be among its own results.
#[tokio::test]
async fn a_query_block_is_no_full_text_result() {
    let (pool, _d) = test_pool().await;
    seed_ft(&pool).await;
    for (id, content) in [
        (F1, "{{query alpha}}"),
        (F2, "the alpha of {{query}} blocks"),
    ] {
        sqlx::query("UPDATE blocks SET content = ? WHERE id = ?")
            .bind(content)
            .bind(id)
            .execute(&pool)
            .await
            .unwrap();
    }
    rebuild_fts_index(&pool).await.unwrap();
    let resp = compile_and_run(&pool, ft_req("alpha")).await.unwrap();
    assert_eq!(ids(&resp), set(&[F2, F3]));
    assert_eq!(resp.total_count, Some(2));
    // Listed by what it is, not by its words, it is a block as any other.
    let mut listed = ft_req("alpha");
    listed.fulltext = None;
    assert!(ids(&compile_and_run(&pool, listed).await.unwrap()).contains(F1));
}

#[tokio::test]
async fn fulltext_plus_structural_filter_intersects() {
    let (pool, _d) = test_pool().await;
    seed_ft(&pool).await;

    // "alpha" ∩ tag RED → F1, F2 (F3 has no RED tag; F4 has no "alpha";
    // FX is in OTHER_SPACE).
    let mut request = ft_req("alpha");
    request.filter = leaf(FilterPrimitive::Tag {
        tag: TAG_RED.to_string(),
    });
    let resp = compile_and_run(&pool, request).await.unwrap();
    assert_eq!(ids(&resp), set(&[F1, F2]));
    assert_eq!(resp.total_count, Some(2));
}

/// #2282 carve-out — the first page of an advanced query fires the count, the
/// global aggregates, and the row fetch as three reads over the SAME bound
/// predicate (count + aggregate now run CONCURRENTLY via `try_join!`). This
/// pins that all three come back MUTUALLY CONSISTENT for a fixture combining a
/// full-text MATCH with a structural filter: the reported `total_count`, the
/// returned row set, and every requested aggregate must agree.
#[tokio::test]
async fn first_page_fulltext_structural_count_aggregate_rows_consistent() {
    let (pool, _d) = test_pool().await;
    seed_ft(&pool).await;
    // Numeric `estimate` on the two blocks that survive "alpha" ∩ tag RED
    // (F1, F2); F3/F4/FX are filtered out so their estimates must NOT fold in.
    set_property(&pool, F1, "estimate", "4").await;
    set_property(&pool, F2, "estimate", "6").await;
    set_property(&pool, F3, "estimate", "100").await; // filtered out (no RED tag)

    let mut request = ft_req("alpha");
    request.filter = leaf(FilterPrimitive::Tag {
        tag: TAG_RED.to_string(),
    });
    request.aggregates = vec![
        AggregateSpec {
            op: AggOp::Count,
            target: None,
        },
        agg_prop(AggOp::Sum, "estimate"),
        agg_prop(AggOp::Avg, "estimate"),
        agg_prop(AggOp::Min, "estimate"),
        agg_prop(AggOp::Max, "estimate"),
    ];

    let resp = compile_and_run(&pool, request).await.unwrap();

    // Rows: exactly F1, F2 (the full-text ∩ structural intersection).
    assert_eq!(ids(&resp), set(&[F1, F2]));
    // The concurrently-fetched count must equal the returned row count.
    assert_eq!(resp.total_count, Some(2));
    assert_eq!(
        resp.total_count,
        Some(i64::try_from(resp.rows.len()).unwrap())
    );

    // Aggregates fold over the SAME match set (F1=4, F2=6) — not F3's 100.
    assert_eq!(agg_at(&resp, 0).op, AggOp::Count);
    assert_eq!(agg_at(&resp, 0).count, Some(2)); // COUNT(*) == match count
    assert!(
        approx(agg_at(&resp, 1).value.unwrap(), 10.0),
        "sum: {resp:?}"
    );
    assert!(
        approx(agg_at(&resp, 2).value.unwrap(), 5.0),
        "avg: {resp:?}"
    );
    assert!(
        approx(agg_at(&resp, 3).value.unwrap(), 4.0),
        "min: {resp:?}"
    );
    assert!(
        approx(agg_at(&resp, 4).value.unwrap(), 6.0),
        "max: {resp:?}"
    );
}

#[tokio::test]
async fn score_is_some_with_fulltext_and_none_without() {
    let (pool, _d) = test_pool().await;
    seed_ft(&pool).await;

    let with = compile_and_run(&pool, ft_req("alpha")).await.unwrap();
    assert!(with.rows.iter().all(|r| r.score.is_some()));

    let without = compile_and_run(&pool, req(default_filter())).await.unwrap();
    assert!(without.rows.iter().all(|r| r.score.is_none()));
}

#[tokio::test]
async fn default_sort_is_relevance_when_fulltext() {
    let (pool, _d) = test_pool().await;
    seed_ft(&pool).await;

    // No explicit sort → default relevance (lower bm25 = better → first).
    let resp = compile_and_run(&pool, ft_req("alpha")).await.unwrap();
    // Scores must be non-decreasing across the page (ASC by rank).
    let scores: Vec<f64> = resp.rows.iter().map(|r| r.score.unwrap()).collect();
    assert!(
        scores.windows(2).all(|w| w[0] <= w[1]),
        "default fulltext sort must be relevance-ascending, got {scores:?}"
    );
}

#[tokio::test]
async fn explicit_relevance_sort_accepted_with_fulltext() {
    let (pool, _d) = test_pool().await;
    seed_ft(&pool).await;

    let mut request = ft_req("alpha");
    request.sort = vec![SortKey {
        source: SortSource::Relevance,
        desc: false,
    }];
    let resp = compile_and_run(&pool, request).await.unwrap();
    assert_eq!(ids(&resp), set(&[F1, F2, F3]));
}

/// A full-text term under three characters is the search box's
/// substring test: alone (no MATCH), beside a longer word, with a filter that
/// binds and a cursor page, and under a `Relevance` sort it cannot rank on.
#[tokio::test]
async fn fulltext_short_term_matches_like_the_search_box() {
    let (pool, _d) = test_pool().await;
    seed_ft(&pool).await;

    // "qu" is in F1 and F2 ("quick"); FX is in the other space.
    let resp = compile_and_run(&pool, ft_req("qu")).await.unwrap();
    assert_eq!(ids(&resp), set(&[F1, F2]));
    assert_eq!(resp.total_count, Some(2));

    // Beside a MATCH: "alpha" is in F1, F2, F3; "ze" only in F3 ("zeta").
    let resp = compile_and_run(&pool, ft_req("alpha ze")).await.unwrap();
    assert_eq!(ids(&resp), set(&[F3]));
    assert_eq!(resp.total_count, Some(1));

    // With a tag filter (binds) and a cursor (binds after them), one per page.
    let page = |cursor: Option<String>| {
        let mut request = ft_req("qu");
        request.filter = leaf(FilterPrimitive::Tag {
            tag: TAG_RED.to_string(),
        });
        request.limit = Some(1);
        request.cursor = cursor;
        request
    };
    let first = compile_and_run(&pool, page(None)).await.unwrap();
    assert_eq!(ids(&first), set(&[F2]));
    assert!(first.has_more);
    let second = compile_and_run(&pool, page(first.next_cursor.clone()))
        .await
        .unwrap();
    assert_eq!(ids(&second), set(&[F1]));
    assert!(!second.has_more);

    // `Relevance` has no rank without a MATCH: rows come newest first.
    let mut request = ft_req("qu");
    request.sort = vec![SortKey {
        source: SortSource::Relevance,
        desc: false,
    }];
    let resp = compile_and_run(&pool, request).await.unwrap();
    let order: Vec<&str> = resp.rows.iter().map(|r| r.block.id.as_str()).collect();
    assert_eq!(order, vec![F2, F1]);

    // A short term beside `OR` stays out, as in the search box, so nothing is left.
    assert!(matches!(
        compile_and_run(&pool, ft_req("qu OR ze"))
            .await
            .unwrap_err(),
        AppError::Validation { .. }
    ));
}

#[tokio::test]
async fn relevance_sort_rejected_without_fulltext() {
    let (pool, _d) = test_pool().await;
    seed_ft(&pool).await;

    let request = AdvancedQueryRequest {
        space_id: SPACE.to_string(),
        filter: default_filter(),
        sort: vec![SortKey {
            source: SortSource::Relevance,
            desc: false,
        }],
        cursor: None,
        limit: None,
        fulltext: None, // no rank channel to sort on.
        group_by: None,
        aggregates: Vec::new(),
        in_groups: Vec::new(),
        week_starts_sunday: false,
    };
    assert!(matches!(
        compile_and_run(&pool, request).await.unwrap_err(),
        AppError::Validation { .. }
    ));
}

#[tokio::test]
async fn fulltext_pagination_under_relevance_equals_one_big_page() {
    let (pool, _d) = test_pool().await;
    seed_ft(&pool).await;

    // One big page over "alpha" (F1, F2, F3), relevance default.
    let mut big = ft_req("alpha");
    big.limit = Some(50);
    let big_resp = compile_and_run(&pool, big).await.unwrap();
    let all: Vec<String> = big_resp
        .rows
        .iter()
        .map(|r| r.block.id.as_str().to_string())
        .collect();
    assert!(!big_resp.has_more);
    assert_eq!(all.len(), 3);

    // Page through with limit 1 under the relevance sort.
    let mut collected: Vec<String> = Vec::new();
    let mut cursor: Option<String> = None;
    loop {
        let mut page = ft_req("alpha");
        page.limit = Some(1);
        page.cursor = cursor.clone();
        let resp = compile_and_run(&pool, page).await.unwrap();
        for r in &resp.rows {
            collected.push(r.block.id.as_str().to_string());
        }
        if resp.has_more {
            cursor = resp.next_cursor.clone();
            assert!(cursor.is_some());
        } else {
            assert!(resp.next_cursor.is_none());
            break;
        }
    }
    assert_eq!(
        collected, all,
        "relevance page-through order/content must equal one big page"
    );
    let uniq: BTreeSet<&String> = collected.iter().collect();
    assert_eq!(
        uniq.len(),
        collected.len(),
        "no duplicate rows across pages"
    );
}

/// A rank read again can come back a hair off the one the page ended on.
#[tokio::test]
async fn a_relevance_page_goes_on_after_its_last_row_when_the_rank_is_a_hair_off() {
    use base64::Engine as _;
    let base64 = base64::engine::general_purpose::URL_SAFE_NO_PAD;
    let (pool, _d) = test_pool().await;
    seed_ft(&pool).await;
    let page = |cursor: Option<String>| {
        let mut req = ft_req("alpha");
        req.limit = Some(1);
        req.cursor = cursor;
        compile_and_run(&pool, req)
    };
    let cursor = page(None).await.unwrap().next_cursor.unwrap();
    let next = page(Some(cursor.clone())).await.unwrap().rows;

    let mut held: serde_json::Value =
        serde_json::from_slice(&base64.decode(&cursor).unwrap()).unwrap();
    let rank = held["values"][0]["v"].as_f64().unwrap();
    for off in [1.0 - 1e-12, 1.0 + 1e-12] {
        held["values"][0]["v"] = (rank * off).into();
        let moved = base64.encode(held.to_string());
        let rows = page(Some(moved)).await.unwrap().rows;
        assert_eq!(rows[0].block.id, next[0].block.id, "{off}");
    }
}

/// A word most blocks hold ranks near -1e-6, and blocks differing by one
/// character rank closer together than 1e-9: both sort directions have to keep
/// those ranks apart. The `b.id` tiebreak is descending, so ids run with the
/// ranks in one direction and against them in the other.
#[tokio::test]
async fn fulltext_pagination_of_a_common_word_returns_every_row_once() {
    const BLOCKS: usize = 60;
    let (pool, _d) = test_pool().await;
    seed_ft(&pool).await;
    for i in 0..BLOCKS {
        let content = format!("commonword {}", "x".repeat(1000 + i));
        // Half of the ids rise with the length and half fall, so each direction
        // meets a tie the tiebreak would order against the rank.
        let n = if i % 2 == 0 { i } else { 200 - i };
        insert_ft_block(&pool, &format!("01COMMON{n:018}"), SPACE, &content).await;
    }
    rebuild_fts_index(&pool).await.unwrap();

    for desc in [false, true] {
        let fetch = async |cursor: Option<String>, limit: i64| {
            let mut request = ft_req("commonword");
            request.sort = vec![SortKey {
                source: SortSource::Relevance,
                desc,
            }];
            request.limit = Some(limit);
            request.cursor = cursor;
            compile_and_run(&pool, request).await.unwrap()
        };
        let row_ids = |resp: &AdvancedQueryResponse| -> Vec<String> {
            resp.rows
                .iter()
                .map(|r| r.block.id.as_str().to_string())
                .collect()
        };
        let unpaged = row_ids(&fetch(None, 100).await);
        assert_eq!(unpaged.len(), BLOCKS);

        let mut paged: Vec<String> = Vec::new();
        let mut cursor: Option<String> = None;
        loop {
            let page = fetch(cursor, 7).await;
            paged.extend(row_ids(&page));
            assert!(
                paged.len() <= BLOCKS,
                "desc={desc}: a row repeats: {paged:?}"
            );
            cursor = page.next_cursor;
            if cursor.is_none() {
                break;
            }
        }
        assert_eq!(
            paged, unpaged,
            "desc={desc}: paging must yield the unpaged rows, once each"
        );
    }
}

/// The full-text path, a filter that BINDS, and a cursor page — together.
///
/// `fulltext_pagination_under_relevance_equals_one_big_page` pages the FT path
/// but with `default_filter()`, which contributes ZERO binds, and
/// `relational_predicate_paginates_correctly` pairs filter binds with a keyset
/// but never on the FT path. So the relative order of the filter binds and the
/// keyset binds was pinned only when `has_fulltext` was false: swapping the two
/// `bind` loops for the full-text case alone left all 169 query tests green.
///
/// `alpha` matches F1/F2/F3 and TAG_RED covers F1/F2/F4, so the intersection is
/// F1 + F2 — two rows, enough for one cursor page at `limit = 1`. F3 (alpha, no
/// tag) and F4 (tag, no alpha) are the negative halves that make the filter
/// bind load-bearing rather than decorative.
#[tokio::test]
async fn fulltext_with_bound_filter_paginates_equal_to_one_big_page() {
    let (pool, _d) = test_pool().await;
    seed_ft(&pool).await;

    let tagged_alpha = || {
        let mut r = ft_req("alpha");
        r.filter = leaf(FilterPrimitive::Tag {
            tag: TAG_RED.to_string(),
        });
        r
    };

    let mut big = tagged_alpha();
    big.limit = Some(50);
    let big_resp = compile_and_run(&pool, big).await.unwrap();
    let all: Vec<String> = big_resp
        .rows
        .iter()
        .map(|r| r.block.id.as_str().to_string())
        .collect();
    assert!(!big_resp.has_more);
    assert_eq!(
        ids(&big_resp),
        set(&[F1, F2]),
        "alpha and TAG_RED intersect at F1 + F2: F3 has no tag, F4 has no alpha, FX is another space"
    );

    let mut collected: Vec<String> = Vec::new();
    let mut cursor: Option<String> = None;
    loop {
        let mut page = tagged_alpha();
        page.limit = Some(1);
        page.cursor = cursor.clone();
        let resp = compile_and_run(&pool, page).await.unwrap();
        for r in &resp.rows {
            collected.push(r.block.id.as_str().to_string());
        }
        if resp.has_more {
            cursor = resp.next_cursor.clone();
            assert!(cursor.is_some());
        } else {
            assert!(resp.next_cursor.is_none());
            break;
        }
    }
    assert_eq!(
        collected, all,
        "paging the full-text path with a bound filter must equal one big page"
    );
}

#[tokio::test]
async fn invalid_fts_query_is_validation_error() {
    let (pool, _d) = test_pool().await;
    seed_ft(&pool).await;

    // A leading bare `NOT` is a valid sanitiser output but an FTS5 binary-op
    // syntax error (`NOT` needs a left operand), surfaced as Validation.
    let err = compile_and_run(&pool, ft_req("NOT alpha"))
        .await
        .unwrap_err();
    assert!(
        matches!(err, AppError::Validation { .. }),
        "an FTS5 parse error must map to Validation, got {err:?}"
    );
}

// ── Grouping (#1280 grouping fast-follow) ─────────────────────────────────

use crate::query::{DateBucketUnit, DateField, GroupKey, GroupSort, GroupSpec, QueryGroup};

/// Build a grouped request over SPACE with the given filter + group key.
fn group_req(filter: FilterExpr, key: GroupKey) -> AdvancedQueryRequest {
    AdvancedQueryRequest {
        space_id: SPACE.to_string(),
        filter,
        sort: Vec::new(),
        cursor: None,
        limit: None,
        fulltext: None,
        group_by: Some(GroupSpec {
            key,
            inner: None,
            sort: None,
        }),
        aggregates: Vec::new(),
        in_groups: Vec::new(),
        week_starts_sunday: false,
    }
}

/// Map `groups` to a `{key -> count}` lookup for count assertions.
fn group_counts(resp: &AdvancedQueryResponse) -> std::collections::BTreeMap<String, i64> {
    resp.groups
        .iter()
        .map(|g| (g.key.clone(), g.count))
        .collect()
}

fn find_group<'a>(resp: &'a AdvancedQueryResponse, key: &str) -> &'a QueryGroup {
    resp.groups
        .iter()
        .find(|g| g.key == key)
        .unwrap_or_else(|| panic!("group `{key}` not found; got {:?}", group_counts(resp)))
}

#[tokio::test]
async fn group_by_state_counts_with_none_bucket() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;

    let resp = compile_and_run(&pool, group_req(default_filter(), GroupKey::State))
        .await
        .unwrap();

    // Flat rows are empty in grouped mode.
    assert!(resp.rows.is_empty(), "grouped mode leaves rows empty");

    let counts = group_counts(&resp);
    // TODO: B1, B3. DONE: B2. none: B4 + RED tag block + BLUE tag block.
    assert_eq!(counts.get("TODO"), Some(&2));
    assert_eq!(counts.get("DONE"), Some(&1));
    assert_eq!(
        counts.get(""),
        Some(&3),
        "NULL todo_state must bucket under `\"\"`; got {counts:?}"
    );
    // total_count is the number of GROUPS on the first page.
    assert_eq!(resp.total_count, Some(3));
    assert!(!resp.has_more);

    // Buckets are ordered by descending count, the one without a value last.
    let order: Vec<&str> = resp.groups.iter().map(|g| g.key.as_str()).collect();
    assert_eq!(order, ["TODO", "DONE", ""]);
}

#[tokio::test]
async fn a_task_field_named_as_a_property_groups_and_folds_by_its_column() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;
    for (field, low, high) in [
        ("todo_state", "DOING", "TODO"),
        ("priority", "1", "3"),
        ("due_date", "2026-01-01", "2026-02-01"),
        ("scheduled_date", "2026-01-01", "2026-02-01"),
    ] {
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "UPDATE blocks SET {field} = CASE \
             WHEN id LIKE '01B1%' THEN ? WHEN id LIKE '01B2%' OR id LIKE '01B3%' THEN ? END"
        )))
        .bind(low)
        .bind(high)
        .execute(&pool)
        .await
        .unwrap();
        let property = GroupKey::Property {
            key: field.to_string(),
        };
        let mut request = group_req(default_filter(), property);
        request.aggregates = vec![agg_prop(AggOp::Sum, "priority")];
        let resp = compile_and_run(&pool, request).await.unwrap();
        let counts = group_counts(&resp);
        assert_eq!(counts.get(low), Some(&1), "{field}: {counts:?}");
        assert_eq!(counts.get(high), Some(&2), "{field}: {counts:?}");
        if field == "priority" {
            let sum = find_group(&resp, high).aggregates[0].value;
            assert_eq!(sum, Some(6.0));
        }
    }
}

#[tokio::test]
async fn group_by_tag_counts_each_tag_with_multiplicity() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;

    let resp = compile_and_run(&pool, group_req(default_filter(), GroupKey::Tag))
        .await
        .unwrap();

    let counts = group_counts(&resp);
    // RED tags B1, B2 → 2. BLUE tags B2, B3 → 2. B2 is double-tagged so it
    // counts in BOTH groups (documented multiplicity). BX is in OTHER_SPACE.
    assert_eq!(counts.get(TAG_RED), Some(&2), "got {counts:?}");
    assert_eq!(counts.get(TAG_BLUE), Some(&2), "got {counts:?}");
    // No `""` bucket for tags — the JOIN drops untagged blocks.
    assert!(!counts.contains_key(""), "tags have no \"\" bucket");

    // B2 appears as a member in BOTH the RED and BLUE buckets.
    let red = find_group(&resp, TAG_RED);
    let blue = find_group(&resp, TAG_BLUE);
    let red_ids: BTreeSet<&str> = red.members.iter().map(|m| m.block.id.as_str()).collect();
    let blue_ids: BTreeSet<&str> = blue.members.iter().map(|m| m.block.id.as_str()).collect();
    assert!(red_ids.contains("01B2000000000000000000000"));
    assert!(blue_ids.contains("01B2000000000000000000000"));
}

#[tokio::test]
async fn group_by_page_buckets_under_none_when_pageless() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;

    // The seeded content/tag blocks have NULL page_id → all under `""`.
    let resp = compile_and_run(&pool, group_req(default_filter(), GroupKey::Page))
        .await
        .unwrap();
    let counts = group_counts(&resp);
    assert!(
        counts.contains_key(""),
        "page-less blocks must bucket under `\"\"`; got {counts:?}"
    );
}

#[tokio::test]
async fn group_by_block_type_buckets() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;

    let resp = compile_and_run(&pool, group_req(default_filter(), GroupKey::BlockType))
        .await
        .unwrap();
    let counts = group_counts(&resp);
    // 4 content blocks (B1..B4) + 2 tag blocks (RED, BLUE).
    assert_eq!(counts.get("content"), Some(&4), "got {counts:?}");
    assert_eq!(counts.get("tag"), Some(&2), "got {counts:?}");
}

#[tokio::test]
async fn group_by_date_bucket_due_month_labels() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;

    let resp = compile_and_run(
        &pool,
        group_req(
            default_filter(),
            GroupKey::DateBucket {
                source: DateField::Due,
                unit: DateBucketUnit::Month,
            },
        ),
    )
    .await
    .unwrap();
    let counts = group_counts(&resp);
    // Due dates: B1 2026-03-01, B2 2026-03-05 → "2026-03" = 2. B4 2026-01-01 →
    // "2026-01" = 1. B3 (NULL due) + tag blocks → "".
    assert_eq!(counts.get("2026-03"), Some(&2), "got {counts:?}");
    assert_eq!(counts.get("2026-01"), Some(&1), "got {counts:?}");
    assert!(counts.contains_key(""), "NULL due → \"\"; got {counts:?}");
}

/// A week is one group, keyed by its first day, a Monday or a Sunday, whatever
/// the date comes from: over New Year and at both edges of a week. A creation or
/// an edit counts for the device's day, which only a machine outside UTC
/// tells from the stored one (CI sets `TZ=Pacific/Chatham`).
#[tokio::test]
async fn group_by_date_bucket_week_is_keyed_by_its_first_day() {
    let (pool, _d) = test_pool().await;
    insert_spaces(&pool).await;
    for day in [
        "2026-12-27",
        "2026-12-28",
        "2026-12-31",
        "2027-01-01",
        "2027-01-03",
        "2027-01-04",
    ] {
        let midnight: chrono::NaiveDateTime = format!("{day}T00:00:00").parse().unwrap();
        let midnight = midnight.and_local_timezone(chrono::Local).unwrap();
        let created = u64::try_from(midnight.timestamp_millis()).unwrap();
        let id = ulid::Ulid::from_parts(created, 0).to_string();
        insert_block(&pool, &id, Some(SPACE), "content", None, Some(day), None).await;
    }
    for source in [DateField::Due, DateField::Created, DateField::LastEdited] {
        let unit = DateBucketUnit::Week;
        let key = GroupKey::DateBucket { source, unit };
        let mut request = group_req(default_filter(), key);
        let resp = compile_and_run(&pool, request.clone()).await.unwrap();
        let weeks = [("2026-12-21", 1), ("2026-12-28", 4), ("2027-01-04", 1)];
        assert_eq!(
            group_counts(&resp),
            weeks.map(|(monday, n)| (monday.to_string(), n)).into(),
            "{source:?}"
        );
        request.week_starts_sunday = true;
        let resp = compile_and_run(&pool, request).await.unwrap();
        let weeks = [("2026-12-27", 4), ("2027-01-03", 2)];
        assert_eq!(
            group_counts(&resp),
            weeks.map(|(sunday, n)| (sunday.to_string(), n)).into(),
            "{source:?}"
        );
    }
}

/// `created:` and `edited:` name the same day the groups do, the device's,
/// which only a machine outside UTC tells from the stored one.
#[tokio::test]
async fn a_day_in_a_created_or_edited_filter_is_the_devices_day() {
    let (pool, _d) = test_pool().await;
    insert_spaces(&pool).await;
    let mut created = Vec::new();
    for at in [
        "2026-12-27T23:59:59",
        "2026-12-28T00:00:00",
        "2026-12-28T23:59:59",
        "2026-12-29T00:00:00",
    ] {
        let at: chrono::NaiveDateTime = at.parse().unwrap();
        let at = at.and_local_timezone(chrono::Local).unwrap();
        let ms = u64::try_from(at.timestamp_millis()).unwrap();
        let id = ulid::Ulid::from_parts(ms, 0).to_string();
        insert_block(&pool, &id, Some(SPACE), "content", None, None, None).await;
        created.push(id);
    }
    for on_the_day in [
        FilterPrimitive::Created {
            after: Some("2026-12-28".into()),
            before: Some("2026-12-29".into()),
        },
        FilterPrimitive::LastEdited {
            spec: crate::filters::LastEditedSpec::Range {
                start: "2026-12-28".into(),
                end: "2026-12-28".into(),
            },
        },
    ] {
        let resp = compile_and_run(&pool, req(leaf(on_the_day.clone())))
            .await
            .unwrap();
        let expected = [created[1].clone(), created[2].clone()].into();
        assert_eq!(ids(&resp), expected, "{on_the_day:?}");
    }
}

#[tokio::test]
async fn group_by_date_bucket_due_day_labels() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;

    let resp = compile_and_run(
        &pool,
        group_req(
            default_filter(),
            GroupKey::DateBucket {
                source: DateField::Due,
                unit: DateBucketUnit::Day,
            },
        ),
    )
    .await
    .unwrap();
    let counts = group_counts(&resp);
    // Day granularity → each distinct due date its own bucket.
    assert_eq!(counts.get("2026-03-01"), Some(&1), "got {counts:?}");
    assert_eq!(counts.get("2026-03-05"), Some(&1), "got {counts:?}");
    assert_eq!(counts.get("2026-01-01"), Some(&1), "got {counts:?}");
}

#[tokio::test]
async fn group_by_property_value_text() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;

    // Tag two blocks with the same property value and one with another.
    let set_prop = |bid: &'static str, val: &'static str| {
        let pool = pool.clone();
        async move {
            sqlx::query(
                "INSERT INTO block_properties (block_id, key, value_text) VALUES (?, 'status', ?)",
            )
            .bind(bid)
            .bind(val)
            .execute(&pool)
            .await
            .unwrap();
        }
    };
    set_prop("01B1000000000000000000000", "open").await;
    set_prop("01B2000000000000000000000", "open").await;
    set_prop("01B3000000000000000000000", "closed").await;

    let resp = compile_and_run(
        &pool,
        group_req(
            default_filter(),
            GroupKey::Property {
                key: "status".to_string(),
            },
        ),
    )
    .await
    .unwrap();
    let counts = group_counts(&resp);
    assert_eq!(counts.get("open"), Some(&2), "got {counts:?}");
    assert_eq!(counts.get("closed"), Some(&1), "got {counts:?}");
    // B4 + tag blocks lack the property → `""`.
    assert!(counts.contains_key(""), "got {counts:?}");
}

/// Group by a property DECLARED `number`. Migration `0062`'s
/// exactly-one-value-column CHECK means such a property lives in `value_num`
/// with `value_text IS NULL`, so the pre-fix `gp.value_text` group key read
/// NULL for every one of these blocks and swept all four into the single
/// `""` bucket. Deliberately not `set_property` (which writes `value_text`
/// and would pass either way — the vacuous shape #4553 called out).
///
/// The bucket LABELS are the other half: `value_num` is REAL, so an integral
/// 3 must label as `3` (SQLite's bare `CAST(3.0 AS TEXT)` renders `3.0`)
/// while a genuinely fractional 3.5 keeps `3.5`. Both arms of that CASE are
/// pinned here, so neither can be dropped without a red.
#[tokio::test]
async fn group_by_property_declared_number_buckets_by_value() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;

    set_property_num(&pool, "01B1000000000000000000000", "estimate", 3.0).await;
    set_property_num(&pool, "01B2000000000000000000000", "estimate", 3.0).await;
    set_property_num(&pool, "01B3000000000000000000000", "estimate", 5.0).await;
    set_property_num(&pool, "01B4000000000000000000000", "estimate", 3.5).await;

    let resp = compile_and_run(
        &pool,
        group_req(
            default_filter(),
            GroupKey::Property {
                key: "estimate".to_string(),
            },
        ),
    )
    .await
    .unwrap();
    let counts = group_counts(&resp);
    assert_eq!(
        counts.get("3"),
        Some(&2),
        "an integral value_num labels as `3`, not REAL `3.0`: {counts:?}"
    );
    assert_eq!(counts.get("5"), Some(&1), "got {counts:?}");
    assert_eq!(
        counts.get("3.5"),
        Some(&1),
        "a fractional value_num keeps its REAL rendering: {counts:?}"
    );
    // The only other blocks in SPACE are the two tag blocks, which carry no
    // `estimate`. Pre-fix this bucket held all six.
    assert_eq!(counts.get(""), Some(&2), "got {counts:?}");
    assert_eq!(counts.len(), 4, "no stray bucket (e.g. `3.0`): {counts:?}");

    // The member preview re-selects by the RENDERED label (`gkey IN (…)`), so
    // a label that did not compare equal to its own bucket key would leave the
    // bucket populated but memberless.
    let three_ids: BTreeSet<&str> = find_group(&resp, "3")
        .members
        .iter()
        .map(|m| m.block.id.as_str())
        .collect();
    assert_eq!(
        three_ids,
        ["01B1000000000000000000000", "01B2000000000000000000000"]
            .into_iter()
            .collect::<BTreeSet<&str>>(),
        "the `3` bucket's member preview must re-select the same two blocks"
    );
}

/// Group by a property DECLARED `date`, which migration `0062`'s
/// exactly-one-value-column CHECK puts in `value_date` alone, so the pre-fix
/// key read NULL and swept every such block into `""`. The label is the
/// stored ISO text verbatim, as the UI shows it — no CAST, no `strftime`.
#[tokio::test]
async fn group_by_property_declared_date_buckets_by_value() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;

    set_property_date(&pool, "01B1000000000000000000000", "deadline", "2026-03-01").await;
    set_property_date(&pool, "01B2000000000000000000000", "deadline", "2026-03-01").await;
    set_property_date(&pool, "01B3000000000000000000000", "deadline", "2026-04-15").await;

    let resp = compile_and_run(
        &pool,
        group_req(
            default_filter(),
            GroupKey::Property {
                key: "deadline".to_string(),
            },
        ),
    )
    .await
    .unwrap();
    let counts = group_counts(&resp);
    assert_eq!(
        counts.get("2026-03-01"),
        Some(&2),
        "a value_date labels as its stored ISO text: {counts:?}"
    );
    assert_eq!(counts.get("2026-04-15"), Some(&1), "got {counts:?}");
    // B4 + the two tag blocks carry no `deadline`. Pre-fix this held all six.
    assert_eq!(counts.get(""), Some(&3), "got {counts:?}");
    assert_eq!(counts.len(), 3, "no stray bucket: {counts:?}");
}

#[tokio::test]
async fn a_property_value_spelled_none_is_not_in_the_group_without_a_value() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;
    set_property(&pool, B1, "size", "none").await;
    set_property(&pool, B2, "size", "big").await;

    let by = GroupKey::Property {
        key: "size".to_string(),
    };
    let resp = compile_and_run(&pool, group_req(default_filter(), by.clone()))
        .await
        .unwrap();
    let order: Vec<(&str, i64)> = resp
        .groups
        .iter()
        .map(|g| (g.key.as_str(), g.count))
        .collect();
    assert_eq!(order, [("big", 1), ("none", 1), ("", 4)]);

    let mut inside = req(default_filter());
    inside.in_groups = vec![InGroup {
        by,
        key: String::new(),
    }];
    let rows = compile_and_run(&pool, inside).await.unwrap();
    assert!(!ids(&rows).contains(B1), "one with a value is not in it");
    assert_eq!(rows.rows.len(), 4);
}

/// Group by a property DECLARED `boolean`, which lives in `value_bool`
/// (INTEGER 0/1) alone, so the pre-fix key bucketed all of these under `""`.
/// Both labels are pinned: `false` is a stored `0`, which a CASE arm must
/// spell out (handling only the truthy side drops it back into `""`).
#[tokio::test]
async fn group_by_property_declared_bool_buckets_by_value() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;

    set_property_bool(&pool, "01B1000000000000000000000", "starred", true).await;
    set_property_bool(&pool, "01B2000000000000000000000", "starred", true).await;
    set_property_bool(&pool, "01B3000000000000000000000", "starred", false).await;

    let resp = compile_and_run(
        &pool,
        group_req(
            default_filter(),
            GroupKey::Property {
                key: "starred".to_string(),
            },
        ),
    )
    .await
    .unwrap();
    let counts = group_counts(&resp);
    assert_eq!(
        counts.get("true"),
        Some(&2),
        "value_bool 1 labels as `true`, as the UI renders it: {counts:?}"
    );
    assert_eq!(
        counts.get("false"),
        Some(&1),
        "value_bool 0 is a VALUE, not an absence — it labels as `false`: {counts:?}"
    );
    // B4 + the two tag blocks carry no `starred`. Pre-fix this held all six.
    assert_eq!(counts.get(""), Some(&3), "got {counts:?}");
    assert_eq!(
        counts.len(),
        3,
        "no stray bucket (e.g. `1`/`0`): {counts:?}"
    );
}

/// Group by a property DECLARED `ref`, which lives in `value_ref`
/// alone, so the pre-fix key bucketed all of these under `""`. The label is
/// the raw referenced block id, as the UI shows it — no title JOIN.
#[tokio::test]
async fn group_by_property_declared_ref_buckets_by_value() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;

    // `value_ref` is an FK to `blocks(id)`; the seeded tag blocks are targets
    // that already exist.
    set_property_ref(&pool, "01B1000000000000000000000", "owner", TAG_RED).await;
    set_property_ref(&pool, "01B2000000000000000000000", "owner", TAG_RED).await;
    set_property_ref(&pool, "01B3000000000000000000000", "owner", TAG_BLUE).await;

    let resp = compile_and_run(
        &pool,
        group_req(
            default_filter(),
            GroupKey::Property {
                key: "owner".to_string(),
            },
        ),
    )
    .await
    .unwrap();
    let counts = group_counts(&resp);
    assert_eq!(
        counts.get(TAG_RED),
        Some(&2),
        "a value_ref labels as the referenced block id: {counts:?}"
    );
    assert_eq!(counts.get(TAG_BLUE), Some(&1), "got {counts:?}");
    // B4 + the two tag blocks carry no `owner`. Pre-fix this held all six.
    assert_eq!(counts.get(""), Some(&3), "got {counts:?}");
    assert_eq!(counts.len(), 3, "no stray bucket: {counts:?}");
}

#[tokio::test]
async fn group_member_preview_is_bounded() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;

    // Insert > GROUP_MEMBER_PREVIEW blocks all in one state bucket.
    let n = crate::query::engine::GROUP_MEMBER_PREVIEW + 5;
    for i in 0..n {
        let id = format!("01BIG{i:020}");
        insert_block(
            &pool,
            &id,
            Some(SPACE),
            "content",
            Some("DOING"),
            None,
            None,
        )
        .await;
    }

    let resp = compile_and_run(&pool, group_req(default_filter(), GroupKey::State))
        .await
        .unwrap();
    let doing = find_group(&resp, "DOING");
    assert_eq!(doing.count, n, "full count is unbounded by the preview cap");
    assert_eq!(
        i64::try_from(doing.members.len()).unwrap(),
        crate::query::engine::GROUP_MEMBER_PREVIEW,
        "member preview must be capped at GROUP_MEMBER_PREVIEW"
    );
}

#[tokio::test]
async fn grouped_member_preview_left_join_equals_correlated_2269() {
    // Pins the grouped member-preview output (per-bucket member id sets) for
    // the two group keys whose key expression is an op_log / block_properties
    // lookup — the ones #2269 touched. The Property key is now a 1:1 LEFT JOIN
    // on `block_properties` PK (computed ONCE per row instead of re-run up to
    // 3× — SELECT / PARTITION BY / IN); the op_log DateBucket key stays a
    // correlated MIN/MAX scalar subquery (a pre-aggregated GROUP BY join
    // materialises the WHOLE op_log per statement — measured ~300× slower for
    // filtered candidate sets; see `group_key_expr`). Whatever the plan shape,
    // the preview must distribute the SAME members into the SAME buckets:
    // multi-group, a three-way count tie, and a block carrying MULTIPLE op_log
    // rows (which must collapse to one member row — no duplicate member — and
    // MAX, not MIN, drives the LastEdited bucket).
    let (pool, _d) = test_pool().await;
    seed(&pool).await;

    const B1: &str = "01B1000000000000000000000";
    const B2: &str = "01B2000000000000000000000";
    const B3: &str = "01B3000000000000000000000";
    const B4: &str = "01B4000000000000000000000";

    // op_log (created_at = epoch-ms). LastEdited buckets on MAX(created_at):
    //   B1,B2 → 2026-01   B3,B4 → 2026-03   TAG_RED,TAG_BLUE (no op) → "".
    // B1 carries a SECOND, EARLIER op so MAX (not MIN) drives the bucket and
    // the block still yields exactly one member row (no duplicate member).
    let ins_op = |bid: &'static str, seq: i64, ms: i64| {
        let pool = pool.clone();
        async move {
            sqlx::query(
                "INSERT INTO op_log (device_id, seq, hash, op_type, payload, created_at, block_id) \
                 VALUES ('dev', ?, ?, 'edit', '{}', ?, ?)",
            )
            .bind(seq)
            .bind(format!("h{seq}"))
            .bind(ms)
            .bind(bid)
            .execute(&pool)
            .await
            .unwrap();
        }
    };
    ins_op(B1, 1, 1_768_003_200_000).await; // 2026-01-10 (MAX for B1)
    ins_op(B1, 2, 1_748_736_000_000).await; // 2025-06-01 (earlier → NOT the bucket)
    ins_op(B2, 3, 1_768_176_000_000).await; // 2026-01-12
    ins_op(B3, 4, 1_772_668_800_000).await; // 2026-03-05
    ins_op(B4, 5, 1_774_051_200_000).await; // 2026-03-21

    // block_properties 'status': B1,B2 → open   B3,B4 → closed   rest → "".
    let ins_prop = |bid: &'static str, val: &'static str| {
        let pool = pool.clone();
        async move {
            sqlx::query(
                "INSERT INTO block_properties (block_id, key, value_text) VALUES (?, 'status', ?)",
            )
            .bind(bid)
            .bind(val)
            .execute(&pool)
            .await
            .unwrap();
        }
    };
    ins_prop(B1, "open").await;
    ins_prop(B2, "open").await;
    ins_prop(B3, "closed").await;
    ins_prop(B4, "closed").await;

    let members = |g: &QueryGroup| -> BTreeSet<String> {
        g.members
            .iter()
            .map(|m| m.block.id.as_str().to_string())
            .collect()
    };
    let none_set = BTreeSet::from([TAG_RED.to_string(), TAG_BLUE.to_string()]);

    // ── DateBucket LastEdited (Month): correlated op_log MAX lookup ───────
    let de = compile_and_run(
        &pool,
        group_req(
            default_filter(),
            GroupKey::DateBucket {
                source: DateField::LastEdited,
                unit: DateBucketUnit::Month,
            },
        ),
    )
    .await
    .unwrap();
    let dcounts = group_counts(&de);
    // Three-way tie at count 2 (order gcount DESC, gkey ASC, the one without a value last).
    assert_eq!(dcounts.get("2026-01"), Some(&2), "got {dcounts:?}");
    assert_eq!(dcounts.get("2026-03"), Some(&2), "got {dcounts:?}");
    assert_eq!(
        dcounts.get(""),
        Some(&2),
        "op-less blocks → \"\"; got {dcounts:?}"
    );
    assert_eq!(
        members(find_group(&de, "2026-01")),
        BTreeSet::from([B1.to_string(), B2.to_string()]),
        "B1's two ops must collapse to a single member row"
    );
    assert_eq!(
        members(find_group(&de, "2026-03")),
        BTreeSet::from([B3.to_string(), B4.to_string()]),
    );
    assert_eq!(members(find_group(&de, "")), none_set);

    // ── Property 'status': block_properties value-text join ───────────────
    let pr = compile_and_run(
        &pool,
        group_req(
            default_filter(),
            GroupKey::Property {
                key: "status".to_string(),
            },
        ),
    )
    .await
    .unwrap();
    let pcounts = group_counts(&pr);
    assert_eq!(pcounts.get("open"), Some(&2), "got {pcounts:?}");
    assert_eq!(pcounts.get("closed"), Some(&2), "got {pcounts:?}");
    assert_eq!(pcounts.get(""), Some(&2), "got {pcounts:?}");
    assert_eq!(
        members(find_group(&pr, "open")),
        BTreeSet::from([B1.to_string(), B2.to_string()]),
    );
    assert_eq!(
        members(find_group(&pr, "closed")),
        BTreeSet::from([B3.to_string(), B4.to_string()]),
    );
    assert_eq!(members(find_group(&pr, "")), none_set);
}

/// Compaction deletes old ops, so `Created` reads the ULID's own time
/// even when a later op survives, and `LastEdited` (bucket and sort) falls back
/// to that creation time when no op does.
#[tokio::test]
async fn created_and_last_edited_use_ulid_creation_time_5286() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;
    // Created 2025-03-15, last edited 2025-04-01, at noon: one day in every zone.
    let edited = ulid::Ulid::from_parts(1_742_040_000_000, 1).to_string();
    // Created 2025-05-20; its ops were compacted away.
    let untouched = ulid::Ulid::from_parts(1_747_742_400_000, 1).to_string();
    for id in [&edited, &untouched] {
        insert_block(&pool, id, Some(SPACE), "content", None, None, Some(9)).await;
    }
    sqlx::query(
        "INSERT INTO op_log (device_id, seq, hash, op_type, payload, created_at, block_id) \
         VALUES ('dev', 1, 'h1', 'edit', '{}', 1743508800000, ?)",
    )
    .bind(&edited)
    .execute(&pool)
    .await
    .unwrap();

    let buckets = |source: DateField| {
        let pool = pool.clone();
        async move {
            let resp = compile_and_run(
                &pool,
                group_req(
                    default_filter(),
                    GroupKey::DateBucket {
                        source,
                        unit: DateBucketUnit::Month,
                    },
                ),
            )
            .await
            .unwrap();
            resp.groups
                .iter()
                .flat_map(|g| {
                    g.members
                        .iter()
                        .map(|m| (m.block.id.as_str().to_string(), g.key.clone()))
                })
                .collect::<std::collections::BTreeMap<String, String>>()
        }
    };

    let created = buckets(DateField::Created).await;
    assert_eq!(created.get(&edited).map(String::as_str), Some("2025-03"));
    assert_eq!(created.get(&untouched).map(String::as_str), Some("2025-05"));

    let last_edited = buckets(DateField::LastEdited).await;
    assert_eq!(
        last_edited.get(&edited).map(String::as_str),
        Some("2025-04")
    );
    assert_eq!(
        last_edited.get(&untouched).map(String::as_str),
        Some("2025-05")
    );

    let mut by_last_edited = req(default_filter());
    by_last_edited.sort = vec![SortKey {
        source: SortSource::Column {
            name: SortColumn::LastEdited,
        },
        desc: false,
    }];
    let resp = compile_and_run(&pool, by_last_edited).await.unwrap();
    let order: Vec<&str> = resp
        .rows
        .iter()
        .map(|r| r.block.id.as_str())
        .filter(|id| [edited.as_str(), untouched.as_str()].contains(id))
        .collect();
    assert_eq!(order, [edited.as_str(), untouched.as_str()]);
}

#[tokio::test]
async fn group_pagination_pages_through_all_groups_once() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;

    // One big page: all state groups (TODO, DONE, none).
    let mut big = group_req(default_filter(), GroupKey::State);
    big.limit = Some(50);
    let big_resp = compile_and_run(&pool, big).await.unwrap();
    let all_keys: Vec<String> = big_resp.groups.iter().map(|g| g.key.clone()).collect();
    assert!(!big_resp.has_more);
    assert_eq!(all_keys.len(), 3);

    // Page through with limit 1.
    let mut collected: Vec<String> = Vec::new();
    let mut cursor: Option<String> = None;
    let mut first = true;
    loop {
        let mut page = group_req(default_filter(), GroupKey::State);
        page.limit = Some(1);
        page.cursor = cursor.clone();
        let resp = compile_and_run(&pool, page).await.unwrap();
        if first {
            assert_eq!(resp.total_count, Some(3), "first-page total = #groups");
            first = false;
        } else {
            assert_eq!(resp.total_count, None, "cursor pages skip total");
        }
        for g in &resp.groups {
            collected.push(g.key.clone());
        }
        if resp.has_more {
            cursor = resp.next_cursor.clone();
            assert!(cursor.is_some());
        } else {
            assert!(resp.next_cursor.is_none());
            break;
        }
    }
    assert_eq!(
        collected, all_keys,
        "page-through order must equal one big page"
    );
    let uniq: BTreeSet<&String> = collected.iter().collect();
    assert_eq!(
        uniq.len(),
        collected.len(),
        "no duplicate groups across pages"
    );
}

#[tokio::test]
async fn group_by_state_respects_structural_filter() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;

    // Group by state, but only over tag-RED blocks (B1 TODO, B2 DONE).
    let resp = compile_and_run(
        &pool,
        group_req(
            leaf(FilterPrimitive::Tag {
                tag: TAG_RED.to_string(),
            }),
            GroupKey::State,
        ),
    )
    .await
    .unwrap();
    let counts = group_counts(&resp);
    assert_eq!(counts.get("TODO"), Some(&1), "got {counts:?}");
    assert_eq!(counts.get("DONE"), Some(&1), "got {counts:?}");
    assert!(
        !counts.contains_key(""),
        "filtered set has no NULL-state block; got {counts:?}"
    );
}

#[tokio::test]
async fn group_composes_with_fulltext() {
    let (pool, _d) = test_pool().await;
    seed_ft(&pool).await;

    // Group the "alpha" FTS match set (F1, F2, F3 in SPACE) by tag.
    // F1, F2 carry RED; F3 has no tag (dropped by the tag JOIN).
    let mut request = group_req(default_filter(), GroupKey::Tag);
    request.fulltext = Some("alpha".to_string());
    let resp = compile_and_run(&pool, request).await.unwrap();
    let counts = group_counts(&resp);
    assert_eq!(counts.get(TAG_RED), Some(&2), "got {counts:?}");
    // Members carry a bm25 score on the full-text path.
    let red = find_group(&resp, TAG_RED);
    assert!(
        red.members.iter().all(|m| m.score.is_some()),
        "grouped full-text members must carry a score"
    );
}

// ── Aggregation ────────────────────────────────────────────────

use crate::query::{AggOp, AggregateColumn, AggregateResult, AggregateSpec, AggregateTarget};

/// Set a numeric (or non-numeric) `value_text` property on a block.
async fn set_property(pool: &SqlitePool, block_id: &str, key: &str, value: &str) {
    sqlx::query("INSERT INTO block_properties (block_id, key, value_text) VALUES (?, ?, ?)")
        .bind(block_id)
        .bind(key)
        .bind(value)
        .execute(pool)
        .await
        .unwrap();
}

/// Seed an `estimate` property: B1=3, B2=5, B3=8 (numeric) and B4="big"
/// (NON-numeric → must be SKIPPED by every fold). Sum of numerics = 16,
/// avg = 16/3 (NOT /4), min = 3, max = 8, numeric-count = 3.
async fn seed_estimates(pool: &SqlitePool) {
    set_property(pool, "01B1000000000000000000000", "estimate", "3").await;
    set_property(pool, "01B2000000000000000000000", "estimate", "5").await;
    set_property(pool, "01B3000000000000000000000", "estimate", "8").await;
    set_property(pool, "01B4000000000000000000000", "estimate", "big").await;
}

/// Set a numeric `value_num` property on a block: the column a
/// GENUINELY `number`-declared property is written to
/// (`src/lib/property-save-utils.ts`; migration `0062`'s
/// exactly-one-value-column CHECK forbids also populating `value_text` on the
/// same row). Deliberately distinct from `set_property` above (which writes
/// `value_text`), so a test built on this helper proves the engine reads the
/// column a typed numeric property ACTUALLY occupies — not a text property
/// that happens to hold digits, which the issue's own acceptance criteria
/// calls out as a vacuous test (it passes whether or not `agg_target_expr`
/// folds `value_num` at all).
async fn set_property_num(pool: &SqlitePool, block_id: &str, key: &str, value: f64) {
    sqlx::query("INSERT INTO block_properties (block_id, key, value_num) VALUES (?, ?, ?)")
        .bind(block_id)
        .bind(key)
        .bind(value)
        .execute(pool)
        .await
        .unwrap();
}

/// Set a `date`-declared property: ISO text in `value_date`, the only
/// value column migration `0062` lets such a row populate (as below).
async fn set_property_date(pool: &SqlitePool, block_id: &str, key: &str, value: &str) {
    sqlx::query("INSERT INTO block_properties (block_id, key, value_date) VALUES (?, ?, ?)")
        .bind(block_id)
        .bind(key)
        .bind(value)
        .execute(pool)
        .await
        .unwrap();
}

/// Set a `boolean`-declared property: INTEGER 0/1 in `value_bool`.
async fn set_property_bool(pool: &SqlitePool, block_id: &str, key: &str, value: bool) {
    sqlx::query("INSERT INTO block_properties (block_id, key, value_bool) VALUES (?, ?, ?)")
        .bind(block_id)
        .bind(key)
        .bind(value)
        .execute(pool)
        .await
        .unwrap();
}

/// Set a `ref`-declared property: the referenced block id in
/// `value_ref`, an FK to `blocks(id)`.
async fn set_property_ref(pool: &SqlitePool, block_id: &str, key: &str, value: &str) {
    sqlx::query("INSERT INTO block_properties (block_id, key, value_ref) VALUES (?, ?, ?)")
        .bind(block_id)
        .bind(key)
        .bind(value)
        .execute(pool)
        .await
        .unwrap();
}

/// Seed a `points` property DECLARED numeric (stored in `value_num`,
/// never `value_text`): B1=3, B2=5, B3=8. Same shape/expected totals as
/// `seed_estimates` (sum=16, avg=16/3, min=3, max=8, numeric-count=3) but via
/// the column a `number`-declared property actually uses.
async fn seed_points_num(pool: &SqlitePool) {
    set_property_num(pool, "01B1000000000000000000000", "points", 3.0).await;
    set_property_num(pool, "01B2000000000000000000000", "points", 5.0).await;
    set_property_num(pool, "01B3000000000000000000000", "points", 8.0).await;
}

/// Build an aggregate spec over a property key.
fn agg_prop(op: AggOp, key: &str) -> AggregateSpec {
    AggregateSpec {
        op,
        target: Some(AggregateTarget::Property {
            key: key.to_string(),
        }),
    }
}

/// Look up the result for the i-th requested aggregate.
fn agg_at(resp: &AdvancedQueryResponse, i: usize) -> &AggregateResult {
    &resp.aggregates[i]
}

/// A small epsilon comparator for the f64 aggregate values.
fn approx(a: f64, b: f64) -> bool {
    (a - b).abs() < 1e-9
}

#[tokio::test]
async fn global_count_equals_match_count() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;

    let mut request = req(default_filter());
    request.aggregates = vec![AggregateSpec {
        op: AggOp::Count,
        target: None,
    }];
    let resp = compile_and_run(&pool, request).await.unwrap();
    // Whole SPACE: B1..B4 + RED + BLUE tag blocks = 6.
    assert_eq!(resp.total_count, Some(6));
    assert_eq!(agg_at(&resp, 0).op, AggOp::Count);
    assert_eq!(agg_at(&resp, 0).count, Some(6));
    assert_eq!(agg_at(&resp, 0).value, None);
}

#[tokio::test]
async fn global_folds_skip_non_numeric() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;
    seed_estimates(&pool).await;

    let mut request = req(default_filter());
    request.aggregates = vec![
        agg_prop(AggOp::Sum, "estimate"),
        agg_prop(AggOp::Avg, "estimate"),
        agg_prop(AggOp::Min, "estimate"),
        agg_prop(AggOp::Max, "estimate"),
        // Count WITH a target = the NUMERIC count (skips "big").
        agg_prop(AggOp::Count, "estimate"),
    ];
    let resp = compile_and_run(&pool, request).await.unwrap();

    // Sum = 3+5+8 = 16 (the "big" row is skipped, NOT summed as 0).
    assert!(approx(agg_at(&resp, 0).value.unwrap(), 16.0), "{resp:?}");
    // Avg = 16 / 3 (numeric denominator), NOT 16 / 4.
    assert!(
        approx(agg_at(&resp, 1).value.unwrap(), 16.0 / 3.0),
        "avg must divide by the numeric count (3), not the row count (4): {resp:?}"
    );
    assert!(approx(agg_at(&resp, 2).value.unwrap(), 3.0), "{resp:?}");
    assert!(approx(agg_at(&resp, 3).value.unwrap(), 8.0), "{resp:?}");
    // Count-with-target = the numeric count = 3 (the non-numeric "big" skipped).
    assert_eq!(agg_at(&resp, 4).count, Some(3), "{resp:?}");
}

#[tokio::test]
async fn global_folds_all_non_numeric_is_none() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;
    // EVERY estimate value is non-numeric.
    set_property(&pool, "01B1000000000000000000000", "estimate", "big").await;
    set_property(&pool, "01B2000000000000000000000", "estimate", "huge").await;

    let mut request = req(default_filter());
    request.aggregates = vec![
        agg_prop(AggOp::Sum, "estimate"),
        agg_prop(AggOp::Avg, "estimate"),
        agg_prop(AggOp::Min, "estimate"),
        agg_prop(AggOp::Max, "estimate"),
        agg_prop(AggOp::Count, "estimate"),
    ];
    let resp = compile_and_run(&pool, request).await.unwrap();
    // All folds over an all-non-numeric set → NULL → value None.
    assert_eq!(agg_at(&resp, 0).value, None, "sum: {resp:?}");
    assert_eq!(agg_at(&resp, 1).value, None, "avg: {resp:?}");
    assert_eq!(agg_at(&resp, 2).value, None, "min: {resp:?}");
    assert_eq!(agg_at(&resp, 3).value, None, "max: {resp:?}");
    // Count-with-target over an all-non-numeric set = 0.
    assert_eq!(agg_at(&resp, 4).count, Some(0), "count: {resp:?}");
}

/// `agg_target_expr` must fold `value_num`, not just
/// `value_text`. `points` is seeded via `set_property_num` — the column a
/// GENUINELY `number`-declared property is written to — so this is the
/// non-vacuous version of `global_folds_skip_non_numeric`: before the fix,
/// `agg_target_expr` read `(SELECT value_text …)` only, which is NULL on
/// every row here (migration `0062` forbids populating both columns on one
/// row), so every fold would silently see an all-NULL set and this assertion
/// is exactly the one that goes RED without the fix (see the falsification
/// run in the PR description / session notes for the verbatim RED output).
#[tokio::test]
async fn global_folds_number_declared_property_reads_value_num() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;
    seed_points_num(&pool).await;

    let mut request = req(default_filter());
    request.aggregates = vec![
        agg_prop(AggOp::Sum, "points"),
        agg_prop(AggOp::Avg, "points"),
        agg_prop(AggOp::Min, "points"),
        agg_prop(AggOp::Max, "points"),
        // Count WITH a target = the NUMERIC count (all 3 rows here qualify).
        agg_prop(AggOp::Count, "points"),
    ];
    let resp = compile_and_run(&pool, request).await.unwrap();

    assert!(
        approx(agg_at(&resp, 0).value.unwrap(), 16.0),
        "sum: {resp:?}"
    );
    assert!(
        approx(agg_at(&resp, 1).value.unwrap(), 16.0 / 3.0),
        "avg must divide by the numeric count (3): {resp:?}"
    );
    assert!(
        approx(agg_at(&resp, 2).value.unwrap(), 3.0),
        "min: {resp:?}"
    );
    assert!(
        approx(agg_at(&resp, 3).value.unwrap(), 8.0),
        "max: {resp:?}"
    );
    assert_eq!(agg_at(&resp, 4).count, Some(3), "count: {resp:?}");
}

/// The `COALESCE(value_num, <coerced value_text>)` must read
/// BOTH columns under the SAME key: two rows store a genuinely
/// `number`-declared value (`value_num`), one row is a legacy/undeclared
/// text-stored numeric (`value_text`). Mirrors how `property_value_column`
/// already picks its compared column per-row from the value's variant on the
/// FILTER side (`HasProperty`) — the aggregate side must not regress to
/// "declared-numeric only".
#[tokio::test]
async fn global_aggregate_property_coalesces_value_num_and_value_text() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;
    set_property_num(&pool, "01B1000000000000000000000", "mixed", 3.0).await;
    set_property_num(&pool, "01B2000000000000000000000", "mixed", 5.0).await;
    // A legacy/undeclared row: numeric-looking TEXT, not `value_num`.
    set_property(&pool, "01B3000000000000000000000", "mixed", "8").await;

    let mut request = req(default_filter());
    request.aggregates = vec![
        agg_prop(AggOp::Sum, "mixed"),
        agg_prop(AggOp::Count, "mixed"),
    ];
    let resp = compile_and_run(&pool, request).await.unwrap();

    assert!(
        approx(agg_at(&resp, 0).value.unwrap(), 16.0),
        "sum: {resp:?}"
    );
    assert_eq!(agg_at(&resp, 1).count, Some(3), "count: {resp:?}");
}

/// Declare `key` as `value_type` in `space`.
async fn declare(pool: &SqlitePool, space: &str, key: &str, value_type: &str) {
    sqlx::query(
        "INSERT INTO property_definitions (space_id, key, value_type, created_at) \
         VALUES (?, ?, ?, '2026-01-01T00:00:00Z')",
    )
    .bind(space)
    .bind(key)
    .bind(value_type)
    .execute(pool)
    .await
    .unwrap();
}

/// A string its key's type does not take is kept in `value_text`, and
/// the numeric guard passes "7". The fold reads
/// `value_text` only where the key's type keeps its strings there: `hours` is
/// a number, `when` a date, `flag` a boolean and `link` a ref in this space,
/// and `repeat-seq` a built-in number, while `note` is text here and `misc`, a
/// number only in the other space, is undeclared here, so their text-stored
/// numerics still fold.
#[tokio::test]
async fn a_kept_misfit_under_a_typed_key_stays_out_of_the_fold_6206() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;
    declare(&pool, SPACE, "hours", "number").await;
    declare(&pool, SPACE, "when", "date").await;
    declare(&pool, SPACE, "flag", "boolean").await;
    declare(&pool, SPACE, "link", "ref").await;
    declare(&pool, SPACE, "starts", "datetime").await;
    declare(&pool, SPACE, "note", "text").await;
    declare(&pool, OTHER_SPACE, "misc", "number").await;
    let (b1, b2) = ("01B1000000000000000000000", "01B2000000000000000000000");
    set_property_num(&pool, b1, "hours", 3.0).await;
    set_property(&pool, b2, "hours", "7").await;
    set_property_date(&pool, b1, "when", "2026-01-05").await;
    set_property(&pool, b2, "when", "7").await;
    set_property(&pool, b2, "flag", "1").await;
    set_property(&pool, b2, "link", "7").await;
    set_property(&pool, b2, "starts", "7").await;
    set_property_num(&pool, b1, "repeat-seq", 2.0).await;
    set_property(&pool, b2, "repeat-seq", "7").await;
    set_property(&pool, b1, "note", "4").await;
    set_property(&pool, b1, "misc", "5").await;

    let mut request = req(default_filter());
    request.aggregates = vec![
        agg_prop(AggOp::Sum, "hours"),
        agg_prop(AggOp::Count, "hours"),
        agg_prop(AggOp::Sum, "when"),
        agg_prop(AggOp::Sum, "repeat-seq"),
        agg_prop(AggOp::Sum, "note"),
        agg_prop(AggOp::Sum, "misc"),
        agg_prop(AggOp::Sum, "flag"),
        agg_prop(AggOp::Sum, "link"),
        agg_prop(AggOp::Sum, "starts"),
    ];
    let resp = compile_and_run(&pool, request).await.unwrap();

    assert_eq!(agg_at(&resp, 0).value, Some(3.0), "hours sum: {resp:?}");
    assert_eq!(agg_at(&resp, 1).count, Some(1), "hours count: {resp:?}");
    assert_eq!(
        agg_at(&resp, 2).value,
        None,
        "a date folds nothing: {resp:?}"
    );
    assert_eq!(
        agg_at(&resp, 3).value,
        Some(2.0),
        "built-in number: {resp:?}"
    );
    assert_eq!(agg_at(&resp, 4).value, Some(4.0), "text folds: {resp:?}");
    assert_eq!(
        agg_at(&resp, 5).value,
        Some(5.0),
        "undeclared here folds: {resp:?}"
    );
    assert_eq!(
        agg_at(&resp, 6).value,
        None,
        "a boolean folds nothing: {resp:?}"
    );
    assert_eq!(
        agg_at(&resp, 7).value,
        None,
        "a ref folds nothing: {resp:?}"
    );
    assert_eq!(agg_at(&resp, 8).value, None, "a datetime folds nothing");
}

/// A date, a range and a version held as text are not numbers.
#[tokio::test]
async fn a_text_that_only_looks_like_a_number_is_not_summed() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;
    let dash = "01DASH0000000000000000000";
    insert_block(&pool, dash, Some(SPACE), "content", None, None, None).await;
    for (block, value) in [
        (B1, "-2.5"),
        (B2, "2026-01-05"),
        (B3, "1.2.3"),
        (B4, "1-2"),
        (dash, "-"),
    ] {
        set_property(&pool, block, "misc", value).await;
    }
    let mut request = req(default_filter());
    request.aggregates = vec![agg_prop(AggOp::Sum, "misc"), agg_prop(AggOp::Count, "misc")];
    let resp = compile_and_run(&pool, request).await.unwrap();
    assert_eq!(agg_at(&resp, 0).value, Some(-2.5), "{resp:?}");
    assert_eq!(agg_at(&resp, 1).count, Some(1), "{resp:?}");
}

/// The builder adds "Sum" before what to sum is picked.
#[tokio::test]
async fn a_sum_of_nothing_over_no_rows_is_empty() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;
    let mut request = req(FilterExpr::Or { children: vec![] });
    request.aggregates = vec![AggregateSpec {
        op: AggOp::Sum,
        target: None,
    }];
    let resp = compile_and_run(&pool, request).await.unwrap();
    assert_eq!(resp.total_count, Some(0));
    assert_eq!(agg_at(&resp, 0).value, None);
}

#[tokio::test]
async fn global_aggregate_over_priority_column_skips_non_numeric() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;
    // priority is TEXT; the `select` values are "1"/"2"/"3" — and a label "A"
    // that must be skipped by the numeric guard.
    sqlx::query("UPDATE blocks SET priority = '2' WHERE id = '01B1000000000000000000000'")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("UPDATE blocks SET priority = '4' WHERE id = '01B2000000000000000000000'")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("UPDATE blocks SET priority = 'A' WHERE id = '01B3000000000000000000000'")
        .execute(&pool)
        .await
        .unwrap();

    let mut request = req(default_filter());
    request.aggregates = vec![
        AggregateSpec {
            op: AggOp::Sum,
            target: Some(AggregateTarget::Column {
                name: AggregateColumn::Priority,
            }),
        },
        AggregateSpec {
            op: AggOp::Count,
            target: Some(AggregateTarget::Column {
                name: AggregateColumn::Priority,
            }),
        },
    ];
    let resp = compile_and_run(&pool, request).await.unwrap();
    // 2 + 4 = 6 ("A" skipped).
    assert!(approx(agg_at(&resp, 0).value.unwrap(), 6.0), "{resp:?}");
    assert_eq!(agg_at(&resp, 1).count, Some(2), "{resp:?}");
}

#[tokio::test]
async fn global_aggregate_over_position_column() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;
    // positions: B1=1, B2=2, B3=3, B4=4; tag blocks NULL (skipped by SUM).
    let mut request = req(default_filter());
    request.aggregates = vec![
        AggregateSpec {
            op: AggOp::Sum,
            target: Some(AggregateTarget::Column {
                name: AggregateColumn::Position,
            }),
        },
        AggregateSpec {
            op: AggOp::Max,
            target: Some(AggregateTarget::Column {
                name: AggregateColumn::Position,
            }),
        },
    ];
    let resp = compile_and_run(&pool, request).await.unwrap();
    assert!(approx(agg_at(&resp, 0).value.unwrap(), 10.0), "{resp:?}");
    assert!(approx(agg_at(&resp, 1).value.unwrap(), 4.0), "{resp:?}");
}

/// The keys of every page of `request`'s groups, one group a page.
async fn paged_group_keys(pool: &SqlitePool, mut request: AdvancedQueryRequest) -> Vec<String> {
    request.limit = Some(1);
    let mut keys = Vec::new();
    loop {
        let resp = compile_and_run(pool, request.clone()).await.unwrap();
        keys.extend(resp.groups.into_iter().map(|g| g.key));
        request.cursor = resp.next_cursor;
        if request.cursor.is_none() {
            return keys;
        }
    }
}

#[tokio::test]
async fn groups_sort_by_a_summary_with_no_value_last_either_way() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;
    seed_estimates(&pool).await;
    // Sums as in `per_group_aggregates_correct`: TODO 11, DONE 5, none NULL.
    let mut request = group_req(default_filter(), GroupKey::State);
    request.aggregates = vec![agg_prop(AggOp::Sum, "estimate")];
    for (desc, keys) in [(true, ["TODO", "DONE", ""]), (false, ["DONE", "TODO", ""])] {
        request.group_by.as_mut().unwrap().sort = Some(GroupSort {
            aggregate: Some(0),
            desc,
        });
        assert_eq!(paged_group_keys(&pool, request.clone()).await, keys);
    }
}

/// The group without a value is no group of its own rank: it holds the most
/// blocks here, and still comes last, on whichever page that is.
#[tokio::test]
async fn the_group_without_a_value_is_last_though_it_is_the_largest() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;
    let mut request = group_req(default_filter(), GroupKey::State);
    let resp = compile_and_run(&pool, request.clone()).await.unwrap();
    let largest = resp.groups.iter().max_by_key(|group| group.count).unwrap();
    assert_eq!(
        largest.key, "",
        "the fixture needs the group to win by count"
    );
    for desc in [None, Some(true), Some(false)] {
        request.group_by.as_mut().unwrap().sort = desc.map(|desc| GroupSort {
            aggregate: None,
            desc,
        });
        let keys = paged_group_keys(&pool, request.clone()).await;
        assert_eq!(keys.len(), resp.groups.len(), "{desc:?}: {keys:?}");
        assert_eq!(keys.last().unwrap(), "", "{desc:?}: {keys:?}");
    }
}

#[tokio::test]
async fn a_group_sort_names_a_summary_the_query_has() {
    let (pool, _d) = test_pool().await;
    let mut request = group_req(default_filter(), GroupKey::State);
    request.group_by.as_mut().unwrap().sort = Some(GroupSort {
        aggregate: Some(0),
        desc: true,
    });
    let err = compile_and_run(&pool, request).await.unwrap_err();
    assert!(matches!(err, AppError::Validation { .. }), "{err:?}");
}

#[tokio::test]
async fn groups_split_by_a_second_property_keep_both_keys_apart() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;
    seed_estimates(&pool).await;
    let property = |key: &str| GroupKey::Property { key: key.into() };
    let mut request = group_req(default_filter(), property("estimate"));
    request.group_by.as_mut().unwrap().inner = Some(GroupKey::State);
    request.aggregates = vec![agg_prop(AggOp::Sum, "estimate")];
    let resp = compile_and_run(&pool, request.clone()).await.unwrap();
    let three = find_group(&resp, "3");
    assert!(three.members.is_empty());
    assert_eq!(three.group_count, Some(1));
    assert_eq!(three.groups[0].key, "TODO");
    assert_eq!(three.groups[0].members.len(), 1);
    assert!(approx(three.groups[0].aggregates[0].value.unwrap(), 3.0));

    // The same join twice, each level with its own key.
    request.group_by.as_mut().unwrap().inner = Some(property("absent"));
    let resp = compile_and_run(&pool, request).await.unwrap();
    let three = find_group(&resp, "3");
    assert_eq!(three.groups[0].key, "");
}

#[tokio::test]
async fn per_group_aggregates_correct() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;
    seed_estimates(&pool).await;
    // States: B1 TODO (est 3), B3 TODO (est 8) → TODO sum 11.
    //         B2 DONE (est 5)                  → DONE sum 5.
    //         B4 none (est "big" skipped)      → "" sum NULL.
    let mut request = group_req(default_filter(), GroupKey::State);
    request.aggregates = vec![agg_prop(AggOp::Sum, "estimate")];
    let resp = compile_and_run(&pool, request).await.unwrap();

    let todo = find_group(&resp, "TODO");
    let done = find_group(&resp, "DONE");
    let none = find_group(&resp, "");
    assert!(
        approx(todo.aggregates[0].value.unwrap(), 11.0),
        "TODO group sum: {:?}",
        todo.aggregates
    );
    assert!(
        approx(done.aggregates[0].value.unwrap(), 5.0),
        "DONE group sum: {:?}",
        done.aggregates
    );
    // The `""` state bucket = B4 ("big", skipped) + RED + BLUE tag blocks (no
    // estimate) → all NULL → fold None.
    assert_eq!(
        none.aggregates[0].value, None,
        "none group sum must be None (all-non-numeric/absent): {:?}",
        none.aggregates
    );

    // Grouped mode also carries the GLOBAL aggregate over the full set.
    assert!(
        approx(resp.aggregates[0].value.unwrap(), 16.0),
        "global sum over the full set = 16: {:?}",
        resp.aggregates
    );
}

/// The group-key bind and the per-group aggregate binds occupy ADJACENT `?N`
/// slots, and their order is carried only by the sequence of `bind` calls in
/// `fetch_group_buckets`. Every other grouped test exercises at most one of
/// them: `per_group_aggregates_correct` groups by `GroupKey::State` (a native
/// column, no bind), and the `group_by_property_*` tests bind a key but request
/// no aggregates. So the pair was half-covered — each arm pinned alone, their
/// relative order open — and swapping the two `bind` loops left the whole suite
/// green.
///
/// This request needs both: it groups by the `status` property while folding
/// the `estimate` property. Swap the binds and the group key reads `estimate`
/// while the fold reads `status`, so the buckets below stop existing at all.
#[tokio::test]
async fn group_by_property_with_aggregates_binds_key_before_aggregates() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;
    seed_estimates(&pool).await;
    // estimate: B1=3, B2=5, B3=8, B4="big". Group B1+B3 as `open` and B2 as
    // `closed` so the two sums (11 and 5) DIFFER: with B1+B2 vs B3 both fold to
    // 8, only the counts would tell the buckets apart, and a defect attributing
    // the right values to the wrong bucket would pass.
    set_property(&pool, "01B1000000000000000000000", "status", "open").await;
    set_property(&pool, "01B3000000000000000000000", "status", "open").await;
    set_property(&pool, "01B2000000000000000000000", "status", "closed").await;

    let mut request = group_req(
        default_filter(),
        GroupKey::Property {
            key: "status".to_string(),
        },
    );
    request.aggregates = vec![agg_prop(AggOp::Sum, "estimate")];
    let resp = compile_and_run(&pool, request).await.unwrap();

    let counts = group_counts(&resp);
    assert_eq!(counts.get("open"), Some(&2), "got {counts:?}");
    assert_eq!(counts.get("closed"), Some(&1), "got {counts:?}");

    let open = find_group(&resp, "open");
    let closed = find_group(&resp, "closed");
    assert!(
        approx(open.aggregates[0].value.unwrap(), 11.0),
        "open = B1(3) + B3(8): {:?}",
        open.aggregates
    );
    assert!(
        approx(closed.aggregates[0].value.unwrap(), 5.0),
        "closed = B2(5): {:?}",
        closed.aggregates
    );
}

#[tokio::test]
async fn aggregates_compose_with_structural_filter_and_fulltext() {
    let (pool, _d) = test_pool().await;
    seed_ft(&pool).await;
    // estimates on the FTS fixture: F1=3, F2=5 (RED), F3=8 (no tag).
    set_property(&pool, F1, "estimate", "3").await;
    set_property(&pool, F2, "estimate", "5").await;
    set_property(&pool, F3, "estimate", "8").await;

    // "alpha" (F1,F2,F3) ∩ tag RED (F1,F2) → sum estimate = 8, count = 2.
    let mut request = ft_req("alpha");
    request.filter = leaf(FilterPrimitive::Tag {
        tag: TAG_RED.to_string(),
    });
    request.aggregates = vec![
        agg_prop(AggOp::Sum, "estimate"),
        AggregateSpec {
            op: AggOp::Count,
            target: None,
        },
    ];
    let resp = compile_and_run(&pool, request).await.unwrap();
    assert_eq!(ids(&resp), set(&[F1, F2]));
    assert!(approx(agg_at(&resp, 0).value.unwrap(), 8.0), "{resp:?}");
    assert_eq!(agg_at(&resp, 1).count, Some(2), "{resp:?}");
}

#[tokio::test]
async fn aggregates_over_empty_match_set() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;

    // A filter matching nothing: state = a value no block has.
    let mut request = req(leaf(FilterPrimitive::State {
        values: vec!["NEVER".to_string()],
        is_null: false,
        exclude: false,
    }));
    request.aggregates = vec![
        AggregateSpec {
            op: AggOp::Count,
            target: None,
        },
        agg_prop(AggOp::Sum, "estimate"),
        agg_prop(AggOp::Avg, "estimate"),
    ];
    let resp = compile_and_run(&pool, request).await.unwrap();
    assert_eq!(resp.total_count, Some(0));
    // Count over an empty set = 0; folds = None.
    assert_eq!(agg_at(&resp, 0).count, Some(0), "{resp:?}");
    assert_eq!(agg_at(&resp, 1).value, None, "{resp:?}");
    assert_eq!(agg_at(&resp, 2).value, None, "{resp:?}");
}

#[tokio::test]
async fn aggregates_invariant_across_pagination() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;
    seed_estimates(&pool).await;

    let make = |limit: i64, cursor: Option<String>| {
        let mut r = req(default_filter());
        r.limit = Some(limit);
        r.cursor = cursor;
        r.sort = vec![SortKey {
            source: SortSource::Column {
                name: SortColumn::Position,
            },
            desc: false,
        }];
        r.aggregates = vec![
            AggregateSpec {
                op: AggOp::Count,
                target: None,
            },
            agg_prop(AggOp::Sum, "estimate"),
        ];
        r
    };

    // One big page: aggregates present on the first page.
    let big = compile_and_run(&pool, make(50, None)).await.unwrap();
    assert_eq!(big.aggregates[0].count, Some(6));
    assert!(approx(big.aggregates[1].value.unwrap(), 16.0));

    // First page of a paginated run: SAME aggregates (full-set invariant).
    let p1 = compile_and_run(&pool, make(2, None)).await.unwrap();
    assert_eq!(p1.aggregates[0].count, Some(6), "page-1 count == full set");
    assert!(
        approx(p1.aggregates[1].value.unwrap(), 16.0),
        "page-1 sum == full set"
    );

    // Cursor page: aggregates are NOT recomputed (empty, like total_count).
    let cursor = p1.next_cursor.clone().expect("has more");
    let p2 = compile_and_run(&pool, make(2, Some(cursor))).await.unwrap();
    assert!(
        p2.aggregates.is_empty(),
        "cursor pages skip aggregates (full-set invariant), got {:?}",
        p2.aggregates
    );
    assert_eq!(p2.total_count, None);
}

#[tokio::test]
async fn no_aggregates_requested_yields_empty() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;
    // Default request carries no aggregates → response aggregates empty (flat).
    let flat = compile_and_run(&pool, req(default_filter())).await.unwrap();
    assert!(flat.aggregates.is_empty());
    // Grouped with no aggregates → empty global + empty per-group.
    let grouped = compile_and_run(&pool, group_req(default_filter(), GroupKey::State))
        .await
        .unwrap();
    assert!(grouped.aggregates.is_empty());
    assert!(grouped.groups.iter().all(|g| g.aggregates.is_empty()));
}

#[tokio::test]
async fn equal_count_grouped_pagination_no_dup() {
    let (pool, _d) = test_pool().await;
    // A dedicated fixture: 4 distinct states each with EXACTLY 2 blocks, so the
    // `gcount DESC, gkey ASC` keyset must lean on the `gkey` tiebreak for every
    // equal-count page boundary. Exercises the C3-deferred tie regression.
    for sp in [SPACE] {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, page_id, space_id) VALUES (?, 'page', ?, NULL)",
        )
        .bind(sp)
        .bind(sp)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO spaces (id) VALUES (?)")
            .bind(sp)
            .execute(&pool)
            .await
            .unwrap();
    }
    // States AA, BB, CC, DD each get two blocks → 4 equal-count (2) groups.
    let states = ["AA", "BB", "CC", "DD"];
    for (si, st) in states.iter().enumerate() {
        for j in 0..2 {
            let id = format!("01EQ{si}{j}0000000000000000000");
            insert_block(&pool, &id, Some(SPACE), "content", Some(st), None, None).await;
        }
    }

    // One big page over all 4 groups.
    let mut big = group_req(default_filter(), GroupKey::State);
    big.limit = Some(50);
    let big_resp = compile_and_run(&pool, big).await.unwrap();
    let all_keys: Vec<String> = big_resp.groups.iter().map(|g| g.key.clone()).collect();
    assert_eq!(all_keys.len(), 4, "got {all_keys:?}");
    // All counts equal (2) → order is purely the gkey ASC tiebreak: AA,BB,CC,DD.
    assert_eq!(
        all_keys,
        vec!["AA", "BB", "CC", "DD"],
        "tie order by gkey ASC"
    );

    // Page through at limit 1: must reproduce the big-page order with no dup.
    let mut collected: Vec<String> = Vec::new();
    let mut cursor: Option<String> = None;
    loop {
        let mut page = group_req(default_filter(), GroupKey::State);
        page.limit = Some(1);
        page.cursor = cursor.clone();
        let resp = compile_and_run(&pool, page).await.unwrap();
        for g in &resp.groups {
            collected.push(g.key.clone());
        }
        if resp.has_more {
            cursor = resp.next_cursor.clone();
            assert!(cursor.is_some());
        } else {
            assert!(resp.next_cursor.is_none());
            break;
        }
    }
    assert_eq!(
        collected, all_keys,
        "equal-count page-through must equal one big page (gkey tiebreak)"
    );
    let uniq: BTreeSet<&String> = collected.iter().collect();
    assert_eq!(
        uniq.len(),
        collected.len(),
        "no duplicate groups across pages"
    );
}

// ─────────────────────────────────────────────────────────────────────
// Relational / multi-hop predicates (links-to / linked-from /
// has-parent-matching). These tests seed `block_links` edges and
// `parent_id` chains on top of the standard fixture and assert the
// matched id set, AND/OR/NOT composition, keyset pagination, and the
// nested-`has-parent-matching` depth/cycle safety.
// ─────────────────────────────────────────────────────────────────────

/// Insert a directed link edge `source -> target` into `block_links`.
async fn insert_link(pool: &SqlitePool, source: &str, target: &str) {
    sqlx::query("INSERT INTO block_links (source_id, target_id) VALUES (?, ?)")
        .bind(source)
        .bind(target)
        .execute(pool)
        .await
        .unwrap();
}

/// Insert a content block with an explicit `parent_id`.
async fn insert_child(pool: &SqlitePool, id: &str, parent_id: &str, todo_state: Option<&str>) {
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, space_id, parent_id, todo_state, position) \
         VALUES (?, 'content', ?, ?, ?, ?, ?)",
    )
    .bind(id)
    .bind(format!("content {id}"))
    .bind(SPACE)
    .bind(parent_id)
    .bind(todo_state)
    .bind(1)
    .execute(pool)
    .await
    .unwrap();
}

const LINK_TARGET: &str = "01TARGET00000000000000000T";
const LINK_SOURCE: &str = "01SOURCE00000000000000000S";

#[tokio::test]
async fn links_to_matches_only_blocks_with_outbound_edge() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;
    // A concrete target block (a content block in SPACE).
    insert_block(
        &pool,
        LINK_TARGET,
        Some(SPACE),
        "content",
        None,
        None,
        Some(9),
    )
    .await;
    // B1 and B3 link to the target; B2/B4 do NOT.
    insert_link(&pool, "01B1000000000000000000000", LINK_TARGET).await;
    insert_link(&pool, "01B3000000000000000000000", LINK_TARGET).await;
    // A red herring edge with a different target.
    insert_link(
        &pool,
        "01B2000000000000000000000",
        "01B4000000000000000000000",
    )
    .await;

    let resp = compile_and_run(
        &pool,
        req(leaf(FilterPrimitive::LinksTo {
            target: LINK_TARGET.to_string(),
        })),
    )
    .await
    .unwrap();

    assert_eq!(
        ids(&resp),
        set(&["01B1000000000000000000000", "01B3000000000000000000000"]),
        "links-to must match exactly the blocks with an outbound edge to the target"
    );
}

/// Insert a block that sits on page `page_id` (a page row passes its own id).
async fn insert_on_page(
    pool: &SqlitePool,
    id: &str,
    block_type: &str,
    page_id: &str,
    trashed: bool,
) {
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, space_id, parent_id, page_id, position, deleted_at) \
         VALUES (?, ?, ?, ?, ?, ?, 1, ?)",
    )
    .bind(id)
    .bind(block_type)
    .bind(format!("content {id}"))
    .bind(SPACE)
    .bind((id != page_id).then_some(page_id))
    .bind(page_id)
    .bind(trashed.then_some(1_i64))
    .execute(pool)
    .await
    .unwrap();
}

#[tokio::test]
async fn linked_from_matches_links_held_by_any_live_block_on_the_page() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;
    const BODY: &str = "01SOURCEBODY0000000000000B";
    const TRASHED: &str = "01SOURCETRASH000000000000D";
    const ELSEWHERE: &str = "01ELSEWHERE00000000000000E";
    const QUERY: &str = "01SOURCEQUERY000000000000C";
    insert_on_page(&pool, LINK_SOURCE, "page", LINK_SOURCE, false).await;
    insert_on_page(&pool, BODY, "content", LINK_SOURCE, false).await;
    insert_on_page(&pool, TRASHED, "content", LINK_SOURCE, true).await;
    insert_on_page(&pool, ELSEWHERE, "page", ELSEWHERE, false).await;
    // The page's title row and a body block each hold a link.
    insert_link(&pool, LINK_SOURCE, "01B1000000000000000000000").await;
    insert_link(&pool, BODY, "01B2000000000000000000000").await;
    // A trashed block on the page and another page hold the rest.
    insert_link(&pool, TRASHED, "01B3000000000000000000000").await;
    insert_link(&pool, ELSEWHERE, "01B4000000000000000000000").await;
    // A query block on the page names a page to look for, which is no link.
    insert_on_page(&pool, QUERY, "content", LINK_SOURCE, false).await;
    insert_link(&pool, QUERY, ELSEWHERE).await;
    sqlx::query("UPDATE blocks SET content = '{{query links-to:[[' || ? || ']]}}' WHERE id = ?")
        .bind(ELSEWHERE)
        .bind(QUERY)
        .execute(&pool)
        .await
        .unwrap();

    let resp = compile_and_run(
        &pool,
        req(leaf(FilterPrimitive::LinkedFrom {
            source: LINK_SOURCE.to_string(),
        })),
    )
    .await
    .unwrap();

    assert_eq!(
        ids(&resp),
        set(&["01B1000000000000000000000", "01B2000000000000000000000"]),
        "linked-from a page must match the targets of every live block on it"
    );
}

#[tokio::test]
async fn has_parent_matching_selects_children_of_matching_parent() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;
    // Two parents in SPACE: PA is TODO, PB is DONE.
    insert_block(
        &pool,
        "01PA00000000000000000000A",
        Some(SPACE),
        "content",
        Some("TODO"),
        None,
        Some(20),
    )
    .await;
    insert_block(
        &pool,
        "01PB00000000000000000000B",
        Some(SPACE),
        "content",
        Some("DONE"),
        None,
        Some(21),
    )
    .await;
    // Children: C_A under PA (TODO parent), C_B under PB (DONE parent).
    insert_child(
        &pool,
        "01CA00000000000000000000A",
        "01PA00000000000000000000A",
        Some("DONE"),
    )
    .await;
    insert_child(
        &pool,
        "01CB00000000000000000000B",
        "01PB00000000000000000000B",
        Some("DONE"),
    )
    .await;

    // has-parent-matching(state TODO) → only C_A (its parent PA is TODO).
    let f = leaf(FilterPrimitive::HasParentMatching {
        matcher: Box::new(leaf(FilterPrimitive::State {
            values: vec!["TODO".to_string()],
            is_null: false,
            exclude: false,
        })),
    });
    let resp = compile_and_run(&pool, req(f)).await.unwrap();
    let got = ids(&resp);
    assert!(
        got.contains("01CA00000000000000000000A"),
        "child of TODO parent matches"
    );
    assert!(
        !got.contains("01CB00000000000000000000B"),
        "child of DONE parent excluded"
    );
    // Top-level blocks (no parent) never match has-parent-matching.
    assert!(!got.contains("01B1000000000000000000000"));
}

#[tokio::test]
async fn relational_composes_with_and_or_not() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;
    insert_block(
        &pool,
        LINK_TARGET,
        Some(SPACE),
        "content",
        None,
        None,
        Some(9),
    )
    .await;
    // B1 (TODO) and B2 (DONE) both link to target.
    insert_link(&pool, "01B1000000000000000000000", LINK_TARGET).await;
    insert_link(&pool, "01B2000000000000000000000", LINK_TARGET).await;

    // links-to(target) AND state TODO → only B1.
    let and = FilterExpr::And {
        children: vec![
            leaf(FilterPrimitive::LinksTo {
                target: LINK_TARGET.to_string(),
            }),
            leaf(FilterPrimitive::State {
                values: vec!["TODO".to_string()],
                is_null: false,
                exclude: false,
            }),
        ],
    };
    let resp = compile_and_run(&pool, req(and)).await.unwrap();
    assert_eq!(
        ids(&resp),
        set(&["01B1000000000000000000000"]),
        "AND with links-to intersects"
    );

    // NOT links-to(target) → blocks WITHOUT the edge (B3, B4, tag block, …);
    // B1/B2 excluded.
    let not = FilterExpr::Not {
        child: Box::new(leaf(FilterPrimitive::LinksTo {
            target: LINK_TARGET.to_string(),
        })),
    };
    let resp = compile_and_run(&pool, req(not)).await.unwrap();
    let got = ids(&resp);
    assert!(!got.contains("01B1000000000000000000000"));
    assert!(!got.contains("01B2000000000000000000000"));
    assert!(got.contains("01B3000000000000000000000"));
    assert!(got.contains("01B4000000000000000000000"));

    // links-to(target) OR state TODO → B1, B2 (links) ∪ B1, B3 (TODO).
    let or = FilterExpr::Or {
        children: vec![
            leaf(FilterPrimitive::LinksTo {
                target: LINK_TARGET.to_string(),
            }),
            leaf(FilterPrimitive::State {
                values: vec!["TODO".to_string()],
                is_null: false,
                exclude: false,
            }),
        ],
    };
    let resp = compile_and_run(&pool, req(or)).await.unwrap();
    assert_eq!(
        ids(&resp),
        set(&[
            "01B1000000000000000000000",
            "01B2000000000000000000000",
            "01B3000000000000000000000",
        ]),
        "OR with links-to unions"
    );
}

#[tokio::test]
async fn relational_predicate_paginates_correctly() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;
    insert_block(
        &pool,
        LINK_TARGET,
        Some(SPACE),
        "content",
        None,
        None,
        Some(99),
    )
    .await;
    // All four content blocks link to the target so the match set is B1..B4.
    for b in [
        "01B1000000000000000000000",
        "01B2000000000000000000000",
        "01B3000000000000000000000",
        "01B4000000000000000000000",
    ] {
        insert_link(&pool, b, LINK_TARGET).await;
    }

    let make = |cursor: Option<String>| AdvancedQueryRequest {
        space_id: SPACE.to_string(),
        filter: leaf(FilterPrimitive::LinksTo {
            target: LINK_TARGET.to_string(),
        }),
        sort: vec![SortKey {
            source: SortSource::Column {
                name: SortColumn::Position,
            },
            desc: false,
        }],
        cursor,
        limit: Some(2),
        fulltext: None,
        group_by: None,
        aggregates: Vec::new(),
        in_groups: Vec::new(),
        week_starts_sunday: false,
    };

    // One big page = ground truth order.
    let mut big = make(None);
    big.limit = Some(50);
    let big_resp = compile_and_run(&pool, big).await.unwrap();
    let all: Vec<String> = big_resp
        .rows
        .iter()
        .map(|r| r.block.id.as_str().to_string())
        .collect();
    assert_eq!(all.len(), 4, "all four linked blocks match");
    assert!(!big_resp.has_more);

    // Page through with limit 2; the keyset predicate must compose with the
    // relational EXISTS subquery without skipping or repeating rows.
    let mut collected: Vec<String> = Vec::new();
    let mut cursor: Option<String> = None;
    loop {
        let resp = compile_and_run(&pool, make(cursor.clone())).await.unwrap();
        for r in &resp.rows {
            collected.push(r.block.id.as_str().to_string());
        }
        if resp.has_more {
            cursor = resp.next_cursor.clone();
            assert!(cursor.is_some());
        } else {
            assert!(resp.next_cursor.is_none());
            break;
        }
    }
    assert_eq!(
        collected, all,
        "paged result must equal one big page under a relational filter"
    );
    let uniq: BTreeSet<&String> = collected.iter().collect();
    assert_eq!(
        uniq.len(),
        collected.len(),
        "no duplicate rows across pages"
    );
}

#[tokio::test]
async fn nested_has_parent_matching_uses_distinct_aliases() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;
    // Grandparent GP (TODO) → parent P (DONE) → child C (DONE).
    insert_block(
        &pool,
        "01GP00000000000000000GP",
        Some(SPACE),
        "content",
        Some("TODO"),
        None,
        Some(30),
    )
    .await;
    insert_child(
        &pool,
        "01PP00000000000000000PP",
        "01GP00000000000000000GP",
        Some("DONE"),
    )
    .await;
    insert_child(
        &pool,
        "01CC00000000000000000CC",
        "01PP00000000000000000PP",
        Some("DONE"),
    )
    .await;

    // has-parent-matching( has-parent-matching(state TODO) )
    //   → blocks whose GRANDparent is TODO → only C (GP is TODO).
    // This exercises the per-level `p1`/`p2` aliasing: `p2.id = p1.parent_id`.
    let f = leaf(FilterPrimitive::HasParentMatching {
        matcher: Box::new(leaf(FilterPrimitive::HasParentMatching {
            matcher: Box::new(leaf(FilterPrimitive::State {
                values: vec!["TODO".to_string()],
                is_null: false,
                exclude: false,
            })),
        })),
    });
    let resp = compile_and_run(&pool, req(f)).await.unwrap();
    let got = ids(&resp);
    assert!(
        got.contains("01CC00000000000000000CC"),
        "grandchild of TODO grandparent matches"
    );
    // P's parent GP is TODO, but P itself is the child of GP (one hop) — the
    // TWO-hop filter must NOT match P, and must NOT match GP (top-level).
    assert!(!got.contains("01PP00000000000000000PP"));
    assert!(!got.contains("01GP00000000000000000GP"));
}

#[tokio::test]
async fn has_parent_matching_depth_exceeded_is_rejected() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;

    // Build a chain of MAX_DEPTH + 2 nested has-parent-matching leaves so the
    // depth gate (which now descends into the boxed matcher) rejects it
    // BEFORE the unbounded compile recursion runs.
    let mut expr = leaf(FilterPrimitive::State {
        values: vec!["TODO".to_string()],
        is_null: false,
        exclude: false,
    });
    for _ in 0..(FilterExpr::MAX_DEPTH + 2) {
        expr = leaf(FilterPrimitive::HasParentMatching {
            matcher: Box::new(expr),
        });
    }
    let err = compile_and_run(&pool, req(expr)).await.unwrap_err();
    assert!(
        matches!(err, AppError::Validation { .. }),
        "deeply-nested has-parent-matching must be rejected by the depth gate, got {err:?}"
    );
}

/// The FLAT search path's `LastEdited` sort key must be a per-candidate
/// correlated seek on the composite `op_log(block_id, created_at)` index
/// (`idx_op_log_block_created`, migration 0095) — the SAME expression in the
/// SELECT projection, ORDER BY, and keyset WHERE — NOT the pre-aggregated
/// `LEFT JOIN (SELECT block_id, MAX(created_at) … GROUP BY block_id)` it used
/// before. That derived table MATERIALIZEs the WHOLE op_log (all ~500k rows)
/// once per statement regardless of how selective the candidate WHERE is
/// (~100ms vs ~0.3ms on a 100-block candidate set) — the same cliff #2269
/// reverted in the grouped path (`grouped_date_bucket_key_is_correlated_index_seek_2269`).
///
/// This pins the flat statement's shape against the REAL correlated expression
/// the engine now emits (see `LAST_EDITED_EXPR` in `engine.rs`): a
/// correlated `SEARCH` on the composite index, and NO `MATERIALIZE` node nor a
/// standalone full `SCAN op_log`.
#[tokio::test]
async fn flat_last_edited_sort_is_correlated_index_seek_2304() {
    let (pool, _dir) = test_pool().await;
    // Seed the base fixture (SPACE + spaces registry + B1..B4).
    seed(&pool).await;
    // Add more content blocks so the candidate set is a real multi-block set.
    for i in 5..25u32 {
        insert_block(
            &pool,
            &format!("01B{i:022}"),
            Some(SPACE),
            "content",
            Some("TODO"),
            None,
            Some(i64::from(i)),
        )
        .await;
    }

    // Deep per-block op_log history: ~40 rows per block across all blocks so
    // the per-candidate `MAX(created_at)` aggregates over a real index range
    // (not a single-row short-circuit). Chunked multi-row INSERTs stay well
    // under SQLite's ~999-bound-param cap (4 bound cols/row → 160 params/chunk).
    let block_ids: Vec<String> = (5..25u32)
        .map(|i| format!("01B{i:022}"))
        .chain(
            [
                "01B1000000000000000000000",
                "01B2000000000000000000000",
                "01B3000000000000000000000",
                "01B4000000000000000000000",
            ]
            .iter()
            .map(ToString::to_string),
        )
        .collect();
    let mut seq: i64 = 0;
    let depth = 40i64;
    let mut batch: Vec<(i64, String, i64, String)> = Vec::new(); // (seq, hash, created_at_ms, block_id)
    for bid in &block_ids {
        for d in 0..depth {
            seq += 1;
            // Spread timestamps so MAX picks a non-trivial latest row.
            batch.push((
                seq,
                format!("h{seq}"),
                1_700_000_000_000 + seq * 1000 + d,
                bid.clone(),
            ));
        }
    }
    for chunk in batch.chunks(40) {
        let mut sql = String::from(
            "INSERT INTO op_log (device_id, seq, hash, op_type, payload, created_at, block_id) VALUES ",
        );
        let placeholders: Vec<&str> = chunk
            .iter()
            .map(|_| "('dev', ?, ?, 'edit', '{}', ?, ?)")
            .collect();
        sql.push_str(&placeholders.join(", "));
        let mut q = sqlx::query(sqlx::AssertSqlSafe(sql.as_str()));
        for (s, h, ca, bid) in chunk {
            q = q.bind(s).bind(h).bind(ca).bind(bid);
        }
        q.execute(&pool).await.unwrap();
    }

    // A representative of the REAL flat-search statement the engine emits for a
    // `LastEdited DESC` sort with a selective filter: the correlated
    // last_edited expression appears in ALL THREE positions — the SELECT
    // projection, the keyset WHERE, and the ORDER BY — exactly as
    // `compile_and_run` composes it. If any position regressed to the
    // pre-aggregated derived-table join, a MATERIALIZE / full SCAN op_log node
    // would appear.
    let le = format!(
        "COALESCE({}, 0)",
        crate::filters::last_edited_ms_sql("b.id")
    );
    let sql = format!(
        "EXPLAIN QUERY PLAN \
         SELECT b.id, {le} AS __last_edited \
         FROM blocks b \
         WHERE b.space_id = '{SPACE}' AND b.deleted_at IS NULL AND b.todo_state = 'TODO' \
           AND {le} <= 9999999999999 \
         ORDER BY {le} DESC, b.id DESC \
         LIMIT 51"
    );
    let plan_rows: Vec<(i64, i64, i64, String)> = sqlx::query_as(sqlx::AssertSqlSafe(sql.as_str()))
        .fetch_all(&pool)
        .await
        .unwrap();
    let plan = plan_rows
        .iter()
        .map(|(_, _, _, d)| d.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    eprintln!("[EXPLAIN flat LastEdited]\n{plan}");
    let lower = plan.to_lowercase();

    // Correlated index SEARCH on op_log keyed by the block_id composite index
    // (case-insensitive token check — SQLite may reword SCAN/SEARCH/COVERING
    // across patch versions, but the access must be an index SEARCH on op_log
    // and the index must be one of the block_id-keyed op_log indexes).
    assert!(
        lower.contains("search op_log") && lower.contains("idx_op_log_block"),
        "flat LastEdited sort key must be a correlated op_log index SEARCH keyed on \
         block_id (idx_op_log_block*); plan was:\n{plan}"
    );
    // The derived-table form would MATERIALIZE the whole op_log aggregate...
    assert!(
        !lower.contains("materialize"),
        "flat LastEdited sort key must not materialise an op_log-wide aggregate; plan was:\n{plan}"
    );
    // ...and would show up as a standalone full SCAN of op_log (as opposed to
    // the per-candidate index SEARCH). A correlated seek never full-scans op_log.
    assert!(
        !lower.contains("scan op_log"),
        "flat LastEdited sort key must not full-SCAN op_log (correlated seek only); plan was:\n{plan}"
    );
}

/// The GROUPED path's op_log date-bucket key must stay a
/// per-candidate correlated seek on `idx_op_log_block_created` — NOT a
/// pre-aggregated `LEFT JOIN (… GROUP BY block_id)`, which SQLite MATERIALIZEs
/// over the WHOLE op_log per statement regardless of how selective the WHERE
/// is (measured ~300× slower for a filtered candidate set on a 500k-row
/// op_log). The flat path pins the same correlated shape in
/// `flat_last_edited_sort_is_correlated_index_seek_2304`; this one pins
/// the grouped statement's shape: a correlated `SEARCH` on the composite index
/// and NO `MATERIALIZE` node.
#[tokio::test]
async fn grouped_date_bucket_key_is_correlated_index_seek_2269() {
    let (pool, _dir) = test_pool().await;

    // Representative grouped count statement (the same key expression is
    // repeated in the group-page and member-preview statements).
    let plan_rows: Vec<(i64, i64, i64, String)> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "EXPLAIN QUERY PLAN SELECT COUNT(*) FROM (SELECT \
           COALESCE(strftime('%Y-%m', {} / 1000, 'unixepoch'), '') AS gkey \
         FROM blocks b WHERE b.deleted_at IS NULL GROUP BY gkey)",
        crate::filters::last_edited_ms_sql("b.id")
    )))
    .fetch_all(&pool)
    .await
    .unwrap();
    let plan = plan_rows
        .iter()
        .map(|(_, _, _, d)| d.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    assert!(
        plan.contains("SEARCH op_log USING COVERING INDEX idx_op_log_block_created"),
        "grouped date-bucket key must be a correlated covering-index seek; plan was:\n{plan}"
    );
    assert!(
        !plan.contains("MATERIALIZE"),
        "grouped date-bucket key must not materialise an op_log-wide aggregate; plan was:\n{plan}"
    );
}

/// A malformed `last-edited` range bound is rejected at the
/// advanced-query boundary (IPC and the markdown-persisted `v2:` payload);
/// letting it through would panic in the projection compiler.
#[tokio::test]
async fn malformed_last_edited_range_is_rejected_before_compile_4638() {
    let (pool, _dir) = test_pool().await;
    let request = req(leaf(FilterPrimitive::LastEdited {
        spec: crate::filters::LastEditedSpec::Range {
            start: "not-a-date".into(),
            end: "2026-03-01".into(),
        },
    }));
    match compile_and_run(&pool, request).await {
        Err(AppError::Validation { code, message }) => {
            assert_eq!(
                code,
                Some(agaric_core::error::ValidationCode::InvalidDateFilter)
            );
            assert!(message.contains("range start"), "got: {message}");
        }
        other => panic!("expected Err(Validation), got {other:?}"),
    }
}

/// The compiler compares a due or scheduled date as text and drops a creation
/// bound it cannot read, so a malformed one would change the answer in silence.
#[tokio::test]
async fn a_malformed_date_in_a_filter_is_refused() {
    use crate::filters::primitive::DatePredicate;
    let (pool, _dir) = test_pool().await;
    let typo = || "2026-13-01".to_owned();
    let on = || DatePredicate::On { date: typo() };
    for primitive in [
        FilterPrimitive::DueDate { predicate: on() },
        FilterPrimitive::Scheduled { predicate: on() },
        FilterPrimitive::Created {
            after: Some(typo()),
            before: None,
        },
        FilterPrimitive::Created {
            after: None,
            before: Some(typo()),
        },
    ] {
        let refused = compile_and_run(&pool, req(leaf(primitive.clone()))).await;
        assert!(
            matches!(refused, Err(AppError::Validation { .. })),
            "{primitive:?}: {refused:?}"
        );
    }
}

const TPL_PAGE: &str = "01TPLPAGE0000000000000000";
const TPL_CHILD: &str = "01TPLCHILD000000000000000";
const PLAIN_PAGE: &str = "01PLAINPAGE00000000000000";
const PLAIN_CHILD: &str = "01PLAINCHILD0000000000000";

/// [`seed`] plus a template page holding a placeholder block and a plain page
/// holding an ordinary block, each child carrying its page in `page_id`.
async fn seed_with_template_page(pool: &SqlitePool) {
    seed(pool).await;
    for (id, block_type, parent, page) in [
        (TPL_PAGE, "page", None, TPL_PAGE),
        (TPL_CHILD, "content", Some(TPL_PAGE), TPL_PAGE),
        (PLAIN_PAGE, "page", None, PLAIN_PAGE),
        (PLAIN_CHILD, "content", Some(PLAIN_PAGE), PLAIN_PAGE),
    ] {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, page_id, space_id, position) \
             VALUES (?, ?, ?, ?, ?, ?, 1)",
        )
        .bind(id)
        .bind(block_type)
        .bind(format!("Action items for <% page title %> {id}"))
        .bind(parent)
        .bind(page)
        .bind(SPACE)
        .execute(pool)
        .await
        .unwrap();
    }
    sqlx::query(
        "INSERT INTO block_properties (block_id, key, value_text) VALUES (?, 'template', 'true')",
    )
    .bind(TPL_PAGE)
    .execute(pool)
    .await
    .unwrap();
}

/// A template page and the placeholder blocks under it are not notes,
/// so an unfiltered query leaves them out of the rows, the count, the groups
/// and the aggregates alike, as the agenda does.
#[tokio::test]
async fn empty_query_excludes_blocks_under_template_pages_6548() {
    let (pool, _d) = test_pool().await;
    seed_with_template_page(&pool).await;
    let expected = set(&[
        "01B1000000000000000000000",
        "01B2000000000000000000000",
        "01B3000000000000000000000",
        "01B4000000000000000000000",
        TAG_RED,
        TAG_BLUE,
        PLAIN_PAGE,
        PLAIN_CHILD,
    ]);

    let mut request = req(default_filter());
    request.aggregates = vec![AggregateSpec {
        op: AggOp::Count,
        target: None,
    }];
    let resp = compile_and_run(&pool, request).await.unwrap();
    assert_eq!(
        ids(&resp),
        expected,
        "flat rows must skip the template page and its blocks"
    );
    assert_eq!(resp.total_count, Some(8), "the count must skip them too");
    assert_eq!(
        resp.aggregates.first().and_then(|a| a.count),
        Some(8),
        "the aggregate must skip them too"
    );

    let resp = compile_and_run(&pool, group_req(default_filter(), GroupKey::State))
        .await
        .unwrap();
    let members: i64 = resp.groups.iter().map(|g| g.count).sum();
    assert_eq!(members, 8, "the grouped buckets must skip them too");
}

/// A query that names the `template` property asks for templates, so it
/// still sees them: the template page itself, and its blocks through
/// `has-parent-matching`.
#[tokio::test]
async fn query_naming_the_template_property_still_lists_templates_6548() {
    use crate::filters::primitive::PropertyPredicate;
    let (pool, _d) = test_pool().await;
    seed_with_template_page(&pool).await;
    let is_template = || {
        leaf(FilterPrimitive::HasProperty {
            key: "template".to_string(),
            predicate: PropertyPredicate::Exists,
        })
    };

    let resp = compile_and_run(&pool, req(is_template())).await.unwrap();
    assert_eq!(ids(&resp), set(&[TPL_PAGE]), "the template page is listed");

    let under_template = leaf(FilterPrimitive::HasParentMatching {
        matcher: Box::new(is_template()),
    });
    let resp = compile_and_run(&pool, req(under_template)).await.unwrap();
    assert_eq!(
        ids(&resp),
        set(&[TPL_CHILD]),
        "the placeholder block is listed"
    );
}

/// The journal template is not a template page: a query leaves out its tasks and
/// nothing else of it, and one that names the property still sees them.
#[tokio::test]
async fn query_leaves_out_the_journal_templates_tasks_alone() {
    use crate::filters::primitive::PropertyPredicate;
    let (pool, _d) = test_pool().await;
    seed_with_template_page(&pool).await;
    for sql in [
        "UPDATE block_properties SET key = 'journal-template' WHERE key = 'template'",
        "INSERT INTO blocks (id, block_type, content, parent_id, page_id, space_id, todo_state) \
         SELECT 'JT_TASK', 'content', 'Water the beds', page_id, page_id, space_id, 'TODO' \
         FROM blocks WHERE id = ?1",
    ] {
        sqlx::query(sql)
            .bind(TPL_CHILD)
            .execute(&pool)
            .await
            .unwrap();
    }

    let listed = ids(&compile_and_run(&pool, req(default_filter())).await.unwrap());
    assert!(listed.contains(TPL_PAGE) && listed.contains(TPL_CHILD));
    assert!(!listed.contains("JT_TASK"));

    let under_it = leaf(FilterPrimitive::HasParentMatching {
        matcher: Box::new(leaf(FilterPrimitive::HasProperty {
            key: "journal-template".to_string(),
            predicate: PropertyPredicate::Exists,
        })),
    });
    let resp = compile_and_run(&pool, req(under_it)).await.unwrap();
    assert_eq!(ids(&resp), set(&[TPL_CHILD, "JT_TASK"]));
}

/// Only `true` makes a page a template, for either key: another value hides
/// neither the page nor its tasks (#7786).
#[tokio::test]
async fn query_lists_a_page_whose_template_property_is_not_true() {
    let (pool, _d) = test_pool().await;
    seed_with_template_page(&pool).await;
    for sql in [
        "UPDATE block_properties SET value_text = 'Daily' WHERE key = 'template'",
        "INSERT INTO block_properties (block_id, key, value_text) \
         SELECT page_id, 'journal-template', 'Daily' FROM blocks WHERE id = ?1",
        "UPDATE blocks SET todo_state = 'TODO' WHERE id = ?1",
    ] {
        sqlx::query(sql)
            .bind(TPL_CHILD)
            .execute(&pool)
            .await
            .unwrap();
    }

    let listed = ids(&compile_and_run(&pool, req(default_filter())).await.unwrap());
    assert!(listed.contains(TPL_PAGE) && listed.contains(TPL_CHILD));
}

/// "not a template", negated, as `NotExists` or as `Ne`, asks to leave
/// templates out, so it keeps the guard and the placeholder block stays out.
#[tokio::test]
async fn query_negating_the_template_property_still_excludes_templates_6548() {
    use crate::filters::primitive::{PropertyPredicate, PropertyValue};
    let (pool, _d) = test_pool().await;
    seed_with_template_page(&pool).await;
    let template = |predicate| {
        leaf(FilterPrimitive::HasProperty {
            key: "template".to_string(),
            predicate,
        })
    };
    let expected = set(&[
        "01B1000000000000000000000",
        "01B2000000000000000000000",
        "01B3000000000000000000000",
        "01B4000000000000000000000",
        TAG_RED,
        TAG_BLUE,
        PLAIN_PAGE,
        PLAIN_CHILD,
    ]);

    for (label, filter) in [
        (
            "NOT has-property template",
            FilterExpr::Not {
                child: Box::new(template(PropertyPredicate::Exists)),
            },
        ),
        ("template NotExists", template(PropertyPredicate::NotExists)),
        (
            "template Ne true",
            template(PropertyPredicate::Ne {
                value: PropertyValue::Text {
                    value: "true".to_string(),
                },
            }),
        ),
    ] {
        let resp = compile_and_run(&pool, req(filter)).await.unwrap();
        assert_eq!(ids(&resp), expected, "{label} leaves the placeholder out");
    }
}

// ── #6741: a property that holds a list ─────────────────────────────────

const B1: &str = "01B1000000000000000000000";
const B2: &str = "01B2000000000000000000000";
const B3: &str = "01B3000000000000000000000";
const B4: &str = "01B4000000000000000000000";

/// Set a list property: the JSON array text `value_list` holds.
async fn set_property_list(pool: &SqlitePool, block_id: &str, key: &str, json: &str) {
    sqlx::query("INSERT INTO block_properties (block_id, key, value_list) VALUES (?, ?, ?)")
        .bind(block_id)
        .bind(key)
        .bind(json)
        .execute(pool)
        .await
        .unwrap();
}

/// B1 `authors = [Ann, Bob]`, B2 `[Cy]`, B3 the scalar `Ann`, B4 none; B1
/// `points = [3, 7.5]` (3 an integer item), B2 `[10.0]` (a real item); B1
/// `when` holds two dates, B2 `related` one ref.
async fn seed_lists(pool: &SqlitePool) {
    seed(pool).await;
    set_property_list(pool, B1, "authors", r#"["Ann","Bob"]"#).await;
    set_property_list(pool, B2, "authors", r#"["Cy"]"#).await;
    set_property(pool, B3, "authors", "Ann").await;
    set_property_list(pool, B1, "points", "[3,7.5]").await;
    set_property_list(pool, B2, "points", "[10.0]").await;
    set_property_list(pool, B1, "when", r#"["2026-01-01","2026-05-01"]"#).await;
    set_property_list(pool, B2, "related", &format!(r#"["{TAG_RED}"]"#)).await;
}

/// A comparison holds for a list when it holds for one of its items,
/// and `Ne` when none is equal. A text, ref or date value compares the string
/// items, a number the number items, so neither kind reaches the other.
#[tokio::test]
async fn has_property_compares_each_list_item_6741() {
    use crate::filters::primitive::{PropertyPredicate as P, PropertyValue as V};
    let (pool, _d) = test_pool().await;
    seed_lists(&pool).await;
    let text = |s: &str| V::Text {
        value: s.to_string(),
    };
    let num = |n: f64| V::Num { value: n };
    let cases: Vec<(&str, &str, P, Vec<&str>)> = vec![
        ("eq", "authors", P::Eq { value: text("Ann") }, vec![B1, B3]),
        (
            "ne",
            "authors",
            P::Ne { value: text("Ann") },
            vec![B2, B4, TAG_RED, TAG_BLUE],
        ),
        ("lt", "authors", P::Lt { value: text("B") }, vec![B1, B3]),
        ("gt", "authors", P::Gt { value: text("Bz") }, vec![B2]),
        (
            "lte",
            "authors",
            P::Lte { value: text("Bob") },
            vec![B1, B3],
        ),
        (
            "gte",
            "authors",
            P::Gte { value: text("Bob") },
            vec![B1, B2],
        ),
        (
            "contains",
            "authors",
            P::Contains { value: text("o") },
            vec![B1],
        ),
        (
            "starts",
            "authors",
            P::StartsWith { value: text("C") },
            vec![B2],
        ),
        ("exists", "authors", P::Exists, vec![B1, B2, B3]),
        (
            "not exists",
            "authors",
            P::NotExists,
            vec![B4, TAG_RED, TAG_BLUE],
        ),
        ("num eq", "points", P::Eq { value: num(3.0) }, vec![B1]),
        (
            "num eq real",
            "points",
            P::Eq { value: num(10.0) },
            vec![B2],
        ),
        ("num gt", "points", P::Gt { value: num(5.0) }, vec![B1, B2]),
        ("num lte", "points", P::Lte { value: num(3.0) }, vec![B1]),
        (
            "num ne",
            "points",
            P::Ne { value: num(3.0) },
            vec![B2, B3, B4, TAG_RED, TAG_BLUE],
        ),
        (
            "num contains",
            "points",
            P::Contains { value: num(3.0) },
            vec![],
        ),
        (
            "text over numbers",
            "points",
            P::Eq { value: text("3") },
            vec![],
        ),
        (
            "text bound over numbers",
            "points",
            P::Lt { value: text("z") },
            vec![],
        ),
        (
            "number bound over texts",
            "authors",
            P::Gt { value: num(0.0) },
            vec![],
        ),
        (
            "date gte",
            "when",
            P::Gte {
                value: V::Date {
                    value: "2026-04-01".to_string(),
                },
            },
            vec![B1],
        ),
        (
            "ref eq",
            "related",
            P::Eq {
                value: V::Ref {
                    value: TAG_RED.to_string(),
                },
            },
            vec![B2],
        ),
        // One item in the range; 3 and 7.5 lie on either side of 4 to 6.
        (
            "num between",
            "points",
            P::Between {
                from: num(3.0),
                to: num(7.0),
            },
            vec![B1],
        ),
        (
            "num between its items",
            "points",
            P::Between {
                from: num(4.0),
                to: num(6.0),
            },
            vec![],
        ),
        (
            "between, a scalar too",
            "authors",
            P::Between {
                from: text("Ann"),
                to: text("Ann"),
            },
            vec![B1, B3],
        ),
        (
            "between two kinds",
            "points",
            P::Between {
                from: num(0.0),
                to: text("z"),
            },
            vec![],
        ),
    ];
    for (label, key, predicate, expected) in cases {
        let filter = leaf(FilterPrimitive::HasProperty {
            key: key.to_string(),
            predicate,
        });
        let resp = compile_and_run(&pool, req(filter)).await.unwrap();
        assert_eq!(ids(&resp), set(&expected), "{label}");
    }
}

/// Grouped by a list key, a block sits in the group of each of its
/// items, as a block with two tags sits in both tag groups; a number item
/// labels as a number value does (`3`, not `3.0`), and an item a list repeats
/// puts its block in that group once. The global aggregate reads no group
/// join, so it counts the block once.
#[tokio::test]
async fn group_by_list_property_puts_a_block_in_each_item_group_6741() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;
    set_property_list(&pool, B1, "authors", r#"["Ann","Bob"]"#).await;
    set_property_list(&pool, B2, "authors", r#"["Ann","Ann"]"#).await;
    set_property(&pool, B3, "authors", "Bob").await;
    set_property_list(&pool, B4, "authors", "[3.0]").await;

    let mut request = group_req(
        default_filter(),
        GroupKey::Property {
            key: "authors".to_string(),
        },
    );
    request.aggregates = vec![AggregateSpec {
        op: AggOp::Count,
        target: None,
    }];
    let resp = compile_and_run(&pool, request).await.unwrap();

    let counts = group_counts(&resp);
    let expected: std::collections::BTreeMap<String, i64> =
        [("Ann", 2), ("Bob", 2), ("3", 1), ("", 2)]
            .into_iter()
            .map(|(k, n)| (k.to_string(), n))
            .collect();
    assert_eq!(counts, expected);
    assert_eq!(resp.total_count, Some(4), "four buckets");
    let members = |key: &str| -> BTreeSet<String> {
        find_group(&resp, key)
            .members
            .iter()
            .map(|m| m.block.id.as_str().to_string())
            .collect()
    };
    assert_eq!(members("Ann"), set(&[B1, B2]));
    assert_eq!(members("Bob"), set(&[B1, B3]));
    assert_eq!(members("3"), set(&[B4]));
    // B1..B4 and the two tag blocks: six, though B1 sits in two groups.
    assert_eq!(agg_at(&resp, 0).count, Some(6));
}

/// A filter on a key the space declares `datetime` compares stored
/// instants: an operand with an offset is the instant it names, whatever the
/// device's zone, and the same operand on an undeclared key stays text.
#[tokio::test]
async fn a_datetime_keys_operand_is_read_before_the_filter_compiles_6758() {
    use crate::filters::primitive::{PropertyPredicate, PropertyValue};
    let (pool, _d) = test_pool().await;
    seed(&pool).await;
    sqlx::query(
        "INSERT INTO property_definitions (space_id, key, value_type, created_at) \
         VALUES (?, 'starts', 'datetime', '2026-01-01T00:00:00.000Z')",
    )
    .bind(SPACE)
    .execute(&pool)
    .await
    .unwrap();
    set_property_date(
        &pool,
        "01B1000000000000000000000",
        "starts",
        "2026-11-14T08:30Z",
    )
    .await;
    set_property_date(
        &pool,
        "01B2000000000000000000000",
        "starts",
        "2026-11-14T08:31Z",
    )
    .await;
    set_property(
        &pool,
        "01B3000000000000000000000",
        "note",
        "2026-11-14T09:30+01:00",
    )
    .await;
    let on = |key: &str, predicate: fn(PropertyValue) -> PropertyPredicate| {
        req(leaf(FilterPrimitive::HasProperty {
            key: key.to_owned(),
            predicate: predicate(PropertyValue::Text {
                value: "2026-11-14T09:30+01:00".to_owned(),
            }),
        }))
    };
    let eq = |value| PropertyPredicate::Eq { value };
    let gt = |value| PropertyPredicate::Gt { value };

    let resp = compile_and_run(&pool, on("starts", eq)).await.unwrap();
    assert_eq!(ids(&resp), set(&["01B1000000000000000000000"]));
    let resp = compile_and_run(&pool, on("starts", gt)).await.unwrap();
    assert_eq!(ids(&resp), set(&["01B2000000000000000000000"]));
    let resp = compile_and_run(&pool, on("note", eq)).await.unwrap();
    assert_eq!(ids(&resp), set(&["01B3000000000000000000000"]));
}

/// A page-name filter reads its pattern as search does, whatever case it was
/// typed in: the builder and an agent send it as typed.
#[tokio::test]
async fn a_page_name_pattern_is_read_as_typed() {
    let (pool, _d) = test_pool().await;
    seed_with_template_page(&pool).await;
    sqlx::query(
        "INSERT INTO pages_cache (page_id, title, updated_at) VALUES (?, 'Projects/Garden', 0)",
    )
    .bind(PLAIN_PAGE)
    .execute(&pool)
    .await
    .unwrap();
    let on_the_page = set(&[PLAIN_PAGE, PLAIN_CHILD]);

    for (pattern, expected) in [
        ("Projects/*", &on_the_page),
        ("Garden", &on_the_page),
        ("nowhere, Garden", &on_the_page),
        ("{Work,Projects}/*", &on_the_page),
        ("*projects/g*", &on_the_page),
        ("Projects", &on_the_page),
        ("Projects?", &set(&[])),
    ] {
        let named = leaf(FilterPrimitive::PathGlob {
            pattern: pattern.to_owned(),
            exclude: false,
        });
        let resp = compile_and_run(&pool, req(named.clone())).await.unwrap();
        assert_eq!(ids(&resp), *expected, "{pattern}");

        let on_a_page_named = leaf(FilterPrimitive::HasParentMatching {
            matcher: Box::new(named),
        });
        let resp = compile_and_run(&pool, req(on_a_page_named)).await.unwrap();
        let below: BTreeSet<String> = expected
            .iter()
            .filter(|id| *id != PLAIN_PAGE)
            .cloned()
            .collect();
        assert_eq!(ids(&resp), below, "under a page named {pattern}");
    }

    let unbalanced = leaf(FilterPrimitive::PathGlob {
        pattern: "[a".to_owned(),
        exclude: false,
    });
    let err = compile_and_run(&pool, req(unbalanced)).await.unwrap_err();
    assert_eq!(
        err.validation_code(),
        Some(agaric_core::error::ValidationCode::InvalidGlob)
    );
}

/// Leaving out the pages of a name keeps what is on no page at all, as
/// `not-state` keeps a block with no state.
#[tokio::test]
async fn leaving_out_a_page_name_keeps_blocks_on_no_page() {
    let (pool, _d) = test_pool().await;
    seed_with_template_page(&pool).await;
    sqlx::query("INSERT INTO pages_cache (page_id, title, updated_at) VALUES (?, 'Archive', 0)")
        .bind(PLAIN_PAGE)
        .execute(&pool)
        .await
        .unwrap();
    let everywhere_else = set(&[B1, B2, B3, B4, TAG_RED, TAG_BLUE]);

    for pattern in ["archive", "old, Archive"] {
        let resp = compile_and_run(
            &pool,
            req(leaf(FilterPrimitive::PathGlob {
                pattern: pattern.to_owned(),
                exclude: true,
            })),
        )
        .await
        .unwrap();
        assert_eq!(ids(&resp), everywhere_else, "{pattern}");
    }
}

/// `true` and `false` find a checkbox as well as the text, and a day the same
/// day held as text.
#[tokio::test]
async fn a_property_equals_a_checkbox_and_a_day_held_as_text() {
    use crate::filters::primitive::{PropertyPredicate, PropertyValue};
    let (pool, _d) = test_pool().await;
    seed(&pool).await;
    let ids_of = ["01B1", "01B2", "01B3", "01B4"].map(|id| format!("{id}{}", "0".repeat(21)));
    set_property_bool(&pool, &ids_of[0], "done", true).await;
    set_property_bool(&pool, &ids_of[1], "done", false).await;
    for (id, value) in [(&ids_of[2], "true"), (&ids_of[3], "2026-03-01")] {
        sqlx::query(
            "INSERT INTO block_properties (block_id, key, value_text) VALUES (?, 'done', ?)",
        )
        .bind(id)
        .bind(value)
        .execute(&pool)
        .await
        .unwrap();
    }
    let run = async |value: PropertyValue| {
        let request = req(leaf(FilterPrimitive::HasProperty {
            key: "done".to_owned(),
            predicate: PropertyPredicate::Eq { value },
        }));
        ids(&compile_and_run(&pool, request).await.unwrap())
    };
    let text = |value: &str| PropertyValue::Text {
        value: value.to_owned(),
    };
    assert_eq!(run(text("true")).await, set(&[&ids_of[0], &ids_of[2]]));
    assert_eq!(run(text("false")).await, set(&[&ids_of[1]]));
    let day = PropertyValue::Date {
        value: "2026-03-01".to_owned(),
    };
    assert_eq!(run(day).await, set(&[&ids_of[3]]));
}

/// A range holds for one value the property has: the scalar, one item of the
/// list, or the `blocks` column of a key kept there. A list with an item on
/// each side of the range has none in it.
#[tokio::test]
async fn a_property_range_holds_for_one_value() {
    use crate::filters::primitive::{PropertyPredicate, PropertyValue};
    let (pool, _d) = test_pool().await;
    seed(&pool).await;
    let ids_of = ["01B1", "01B2", "01B3", "01B4"].map(|id| format!("{id}{}", "0".repeat(21)));
    for (id, column, value) in [
        (&ids_of[0], "value_num", "3"),
        (&ids_of[1], "value_num", "5"),
        (&ids_of[2], "value_list", "[0, 9]"),
        (&ids_of[3], "value_list", "[0, 4]"),
    ] {
        let value_sql = if column == "value_num" {
            "CAST(? AS REAL)"
        } else {
            "?"
        };
        // dynamic-sql: the column under test, from the literals above
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "INSERT INTO block_properties (block_id, key, {column}) \
             VALUES (?, 'stars', {value_sql})"
        )))
        .bind(id)
        .bind(value)
        .execute(&pool)
        .await
        .unwrap();
    }
    sqlx::query("UPDATE blocks SET due_date = '2026-03-01' WHERE id = ?")
        .bind(&ids_of[0])
        .execute(&pool)
        .await
        .unwrap();

    let num = |value: f64| PropertyValue::Num { value };
    let date = |value: &str| PropertyValue::Date {
        value: value.to_owned(),
    };
    let between = |key: &str, from: PropertyValue, to: PropertyValue| {
        req(leaf(FilterPrimitive::HasProperty {
            key: key.to_owned(),
            predicate: PropertyPredicate::Between { from, to },
        }))
    };
    let run = async |request| ids(&compile_and_run(&pool, request).await.unwrap());

    assert_eq!(
        run(between("stars", num(3.0), num(5.0))).await,
        set(&[&ids_of[0], &ids_of[1], &ids_of[3]])
    );
    assert_eq!(
        run(between("stars", num(3.5), num(4.5))).await,
        set(&[&ids_of[3]])
    );
    assert_eq!(
        run(between("due_date", date("2026-03-01"), date("2026-03-01"))).await,
        set(&[&ids_of[0]])
    );
    assert_eq!(
        run(between("due_date", date("2026-03-02"), date("2026-03-02"))).await,
        set(&[])
    );
    assert_eq!(
        run(between("stars", num(0.0), date("2026-12-31"))).await,
        set(&[])
    );
}

/// A group shows its first ten groups and says how many it has.
#[tokio::test]
async fn a_group_shows_ten_of_its_groups() {
    let (pool, _d) = test_pool().await;
    seed(&pool).await;
    for i in 0..12 {
        let id = format!("01G{i:023}");
        insert_block(&pool, &id, Some(SPACE), "content", Some("WAIT"), None, None).await;
        set_property(&pool, &id, "kind", &format!("k{i:02}")).await;
    }
    let mut request = req(leaf(FilterPrimitive::State {
        values: vec!["WAIT".into()],
        is_null: false,
        exclude: false,
    }));
    request.group_by = Some(super::GroupSpec {
        key: super::GroupKey::State,
        inner: Some(super::GroupKey::Property { key: "kind".into() }),
        sort: None,
    });
    let found = compile_and_run(&pool, request).await.unwrap();
    assert_eq!(found.groups.len(), 1);
    assert_eq!(found.groups[0].group_count, Some(12));
    let shown: Vec<&str> = found.groups[0]
        .groups
        .iter()
        .map(|g| g.key.as_str())
        .collect();
    let first_ten: Vec<String> = (0..10).map(|i| format!("k{i:02}")).collect();
    assert_eq!(shown, first_ten);
}

/// A group cursor from before groups had a sort has no place in the new order.
#[tokio::test]
async fn a_group_cursor_of_the_older_shape_is_refused() {
    use base64::Engine as _;
    let (pool, _d) = test_pool().await;
    seed(&pool).await;
    let old = r#"{"version":1,"count":3,"key":"TODO"}"#;
    let mut request = req(leaf(FilterPrimitive::BlockType {
        values: vec!["content".into()],
        exclude: false,
    }));
    request.group_by = Some(super::GroupSpec {
        key: super::GroupKey::State,
        inner: None,
        sort: None,
    });
    request.cursor = Some(base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(old));
    let refused = compile_and_run(&pool, request).await;
    assert!(
        matches!(refused, Err(AppError::Validation { ref message, .. }) if message.contains("version 1")),
        "got: {refused:?}"
    );
}

/// A block left live on a trashed page is on no page that passes a filter.
#[tokio::test]
async fn a_trashed_page_passes_no_filter() {
    use crate::filters::Relation;
    let (pool, _d) = test_pool().await;
    seed_with_template_page(&pool).await;
    let request = || {
        req(leaf(FilterPrimitive::Related {
            by: Relation::Page,
            matcher: Box::new(leaf(FilterPrimitive::BlockType {
                values: vec!["page".into()],
                exclude: false,
            })),
        }))
    };
    let found = ids(&compile_and_run(&pool, request()).await.unwrap());
    assert_eq!(found, set(&[PLAIN_PAGE, PLAIN_CHILD]));
    sqlx::query("UPDATE blocks SET deleted_at = 1 WHERE id = ?")
        .bind(PLAIN_PAGE)
        .execute(&pool)
        .await
        .unwrap();
    let found = ids(&compile_and_run(&pool, request()).await.unwrap());
    assert_eq!(found, set(&[]));
}

/// The rows of a group are as many as its count and begin with its preview,
/// whatever it is grouped by, under a filter that binds values and a text.
#[tokio::test]
async fn the_rows_of_a_group_are_all_of_it() {
    use super::InGroup;
    let (pool, _d) = test_pool().await;
    seed(&pool).await;
    for i in 0..12 {
        let id = format!("01G{i:023}");
        insert_block(&pool, &id, Some(SPACE), "content", Some("WAIT"), None, None).await;
        set_property(&pool, &id, "kind", if i % 4 == 0 { "odd" } else { "even" }).await;
        set_property(&pool, &id, "seen", "yes").await;
    }
    for i in [1, 2, 5] {
        let id = format!("01G{i:023}");
        sqlx::query("INSERT INTO block_tags (block_id, tag_id) VALUES (?1, ?2), (?1, ?3)")
            .bind(&id)
            .bind(TAG_RED)
            .bind(TAG_BLUE)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("UPDATE blocks SET priority = '2', due_date = '2026-03-02' WHERE id = ?")
            .bind(&id)
            .execute(&pool)
            .await
            .unwrap();
    }
    let kind = || GroupKey::Property { key: "kind".into() };
    let bucket = |source, unit| GroupKey::DateBucket { source, unit };
    let filter = || {
        leaf(FilterPrimitive::HasProperty {
            key: "seen".into(),
            predicate: crate::filters::primitive::PropertyPredicate::Exists,
        })
    };
    let keys = [
        (GroupKey::Tag, None),
        (GroupKey::Page, None),
        (GroupKey::State, None),
        (GroupKey::BlockType, None),
        (GroupKey::Priority, None),
        (kind(), None),
        (bucket(DateField::Due, DateBucketUnit::Week), None),
        (bucket(DateField::Created, DateBucketUnit::Month), None),
        (kind(), Some(GroupKey::Tag)),
        (GroupKey::Priority, Some(kind())),
    ];
    let by = |source, desc| SortKey { source, desc };
    let sorts = [
        vec![],
        vec![by(
            SortSource::Column {
                name: SortColumn::Created,
            },
            false,
        )],
        vec![
            by(SortSource::Property { key: "kind".into() }, true),
            by(
                SortSource::Column {
                    name: SortColumn::TaskState,
                },
                false,
            ),
            by(
                SortSource::Column {
                    name: SortColumn::Title,
                },
                false,
            ),
            by(
                SortSource::Column {
                    name: SortColumn::Priority,
                },
                false,
            ),
        ],
    ];
    for ((by, inner), sorted) in keys
        .into_iter()
        .flat_map(|key| sorts.iter().map(move |sorted| (key.clone(), sorted)))
    {
        let mut request = group_req(filter(), by.clone());
        request.group_by.as_mut().unwrap().inner.clone_from(&inner);
        request.sort.clone_from(sorted);
        let outer = compile_and_run(&pool, request).await.unwrap();
        assert!(!outer.groups.is_empty(), "{by:?} › {sorted:?} has groups");
        for group in &outer.groups {
            let at = |by: &GroupKey, key: &str| InGroup {
                by: by.clone(),
                key: key.to_owned(),
            };
            let own = [at(&by, &group.key)];
            let nested = group.groups.iter().map(|g| {
                let path = own.iter().cloned();
                (
                    g,
                    path.chain([at(inner.as_ref().unwrap(), &g.key)]).collect(),
                )
            });
            for (group, path) in [(group, own.to_vec())].into_iter().chain(nested) {
                let mut rows = req(filter());
                rows.in_groups = path;
                rows.sort.clone_from(sorted);
                let rows = compile_and_run(&pool, rows).await.unwrap();
                let where_ = format!("{by:?} › {inner:?} by {sorted:?}: {}", group.key);
                assert_eq!(rows.total_count, Some(group.count), "{where_}");
                let ids: Vec<_> = rows.rows.iter().map(|r| r.block.id.as_str()).collect();
                let preview: Vec<_> = group.members.iter().map(|r| r.block.id.as_str()).collect();
                assert_eq!(ids[..preview.len()], preview, "{where_}");
            }
        }
    }
}
