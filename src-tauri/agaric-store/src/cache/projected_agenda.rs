use sqlx::SqlitePool;

use crate::db::MAX_SQL_PARAMS;
use agaric_core::error::AppError;

/// `projected_agenda_cache` has 3 columns per row
/// (block_id, projected_date, source) → `MAX_SQL_PARAMS / 3 = 333` rows
/// Per chunked `INSERT OR IGNORE`. Mirrors the constant naming in
/// `cache/tags.rs` and `cache/pages.rs` for consistency across split-pool
/// rebuilds.
const REBUILD_CHUNK: usize = MAX_SQL_PARAMS / 3; // 333

/// Buffer-flush threshold for the chunk-flush rebuild path.
///
/// The pre-chunk-flush rebuild buffered every projection for every repeating
/// block (up to `repeating_blocks × 365-day horizon ≈ tens of thousands
/// of entries`) into a single `Vec<(String, String, String)>` before
/// flushing to the DB. Peak Rust-heap was `O(repeating_blocks × horizon)`
/// — ~18MB on a 1000-block × 365-day vault, larger on Android where the
/// Memory ceiling is tighter.
///
/// The chunk-flush rebuild appends per-block projections into a working
/// buffer and flushes the buffer to the DB once it crosses
/// `CHUNK_SIZE` entries, then clears the buffer and continues with the
/// next block. Peak buffer memory is `CHUNK_SIZE + max-projections-per-block`
/// ⇒ ~500KB instead of ~18MB. The per-block ceiling is
/// `(BACKWARD_WINDOW_DAYS + HORIZON_OCCURRENCES) × 2 sources = 362` entries
/// (a daily block across both windows), so the `+ 1024` headroom on the
/// buffer capacity still absorbs one block's worth past a flush.
///
/// Trade-off: chunk-flushing means a partial rebuild that fails after
/// the first flush would leave the cache half-written if the rebuild
/// were not transactional. The rebuild keeps DELETE + every chunked
/// INSERT inside a single transaction so a partial-flush crash rolls
/// back cleanly — atomicity is preserved (AGENTS.md "event sourcing with
/// Materialized views" invariant + the spec callout). The chunk size is large enough
/// that the per-flush overhead is amortised but small enough to keep
/// peak memory bounded.
const CHUNK_SIZE: usize = 10_000;

/// Bounded materialization horizon: the number of future
/// occurrences materialized per repeating block **per date source**
/// (`due_date` / `scheduled_date`). `13 * 7 = 91`, chosen so the densest
/// possible cadence (daily, the finest `shift_date_once` granularity)
/// materializes a full 13-week quarter of calendar days; sparser cadences
/// reach proportionally farther (weekly ⇒ ~91 weeks) for the same 91 rows.
///
/// A count cap rather than a calendar window: a window would materialize
/// `O(365 / interval)` rows per block (365 for a daily task), whereas the cap
/// materializes a flat 91 regardless of cadence while every realistic agenda
/// view (day / week / month / quarter) still reads purely from the cache.
pub const HORIZON_OCCURRENCES: usize = 13 * 7;

/// Guaranteed-complete calendar reach of the bounded materialization, in
/// days from the rebuild's reference `today`.
///
/// The tightest bound comes from a **daily, past-anchored** block whose
/// first in-range occurrence lands exactly on `today`: its 91st (last
/// materialized) occurrence is then `today + 90`. Every block — daily or
/// sparser — therefore has *all* of its occurrences up to `today +
/// HORIZON_DAYS` materialized. `list_projected_agenda_inner` stores this
/// date (offset from the rebuild's `today`) in `projected_agenda_horizon`
/// and falls back to on-the-fly projection for any query reaching past it,
/// so a smaller-than-a-year horizon can never return an incomplete page.
// `HORIZON_OCCURRENCES` (91) fits i64 with room to spare; the cast cannot wrap.
#[allow(clippy::cast_possible_wrap)]
pub const HORIZON_DAYS: i64 = HORIZON_OCCURRENCES as i64 - 1;

/// The days BEFORE the rebuild's reference date that are
/// materialized too, so the Due panel of a recent past journal day is an
/// index scan instead of an on-the-fly expansion of every repeating block.
///
/// Every occurrence in `[today - BACKWARD_WINDOW_DAYS, today - 1]` is
/// written, uncapped: a calendar span is complete for every cadence by
/// construction. `list_projected_agenda_inner` reads the cache for a range
/// starting at or after `rebuild_today - BACKWARD_WINDOW_DAYS`; anything
/// older is projected on the fly.
pub const BACKWARD_WINDOW_DAYS: i64 = 90;

// ---------------------------------------------------------------------------
// rebuild_projected_agenda_cache
// ---------------------------------------------------------------------------

/// Row returned by the repeating-blocks query inside the cache rebuild.
///
/// Mirrors `RepeatingBlockRow` in `commands/mod.rs` but lives here to avoid
/// a circular dependency (cache -> commands).
///
/// `#[derive(sqlx::FromRow)]` lets the split-pool rebuild use the dynamic
/// `sqlx::query_as` (no compile-time SQL check) while the single-pool
/// rebuild still uses the `sqlx::query_as!` macro.  Both decode into the
/// same struct so the shared compute helper sees identical inputs.
#[derive(sqlx::FromRow)]
struct CacheRepeatingRow {
    id: agaric_core::ulid::BlockId,
    due_date: Option<String>,
    scheduled_date: Option<String>,
    repeat_rule: Option<String>,
    repeat_until: Option<String>,
    repeat_count: Option<f64>,
    repeat_seq: Option<f64>,
    /// The dates of the first task of the series, which may be this one.
    first_due_date: Option<String>,
    first_scheduled_date: Option<String>,
}

/// Full recompute of `projected_agenda_cache`.
///
/// 1. Fetches all repeating blocks (not finished, not deleted, has repeat property,
///    has at least one date column).
/// 2. For each block, projects every occurrence in the
///    `BACKWARD_WINDOW_DAYS` before today, then the next
///    `HORIZON_OCCURRENCES` (91) occurrences per date source from today
///    (#2601 bounded horizon).
/// 3. Respects end conditions (repeat-until, repeat-count).
/// 4. Writes projected entries via DELETE + INSERT in a single transaction,
///    and advertises the guaranteed-complete horizon in the same tx.
///
/// # Time-zone semantics
///
/// `today` and the projection horizon are anchored to the **device's
/// local timezone** via [`chrono::Local::now`].  This means a multi-device
/// user whose devices are configured to different timezones will see slight
/// per-device divergence in `projected_agenda_cache` contents around midnight
/// — a block whose next occurrence falls on a date that is "today" in
/// timezone A but already "tomorrow" in timezone B may be projected one row
/// earlier on device A than on device B until the next rebuild.
///
/// The divergence is **acceptable under the single-user threat model**
/// described in `AGENTS.md` — agenda projections are an eventually-consistent
/// read-side cache rebuilt locally per device, so the skew self-corrects on
/// the next rebuild past the time boundary.  Users in practice think in
/// local time, so anchoring to local time matches user expectations.
///
/// Switching to UTC would eliminate the per-device divergence but at the cost
/// of producing projections whose date column does not match the user's
/// calendar day on either side of midnight, which is a more visible
/// Behaviour change. The documentation path was chosen per the
/// AGENTS.md "Architectural Stability" guidance: either document this
/// divergence or normalise to UTC consistently.
#[tracing::instrument(skip(pool), err)]
pub async fn rebuild_projected_agenda_cache(pool: &SqlitePool) -> Result<(), AppError> {
    let today = chrono::Local::now().date_naive();
    rebuild_projected_agenda_cache_with_today(pool, today).await
}

