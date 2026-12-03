//! Conformance tests for the Pages filter-primitive evaluation (#1908,
//! slice 2 / increment a), driven by the SHARED golden fixture
//! `conformance/pages-metadata/filters.vectors.json`.
//!
//! The SAME fixture is asserted by the tauri-mock TS reimplementation
//! (`src/lib/tauri-mock/__tests__/filter-primitive-conformance.test.ts`,
//! driving `metaRowMatchesFilter`). This side drives the REAL query path —
//! `list_pages_with_metadata_inner` with an AND-composed `FilterPrimitive`
//! list, which compiles each primitive to SQL in
//! `src-tauri/agaric-store/src/filters/primitive.rs`. If backend semantics change,
//! regenerate the fixture from THIS Rust side; the mock test then fails until
//! `handlers.ts` is realigned. See `conformance/pages-metadata/README.md`.
//!
//! Scope: the PURE-over-row primitives evaluable without global mock state —
//! `Stub`, `HasNoInboundLinks`, `Priority`, `LastEdited`(`Range`) — plus
//! AND-composition. `Rolling`/`OlderThan` are excluded (clock-relative, so a
//! golden fixture cannot pin them); `Orphan` and `Tag`/`HasProperty` are
//! separate #1908 increments. `State` and `DueDate`/`Scheduled` are OUT of
//! scope for this harness: `PagesProjection::allowed_keys` (`PAGES_ALLOWED_KEYS`
//! in `agaric-store/src/filters/primitive.rs`) does not include `state` /
//! `due-date` / `scheduled`, so `list_pages_with_metadata_inner` rejects them
//! with `AppError::Validation` before ever reaching the primitive matcher —
//! confirmed empirically (#3314 finding 1 investigation). Their Rust-side
//! semantics (the #2019 EXCLUDE+is_null AND-join, and inclusive `Between`
//! bounds) are pinned directly against `PagesProjection::compile` by
//! `pages_state_exclude_keeps_null_outside_the_in_list` and
//! `pages_due_date_matches_legacy_date_predicate_oracle` in that file; the
//! mock-side counterparts are pinned directly against `metaRowMatchesFilter`
//! in `filter-primitive-conformance.test.ts`'s "State exclude/is_null" and
//! "Between inclusive bounds" describe blocks (mirrored assertions, not a
//! shared JSON fixture, since this harness can't drive them).

use serde::Deserialize;
use sqlx::SqlitePool;

use agaric_lib::commands::pages::{
    ListPagesWithMetadataFilter, PageSort, list_pages_with_metadata_inner,
};
use agaric_lib::commands::tests::common::{
    TEST_SPACE_ID, assign_to_space, ensure_test_space, insert_block, test_pool,
};
use agaric_store::filters::primitive::FilterPrimitive;

// serde ignores unknown top-level keys (`$comment*`) by default, so we do NOT
// use `deny_unknown_fields`.

#[derive(Deserialize)]
struct Vectors {
    rows: Vec<Row>,
    scenarios: Vec<Scenario>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Row {
    id: String,
    title: String,
    child_block_count: i64,
    inbound_link_count: i64,
    priority: Option<String>,
    last_modified_at: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Scenario {
    name: String,
    /// The wire `FilterPrimitive` list, deserialized straight from the fixture
    /// (internally tagged on `type`, the same shape the IPC carries).
    filters: Vec<FilterPrimitive>,
    expected_matching_ids: Vec<String>,
}

fn load_vectors() -> Vectors {
    let raw = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../conformance/pages-metadata/filters.vectors.json"
    ))
    .expect("read fixture");
    serde_json::from_str(&raw).expect("parse fixture")
}

/// Seed one fixture row as a page in [`TEST_SPACE_ID`]:
/// - `pages_cache` carries the materialised `inbound_link_count` /
///   `child_block_count` (read by `HasNoInboundLinks` / `Stub`) and the
///   page's space, which the base SELECT lists by;
/// - `blocks.priority` is stamped when present (read directly by `Priority`);
/// - an `op_log` row stamped with `lastModifiedAt` is inserted only when
///   non-null, and raises `pages_cache.last_edited_ms` (read by `LastEdited`)
///   the way every op-landing path does; a null fixture timestamp leaves it
///   at 0, which the Range bound excludes.
async fn seed_filter_page(pool: &SqlitePool, row: &Row) {
    insert_block(pool, &row.id, "page", &row.title, None, Some(0)).await;
    assign_to_space(pool, &row.id, TEST_SPACE_ID).await;
    if let Some(priority) = &row.priority {
        sqlx::query("UPDATE blocks SET priority = ? WHERE id = ?")
            .bind(priority)
            .bind(&row.id)
            .execute(pool)
            .await
            .unwrap();
    }
    sqlx::query(
        "INSERT OR IGNORE INTO pages_cache \
             (page_id, title, updated_at, inbound_link_count, child_block_count, space_id) \
         VALUES (?, ?, 1735689600000, ?, ?, ?)",
    )
    .bind(&row.id)
    .bind(&row.title)
    .bind(row.inbound_link_count)
    .bind(row.child_block_count)
    .bind(TEST_SPACE_ID)
    .execute(pool)
    .await
    .unwrap();
    if let Some(last_modified_at) = &row.last_modified_at {
        // #109 Phase 2: `op_log.created_at` is INTEGER epoch-ms. The fixture
        // expresses timestamps as RFC 3339; parse to epoch-ms.
        let created_at_ms = chrono::DateTime::parse_from_rfc3339(last_modified_at)
            .expect("rfc3339")
            .timestamp_millis();
        sqlx::query(
            "INSERT INTO op_log (seq, device_id, op_type, payload, created_at, hash, block_id) \
             VALUES (\
                 (SELECT COALESCE(MAX(seq), 0) + 1 FROM op_log), \
                 'test-device', \
                 'CreateBlock', \
                 '{}', \
                 ?, \
                 'deadbeef', \
                 ?\
             )",
        )
        .bind(created_at_ms)
        .bind(&row.id)
        .execute(pool)
        .await
        .unwrap();
        let mut conn = pool.acquire().await.unwrap();
        agaric_store::cache::raise_pages_last_edited_ms(
            &mut conn,
            &[(row.id.as_str(), created_at_ms)],
        )
        .await
        .unwrap();
    }
}

async fn seed_all(pool: &SqlitePool, rows: &[Row]) {
    ensure_test_space(pool).await;
    for row in rows {
        seed_filter_page(pool, row).await;
    }
}

fn filter_for(scenario: &Scenario) -> ListPagesWithMetadataFilter {
    ListPagesWithMetadataFilter {
        sort: PageSort::default(),
        space_id: TEST_SPACE_ID.to_string(),
        filters: scenario.filters.clone(),
    }
}

/// Every scenario: the set of page ids the real query returns for the
/// AND-composed primitive list must equal the fixture's `expectedMatchingIds`.
#[tokio::test]
async fn pages_filter_primitive_conformance_matching() {
    let vectors = load_vectors();

    for scenario in &vectors.scenarios {
        let (pool, _dir) = test_pool().await;
        seed_all(&pool, &vectors.rows).await;

        let resp = list_pages_with_metadata_inner(&pool, filter_for(scenario), None, Some(50))
            .await
            .unwrap_or_else(|e| panic!("scenario `{}` errored: {e:?}", scenario.name));

        let mut got: Vec<String> = resp.items.iter().map(|p| p.id.to_string()).collect();
        got.sort();
        let mut want = scenario.expected_matching_ids.clone();
        want.sort();
        assert_eq!(
            got, want,
            "matching-id mismatch for scenario `{}`",
            scenario.name
        );
    }
}
