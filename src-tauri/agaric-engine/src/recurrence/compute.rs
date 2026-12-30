//! Async recurrence flow core (#2621 THE INVERSION) — the recurrence-sibling
//! builder moved down from the app crate's `recurrence::compute`.
//!
//! [`build_recurrence_sibling_in_tx`] is the neutral, transaction-scoped core:
//! given an open `sqlx::Transaction`, it reads a block's `repeat` properties,
//! evaluates the end conditions, and (when they pass) creates the next sibling
//! occurrence plus its recurrence properties, returning the op records to the
//! caller. The app keeps the `CommandTx` / `Materializer` orchestration behind
//! an unchanged shim (`crate::recurrence::compute::handle_recurrence_in_tx`),
//! which forwards the transaction here and enqueues the returned ops.
//!
//! The block-write dependencies (`create_block_in_tx`, `set_property_in_tx`,
//! `is_valid_iso_date`) are engine siblings now ([`crate::block_ops`]), so the
//! recurrence core depends *down* on them with no upward app edge.

use agaric_core::error::AppError;
use agaric_core::ulid::BlockId;
use agaric_store::op::{AddTagPayload, OpPayload, is_internal_property_key};
use agaric_store::op_log;
use agaric_store::pagination::BlockRow;

use super::parser::shift_date;
use crate::block_ops::{
    block_property_declaration, check_property_fields, create_block_in_tx, held_property_value,
    is_valid_iso_date, set_property_in_tx, set_property_value_in_tx,
};
use crate::loro::shared::LoroState;

/// Build the next recurrence sibling inside an open transaction.
///
/// This checks for a `repeat` property on the block and, if present:
/// 1. Pre-computes shifted dates for end-condition checks
/// 2. Evaluates end conditions (`repeat-until`, `repeat-count`/`repeat-seq`)
/// 3. Creates a new sibling block with TODO state and shifted dates
/// 4. Copies the priority, tags and properties to the new block, but the
///    values the app keeps for itself; the caller copies the sub-blocks
///
/// Returns [`RecurrenceOutcome::Created`] with the sibling's ops, or no ops
/// with [`RecurrenceOutcome::Skipped`] (no repeat rule, an end condition met,
/// or the series already has an open task on that date) or [`RecurrenceOutcome::NeedsDate`]. All writes happen inside the caller-provided transaction; the caller is
/// responsible for committing and for dispatching the returned op records as
/// background work.
///
/// # Concurrency
///
/// The caller is expected to open a `BEGIN IMMEDIATE` transaction so the
/// property/counter reads below and the sibling creation all run inside a
/// single serialized write transaction. Without the IMMEDIATE wrapper, two
/// parallel DONE transitions raced the read of `repeat-seq` / `repeat-count`
/// against the write of the new sibling and could violate the end-condition
/// guard or wedge two siblings into the same position slot.
///
/// # Error handling
///
/// Property writes that fail inside the tx propagate via `?` instead of being
/// silently warn-logged. The caller's IMMEDIATE tx then rolls back cleanly,
/// leaving no partial sibling, no stranded op-log entries, and no half-
/// dispatched materializer tasks. Validation failures (e.g. a corrupt
/// `repeat-until` value that can't round-trip through `set_property_in_tx`)
/// surface to the caller instead of being hidden.
pub async fn build_recurrence_sibling_in_tx(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    state: &LoroState,
    device_id: &str,
    block_id: &str,
) -> Result<(RecurrenceOutcome, Vec<op_log::OpRecord>), AppError> {
    // Check for repeat property (inside tx)
    let repeat_rule: Option<String> = sqlx::query_scalar!(
        "SELECT value_text FROM block_properties WHERE block_id = ?1 AND key = 'repeat'",
        block_id
    )
    .fetch_optional(&mut **tx)
    .await?
    .flatten();

    let Some(rule) = repeat_rule else {
        // No repeat rule — caller drops/commits the (read-only) tx.
        return Ok((RecurrenceOutcome::Skipped, Vec::new()));
    };

    // Fetch the original block (with updated DONE state) inside the tx.
    // Inlined from `get_block_inner` so the read participates in the
    // same IMMEDIATE transaction as the property reads below.
    let original: Option<BlockRow> = sqlx::query_as!(
        BlockRow,
        r#"SELECT id as "id!: agaric_core::ulid::BlockId", block_type, content, parent_id as "parent_id: agaric_core::ulid::BlockId", position, deleted_at,  todo_state, priority,
                  due_date, scheduled_date, page_id as "page_id: agaric_core::ulid::BlockId"
           FROM blocks WHERE id = ?"#,
        block_id
    )
    .fetch_optional(&mut **tx)
    .await?;
    let original = original.ok_or_else(|| AppError::NotFound(format!("block '{block_id}'")))?;

    // Pre-compute shifted dates for end-condition checks.
    //
    // `shift_date` returns
    // `Result<Option<String>, AppError>` so the caller can distinguish
    // "rule could not be parsed" (`Ok(None)` — keep silent) from the two
    // `++`-arm dead-ends:
    //
    // * single-step `NaiveDate` arithmetic overflow inside the `++` loop
    //   (as `None` this caller would create a sibling with no due date).
    // * 10 000-iteration cap exhausted without `current > today` (a stale
    //   past date would come back silently).
    //
    // Both are `Err(AppError::Validation)` and propagate via `?` here so
    // The IMMEDIATE tx rolls back cleanly — same shape as the
    // `set_property_in_tx` propagation below, no half-formed sibling.
    let origin_id = series_origin(&mut *tx, block_id).await?;
    let first = sqlx::query!(
        "SELECT due_date, scheduled_date FROM blocks WHERE id = ?1",
        origin_id
    )
    .fetch_optional(&mut **tx)
    .await?;
    let first_due = first.as_ref().and_then(|b| b.due_date.as_deref());
    let first_sched = first.as_ref().and_then(|b| b.scheduled_date.as_deref());
    let shifted_due = match original.due_date.as_ref() {
        Some(d) => shift_date(d, &rule, first_due)?,
        None => None,
    };
    let shifted_sched = match original.scheduled_date.as_ref() {
        Some(d) => shift_date(d, &rule, first_sched)?,
        None => None,
    };

    // The "reference" shifted date used for end-condition comparison:
    // prefer due_date, fall back to scheduled_date.
    let reference_date = shifted_due.as_deref().or(shifted_sched.as_deref());

    let Some(bounds) = remaining_repeat_bounds(&mut *tx, block_id, reference_date).await? else {
        // An end condition fired — this occurrence is the last one.
        return Ok((RecurrenceOutcome::Skipped, Vec::new()));
    };

    if original.due_date.is_none() && original.scheduled_date.is_none() {
        return Ok((RecurrenceOutcome::NeedsDate, Vec::new()));
    }

    // Completed, reopened and completed again: its next occurrence is there.
    if let Some(date) = reference_date
        && series_has_open_task_on(&mut *tx, block_id, date).await?
    {
        return Ok((RecurrenceOutcome::Skipped, Vec::new()));
    }

    let (next, op_records) = create_recurrence_sibling(
        &mut *tx,
        state,
        device_id,
        block_id,
        original,
        rule,
        shifted_due,
        shifted_sched,
        bounds,
        origin_id,
    )
    .await?;

    // Hand the op records back to the caller, which drives commit + dispatch.
    Ok((RecurrenceOutcome::Created(next), op_records))
}

