//! Repair 2 — merge duplicate journal pages onto the oldest one.
//!
//! `resolve_or_create_journal_page` looks a date up with `AND b.space_id = ?`.
//! While a freshly created page could still be space-less, that lookup could
//! not see it, so the next visit to the same date minted another page — no
//! race required. The write side has been closed (#3081 stamps the space
//! atomically), but a measured vault still carries the damage: four dates in
//! one space split across 31 extra pages holding 37 live blocks, of which the
//! UI shows one page's worth. Two devices that each create the day while apart
//! still make one more each, so the app also runs this after each sync session
//! that changed something.
//!
//! # The predicate
//!
//! Live `page` blocks whose title is a date, grouped by `(space_id, title)`,
//! with more than one member. "Is a date" is the digit mask
//! `GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'`; the `LIKE '____-__-__'`
//! beside it only lets the planner serve the probe from
//! `idx_blocks_journal_date`, whose partial-index predicate it repeats. `LIKE`
//! alone would not do — `_` matches any character, so a ten-character title
//! such as `note-on-me` would be swept in. Space blocks are excluded outright.
//!
//! # Keeper and order
//!
//! The keeper is `MIN(id)`: ULIDs are creation-ordered, so it is the oldest
//! page — the one the journal lookup returns today. Every other member's live
//! children are appended to the keeper in `(parent_id, position, id)` order, so
//! each duplicate's children arrive as a block, in the order they were shown on
//! that page; then the emptied member is soft-deleted.
//!
//! **Children move before the page is deleted.** `DeleteBlock` tombstones the
//! page *and its live descendants* as one cohort; deleting first would trash
//! the very blocks this exists to preserve, and a later restore would bring
//! the duplicate page back with them. The order is asserted, not assumed: a
//! member that still has a live child when its turn to be deleted comes
//! fails the batch.
//!
//! # What was written on a merged day meanwhile
//!
//! Another device goes on writing on its day until it hears of the merge, and
//! what it wrote arrives in the Trash with the day. Such a day comes out of
//! the Trash and is merged again. A day a user deleted is left there.

use agaric_core::error::AppError;
use agaric_store::task_locals::ACTOR;

use super::{RepairOp, append_under, housekeeping, live_child_count, restore, soft_delete};
use crate::loro::shared::LoroState;

/// What one run of the journal-duplicate repair did.
#[derive(Debug, Default)]
pub struct JournalDuplicateRepair {
    /// Ops emitted, in append order, for the driver to dispatch after commit.
    pub ops: Vec<RepairOp>,
    /// `(space, date)` groups that had more than one live page.
    pub dates_merged: usize,
    /// Duplicate pages soft-deleted after their children moved.
    pub pages_merged: usize,
    /// Live children moved onto a keeper.
    pub children_moved: usize,
    /// The blocks a merged day written on since brought out of the Trash, for
    /// the driver to index after commit.
    pub restored: Vec<String>,
}

/// One `(space, date)` with more than one live page.
#[derive(Debug)]
struct DuplicateGroup {
    space_id: Option<String>,
    date: String,
    keeper: String,
}

/// Every `(space, date)` holding more than one live journal page, with its
/// keeper, in a stable order.
async fn select_groups(conn: &mut sqlx::SqliteConnection) -> Result<Vec<DuplicateGroup>, AppError> {
    let rows = sqlx::query!(
        r#"SELECT b.space_id, b.content AS "date!: String", MIN(b.id) AS "keeper!: String"
           FROM blocks b
           WHERE b.block_type = 'page'
             AND b.deleted_at IS NULL
             AND b.content LIKE '____-__-__'
             AND b.content GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
             AND NOT EXISTS (SELECT 1 FROM spaces s WHERE s.id = b.id)
           GROUP BY b.space_id, b.content
           HAVING COUNT(*) > 1
           ORDER BY b.space_id, b.content"#,
    )
    .fetch_all(conn)
    .await?;
    Ok(rows
        .into_iter()
        .map(|r| DuplicateGroup {
            space_id: r.space_id,
            date: r.date,
            keeper: r.keeper,
        })
        .collect())
}

