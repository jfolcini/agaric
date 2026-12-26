//! Boot driver for [`agaric_engine::repair`].
//!
//! Runs once per boot, after `bootstrap_spaces` and the empty-block sweep,
//! and never fails boot. Each repair gets a `CommandTx` of its own with the
//! engine rollback armed, so a failure in one — a busy
//! writer, one block whose apply refuses — rolls that repair back whole,
//! logs, and leaves the others and the boot itself untouched; the next
//! boot retries the same population. `bootstrap_spaces` is boot-fatal by
//! design; sharing its transaction would have made a repair boot-fatal too.
//!
//! The one-shot engine hydration follows them, with the same
//! contract: see `hydrate_engine_missing_blocks_once`. The attachment
//! and #5841 definition backfills run after it: each creates an engine for a
//! space that had none, and the hydration, which skips a space with no engine,
//! would then seed that space whole.
//!
//! The name collision pass ([`name_collisions`]) runs right after the
//! op-emitting repairs, so the journal merge has already folded the date
//! duplicates it leaves alone. [`repair_after_sync`] runs the two of them
//! again after each sync session that changed something: a session is what
//! brings in another device's same-named page, tag or journal day.
//!
//! The undeclared date move follows them: SQL only, in one statement, with
//! an agenda rebuild when it moved a row.
//!
//! The one-shot sibling ranking runs last of the repairs, so it ranks what
//! the others moved and hydrated: see `rank_siblings_once`.
//!
//! The one-shot #5074 agenda rewrite follows the repairs, whatever they
//! found: `DESIRED_AGENDA_SQL` changed under rows already in `agenda_cache`
//! and only a rebuild rewrites them. An `app_settings` marker retires it once
//! it has committed.
//!
//! The engine side emits the ops and applies them in the transaction; this
//! side owns what only the app crate can do — the post-commit dispatch that
//! the interactive commands run: plain background dispatch for the
//! `Unreachable` page's create + space stamp (as `create_page_in_space_inner`)
//! and the `completed_at` stamp/clear (as `set_todo_state_inner`), the move
//! fan-out with `same_page = false` (`move_block_inner`), and for a delete the
//! lifecycle rebuild (`delete_block_inner`).

use sqlx::SqlitePool;

use crate::db::CommandTx;
use crate::materializer::Materializer;
use agaric_core::error::AppError;
use agaric_engine::repair::RepairOp;
use agaric_engine::repair::as_text::move_dates_and_refs_to_text;
use agaric_engine::repair::attachments::hydrate_attachments_into_engine;
use agaric_engine::repair::completed_at::repair_completed_at;
use agaric_engine::repair::engine_missing_blocks::hydrate_engine_missing_blocks;
use agaric_engine::repair::journal_duplicates::repair_journal_duplicates;
use agaric_engine::repair::orphans::repair_orphans;
use agaric_engine::repair::page_aliases::repair_page_aliases;
use agaric_engine::repair::property_definitions::repair_property_definitions;
use agaric_engine::repair::sibling_order::rank_siblings_by_engine;

pub mod name_collisions;

/// The repairs. The op-emitting ones run first, in [`Repair::OPS`] order,
/// which is only the order the issues were filed in; `Attachments` and
/// `PropertyDefinitions` run after the hydration (see the module docs).
#[derive(Debug, Clone, Copy)]
enum Repair {
    Orphans,
    JournalDuplicates,
    CompletedAt,
    PageAliases,
    PropertyDefinitions,
    Attachments,
}

impl Repair {
    const OPS: [Self; 4] = [
        Self::Orphans,
        Self::JournalDuplicates,
        Self::CompletedAt,
        Self::PageAliases,
    ];

    fn label(self) -> &'static str {
        match self {
            Self::Orphans => "repair_orphans",
            Self::JournalDuplicates => "repair_journal_duplicates",
            Self::CompletedAt => "repair_completed_at",
            Self::PageAliases => "repair_page_aliases",
            Self::PropertyDefinitions => "repair_property_definitions",
            Self::Attachments => "hydrate_attachments_into_engine",
        }
    }
}

/// Run every repair, logging each outcome. Never fails: an error is logged
/// and boot continues; the next boot retries that repair.
pub async fn repair_unreachable_content_at_boot(
    pool: &SqlitePool,
    read_pool: &SqlitePool,
    device_id: &str,
    materializer: &Materializer,
) {
    for repair in Repair::OPS {
        run_or_log(pool, device_id, materializer, repair).await;
    }
    name_collisions::repair_name_collisions(pool, read_pool, device_id, materializer).await;

    match hydrate_engine_missing_blocks_once(pool, device_id, materializer).await {
        Ok(Some(hydrated)) => tracing::info!(hydrated, "engine hydration repair ran (#6525)"),
        Ok(None) => {}
        Err(e) => tracing::error!(
            error = %e,
            "engine hydration repair failed — boot continues; the next boot retries it (#6525)"
        ),
    }

    run_or_log(pool, device_id, materializer, Repair::Attachments).await;
    run_or_log(pool, device_id, materializer, Repair::PropertyDefinitions).await;
    if let Err(e) = move_dates_and_refs(pool, read_pool).await {
        tracing::error!(
            error = %e,
            "moving dates and refs to text failed — boot continues; the next boot retries it"
        );
    }

    match rank_siblings_once(pool, device_id, materializer).await {
        Ok(Some(ranked)) => tracing::info!(ranked, "sibling order repair ran (#7559)"),
        Ok(None) => {}
        Err(e) => tracing::error!(
            error = %e,
            "sibling order repair failed — boot continues; the next boot retries it (#7559)"
        ),
    }

    // Whatever the repairs found — a vault whose repairs find nothing is
    // exactly the one whose junk agenda rows would otherwise never clear.
    match agaric_store::cache::rewrite_agenda_cache_once(pool, read_pool).await {
        Ok(true) => tracing::info!("agenda cache rewrite ran (#5074)"),
        Ok(false) => {}
        Err(e) => tracing::error!(
            error = %e,
            "agenda cache rewrite failed — boot continues; the next boot retries it (#5074)"
        ),
    }
}

/// Move the dates and refs a reprojection holds as text to text
/// ([`agaric_engine::repair::as_text`]), then rebuild the agenda rows the
/// dates left.
async fn move_dates_and_refs(pool: &SqlitePool, read_pool: &SqlitePool) -> Result<(), AppError> {
    let mut conn = pool.acquire().await?;
    let moved = move_dates_and_refs_to_text(&mut conn).await?;
    drop(conn);
    if moved > 0 {
        agaric_store::cache::rebuild_agenda_cache_split(pool, read_pool).await?;
        tracing::info!(moved, "undeclared dates moved to text");
    }
    Ok(())
}