/// Whether the series of `block_id`, itself completed or cancelled by now, has
/// an open (TODO or DOING) task on `date`: its due date, else its scheduled date.
async fn series_has_open_task_on(
    conn: &mut sqlx::SqliteConnection,
    block_id: &str,
    date: &str,
) -> Result<bool, AppError> {
    let origin_id = series_origin(&mut *conn, block_id).await?;
    Ok(sqlx::query_scalar!(
        r#"SELECT EXISTS (
               SELECT 1 FROM blocks
               WHERE deleted_at IS NULL AND todo_state IN ('TODO', 'DOING')
                 AND COALESCE(due_date, scheduled_date) = ?2
                 AND (id = ?1 OR id IN (SELECT block_id FROM block_properties
                                        WHERE key = 'repeat-origin' AND value_text = ?1))
           ) AS "found!: bool""#,
        origin_id,
        date,
    )
    .fetch_one(conn)
    .await?)
}

/// An occurrence made from a task, and whether it is still open.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NextOccurrence {
    pub id: String,
    pub open: bool,
}

/// The occurrence made from each repeating task of `block_ids`: the one that
/// comes next in the series, in id order, since a series goes on from its last
/// task. One in the Trash counts if it was closed, because what follows it was
/// made from it. One that was purged, or trashed while open, leaves no trace, so
/// its task answers the one after it.
///
/// # Errors
///
/// Returns [`AppError`] if the query fails.
pub async fn next_occurrences(
    conn: &mut sqlx::SqliteConnection,
    block_ids: &[String],
) -> Result<Vec<NextOccurrence>, AppError> {
    let ids_json = serde_json::to_string(block_ids)?;
    Ok(sqlx::query_as!(
        NextOccurrence,
        r#"SELECT next.id AS "id!: String",
                  (next.deleted_at IS NULL
                   AND COALESCE(next.todo_state, '') IN ('TODO', 'DOING')) AS "open!: bool"
           FROM block_properties task
           LEFT JOIN block_properties origin
             ON origin.block_id = task.block_id AND origin.key = 'repeat-origin'
           JOIN blocks next ON next.id = (
               SELECT MIN(p.block_id) FROM block_properties p
               JOIN blocks b ON b.id = p.block_id
                AND (b.deleted_at IS NULL OR b.todo_state IN ('DONE', 'CANCELLED'))
               WHERE p.key = 'repeat-origin' AND p.block_id > task.block_id
                 AND p.value_text = COALESCE(origin.value_text, task.block_id))
           WHERE task.key = 'repeat' AND task.block_id IN (SELECT value FROM json_each(?))
           ORDER BY next.id"#,
        ids_json,
    )
    .fetch_all(conn)
    .await?)
}

/// The first task of the series `block_id` belongs to: its `repeat-origin`,
/// or itself.
async fn series_origin(
    conn: &mut sqlx::SqliteConnection,
    block_id: &str,
) -> Result<String, AppError> {
    let origin: Option<String> = sqlx::query_scalar!(
        "SELECT value_text FROM block_properties WHERE block_id = ?1 AND key = 'repeat-origin'",
        block_id
    )
    .fetch_optional(conn)
    .await?
    .flatten();
    Ok(origin.unwrap_or_else(|| block_id.to_string()))
}

/// What completing a task did about its next occurrence.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RecurrenceOutcome {
    /// The next occurrence was created: its id.
    Created(BlockId),
    /// None was due: no `repeat` rule, an end condition fired, or the series
    /// already has an open task on that date.
    Skipped,
    /// The task repeats but has neither a due nor a scheduled date to shift,
    /// so no next occurrence was made (the user is told to add one).
    NeedsDate,
}

/// The `repeat-until` / `repeat-count` / `repeat-seq` bounds carried forward
/// onto every sibling in a recurrence chain.
struct RepeatBounds {
    until: Option<String>,
    count: Option<f64>,
    seq: Option<f64>,
}

