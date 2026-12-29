//! Unit tests for `recurrence` (pure date math and async recurrence flow).
//!
//! The async tests exercise `handle_recurrence` indirectly through
//! `set_todo_state_inner`, which is the production call-site for the
//! recurrence flow.

use agaric_engine::recurrence::shift_date;
use sqlx::SqlitePool;

// The pure `shift_date` / `shift_date_once` / `days_in_month` date-math unit
// tests live with the recurrence core in `agaric_engine::recurrence`. The
// `++`-arm explicit failure-mode tests below exercise the re-exported
// `shift_date`, and the `project_block_dates` projection + `handle_recurrence`
// integration suites live here because they drive the app-layer command /
// materializer plumbing.

// ==================================================================
// + `++` arm explicit failure modes
// ==================================================================
//
// Two distinct dead-ends in the `shift_date` `++` arm previously
// returned silent garbage:
//
// * **** — the 10 000-iteration safety budget elapses without
//   `current > today`. Pre-fix the loop returned a stale past date; the
//   compute caller used it for end-condition checks and sibling
//   creation, silently creating a sibling with a past due date.
// * **** — `shift_date_once` returns `None` mid-loop (single
//   `NaiveDate` arithmetic overflow). Pre-fix the `?` propagation
//   surfaced this as `Ok(None)`, which the compute caller treated as
//   "no recurrence requested" and created a sibling with no due date.
//
// Both now return `Err(AppError::validation(...))`. The boundary case
// (origin a few days back, well under the cap) confirms we did not
// accidentally tighten the cap or break the success path.
// `handle_recurrence_in_tx` propagation lives in the async section
// below (see `plus_plus_cap_exceeded_propagates_through_handle_recurrence`).

#[test]
fn plus_plus_with_very_old_origin_returns_err() {
    // An origin 11 000 days in the past with `+1d`
    // exhausts the 10 000-iteration cap without catching up to today.
    // Pre-fix: silently returned a stale past date.
    // Post-fix: `Err(AppError::Validation)` carrying the inputs that
    // tripped the guard.
    let today = chrono::Local::now().date_naive();
    let very_old = today - chrono::Duration::days(11_000);
    let very_old_str = very_old.format("%Y-%m-%d").to_string();

    let result = shift_date(&very_old_str, "++1d", None);
    let err = result.expect_err("11 000 days under +1d must blow the 10 000 cap");
    let msg = err.to_string();
    assert!(
        msg.contains("cap exceeded"),
        "error must identify the cap-exceeded path, got: {msg}"
    );
    // The error carries the inputs the operator needs to reproduce.
    assert!(
        msg.contains("interval=1d") || msg.contains("interval=+1d"),
        "error should include the interval, got: {msg}"
    );
}

#[test]
fn plus_plus_overflow_returns_err() {
    // An origin within a few years of `NaiveDate::MAX`
    // combined with `++100y` overflows the underlying `chrono` month
    // arithmetic on the first iteration (`shift_by_months` rejects
    // years above `MAX_CALENDAR_YEAR` = 2200).
    //
    // Pre-fix: `shift_date_once` returned `None`, the `?` propagated
    // out of `shift_date` as `None`, and the compute caller silently
    // created a sibling with no due date.
    // Post-fix: explicit `Err(AppError::Validation)` with "arithmetic
    // overflow" in the message.
    //
    // Choosing a date inside the calendar guard rail (year 2150) so
    // the *first iteration* of `++100y` (target year 2250) is the one
    // that exceeds `MAX_CALENDAR_YEAR`. This pins the N3 path
    // (`shift_date_once` returning `None` mid-`++` loop) regardless of
    // what `today` is when the test runs.
    let result = shift_date("2150-01-15", "++100y", None);
    let err =
        result.expect_err("++100y from 2150 must overflow the 2200 calendar guard on iteration 1");
    let msg = err.to_string();
    assert!(
        msg.contains("arithmetic overflow"),
        "error must identify the overflow path, got: {msg}"
    );
    assert!(
        msg.contains("interval=100y") || msg.contains("interval=+100y"),
        "error should include the interval, got: {msg}"
    );
}

#[test]
fn plus_plus_boundary_success_under_cap() {
    // Boundary case: origin only 5 days in the past with `+1d` should
    // succeed in 6 iterations — well under the 10 000-iteration cap.
    // Confirms added `hit_cap` flag does not regress the
    // success path.
    let today = chrono::Local::now().date_naive();
    let recent = today - chrono::Duration::days(5);
    let recent_str = recent.format("%Y-%m-%d").to_string();

    let expected = today + chrono::Duration::days(1);
    let expected_str = expected.format("%Y-%m-%d").to_string();

    let result = shift_date(&recent_str, "++1d", None)
        .expect("5-day origin under +1d is well within the cap")
        .expect("`++1d` parses cleanly so the inner Option is Some");
    assert_eq!(
        result, expected_str,
        "++1d from 5 days ago must land on tomorrow (today + 1)"
    );
}

// ==================================================================
// Projection ++ catch-up cap-exhaustion must NOT emit a stale date
// ==================================================================

