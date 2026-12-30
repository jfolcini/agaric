//! Sorting by any property: the order each type sorts in, missing values last
//! both ways, and a keyset that neither drops nor repeats a row on a tie.

use super::*;
use sqlx::SqlitePool;

const SPACE: &str = "01SPACE00000000000000000A";

/// A block of [`SPACE`] with the id `01ROW…{n}`, its text its own number.
fn row_id(n: usize) -> String {
    format!("01R0W{n:021}")
}

async fn exec(pool: &SqlitePool, sql: &str, binds: &[&str]) {
    let mut q = sqlx::query(sqlx::AssertSqlSafe(sql));
    for b in binds {
        q = q.bind(*b);
    }
    q.execute(pool).await.unwrap();
}

async fn space_of(rows: usize) -> (SqlitePool, tempfile::TempDir) {
    let (pool, dir) = crate::test_support::test_pool().await;
    exec(
        &pool,
        "INSERT INTO blocks (id, block_type, page_id) VALUES (?1, 'page', ?1)",
        &[SPACE],
    )
    .await;
    exec(&pool, "INSERT INTO spaces (id) VALUES (?)", &[SPACE]).await;
    for n in 0..rows {
        exec(
            &pool,
            "INSERT INTO blocks (id, block_type, content, space_id) VALUES (?, 'content', ?, ?)",
            &[&row_id(n), &format!("row {n}"), SPACE],
        )
        .await;
    }
    (pool, dir)
}

async fn declare(pool: &SqlitePool, key: &str, value_type: &str, options: Option<&str>) {
    sqlx::query(
        "INSERT INTO property_definitions (space_id, key, value_type, options, created_at) \
         VALUES (?, ?, ?, ?, '2026-01-01T00:00:00Z')",
    )
    .bind(SPACE)
    .bind(key)
    .bind(value_type)
    .bind(options)
    .execute(pool)
    .await
    .unwrap();
}

/// Row `n`'s `key`, as SQL literals: `("value_num", "3.5")`.
async fn set(pool: &SqlitePool, n: usize, key: &str, column: &str, literal: &str) {
    exec(
        pool,
        &format!("INSERT INTO block_properties (block_id, key, {column}) VALUES (?, ?, {literal})"),
        &[&row_id(n), key],
    )
    .await;
}

fn by(source: SortSource, desc: bool) -> SortKey {
    SortKey { source, desc }
}

fn property(key: &str) -> SortSource {
    SortSource::Property {
        key: key.to_string(),
    }
}

fn column(name: SortColumn) -> SortSource {
    SortSource::Column { name }
}

/// The whole answer in order, by row number, read `limit` rows at a time. The
/// pages' ids outside [`row_id`] (a referenced page) are left out by the filter.
async fn paged(pool: &SqlitePool, sort: &[SortKey], limit: i64) -> Vec<usize> {
    let mut cursor = None;
    let mut order = Vec::new();
    loop {
        let page = compile_and_run(
            pool,
            AdvancedQueryRequest {
                space_id: SPACE.to_string(),
                filter: FilterExpr::Leaf {
                    primitive: crate::filters::FilterPrimitive::BlockType {
                        values: vec!["content".to_string()],
                        exclude: false,
                    },
                },
                sort: sort.to_vec(),
                cursor,
                limit: Some(limit),
                fulltext: None,
                group_by: None,
                aggregates: Vec::new(),
                in_groups: Vec::new(),
                week_starts_sunday: false,
            },
        )
        .await
        .unwrap();
        order.extend(page.rows.iter().map(|r| {
            let number = r.block.id.as_str().strip_prefix("01R0W").unwrap();
            number.parse::<usize>().unwrap()
        }));
        assert!(order.len() <= 100, "the pages repeat rows: {order:?}");
        match page.next_cursor {
            Some(next) => cursor = Some(next),
            None => return order,
        }
    }
}

