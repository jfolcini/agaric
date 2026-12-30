//! How long a filter takes over 100K blocks: 1,000 pages of 100, each page
//! holding typed properties, links and tasks. It prints and budgets nothing.
//!
//! `cargo nextest run -p agaric-store --run-ignored=only -E 'test(query::scale_tests)' --no-capture`

use std::time::Instant;

use sqlx::SqlitePool;

use super::{AdvancedQueryRequest, compile_and_run};
use crate::filters::FilterExpr;
use crate::filters::primitive::{FilterPrimitive, PropertyPredicate, PropertyValue, Relation};
use crate::test_support::test_pool;

const SPACE: &str = "01SPACE00000000000000000A";

/// Block 0 of every hundred is a page; the rest are its outline, three to a
/// parent. Every tenth
/// block has a number and a page as properties, every fifth links to a page. A
/// quarter of the pages are French, and every block has a place.
async fn seed(pool: &SqlitePool) {
    for sql in [
        "INSERT INTO blocks (id, block_type, page_id) \
         VALUES ('01SPACE00000000000000000A', 'page', '01SPACE00000000000000000A')",
        "INSERT INTO spaces (id) VALUES ('01SPACE00000000000000000A')",
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 99999) \
         INSERT INTO blocks (id, block_type, content, parent_id, page_id, space_id, position, \
                             todo_state, due_date) \
         SELECT printf('01B%023d', i), iif(i % 100 = 0, 'page', 'content'), 'block ' || i, \
                iif(i % 100 = 0, NULL, printf('01B%023d', i - i % 100 + (i % 100 - 1) / 3)), \
                printf('01B%023d', i - i % 100), '01SPACE00000000000000000A', i % 100 + 1, \
                CASE WHEN i % 100 = 0 THEN NULL WHEN i % 7 = 0 THEN 'TODO' \
                     WHEN i % 7 = 1 THEN 'DONE' END, \
                iif(i % 14 = 7, date('2026-01-01', '+' || (i % 365) || ' days'), NULL) \
         FROM n",
        "INSERT INTO pages_cache (page_id, title, updated_at) \
         SELECT id, content, 0 FROM blocks WHERE block_type = 'page' AND space_id IS NOT NULL",
        "INSERT INTO block_properties (block_id, key, value_num) \
         SELECT id, 'rating', CAST(rowid % 6 AS REAL) FROM blocks \
         WHERE space_id IS NOT NULL AND rowid % 10 = 3",
        "INSERT INTO block_properties (block_id, key, value_ref) \
         SELECT id, 'author', printf('01B%023d', (rowid / 10 * 7 % 1000) * 100) FROM blocks \
         WHERE space_id IS NOT NULL AND rowid % 10 = 3",
        "INSERT INTO block_links (source_id, target_id) \
         SELECT id, printf('01B%023d', (rowid / 5 * 13 % 1000) * 100) FROM blocks \
         WHERE space_id IS NOT NULL AND rowid % 5 = 1",
        "INSERT INTO block_properties (block_id, key, value_text) \
         SELECT id, 'country', iif(rowid % 400 < 100, 'France', 'Peru') FROM blocks \
         WHERE space_id IS NOT NULL AND block_type = 'page'",
        "INSERT INTO block_properties (block_id, key, value_text) \
         SELECT id, 'place', CASE rowid % 4 WHEN 0 THEN 'École du Nord' WHEN 1 THEN 'école du Nord' \
                                            WHEN 2 THEN 'Paris, rive gauche' ELSE 'Zoë, Köln' END \
         FROM blocks WHERE space_id IS NOT NULL",
        "ANALYZE",
    ] {
        // dynamic-sql: the literals above; `ANALYZE` has no checked form
        sqlx::query(sql).execute(pool).await.unwrap();
    }
}

fn leaf(primitive: FilterPrimitive) -> FilterExpr {
    FilterExpr::leaf(primitive)
}

fn property(key: &str, predicate: PropertyPredicate) -> FilterExpr {
    leaf(FilterPrimitive::HasProperty {
        key: key.to_owned(),
        predicate,
    })
}

fn related(by: Relation, matcher: FilterExpr) -> FilterExpr {
    leaf(FilterPrimitive::Related {
        by,
        matcher: Box::new(matcher),
    })
}

fn french() -> FilterExpr {
    property(
        "country",
        PropertyPredicate::Eq {
            value: PropertyValue::Text {
                value: "France".into(),
            },
        },
    )
}