/// Pinned-today variant of [`rebuild_projected_agenda_cache`].
///
/// Production code calls the wrapper above (which reads `chrono::Local::now()`).
/// Tests call this variant with a pinned `today` so the cache rebuild and
/// the on-the-fly fallback can be compared without per-run drift driven
/// by the wall clock. Mirrors `crate::commands::agenda::list_projected_agenda_inner`
/// Same rationale: production picks up the device clock,
/// tests inject a deterministic reference date.
pub async fn rebuild_projected_agenda_cache_with_today(
    pool: &SqlitePool,
    today: chrono::NaiveDate,
) -> Result<(), AppError> {
    super::rebuild_with_timing("projected_agenda", || {
        rebuild_projected_agenda_cache_impl(pool, today)
    })
    .await
}

async fn rebuild_projected_agenda_cache_impl(
    pool: &SqlitePool,
    today: chrono::NaiveDate,
) -> Result<u64, AppError> {
    // Bounded materialization: project the next
    // `HORIZON_OCCURRENCES` (91) occurrences per block per source rather
    // than every occurrence inside a fixed 365-day window. Queries beyond
    // the guaranteed horizon (`today + HORIZON_DAYS`, persisted below) fall
    // back to on-the-fly computation in `list_projected_agenda_inner`
    // (slower but correct). The per-block occurrence cap is applied inside
    // `project_block_into`.
    let horizon_date = today + chrono::Duration::days(HORIZON_DAYS);

    // Fetch all repeating blocks (same query as list_projected_agenda_inner).
    // Template-page filter (spec line 812): exclude repeating
    // blocks whose owning page is a template or the journal template so
    // they never enter the projected agenda.  `b.page_id` is the denormalised
    // root-page column (migration 0027).
    let rows: Vec<CacheRepeatingRow> = sqlx::query_as!(
        CacheRepeatingRow,
        r#"SELECT b.id AS "id: agaric_core::ulid::BlockId",
                b.due_date, b.scheduled_date,
                bp.value_text AS repeat_rule,
                bp_until.value_date AS repeat_until,
                bp_count.value_num AS repeat_count,
                bp_seq.value_num AS repeat_seq,
                origin.due_date AS "first_due_date?",
                origin.scheduled_date AS "first_scheduled_date?"
         FROM blocks b
         JOIN block_properties bp ON bp.block_id = b.id AND bp.key = 'repeat'
         LEFT JOIN block_properties bp_until ON bp_until.block_id = b.id AND bp_until.key = 'repeat-until'
         LEFT JOIN block_properties bp_count ON bp_count.block_id = b.id AND bp_count.key = 'repeat-count'
         LEFT JOIN block_properties bp_seq ON bp_seq.block_id = b.id AND bp_seq.key = 'repeat-seq'
         LEFT JOIN block_properties bp_origin ON bp_origin.block_id = b.id AND bp_origin.key = 'repeat-origin'
         LEFT JOIN blocks origin ON origin.id = COALESCE(bp_origin.value_text, b.id)
         WHERE b.deleted_at IS NULL
           AND (b.todo_state IS NULL OR b.todo_state NOT IN ('DONE', 'CANCELLED'))
           AND bp.value_text IS NOT NULL
           AND (b.due_date IS NOT NULL OR b.scheduled_date IS NOT NULL)
           AND NOT EXISTS (
               SELECT 1 FROM block_properties tp
               WHERE tp.block_id = b.page_id AND tp.key IN ('template', 'journal-template')
                 AND tp.value_text = 'true'
           )"#,
    )
    .fetch_all(pool)
    .await?;

    // Write to DB: DELETE + chunk-flushed INSERTs in a single
    // Transaction. Chunk-flushing bounds peak Rust-heap to
    // `CHUNK_SIZE + max-per-block` instead of materialising every
    // projection up-front — see [`CHUNK_SIZE`] for the trade-off.
    // Atomicity: DELETE + every chunked INSERT live in the same `tx`,
    // so a partial-flush failure rolls back cleanly via the
    // `Transaction` Drop guard.
    let mut tx = crate::db::begin_immediate_logged(pool, "cache_projected_agenda_rebuild").await?;

    sqlx::query!("DELETE FROM projected_agenda_cache")
        .execute(&mut **tx)
        .await?;

    let written = project_and_write_chunked(&mut tx, today, &rows).await?;

    // Advertise the guaranteed-complete horizon in the SAME transaction as
    // the cache contents so the read path can never observe a horizon that
    // disagrees with the rows.
    write_horizon(&mut tx, today, horizon_date).await?;

    tx.commit().await?;
    Ok(written)
}

/// Drive the chunk-flush rebuild path inside an open transaction.
///
/// Iterates `rows`, projecting each repeating block via
/// [`project_block_into`] into a working buffer.  Once the buffer
/// crosses [`CHUNK_SIZE`] entries the helper flushes it to `tx` via
/// [`flush_projection_chunk`] (which itself splits the flush into
/// `REBUILD_CHUNK`-row sub-chunks bounded by [`MAX_SQL_PARAMS`]) and
/// clears the buffer before continuing with the next block.  A final
/// flush drains any trailing entries.
///
/// Atomicity: every chunked `INSERT OR IGNORE` runs against the
/// caller-owned `tx`.  The caller is responsible for the DELETE that
/// runs before this helper and for committing the transaction on
/// success — a partial-flush failure here propagates an error and the
/// caller's `Transaction` Drop guard rolls the transaction back.
///
/// Both rebuild paths (single-pool + split) share this helper so the
/// chunk-flush + per-block projection logic cannot silently drift
/// Between them (invariant #7).
async fn project_and_write_chunked(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    today: chrono::NaiveDate,
    rows: &[CacheRepeatingRow],
) -> Result<u64, AppError> {
    // Pre-allocate a chunk-sized buffer plus headroom for one block's
    // worth of projections (the buffer can momentarily exceed
    // `CHUNK_SIZE` by up to one block before the next flush check).
    let mut buf: Vec<(String, String, String)> = Vec::with_capacity(CHUNK_SIZE + 1024);
    let mut written: u64 = 0;

    for block in rows {
        project_block_into(block, today, &mut buf);
        if buf.len() >= CHUNK_SIZE {
            flush_projection_chunk(tx, &buf).await?;
            written += buf.len() as u64;
            buf.clear();
        }
    }

    if !buf.is_empty() {
        flush_projection_chunk(tx, &buf).await?;
        written += buf.len() as u64;
        buf.clear();
    }

    Ok(written)
}