/// `asc` ascending and `desc` descending, whole and at every page size.
async fn assert_order(pool: &SqlitePool, source: SortSource, asc: &[usize], desc: &[usize]) {
    for (is_desc, want) in [(false, asc), (true, desc)] {
        let sort = [by(source.clone(), is_desc)];
        for limit in [1, 2, 3, 50] {
            assert_eq!(
                paged(pool, &sort, limit).await,
                want,
                "{source:?}, desc {is_desc}, {limit} a page"
            );
        }
    }
}

#[tokio::test]
async fn numbers_sort_by_size_with_ties_and_missing_values_last() {
    let (pool, _dir) = space_of(7).await;
    declare(&pool, "rating", "number", None).await;
    for (n, value) in [(0, "10.0"), (1, "9.5"), (2, "-2.0"), (4, "9.5"), (5, "0.1")] {
        set(&pool, n, "rating", "value_num", value).await;
    }
    assert_order(
        &pool,
        property("rating"),
        &[2, 5, 4, 1, 0, 6, 3],
        &[0, 4, 1, 5, 2, 6, 3],
    )
    .await;
}

/// A decimal `serde_json` reads back one bit off would end the page inside a
/// run of equal numbers.
#[tokio::test]
async fn a_page_ending_on_a_number_with_no_short_decimal_resumes_on_it() {
    let (pool, _dir) = space_of(40).await;
    for n in 0..40 {
        let value = format!("{:?}", 1.0 / (3.0 + (n / 2) as f64 * 7.0) * 1e-7);
        set(&pool, n, "ratio", "value_num", &value).await;
    }
    let sort = [by(property("ratio"), false)];
    let whole = paged(&pool, &sort, 200).await;
    assert_eq!(whole.len(), 40);
    assert_eq!(paged(&pool, &sort, 1).await, whole);
}

#[tokio::test]
async fn dates_sort_by_time() {
    let (pool, _dir) = space_of(4).await;
    declare(&pool, "read", "date", None).await;
    declare(&pool, "at", "datetime", None).await;
    for (n, day) in [(0, "2026-03-01"), (1, "2025-12-31"), (3, "2026-01-15")] {
        set(&pool, n, "read", "value_date", &format!("'{day}'")).await;
        set(&pool, n, "at", "value_date", &format!("'{day}T08:30Z'")).await;
    }
    for key in ["read", "at"] {
        assert_order(&pool, property(key), &[1, 3, 0, 2], &[0, 3, 1, 2]).await;
    }
}