/// The merged days written on since, each with its delete time: the blocks in
/// the Trash with one came after the merge had emptied it, unless a user
/// deleted the day too.
async fn select_written_on_since(
    conn: &mut sqlx::SqliteConnection,
) -> Result<Vec<(String, i64)>, AppError> {
    let rows = sqlx::query!(
        r#"SELECT b.id AS "id!: String", b.deleted_at AS "deleted_at!: i64"
           FROM blocks b
           WHERE b.block_type = 'page'
             AND b.deleted_at IS NOT NULL
             AND b.content GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
             AND EXISTS (
                 SELECT 1 FROM blocks c
                 WHERE c.parent_id = b.id AND c.deleted_at = b.deleted_at
             )
             AND EXISTS (
                 SELECT 1 FROM blocks k
                 WHERE k.block_type = 'page' AND k.deleted_at IS NULL
                   AND k.content = b.content AND k.space_id IS b.space_id AND k.id < b.id
             )
             AND EXISTS (
                 SELECT 1 FROM op_log o
                 WHERE o.block_id = b.id AND o.op_type = 'delete_block'
                   AND o.origin = 'housekeeping'
             )
             AND NOT EXISTS (
                 SELECT 1 FROM op_log o
                 WHERE o.block_id = b.id AND o.op_type = 'delete_block'
                   AND o.origin <> 'housekeeping'
             )
           ORDER BY b.id"#,
    )
    .fetch_all(conn)
    .await?;
    Ok(rows.into_iter().map(|r| (r.id, r.deleted_at)).collect())
}

/// The group's members other than the keeper, oldest first.
async fn select_duplicates(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    group: &DuplicateGroup,
) -> Result<Vec<String>, AppError> {
    Ok(sqlx::query_scalar!(
        r#"SELECT id AS "id!: String" FROM blocks b
           WHERE b.block_type = 'page'
             AND b.deleted_at IS NULL
             AND b.content = ?1
             AND b.space_id IS ?2
             AND b.id <> ?3
             AND NOT EXISTS (SELECT 1 FROM spaces s WHERE s.id = b.id)
           ORDER BY b.id"#,
        group.date,
        group.space_id,
        group.keeper,
    )
    .fetch_all(&mut **tx)
    .await?)
}

/// The live children of every page in `pages`, grouped by page and in the
/// sibling order each page displays (`id` only breaks position ties).
async fn select_children(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    pages: &[String],
) -> Result<Vec<String>, AppError> {
    let pages_json = serde_json::to_string(pages)?;
    Ok(sqlx::query_scalar!(
        r#"SELECT c.id AS "id!: String" FROM blocks c
           WHERE c.deleted_at IS NULL
             AND c.parent_id IN (SELECT value FROM json_each(?1))
           ORDER BY c.parent_id, c.position, c.id"#,
        pages_json,
    )
    .fetch_all(&mut **tx)
    .await?)
}

/// Fold one group: children onto the keeper, then delete the emptied pages.
async fn merge_group(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    state: &LoroState,
    device_id: &str,
    group: &DuplicateGroup,
    report: &mut JournalDuplicateRepair,
) -> Result<(), AppError> {
    let duplicates = select_duplicates(tx, group).await?;
    let children = select_children(tx, &duplicates).await?;
    for child in &children {
        let record = append_under(tx, state, device_id, child, &group.keeper).await?;
        report.ops.push(RepairOp::Move(record));
        report.children_moved += 1;
    }
    for page in &duplicates {
        // The invariant this repair exists for, checked in every build on
        // the write path: nothing live may be under the page when its delete
        // cohort is captured.
        let left_behind = live_child_count(tx, page).await?;
        if left_behind != 0 {
            return Err(AppError::InvalidOperation(format!(
                "repair: duplicate journal page '{page}' ({}) still has {left_behind} live \
                 children after the merge; refusing to delete it",
                group.date
            )));
        }
        report
            .ops
            .push(soft_delete(tx, state, device_id, page).await?);
        report.pages_merged += 1;
    }
    report.dates_merged += 1;
    Ok(())
}