/// Flush a buffer of `(block_id, projected_date, source)` entries via
/// Chunked multi-row `INSERT OR IGNORE`.
///
/// 3 columns per row, so each statement binds at most
/// `REBUILD_CHUNK * 3 ≤ MAX_SQL_PARAMS = 999` parameters. The caller
/// passes the open transaction's connection so all chunked INSERTs
/// accumulate in the same `tx` and a partial flush rolls back cleanly
/// (atomicity invariant).
async fn flush_projection_chunk(
    conn: &mut sqlx::SqliteConnection,
    entries: &[(String, String, String)],
) -> Result<(), AppError> {
    for chunk in entries.chunks(REBUILD_CHUNK) {
        let placeholders: Vec<&str> = chunk.iter().map(|_| "(?, ?, ?)").collect();
        let sql = format!(
            "INSERT OR IGNORE INTO projected_agenda_cache \
             (block_id, projected_date, source) VALUES {}",
            placeholders.join(", ")
        );
        // dynamic-sql: runtime-built multi-row INSERT, placeholder count varies with the flush chunk size
        let mut q = sqlx::query(sqlx::AssertSqlSafe(sql.as_str()));
        for (block_id, date, source) in chunk {
            q = q.bind(block_id).bind(date).bind(source);
        }
        q.execute(&mut *conn).await?;
    }
    Ok(())
}

/// Persist the guaranteed-complete materialization span.
///
/// Writes the single-row
/// `projected_agenda_horizon(id = 0, horizon_date, rebuild_today)` via UPSERT
/// on the caller-owned connection. Both rebuild paths call this inside the
/// same transaction as the cache DELETE + INSERTs so the advertised span and
/// the materialized rows commit atomically — the read path can never see a
/// span newer than the rows backing it.
///
/// `rebuild_today` (migration 0105) is the reference date this rebuild
/// projected from; the span runs from `rebuild_today - BACKWARD_WINDOW_DAYS`
/// to `horizon_date`. It is stored rather
/// than left to the reader to derive as `horizon_date - HORIZON_DAYS`: that
/// inverse silently decodes stale rows to the wrong date the moment
/// `HORIZON_OCCURRENCES` is retuned, and nothing invalidates the row on
/// upgrade. It also tells the reader whether the reference date is still
/// current, which the today-anchored (`.+`) rules need.
///
/// Uses the dynamic `sqlx::query` (not the compile-time-checked `query!`)
/// so the crate builds without the `projected_agenda_horizon` table in the
/// sqlx metadata / dev DB, mirroring [`flush_projection_chunk`].
async fn write_horizon(
    conn: &mut sqlx::SqliteConnection,
    today: chrono::NaiveDate,
    horizon_date: chrono::NaiveDate,
) -> Result<(), AppError> {
    let horizon_str = horizon_date.format("%Y-%m-%d").to_string();
    let today_str = today.format("%Y-%m-%d").to_string();
    // dynamic-sql: UPSERT into projected_agenda_horizon (migration 0102, rebuild_today column added by migration 0105), kept dynamic like the sibling chunked INSERT above
    sqlx::query(
        "INSERT INTO projected_agenda_horizon (id, horizon_date, rebuild_today) \
         VALUES (?1, ?2, ?3) \
         ON CONFLICT(id) DO UPDATE SET horizon_date = excluded.horizon_date, \
         rebuild_today = excluded.rebuild_today",
    )
    .bind(0_i64)
    .bind(&horizon_str)
    .bind(&today_str)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Per-block projection compute step shared by the single-pool and
/// split-pool rebuilds.
///
/// Appends the `(block_id, projected_date, source)` entries for a single
/// repeating block to the caller-owned `out` buffer. The recurrence
/// semantics (`dot_plus` / `plus_plus` / default modes, `repeat-until` /
/// `repeat-count` / `repeat-seq` end conditions, the 10 000-iteration
/// safety bound) are owned by [`crate::recurrence_math::project_block_dates`]
/// So the cache rebuild and the on-the-fly fallback see
/// **identical** recurrence math — this function is now a thin adapter
/// that wires the shared helper's `emit` closure into the chunk-flush
/// buffer.
///
/// Two passes over the same series: the backward window
/// `[today - BACKWARD_WINDOW_DAYS, today - 1]`, uncapped, then
/// `range_start = today` with a far-future `range_end` sentinel and
/// `max_emitted = Some(HORIZON_OCCURRENCES)`, so the forward emit set
/// is the next N occurrences per source rather than every occurrence in a
/// fixed calendar window. Both rebuild paths must produce
/// Identical entries for identical inputs (invariant #7 + the
/// Parity test in `agenda_cmd_tests`). The on-the-fly path passes
/// `max_emitted = None` and its own query range, so the two stay in parity
/// for any query inside the guaranteed span.
fn project_block_into(
    block: &CacheRepeatingRow,
    today: chrono::NaiveDate,
    out: &mut Vec<(String, String, String)>,
) {
    let rule = match block.repeat_rule.as_deref() {
        Some(r) if !r.is_empty() => r,
        _ => return,
    };

    let until_date = block
        .repeat_until
        .as_deref()
        .and_then(|d| chrono::NaiveDate::parse_from_str(d, "%Y-%m-%d").ok());

    // f64 → usize has no `TryFrom` in std; the cast is safe because
    // repeat_count and repeat_seq are non-negative f64 (whole numbers)
    // from SQLite.
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let remaining = match (block.repeat_count, block.repeat_seq) {
        (Some(count), Some(seq)) if count > seq => Some((count - seq) as usize),
        (Some(count), None) => Some(count as usize),
        (Some(_), Some(_)) => Some(0usize),
        _ => None,
    };

    let first_dates = [
        block.first_due_date.as_deref(),
        block.first_scheduled_date.as_deref(),
    ];
    let block_id = block.id.as_str();
    let mut push = |projected: chrono::NaiveDate, source_name: &'static str| {
        out.push((
            block_id.to_string(),
            projected.format("%Y-%m-%d").to_string(),
            source_name.to_string(),
        ));
    };
    // The backward window, uncapped. The occurrence-count cap below counts
    // only what a pass emits, so it needs a pass of its own starting at
    // `today`.
    crate::recurrence_math::project_block_dates(
        block.due_date.as_deref(),
        block.scheduled_date.as_deref(),
        first_dates,
        rule,
        until_date,
        remaining,
        today,
        today - chrono::Duration::days(BACKWARD_WINDOW_DAYS),
        today - chrono::Duration::days(1),
        None,
        &mut push,
    );
    crate::recurrence_math::project_block_dates(
        block.due_date.as_deref(),
        block.scheduled_date.as_deref(),
        first_dates,
        rule,
        until_date,
        remaining,
        today,
        today,
        // range_end sentinel — the occurrence-count cap below is the sole
        // horizon bound, so a sparse cadence (e.g. yearly) still gets its
        // full `HORIZON_OCCURRENCES` rows instead of being clipped by a
        // calendar window. `shift_date_once` returning `None` near the date
        // ceiling terminates the loop safely before this bound is reached.
        chrono::NaiveDate::MAX,
        // Materialize exactly the next N occurrences per source.
        Some(HORIZON_OCCURRENCES),
        &mut push,
    );
}