/// What [`repair_after_sync`] did.
#[derive(Debug, Default)]
pub struct AfterSyncRepair {
    /// Whether it may have written anything, so open views must reload.
    pub changed: bool,
    /// The pages this device renamed: its notice.
    pub renamed: Vec<name_collisions::PageRenamed>,
}

/// The repairs a sync session can make due, after it completes:
/// the journal merge, then the name collision pass. Never fails; a
/// failure is logged and the next session or boot retries. The journal
/// merge first probes on the read pool, so a session that brought no
/// duplicate day never takes the writer for it.
pub async fn repair_after_sync(
    pool: &SqlitePool,
    read_pool: &SqlitePool,
    device_id: &str,
    materializer: &Materializer,
) -> AfterSyncRepair {
    let journal_due = match read_pool.acquire().await {
        Ok(mut conn) => {
            agaric_engine::repair::journal_duplicates::journal_duplicates_pending(&mut conn).await
        }
        Err(e) => Err(e.into()),
    };
    let journal_due = journal_due.unwrap_or_else(|e| {
        tracing::warn!(error = %e, "journal duplicate probe failed after sync (#6278)");
        false
    });
    if journal_due {
        run_or_log(pool, device_id, materializer, Repair::JournalDuplicates).await;
    }
    let names =
        name_collisions::repair_name_collisions(pool, read_pool, device_id, materializer).await;
    AfterSyncRepair {
        changed: journal_due || names.changed(),
        renamed: names.renamed,
    }
}

/// [`run`], logging a failure instead of returning it.
async fn run_or_log(
    pool: &SqlitePool,
    device_id: &str,
    materializer: &Materializer,
    repair: Repair,
) {
    if let Err(e) = run(pool, device_id, materializer, repair).await {
        tracing::error!(
            error = %e,
            repair = repair.label(),
            "content repair failed — boot continues; the next boot retries it \
             (#4728 / #4715 / #5074 / #5608)"
        );
    }
}

/// One repair in one transaction: emit + apply in-tx, commit + dispatch.
async fn run(
    pool: &SqlitePool,
    device_id: &str,
    materializer: &Materializer,
    repair: Repair,
) -> Result<(), AppError> {
    let state = materializer.loro_state();
    let mut tx = CommandTx::begin_immediate(pool, repair.label()).await?;
    tx.arm_engine_rollback(state);

    let mut restored = Vec::new();
    let (ops, summary) = match repair {
        Repair::Orphans => {
            let r = repair_orphans(&mut tx, state, device_id).await?;
            let summary = format!(
                "rehomed = {}, pages_created = {}",
                r.rehomed, r.pages_created
            );
            (r.ops, summary)
        }
        Repair::JournalDuplicates => {
            let r = repair_journal_duplicates(&mut tx, state, device_id).await?;
            let summary = format!(
                "dates_merged = {}, pages_merged = {}, children_moved = {}",
                r.dates_merged, r.pages_merged, r.children_moved
            );
            restored = r.restored;
            (r.ops, summary)
        }
        Repair::CompletedAt => {
            let r = repair_completed_at(&mut tx, state, device_id).await?;
            (
                r.ops,
                format!("backfilled = {}, cleared = {}", r.backfilled, r.cleared),
            )
        }
        Repair::PageAliases => {
            backfilled(repair_page_aliases(&mut tx, state, device_id).await?.ops)
        }
        Repair::PropertyDefinitions => backfilled(
            repair_property_definitions(&mut tx, state, device_id)
                .await?
                .ops,
        ),
        Repair::Attachments => {
            let r = hydrate_attachments_into_engine(&mut tx, state, device_id).await?;
            (Vec::new(), format!("hydrated = {}", r.hydrated))
        }
    };
    for op in ops {
        match op {
            RepairOp::Plain(record) => tx.enqueue_background(record),
            RepairOp::Move(record) => tx.enqueue_move_background(record, false),
            RepairOp::Lifecycle { record, block_type } => {
                tx.enqueue_lifecycle_background(record, block_type);
            }
        }
    }
    tx.commit_and_dispatch(materializer).await?;
    // As a restore from the Trash does after its commit.
    crate::materializer::reindex_restored_cohort_links(pool, &restored, &[]).await;
    crate::materializer::reindex_restored_cohort_fts(pool, &restored).await;

    tracing::info!(repair = repair.label(), %summary, "content repair complete");
    Ok(())
}

/// A backfill's ops and the summary its log line carries.
fn backfilled(ops: Vec<RepairOp>) -> (Vec<RepairOp>, String) {
    let summary = format!("backfilled = {}", ops.len());
    (ops, summary)
}

/// `app_settings` key retiring [`hydrate_engine_missing_blocks_once`]. `v2`
/// runs it once more on a vault that ran `v1`.
const ENGINE_MISSING_BLOCKS_MARKER: &str = "repair.engine_missing_live_blocks.v2";

/// Hydrate the live blocks this device created and their
/// space's engine does not hold, once. Returns how many it hydrated, or `None`
/// when the marker says it already ran.
///
/// One-shot because it repairs what older builds left: their replays, and
/// the sync imports a kill took before the session-end save existed.
/// Drift that arises later is for the integrity check to report, not
/// for a boot pass to hide. The hydration is in memory until a snapshot
/// persists it and no op replays it, so the marker is written after the save:
/// a crash in between leaves the repair to the next boot.
async fn hydrate_engine_missing_blocks_once(
    pool: &SqlitePool,
    device_id: &str,
    materializer: &Materializer,
) -> Result<Option<usize>, AppError> {
    if already_ran(pool, ENGINE_MISSING_BLOCKS_MARKER).await? {
        return Ok(None);
    }
    let state = materializer.loro_state();
    let mut tx = CommandTx::begin_immediate(pool, "repair_engine_missing_blocks").await?;
    tx.arm_engine_rollback(state);
    let hydrated = hydrate_engine_missing_blocks(&mut tx, state, device_id).await?;
    tx.commit_and_dispatch(materializer).await?;
    if hydrated > 0
        && agaric_engine::loro::snapshot::save_all_engines(pool, &state.registry)
            .await
            .persisted_through
            .is_none()
    {
        return Err(AppError::Snapshot(
            "the hydrated engines were not persisted".to_owned(),
        ));
    }
    mark_ran(pool, ENGINE_MISSING_BLOCKS_MARKER, &hydrated.to_string()).await?;
    Ok(Some(hydrated))
}

/// `app_settings` key retiring [`rank_siblings_once`].
const SIBLING_ORDER_MARKER: &str = "repair.sibling_order.v1";