/// Whether any date has a duplicate journal page, or a merged one written on
/// since: the read a sync session
/// probes on before the repair takes the writer.
pub async fn journal_duplicates_pending(
    conn: &mut sqlx::SqliteConnection,
) -> Result<bool, AppError> {
    Ok(!select_groups(&mut *conn).await?.is_empty()
        || !select_written_on_since(conn).await?.is_empty())
}

/// Merge every duplicate journal page onto its date's oldest page.
///
/// Idempotent by construction: a merged page is tombstoned, so its date has
/// one live page and the group is gone on the next run.
pub async fn repair_journal_duplicates(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    state: &LoroState,
    device_id: &str,
) -> Result<JournalDuplicateRepair, AppError> {
    ACTOR
        .scope(housekeeping("journal-duplicates"), async {
            let mut report = JournalDuplicateRepair::default();
            for (page, deleted_at) in select_written_on_since(tx).await? {
                let (op, cohort) = restore(tx, state, device_id, &page, deleted_at).await?;
                report.ops.push(op);
                report.restored.extend(cohort);
            }
            for group in &select_groups(tx).await? {
                merge_group(tx, state, device_id, group, &mut report).await?;
            }
            Ok(report)
        })
        .await
}

#[cfg(test)]
mod tests {
    use super::super::test_support::*;
    use super::*;
    use crate::spaces::{SPACE_PERSONAL_ULID, SPACE_WORK_ULID};
    use agaric_core::ulid::BlockId;
    use agaric_store::op::{DeleteBlockPayload, OpPayload};
    use agaric_store::op_log;
    use agaric_store::task_locals::Actor;
    use sqlx::SqlitePool;

    async fn run(pool: &SqlitePool, state: &LoroState) -> JournalDuplicateRepair {
        let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.unwrap();
        let report = repair_journal_duplicates(&mut tx, state, DEV)
            .await
            .unwrap();
        tx.commit().await.unwrap();
        report
    }

    /// A page titled `title` in `space` with `n` children whose content is
    /// `"{label} {i}"`. Returns `(page, children)`.
    async fn page_with_children(
        pool: &SqlitePool,
        title: &str,
        space: &str,
        label: &str,
        n: i64,
    ) -> (String, Vec<String>) {
        let page = next_id();
        insert(
            pool,
            Row {
                id: &page,
                block_type: "page",
                content: title,
                parent_id: None,
                page_id: Some(&page),
                space_id: Some(space),
                position: 1,
            },
        )
        .await;
        let mut children = Vec::new();
        for i in 1..=n {
            let child = next_id();
            let text = format!("{label} {i}");
            insert(
                pool,
                Row {
                    id: &child,
                    block_type: "content",
                    content: &text,
                    parent_id: Some(&page),
                    page_id: Some(&page),
                    space_id: Some(space),
                    position: i,
                },
            )
            .await;
            children.push(child);
        }
        (page, children)
    }

    async fn pending(pool: &SqlitePool) -> bool {
        let mut conn = pool.acquire().await.unwrap();
        journal_duplicates_pending(&mut conn).await.unwrap()
    }