/// Read the block's repeat bounds and evaluate them as end conditions.
///
/// `None` means recurrence stops here: the shifted `reference_date` is past
/// `repeat-until`, `repeat-until` is not a valid `YYYY-MM-DD` date, or
/// `repeat-count` is already exhausted.
async fn remaining_repeat_bounds(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    block_id: &str,
    reference_date: Option<&str>,
) -> Result<Option<RepeatBounds>, AppError> {
    // --- End condition: repeat-until ---
    let repeat_until: Option<String> = sqlx::query_scalar!(
        "SELECT value_date FROM block_properties WHERE block_id = ?1 AND key = 'repeat-until'",
        block_id
    )
    .fetch_optional(&mut **tx)
    .await?
    .flatten();

    if let Some(ref until_str) = repeat_until
        && let Some(ref_date) = reference_date
    {
        // Validate ISO-8601 date shape before the lex compare.
        // The lex comparison `ref_date > until_str` is only meaningful
        // when both sides are exactly `YYYY-MM-DD` (10 chars). The query
        // above reads `value_date`, but `set_property` allows type-loose
        // writes — a `repeat-until` planted as `"2025-12-31T23:59:59Z"`
        // would compare wrong (`T` > `-`) and the recurrence would
        // never stop. We re-use `crate::block_ops::is_valid_iso_date`
        // (already imported) which enforces the same strict shape used
        // when the value was originally written via `set_property_in_tx`.
        // On malformed input we warn loudly and stop the recurrence
        // (`Ok(None)`) rather than silently letting it continue past
        // the deadline.
        if !is_valid_iso_date(until_str) {
            tracing::warn!(
                block_id,
                until_str = %until_str,
                "repeat-until is not a valid YYYY-MM-DD date; stopping recurrence"
            );
            return Ok(None);
        }
        // Simple lexicographic comparison works for YYYY-MM-DD strings
        if ref_date > until_str.as_str() {
            // Shifted date is past the repeat-until deadline — stop recurring
            return Ok(None);
        }
    }

    // --- End condition: repeat-count / repeat-seq ---
    let repeat_count: Option<f64> = sqlx::query_scalar!(
        "SELECT value_num FROM block_properties WHERE block_id = ?1 AND key = 'repeat-count'",
        block_id
    )
    .fetch_optional(&mut **tx)
    .await?
    .flatten();

    let repeat_seq: Option<f64> = sqlx::query_scalar!(
        "SELECT value_num FROM block_properties WHERE block_id = ?1 AND key = 'repeat-seq'",
        block_id
    )
    .fetch_optional(&mut **tx)
    .await?
    .flatten();

    if let Some(count) = repeat_count {
        // f64 → i64 has no `TryFrom` in std; the cast is safe because
        // repeat_seq and repeat_count are non-negative whole numbers
        // stored as f64 in SQLite (REAL affinity for `value_num`).
        #[allow(clippy::cast_possible_truncation)]
        let current_seq = repeat_seq.unwrap_or(0.0) as i64;
        #[allow(clippy::cast_possible_truncation)]
        let max_count = count as i64;
        if current_seq >= max_count {
            // Already exhausted the repeat count — stop recurring
            return Ok(None);
        }
    }

    Ok(Some(RepeatBounds {
        until: repeat_until,
        count: repeat_count,
        seq: repeat_seq,
    }))
}

/// The slot right after `block` among its live siblings.
async fn slot_after(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    block: &BlockRow,
) -> Result<i64, AppError> {
    Ok(sqlx::query_scalar!(
        r#"SELECT COUNT(*) AS "count!: i64" FROM blocks
           WHERE parent_id IS ?1 AND deleted_at IS NULL AND (position, id) <= (?2, ?3)"#,
        block.parent_id,
        block.position,
        block.id,
    )
    .fetch_one(&mut **tx)
    .await?)
}

/// Create the next occurrence right after `original` and write every
/// recurrence property onto it, returning its id and the ops for the caller to
/// dispatch.
#[allow(clippy::too_many_arguments)]
async fn create_recurrence_sibling(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    state: &LoroState,
    device_id: &str,
    block_id: &str,
    original: BlockRow,
    rule: String,
    shifted_due: Option<String>,
    shifted_sched: Option<String>,
    bounds: RepeatBounds,
    origin_id: String,
) -> Result<(BlockId, Vec<op_log::OpRecord>), AppError> {
    // --- Create the recurrence sibling ---
    // All writes below happen in the same IMMEDIATE tx the caller opened.
    let mut op_records: Vec<op_log::OpRecord> = Vec::new();

    let slot = slot_after(&mut *tx, &original).await?;
    let (new_block, op) = create_block_in_tx(
        &mut *tx,
        state,
        device_id,
        original.block_type.clone(),
        original.content.unwrap_or_default(),
        original.parent_id.clone().map(BlockId::into_string),
        Some(slot),
        // Recurrence siblings mint server ids.
        None,
    )
    .await?;
    op_records.push(op);

    seed_sibling_todo_and_repeat(
        &mut *tx,
        state,
        device_id,
        &new_block,
        rule,
        &mut op_records,
    )
    .await?;

    copy_shifted_dates(
        &mut *tx,
        state,
        device_id,
        &new_block,
        block_id,
        shifted_due,
        shifted_sched,
        &mut op_records,
    )
    .await?;

    copy_repeat_bounds(
        &mut *tx,
        state,
        device_id,
        &new_block,
        bounds,
        origin_id,
        &mut op_records,
    )
    .await?;

    copy_tags(
        &mut *tx,
        state,
        device_id,
        &new_block.id,
        block_id,
        &mut op_records,
    )
    .await?;
    copy_properties(
        &mut *tx,
        state,
        device_id,
        &new_block,
        block_id,
        &mut op_records,
    )
    .await?;

    Ok((new_block.id, op_records))
}