#[ignore = "seeds 100K blocks and measures"]
#[tokio::test]
async fn filters_over_100k_blocks() {
    let (pool, _dir) = test_pool().await;
    seed(&pool).await;
    let page = || format!("01B{:023}", 50_000);
    let num = |value| PropertyValue::Num { value };
    let text = |value: &str| PropertyValue::Text {
        value: value.to_owned(),
    };
    let state = |state: &str| {
        leaf(FilterPrimitive::State {
            values: vec![state.to_owned()],
            is_null: false,
            exclude: false,
        })
    };

    for (text, filter) in [
        ("state:TODO", state("TODO")),
        (
            "prop:rating>=4",
            property("rating", PropertyPredicate::Gte { value: num(4.0) }),
        ),
        (
            "prop:rating=2..4",
            property(
                "rating",
                PropertyPredicate::Between {
                    from: num(2.0),
                    to: num(4.0),
                },
            ),
        ),
        (
            "prop:author=[[page]]",
            property(
                "author",
                PropertyPredicate::Eq {
                    value: PropertyValue::Ref { value: page() },
                },
            ),
        ),
        (
            "prop:done=true",
            property(
                "done",
                PropertyPredicate::Eq {
                    value: PropertyValue::Text {
                        value: "true".into(),
                    },
                },
            ),
        ),
        (
            "prop:place=\"PARIS, RIVE GAUCHE\"",
            property(
                "place",
                PropertyPredicate::Eq {
                    value: text("PARIS, RIVE GAUCHE"),
                },
            ),
        ),
        (
            "prop:place=\"ÉCOLE DU NORD\"",
            property(
                "place",
                PropertyPredicate::Eq {
                    value: text("ÉCOLE DU NORD"),
                },
            ),
        ),
        (
            "prop:place~=RIVE",
            property(
                "place",
                PropertyPredicate::Contains {
                    value: text("RIVE"),
                },
            ),
        ),
        (
            "prop:place~=École",
            property(
                "place",
                PropertyPredicate::Contains {
                    value: text("École"),
                },
            ),
        ),
        (
            "links-to:[[page]]",
            leaf(FilterPrimitive::LinksTo { target: page() }),
        ),
        (
            "linked-from:[[page]]",
            leaf(FilterPrimitive::LinkedFrom { source: page() }),
        ),
        (
            "NOT (state:TODO OR prop:rating>=4)",
            FilterExpr::Not {
                child: Box::new(FilterExpr::Or {
                    children: vec![
                        state("TODO"),
                        property("rating", PropertyPredicate::Gte { value: num(4.0) }),
                    ],
                }),
            },
        ),
        (
            "on-page:(prop:country=France)",
            related(Relation::Page, french()),
        ),
        (
            "NOT on-page:(prop:country=France)",
            FilterExpr::Not {
                child: Box::new(related(Relation::Page, french())),
            },
        ),
        (
            "links-to:(prop:country=France)",
            related(Relation::LinksTo, french()),
        ),
        (
            "linked-from:(prop:country=France)",
            related(Relation::LinkedFrom, french()),
        ),
        (
            "prop:author:(prop:country=France)",
            related(
                Relation::Property {
                    key: "author".into(),
                },
                french(),
            ),
        ),
        (
            "below:(state:TODO)",
            related(Relation::Below, state("TODO")),
        ),
        (
            "NOT below:(state:TODO)",
            FilterExpr::Not {
                child: Box::new(related(Relation::Below, state("TODO"))),
            },
        ),
    ] {
        let request = serde_json::json!({ "filter": filter, "spaceId": SPACE, "limit": 50 });
        measure(&pool, text, request).await;
    }
    for (text, group_by) in [
        (
            "group by page",
            serde_json::json!({ "key": { "type": "Page" } }),
        ),
        (
            "group by page, by number of blocks",
            serde_json::json!({ "key": { "type": "Page" }, "sort": { "desc": false } }),
        ),
        (
            "group by page, by average rating",
            serde_json::json!({ "key": { "type": "Page" }, "sort": { "aggregate": 0, "desc": true } }),
        ),
        (
            "group by page, then state",
            serde_json::json!({ "key": { "type": "Page" }, "inner": { "type": "State" } }),
        ),
    ] {
        let request = serde_json::json!({
            "spaceId": SPACE, "limit": 50, "groupBy": group_by,
            "aggregates": [{ "op": "avg", "target": { "type": "Property", "key": "rating" } }],
        });
        measure(&pool, text, request).await;
    }
}

async fn measure(pool: &SqlitePool, text: &str, request: serde_json::Value) {
    let request = || serde_json::from_value::<AdvancedQueryRequest>(request.clone()).unwrap();
    let found = compile_and_run(pool, request()).await.unwrap().total_count;
    let mut ms = Vec::new();
    for _ in 0..7 {
        let start = Instant::now();
        compile_and_run(pool, request()).await.unwrap();
        ms.push(start.elapsed().as_secs_f64() * 1e3);
    }
    ms.sort_by(f64::total_cmp);
    println!(
        "{text} @ 100K = median {:.1} ms [{:.1} – {:.1}] n={} rows={found:?}",
        ms[3],
        ms[0],
        ms[6],
        ms.len()
    );
}