/// Read/write split variant of [`rebuild_projected_agenda_cache`].
///
/// Reads repeating blocks from `read_pool` inside a snapshot-isolated
/// transaction, materialises them into memory, then runs `DELETE FROM
/// projected_agenda_cache` plus chunk-flushed `INSERT OR IGNORE` on
/// `write_pool` — every chunked INSERT accumulates in the same write
/// Transaction so atomicity is preserved.
///
/// Stale-while-revalidate: between dropping the read tx and beginning
/// the write tx another writer may mutate `blocks` / `block_properties`.
/// The next rebuild reconciles any churn — cache rebuilds are background,
/// eventually consistent (AGENTS.md "Performance Conventions / Split
/// read/write pool pattern").
///
/// Chunk-flush: the per-block recurrence compute now runs
/// interleaved with the chunked INSERTs inside the write transaction
/// instead of buffering every projection up-front.  The writer lock is
/// held marginally longer (one extra block-projection per chunk
/// boundary) but peak Rust-heap drops from `O(blocks × horizon)` to
/// `O(CHUNK_SIZE + max-per-block)`.  See `CHUNK_SIZE` for the
/// trade-off.
///
/// Timezone semantics: `today` is captured **before** the read tx
/// using [`chrono::Local::now`] so the entire rebuild — read, compute,
/// write — sees one stable reference date.  See
/// [`rebuild_projected_agenda_cache`] for the documentation pin on
/// device-local timezone behaviour.
pub async fn rebuild_projected_agenda_cache_split(
    write_pool: &SqlitePool,
    read_pool: &SqlitePool,
) -> Result<(), AppError> {
    super::rebuild_with_timing("projected_agenda", || {
        rebuild_projected_agenda_cache_split_impl(write_pool, read_pool)
    })
    .await
}

async fn rebuild_projected_agenda_cache_split_impl(
    write_pool: &SqlitePool,
    read_pool: &SqlitePool,
) -> Result<u64, AppError> {
    // Capture `today` + horizon **before** the read tx so every entry in
    // this rebuild shares one reference date — matches the single-pool
    // Variant's semantics and the device-local-timezone pin. The horizon is
    // now the guaranteed-complete date for the count-capped materialization,
    // persisted to `projected_agenda_horizon` below.
    let today = chrono::Local::now().date_naive();
    let horizon_date = today + chrono::Duration::days(HORIZON_DAYS);

    // Read phase — snapshot-isolated SELECT on `read_pool`. Same shape
    // and filters as `rebuild_projected_agenda_cache_impl`:
    // `deleted_at IS NULL`, repeat property present,
    // at least one date column, template-page exclusion.
    let mut read_tx = read_pool.begin().await?;
    let rows: Vec<CacheRepeatingRow> = sqlx::query_as!(
        CacheRepeatingRow,
        r#"SELECT b.id AS "id: agaric_core::ulid::BlockId",
                b.due_date, b.scheduled_date,
                bp.value_text AS repeat_rule,
                bp_until.value_date AS repeat_until,
                bp_count.value_num AS repeat_count,
                bp_seq.value_num AS repeat_seq,
                origin.due_date AS "first_due_date?",
                origin.scheduled_date AS "first_scheduled_date?"
         FROM blocks b
         JOIN block_properties bp ON bp.block_id = b.id AND bp.key = 'repeat'
         LEFT JOIN block_properties bp_until ON bp_until.block_id = b.id AND bp_until.key = 'repeat-until'
         LEFT JOIN block_properties bp_count ON bp_count.block_id = b.id AND bp_count.key = 'repeat-count'
         LEFT JOIN block_properties bp_seq ON bp_seq.block_id = b.id AND bp_seq.key = 'repeat-seq'
         LEFT JOIN block_properties bp_origin ON bp_origin.block_id = b.id AND bp_origin.key = 'repeat-origin'
         LEFT JOIN blocks origin ON origin.id = COALESCE(bp_origin.value_text, b.id)
         WHERE b.deleted_at IS NULL
           AND (b.todo_state IS NULL OR b.todo_state NOT IN ('DONE', 'CANCELLED'))
           AND bp.value_text IS NOT NULL
           AND (b.due_date IS NOT NULL OR b.scheduled_date IS NOT NULL)
           AND NOT EXISTS (
               SELECT 1 FROM block_properties tp
               WHERE tp.block_id = b.page_id AND tp.key IN ('template', 'journal-template')
                 AND tp.value_text = 'true'
           )"#,
    )
    .fetch_all(&mut *read_tx)
    .await?;
    drop(read_tx);

    // Write phase — DELETE + chunk-flushed `INSERT OR IGNORE` on
    // `write_pool`, all wrapped in a single transaction. The
    // per-block projection runs interleaved with the chunked INSERTs
    // via [`project_and_write_chunked`] so peak Rust-heap is bounded
    // by [`CHUNK_SIZE`] instead of `O(blocks × horizon)`.  Atomicity:
    // DELETE + every chunked INSERT live in the same `tx` — a
    // partial-flush failure rolls back cleanly via the `Transaction`
    // Drop guard.
    let mut tx =
        crate::db::begin_immediate_logged(write_pool, "cache_projected_agenda_rebuild_write")
            .await?;

    sqlx::query!("DELETE FROM projected_agenda_cache")
        .execute(&mut **tx)
        .await?;

    let written = project_and_write_chunked(&mut tx, today, &rows).await?;

    // Same-transaction horizon advertisement as the single-pool path.
    write_horizon(&mut tx, today, horizon_date).await?;

    tx.commit().await?;
    Ok(written)
}

// ---------------------------------------------------------------------------
// update_projected_agenda_block
// ---------------------------------------------------------------------------

/// Recompute one block's `projected_agenda_cache` rows, after a property op on
/// that block, instead of re-projecting every repeating block in the vault. The
/// later tasks of a series it began go with it: they keep its day of the month.
///
/// The rows are projected from the horizon row's `rebuild_today`, the date
/// every other block's rows and the advertised span were projected from. When
/// that is not `today`, or no rebuild has run yet, a per-block write would mix
/// two reference dates in one cache, so the full rebuild runs instead and
/// re-anchors it. Device-local time, as in [`rebuild_projected_agenda_cache`].
pub async fn update_projected_agenda_block(
    pool: &SqlitePool,
    block_id: &str,
) -> Result<(), AppError> {
    let today = chrono::Local::now().date_naive();
    update_projected_agenda_block_with_today(pool, block_id, today).await
}