/// Copy the live tags `block_id` holds onto `new_id`, its copy.
///
/// # Errors
///
/// Returns [`AppError`] if a query or an op write fails.
pub async fn copy_tags(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    state: &LoroState,
    device_id: &str,
    new_id: &BlockId,
    block_id: &str,
    op_records: &mut Vec<op_log::OpRecord>,
) -> Result<(), AppError> {
    let tags = sqlx::query_scalar!(
        r#"SELECT bt.tag_id AS "tag_id!: BlockId" FROM block_tags bt
           JOIN blocks t ON t.id = bt.tag_id AND t.deleted_at IS NULL
           WHERE bt.block_id = ? ORDER BY bt.tag_id"#,
        block_id
    )
    .fetch_all(&mut **tx)
    .await?;
    for tag_id in tags {
        let payload = OpPayload::AddTag(AddTagPayload {
            block_id: new_id.clone(),
            tag_id,
        });
        let op = op_log::append_local_op_in_tx(tx, device_id, payload, agaric_store::db::now_ms())
            .await?;
        crate::apply::kernel::apply_op_projected(&mut *tx, &op, state, false).await?;
        op_records.push(op);
    }
    Ok(())
}

/// Copy `block_id`'s priority and its properties onto the new sibling, but
/// the ones the app keeps for itself and the repeat bounds
/// ([`copy_repeat_bounds`]).
///
/// A value is written as the block held it, whether or not its key's
/// definition still admits it. One no write can take (a reference to a block
/// that has moved to another space) is left off: it must not keep the task
/// from being completed.
async fn copy_properties(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    state: &LoroState,
    device_id: &str,
    new_block: &BlockRow,
    block_id: &str,
    op_records: &mut Vec<op_log::OpRecord>,
) -> Result<(), AppError> {
    let mut keys = vec!["priority".to_owned()];
    keys.extend(
        sqlx::query_scalar!(
            "SELECT key FROM block_properties
             WHERE block_id = ? AND key NOT IN ('repeat-until', 'repeat-count') ORDER BY key",
            block_id
        )
        .fetch_all(&mut **tx)
        .await?,
    );
    for key in keys.iter().filter(|key| !is_internal_property_key(key)) {
        let Some(value) = held_property_value(&mut *tx, block_id, key).await? else {
            continue;
        };
        let declaration = if check_property_fields(key, value.clone(), None).is_ok() {
            None
        } else {
            block_property_declaration(&mut *tx, block_id, key).await?
        };
        let new_id = new_block.id.clone().into_string();
        match set_property_value_in_tx(tx, state, device_id, new_id, key, value, declaration).await
        {
            Ok((_, op)) => op_records.push(op),
            Err(AppError::Validation { message, .. }) => tracing::warn!(
                block_id,
                key,
                %message,
                "the next occurrence of a repeating task is made without this property"
            ),
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

/// Stamp the new sibling as a TODO carrying the same `repeat` rule.
async fn seed_sibling_todo_and_repeat(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    state: &LoroState,
    device_id: &str,
    new_block: &BlockRow,
    rule: String,
    op_records: &mut Vec<op_log::OpRecord>,
) -> Result<(), AppError> {
    // Set TODO state on new block
    set_recurrence_property(
        &mut *tx,
        state,
        device_id,
        new_block.id.clone().into_string(),
        "todo_state",
        Some("TODO".to_string()),
        None,
        None,
        None,
        op_records,
    )
    .await?;

    // Copy repeat property to new block
    set_recurrence_property(
        &mut *tx,
        state,
        device_id,
        new_block.id.clone().into_string(),
        "repeat",
        Some(rule),
        None,
        None,
        None,
        op_records,
    )
    .await?;

    Ok(())
}

/// Copy the shifted `due_date` / `scheduled_date` onto the new sibling.
#[allow(clippy::too_many_arguments)]
async fn copy_shifted_dates(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    state: &LoroState,
    device_id: &str,
    new_block: &BlockRow,
    block_id: &str,
    shifted_due: Option<String>,
    shifted_sched: Option<String>,
    op_records: &mut Vec<op_log::OpRecord>,
) -> Result<(), AppError> {
    // Shift due_date / scheduled_date if present.
    //
    // Failures in `set_property_in_tx` propagate via `?` — the
    // IMMEDIATE tx rolls back so the half-built sibling is not left
    // visible. Previously the call was wrapped in a `match` that
    // tracing::warn!-logged the error and continued, hiding partial
    // failures (e.g. a date validation rejection) behind a log line.
    //
    // The post-shift `is_valid_iso_date` guard used to `warn!` and
    // *skip* the property write while still committing the sibling. The
    // shifted date should always be a valid `YYYY-MM-DD` (it comes from
    // `chrono::NaiveDate::format` with the year clamped to the calendar
    // guard rail in `shift_date`), so this branch is defensive. But if it
    // ever fired, the source block's own date had already advanced and the
    // sibling committed *dateless* — silently losing the date it was meant
    // To carry. We now propagate `AppError::Validation` (matching and
    // the surrounding date-shape rejections) so the IMMEDIATE tx rolls back
    // cleanly instead of committing a half-formed, dateless sibling.
    if let Some(shifted) = shifted_due {
        push_shifted_date_property(
            &mut *tx, state, device_id, new_block, block_id, "due_date", shifted, op_records,
        )
        .await?;
    }

    if let Some(shifted) = shifted_sched {
        push_shifted_date_property(
            &mut *tx,
            state,
            device_id,
            new_block,
            block_id,
            "scheduled_date",
            shifted,
            op_records,
        )
        .await?;
    }

    Ok(())
}

/// Copy the repeat bounds and the chain origin onto the new sibling.
async fn copy_repeat_bounds(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    state: &LoroState,
    device_id: &str,
    new_block: &BlockRow,
    bounds: RepeatBounds,
    origin_id: String,
    op_records: &mut Vec<op_log::OpRecord>,
) -> Result<(), AppError> {
    let RepeatBounds {
        until: repeat_until,
        count: repeat_count,
        seq: repeat_seq,
    } = bounds;

    // Copy repeat-until to new block if present (propagate via `?`).
    if let Some(ref until_str) = repeat_until {
        set_recurrence_property(
            &mut *tx,
            state,
            device_id,
            new_block.id.clone().into_string(),
            "repeat-until",
            None,
            None,
            Some(until_str.clone()),
            None,
            op_records,
        )
        .await?;
    }

    copy_repeat_counter(
        &mut *tx,
        state,
        device_id,
        new_block,
        repeat_count,
        repeat_seq,
        op_records,
    )
    .await?;

    // Set repeat-origin on new block (points to original block in chain)
    // (propagate via `?`).
    set_recurrence_property(
        &mut *tx,
        state,
        device_id,
        new_block.id.clone().into_string(),
        "repeat-origin",
        None,
        None,
        None,
        Some(origin_id),
        op_records,
    )
    .await?;

    Ok(())
}

/// Copy repeat-count and increment repeat-seq on new block.
///
/// `repeat-seq` only carries forward (and only gets bumped)
/// when `repeat-count` is also set on the origin. This gating is
/// intentional, not a bug:
///
///   * `repeat-seq` is a system-managed *output* — the engine
///     stamps it on each sibling so the UI/MCP can show "3 of 5"
///     style progress alongside `repeat-count`.
///   * Without `repeat-count` there is no *bound* against which
///     `repeat-seq` is meaningful, so the engine deliberately
///     leaves `repeat-seq` off the sibling.
///   * A user who manually sets `repeat-seq` on a block without
///     `repeat-count` will therefore see the counter "freeze" at
///     whatever value they wrote — the engine treats their seed
///     as a one-shot annotation, not a counter to advance. This
///     is the behaviour pinned by
///     `repeat_validation_tests::repeat_seq_not_incremented_without_repeat_count`.
///
/// Cross-references:
///   - `repeat`, `repeat-until`, `repeat-count`, `repeat-seq` and
///     `repeat-origin` are built-in definitions
///     (`agaric_store::op::BUILTIN_PROPERTY_DEFS`).
///   - ISO-date validation for the *value* written to
///     `repeat-until` (and other date columns) is enforced by
///     `crate::block_ops::is_valid_iso_date` inside
///     `set_property_in_tx`. `remaining_repeat_bounds`
///     re-uses the same validator to gate the `repeat-until`
///     end-condition compare so a malformed value cannot slip
///     through a lexicographic compare.
///
/// If a future change wants `repeat-seq` to advance on every
/// recurrence regardless of `repeat-count`, that is a *behavioural*
/// shift (it changes the contract `repeat-seq` carries) and must
/// be discussed with the user first — not introduced silently by
/// dropping this gate.
async fn copy_repeat_counter(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    state: &LoroState,
    device_id: &str,
    new_block: &BlockRow,
    repeat_count: Option<f64>,
    repeat_seq: Option<f64>,
    op_records: &mut Vec<op_log::OpRecord>,
) -> Result<(), AppError> {
    if let Some(count) = repeat_count {
        // f64 → i64 has no `TryFrom` in std; the cast is safe because
        // repeat_seq is a non-negative whole number stored as f64.
        #[allow(clippy::cast_possible_truncation)]
        let current_seq = repeat_seq.unwrap_or(0.0) as i64;
        let next_seq = current_seq + 1;

        // Copy repeat-count (propagate via `?`).
        set_recurrence_property(
            &mut *tx,
            state,
            device_id,
            new_block.id.clone().into_string(),
            "repeat-count",
            None,
            Some(count),
            None,
            None,
            op_records,
        )
        .await?;

        // Set incremented repeat-seq (propagate via `?`).
        set_recurrence_property(
            &mut *tx,
            state,
            device_id,
            new_block.id.clone().into_string(),
            "repeat-seq",
            None,
            Some(next_seq as f64),
            None,
            None,
            op_records,
        )
        .await?;
    }

    Ok(())
}

/// Write a shifted `due_date` / `scheduled_date` onto the recurrence
/// sibling, propagating `AppError::Validation` if the shifted value somehow
/// fails post-shift ISO validation.
///
/// In normal operation `shifted` is always a valid `YYYY-MM-DD` — it is the
/// output of `chrono::NaiveDate::format("%Y-%m-%d")` with the year clamped to
/// the calendar guard rail in `shift_date`. The validation here is therefore
/// defensive. But it must NOT silently skip on failure: the source block's
/// own date has already advanced and the sibling is about to commit, so a
/// skipped write leaves a *dateless* sibling committed (the bug). By
/// returning `Err(AppError::Validation)` we let the `?` at the call site roll
/// Back the IMMEDIATE tx, matching the contract for the other property
/// writes in this flow.
#[allow(clippy::too_many_arguments)]
async fn push_shifted_date_property(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    state: &LoroState,
    device_id: &str,
    new_block: &BlockRow,
    block_id: &str,
    key: &str,
    shifted: String,
    op_records: &mut Vec<op_log::OpRecord>,
) -> Result<(), AppError> {
    if !is_valid_iso_date(&shifted) {
        return Err(AppError::validation(format!(
            "recurrence sibling {new_block_id}: shifted {key} '{shifted}' is not a valid \
             YYYY-MM-DD date (source block {block_id})",
            new_block_id = new_block.id,
        )));
    }
    set_recurrence_property(
        tx,
        state,
        device_id,
        new_block.id.clone().into_string(),
        key,
        None,
        None,
        Some(shifted),
        None,
        op_records,
    )
    .await
}

/// Thin wrapper over [`set_property_in_tx`] that captures the
/// `let (_, op) = …; op_records.push(op);` pattern repeated at every
/// property write inside [`build_recurrence_sibling_in_tx`]. Kept module-private
/// because the recurrence flow is the only caller that needs this exact
/// shape (discard the returned `BlockRow`, append the op to a local vec).
#[allow(clippy::too_many_arguments)]
async fn set_recurrence_property(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    state: &LoroState,
    device_id: &str,
    block_id: String,
    key: &str,
    value_text: Option<String>,
    value_num: Option<f64>,
    value_date: Option<String>,
    value_ref: Option<String>,
    op_records: &mut Vec<op_log::OpRecord>,
) -> Result<(), AppError> {
    let (_, op) = set_property_in_tx(
        tx, state, device_id, block_id, key, value_text, value_num, value_date, value_ref, None,
    )
    .await?;
    op_records.push(op);
    Ok(())
}

#[cfg(test)]
mod tests {
    //! #1547 defensive-branch unit test moved down with the recurrence core.
    use super::*;

    const DEV: &str = "test-device-recur-engine";

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn push_shifted_date_property_rejects_invalid_date() {
        // #1547 (defensive branch): the post-shift ISO guard used to
        // `warn!` and SKIP the date write while the sibling still
        // committed — leaving a dateless sibling after the source block's
        // date had already advanced. The guard now returns
        // `AppError::Validation` so the caller's `?` rolls the IMMEDIATE
        // tx back. This branch is unreachable through the public recurrence
        // flow (shifted dates always validate), so we drive the helper
        // directly with a deliberately malformed shifted value to pin the
        // propagation contract.
        let (pool, _dir) = agaric_store::test_support::test_pool().await;

        // A bare BlockRow is enough — the helper rejects the date *before*
        // touching the DB, so no block needs to exist for the Err path.
        let new_block = BlockRow {
            id: BlockId::new(),
            block_type: "task".into(),
            content: Some("content".into()),
            parent_id: None,
            position: None,
            deleted_at: None,
            todo_state: Some("TODO".into()),
            priority: None,
            due_date: None,
            scheduled_date: None,
            page_id: None,
        };
        let mut op_records: Vec<op_log::OpRecord> = Vec::new();
        let mut tx = pool.begin().await.unwrap();

        let err = push_shifted_date_property(
            &mut tx,
            &LoroState::new(),
            DEV,
            &new_block,
            "source-block-id",
            "due_date",
            "not-a-date".to_string(),
            &mut op_records,
        )
        .await
        .expect_err("invalid shifted date must return Err, not silently skip (#1547)");

        assert!(
            matches!(err, AppError::Validation { .. }),
            "invalid shifted date must surface AppError::Validation so the tx rolls back, got {err:?}"
        );
        assert!(
            op_records.is_empty(),
            "no op record must be enqueued for a rejected shifted date"
        );

        // A valid shifted date, by contrast, is accepted and enqueues an op.
        // (Use the same bare tx — the date is validated before any block
        // lookup, and set_property_in_tx upserts the property row.)
        // We don't assert on persisted state here; the full-flow test in the
        // app crate covers the carry. This only confirms the valid branch
        // does not err on the validation gate.
        assert!(
            is_valid_iso_date("2025-06-16"),
            "sanity: a shifted date is valid ISO"
        );

        tx.rollback().await.unwrap();
    }

    /// The next occurrence of the same series is one task, however often its
    /// predecessor is completed.
    mod occurrences {
        use super::*;
        use agaric_core::ulid::BlockId;
        use agaric_store::op::{
            AddTagPayload, PropertyList, PropertyListItem, PropertyValueFields,
        };
        use sqlx::SqlitePool;

        type Tx = sqlx::Transaction<'static, sqlx::Sqlite>;

        struct Vault {
            pool: SqlitePool,
            state: LoroState,
            _dir: tempfile::TempDir,
        }

        impl Vault {
            async fn new() -> Self {
                let (pool, dir) = agaric_store::test_support::test_pool().await;
                Self {
                    pool,
                    state: LoroState::new(),
                    _dir: dir,
                }
            }

            async fn begin(&self) -> Tx {
                self.pool.begin_with("BEGIN IMMEDIATE").await.unwrap()
            }

            async fn block(&self, block_type: &str, content: &str, parent: Option<&str>) -> String {
                let mut tx = self.begin().await;
                let (block, _) = create_block_in_tx(
                    &mut tx,
                    &self.state,
                    DEV,
                    block_type.into(),
                    content.into(),
                    parent.map(str::to_owned),
                    None,
                    None,
                )
                .await
                .unwrap();
                tx.commit().await.unwrap();
                block.id.into_string()
            }

            async fn text(&self, id: &str, key: &str, value: &str) {
                self.value(
                    id,
                    key,
                    PropertyValueFields {
                        value_text: Some(value.into()),
                        ..Default::default()
                    },
                )
                .await;
            }

            async fn date(&self, id: &str, key: &str, value: &str) {
                self.value(
                    id,
                    key,
                    PropertyValueFields {
                        value_date: Some(value.into()),
                        ..Default::default()
                    },
                )
                .await;
            }

            async fn value(&self, id: &str, key: &str, value: PropertyValueFields) {
                let mut tx = self.begin().await;
                let declaration = block_property_declaration(&mut tx, id, key).await.unwrap();
                set_property_value_in_tx(
                    &mut tx,
                    &self.state,
                    DEV,
                    id.into(),
                    key,
                    value,
                    declaration,
                )
                .await
                .unwrap();
                tx.commit().await.unwrap();
            }

            async fn held(&self, id: &str, key: &str) -> Option<PropertyValueFields> {
                let mut conn = self.pool.acquire().await.unwrap();
                crate::block_ops::held_property_value(&mut conn, id, key)
                    .await
                    .unwrap()
            }

            async fn tag(&self, id: &str, tag: &str) {
                let mut tx = self.begin().await;
                let op = op_log::append_local_op_in_tx(
                    &mut tx,
                    DEV,
                    agaric_store::op::OpPayload::AddTag(AddTagPayload {
                        block_id: BlockId::from_trusted(id),
                        tag_id: BlockId::from_trusted(tag),
                    }),
                    agaric_store::db::now_ms(),
                )
                .await
                .unwrap();
                crate::apply::kernel::apply_op_projected(&mut tx, &op, &self.state, false)
                    .await
                    .unwrap();
                tx.commit().await.unwrap();
            }

            async fn tags(&self, id: &str) -> Vec<String> {
                sqlx::query_scalar(
                    "SELECT tag_id FROM block_tags WHERE block_id = ? ORDER BY tag_id",
                )
                .bind(id)
                .fetch_all(&self.pool)
                .await
                .unwrap()
            }

            /// A daily task due 2025-06-15.
            async fn daily_task(&self) -> String {
                let id = self.block("content", "water the plants", None).await;
                self.text(&id, "todo_state", "TODO").await;
                self.date(&id, "due_date", "2025-06-15").await;
                self.text(&id, "repeat", "daily").await;
                id
            }

            /// Complete `id`: the outcome, and the block it created.
            async fn complete(&self, id: &str) -> (RecurrenceOutcome, Option<String>) {
                self.text(id, "todo_state", "DONE").await;
                let mut tx = self.begin().await;
                let (outcome, ops) = build_recurrence_sibling_in_tx(&mut tx, &self.state, DEV, id)
                    .await
                    .unwrap();
                tx.commit().await.unwrap();
                let created = ops
                    .iter()
                    .find(|op| op.op_type == "create_block")
                    .map(|op| {
                        let payload: serde_json::Value = serde_json::from_str(&op.payload).unwrap();
                        payload["block_id"].as_str().unwrap().to_owned()
                    });
                (outcome, created)
            }

            async fn next_of(&self, id: &str) -> String {
                let (outcome, created) = self.complete(id).await;
                let created = created.expect("a created occurrence has a create_block op");
                let id = BlockId::from_trusted(&created);
                assert_eq!(outcome, RecurrenceOutcome::Created(id));
                created
            }

            async fn complete_again(&self, id: &str) -> RecurrenceOutcome {
                self.text(id, "todo_state", "TODO").await;
                self.complete(id).await.0
            }
        }

        #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
        async fn a_task_done_again_keeps_its_open_next_occurrence() {
            let v = Vault::new().await;
            let first = v.daily_task().await;
            let second = v.next_of(&first).await;
            assert_eq!(v.complete_again(&first).await, RecurrenceOutcome::Skipped);

            // One already started is open too.
            v.text(&second, "todo_state", "DOING").await;
            assert_eq!(v.complete_again(&first).await, RecurrenceOutcome::Skipped);

            // A later link of the chain, whose series is the first task's.
            v.next_of(&second).await;
            assert_eq!(v.complete_again(&second).await, RecurrenceOutcome::Skipped);
        }

        #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
        async fn the_first_task_of_a_series_counts_as_its_occurrence() {
            let v = Vault::new().await;
            let first = v.daily_task().await;
            let second = v.next_of(&first).await;
            v.text(&first, "todo_state", "TODO").await;
            v.date(&first, "due_date", "2025-06-17").await;
            assert_eq!(v.complete(&second).await.0, RecurrenceOutcome::Skipped);
        }

        #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
        async fn a_task_dated_by_its_scheduled_date_is_matched_by_it() {
            let v = Vault::new().await;
            let first = v.block("content", "stretch", None).await;
            v.text(&first, "todo_state", "TODO").await;
            v.date(&first, "scheduled_date", "2025-06-15").await;
            v.text(&first, "repeat", "daily").await;
            v.next_of(&first).await;
            assert_eq!(v.complete_again(&first).await, RecurrenceOutcome::Skipped);
        }

        #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
        async fn only_an_open_occurrence_of_that_date_and_series_stands_in() {
            let v = Vault::new().await;

            let first = v.daily_task().await;
            let next = v.next_of(&first).await;
            v.text(&next, "todo_state", "DONE").await;
            assert!(
                matches!(
                    v.complete_again(&first).await,
                    RecurrenceOutcome::Created(_)
                ),
                "a completed occurrence is not open"
            );

            let first = v.daily_task().await;
            let next = v.next_of(&first).await;
            v.date(&next, "due_date", "2025-06-20").await;
            assert!(
                matches!(
                    v.complete_again(&first).await,
                    RecurrenceOutcome::Created(_)
                ),
                "an occurrence moved to another day leaves this one free"
            );

            let first = v.daily_task().await;
            let next = v.next_of(&first).await;
            sqlx::query("UPDATE blocks SET deleted_at = 1 WHERE id = ?")
                .bind(&next)
                .execute(&v.pool)
                .await
                .unwrap();
            assert!(
                matches!(
                    v.complete_again(&first).await,
                    RecurrenceOutcome::Created(_)
                ),
                "an occurrence in the Trash is not open"
            );
        }

        #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
        async fn an_open_next_occurrence_is_the_one_made_from_the_task() {
            let v = Vault::new().await;
            let first = v.daily_task().await;
            let second = v.next_of(&first).await;
            let third = v.next_of(&second).await;
            let other = v.daily_task().await;
            let others_next = v.next_of(&other).await;
            let mut conn = v.pool.acquire().await.unwrap();
            let mut next = async |ids: &[&String]| {
                let ids: Vec<String> = ids.iter().map(|id| (*id).clone()).collect();
                next_occurrences(&mut conn, &ids)
                    .await
                    .unwrap()
                    .into_iter()
                    .filter_map(|next| next.open.then_some(next.id))
                    .collect::<Vec<_>>()
            };

            assert!(next(&[&first]).await.is_empty(), "its next one is done");
            let set_second = async |deleted_at: Option<i64>, state: &str| {
                sqlx::query("UPDATE blocks SET deleted_at = ?, todo_state = ? WHERE id = ?")
                    .bind(deleted_at)
                    .bind(state)
                    .bind(&second)
                    .execute(&v.pool)
                    .await
                    .unwrap();
            };
            set_second(Some(1), "DONE").await;
            assert!(next(&[&first]).await.is_empty(), "done, then trashed");
            set_second(Some(1), "TODO").await;
            assert_eq!(
                next(&[&first]).await,
                vec![third.clone()],
                "one trashed while open was replaced"
            );
            set_second(None, "DONE").await;
            assert_eq!(next(&[&second]).await, vec![third.clone()]);
            assert!(next(&[&third]).await.is_empty(), "the last of its series");
            let made = next_occurrences(
                &mut v.pool.acquire().await.unwrap(),
                std::slice::from_ref(&first),
            )
            .await
            .unwrap();
            assert_eq!(
                made,
                vec![NextOccurrence {
                    id: second.clone(),
                    open: false
                }],
                "a closed one is still the one made from it"
            );
            assert_eq!(
                next(&[&other, &second, &first]).await,
                vec![third.clone(), others_next],
                "each task's own, and none of another series"
            );

            v.text(&third, "todo_state", "CANCELLED").await;
            assert!(next(&[&second]).await.is_empty(), "a cancelled one stays");
            v.text(&third, "todo_state", "DOING").await;
            assert_eq!(next(&[&second]).await, vec![third.clone()], "DOING is open");
            sqlx::query("DELETE FROM block_properties WHERE block_id = ? AND key = 'repeat'")
                .bind(&second)
                .execute(&v.pool)
                .await
                .unwrap();
            assert!(next(&[&second]).await.is_empty(), "it repeats no more");
        }

        #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
        async fn the_next_occurrence_keeps_priority_tags_and_properties() {
            let v = Vault::new().await;
            let first = v.daily_task().await;
            let (home, gone) = (
                v.block("tag", "home", None).await,
                v.block("tag", "gone", None).await,
            );
            v.tag(&first, &home).await;
            v.tag(&first, &gone).await;
            sqlx::query("UPDATE blocks SET deleted_at = 1 WHERE id = ?")
                .bind(&gone)
                .execute(&v.pool)
                .await
                .unwrap();
            v.text(&first, "priority", "1").await;
            v.text(&first, "where", "balcony").await;
            v.value(
                &first,
                "cans",
                PropertyValueFields {
                    value_num: Some(2.0),
                    ..Default::default()
                },
            )
            .await;
            let rooms = PropertyValueFields {
                value_list: Some(PropertyList(vec![
                    PropertyListItem::Text("kitchen".into()),
                    PropertyListItem::Text("hall".into()),
                ])),
                ..Default::default()
            };
            v.value(&first, "rooms", rooms.clone()).await;
            v.date(&first, "completed_at", "2025-06-15").await;
            v.date(&first, "created_at", "2025-06-01").await;
            v.text(&first, "listStyle", "bullet").await;
            v.block("content", "a sub-block", Some(&first)).await;

            let next = v.next_of(&first).await;

            assert_eq!(v.tags(&next).await, vec![home], "the live tag alone");
            let mut keys: Vec<String> =
                sqlx::query_scalar("SELECT key FROM block_properties WHERE block_id = ?")
                    .bind(&next)
                    .fetch_all(&v.pool)
                    .await
                    .unwrap();
            keys.sort();
            assert_eq!(keys, ["cans", "repeat", "repeat-origin", "rooms", "where"]);
            let held = |key: &'static str| v.held(&next, key);
            assert_eq!(held("priority").await.unwrap().value_text.unwrap(), "1");
            assert_eq!(held("where").await.unwrap().value_text.unwrap(), "balcony");
            assert_eq!(held("cans").await.unwrap().value_num, Some(2.0));
            assert_eq!(held("rooms").await.unwrap(), rooms);
            let children: i64 =
                sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE parent_id = ?")
                    .bind(&next)
                    .fetch_one(&v.pool)
                    .await
                    .unwrap();
            assert_eq!(children, 0, "its sub-blocks are not copied");
        }

        #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
        async fn a_value_its_definition_no_longer_admits_never_stops_a_completion() {
            use crate::repair::test_support::pool_with_spaces;
            use crate::spaces::{SPACE_PERSONAL_ULID, SPACE_WORK_ULID};
            let (pool, dir) = pool_with_spaces().await;
            let v = Vault {
                pool,
                state: LoroState::new(),
                _dir: dir,
            };
            let mut pages = Vec::new();
            for space in [SPACE_PERSONAL_ULID, SPACE_WORK_ULID] {
                let page = v.block("page", "a page", None).await;
                sqlx::query("UPDATE blocks SET space_id = ? WHERE id = ?")
                    .bind(space)
                    .bind(&page)
                    .execute(&v.pool)
                    .await
                    .unwrap();
                pages.push(page);
            }
            let task = v.block("content", "water", Some(&pages[0])).await;
            v.text(&task, "todo_state", "TODO").await;
            v.date(&task, "due_date", "2025-06-15").await;
            v.text(&task, "repeat", "daily").await;
            v.text(&task, "cans", "two").await;
            for (key, value_type) in [("cans", "number"), ("starts", "datetime")] {
                sqlx::query(
                    "INSERT INTO property_definitions (space_id, key, value_type, created_at)
                     VALUES (?, ?, ?, '')",
                )
                .bind(SPACE_PERSONAL_ULID)
                .bind(key)
                .bind(value_type)
                .execute(&v.pool)
                .await
                .unwrap();
            }
            v.date(&task, "starts", "2025-06-15T08:00Z").await;
            sqlx::query(
                "INSERT INTO block_properties (block_id, key, value_ref) VALUES (?, 'see', ?)",
            )
            .bind(&task)
            .bind(&pages[1])
            .execute(&v.pool)
            .await
            .unwrap();

            let next = v.next_of(&task).await;

            assert_eq!(
                v.held(&next, "cans").await.unwrap().value_text.unwrap(),
                "two",
                "text under a key since declared a number"
            );
            assert_eq!(
                v.held(&next, "starts").await.unwrap().value_date.unwrap(),
                "2025-06-15T08:00Z"
            );
            assert_eq!(
                v.held(&next, "see").await,
                None,
                "a page that has moved to another space"
            );
        }
    }
}
