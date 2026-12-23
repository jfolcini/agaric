//! Async recurrence flow: when a task transitions to DONE, read its repeat
//! properties, evaluate end conditions, and create the next sibling occurrence.

use crate::materializer::Materializer;
#[cfg(test)]
use agaric_store::pagination::NULL_POSITION_SENTINEL;
#[cfg(test)]
use sqlx::SqlitePool;

/// Handle recurrence when a task transitions to DONE.
///
/// This checks for a `repeat` property on the block and, if present:
/// 1. Pre-computes shifted dates for end-condition checks
/// 2. Evaluates end conditions (`repeat-until`, `repeat-count`/`repeat-seq`)
/// 3. Creates a new sibling block with TODO state and shifted dates
/// 4. Copies recurrence properties to the new block
///
/// Returns `Ok(true)` if a sibling was created, `Ok(false)` if recurrence
/// was skipped (no repeat rule, end condition met, no date to shift).
///
/// # Concurrency
///
/// All property/counter reads run inside a single `BEGIN IMMEDIATE`
/// transaction so the read-then-increment chain is serialized against
/// concurrent DONE clicks on the same recurring block. Without the
/// IMMEDIATE wrapper, two parallel transitions raced the read of
/// `repeat-seq` / `repeat-count` against the write of the new sibling
/// and could violate the end-condition guard or wedge two siblings into
/// the same position slot.
///
/// # Error handling
///
/// Property writes that fail inside the tx propagate via `?` instead of
/// being silently warn-logged. The IMMEDIATE tx then rolls back cleanly,
/// leaving no partial sibling, no stranded op-log entries, and no half-
/// dispatched materializer tasks. Validation failures (e.g. a corrupt
/// `repeat-until` value that can't round-trip through
/// `set_property_in_tx`) surface to the caller instead of being hidden.
#[cfg(test)] // production path uses `handle_recurrence_in_tx`.
pub(crate) async fn handle_recurrence(
    pool: &SqlitePool,
    device_id: &str,
    materializer: &Materializer,
    block_id: &str,
) -> Result<bool, agaric_core::error::AppError> {
    // Open BEGIN IMMEDIATE up front so every property read below
    // and the sibling creation/property writes downstream all run inside
    // the same serialized write transaction. Two concurrent DONE clicks
    // on the same recurring block now queue at the SQLite write lock
    // instead of racing the read-then-increment chain on the bare pool.
    //
    // CommandTx couples commit + post-commit dispatch. The
    // previous hand-rolled warn included `new_block_id` as an extra
    // context field; with `commit_and_dispatch`'s
    // `Materializer::dispatch_commit` the warn now logs `op_type`,
    // `device_id`, `seq`, and `error` — the `(device_id, seq)` pair
    // uniquely identifies the op so the source block can still be
    // recovered via the op log.
    let mut tx = crate::db::CommandTx::begin_immediate(pool, "recurrence_handle").await?;
    let outcome = handle_recurrence_in_tx(&mut tx, materializer, device_id, block_id).await?;
    tx.commit_and_dispatch(materializer).await?;
    Ok(matches!(
        outcome,
        agaric_engine::recurrence::RecurrenceOutcome::Created(_)
    ))
}