#[tokio::test]
async fn a_select_sorts_in_its_options_order_then_what_it_no_longer_offers() {
    let (pool, _dir) = space_of(5).await;
    declare(
        &pool,
        "size",
        "select",
        Some(r#"["small","medium","large"]"#),
    )
    .await;
    for (n, size) in [(0, "large"), (1, "small"), (2, "huge"), (3, "medium")] {
        set(&pool, n, "size", "value_text", &format!("'{size}'")).await;
    }
    assert_order(&pool, property("size"), &[1, 3, 0, 2, 4], &[2, 0, 3, 1, 4]).await;
}

#[tokio::test]
async fn a_checkbox_sorts_unchecked_first_and_one_never_set_last() {
    let (pool, _dir) = space_of(3).await;
    declare(&pool, "owned", "boolean", None).await;
    set(&pool, 0, "owned", "value_bool", "1").await;
    set(&pool, 2, "owned", "value_bool", "0").await;
    assert_order(&pool, property("owned"), &[2, 0, 1], &[0, 2, 1]).await;
}

#[tokio::test]
async fn a_page_reference_sorts_by_the_pages_title() {
    let (pool, _dir) = space_of(5).await;
    declare(&pool, "author", "ref", None).await;
    declare(&pool, "authors", "ref", None).await;
    // The ids run against the titles.
    for (id, title) in [
        ("01PAGEC", "Atwood"),
        ("01PAGEB", "borges"),
        ("01PAGEA", "Çelik"),
        // No title is no value.
        ("01PAGED", ""),
    ] {
        exec(
            &pool,
            "INSERT INTO blocks (id, block_type, content, page_id, space_id) \
             VALUES (?1, 'page', ?2, ?1, ?3)",
            &[id, title, SPACE],
        )
        .await;
    }
    for (n, id) in [
        (0, "01PAGEA"),
        (1, "01PAGEC"),
        (3, "01PAGEB"),
        (4, "01PAGED"),
    ] {
        set(&pool, n, "author", "value_ref", &format!("'{id}'")).await;
        set(&pool, n, "authors", "value_list", &format!("'[\"{id}\"]'")).await;
    }
    for key in ["author", "authors"] {
        assert_order(&pool, property(key), &[1, 3, 0, 4, 2], &[0, 3, 1, 4, 2]).await;
    }
}

#[tokio::test]
async fn text_sorts_without_regard_to_case_or_accents_and_blank_is_no_value() {
    let (pool, _dir) = space_of(6).await;
    for (n, text) in [
        (0, "Zebra"),
        (1, "émile"),
        (2, ""),
        (3, "apple"),
        (4, "Emile"),
    ] {
        set(&pool, n, "nick", "value_text", &format!("'{text}'")).await;
    }
    // `émile` and `Emile` tie, so the newest of the two is first both ways.
    assert_order(
        &pool,
        property("nick"),
        &[3, 4, 1, 0, 5, 2],
        &[0, 4, 1, 3, 5, 2],
    )
    .await;
}

#[tokio::test]
async fn a_list_sorts_by_its_first_item() {
    let (pool, _dir) = space_of(4).await;
    for (n, list) in [(0, "[7,1]"), (1, "[10]"), (3, "[7.5,0]")] {
        set(&pool, n, "scores", "value_list", &format!("'{list}'")).await;
    }
    assert_order(&pool, property("scores"), &[0, 3, 1, 2], &[1, 3, 0, 2]).await;
}

/// A key can hold a text its type does not take; the keyset crosses from the
/// numbers to it and back.
#[tokio::test]
async fn numbers_come_before_text_under_one_key() {
    let (pool, _dir) = space_of(4).await;
    declare(&pool, "rating", "number", None).await;
    set(&pool, 0, "rating", "value_text", "'1 star'").await;
    set(&pool, 1, "rating", "value_num", "5.0").await;
    set(&pool, 2, "rating", "value_num", "4.0").await;
    assert_order(&pool, property("rating"), &[2, 1, 0, 3], &[0, 1, 2, 3]).await;
}

/// `size` is a select in the other space only, so here it is text.
#[tokio::test]
async fn a_definition_of_another_space_does_not_order_this_one() {
    let (pool, _dir) = space_of(2).await;
    exec(
        &pool,
        "INSERT INTO property_definitions (space_id, key, value_type, options, created_at) \
         VALUES ('01OTHER', 'size', 'select', '[\"z\",\"a\"]', '2026-01-01T00:00:00Z')",
        &[],
    )
    .await;
    set(&pool, 0, "size", "value_text", "'z'").await;
    set(&pool, 1, "size", "value_text", "'a'").await;
    assert_order(&pool, property("size"), &[1, 0], &[0, 1]).await;
}

/// The key is bound: one shaped as SQL is a key nobody set.
#[tokio::test]
async fn a_property_key_is_never_spliced_into_the_statement() {
    let (pool, _dir) = space_of(2).await;
    let key = "x' OR 1=1 --";
    assert_order(&pool, property(key), &[1, 0], &[1, 0]).await;
}

#[tokio::test]
async fn the_task_fields_sort_by_their_column_under_either_name() {
    let (pool, _dir) = space_of(6).await;
    for (n, state) in [
        (0, "DONE"),
        (1, "TODO"),
        (2, "WAITING"),
        (3, "CANCELLED"),
        (4, "DOING"),
    ] {
        exec(
            &pool,
            "UPDATE blocks SET todo_state = ?2 WHERE id = ?1",
            &[&row_id(n), state],
        )
        .await;
    }
    for source in [column(SortColumn::TaskState), property("todo_state")] {
        assert_order(&pool, source, &[1, 4, 0, 3, 2, 5], &[2, 3, 0, 4, 1, 5]).await;
    }
    for (field, name, [low, high]) in [
        (
            "due_date",
            SortColumn::DueDate,
            ["2026-01-01", "2026-02-01"],
        ),
        (
            "scheduled_date",
            SortColumn::ScheduledDate,
            ["2026-01-01", "2026-02-01"],
        ),
        ("priority", SortColumn::Priority, ["1", "2"]),
    ] {
        for (n, value) in [(1, high), (4, low), (5, high)] {
            exec(
                &pool,
                &format!("UPDATE blocks SET {field} = ?2 WHERE id = ?1"),
                &[&row_id(n), value],
            )
            .await;
        }
        for source in [column(name), property(field)] {
            assert_order(&pool, source, &[4, 5, 1, 3, 2, 0], &[5, 1, 4, 3, 2, 0]).await;
        }
    }
}

#[tokio::test]
async fn content_sorts_a_block_by_its_text() {
    let (pool, _dir) = space_of(4).await;
    for (n, text) in [(0, "Zoo"), (1, "école"), (2, ""), (3, "alps")] {
        exec(
            &pool,
            "UPDATE blocks SET content = ?2 WHERE id = ?1",
            &[&row_id(n), text],
        )
        .await;
    }
    assert_order(
        &pool,
        column(SortColumn::Content),
        &[3, 1, 0, 2],
        &[0, 1, 3, 2],
    )
    .await;
}

/// Two properties and a column at once: each has joins and binds of its own,
/// and the second key orders only the first one's ties.
#[tokio::test]
async fn a_second_key_orders_the_ties_of_the_first() {
    let (pool, _dir) = space_of(5).await;
    declare(&pool, "size", "select", Some(r#"["small","large"]"#)).await;
    for (n, size, rating) in [
        (0, "large", "1.0"),
        (1, "small", "2.0"),
        (2, "large", "3.0"),
        (3, "small", "2.0"),
    ] {
        set(&pool, n, "size", "value_text", &format!("'{size}'")).await;
        set(&pool, n, "rating", "value_num", rating).await;
    }
    let sort = [
        by(property("size"), false),
        by(property("rating"), true),
        by(column(SortColumn::Created), false),
    ];
    for limit in [1, 2, 50] {
        assert_eq!(paged(&pool, &sort, limit).await, [1, 3, 2, 0, 4]);
    }
}

/// `Résumé` and `Resume` sort the same, and so do their blocks' titles: a page
/// still keeps its blocks together, the newest page first, whatever the next
/// key says of them.
#[tokio::test]
async fn two_pages_whose_titles_sort_the_same_keep_their_blocks_apart() {
    let (pool, _dir) = space_of(5).await;
    for (id, title) in [("01PAGEA", "Résumé"), ("01PAGEB", "Resume")] {
        exec(
            &pool,
            "INSERT INTO blocks (id, block_type, content, page_id, space_id) \
             VALUES (?1, 'page', ?2, ?1, ?3)",
            &[id, title, SPACE],
        )
        .await;
        exec(
            &pool,
            "INSERT INTO pages_cache (page_id, title, title_sort_key, updated_at) \
             VALUES (?, ?, ?, 0)",
            &[id, title, &agaric_core::title_sort::title_sort_key(title)],
        )
        .await;
    }
    for (n, page) in [
        (0, "01PAGEA"),
        (1, "01PAGEB"),
        (2, "01PAGEA"),
        (3, "01PAGEB"),
    ] {
        exec(
            &pool,
            "UPDATE blocks SET page_id = ?2 WHERE id = ?1",
            &[&row_id(n), page],
        )
        .await;
    }
    let title = column(SortColumn::Title);
    assert_order(&pool, title.clone(), &[3, 1, 2, 0, 4], &[3, 1, 2, 0, 4]).await;
    let sort = [by(title, false), by(column(SortColumn::Content), false)];
    for limit in [1, 2, 3, 50] {
        assert_eq!(paged(&pool, &sort, limit).await, [1, 3, 0, 2, 4]);
    }
}