/// Give siblings the order of their space's engine, once
/// ([`agaric_engine::repair::sibling_order`]). Returns how many blocks changed
/// rank, or `None` when the marker says it already ran.
///
/// One-shot because it reads every block of every engine, and what it repairs
/// can no longer arise. Drift that arises later is for the integrity check to
/// report.
async fn rank_siblings_once(
    pool: &SqlitePool,
    device_id: &str,
    materializer: &Materializer,
) -> Result<Option<u64>, AppError> {
    if already_ran(pool, SIBLING_ORDER_MARKER).await? {
        return Ok(None);
    }
    let mut tx = CommandTx::begin_immediate(pool, "repair_sibling_order").await?;
    let ranked = rank_siblings_by_engine(&mut tx, materializer.loro_state(), device_id).await?;
    mark_ran(&mut **tx, SIBLING_ORDER_MARKER, &ranked.to_string()).await?;
    tx.commit_and_dispatch(materializer).await?;
    Ok(Some(ranked))
}

/// Whether the one-shot repair `marker` retires has run.
async fn already_ran(pool: &SqlitePool, marker: &str) -> Result<bool, AppError> {
    Ok(
        sqlx::query_scalar!("SELECT value FROM app_settings WHERE key = ?", marker)
            .fetch_optional(pool)
            .await?
            .is_some(),
    )
}