/// Inner-tx variant of [`handle_recurrence`] for callers that already hold
/// a `CommandTx` and need the recurrence-sibling creation to run inside the
/// same write transaction (`set_todo_state_inner` wraps the state
/// change + timestamp writes + recurrence sibling creation in one tx so a
/// crash mid-sequence cannot leave a recurring task stuck).
///
/// The next occurrence gets a copy of the lines under the task. When they
/// cannot be copied it is made without them, and the log says why: completing
/// a task is never refused for them.
///
/// Returns what the completion did about the next occurrence. The caller is
/// responsible for committing the transaction and dispatching background work — this
/// function only enqueues op records via `tx.enqueue_background(...)`.
pub(crate) async fn handle_recurrence_in_tx(
    tx: &mut crate::db::CommandTx,
    materializer: &Materializer,
    device_id: &str,
    block_id: &str,
) -> Result<agaric_engine::recurrence::RecurrenceOutcome, agaric_core::error::AppError> {
    // The recurrence-sibling core lives in `agaric_engine::recurrence`. This
    // shim keeps the `CommandTx` /
    // `Materializer` orchestration app-side: it forwards the open
    // transaction (a `CommandTx` derefs to `sqlx::Transaction`) to the
    // neutral core, then enqueues the returned op records on the tx so the
    // caller still drives commit + background dispatch exactly as before.
    // `tx` is `&mut CommandTx`, which `DerefMut`s to `sqlx::Transaction`; the
    // deref coercion happens at the call site so we pass `tx` directly rather
    // than an explicit `&mut **tx` (clippy::explicit_auto_deref).
    let (outcome, ops) = agaric_engine::recurrence::build_recurrence_sibling_in_tx(
        tx,
        materializer.loro_state(),
        device_id,
        block_id,
    )
    .await?;
    for op in ops {
        tx.enqueue_background(op);
    }
    if let agaric_engine::recurrence::RecurrenceOutcome::Created(next_id) = &outcome {
        let copy = crate::commands::pages::copy_lines_to_next_occurrence_in_tx(
            tx,
            materializer,
            device_id,
            block_id,
            next_id,
        );
        if let Err(why) = Box::pin(copy).await? {
            tracing::warn!(
                block_id,
                %why,
                "the next occurrence of a repeating task is made without its lines"
            );
        }
    }
    Ok(outcome)
}

#[cfg(test)]
mod counter_toctou_tests {
    //! Tests for the TOCTOU on counters and
    //! silent error swallowing in [`handle_recurrence`].
    //!
    //! `handle_recurrence_propagates_set_property_error` exercises:
    //!   we plant a corrupt `repeat-until` value directly into
    //!   `block_properties` (bypassing the validation in
    //!   `set_property_inner`) so that the copy-to-sibling call inside
    //!   `handle_recurrence` triggers `set_property_in_tx`'s ISO-date
    //!   validation. Pre-fix, the failure was warn-logged and the
    //!   sibling/op_log entries committed anyway; post-fix the IMMEDIATE
    //!   tx rolls back and the caller sees the error.
    //! - `handle_recurrence_atomic_under_concurrent_done` exercises the TOCTOU fix:
    //!   two concurrent `handle_recurrence` calls now serialize on the
    //!   IMMEDIATE write lock. The test asserts atomicity (every sibling
    //!   that exists is fully formed) and that no two siblings share a
    //!   position slot.
    use super::*;
    use crate::commands::{
        create_block_inner, get_properties_inner, set_due_date_inner, set_property_inner,
        set_todo_state_inner,
    };
    use crate::db::init_pool;
    use crate::materializer::Materializer;
    use agaric_store::pagination::BlockRow;
    use sqlx::SqlitePool;
    use std::path::PathBuf;
    use tempfile::TempDir;

    const DEV: &str = "test-device-h17";

    async fn test_pool() -> (SqlitePool, TempDir) {
        let dir = TempDir::new().unwrap();
        let db_path: PathBuf = dir.path().join("test.db");
        let pool = init_pool(&db_path).await.unwrap();
        (pool, dir)
    }

    async fn settle() {
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }

    /// Find TODO siblings (the recurrence-created sibling has todo_state=TODO,
    /// distinct from the original's DONE state).
    async fn find_todo_siblings(pool: &SqlitePool, original_id: &str) -> Vec<BlockRow> {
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
    async fn handle_recurrence_propagates_set_property_error() {
        // A corrupt value that bypasses the early end-condition
        // checks but trips `set_property_in_tx`'s validation in the
        // copy step must propagate via `?`. Pre-fix this was
        // warn-logged and swallowed, leaving a half-formed sibling
        // committed. Post-fix the error propagates via `?`, the
        // IMMEDIATE tx rolls back, and the caller sees the Err.
        //
        // Vehicle (with the `repeat` validator): a whitespace-only `repeat` value
        // Planted directly into `block_properties`, bypassing the
        // empty/whitespace guard in `set_property_inner`. The
        // recurrence flow reads `repeat = " "`, `shift_date(due, " ")`
        // returns `None` (no interval matches), so `reference_date`
        // Stays `None` and the ISO-shape check on `repeat-until`
        // never fires. The copy step then calls
        // `set_property_in_tx(..., "repeat", Some(" "))`, which the
        // empty/whitespace guard in `validate_set_property` rejects.
        //
        // Note: the previous vehicle (a corrupt `repeat-until` value
        // like `"not-a-date"`) no longer reaches the copy step because
        // Stops the recurrence early on a malformed
        // `repeat-until` (covered in `repeat_validation_tests`). We pick a
        // different corrupt vehicle here so this test continues to
        // Exercise the propagation path independently.
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        let block = create_block_inner(
            &pool,
            DEV,
            &mat,
            "content".into(),
            "task with corrupt repeat".into(),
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
        settle().await;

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
        settle().await;

        // Plant a whitespace `repeat` directly, bypassing the
        // empty/whitespace guard in `set_property_inner`. The
        // recurrence flow proceeds past the end-condition gates (no
        // `repeat-until`, no `repeat-count`, and `reference_date` is
        // `None` because `shift_date(due, " ")` returns `None`), then
        // the copy step's `set_property_in_tx` call rejects the
        // whitespace value_text.
        sqlx::query("INSERT INTO block_properties (block_id, key, value_text) VALUES (?, ?, ?)")
            .bind(&block.id)
            .bind("repeat")
            .bind(" ")
            .execute(&pool)
            .await
            .unwrap();

        // Snapshot op_log size BEFORE the failing handle_recurrence call so
        // we can assert no partial entries from this call survived rollback.
        let ops_before: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM op_log")
            .fetch_one(&pool)
            .await
            .unwrap();

        // Direct call to handle_recurrence — production normally invokes
        // this from set_todo_state_inner after flipping to DONE, but
        // calling directly keeps the assertion focused on this fn's
        // contract.
        let result = handle_recurrence(&pool, DEV, &mat, block.id.as_str()).await;

        assert!(
            result.is_err(),
            "handle_recurrence should propagate the set_property_in_tx validation error, got {result:?}"
        );
        let err = result.unwrap_err();
        let msg = err.to_string();
        assert!(
            msg.contains("set_property.value_text.empty") || msg.contains("empty"),
            "error should be the empty/whitespace value_text rejection, got: {msg}"
        );

        // No new TODO sibling: the IMMEDIATE tx rolled back the
        // create_block_in_tx + property-set ops together.
        let siblings = find_todo_siblings(&pool, block.id.as_str()).await;
        assert_eq!(
            siblings.len(),
            0,
            "no recurrence sibling should be created when set_property_in_tx fails — got {} sibling(s)",
            siblings.len()
        );

        // No partial op_log entries from this call survived rollback.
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

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn handle_recurrence_atomic_under_concurrent_done() {
        // Two `handle_recurrence` calls running concurrently against
        // the same recurring block must serialize on the IMMEDIATE write
        // lock. Each transaction either commits a fully-formed sibling
        // (with all expected properties) or rolls back entirely — no
        // half-formed siblings, no two siblings sharing a position slot.
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        // Parent so siblings share a parent_id and the position
        // computation has a meaningful scope.
        let parent = create_block_inner(
            &pool,
            DEV,
            &mat,
            "page".into(),
            "parent page".into(),
            None,
            None,
        )
        .await
        .unwrap();
        mat.flush_background().await.unwrap();
        settle().await;

        let block = create_block_inner(
            &pool,
            DEV,
            &mat,
            "content".into(),
            "concurrent recurring task".into(),
            Some(parent.id.clone()),
            Some(1),
        )
        .await
        .unwrap();
        mat.flush_background().await.unwrap();
        settle().await;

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
        settle().await;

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
        settle().await;

        set_property_inner(
            &pool,
            DEV,
            &mat,
            block.id.as_str().into(),
            "repeat".into(),
            Some("daily".into()),
            None,
            None,
            None,
            None,
            None,
        )
        .await
        .unwrap();
        mat.flush_background().await.unwrap();
        settle().await;

        // We deliberately skip flipping the original to DONE here:
        // production wires this through `set_todo_state_inner`, which
        // would itself invoke `handle_recurrence` once and pre-create a
        // sibling, polluting the concurrent-only-paths assertion below.
        // Calling `handle_recurrence` directly against the TODO block
        // is sufficient — the function inspects the `repeat` property
        // and the original's date columns; it does not gate on
        // `todo_state` itself.
        //
        // Snapshot any pre-existing siblings (none expected, but guard
        // against environment leakage from earlier setup ops).
        let pre_siblings = find_todo_siblings(&pool, block.id.as_str()).await;
        assert_eq!(
            pre_siblings.len(),
            0,
            "no pre-existing TODO siblings should exist before concurrent calls"
        );

        // Spawn two concurrent calls. With BEGIN IMMEDIATE, both queue at
        // the SQLite write lock and run sequentially; without it (the
        // pre-fix bare-pool reads), they would have raced the
        // read-then-increment chain.
        let pool_a = pool.clone();
        let pool_b = pool.clone();
        let mat_a = mat.clone();
        let mat_b = mat.clone();
        let id_a = block.id.clone();
        let id_b = block.id.clone();
        let (r_a, r_b) = tokio::join!(
            async move { handle_recurrence(&pool_a, DEV, &mat_a, id_a.as_str()).await },
            async move { handle_recurrence(&pool_b, DEV, &mat_b, id_b.as_str()).await },
        );

        // At least one call must have succeeded; if either errored, that
        // Tx rolled back cleanly (invariant).
        assert!(
            r_a.is_ok() || r_b.is_ok(),
            "at least one concurrent handle_recurrence call must succeed; got r_a={r_a:?} r_b={r_b:?}"
        );

        let siblings = find_todo_siblings(&pool, block.id.as_str()).await;

        // With IMMEDIATE serialization, each call independently passes the
        // end-condition guard (no repeat-count is set on the original) and
        // creates one sibling, so we expect at most one sibling per
        // successful call. Pre-fix, racing reads against writes could
        // also wedge two siblings into the same position slot — that
        // collision is what we explicitly assert against below.
        let succeeded = usize::from(r_a.is_ok()) + usize::from(r_b.is_ok());
        assert!(
            siblings.len() <= succeeded,
            "sibling count ({}) must not exceed number of successful concurrent calls ({succeeded})",
            siblings.len(),
        );

        // Atomicity invariant: every committed sibling has
        // the full set of recurrence properties — IMMEDIATE rollback
        // means we never observe a half-formed sibling.
        for sibling in &siblings {
            let props = get_properties_inner(&pool, sibling.id.clone())
                .await
                .unwrap();
            let has_repeat = props.iter().any(|p| p.key == "repeat");
            let has_origin = props.iter().any(|p| p.key == "repeat-origin");
            let has_todo = sibling.todo_state.as_deref() == Some("TODO");
            assert!(
                has_repeat && has_origin && has_todo,
                "sibling {} is missing recurrence properties (repeat={has_repeat}, origin={has_origin}, todo={has_todo}) — partial commit observed",
                sibling.id,
            );
        }

        // No two siblings (or any living block under the same parent)
        // share a position slot — the IMMEDIATE-tx serialization plus
        // MAX(position)+1 guarantee distinct slots.
        let positions: Vec<i64> = sqlx::query_scalar(
            "SELECT position FROM blocks \
             WHERE parent_id = ? AND deleted_at IS NULL AND position IS NOT NULL \
             AND position != ?",
        )
        .bind(&parent.id)
        .bind(NULL_POSITION_SENTINEL)
        .fetch_all(&pool)
        .await
        .unwrap();
        let mut deduped = positions.clone();
        deduped.sort_unstable();
        deduped.dedup();
        assert_eq!(
            positions.len(),
            deduped.len(),
            "concurrent recurrence siblings duplicated a position slot: {positions:?}"
        );

        // Distinct sibling identities (`never duplicates the same seq` in
        // the spec): each successful call appended its own create-block
        // op and produced its own sibling block id, even if they share
        // repeat-seq values (the original's repeat-seq is not updated).
        let sibling_ids: std::collections::HashSet<_> =
            siblings.iter().map(|s| s.id.clone()).collect();
        assert_eq!(
            sibling_ids.len(),
            siblings.len(),
            "siblings have duplicate ids — concurrent ops collided"
        );

        mat.shutdown();
    }
}

#[cfg(test)]
mod repeat_validation_tests {
    //! Tests for items (`repeat-seq` is gated on
    //! `repeat-count`) and (`repeat-until` lex-compare must
    //! validate ISO date shape) in [`handle_recurrence`].
    //!
    //! is documentation-only; no behavioural change. The single
    //!   test here pins the existing gated behaviour so the doc
    //!   comment in `handle_recurrence_in_tx` cannot drift away from
    //!   the code: a `repeat-seq` value set on the origin without a
    //!   `repeat-count` does NOT carry forward to the recurrence
    //!   sibling — the engine intentionally treats the lone seq as a
    //!   one-shot annotation and freezes the counter.
    //! fixes a bug where the lex compare on `repeat-until`
    //!   silently let recurrence continue past the deadline when the
    //!   stored value carried a timestamp suffix (e.g.
    //! `"2025-12-31T23:59:59Z"`). The four tests exercise the
    //!   four code paths: valid past, valid future, malformed
    //!   timestamp suffix, and empty string.
    use super::*;
    use crate::commands::{
        create_block_inner, get_properties_inner, set_due_date_inner, set_property_inner,
        set_todo_state_inner,
    };
    use crate::db::init_pool;
    use crate::materializer::Materializer;
    use agaric_store::pagination::BlockRow;
    use sqlx::SqlitePool;
    use std::path::PathBuf;
    use tempfile::TempDir;

    const DEV: &str = "test-device-l99-l100";

    async fn test_pool() -> (SqlitePool, TempDir) {
        let dir = TempDir::new().unwrap();
        let db_path: PathBuf = dir.path().join("test.db");
        let pool = init_pool(&db_path).await.unwrap();
        (pool, dir)
    }

    async fn settle() {
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }

    /// Find TODO siblings (the recurrence-created sibling has todo_state=TODO,
    /// distinct from the original's DONE state). Mirrors the helper in
    /// `counter_toctou_tests` so each test module is self-contained.
    async fn find_todo_siblings(pool: &SqlitePool, original_id: &str) -> Vec<BlockRow> {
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

    /// Helper: create a TODO block with the given due_date and a
    /// `repeat=daily` rule. Returns the new block's id. Used by every
    /// Test to keep the setup boilerplate compact.
    async fn make_recurring_block(pool: &SqlitePool, mat: &Materializer, due: &str) -> String {
        let block = create_block_inner(pool, DEV, mat, "content".into(), "task".into(), None, None)
            .await
            .unwrap();
        mat.flush_background().await.unwrap();

        set_todo_state_inner(
            pool,
            DEV,
            mat,
            block.id.as_str().into(),
            Some("TODO".into()),
        )
        .await
        .unwrap();
        mat.flush_background().await.unwrap();
        settle().await;

        set_due_date_inner(pool, DEV, mat, block.id.as_str().into(), Some(due.into()))
            .await
            .unwrap();
        mat.flush_background().await.unwrap();
        settle().await;

        set_property_inner(
            pool,
            DEV,
            mat,
            block.id.as_str().into(),
            "repeat".into(),
            Some("daily".into()),
            None,
            None,
            None,
            None,
            None,
        )
        .await
        .unwrap();
        mat.flush_background().await.unwrap();
        settle().await;

        block.id.into_string()
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn repeat_seq_not_incremented_without_repeat_count() {
        // Pins the gated behaviour described in the doc comment
        // above the `if let Some(count) = repeat_count` block in
        // `handle_recurrence_in_tx`. A `repeat-seq` set on the origin
        // without `repeat-count` is intentionally NOT propagated to
        // the recurrence sibling — the engine treats the seed as a
        // one-shot annotation and freezes the counter. If a future
        // change "fixes" this by always bumping `repeat-seq`, this
        // test will fail and the author will be forced to revisit the
        // Doc comment +.
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        // Origin: due=2025-06-15 + daily → shifted ref 2025-06-16.
        // No `repeat-until` so the check is a no-op here.
        let id = make_recurring_block(&pool, &mat, "2025-06-15").await;

        // Set `repeat-seq` on the origin WITHOUT setting
        // `repeat-count`. Use the normal API path so we exercise the
        // same code that a user/MCP tool would.
        set_property_inner(
            &pool,
            DEV,
            &mat,
            id.clone().into(),
            "repeat-seq".into(),
            None,
            Some(3.0),
            None,
            None,
            None,
            None,
        )
        .await
        .unwrap();
        mat.flush_background().await.unwrap();
        settle().await;

        let created = handle_recurrence(&pool, DEV, &mat, &id).await.unwrap();
        assert!(
            created,
            "recurrence should create a sibling when no end condition fires (no repeat-count, no repeat-until past deadline)"
        );
        mat.flush_background().await.unwrap();
        settle().await;

        let siblings = find_todo_siblings(&pool, &id).await;
        assert_eq!(siblings.len(), 1, "expected exactly one TODO sibling");
        let sibling = &siblings[0];
        let props = get_properties_inner(&pool, sibling.id.clone())
            .await
            .unwrap();

        let has_seq = props.iter().any(|p| p.key == "repeat-seq");
        let has_count = props.iter().any(|p| p.key == "repeat-count");
        assert!(
            !has_seq,
            "sibling must NOT carry `repeat-seq` when origin has no `repeat-count`. \
             props = {:?}",
            props.iter().map(|p| p.key.clone()).collect::<Vec<_>>()
        );
        assert!(
            !has_count,
            "sanity: sibling must not carry `repeat-count` either. \
             props = {:?}",
            props.iter().map(|p| p.key.clone()).collect::<Vec<_>>()
        );

        mat.shutdown();
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn repeat_until_valid_iso_date_stops_recurrence_when_past() {
        // With a valid ISO `repeat-until` strictly less than the
        // shifted reference date, recurrence must stop (Ok(false)) and
        // not create a sibling. This is the unmodified behaviour from before the `repeat`
        // validator for valid input — the new validator must not
        // regress it.
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        // Origin: due=2025-12-31 + daily → shifted ref 2026-01-01.
        let id = make_recurring_block(&pool, &mat, "2025-12-31").await;

        // Plant a valid ISO `repeat-until` that's strictly in the
        // past of the shifted ref. We use a direct INSERT to keep the
        // setup symmetric with the malformed-input tests below.
        sqlx::query("INSERT INTO block_properties (block_id, key, value_date) VALUES (?, ?, ?)")
            .bind(&id)
            .bind("repeat-until")
            .bind("2024-01-01")
            .execute(&pool)
            .await
            .unwrap();

        let created = handle_recurrence(&pool, DEV, &mat, &id).await.unwrap();
        assert!(
            !created,
            "valid past `repeat-until` must stop recurrence (shifted ref 2026-01-01 > 2024-01-01)"
        );

        let siblings = find_todo_siblings(&pool, &id).await;
        assert_eq!(
            siblings.len(),
            0,
            "no sibling expected when `repeat-until` end condition fires"
        );

        mat.shutdown();
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn repeat_until_valid_iso_date_continues_recurrence_when_within() {
        // With a valid ISO `repeat-until` strictly greater than
        // the shifted reference date, recurrence must continue
        // (Ok(true)) and create a sibling. Pinning this protects
        // against an over-eager validator that might reject the lex
        // path entirely.
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        // Origin: due=2023-12-31 + daily → shifted ref 2024-01-01.
        let id = make_recurring_block(&pool, &mat, "2023-12-31").await;

        sqlx::query("INSERT INTO block_properties (block_id, key, value_date) VALUES (?, ?, ?)")
            .bind(&id)
            .bind("repeat-until")
            .bind("2025-12-31")
            .execute(&pool)
            .await
            .unwrap();

        let created = handle_recurrence(&pool, DEV, &mat, &id).await.unwrap();
        assert!(
            created,
            "valid future `repeat-until` must allow recurrence (shifted ref 2024-01-01 < 2025-12-31)"
        );

        let siblings = find_todo_siblings(&pool, &id).await;
        assert_eq!(
            siblings.len(),
            1,
            "exactly one sibling expected when end condition does not fire"
        );

        mat.shutdown();
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn repeat_until_with_timestamp_suffix_stops_recurrence() {
        // A malformed `repeat-until` like "2025-12-31T23:59:59Z"
        // would slip past the pre-fix lex compare — `T` (0x54) is
        // greater than `-` (0x2D), so any YYYY-MM-DD `ref_date` lex-
        // compares *less than* the timestamp-suffixed value, and
        // recurrence would incorrectly continue past the intended
        // deadline indefinitely.
        //
        // Post-fix, `is_valid_iso_date` rejects the value (length 20
        // != 10) and the recurrence stops loudly with a tracing warn
        // and Ok(false). We do not assert on the warn line itself
        // (no log capture infrastructure here); the Ok(false) +
        // no-sibling pair is sufficient regression protection.
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        // Origin: due=2023-12-31 + daily → shifted ref 2024-01-01.
        // Pre-fix: "2024-01-01" < "2025-12-31T23:59:59Z" lex, so
        // recurrence would have proceeded and created a sibling.
        let id = make_recurring_block(&pool, &mat, "2023-12-31").await;

        sqlx::query("INSERT INTO block_properties (block_id, key, value_date) VALUES (?, ?, ?)")
            .bind(&id)
            .bind("repeat-until")
            .bind("2025-12-31T23:59:59Z")
            .execute(&pool)
            .await
            .unwrap();

        let created = handle_recurrence(&pool, DEV, &mat, &id).await.unwrap();
        assert!(
            !created,
            "malformed `repeat-until` (timestamp suffix) must stop recurrence once `repeat` is validated"
        );

        let siblings = find_todo_siblings(&pool, &id).await;
        assert_eq!(
            siblings.len(),
            0,
            "no sibling expected when `repeat-until` is malformed"
        );

        mat.shutdown();
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn repeat_until_empty_string_stops_recurrence() {
        // (defensive): an empty `repeat-until` is rejected by
        // the ISO-shape validator (length != 10). Recurrence stops
        // loudly rather than treating "" as a non-date that lex-
        // compares wrong against any real shifted date. This is
        // Belt-and-suspenders coverage — the empty-text guard in
        // `set_property_inner` would normally prevent an empty value
        // from being written via the public API, but planting
        // directly into block_properties bypasses that and the
        // recurrence path needs its own defense.
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        let id = make_recurring_block(&pool, &mat, "2023-12-31").await;

        sqlx::query("INSERT INTO block_properties (block_id, key, value_date) VALUES (?, ?, ?)")
            .bind(&id)
            .bind("repeat-until")
            .bind("")
            .execute(&pool)
            .await
            .unwrap();

        let created = handle_recurrence(&pool, DEV, &mat, &id).await.unwrap();
        assert!(
            !created,
            "empty `repeat-until` must stop recurrence (defensive)"
        );

        let siblings = find_todo_siblings(&pool, &id).await;
        assert_eq!(
            siblings.len(),
            0,
            "no sibling expected for empty `repeat-until`"
        );

        mat.shutdown();
    }

    // --- #1547: shifted-date carry / invalid-shifted-date rollback ---

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn recurrence_sibling_carries_shifted_due_date() {
        // #1547 (normal path): a plain `daily` recurrence must produce a
        // sibling that CARRIES the shifted due_date — never a dateless
        // sibling. Pre-fix the date was written by a branch that could
        // silently skip; this pins that the date is present and correct so
        // the rollback change below cannot regress the happy path.
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());

        // Origin: due=2025-06-15 + daily → shifted due 2025-06-16.
        let id = make_recurring_block(&pool, &mat, "2025-06-15").await;

        let created = handle_recurrence(&pool, DEV, &mat, &id).await.unwrap();
        assert!(
            created,
            "daily recurrence with no end condition must create a sibling"
        );
        mat.flush_background().await.unwrap();
        settle().await;

        let siblings = find_todo_siblings(&pool, &id).await;
        assert_eq!(siblings.len(), 1, "expected exactly one TODO sibling");
        let sibling = &siblings[0];
        assert_eq!(
            sibling.due_date.as_deref(),
            Some("2025-06-16"),
            "sibling must carry the shifted due_date, not be dateless (#1547)"
        );

        mat.shutdown();
    }
}