/// Pinned-today variant of [`update_projected_agenda_block`], for the same
/// reason as [`rebuild_projected_agenda_cache_with_today`].
pub async fn update_projected_agenda_block_with_today(
    pool: &SqlitePool,
    block_id: &str,
    today: chrono::NaiveDate,
) -> Result<(), AppError> {
    let today_str = today.format("%Y-%m-%d").to_string();
    // The anchor check and the row rewrite share one write transaction, so a
    // full rebuild cannot re-anchor the cache between them.
    let mut tx = crate::db::begin_immediate_logged(pool, "cache_projected_agenda_block").await?;
    let rebuild_today: Option<String> =
        sqlx::query_scalar!("SELECT rebuild_today FROM projected_agenda_horizon WHERE id = 0")
            .fetch_optional(&mut **tx)
            .await?
            .flatten();
    if rebuild_today.as_deref() != Some(today_str.as_str()) {
        tx.rollback().await?;
        return rebuild_projected_agenda_cache_with_today(pool, today).await;
    }

    sqlx::query!(
        "DELETE FROM projected_agenda_cache
         WHERE block_id IN (
             SELECT ?1 UNION ALL
             SELECT block_id FROM block_properties
             WHERE key = 'repeat-origin' AND value_text = ?1
         )",
        block_id
    )
    .execute(&mut **tx)
    .await?;

    // The full rebuild's qualifying predicate, narrowed to one block and its series.
    let rows: Vec<CacheRepeatingRow> = sqlx::query_as!(
        CacheRepeatingRow,
        r#"SELECT b.id AS "id: agaric_core::ulid::BlockId",
                b.due_date, b.scheduled_date,
                bp.value_text AS repeat_rule,
                bp_until.value_date AS repeat_until,
                bp_count.value_num AS repeat_count,
                bp_seq.value_num AS repeat_seq,
                origin.due_date AS "first_due_date?",
                origin.scheduled_date AS "first_scheduled_date?"
         FROM blocks b
         JOIN block_properties bp ON bp.block_id = b.id AND bp.key = 'repeat'
         LEFT JOIN block_properties bp_until ON bp_until.block_id = b.id AND bp_until.key = 'repeat-until'
         LEFT JOIN block_properties bp_count ON bp_count.block_id = b.id AND bp_count.key = 'repeat-count'
         LEFT JOIN block_properties bp_seq ON bp_seq.block_id = b.id AND bp_seq.key = 'repeat-seq'
         LEFT JOIN block_properties bp_origin ON bp_origin.block_id = b.id AND bp_origin.key = 'repeat-origin'
         LEFT JOIN blocks origin ON origin.id = COALESCE(bp_origin.value_text, b.id)
         WHERE b.id IN (
               SELECT ?1 UNION ALL
               SELECT block_id FROM block_properties
               WHERE key = 'repeat-origin' AND value_text = ?1
           )
           AND b.deleted_at IS NULL
           AND (b.todo_state IS NULL OR b.todo_state NOT IN ('DONE', 'CANCELLED'))
           AND bp.value_text IS NOT NULL
           AND (b.due_date IS NOT NULL OR b.scheduled_date IS NOT NULL)
           AND NOT EXISTS (
               SELECT 1 FROM block_properties tp
               WHERE tp.block_id = b.page_id AND tp.key IN ('template', 'journal-template')
                 AND tp.value_text = 'true'
           )"#,
        block_id,
    )
    .fetch_all(&mut **tx)
    .await?;

    let mut entries = Vec::new();
    for row in &rows {
        project_block_into(row, today, &mut entries);
    }
    flush_projection_chunk(&mut tx, &entries).await?;

    tx.commit().await?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Local-timezone documentation pin
// ---------------------------------------------------------------------------

#[cfg(test)]
mod local_timezone_tests {
    use super::*;

    /// Sanity regression for.
    ///
    /// Asserts that `rebuild_projected_agenda_cache` returns `Ok(())` on a
    /// freshly-migrated empty pool regardless of the device clock.  This
    /// pins the local-timezone semantics documented on
    /// [`rebuild_projected_agenda_cache`] without attempting clock injection
    /// — a fake clock would be a much larger refactor and is explicitly
    /// out of scope for the seating commit.  If a future change moves the
    /// projection horizon away from `chrono::Local::now()`, this test still
    /// passes; the doc-comment block remains the source of truth for
    /// timezone semantics.
    #[tokio::test]
    async fn projected_agenda_doc_pin_runs_cleanly_on_empty_pool() {
        let (pool, _dir) = crate::test_support::test_pool().await;

        // Empty pool → no repeating blocks → cache rebuilds to zero rows
        // without error, irrespective of the wall-clock time of day.
        rebuild_projected_agenda_cache(&pool)
            .await
            .expect("empty-pool rebuild must succeed at any time-of-day");

        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM projected_agenda_cache")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(count, 0, "empty pool must produce zero projected entries");
    }

    /// Asserts the documentation block remains in place.
    ///
    /// The doc comment is the load-bearing artefact for (the code
    /// behaviour is unchanged).  This test reads the source file at
    /// compile time and fails loudly if a future refactor strips the
    /// timezone-semantics doc block, so the documentation cannot
    /// silently disappear.
    #[test]
    fn projected_agenda_local_timezone_doc_present() {
        let src = include_str!("projected_agenda.rs");
        assert!(
            src.contains("# Time-zone semantics"),
            " timezone-semantics doc block must remain on \
             rebuild_projected_agenda_cache"
        );
        assert!(
            src.contains("device's\n/// local timezone"),
            " doc must call out device-local timezone explicitly"
        );
    }
}

// ---------------------------------------------------------------------------
// Chunk-flush rebuild regression suite
// ---------------------------------------------------------------------------
//
// Lives in its own `mod tests` (per-file isolated, see CHUNK_SIZE
// doc-comment) so sibling rebuild slices for `block_tag_refs.rs` and
// `agenda.rs` can append to their own files in parallel without
// touching `cache/tests.rs`.
#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::SqlitePool;
    use tempfile::TempDir;

    /// Fresh in-temp-dir SQLite pool with migrations applied.
    async fn test_pool() -> (SqlitePool, TempDir) {
        crate::test_support::test_pool().await
    }

    /// Insert a repeating block with a `due_date` and `repeat` rule.
    /// `repeat_count = Some(n)` writes the `repeat-count` property.
    async fn insert_repeating_block(
        pool: &SqlitePool,
        id: &str,
        due_date: &str,
        repeat_rule: &str,
        repeat_count: Option<f64>,
    ) {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, due_date) \
             VALUES (?, 'content', 'repeating task', ?)",
        )
        .bind(id)
        .bind(due_date)
        .execute(pool)
        .await
        .unwrap();

        sqlx::query(
            "INSERT INTO block_properties (block_id, key, value_text) \
             VALUES (?, 'repeat', ?)",
        )
        .bind(id)
        .bind(repeat_rule)
        .execute(pool)
        .await
        .unwrap();

        if let Some(count) = repeat_count {
            sqlx::query(
                "INSERT INTO block_properties (block_id, key, value_num) \
                 VALUES (?, 'repeat-count', ?)",
            )
            .bind(id)
            .bind(count)
            .execute(pool)
            .await
            .unwrap();
        }
    }

    async fn count_cache_rows(pool: &SqlitePool) -> i64 {
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM projected_agenda_cache")
            .fetch_one(pool)
            .await
            .unwrap()
    }

    /// Forces the chunk-flush boundary in the rebuild path by seeding a
    /// fixture that produces exactly `CHUNK_SIZE * 2 + 5` projections.
    ///
    /// Each daily block with `due_date = today` now materializes
    /// `HORIZON_OCCURRENCES` rows (today+1 .. today+HORIZON_OCCURRENCES)
    /// rather than a full 365-day window. The fixture is derived from the
    /// constants so the exact chunk-boundary arithmetic survives a horizon
    /// retune: `n_full` daily blocks (`HORIZON_OCCURRENCES` rows each) plus
    /// one trailing `repeat-count = remainder` block — `remainder <
    /// HORIZON_OCCURRENCES`, so the count end-condition binds below the
    /// occurrence cap and yields exactly `remainder` rows — land the +5 over
    /// two full chunk boundaries.  Asserts the exact post-rebuild row count
    /// so a chunk-boundary off-by-one cannot slip through.
    #[tokio::test]
    async fn rebuild_chunk_flushes_correctly_at_boundary() {
        let (pool, _dir) = test_pool().await;
        let today = chrono::Local::now().date_naive();
        let due = today.format("%Y-%m-%d").to_string();

        let target = CHUNK_SIZE * 2 + 5;
        let n_full = target / HORIZON_OCCURRENCES;
        let remainder = target % HORIZON_OCCURRENCES;
        let expected: i64 = i64::try_from(target).expect("test fixture size fits i64");

        for i in 0..n_full {
            let id = format!("BNDRY{i:04}");
            insert_repeating_block(&pool, &id, &due, "daily", None).await;
        }
        if remainder > 0 {
            let count = f64::from(u32::try_from(remainder).expect("remainder fits u32"));
            insert_repeating_block(&pool, "BNDRYREM", &due, "daily", Some(count)).await;
        }

        rebuild_projected_agenda_cache(&pool).await.unwrap();

        let total = count_cache_rows(&pool).await;
        assert_eq!(
            total, expected,
            "every entry must land — chunk boundaries must not lose rows"
        );
    }

    /// Seeds a populated cache, drops every repeating block, runs the
    /// rebuild, and asserts the cache is empty.  Verifies that the
    /// up-front DELETE in the chunk-flush path correctly clears stale
    /// entries when the new desired state is empty.
    #[tokio::test]
    async fn rebuild_with_no_repeating_blocks_clears_cache() {
        let (pool, _dir) = test_pool().await;
        let today = chrono::Local::now().date_naive();
        let due = today.format("%Y-%m-%d").to_string();

        // Seed: insert a daily-repeating block + run the rebuild so the
        // cache is non-empty before the drop.
        insert_repeating_block(&pool, "CLR001", &due, "daily", None).await;
        rebuild_projected_agenda_cache(&pool).await.unwrap();
        let seeded = count_cache_rows(&pool).await;
        assert!(
            seeded > 0,
            "seed step must populate the cache before drop, got {seeded}"
        );

        // Drop all repeating blocks by removing the `repeat` property
        // (the rebuild's source SELECT requires `bp.value_text IS NOT NULL`).
        sqlx::query("DELETE FROM block_properties WHERE key = 'repeat'")
            .execute(&pool)
            .await
            .unwrap();

        // Rebuild — no repeating blocks ⇒ no projections ⇒ cache empty.
        rebuild_projected_agenda_cache(&pool).await.unwrap();

        let total = count_cache_rows(&pool).await;
        assert_eq!(
            total, 0,
            "rebuild with no repeating blocks must clear the cache, got {total}"
        );
    }

    /// Exercises the atomicity invariant: a partial chunk-flush
    /// failure must roll back the entire rebuild — including the
    /// up-front DELETE — so the cache reverts to its pre-rebuild
    /// state.  Failure injection is via a `BEFORE INSERT` trigger that
    /// `RAISE(ABORT)`s once the cache reaches 3 rows.  The rebuild's
    /// chunked INSERT inserts row 1, 2, 3 successfully, then the 4th
    /// row's trigger fires, which aborts the multi-row INSERT
    /// statement.  The rebuild propagates the error, the
    /// `Transaction` Drop guard rolls back the implicit `BEGIN`, and
    /// the pre-seeded row survives.
    #[tokio::test]
    async fn rebuild_is_atomic_on_failure() {
        let (pool, _dir) = test_pool().await;
        let today = chrono::Local::now().date_naive();
        let due = today.format("%Y-%m-%d").to_string();

        // Pre-seed cache state — a single row whose block_id satisfies
        // the FK on `blocks(id)`.  Survival of this row after the
        // failed rebuild is the atomicity assertion.
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content) \
             VALUES ('PRESEED1', 'content', 'pre-seed')",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO projected_agenda_cache (block_id, projected_date, source) \
             VALUES ('PRESEED1', '2099-01-01', 'due_date')",
        )
        .execute(&pool)
        .await
        .unwrap();

        // Repeating block so the rebuild has work to do.
        insert_repeating_block(&pool, "FAILRPT1", &due, "daily", None).await;

        // Failure injector: raise ABORT once the cache hits 3 rows.
        // `BEFORE INSERT` evaluates the WHEN clause per row; the count
        // is taken from the in-flight transaction's view, which sees
        // the post-DELETE state plus rows committed by prior iterations
        // of the same multi-row INSERT.
        sqlx::query(
            "CREATE TRIGGER fail_after_3_inserts \
             BEFORE INSERT ON projected_agenda_cache \
             WHEN (SELECT COUNT(*) FROM projected_agenda_cache) >= 3 \
             BEGIN \
                SELECT RAISE(ABORT, 'm19c-test-injected-failure'); \
             END",
        )
        .execute(&pool)
        .await
        .unwrap();

        let result = rebuild_projected_agenda_cache(&pool).await;
        assert!(
            result.is_err(),
            "rebuild must propagate the trigger-injected ABORT"
        );

        // Drop the trigger before inspecting state so the assertion
        // SELECT does not itself fire it (SELECT doesn't fire INSERT
        // triggers, but the cleanup is still hygienic for the test).
        sqlx::query("DROP TRIGGER fail_after_3_inserts")
            .execute(&pool)
            .await
            .unwrap();

        // Atomicity assertion: cache reverted to pre-rebuild state ⇒
        // exactly the seeded row, untouched.
        let rows: Vec<(String, String, String)> = sqlx::query_as(
            "SELECT block_id, projected_date, source FROM projected_agenda_cache \
             ORDER BY block_id, projected_date, source",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(
            rows.len(),
            1,
            "rolled-back rebuild must preserve pre-seeded cache state"
        );
        assert_eq!(rows[0].0, "PRESEED1");
        assert_eq!(rows[0].1, "2099-01-01");
        assert_eq!(rows[0].2, "due_date");
    }

    /// Full-horizon smoke test for the chunk-flush path. #2601: each daily
    /// block with `due_date = today` materializes `HORIZON_OCCURRENCES` (91)
    /// rows (today+1 .. today+HORIZON_OCCURRENCES), so the fixture uses
    /// enough blocks to clear `CHUNK_SIZE = 10 000` (≥ CHUNK_SIZE /
    /// HORIZON_OCCURRENCES).  Asserts every projection lands and the
    /// post-rebuild rows span the expected canonical
    /// `(projected_date, block_id, source)` ordering — first row dated
    /// today+1, last row dated today+HORIZON_OCCURRENCES.
    #[tokio::test]
    async fn rebuild_with_full_horizon_completes_under_chunk_flush() {
        let (pool, _dir) = test_pool().await;
        let today = chrono::Local::now().date_naive();
        let due = today.format("%Y-%m-%d").to_string();

        // Enough daily blocks that N × HORIZON_OCCURRENCES exceeds CHUNK_SIZE
        // by a comfortable margin, so the rebuild crosses > 1 chunk boundary.
        let n_blocks = CHUNK_SIZE / HORIZON_OCCURRENCES + 20;
        for i in 0..n_blocks {
            let id = format!("HRZN{i:04}");
            insert_repeating_block(&pool, &id, &due, "daily", None).await;
        }

        rebuild_projected_agenda_cache(&pool).await.unwrap();

        let total = count_cache_rows(&pool).await;
        let expected: i64 =
            i64::try_from(n_blocks * HORIZON_OCCURRENCES).expect("test fixture size fits i64");
        let chunk_size_i64 =
            i64::try_from(CHUNK_SIZE).expect("CHUNK_SIZE is a const that fits i64");
        assert_eq!(
            total, expected,
            "full-horizon rebuild must land every projection"
        );
        assert!(
            total > chunk_size_i64,
            "test must exercise > 1 chunk boundary; got {total} ≤ CHUNK_SIZE"
        );

        // Canonical order: first row's `projected_date` = today+1, last
        // row's `projected_date` = today+HORIZON_OCCURRENCES.  Verifies no
        // entries are dropped at chunk boundaries.
        let rows: Vec<(String, String, String)> = sqlx::query_as(
            "SELECT block_id, projected_date, source FROM projected_agenda_cache \
             ORDER BY projected_date, block_id, source",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(
            i64::try_from(rows.len()).expect("test row count fits i64"),
            expected
        );

        let horizon_days =
            i64::try_from(HORIZON_OCCURRENCES).expect("HORIZON_OCCURRENCES fits i64");
        let first_date = (today + chrono::Duration::days(1))
            .format("%Y-%m-%d")
            .to_string();
        let last_date = (today + chrono::Duration::days(horizon_days))
            .format("%Y-%m-%d")
            .to_string();
        assert_eq!(
            rows.first().unwrap().1,
            first_date,
            "first canonical date must be today+1"
        );
        assert_eq!(
            rows.last().unwrap().1,
            last_date,
            "last canonical date must be today+HORIZON_OCCURRENCES"
        );
    }

    /// The rebuild also writes every occurrence in the
    /// `BACKWARD_WINDOW_DAYS` before its reference date, and nothing earlier,
    /// without eating into the forward `HORIZON_OCCURRENCES`.
    #[tokio::test]
    async fn rebuild_materializes_the_backward_window_5421() {
        let (pool, _dir) = test_pool().await;
        let today = chrono::NaiveDate::from_ymd_opt(2050, 4, 6).unwrap();
        let ymd = |d: chrono::NaiveDate| d.format("%Y-%m-%d").to_string();

        // Daily, based well before the window: an occurrence on every day of it.
        let base = today - chrono::Duration::days(120);
        insert_repeating_block(&pool, "BACKWIN1", &ymd(base), "daily", None).await;
        rebuild_projected_agenda_cache_with_today(&pool, today)
            .await
            .unwrap();

        let (past, min_date): (i64, String) = sqlx::query_as(
            "SELECT COUNT(*), MIN(projected_date) FROM projected_agenda_cache \
             WHERE projected_date < ?",
        )
        .bind(ymd(today))
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(past, BACKWARD_WINDOW_DAYS, "one row per day of the window");
        assert_eq!(
            min_date,
            ymd(today - chrono::Duration::days(BACKWARD_WINDOW_DAYS)),
            "the window starts exactly BACKWARD_WINDOW_DAYS before today"
        );
        assert_eq!(
            count_cache_rows(&pool).await,
            BACKWARD_WINDOW_DAYS + i64::try_from(HORIZON_OCCURRENCES).unwrap(),
            "the forward horizon keeps its full HORIZON_OCCURRENCES rows"
        );
    }

    /// Every `projected_agenda_cache` row, in key order.
    async fn dump_cache(pool: &SqlitePool) -> Vec<(String, String, String)> {
        sqlx::query_as(
            "SELECT block_id, projected_date, source FROM projected_agenda_cache \
             ORDER BY block_id, projected_date, source",
        )
        .fetch_all(pool)
        .await
        .unwrap()
    }

    /// The horizon row as `(horizon_date, rebuild_today)`.
    async fn horizon_row(pool: &SqlitePool) -> Option<(String, Option<String>)> {
        sqlx::query_as("SELECT horizon_date, rebuild_today FROM projected_agenda_horizon")
            .fetch_optional(pool)
            .await
            .unwrap()
    }

    fn ymd(d: chrono::NaiveDate) -> String {
        d.format("%Y-%m-%d").to_string()
    }

    /// The per-block refresh projects from the stored `rebuild_today`,
    /// which this test pins far from the wall clock, so a projection anchored
    /// anywhere else lands on different dates. The subject's base date sits
    /// inside the backward window, so both windows carry rows for it.
    #[tokio::test]
    async fn per_block_refresh_projects_from_rebuild_today_5423() {
        let (pool, _dir) = test_pool().await;
        let today = chrono::NaiveDate::from_ymd_opt(2050, 4, 6).unwrap();
        let days_ago = |n: i64| ymd(today - chrono::Duration::days(n));
        insert_repeating_block(&pool, "PABKEEP1", &ymd(today), "daily", None).await;
        insert_repeating_block(&pool, "PABSUBJ1", &days_ago(30), "daily", None).await;
        rebuild_projected_agenda_cache_with_today(&pool, today)
            .await
            .unwrap();
        let horizon_before = horizon_row(&pool).await;

        sqlx::query(
            "UPDATE block_properties SET value_text = 'weekly' WHERE block_id = 'PABSUBJ1'",
        )
        .execute(&pool)
        .await
        .unwrap();
        update_projected_agenda_block_with_today(&pool, "PABSUBJ1", today)
            .await
            .unwrap();
        let refreshed = dump_cache(&pool).await;
        assert_eq!(
            horizon_row(&pool).await,
            horizon_before,
            "the per-block path must leave the horizon row alone"
        );

        rebuild_projected_agenda_cache_with_today(&pool, today)
            .await
            .unwrap();
        assert_eq!(
            refreshed,
            dump_cache(&pool).await,
            "one block's refresh must equal a full rebuild at the same today"
        );
    }

    /// A series of months keeps the day its first task has, over the shorter ones,
    /// and a change of that task's date reaches the later one's rows.
    #[tokio::test]
    async fn month_end_series_keeps_the_day_of_its_first_task_8023() {
        let (pool, _dir) = test_pool().await;
        let today = chrono::NaiveDate::from_ymd_opt(2027, 2, 10).unwrap();
        for (id, due) in [("FIRST", "2027-01-31"), ("NEXT", "2027-02-28")] {
            insert_repeating_block(&pool, id, due, "monthly", Some(4.0)).await;
        }
        insert_repeating_block(&pool, "ORPHAN", "2027-02-28", "monthly", Some(4.0)).await;
        sqlx::query(
            "INSERT INTO block_properties (block_id, key, value_text) \
             VALUES ('NEXT', 'repeat-origin', 'FIRST'), ('ORPHAN', 'repeat-origin', 'PURGED')",
        )
        .execute(&pool)
        .await
        .unwrap();
        let days_of = async |id: &str| -> Vec<String> {
            let rows = dump_cache(&pool).await.into_iter();
            rows.filter(|(block, _, _)| block == id)
                .map(|(_, day, _)| day)
                .collect()
        };

        rebuild_projected_agenda_cache_with_today(&pool, today)
            .await
            .unwrap();
        assert_eq!(
            days_of("FIRST").await,
            ["2027-02-28", "2027-03-31", "2027-04-30", "2027-05-31"]
        );
        assert_eq!(
            days_of("NEXT").await,
            ["2027-03-31", "2027-04-30", "2027-05-31", "2027-06-30"]
        );
        assert_eq!(
            days_of("ORPHAN").await,
            ["2027-03-28", "2027-04-28", "2027-05-28", "2027-06-28"]
        );
        sqlx::query("UPDATE blocks SET due_date = '2027-01-29' WHERE id = 'FIRST'")
            .execute(&pool)
            .await
            .unwrap();
        update_projected_agenda_block_with_today(&pool, "FIRST", today)
            .await
            .unwrap();
        assert_eq!(
            days_of("NEXT").await,
            ["2027-03-29", "2027-04-29", "2027-05-29", "2027-06-29"]
        );
    }

    /// Without a horizon row, or with one anchored to another day, the
    /// per-block refresh runs the full rebuild, which re-anchors every block's
    /// rows and the horizon to `today`.
    #[tokio::test]
    async fn per_block_refresh_re_anchors_a_stale_or_missing_horizon_5423() {
        let today = chrono::NaiveDate::from_ymd_opt(2050, 4, 6).unwrap();
        let expected_horizon = Some((
            ymd(today + chrono::Duration::days(HORIZON_DAYS)),
            Some(ymd(today)),
        ));
        for stale_anchor in [None, Some(today - chrono::Duration::days(1))] {
            let (pool, _dir) = test_pool().await;
            let base = ymd(today - chrono::Duration::days(10));
            insert_repeating_block(&pool, "PABKEEP2", &base, ".+1w", None).await;
            insert_repeating_block(&pool, "PABSUBJ2", &base, "daily", None).await;
            if let Some(anchor) = stale_anchor {
                rebuild_projected_agenda_cache_with_today(&pool, anchor)
                    .await
                    .unwrap();
            }

            update_projected_agenda_block_with_today(&pool, "PABSUBJ2", today)
                .await
                .unwrap();
            let refreshed = dump_cache(&pool).await;
            assert_eq!(
                horizon_row(&pool).await,
                expected_horizon,
                "anchor {stale_anchor:?}: the horizon must be re-anchored to today"
            );

            rebuild_projected_agenda_cache_with_today(&pool, today)
                .await
                .unwrap();
            assert_eq!(
                refreshed,
                dump_cache(&pool).await,
                "anchor {stale_anchor:?}: every block's rows must be re-projected from today"
            );
        }
    }

    /// The bounded materialization caps a never-ending recurrence at
    /// exactly `HORIZON_OCCURRENCES` rows per source, and records the
    /// guaranteed-complete horizon (`today + HORIZON_DAYS`) in
    /// `projected_agenda_horizon`.
    #[tokio::test]
    async fn rebuild_caps_at_horizon_occurrences_and_records_horizon() {
        let (pool, _dir) = test_pool().await;
        let today = chrono::Local::now().date_naive();
        let due = today.format("%Y-%m-%d").to_string();

        // Daily, no end condition ⇒ an infinite series that the horizon cap
        // must truncate to exactly HORIZON_OCCURRENCES rows.
        insert_repeating_block(&pool, "CAP001", &due, "daily", None).await;
        rebuild_projected_agenda_cache(&pool).await.unwrap();

        let total = count_cache_rows(&pool).await;
        assert_eq!(
            total,
            i64::try_from(HORIZON_OCCURRENCES).expect("fits i64"),
            "an unbounded daily series must be capped at HORIZON_OCCURRENCES rows"
        );

        // Last materialized date is today+HORIZON_OCCURRENCES (today-based
        // daily: today+1 .. today+HORIZON_OCCURRENCES).
        let max_date: String =
            sqlx::query_scalar("SELECT MAX(projected_date) FROM projected_agenda_cache")
                .fetch_one(&pool)
                .await
                .unwrap();
        let horizon_days = i64::try_from(HORIZON_OCCURRENCES).expect("fits i64");
        assert_eq!(
            max_date,
            (today + chrono::Duration::days(horizon_days))
                .format("%Y-%m-%d")
                .to_string(),
        );

        // The advertised horizon is the guaranteed-complete date
        // (today + HORIZON_DAYS), written in the rebuild transaction.
        let horizon: String =
            sqlx::query_scalar("SELECT horizon_date FROM projected_agenda_horizon WHERE id = 0")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(
            horizon,
            (today + chrono::Duration::days(HORIZON_DAYS))
                .format("%Y-%m-%d")
                .to_string(),
            "rebuild must record the guaranteed-complete horizon date"
        );
    }
}