    /// `(op_type, seq)` for every op, in seq order.
    async fn op_sequence(pool: &SqlitePool) -> Vec<(String, i64)> {
        sqlx::query_as::<_, (String, i64)>("SELECT op_type, seq FROM op_log ORDER BY seq")
            .fetch_all(pool)
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn duplicates_fold_onto_the_oldest_page_in_creation_order() {
        let (pool, _tmp) = pool_with_spaces().await;
        let state = LoroState::new();
        // The measured shape: the oldest page has a child of its own, later
        // pages each carry the day's real content.
        let (keeper, keeper_kids) =
            page_with_children(&pool, "2026-05-05", SPACE_WORK_ULID, "keeper", 1).await;
        let (dup_a, a_kids) =
            page_with_children(&pool, "2026-05-05", SPACE_WORK_ULID, "a", 2).await;
        let (dup_b, b_kids) =
            page_with_children(&pool, "2026-05-05", SPACE_WORK_ULID, "b", 1).await;

        assert!(pending(&pool).await, "a sync session runs the repair");
        let report = run(&pool, &state).await;
        assert!(!pending(&pool).await, "and the next one does not");

        assert_eq!(report.dates_merged, 1);
        assert_eq!(report.pages_merged, 2);
        assert_eq!(report.children_moved, 3);
        assert_eq!(block(&pool, &keeper).await.deleted_at, None);
        assert!(
            block(&pool, &dup_a).await.deleted_at.is_some(),
            "soft-deleted"
        );
        assert!(block(&pool, &dup_b).await.deleted_at.is_some());
        let expected: Vec<String> = keeper_kids
            .iter()
            .chain(a_kids.iter())
            .chain(b_kids.iter())
            .cloned()
            .collect();
        assert_eq!(
            children_in_order(&pool, &keeper).await,
            expected,
            "keeper ends with all children, its own first, then the rest in creation order"
        );
        for child in a_kids.iter().chain(b_kids.iter()) {
            let b = block(&pool, child).await;
            assert_eq!(b.deleted_at, None, "a moved child is live");
            assert_eq!(
                b.page_id.as_deref(),
                Some(keeper.as_str()),
                "page_id re-derived"
            );
            assert_eq!(b.space_id.as_deref(), Some(SPACE_WORK_ULID));
            assert_eq!(
                ops_on(&pool, child).await,
                vec![("move_block".to_owned(), Actor::Housekeeping.origin_tag())]
            );
        }
        assert_eq!(
            ops_on(&pool, &dup_a).await,
            vec![("delete_block".to_owned(), Actor::Housekeeping.origin_tag())]
        );
        // The rows still exist, tombstoned — never purged.
        assert_eq!(
            block(&pool, &dup_a).await.page_id.as_deref(),
            Some(dup_a.as_str())
        );
    }

    /// A line another device wrote on a day merged away goes to the Trash with
    /// the day. The next repair moves it to the day kept, unless a user deleted
    /// the merged day too.
    #[tokio::test]
    async fn a_line_written_on_a_merged_day_goes_to_the_day_kept() {
        let (pool, _tmp) = pool_with_spaces().await;
        let state = LoroState::new();
        let (keeper, _) =
            page_with_children(&pool, "2026-05-05", SPACE_WORK_ULID, "keeper", 1).await;
        let (merged, _) = page_with_children(&pool, "2026-05-05", SPACE_WORK_ULID, "a", 0).await;
        page_with_children(&pool, "2026-05-06", SPACE_WORK_ULID, "kept too", 1).await;
        let (deleted, _) = page_with_children(&pool, "2026-05-06", SPACE_WORK_ULID, "b", 0).await;
        run(&pool, &state).await;

        let mut late = Vec::new();
        for day in [&merged, &deleted] {
            let line = next_id();
            insert(
                &pool,
                Row {
                    id: &line,
                    block_type: "content",
                    content: "late",
                    parent_id: Some(day),
                    page_id: Some(day),
                    space_id: Some(SPACE_WORK_ULID),
                    position: 1,
                },
            )
            .await;
            sqlx::query("UPDATE blocks SET deleted_at = ? WHERE id = ?")
                .bind(block(&pool, day).await.deleted_at)
                .bind(&line)
                .execute(&pool)
                .await
                .unwrap();
            late.push(line);
        }
        op_log::append_local_op(
            &pool,
            DEV,
            OpPayload::DeleteBlock(DeleteBlockPayload {
                block_id: BlockId::from_trusted(&deleted),
            }),
        )
        .await
        .unwrap();

        assert!(pending(&pool).await, "a sync session runs the repair");
        let report = run(&pool, &state).await;
        assert!(!pending(&pool).await, "and the next one does not");

        assert_eq!(
            children_in_order(&pool, &keeper).await.last(),
            Some(&late[0])
        );
        assert_eq!(report.children_moved, 1);
        assert_eq!(block(&pool, &late[0]).await.deleted_at, None);
        assert!(block(&pool, &merged).await.deleted_at.is_some());
        assert_eq!(
            block(&pool, &late[1]).await.deleted_at,
            block(&pool, &deleted).await.deleted_at,
            "the day a user deleted stays in the Trash with its line"
        );
    }

    // Guard: children move BEFORE the delete, so the delete cohort is the
    // page alone and no child is ever tombstoned.
    #[tokio::test]
    async fn children_are_moved_before_the_page_is_deleted() {
        let (pool, _tmp) = pool_with_spaces().await;
        let state = LoroState::new();
        let (_keeper, _) =
            page_with_children(&pool, "2026-05-07", SPACE_WORK_ULID, "keeper", 1).await;
        let (_, kids) = page_with_children(&pool, "2026-05-07", SPACE_WORK_ULID, "d", 3).await;

        run(&pool, &state).await;

        // Every move precedes the delete in the op log.
        let seq = op_sequence(&pool).await;
        let delete_seq = seq
            .iter()
            .find(|(t, _)| t == "delete_block")
            .map(|(_, s)| *s)
            .expect("the duplicate was deleted");
        let moves: Vec<i64> = seq
            .iter()
            .filter(|(t, _)| t == "move_block")
            .map(|(_, s)| *s)
            .collect();
        assert_eq!(moves.len(), 3);
        assert!(
            moves.iter().all(|s| *s < delete_seq),
            "moves {moves:?} must all precede the delete at seq {delete_seq}"
        );
        // And the delete's cohort — what a restore would bring back — is the
        // page alone.
        for kid in &kids {
            assert_eq!(block(&pool, kid).await.deleted_at, None);
        }
    }

    // Guard: `position`, not `id`, is the sibling order of record. A user who
    // dragged a block up on the losing page must find it in that place on
    // the keeper, so the children are appended in position order — the same
    // `(position, id)` every listing reads.
    #[tokio::test]
    async fn children_keep_their_position_order_not_their_creation_order() {
        let (pool, _tmp) = pool_with_spaces().await;
        let state = LoroState::new();
        let (keeper, keeper_kids) =
            page_with_children(&pool, "2026-05-09", SPACE_WORK_ULID, "keeper", 1).await;
        // Three children created in order c1, c2, c3 and then rearranged by
        // the user to sit at positions 3, 2, 1: the page reads c3, c2, c1.
        let dup = next_id();
        insert(
            &pool,
            Row {
                id: &dup,
                block_type: "page",
                content: "2026-05-09",
                parent_id: None,
                page_id: Some(&dup),
                space_id: Some(SPACE_WORK_ULID),
                position: 1,
            },
        )
        .await;
        let mut created = Vec::new();
        for (i, position) in [3_i64, 2, 1].into_iter().enumerate() {
            let child = next_id();
            let text = format!("d {i}");
            insert(
                &pool,
                Row {
                    id: &child,
                    block_type: "content",
                    content: &text,
                    parent_id: Some(&dup),
                    page_id: Some(&dup),
                    space_id: Some(SPACE_WORK_ULID),
                    position,
                },
            )
            .await;
            created.push(child);
        }
        assert_eq!(
            children_in_order(&pool, &dup).await,
            vec![created[2].clone(), created[1].clone(), created[0].clone()],
            "fixture: the page reads c3, c2, c1"
        );

        run(&pool, &state).await;

        assert_eq!(
            children_in_order(&pool, &keeper).await,
            vec![
                keeper_kids[0].clone(),
                created[2].clone(),
                created[1].clone(),
                created[0].clone(),
            ],
            "the keeper reads its own child, then c3, c2, c1 — the order the user left"
        );
    }

    // Guard: the digit mask, not `LIKE '____-__-__'`. The title is exactly
    // ten characters in the date's shape — `_` matches any character, so
    // `LIKE` alone accepts it and only the `GLOB` digit mask refuses it. (An
    // eleven-character `notes-on-me` would fail the `LIKE` too and prove
    // nothing.)
    #[tokio::test]
    async fn date_shaped_but_not_a_date_is_not_merged() {
        let (pool, _tmp) = pool_with_spaces().await;
        let state = LoroState::new();
        assert_eq!("note-on-me".len(), "2026-05-05".len());
        let (a, _) = page_with_children(&pool, "note-on-me", SPACE_WORK_ULID, "a", 1).await;
        let (b, _) = page_with_children(&pool, "note-on-me", SPACE_WORK_ULID, "b", 1).await;

        let report = run(&pool, &state).await;

        assert_eq!(report.dates_merged, 0);
        assert_eq!(block(&pool, &a).await.deleted_at, None);
        assert_eq!(block(&pool, &b).await.deleted_at, None);
        assert_eq!(op_count(&pool).await, 0, "no op may be emitted");
    }

    // Guard: spaces are namespaces — one date per space is not a duplicate.
    #[tokio::test]
    async fn the_same_date_in_two_spaces_is_not_merged() {
        let (pool, _tmp) = pool_with_spaces().await;
        let state = LoroState::new();
        let (work, _) = page_with_children(&pool, "2026-05-08", SPACE_WORK_ULID, "w", 1).await;
        let (personal, _) =
            page_with_children(&pool, "2026-05-08", SPACE_PERSONAL_ULID, "p", 1).await;

        let report = run(&pool, &state).await;

        assert_eq!(report.dates_merged, 0);
        assert_eq!(block(&pool, &work).await.deleted_at, None);
        assert_eq!(block(&pool, &personal).await.deleted_at, None);
        assert_eq!(op_count(&pool).await, 0);
    }

    #[tokio::test]
    async fn rerun_is_a_noop() {
        let (pool, _tmp) = pool_with_spaces().await;
        let state = LoroState::new();
        let (keeper, _) = page_with_children(&pool, "2026-05-06", SPACE_WORK_ULID, "k", 1).await;
        let (_dup, _) = page_with_children(&pool, "2026-05-06", SPACE_WORK_ULID, "d", 2).await;
        let first = run(&pool, &state).await;
        assert_eq!(first.pages_merged, 1);
        let ops_after_first = op_count(&pool).await;

        let again = run(&pool, &state).await;

        assert_eq!(again.dates_merged, 0);
        assert_eq!(again.pages_merged, 0);
        assert_eq!(again.children_moved, 0);
        assert_eq!(
            op_count(&pool).await,
            ops_after_first,
            "a re-run emits nothing"
        );
        assert_eq!(children_in_order(&pool, &keeper).await.len(), 3);
    }

    /// A child moved to a place no page owns would be live and shown nowhere,
    /// so the repair's transaction fails instead.
    #[tokio::test]
    async fn a_child_that_lands_outside_every_page_fails_the_repair() {
        let (pool, _tmp) = pool_with_spaces().await;
        let state = LoroState::new();
        let (_, children) = page_with_children(&pool, "2026-05-07", SPACE_WORK_ULID, "c", 1).await;
        let pageless = next_id();
        insert(
            &pool,
            Row {
                id: &pageless,
                block_type: "content",
                content: "no page",
                parent_id: None,
                page_id: None,
                space_id: Some(SPACE_WORK_ULID),
                position: 9,
            },
        )
        .await;

        let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.unwrap();
        let moved = append_under(&mut tx, &state, DEV, &children[0], &pageless).await;

        assert!(
            matches!(moved, Err(AppError::InvalidOperation(_))),
            "{moved:?}"
        );
    }
}