#[test]
fn projection_plus_plus_cap_exhaustion_emits_no_stale_date() {
    // #680 / (projection surface): a `++1d` rule whose
    // `due_date` is far enough in the past that the 10 000-step catch-up
    // budget elapses without ever exceeding `today`. Pre-fix, the
    // catch-up loop left `current` as a STALE PAST date and the
    // projection emitted it. Post-fix, the source is skipped — no
    // occurrence is emitted — mirroring the string parser's hard
    // `Err(AppError::Validation)` ("cap exceeded") for the same input.
    let today = chrono::Local::now().date_naive();
    // 11 000 days under `++1d` blows the 10 000-iteration cap (same
    // construction as `plus_plus_with_very_old_origin_returns_err`).
    let very_old = today - chrono::Duration::days(11_000);
    let very_old_str = very_old.format("%Y-%m-%d").to_string();

    // A generous range that WOULD have captured the stale past date had
    // it been emitted (range_start sits well before `very_old`).
    let range_start = today - chrono::Duration::days(20_000);
    let range_end = today + chrono::Duration::days(365);

    let mut emitted: Vec<(chrono::NaiveDate, &'static str)> = Vec::new();
    crate::recurrence::project_block_dates(
        Some(&very_old_str), // due_date
        None,                // scheduled_date
        [None, None],        // first_dates
        "++1d",              // repeat_rule
        None,                // repeat_until
        None,                // remaining (unbounded)
        today,
        range_start,
        range_end,
        None, // max_emitted — unbounded (recurrence-unit test)
        |date, source| emitted.push((date, source)),
    );

    assert!(
        emitted.is_empty(),
        "cap-exhausted ++ catch-up must emit nothing, got: {emitted:?}"
    );
    // Defensive: even if some future change re-introduces emission, it
    // must never be a stale PAST date.
    assert!(
        emitted.iter().all(|(d, _)| *d > today),
        "no emitted projection may be a stale past date, got: {emitted:?}"
    );
}

#[test]
fn projection_plus_plus_overflow_emits_no_stale_date() {
    // #680 companion: the `None => break` (single-step overflow) arm of
    // the catch-up loop must also skip emission rather than emitting the
    // stale pre-overflow `current`. `++100y` from a date near the 2200
    // calendar guard overflows on the first catch-up step.
    let today = chrono::Local::now().date_naive();
    let range_start = chrono::NaiveDate::from_ymd_opt(1900, 1, 1).unwrap();
    let range_end = chrono::NaiveDate::from_ymd_opt(2299, 12, 31).unwrap();

    let mut emitted: Vec<(chrono::NaiveDate, &'static str)> = Vec::new();
    crate::recurrence::project_block_dates(
        Some("2150-01-15"), // due_date — ++100y targets 2250 > guard
        None,
        [None, None], // first_dates
        "++100y",
        None,
        None,
        today,
        range_start,
        range_end,
        None, // max_emitted — unbounded (recurrence-unit test)
        |date, source| emitted.push((date, source)),
    );

    assert!(
        emitted.is_empty(),
        "overflowing ++ catch-up must emit nothing, got: {emitted:?}"
    );
}

#[test]
fn projection_plus_plus_caught_up_still_emits() {
    // Regression guard for the fix: a `++1d` rule whose catch-up
    // DOES reach a future date must still emit normally. Confirms the
    // `caught_up` skip does not suppress the happy path.
    let today = chrono::Local::now().date_naive();
    let recent = today - chrono::Duration::days(5);
    let recent_str = recent.format("%Y-%m-%d").to_string();

    let range_start = today - chrono::Duration::days(30);
    let range_end = today + chrono::Duration::days(10);

    let mut emitted: Vec<(chrono::NaiveDate, &'static str)> = Vec::new();
    crate::recurrence::project_block_dates(
        Some(&recent_str),
        None,
        [None, None], // first_dates
        "++1d",
        None,
        None,
        today,
        range_start,
        range_end,
        None, // max_emitted — unbounded (recurrence-unit test)
        |date, source| emitted.push((date, source)),
    );

    assert!(
        !emitted.is_empty(),
        "a catch-up that reaches the future must still emit occurrences"
    );
    // The pre-emitted caught-up date is `today + 1` (first date strictly
    // after today reached by `++1d`).
    assert_eq!(
        emitted[0],
        (today + chrono::Duration::days(1), "due_date"),
        "first emission must be the caught-up date (today + 1)"
    );
    assert!(
        emitted.iter().all(|(d, _)| *d > today),
        "every emission must be strictly after today, got: {emitted:?}"
    );
}

// ==================================================================
// `remaining` (repeat-count) budget must count the TRUE series,
// not only in-range emits.
// ==================================================================

#[test]
fn projection_remaining_counts_pre_range_occurrences() {
    // A recurrence whose base sits far BEFORE `range_start`, with a
    // small `remaining` (= repeat_count - repeat_seq). The first `remaining`
    // occurrences of the true series all fall before `range_start`, so they
    // are filtered out of the emitted set — but they STILL consume the
    // repeat-count budget. Post-fix the budget is exhausted before any
    // in-range occurrence is reached, so nothing is emitted.
    //
    // Pre-fix `projected_count` only incremented on in-range emits, so the
    // loop advanced through the pre-range weeks for free and then emitted 3
    // in-range occurrences — more than `repeat_count` (3) permits for the
    // whole series.
    let today = chrono::Local::now().date_naive();
    // Weekly rule; base is 100 days ago. The first three series occurrences
    // are base+7 (today-93), base+14 (today-86), base+21 (today-79) — all
    // strictly before `range_start = today`.
    let base = today - chrono::Duration::days(100);
    let base_str = base.format("%Y-%m-%d").to_string();

    let range_start = today;
    let range_end = today + chrono::Duration::days(365);

    let mut emitted: Vec<(chrono::NaiveDate, &'static str)> = Vec::new();
    crate::recurrence::project_block_dates(
        Some(&base_str), // due_date
        None,            // scheduled_date
        [None, None],    // first_dates
        "1w",            // default-mode weekly rule
        None,            // repeat_until
        Some(3),         // remaining = repeat_count - repeat_seq
        today,
        range_start,
        range_end,
        None, // max_emitted — unbounded (recurrence-unit test)
        |date, source| emitted.push((date, source)),
    );

    assert!(
        emitted.is_empty(),
        "the 3-occurrence budget is fully consumed by pre-range occurrences, \
         so nothing in-range may be emitted, got: {emitted:?}"
    );
}

#[test]
fn projection_remaining_in_range_emits_unchanged() {
    // Control for #1550: when the base is recent enough that the first
    // `remaining` occurrences land inside the window, the in-range emits are
    // exactly the first `remaining` occurrences of the series — unchanged by
    // the budget-accounting fix.
    let today = chrono::Local::now().date_naive();
    // Base 3 days ago, weekly: series is base+7 (today+4), base+14 (today+11),
    // base+21 (today+18), base+28 (today+25), ... all in range below.
    let base = today - chrono::Duration::days(3);
    let base_str = base.format("%Y-%m-%d").to_string();

    let range_start = today;
    let range_end = today + chrono::Duration::days(365);

    let mut emitted: Vec<(chrono::NaiveDate, &'static str)> = Vec::new();
    crate::recurrence::project_block_dates(
        Some(&base_str),
        None,
        [None, None], // first_dates
        "1w",
        None,
        Some(3), // exactly three in-range occurrences expected
        today,
        range_start,
        range_end,
        None, // max_emitted — unbounded (recurrence-unit test)
        |date, source| emitted.push((date, source)),
    );

    assert_eq!(
        emitted,
        vec![
            (base + chrono::Duration::days(7), "due_date"),
            (base + chrono::Duration::days(14), "due_date"),
            (base + chrono::Duration::days(21), "due_date"),
        ],
        "first three in-range series occurrences must emit unchanged"
    );
}

// ==================================================================
// handle_recurrence() dedicated integration tests
// ==================================================================

use crate::commands::{
    create_block_inner, get_block_inner, get_properties_inner, set_due_date_inner,
    set_property_inner, set_todo_state_inner,
};
use crate::db::init_pool;
use crate::materializer::Materializer;
use agaric_store::pagination::BlockRow;
use std::path::PathBuf;
use tempfile::TempDir;

const DEV: &str = "test-device-001";

async fn test_pool() -> (SqlitePool, TempDir) {
    let dir = TempDir::new().unwrap();
    let db_path: PathBuf = dir.path().join("test.db");
    let pool = init_pool(&db_path).await.unwrap();
    (pool, dir)
}

/// Helper: set a repeat property on a block.
async fn set_repeat_property(pool: &SqlitePool, mat: &Materializer, block_id: &str, rule: &str) {
    set_property_inner(
        pool,
        DEV,
        mat,
        block_id.to_string().into(),
        "repeat".to_string(),
        Some(rule.to_string()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
}

/// Helper: set a property with a numeric value.
async fn set_num_property(
    pool: &SqlitePool,
    mat: &Materializer,
    block_id: &str,
    key: &str,
    value: f64,
) {
    set_property_inner(
        pool,
        DEV,
        mat,
        block_id.to_string().into(),
        key.to_string(),
        None,
        Some(value),
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
}

/// Helper: set a property with a date value.
async fn set_date_property(
    pool: &SqlitePool,
    mat: &Materializer,
    block_id: &str,
    key: &str,
    date: &str,
) {
    set_property_inner(
        pool,
        DEV,
        mat,
        block_id.to_string().into(),
        key.to_string(),
        None,
        None,
        Some(date.to_string()),
        None,
        None,
        None,
    )
    .await
    .unwrap();
}

/// Helper: find sibling blocks created by recurrence (TODO blocks that
/// aren't the original).
async fn find_recurrence_siblings(pool: &SqlitePool, original_id: &str) -> Vec<BlockRow> {
    sqlx::query_as!(
        BlockRow,
        r#"SELECT id as "id!: agaric_core::ulid::BlockId", block_type, content, parent_id as "parent_id: agaric_core::ulid::BlockId", position, deleted_at,  todo_state, priority,
                  due_date, scheduled_date, page_id as "page_id: agaric_core::ulid::BlockId"
           FROM blocks WHERE id != ? AND todo_state = 'TODO' AND deleted_at IS NULL"#,
        original_id
    )
    .fetch_all(pool)
    .await
    .unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn handle_recurrence_daily_creates_sibling_with_shifted_due_date() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create a content block
    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "recurring daily task".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Set TODO state
    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Set due_date
    set_due_date_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("2025-06-15".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Set repeat = daily
    set_repeat_property(&pool, &mat, block.id.as_str(), "daily").await;
    mat.flush_background().await.unwrap();

    // Mark DONE to trigger handle_recurrence via set_todo_state_inner
    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("DONE".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Verify sibling was created with shifted due_date
    let siblings = find_recurrence_siblings(&pool, block.id.as_str()).await;
    assert_eq!(
        siblings.len(),
        1,
        "handle_recurrence should create exactly one sibling"
    );
    let sibling = &siblings[0];
    assert_eq!(
        sibling.due_date.as_deref(),
        Some("2025-06-16"),
        "sibling due_date should be shifted by 1 day from 2025-06-15"
    );
    assert_eq!(
        sibling.todo_state.as_deref(),
        Some("TODO"),
        "sibling should have TODO state"
    );
    assert_eq!(
        sibling.content.as_deref(),
        Some("recurring daily task"),
        "sibling should copy the original content"
    );

    // Original should be DONE
    let original = get_block_inner(&pool, block.id).await.unwrap();
    assert_eq!(
        original.todo_state.as_deref(),
        Some("DONE"),
        "original block should remain DONE"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn handle_recurrence_repeat_until_stops_when_past_deadline() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "until-limited task".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Set due_date to 2025-06-15
    set_due_date_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("2025-06-15".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Set repeat = daily
    set_repeat_property(&pool, &mat, block.id.as_str(), "daily").await;
    mat.flush_background().await.unwrap();

    // Set repeat-until to 2025-06-15 — shifted date (2025-06-16) > until date
    set_date_property(&pool, &mat, block.id.as_str(), "repeat-until", "2025-06-15").await;
    mat.flush_background().await.unwrap();

    // Mark DONE — handle_recurrence should NOT create a sibling
    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("DONE".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let siblings = find_recurrence_siblings(&pool, block.id.as_str()).await;
    assert_eq!(
        siblings.len(),
        0,
        "no sibling should be created when shifted date exceeds repeat-until"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn handle_recurrence_repeat_count_stops_when_exhausted() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "count-limited task".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_due_date_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("2025-06-15".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_repeat_property(&pool, &mat, block.id.as_str(), "daily").await;
    mat.flush_background().await.unwrap();

    // Set repeat-count = 2 and repeat-seq = 2 (already exhausted)
    set_num_property(&pool, &mat, block.id.as_str(), "repeat-count", 2.0).await;
    mat.flush_background().await.unwrap();
    set_num_property(&pool, &mat, block.id.as_str(), "repeat-seq", 2.0).await;
    mat.flush_background().await.unwrap();

    // Mark DONE — handle_recurrence should NOT create a sibling
    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("DONE".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let siblings = find_recurrence_siblings(&pool, block.id.as_str()).await;
    assert_eq!(
        siblings.len(),
        0,
        "no sibling should be created when repeat-seq >= repeat-count"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn handle_recurrence_copies_properties_to_sibling() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "property copy test".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_due_date_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("2025-06-15".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_repeat_property(&pool, &mat, block.id.as_str(), "weekly").await;
    mat.flush_background().await.unwrap();

    // Set repeat-until on original
    set_date_property(&pool, &mat, block.id.as_str(), "repeat-until", "2025-12-31").await;
    mat.flush_background().await.unwrap();

    // Set repeat-count and repeat-seq on original
    set_num_property(&pool, &mat, block.id.as_str(), "repeat-count", 5.0).await;
    mat.flush_background().await.unwrap();
    set_num_property(&pool, &mat, block.id.as_str(), "repeat-seq", 1.0).await;
    mat.flush_background().await.unwrap();

    // Mark DONE
    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("DONE".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let siblings = find_recurrence_siblings(&pool, block.id.as_str()).await;
    assert_eq!(siblings.len(), 1, "should create exactly one sibling");
    let sibling = &siblings[0];

    // Verify properties on the sibling
    let props = get_properties_inner(&pool, sibling.id.clone())
        .await
        .unwrap();

    // repeat property copied
    let repeat_prop = props.iter().find(|p| p.key == "repeat");
    assert!(repeat_prop.is_some(), "sibling should have repeat property");
    assert_eq!(
        repeat_prop.unwrap().value_text.as_deref(),
        Some("weekly"),
        "sibling repeat should match original rule"
    );

    // repeat-until copied
    let until_prop = props.iter().find(|p| p.key == "repeat-until");
    assert!(
        until_prop.is_some(),
        "sibling should have repeat-until property"
    );
    assert_eq!(
        until_prop.unwrap().value_date.as_deref(),
        Some("2025-12-31"),
        "sibling repeat-until should match original"
    );

    // repeat-count copied
    let count_prop = props.iter().find(|p| p.key == "repeat-count");
    assert!(
        count_prop.is_some(),
        "sibling should have repeat-count property"
    );
    assert_eq!(
        count_prop.unwrap().value_num,
        Some(5.0),
        "sibling repeat-count should match original"
    );

    // repeat-seq incremented from 1 to 2
    let seq_prop = props.iter().find(|p| p.key == "repeat-seq");
    assert!(
        seq_prop.is_some(),
        "sibling should have repeat-seq property"
    );
    assert_eq!(
        seq_prop.unwrap().value_num,
        Some(2.0),
        "sibling repeat-seq should be incremented from 1 to 2"
    );

    // due_date shifted by 1 week
    assert_eq!(
        sibling.due_date.as_deref(),
        Some("2025-06-22"),
        "sibling due_date should be shifted by 7 days"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn handle_recurrence_sets_repeat_origin_on_sibling() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "origin test".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_due_date_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("2025-06-15".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_repeat_property(&pool, &mat, block.id.as_str(), "daily").await;
    mat.flush_background().await.unwrap();

    // Mark DONE — creates first sibling
    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("DONE".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let siblings = find_recurrence_siblings(&pool, block.id.as_str()).await;
    assert_eq!(siblings.len(), 1, "should create one sibling");
    let sibling = &siblings[0];

    // Verify repeat-origin points back to original block
    let props = get_properties_inner(&pool, sibling.id.clone())
        .await
        .unwrap();
    let origin_prop = props.iter().find(|p| p.key == "repeat-origin");
    assert!(
        origin_prop.is_some(),
        "sibling should have repeat-origin property"
    );
    assert_eq!(
        origin_prop.unwrap().value_text.as_deref(),
        Some(block.id.as_str()),
        "repeat-origin should point to the original block"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn handle_recurrence_sibling_position_does_not_collide() {
    // Regression: the new recurrence sibling's position must NOT
    // collide with an existing sibling that already occupies
    // `original.position + 1`. The sibling is appended past MAX(position)
    // among living siblings so each sibling holds a unique slot.
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create a parent page so the siblings have a shared parent.
    let parent = create_block_inner(&pool, DEV, &mat, "page".into(), "parent".into(), None, None)
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    // The recurring task — placed at position 1 under the parent.
    // (positions are 1-based per `crud.rs::create_block_inner`.)
    let recurring = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "recurring task".into(),
        Some(parent.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Sibling A occupies position 2 — the slot the buggy code would re-use.
    let sibling_a = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "neighbor A".into(),
        Some(parent.id.clone()),
        Some(2),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Sibling B occupies position 3 (the highest live MAX we expect to see).
    let sibling_b = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "neighbor B".into(),
        Some(parent.id.clone()),
        Some(3),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Wire up the recurring task and trigger the recurrence flow.
    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        recurring.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();
    set_due_date_inner(
        &pool,
        DEV,
        &mat,
        recurring.id.as_str().into(),
        Some("2025-06-15".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();
    set_repeat_property(&pool, &mat, recurring.id.as_str(), "daily").await;
    mat.flush_background().await.unwrap();

    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        recurring.id.as_str().into(),
        Some("DONE".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Find the new recurrence sibling (TODO under the same parent, distinct
    // from the two pre-existing neighbors).
    let rows: Vec<BlockRow> = sqlx::query_as!(
        BlockRow,
        r#"SELECT id as "id!: agaric_core::ulid::BlockId", block_type, content, parent_id as "parent_id: agaric_core::ulid::BlockId", position, deleted_at,  todo_state, priority,
                  due_date, scheduled_date, page_id as "page_id: agaric_core::ulid::BlockId"
           FROM blocks
           WHERE parent_id = ?
             AND id NOT IN (?, ?, ?)
             AND todo_state = 'TODO'
             AND deleted_at IS NULL"#,
        parent.id,
        recurring.id,
        sibling_a.id,
        sibling_b.id,
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        rows.len(),
        1,
        "exactly one recurrence sibling should be created"
    );
    let new_sibling = &rows[0];

    // The naive `original.position + 1` would yield 2, colliding with
    // sibling A. Assert the new sibling's position is strictly greater
    // than every live sibling currently occupying a non-sentinel slot.
    let new_pos = new_sibling.position.expect("sibling has a position");
    assert!(
        new_pos > 3,
        "new recurrence sibling position {new_pos} must be > MAX(existing siblings) (3); got collision"
    );

    // Sanity: every living sibling under the parent has a distinct position.
    let positions: Vec<i64> =
        sqlx::query_scalar("SELECT position FROM blocks WHERE parent_id = ? AND deleted_at IS NULL AND position IS NOT NULL")
            .bind(&parent.id)
            .fetch_all(&pool)
            .await
            .unwrap();
    let mut deduped = positions.clone();
    deduped.sort_unstable();
    deduped.dedup();
    assert_eq!(
        positions.len(),
        deduped.len(),
        "all living siblings must have distinct positions; got {positions:?}"
    );

    mat.shutdown();
}

// ==================================================================
// Year-boundary recurrence integration tests
// ==================================================================
//
// Pin the year-component arithmetic in `shift_date` end-to-end through
// the full recurrence flow (`set_todo_state_inner` -> `handle_recurrence`).
// The earlier DST and leap-year tests in this file only exercise
// `shift_date` at the function level; these two cases assert that the
// integration path correctly carries the year rollover from the
// `chrono::NaiveDate + Duration` result back into the new sibling's
// `due_date` column.

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn handle_recurrence_daily_crosses_year_boundary() {
    // Daily recurrence on Dec 31 must shift to Jan 1 of the
    // next year. Invariant: the year component increments when the day
    // arithmetic carries past Dec 31.
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "year-boundary daily task".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_due_date_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("2025-12-31".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_repeat_property(&pool, &mat, block.id.as_str(), "daily").await;
    mat.flush_background().await.unwrap();

    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("DONE".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let siblings = find_recurrence_siblings(&pool, block.id.as_str()).await;
    assert_eq!(
        siblings.len(),
        1,
        "daily recurrence across year boundary should create exactly one sibling"
    );
    assert_eq!(
        siblings[0].due_date.as_deref(),
        Some("2026-01-01"),
        "daily shift from 2025-12-31 must roll into 2026-01-01 (year component +1)"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn handle_recurrence_weekly_crosses_year_boundary() {
    // Weekly recurrence on Tuesday Dec 30, 2025 must shift to
    // Tuesday Jan 6, 2026. Invariant: a 7-day shift that straddles
    // Dec 31 -> Jan 1 advances the year exactly once and preserves the
    // weekday (verified against calendar: Dec 30 2025 = Tuesday,
    // Jan 6 2026 = Tuesday).
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "year-boundary weekly task".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_due_date_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("2025-12-30".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_repeat_property(&pool, &mat, block.id.as_str(), "weekly").await;
    mat.flush_background().await.unwrap();

    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("DONE".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let siblings = find_recurrence_siblings(&pool, block.id.as_str()).await;
    assert_eq!(
        siblings.len(),
        1,
        "weekly recurrence across year boundary should create exactly one sibling"
    );
    assert_eq!(
        siblings[0].due_date.as_deref(),
        Some("2026-01-06"),
        "weekly shift from 2025-12-30 (Tue) must land on 2026-01-06 (Tue)"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn plus_plus_cap_exceeded_propagates_through_handle_recurrence() {
    // (caller-level): the `Err(AppError::Validation)` raised
    // by `shift_date`'s `++` cap-exceeded path must propagate through
    // `handle_recurrence_in_tx` (called via `set_todo_state_inner` at
    // `commands/properties.rs:348`) and roll back the IMMEDIATE tx so
    // *no* sibling is committed.
    //
    // Pre-fix: the `++` arm silently returned a stale past date, so
    // `handle_recurrence_in_tx` happily created a sibling with that
    // past date as its `due_date` (a hidden bug — agenda silently
    // dropped the recurring task off the visible date window).
    // Post-fix: the error surfaces up through `set_todo_state_inner`,
    // the tx rolls back, and the caller sees the validation error.
    //
    // Vehicle: due_date = today - 11_000 days, repeat = ++1d. The
    // 10 000-iteration cap is exhausted before the loop catches up to
    // today.
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "ancient recurring task".into(),
        None,
        None,
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    let today = chrono::Local::now().date_naive();
    let ancient = today - chrono::Duration::days(11_000);
    let ancient_str = ancient.format("%Y-%m-%d").to_string();
    set_due_date_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some(ancient_str.clone()),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    set_repeat_property(&pool, &mat, block.id.as_str(), "++1d").await;
    mat.flush_background().await.unwrap();

    // Snapshot op_log size BEFORE the failing transition so we can
    // assert that no partial entries from this DONE transition leaked
    // past the rolled-back IMMEDIATE tx.
    let ops_before: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM op_log")
        .fetch_one(&pool)
        .await
        .unwrap();

    // Mark DONE — `handle_recurrence_in_tx` should propagate the
    // cap-exceeded `Err`. Pre-fix this returned `Ok(_)` and committed
    // a sibling with a stale past `due_date`.
    let result = set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("DONE".into()),
    )
    .await;

    let err = result.expect_err(
        "ancient origin under ++1d must propagate cap-exceeded as AppError::Validation",
    );
    let msg = err.to_string();
    assert!(
        msg.contains("cap exceeded"),
        "error must identify the cap-exceeded path, got: {msg}"
    );

    // No sibling committed: the IMMEDIATE tx rolled back the failing
    // recurrence flow entirely. Mirrors
    // `handle_recurrence_propagates_set_property_error` in
    // `compute::counter_toctou_tests`.
    let siblings = find_recurrence_siblings(&pool, block.id.as_str()).await;
    assert_eq!(
        siblings.len(),
        0,
        "no recurrence sibling should be committed when shift_date returns Err — got {} sibling(s)",
        siblings.len()
    );

    // No partial op_log entries leaked past the rollback.
    let ops_after: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM op_log")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        ops_after, ops_before,
        "rolled-back IMMEDIATE tx must leave op_log unchanged (before={ops_before}, after={ops_after})"
    );

    mat.shutdown();
}

/// Property-based tests for `parser.rs`'s pure date arithmetic.
///
/// `parser.rs` is the invariant-rich, DB-free core of recurrence: it does
/// nothing but parse a rule string and shift a `NaiveDate`. The existing
/// table-driven tests pin a handful of concrete points; these proptests
/// blanket the input space and assert the *invariants the code documents*,
/// not invented behaviour.
///
/// The pure per-step entry point is [`shift_date_once`] — the same function
/// `compute.rs` calls once per recurrence step (each step uses the previous
/// shifted date as the next base, which is what makes the month-end clamp
/// "sticky"). The full [`shift_date`] entry point is also exercised for the
/// `++` end-condition (it consults `chrono::Local::now()`, so those
/// properties assert termination + the documented bound, not an exact date).
///
/// Invariants asserted (one `#[test] fn` per property):
/// * `shift_once_strictly_monotonic` — every computed occurrence is strictly
///   after its base date, for all supported intervals/modes (Monotonicity).
/// * `shift_once_month_end_sticky_clamp` — `monthly`/`+Nm`/`+Ny` clamp the
///   day-of-month against the destination month length; the result day is
///   exactly `min(anchor_day, days_in_destination_month)` and is always a
///   valid calendar date (Month-end / sticky clamp).
/// * `leap_day_anchor_clamps_per_year` — Feb-29 anchors shifted by whole
///   years land on Feb-29 in leap target years and Feb-28 otherwise
///   (Leap-day handling).
/// * `plus_plus_always_terminates_and_respects_bound` — the `++` end
///   condition always terminates (no infinite loop) within the documented
///   10 000-iteration safety budget, and on success the result is strictly
///   after `today` (End-condition termination).
/// * `shift_once_never_panics_and_stays_in_guard_rail` — `shift_date_once`
///   never panics / never overflows for arbitrary intervals and base dates,
///   and any `Some` result stays inside the documented
///   `MIN_CALENDAR_YEAR..=MAX_CALENDAR_YEAR` (1900..=2200) guard rail
///   (No panic / no overflow).
#[cfg(test)]
mod parser_proptest {
    use super::shift_date;
    use agaric_store::recurrence_math::{days_in_month, shift_date_once};
    use chrono::{Datelike, Local, NaiveDate};
    use proptest::prelude::*;

    /// Documented loose guard-rail bounds from `parser.rs`
    /// (`MIN_CALENDAR_YEAR`/`MAX_CALENDAR_YEAR`). They are module-private
    /// consts, so we mirror them here; the property below would fail loudly
    /// if production widened the rail without updating this expectation.
    const GUARD_MIN_YEAR: i32 = 1900;
    const GUARD_MAX_YEAR: i32 = 2200;

    /// Arbitrary calendar date well inside the guard rail, so a single shift
    /// can't trivially fall off the edge for the monotonicity/clamp
    /// properties. (The "stays in guard rail / never panics" property uses a
    /// wider range to probe the edge intentionally.)
    fn arb_date_in_rail() -> impl Strategy<Value = NaiveDate> {
        (1950i32..=2150, 1u32..=12, 1u32..=31)
            .prop_filter_map("valid calendar date", |(y, m, d)| {
                NaiveDate::from_ymd_opt(y, m, d)
            })
    }

    /// Keyword intervals plus bounded `+N<unit>` intervals. Counts are kept
    /// small so a single shift stays inside the rail; the generator never
    /// emits a zero/negative count (the parser rejects those → `None`, which
    /// is its own contract and is covered by the table tests).
    fn arb_interval() -> impl Strategy<Value = String> {
        prop_oneof![
            Just("daily".to_string()),
            Just("weekly".to_string()),
            Just("monthly".to_string()),
            (1u32..=60).prop_map(|n| format!("+{n}d")),
            (1u32..=12).prop_map(|n| format!("+{n}w")),
            (1u32..=24).prop_map(|n| format!("+{n}m")),
            (1u32..=5).prop_map(|n| format!("+{n}y")),
        ]
    }

    /// Number of months implied by an interval string for
    /// `monthly`/`+Nm`/`+Ny`, or `None` for day/week intervals where no
    /// month-clamp applies.
    fn months_in_interval(interval: &str) -> Option<i64> {
        if interval == "monthly" {
            return Some(1);
        }
        let body = interval.strip_prefix('+').unwrap_or(interval);
        let (num, unit) = body.split_at(body.len().saturating_sub(1));
        let n: i64 = num.parse().ok()?;
        match unit {
            "m" => Some(n),
            "y" => Some(n * 12),
            _ => None,
        }
    }

    proptest! {
        /// Monotonicity: a successful single shift is strictly after the base
        /// date for every supported interval/mode. Day clamping (Jan-31 →
        /// Feb-28) never violates this because the destination month is
        /// always later than the source month.
        #[test]
        fn shift_once_strictly_monotonic(
            base in arb_date_in_rail(),
            interval in arb_interval(),
        ) {
            if let Some(next) = shift_date_once(base, &interval, None) {
                prop_assert!(
                    next > base,
                    "occurrence must be strictly after base: base={base} interval={interval} next={next}"
                );
            }
        }

        /// Month-end / sticky clamp: for `monthly`/`+Nm`/`+Ny`, the result is
        /// a valid calendar date whose day equals
        /// `min(anchor_day, days_in_destination_month)`. e.g. Jan-31 + 1m →
        /// Feb-28/29, never an overflow into March.
        #[test]
        fn shift_once_month_end_sticky_clamp(
            base in arb_date_in_rail(),
            interval in arb_interval(),
        ) {
            let Some(n_months) = months_in_interval(&interval) else {
                return Ok(()); // day/week intervals: no month clamp to check
            };
            if let Some(next) = shift_date_once(base, &interval, None) {
                // Result is always a real calendar date.
                prop_assert!(
                    NaiveDate::from_ymd_opt(next.year(), next.month(), next.day()).is_some(),
                    "result must be a valid date: {next}"
                );
                // Day is clamped to the destination month length.
                let dim = days_in_month(next.year(), next.month());
                prop_assert!(
                    next.day() <= dim,
                    "day must not exceed destination month length: next={next} dim={dim}"
                );
                // The destination month is exactly base-month + n_months
                // (mod 12), and the clamped day is min(base.day, dim).
                let total = i64::from(base.year()) * 12 + i64::from(base.month()) - 1 + n_months;
                let exp_month = u32::try_from(total.rem_euclid(12) + 1).unwrap();
                prop_assert_eq!(
                    next.month(), exp_month,
                    "destination month mismatch: base={} interval={} next={}",
                    base, interval, next
                );
                prop_assert_eq!(
                    next.day(),
                    base.day().min(dim),
                    "clamped day must be min(anchor_day, days_in_dest_month): base={} interval={} next={}",
                    base, interval, next
                );
            }
        }

        /// Leap-day handling: a Feb-29 anchor shifted by a whole number of
        /// years lands on Feb-29 when the target year is a leap year and
        /// Feb-28 otherwise — never March-01.
        #[test]
        fn leap_day_anchor_clamps_per_year(
            // Leap years in [1952, 2148] keep us inside the guard rail after
            // adding up to 5 years.
            leap_year in (1952i32..=2148).prop_filter("leap year", |y| {
                NaiveDate::from_ymd_opt(*y, 2, 29).is_some()
            }),
            years in 1u32..=5,
        ) {
            let base = NaiveDate::from_ymd_opt(leap_year, 2, 29).unwrap();
            let next = shift_date_once(base, &format!("+{years}y"), None)
                .expect("Feb-29 + whole years stays in rail");
            let target_year = leap_year + i32::try_from(years).unwrap();
            prop_assert_eq!(next.year(), target_year, "year mismatch");
            prop_assert_eq!(next.month(), 2u32, "must stay in February, not roll to March");
            let target_is_leap = NaiveDate::from_ymd_opt(target_year, 2, 29).is_some();
            let exp_day = if target_is_leap { 29 } else { 28 };
            prop_assert_eq!(
                next.day(), exp_day,
                "Feb-29 anchor must clamp to {} in {} (leap={})",
                exp_day, target_year, target_is_leap
            );
        }

        /// End-condition termination: the `++` mode keeps shifting from the
        /// original date until the result passes `today`, bounded by a
        /// 10 000-iteration safety budget. It must ALWAYS terminate (this
        /// `prop_assert` is only reachable if the call returned) and, on
        /// success, yield a date strictly after `today`. Overflow / budget
        /// exhaustion surface as `Err`, never an infinite loop and never a
        /// stale past date.
        #[test]
        fn plus_plus_always_terminates_and_respects_bound(
            base in arb_date_in_rail(),
            // Small, frequent intervals so a near-`today` base catches up
            // within the budget; large multi-year intervals are exercised by
            // the table/unit tests and may legitimately hit the rail (Err).
            interval in prop_oneof![
                Just("++daily".to_string()),
                Just("++weekly".to_string()),
                Just("++monthly".to_string()),
                (1u32..=30).prop_map(|n| format!("++{n}d")),
            ],
        ) {
            let date_str = base.format("%Y-%m-%d").to_string();
            // The mere fact that this returns proves termination (no hang).
            // The `++` arm's other outcomes — `Ok(None)` (parse miss) and
            // `Err` (single-step overflow / 10 000-iteration cap exceeded) —
            // are the documented non-success channels and need no assertion
            // here beyond "the call returned at all".
            let today = Local::now().date_naive();
            if let Ok(Some(out)) = shift_date(&date_str, &interval, None) {
                let parsed = NaiveDate::parse_from_str(&out, "%Y-%m-%d")
                    .expect("`++` output is a YYYY-MM-DD date");
                prop_assert!(
                    parsed > today,
                    "`++` success must be strictly after today: out={out} today={today}"
                );
            }
        }

        /// No panic / no overflow + guard rail across ALL arms
        /// (`daily`/`weekly`/`monthly`/`+Nd`/`+Nw`/`+Nm`/`+Ny`): every arm now
        /// uses `checked_*` arithmetic and enforces the documented
        /// `MIN_CALENDAR_YEAR..=MAX_CALENDAR_YEAR` guard rail (the day/week arms
        /// via `shift_by_days` + `in_calendar_rail`, the month/year arms via
        /// `shift_by_months`). So for *any* arm `shift_date_once` must NEVER
        /// panic — even for pathological huge counts that would overflow the
        /// underlying date/i64 math if unchecked — and any `Some` result must
        /// land inside the guard rail.
        ///
        /// #1899 widened this property: the day/week/monthly arms used to be
        /// excluded because they were unguarded (panic on overflow + guard-rail
        /// leak — see `day_week_month_arms_unguarded_bug_1887`). They are now
        /// guarded, so this property covers them.
        #[test]
        fn shift_once_all_arms_never_panic_and_stay_in_rail(
            base in (1900i32..=2200, 1u32..=12, 1u32..=31).prop_filter_map(
                "valid date", |(y, m, d)| NaiveDate::from_ymd_opt(y, m, d),
            ),
            // Valid bounded intervals across every arm, edge counts, and
            // pathological huge counts that must be rejected by the checked
            // arithmetic + calendar-year guard (→ `None`), never a panic. The
            // day/week pathological counts (`+Nd`/`+Nw`, including `n * 7`
            // overflow) exercise the fix directly.
            interval in prop_oneof![
                // Keyword arms.
                Just("daily".to_string()),
                Just("weekly".to_string()),
                Just("monthly".to_string()),
                // Bounded explicit-count arms.
                (1u32..=120).prop_map(|n| format!("+{n}d")),
                (1u32..=60).prop_map(|n| format!("+{n}w")),
                (1u32..=24).prop_map(|n| format!("+{n}m")),
                (1u32..=5).prop_map(|n| format!("+{n}y")),
                // Pathological huge counts: every arm must return `None`, never
                // panic. The day/week ones probe the chrono `TimeDelta`
                // overflow and the `n * 7` i64 overflow paths.
                Just("+99999999d".to_string()),
                Just("+99999999w".to_string()),
                Just("+99999999y".to_string()),
                Just("+99999999m".to_string()),
                (1u64..=u64::MAX).prop_map(|n| format!("+{n}d")),
                (1u64..=u64::MAX).prop_map(|n| format!("+{n}w")),
                (1u64..=u64::MAX).prop_map(|n| format!("+{n}m")),
                (1u64..=u64::MAX).prop_map(|n| format!("+{n}y")),
            ],
        ) {
            // Must not panic — the call itself is the assertion. Catching the
            // value lets us also check the guard rail when it returns Some.
            if let Some(next) = shift_date_once(base, &interval, None) {
                prop_assert!(
                    (GUARD_MIN_YEAR..=GUARD_MAX_YEAR).contains(&next.year()),
                    "result year must stay in guard rail [{GUARD_MIN_YEAR}, {GUARD_MAX_YEAR}]: next={next} interval={interval}"
                );
            }
        }

        /// No panic on arbitrary malformed/garbage interval text: regardless
        /// of what the rule string contains, parsing it must never panic. The
        /// counts here are kept small enough that the (unguarded) `d`/`w`
        /// arms cannot overflow, so this property is about *parse-shape*
        /// robustness, not the arithmetic guard rail.
        #[test]
        fn shift_once_arbitrary_text_never_panics(
            base in arb_date_in_rail(),
            interval in "\\+?[0-9]{0,4}[a-z]?",
        ) {
            // The call returning at all (Some or None) proves no panic.
            let _ = shift_date_once(base, &interval, None);
        }
    }

    /// REGRESSION / BUG REPRODUCTION.
    ///
    /// These property tests discovered a real production bug in
    /// `parser.rs::shift_date_once`: originally only the `+Nm`/`+Ny` arms (via
    /// `shift_by_months`) used `checked_*` arithmetic and enforced the
    /// `MIN_CALENDAR_YEAR..=MAX_CALENDAR_YEAR` guard rail. The
    /// `daily`/`weekly`/`monthly`/`+Nd`/`+Nw` arms did NOT, violating two
    /// documented module invariants:
    ///
    /// 1. **Panic on overflow** — the `d`/`w` arms computed
    ///    `base + chrono::Duration::days(..)` with the *unchecked* `+`
    ///    operator, so a large day/week count panicked with
    ///    `NaiveDate + TimeDelta overflowed` instead of returning `None`
    ///    (the module's documented "returns `None` if … overflows" /
    ///    "never panics" contract).
    /// 2. **Guard-rail leak** — the `d`/`w`/`monthly` arms could return a date
    ///    outside `[1900, 2200]` instead of `None`:
    ///    * `1900-01-01 +20000w` → `Some(2283-04-23)` (should be `None`),
    ///    * `2200-12-01 monthly` → `Some(2201-01-01)` (should be `None`).
    ///
    /// #1899 guarded those arms (`shift_by_days` + `in_calendar_rail`,
    /// mirroring `shift_by_months`), so this test now PASSES un-ignored.
    #[test]
    fn day_week_month_arms_unguarded_bug_1887() {
        // Guard-rail leak via the week arm (no panic, just an out-of-rail
        // date):
        assert_eq!(
            shift_date_once(NaiveDate::from_ymd_opt(1900, 1, 1).unwrap(), "20000w", None),
            None,
            "EXPECTED: +20000w from 1900-01-01 should return None (out of [1900,2200] rail); \
             currently returns Some(2283-04-23)."
        );

        // Guard-rail leak via the `monthly` keyword arm:
        assert_eq!(
            shift_date_once(
                NaiveDate::from_ymd_opt(2200, 12, 1).unwrap(),
                "monthly",
                None
            ),
            None,
            "EXPECTED: monthly from 2200-12-01 should return None (rolls to 2201, out of rail); \
             currently returns Some(2201-01-01)."
        );

        // Overflow panic: an astronomically large day count must return
        // None, not panic with `NaiveDate + TimeDelta overflowed`.
        assert_eq!(
            shift_date_once(
                NaiveDate::from_ymd_opt(2000, 1, 1).unwrap(),
                "+9999999999d",
                None
            ),
            None,
            "EXPECTED: an overflowing day count should return None, not panic"
        );
    }
}