/// Retire the one-shot repair `marker` names, with the count it reported.
async fn mark_ran(
    executor: impl sqlx::SqliteExecutor<'_>,
    marker: &str,
    count: &str,
) -> Result<(), AppError> {
    let now = crate::db::now_ms();
    sqlx::query!(
        "INSERT OR REPLACE INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)",
        marker,
        count,
        now,
    )
    .execute(executor)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::history::undo_page_group_inner;
    use crate::db::init_pool;
    use crate::spaces::{SPACE_PERSONAL_ULID, SPACE_WORK_ULID, bootstrap_spaces_for_test};
    use agaric_engine::loro::doc_key::doc_of;
    use agaric_engine::repair::UNREACHABLE_PAGE_TITLE;
    use tempfile::TempDir;

    const DEV: &str = "test-device";

    async fn test_pool() -> (SqlitePool, TempDir) {
        let dir = TempDir::new().unwrap();
        let pool = init_pool(&dir.path().join("test.db")).await.unwrap();
        (pool, dir)
    }

    /// A fresh, strictly increasing ULID. `BlockId::new()` will not do for
    /// a fixture whose ORDER the repair reads: two ULIDs minted in the same
    /// millisecond order by their random low bits, so "the page inserted
    /// first" was not reliably `MIN(id)` — the keeper — and the test flaked.
    fn fresh_id() -> String {
        use std::sync::atomic::{AtomicU64, Ordering};
        static SEQ: AtomicU64 = AtomicU64::new(1);
        let ts = u64::try_from(crate::db::now_ms()).unwrap();
        let unique = u128::from(SEQ.fetch_add(1, Ordering::Relaxed));
        ulid::Ulid::from_parts(ts, unique).to_string()
    }

    async fn insert_orphan(pool: &SqlitePool, content: &str) -> String {
        let id = fresh_id();
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id) \
             VALUES (?, 'content', ?, NULL, 5, NULL)",
        )
        .bind(&id)
        .bind(content)
        .execute(pool)
        .await
        .unwrap();
        id
    }

    /// A journal date with a keeper (one child) and one duplicate (two
    /// children), all in Work. Returns `(keeper, duplicate, dup_children)`.
    async fn insert_duplicate_date(pool: &SqlitePool, date: &str) -> (String, String, Vec<String>) {
        let mut pages = Vec::new();
        let mut dup_children = Vec::new();
        for (n, label) in [(1, "keeper"), (2, "dup")] {
            let page = fresh_id();
            sqlx::query(
                "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id, space_id) \
                 VALUES (?, 'page', ?, NULL, 1, ?, ?)",
            )
            .bind(&page)
            .bind(date)
            .bind(&page)
            .bind(SPACE_WORK_ULID)
            .execute(pool)
            .await
            .unwrap();
            for i in 1..=n {
                let child = fresh_id();
                sqlx::query(
                    "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id, space_id) \
                     VALUES (?, 'content', ?, ?, ?, ?, ?)",
                )
                .bind(&child)
                .bind(format!("{label} {i}"))
                .bind(&page)
                .bind(i)
                .bind(&page)
                .bind(SPACE_WORK_ULID)
                .execute(pool)
                .await
                .unwrap();
                if label == "dup" {
                    dup_children.push(child);
                }
            }
            pages.push(page);
        }
        let dup = pages.pop().unwrap();
        let keeper = pages.pop().unwrap();
        (keeper, dup, dup_children)
    }

    /// A DONE task on `page` with no `completed_at` — the population.
    async fn insert_done_task(pool: &SqlitePool, page: &str) -> String {
        let id = fresh_id();
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id, space_id, todo_state) \
             VALUES (?, 'content', 'done', ?, 9, ?, ?, 'DONE')",
        )
        .bind(&id)
        .bind(page)
        .bind(page)
        .bind(SPACE_WORK_ULID)
        .execute(pool)
        .await
        .unwrap();
        id
    }

    async fn completed_at(pool: &SqlitePool, id: &str) -> Option<String> {
        sqlx::query_scalar::<_, Option<String>>(
            "SELECT value_date FROM block_properties WHERE block_id = ? AND key = 'completed_at'",
        )
        .bind(id)
        .fetch_optional(pool)
        .await
        .unwrap()
        .flatten()
    }

    async fn parent_of(pool: &SqlitePool, id: &str) -> Option<String> {
        sqlx::query_scalar::<_, Option<String>>("SELECT parent_id FROM blocks WHERE id = ?")
            .bind(id)
            .fetch_one(pool)
            .await
            .unwrap()
    }

    async fn deleted_at(pool: &SqlitePool, id: &str) -> Option<i64> {
        sqlx::query_scalar::<_, Option<i64>>("SELECT deleted_at FROM blocks WHERE id = ?")
            .bind(id)
            .fetch_one(pool)
            .await
            .unwrap()
    }

    async fn unreachable_page(pool: &SqlitePool, space: &str) -> Option<String> {
        sqlx::query_scalar::<_, String>(
            "SELECT id FROM blocks WHERE block_type = 'page' AND deleted_at IS NULL \
             AND content = ? AND space_id = ? ORDER BY id LIMIT 1",
        )
        .bind(UNREACHABLE_PAGE_TITLE)
        .bind(space)
        .fetch_optional(pool)
        .await
        .unwrap()
    }

    /// A page in Work.
    async fn insert_page(pool: &SqlitePool, title: &str) -> String {
        let id = fresh_id();
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id, space_id) \
             VALUES (?, 'page', ?, NULL, 1, ?, ?)",
        )
        .bind(&id)
        .bind(title)
        .bind(&id)
        .bind(SPACE_WORK_ULID)
        .execute(pool)
        .await
        .unwrap();
        id
    }

    /// An open task on `page` with a `due_date` — an agenda row the rebuild
    /// must produce.
    async fn insert_due_task(pool: &SqlitePool, page: &str, due: &str) -> String {
        let id = fresh_id();
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id, space_id, todo_state, due_date) \
             VALUES (?, 'content', 'due', ?, 8, ?, ?, 'TODO', ?)",
        )
        .bind(&id)
        .bind(page)
        .bind(page)
        .bind(SPACE_WORK_ULID)
        .bind(due)
        .execute(pool)
        .await
        .unwrap();
        id
    }

    async fn agenda_rows(pool: &SqlitePool) -> Vec<(String, String, String)> {
        sqlx::query_as::<_, (String, String, String)>(
            "SELECT date, block_id, source FROM agenda_cache ORDER BY date, block_id",
        )
        .fetch_all(pool)
        .await
        .unwrap()
    }

    async fn op_log_rows(pool: &SqlitePool) -> i64 {
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM op_log")
            .fetch_one(pool)
            .await
            .unwrap()
    }

    /// The content repairs' ops. The definition backfill's are left out:
    /// each boot here starts from an empty engine registry, so it backfills the
    /// seeded defaults anew, which a persisted engine does not (its own tests
    /// pin that).
    async fn housekeeping_ops(pool: &SqlitePool) -> i64 {
        sqlx::query_scalar::<_, i64>(
            "SELECT COUNT(*) FROM op_log WHERE origin = 'housekeeping' \
             AND is_undo = 0 AND is_replicated = 0 AND op_type <> 'set_property_def'",
        )
        .fetch_one(pool)
        .await
        .unwrap()
    }

    /// The boot sequence on one vault, in three phases, each pinned by the
    /// next:
    ///
    /// 1. A failing repair returns normally — a log line, not a failed boot
    ///    — and leaves nothing behind (no move, no page, no op), while the
    ///    OTHER repairs in the same boot still run in their own transactions.
    /// 2. The next boot, with the fault gone, repairs the same population.
    /// 3. The repairs' ops are housekeeping and outside positional undo: a
    ///    Ctrl+Z on the `Unreachable` page or the keeper finds nothing to
    ///    revert, and the content stays where the repair put it.
    #[tokio::test]
    async fn a_failing_repair_does_not_fail_boot_and_its_ops_are_outside_undo() {
        let (pool, _tmp) = test_pool().await;
        bootstrap_spaces_for_test(&pool, DEV).await.unwrap();
        let orphan = insert_orphan(&pool, "[Add sqlfluff to the pipeline](case/1232544)").await;
        let (keeper, dup, dup_children) = insert_duplicate_date(&pool, "2026-05-05").await;
        let done = insert_done_task(&pool, &keeper).await;

        // Phase 1 — fail the orphan repair at its first move (inside the
        // transaction, after the candidate query ran). The journal repair
        // moves too, but its subjects are children of pages: the trigger is
        // keyed on the orphan's id so only the orphan repair trips.
        // dynamic-sql: test-only trigger DDL keyed on the fixture's id.
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "CREATE TRIGGER fail_repair BEFORE INSERT ON op_log \
             WHEN NEW.op_type = 'move_block' AND NEW.block_id = '{orphan}' \
             BEGIN SELECT RAISE(ABORT, 'injected repair failure'); END"
        )))
        .execute(&pool)
        .await
        .unwrap();
        let mat = Materializer::new(pool.clone());
        repair_unreachable_content_at_boot(&pool, &pool, DEV, &mat).await;
        mat.shutdown();
        assert_eq!(
            parent_of(&pool, &orphan).await,
            None,
            "the failed batch is rolled back"
        );
        assert_eq!(
            unreachable_page(&pool, SPACE_PERSONAL_ULID).await,
            None,
            "the page created in the failed batch rolled back with it"
        );
        assert!(
            deleted_at(&pool, &dup).await.is_some(),
            "the journal repair ran in its own transaction and was not rolled back \
             by the orphan repair's abort"
        );
        for child in &dup_children {
            assert_eq!(
                parent_of(&pool, child).await.as_deref(),
                Some(keeper.as_str())
            );
        }
        assert!(
            completed_at(&pool, &done).await.is_some(),
            "the completed_at repair ran in its own transaction too"
        );

        // Phase 2.
        sqlx::query("DROP TRIGGER fail_repair")
            .execute(&pool)
            .await
            .unwrap();
        let mat = Materializer::new(pool.clone());
        repair_unreachable_content_at_boot(&pool, &pool, DEV, &mat).await;
        let page = unreachable_page(&pool, SPACE_PERSONAL_ULID)
            .await
            .expect("the retried boot creates the page");
        assert_eq!(
            parent_of(&pool, &orphan).await.as_deref(),
            Some(page.as_str())
        );

        // Phase 3 — the ops exist (create + stamp + move on the page's side,
        // two moves + a delete on the journal side, one set_property for the
        // DONE task), satisfy every other positional filter, and are the
        // newest thing in the log; only `origin` keeps them out of Ctrl+Z.
        assert_eq!(housekeeping_ops(&pool).await, 7);
        let undone = undo_page_group_inner(&pool, DEV, &mat, page.clone(), 0, 10_000)
            .await
            .expect("an empty group is Ok(vec![]), not an error");
        assert!(
            undone.is_empty(),
            "nothing on the Unreachable page is undoable"
        );
        let undone = undo_page_group_inner(&pool, DEV, &mat, keeper.clone(), 0, 10_000)
            .await
            .unwrap();
        assert!(undone.is_empty(), "nothing on the keeper is undoable");
        mat.shutdown();
        assert!(completed_at(&pool, &done).await.is_some());
        assert_eq!(
            parent_of(&pool, &orphan).await.as_deref(),
            Some(page.as_str())
        );
        for child in &dup_children {
            assert_eq!(
                parent_of(&pool, child).await.as_deref(),
                Some(keeper.as_str())
            );
        }
        assert!(deleted_at(&pool, &dup).await.is_some());
    }

    /// A sync that brought another device's page for a day this one has merges
    /// the two and says so, which is what makes the views reload. The next
    /// sync finds nothing to do.
    #[tokio::test]
    async fn a_day_merged_after_a_sync_reports_a_change_once() {
        let (pool, _tmp) = test_pool().await;
        bootstrap_spaces_for_test(&pool, DEV).await.unwrap();
        let (_, dup, _) = insert_duplicate_date(&pool, "2026-05-05").await;
        let mat = Materializer::new(pool.clone());

        let first = repair_after_sync(&pool, &pool, DEV, &mat).await;
        assert!(first.changed);
        assert!(deleted_at(&pool, &dup).await.is_some());

        let second = repair_after_sync(&pool, &pool, DEV, &mat).await;
        assert!(!second.changed);
        mat.shutdown();
    }

    /// The op that brings an old alias into the op log is the page's newest, and
    /// the page list sorts and labels it by that.
    #[tokio::test]
    async fn a_backfilled_alias_raises_its_pages_last_edited_time() {
        let (pool, _tmp) = test_pool().await;
        bootstrap_spaces_for_test(&pool, DEV).await.unwrap();
        let page = insert_page(&pool, "Photos").await;
        for sql in [
            "INSERT INTO page_aliases (page_id, alias) VALUES (?, 'Pictures')",
            "INSERT OR REPLACE INTO pages_cache \
                 (page_id, title, title_sort_key, last_edited_ms, updated_at) \
             VALUES (?, 'Photos', 'photos', 1, 1)",
        ] {
            sqlx::query(sql).bind(&page).execute(&pool).await.unwrap();
        }
        let mat = Materializer::new(pool.clone());
        engine_of(&mat, SPACE_WORK_ULID)
            .engine_mut()
            .apply_create_block(&page, "page", "Photos", None, 1)
            .unwrap();

        run(&pool, DEV, &mat, Repair::PageAliases).await.unwrap();

        let (edited, op): (i64, i64) = sqlx::query_as(
            "SELECT (SELECT last_edited_ms FROM pages_cache WHERE page_id = ?), \
                    (SELECT created_at FROM op_log WHERE op_type = 'add_page_alias')",
        )
        .bind(&page)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(edited, op);
        mat.shutdown();
    }

    /// Boot runs the attachment backfill: a row written before
    /// attachments were in the engine has its entry in the block's doc after.
    /// It runs after the hydration, which leaves a space with no engine
    /// alone.
    #[tokio::test]
    async fn boot_hydrates_legacy_attachment_rows_into_the_engine_5608() {
        let (pool, _tmp) = test_pool().await;
        bootstrap_spaces_for_test(&pool, DEV).await.unwrap();
        let page = insert_page(&pool, "Photos").await;
        sqlx::query(
            "INSERT INTO attachments (id, block_id, mime_type, filename, size_bytes, fs_path, created_at) \
             VALUES ('ATT5608', ?, 'image/png', 'a.png', 4, 'attachments/ATT5608', 1000)",
        )
        .bind(&page)
        .execute(&pool)
        .await
        .unwrap();

        let mat = Materializer::new(pool.clone());
        repair_unreachable_content_at_boot(&pool, &pool, DEV, &mat).await;
        let held = {
            let space = agaric_store::space::SpaceId::from_trusted(SPACE_WORK_ULID);
            let mut guard = mat
                .loro_state()
                .registry
                .for_doc(&doc_of(&space), DEV)
                .unwrap();
            guard.engine_mut().read_attachments(&page).unwrap()
        };
        mat.shutdown();

        let held: Vec<(String, bool)> = held
            .unwrap_or_default()
            .into_iter()
            .map(|e| (e.attachment_id, e.deleted_at.is_some()))
            .collect();
        assert_eq!(
            held,
            vec![("ATT5608".to_owned(), false)],
            "the row is a live entry in Work's doc"
        );
        assert_eq!(
            marker(&pool).await.as_deref(),
            Some("0"),
            "the #5670 hydration ran before the backfill gave Work an engine, \
             so it seeded none of Work's blocks"
        );
    }

    /// The cache as an older projection left it for `done`: a
    /// `completed_at` lifecycle row.
    async fn insert_lifecycle_agenda_row(pool: &SqlitePool, done: &str) {
        sqlx::query(
            "INSERT INTO agenda_cache (date, block_id, source) \
             VALUES ('2026-03-03', ?, 'property:completed_at')",
        )
        .bind(done)
        .execute(pool)
        .await
        .unwrap();
    }

    /// `DESIRED_AGENDA_SQL` stopped projecting `created_at` /
    /// `completed_at` / `repeat-until`, but nothing rewrites the
    /// `agenda_cache` rows the old shape left. The rewrite runs whatever the
    /// repairs found, so the vault that has NOTHING to repair — the one that
    /// would otherwise never see the fix — still loses the junk rows and
    /// gains the real ones. #5420: once — a second boot leaves the cache
    /// alone.
    #[tokio::test]
    async fn boot_rewrites_the_agenda_cache_once_with_no_repair_candidate() {
        let (pool, _tmp) = test_pool().await;
        // One materializer from bootstrap through the repairs, as at boot: the
        // engines then hold the definitions bootstrap seeded.
        let mat = Materializer::new(pool.clone());
        crate::spaces::bootstrap_spaces(&pool, DEV, &mat)
            .await
            .unwrap();
        let page = insert_page(&pool, "Tasks").await;
        // Already on the right side of the invariant — DONE and
        // stamped — so neither direction of `repair_completed_at` has a
        // candidate, and neither do the other two repairs.
        let done = insert_done_task(&pool, &page).await;
        sqlx::query(
            "INSERT INTO block_properties (block_id, key, value_date) \
             VALUES (?, 'completed_at', '2026-03-03')",
        )
        .bind(&done)
        .execute(&pool)
        .await
        .unwrap();
        let due = insert_due_task(&pool, &page, "2026-03-05").await;
        // The lifecycle row present, the due row not yet written.
        insert_lifecycle_agenda_row(&pool, &done).await;
        let ops_before = op_log_rows(&pool).await;

        repair_unreachable_content_at_boot(&pool, &pool, DEV, &mat).await;
        mat.flush_background().await.unwrap();
        mat.shutdown();

        assert_eq!(
            op_log_rows(&pool).await,
            ops_before,
            "no repair may have found a candidate — the rebuild is what is under test"
        );
        assert_eq!(
            completed_at(&pool, &done).await.as_deref(),
            Some("2026-03-03"),
            "the DONE task keeps its stamp"
        );
        let rewritten = vec![("2026-03-05".to_owned(), due, "column:due_date".to_owned())];
        assert_eq!(
            agenda_rows(&pool).await,
            rewritten,
            "the lifecycle row is gone and the due row is in — the rewrite ran"
        );

        // A row only a rewrite would remove: the second boot must not run one.
        insert_lifecycle_agenda_row(&pool, &done).await;
        let mut expected = rewritten;
        expected.insert(
            0,
            (
                "2026-03-03".to_owned(),
                done.clone(),
                "property:completed_at".to_owned(),
            ),
        );
        let mat = Materializer::new(pool.clone());
        repair_unreachable_content_at_boot(&pool, &pool, DEV, &mat).await;
        mat.flush_background().await.unwrap();
        mat.shutdown();
        assert_eq!(
            agenda_rows(&pool).await,
            expected,
            "the marker retires the rewrite: the second boot leaves the cache alone"
        );
    }

    /// A date an older build left in `value_date` under a key with no
    /// definition becomes text at boot and leaves the agenda; a second boot
    /// finds nothing to move.
    #[tokio::test]
    async fn boot_moves_an_undeclared_date_to_text_and_out_of_the_agenda() {
        let (pool, _tmp) = test_pool().await;
        let mat = Materializer::new(pool.clone());
        crate::spaces::bootstrap_spaces(&pool, DEV, &mat)
            .await
            .unwrap();
        // The one-shot agenda rewrite runs on this boot, so the next one
        // rebuilds only for the rows the move changed.
        repair_unreachable_content_at_boot(&pool, &pool, DEV, &mat).await;
        let page = insert_page(&pool, "Trip").await;
        for insert in [
            "INSERT INTO block_properties (block_id, key, value_date) \
             VALUES (?, 'ends', '2026-03-04')",
            "INSERT INTO agenda_cache (block_id, source, date) \
             VALUES (?, 'property:ends', '2026-03-04')",
        ] {
            sqlx::query(insert)
                .bind(&page)
                .execute(&pool)
                .await
                .unwrap();
        }
        let ops_before = op_log_rows(&pool).await;

        repair_unreachable_content_at_boot(&pool, &pool, DEV, &mat).await;
        mat.flush_background().await.unwrap();

        let held = || async {
            sqlx::query_as::<_, (Option<String>, Option<String>)>(
                "SELECT value_text, value_date FROM block_properties \
                 WHERE block_id = ? AND key = 'ends'",
            )
            .bind(&page)
            .fetch_one(&pool)
            .await
            .unwrap()
        };
        assert_eq!(held().await, (Some("2026-03-04".to_owned()), None));
        assert_eq!(
            agenda_rows(&pool).await,
            Vec::new(),
            "a text is no agenda date"
        );
        assert_eq!(
            op_log_rows(&pool).await,
            ops_before,
            "the move writes no op"
        );

        repair_unreachable_content_at_boot(&pool, &pool, DEV, &mat).await;
        mat.shutdown();
        assert_eq!(held().await, (Some("2026-03-04".to_owned()), None));
    }

    /// The marker is written only once the rewrite commits: a rewrite
    /// that fails leaves it unset, and the next boot runs the rewrite.
    #[tokio::test]
    async fn a_failed_agenda_rewrite_is_retried_by_the_next_boot() {
        let (pool, _tmp) = test_pool().await;
        bootstrap_spaces_for_test(&pool, DEV).await.unwrap();
        let page = insert_page(&pool, "Tasks").await;
        let due = insert_due_task(&pool, &page, "2026-03-05").await;
        sqlx::query(
            "CREATE TRIGGER fail_agenda_rewrite BEFORE INSERT ON agenda_cache \
             BEGIN SELECT RAISE(ABORT, 'injected agenda rewrite failure'); END",
        )
        .execute(&pool)
        .await
        .unwrap();

        let mat = Materializer::new(pool.clone());
        repair_unreachable_content_at_boot(&pool, &pool, DEV, &mat).await;
        mat.shutdown();
        assert_eq!(
            agenda_rows(&pool).await,
            vec![],
            "the failed rewrite rolled back"
        );

        sqlx::query("DROP TRIGGER fail_agenda_rewrite")
            .execute(&pool)
            .await
            .unwrap();
        let mat = Materializer::new(pool.clone());
        repair_unreachable_content_at_boot(&pool, &pool, DEV, &mat).await;
        mat.shutdown();
        assert_eq!(
            agenda_rows(&pool).await,
            vec![("2026-03-05".to_owned(), due, "column:due_date".to_owned())],
            "the failed pass left no marker, so the next boot rewrote the cache"
        );
    }

    /// A user space's page holding `parent`, which holds three children, all
    /// made through the commands. Returns `(space, parent, children)`.
    async fn vault_in_a_space(
        pool: &SqlitePool,
        mat: &Materializer,
    ) -> (String, String, Vec<String>) {
        use crate::commands::blocks::crud::create_block_inner;
        use crate::commands::spaces::{create_page_in_space_inner, create_space_inner};
        let space = create_space_inner(pool, DEV, mat, "Work".to_owned(), None)
            .await
            .unwrap()
            .to_string();
        let page =
            create_page_in_space_inner(pool, DEV, mat, None, "Page".to_owned(), space.clone())
                .await
                .unwrap();
        let child = |parent: agaric_core::ulid::BlockId, text: &'static str| async move {
            create_block_inner(
                pool,
                DEV,
                mat,
                "content".to_owned(),
                text.to_owned(),
                Some(parent),
                None,
            )
            .await
            .unwrap()
            .id
        };
        let parent = child(page, "parent").await;
        let mut children = Vec::new();
        for text in ["first", "middle", "last"] {
            children.push(child(parent.clone(), text).await.to_string());
        }
        mat.flush_background().await.unwrap();
        (space, parent.to_string(), children)
    }

    fn engine_of(mat: &Materializer, space: &str) -> agaric_engine::loro::registry::EngineGuard {
        let space = agaric_store::space::SpaceId::from_trusted(space);
        mat.loro_state()
            .registry
            .for_doc(&doc_of(&space), DEV)
            .unwrap()
    }

    /// Drop `block` from its space's engine and nowhere else: a purge of the
    /// parent the engine still had it under, as in #5670's vault.
    fn lose_from_engine(mat: &Materializer, space: &str, block: &str) {
        engine_of(mat, space)
            .engine_mut()
            .apply_purge_block(block)
            .unwrap();
    }

    fn engine_children(mat: &Materializer, space: &str, parent: &str) -> Vec<String> {
        engine_of(mat, space)
            .engine_mut()
            .children_ordered_block_ids(Some(parent))
            .unwrap()
    }

    /// The live nodes carrying `block`'s id in the doc, read the way a
    /// peer or the next boot imports it.
    fn nodes_in_export(mat: &Materializer, space: &str, block: &str) -> usize {
        let bytes = engine_of(mat, space).engine_mut().export_snapshot();
        let mut engine = agaric_engine::loro::engine::LoroEngine::new();
        engine.import(&bytes.unwrap()).unwrap();
        engine
            .live_blocks_preorder()
            .iter()
            .filter(|b| b.as_str() == block)
            .count()
    }

    /// The integrity check's engine divergences, as `(artefact, key)`.
    async fn engine_divergences(pool: &SqlitePool, mat: &Materializer) -> Vec<(String, String)> {
        let today = chrono::NaiveDate::from_ymd_opt(2026, 10, 17).unwrap();
        crate::reconciliation_oracle::reconcile_all(pool, mat.loro_state(), None, today)
            .await
            .unwrap()
            .into_iter()
            .filter(|d| d.artefact.starts_with("engine."))
            .map(|d| (d.artefact.to_owned(), d.key))
            .collect()
    }

    /// Every `blocks` row: id, parent, position, deleted.
    async fn sql_blocks(pool: &SqlitePool) -> Vec<(String, Option<String>, Option<i64>, bool)> {
        sqlx::query_as(
            "SELECT id, parent_id, position, deleted_at IS NOT NULL FROM blocks ORDER BY id",
        )
        .fetch_all(pool)
        .await
        .unwrap()
    }

    async fn marker(pool: &SqlitePool) -> Option<String> {
        sqlx::query_scalar("SELECT value FROM app_settings WHERE key = ?")
            .bind(ENGINE_MISSING_BLOCKS_MARKER)
            .fetch_optional(pool)
            .await
            .unwrap()
    }

    /// A live block its space's engine lost comes back under its SQL
    /// parent at its SQL place, as the doc's one live node for that id, and
    /// persisted before the marker is. SQL is left as it was, and the
    /// integrity check then finds the engine and SQL agree.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_block_the_engine_lost_comes_back_under_its_parent_in_order_5670() {
        let (pool, _tmp) = test_pool().await;
        let mat = Materializer::new(pool.clone());
        let (space, parent, children) = vault_in_a_space(&pool, &mat).await;
        let lost = &children[1];
        lose_from_engine(&mat, &space, lost);
        assert_eq!(
            engine_divergences(&pool, &mat).await,
            vec![("engine.blocks.row".to_owned(), format!("{space} / {lost}"))],
            "the fixture is #5670's vault: one live block its engine lacks"
        );
        let sql_before = sql_blocks(&pool).await;

        let missing = hydrate_engine_missing_blocks_once(&pool, DEV, &mat)
            .await
            .unwrap();

        assert_eq!(missing, Some(1), "one block was missing");
        assert_eq!(
            engine_children(&mat, &space, &parent),
            children,
            "back under its parent, between its siblings"
        );
        assert_eq!(
            nodes_in_export(&mat, &space, lost),
            1,
            "one live node for the id, beside the purged one"
        );
        assert_eq!(sql_blocks(&pool).await, sql_before, "SQL is untouched");
        assert_eq!(
            engine_divergences(&pool, &mat).await,
            Vec::<(String, String)>::new(),
            "the engine and SQL agree"
        );
        let rebooted = agaric_engine::loro::registry::LoroEngineRegistry::new();
        agaric_engine::loro::snapshot::rehydrate_registry(&pool, &rebooted, DEV)
            .await
            .expect("rehydrate");
        let space_id = agaric_store::space::SpaceId::from_trusted(&space);
        assert!(
            rebooted
                .for_doc(&doc_of(&space_id), DEV)
                .unwrap()
                .engine_mut()
                .contains_block(lost),
            "the hydrated engine was persisted"
        );
        assert_eq!(marker(&pool).await.as_deref(), Some("1"));
        mat.shutdown();
    }

    /// A page the engine lost comes back in its space, as put there before any
    /// move another device knows of. One whose parent is lost with it stays
    /// out, and keeps nothing else out.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_lost_page_comes_back_in_its_space_beside_one_that_cannot_7901() {
        let (pool, _tmp) = test_pool().await;
        let mat = Materializer::new(pool.clone());
        let (space, _, children) = vault_in_a_space(&pool, &mat).await;
        let mut pages = Vec::new();
        for title in ["Inner", "Outer"] {
            let page = crate::commands::spaces::create_page_in_space_inner(
                &pool,
                DEV,
                &mat,
                None,
                title.to_owned(),
                space.clone(),
            );
            pages.push(page.await.unwrap());
        }
        let (inner, outer) = (pages[0].clone(), pages[1].clone());
        crate::commands::move_block_inner(&pool, DEV, &mat, inner.clone(), Some(outer.clone()), 0)
            .await
            .unwrap();
        lose_from_engine(&mat, &space, outer.as_str());
        lose_from_engine(&mat, &space, &children[1]);

        let missing = hydrate_engine_missing_blocks_once(&pool, DEV, &mat)
            .await
            .unwrap();

        assert_eq!(missing, Some(2), "the outer page and the block");
        {
            let mut guard = engine_of(&mat, &space);
            let engine = guard.engine_mut();
            assert!(engine.contains_block(&children[1]));
            assert!(!engine.contains_block(inner.as_str()));
            let placed = engine.placed(outer.as_str()).unwrap();
            assert_eq!((placed.space, placed.at), (space, 0));
        }
        mat.shutdown();
    }

    /// The marker retires the repair: a block lost again after it ran
    /// stays lost, for the integrity check to report.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_second_run_is_a_no_op_5670() {
        let (pool, _tmp) = test_pool().await;
        let mat = Materializer::new(pool.clone());
        let (space, parent, children) = vault_in_a_space(&pool, &mat).await;
        let lost = &children[1];
        lose_from_engine(&mat, &space, lost);
        assert_eq!(
            hydrate_engine_missing_blocks_once(&pool, DEV, &mat)
                .await
                .unwrap(),
            Some(1)
        );

        lose_from_engine(&mat, &space, lost);
        let again = hydrate_engine_missing_blocks_once(&pool, DEV, &mat)
            .await
            .unwrap();

        assert_eq!(again, None, "the marker says it ran");
        assert!(
            !engine_children(&mat, &space, &parent).contains(lost),
            "the second run hydrated nothing"
        );
        mat.shutdown();
    }

    /// On a vault whose engines hold every live block the repair
    /// appends no op and writes no block, no snapshot and no engine change:
    /// only its marker.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_vault_with_nothing_missing_writes_nothing_5670() {
        let (pool, _tmp) = test_pool().await;
        let mat = Materializer::new(pool.clone());
        let (space, _, _) = vault_in_a_space(&pool, &mat).await;
        let space_id = agaric_store::space::SpaceId::from_trusted(&space);
        let snapshots = || async {
            sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM loro_doc_state")
                .fetch_one(&pool)
                .await
                .unwrap()
        };
        let before = (
            op_log_rows(&pool).await,
            sql_blocks(&pool).await,
            snapshots().await,
            mat.loro_state().registry.loro_vv(&doc_of(&space_id)),
        );

        let missing = hydrate_engine_missing_blocks_once(&pool, DEV, &mat)
            .await
            .unwrap();

        assert_eq!(missing, Some(0));
        assert_eq!(
            (
                op_log_rows(&pool).await,
                sql_blocks(&pool).await,
                snapshots().await,
                mat.loro_state().registry.loro_vv(&doc_of(&space_id)),
            ),
            before,
            "no op, no block row, no snapshot, no engine change"
        );
        assert_eq!(marker(&pool).await.as_deref(), Some("0"));
        mat.shutdown();
    }

    /// A failure inside the repair's transaction rolls the engine seed
    /// back with the SQL, leaves no marker, and boot carries on; the next boot
    /// repairs.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_failed_hydration_rolls_back_and_does_not_fail_boot_5670() {
        let (pool, _tmp) = test_pool().await;
        let mat = Materializer::new(pool.clone());
        let (space, parent, children) = vault_in_a_space(&pool, &mat).await;
        let lost = &children[1];
        lose_from_engine(&mat, &space, lost);
        // A rank gap with the order kept, as a purge leaves: the seed's dense
        // reprojection closes it, and the trigger fails that write.
        sqlx::query("UPDATE blocks SET position = 9 WHERE id = ?")
            .bind(&children[2])
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "CREATE TRIGGER fail_hydration BEFORE UPDATE OF position ON blocks \
             BEGIN SELECT RAISE(ABORT, 'injected hydration failure'); END",
        )
        .execute(&pool)
        .await
        .unwrap();

        repair_unreachable_content_at_boot(&pool, &pool, DEV, &mat).await;

        assert!(
            !engine_children(&mat, &space, &parent).contains(lost),
            "the engine seed rolled back with the transaction"
        );
        let position = |id: String| {
            let pool = pool.clone();
            async move {
                sqlx::query_scalar::<_, i64>("SELECT position FROM blocks WHERE id = ?")
                    .bind(id)
                    .fetch_one(&pool)
                    .await
                    .unwrap()
            }
        };
        assert_eq!(position(children[2].clone()).await, 9, "SQL rolled back");
        assert_eq!(
            marker(&pool).await,
            None,
            "no marker, so the next boot retries"
        );

        sqlx::query("DROP TRIGGER fail_hydration")
            .execute(&pool)
            .await
            .unwrap();
        repair_unreachable_content_at_boot(&pool, &pool, DEV, &mat).await;
        assert_eq!(engine_children(&mat, &space, &parent), children);
        assert_eq!(marker(&pool).await.as_deref(), Some("1"));
        mat.shutdown();
    }

    /// The marker retires the repair only once the engines are saved:
    /// the hydration lives in memory until then, and a boot that loses it
    /// without a marker repairs again.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_failed_save_leaves_no_marker_5670() {
        let (pool, _tmp) = test_pool().await;
        let mat = Materializer::new(pool.clone());
        let (space, _, children) = vault_in_a_space(&pool, &mat).await;
        lose_from_engine(&mat, &space, &children[1]);
        sqlx::query(
            "CREATE TRIGGER fail_save BEFORE INSERT ON loro_doc_state \
             BEGIN SELECT RAISE(ABORT, 'injected save failure'); END",
        )
        .execute(&pool)
        .await
        .unwrap();

        let outcome = hydrate_engine_missing_blocks_once(&pool, DEV, &mat).await;

        assert!(
            matches!(outcome, Err(AppError::Snapshot(_))),
            "the failed save is the repair's error, got {outcome:?}"
        );
        assert_eq!(
            marker(&pool).await,
            None,
            "the engines were not saved, so the repair is not retired"
        );
        mat.shutdown();
    }

    async fn children_in_sql(pool: &SqlitePool, parent: &str) -> Vec<String> {
        sqlx::query_scalar("SELECT id FROM blocks WHERE parent_id = ? ORDER BY position, id")
            .bind(parent)
            .fetch_all(pool)
            .await
            .unwrap()
    }

    /// The rows an import left before #7559: two purges had taken blocks from
    /// between the first and middle children, and the import then wrote the
    /// engine's rank to the last child, which SQL now lists before the middle one.
    async fn swap_as_an_import_over_a_gap_did(pool: &SqlitePool, children: &[String]) {
        for (child, position) in [(&children[1], 4), (&children[2], 3)] {
            sqlx::query("UPDATE blocks SET position = ? WHERE id = ?")
                .bind(position)
                .bind(child)
                .execute(pool)
                .await
                .unwrap();
        }
    }

    /// Siblings swapped before #7559 take the engine's order at boot, with
    /// no op, and the gap that swapped them closes. Once: a swap that arises
    /// later is for the integrity check to report.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn boot_gives_swapped_siblings_the_engines_order_once_7559() {
        let (pool, _tmp) = test_pool().await;
        let mat = Materializer::new(pool.clone());
        let (space, parent, children) = vault_in_a_space(&pool, &mat).await;
        // The definition backfill has nothing left to emit on the boots below.
        run(&pool, DEV, &mat, Repair::PropertyDefinitions)
            .await
            .unwrap();
        swap_as_an_import_over_a_gap_did(&pool, &children).await;
        let swapped: Vec<(String, String)> = {
            let mut keys = vec![
                format!("{space} / {}", children[1]),
                format!("{space} / {}", children[2]),
            ];
            keys.sort();
            keys.into_iter()
                .map(|key| ("engine.blocks.position".to_owned(), key))
                .collect()
        };
        assert_eq!(
            engine_divergences(&pool, &mat).await,
            swapped,
            "the fixture: the integrity check names both blocks"
        );
        let ops_before = op_log_rows(&pool).await;

        repair_unreachable_content_at_boot(&pool, &pool, DEV, &mat).await;

        assert_eq!(children_in_sql(&pool, &parent).await, children);
        assert_eq!(
            engine_divergences(&pool, &mat).await,
            Vec::<(String, String)>::new(),
            "the engine and SQL agree"
        );
        let positions: Vec<i64> =
            sqlx::query_scalar("SELECT position FROM blocks WHERE parent_id = ? ORDER BY position")
                .bind(&parent)
                .fetch_all(&pool)
                .await
                .unwrap();
        assert_eq!(positions, [1, 2, 3], "no gap is left for the next import");
        assert_eq!(op_log_rows(&pool).await, ops_before, "no op");

        swap_as_an_import_over_a_gap_did(&pool, &children).await;
        repair_unreachable_content_at_boot(&pool, &pool, DEV, &mat).await;
        assert_eq!(
            engine_divergences(&pool, &mat).await,
            swapped,
            "it ran once"
        );
        mat.shutdown();
    }

    /// Ranks the commands wrote are the engine's, so the repair changes no
    /// row and leaves no engine to save.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_vault_in_order_is_left_alone_7559() {
        let (pool, _tmp) = test_pool().await;
        let mat = Materializer::new(pool.clone());
        vault_in_a_space(&pool, &mat).await;
        let state = mat.loro_state();
        agaric_engine::loro::snapshot::save_all_engines(&pool, &state.registry).await;
        let before = (
            op_log_rows(&pool).await,
            sql_blocks(&pool).await,
            state.registry.dirty_count(),
        );

        let ranked = rank_siblings_once(&pool, DEV, &mat).await.unwrap();

        assert_eq!(ranked, Some(0));
        assert_eq!(
            (
                op_log_rows(&pool).await,
                sql_blocks(&pool).await,
                state.registry.dirty_count(),
            ),
            before,
        );
        assert_eq!(rank_siblings_once(&pool, DEV, &mat).await.unwrap(), None);
        mat.shutdown();
    }
}
