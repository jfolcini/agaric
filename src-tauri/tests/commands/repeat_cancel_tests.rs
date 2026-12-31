//! Cancelling a repeating task: what goes to the Trash on every path that can
//! cancel, the skipped occurrence, their undo, and what a batch says it left out.

use crate::prelude::*;
use agaric_lib::commands::set_todo_state_batch_reporting_inner;
use agaric_store::op::OpRef;

pub(crate) struct Vault {
    pub(crate) dev: &'static str,
    pub(crate) pool: SqlitePool,
    pub(crate) mat: Materializer,
    _dir: tempfile::TempDir,
}

/// Every live task: its content, state and due date, oldest first.
type Tasks = Vec<(String, Option<String>, Option<String>)>;

impl Vault {
    pub(crate) async fn new() -> Self {
        Self::on(DEV).await
    }

    /// An empty vault on the device `dev`.
    pub(crate) async fn on(dev: &'static str) -> Self {
        let (pool, dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());
        Self {
            dev,
            pool,
            mat,
            _dir: dir,
        }
    }

    pub(crate) async fn block(&self, content: &str, parent: Option<&BlockId>) -> BlockId {
        create_block_inner(
            &self.pool,
            self.dev,
            &self.mat,
            "content".into(),
            content.into(),
            parent.cloned(),
            None,
        )
        .await
        .unwrap()
        .id
    }

    async fn page(&self) -> BlockId {
        let (kind, title) = ("page".into(), "Chores".into());
        create_block_inner(&self.pool, DEV, &self.mat, kind, title, None, None)
            .await
            .unwrap()
            .id
    }

    async fn live(&self, id: &BlockId) -> bool {
        sqlx::query_scalar("SELECT deleted_at IS NULL FROM blocks WHERE id = ?")
            .bind(id.as_str())
            .fetch_one(&self.pool)
            .await
            .unwrap()
    }

    /// A daily task due 2025-06-15.
    async fn daily(&self, content: &str) -> BlockId {
        self.daily_under(content, None).await
    }

    async fn daily_under(&self, content: &str, parent: Option<&BlockId>) -> BlockId {
        let id = self.block(content, parent).await;
        self.set(&id, "TODO", false).await;
        set_due_date_inner(
            &self.pool,
            DEV,
            &self.mat,
            id.as_str().into(),
            Some("2025-06-15".into()),
        )
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO block_properties (block_id, key, value_text) VALUES (?, 'repeat', 'daily')",
        )
        .bind(id.as_str())
        .execute(&self.pool)
        .await
        .unwrap();
        id
    }

    /// Set the state as the UI does, and the refs its undo entry holds.
    pub(crate) async fn set(&self, id: &BlockId, state: &str, skip_occurrence: bool) -> Vec<OpRef> {
        let set = capture_op_refs(Box::pin(set_todo_state_reporting_inner(
            &self.pool,
            self.dev,
            &self.mat,
            id.as_str().into(),
            Some(state.into()),
            skip_occurrence,
        )))
        .await
        .unwrap();
        self.mat.flush_background().await.unwrap();
        set.op_refs
    }

    /// Undo `refs`, and the refs a redo takes.
    pub(crate) async fn undo(&self, refs: Vec<OpRef>) -> Vec<OpRef> {
        let refs = refs.into_iter().rev().collect();
        let undone = undo_ops_inner(&self.pool, self.dev, &self.mat, refs)
            .await
            .unwrap();
        self.mat.flush_background().await.unwrap();
        undone.into_iter().map(|op| op.new_op_ref).collect()
    }

    /// Redo what [`Self::undo`] took back, the first op written first.
    pub(crate) async fn redo(&self, undone: Vec<OpRef>) {
        for op in undone.into_iter().rev() {
            redo_page_op_inner(&self.pool, self.dev, &self.mat, op.device_id, op.seq)
                .await
                .unwrap();
        }
        self.mat.flush_background().await.unwrap();
    }

    async fn tasks(&self) -> Tasks {
        sqlx::query_as(
            "SELECT content, todo_state, due_date FROM blocks
             WHERE deleted_at IS NULL AND todo_state IS NOT NULL ORDER BY id",
        )
        .fetch_all(&self.pool)
        .await
        .unwrap()
    }

    /// The one open occurrence of a task due 2025-06-15.
    async fn next(&self) -> BlockId {
        let id: String = sqlx::query_scalar(
            "SELECT id FROM blocks WHERE due_date = '2025-06-16' AND deleted_at IS NULL",
        )
        .fetch_one(&self.pool)
        .await
        .unwrap();
        BlockId::from(id)
    }
}

fn tasks(rows: &[(&str, &str)]) -> Tasks {
    rows.iter()
        .map(|(state, due)| {
            (
                "water".to_owned(),
                Some((*state).to_owned()),
                Some((*due).to_owned()),
            )
        })
        .collect()
}

const DAY_1: &str = "2025-06-15";
const DAY_2: &str = "2025-06-16";

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn skipping_an_occurrence_makes_the_next_and_one_undo_takes_both_back() {
    let v = Vault::new().await;
    let id = v.daily("water").await;

    let refs = v.set(&id, "CANCELLED", true).await;
    assert_eq!(
        v.tasks().await,
        tasks(&[("CANCELLED", DAY_1), ("TODO", DAY_2)])
    );

    v.undo(refs).await;
    assert_eq!(v.tasks().await, tasks(&[("TODO", DAY_1)]));
}

/// How a task is cancelled, the ones that ask nobody included.
#[derive(Clone, Copy, Debug)]
enum Path {
    State,
    Property,
    StateBatch,
    PropertyBatch,
    PageSource,
}

const PATHS: [Path; 5] = [
    Path::State,
    Path::Property,
    Path::StateBatch,
    Path::PropertyBatch,
    Path::PageSource,
];

impl Vault {
    /// Cancel `id`, on the page `page`, and the refs the undo entry holds.
    async fn cancel(&self, path: Path, id: &BlockId, page: &BlockId) -> Vec<OpRef> {
        let (pool, mat) = (&self.pool, &self.mat);
        let state = || Some("CANCELLED".to_owned());
        let refs = match path {
            Path::State => self.set(id, "CANCELLED", false).await,
            Path::Property => {
                capture_op_refs(Box::pin(set_property_inner(
                    pool,
                    DEV,
                    mat,
                    id.as_str().into(),
                    "todo_state".into(),
                    state(),
                    None,
                    None,
                    None,
                    None,
                    None,
                )))
                .await
                .unwrap()
                .op_refs
            }
            Path::StateBatch => {
                let ids = vec![id.clone()];
                capture_op_refs(Box::pin(set_todo_state_batch_inner(
                    pool,
                    DEV,
                    mat,
                    ids,
                    state(),
                )))
                .await
                .unwrap()
                .op_refs
            }
            Path::PropertyBatch => {
                let (ids, key) = (vec![id.clone()], "todo_state".into());
                capture_op_refs(Box::pin(set_property_batch_inner(
                    pool,
                    DEV,
                    mat,
                    ids,
                    key,
                    state(),
                )))
                .await
                .unwrap()
                .op_refs
            }
            Path::PageSource => {
                let base = get_page_buffer_inner(pool, page.as_str()).await.unwrap();
                let is_done = |line: &&str| line.starts_with("- [x] ");
                let done = base.text.lines().find(is_done).unwrap();
                let stamp = format!(" ✅ {}", chrono::Local::now().format("%Y-%m-%d"));
                let cancelled = done.replacen("[x]", "[-]", 1).replacen(&stamp, "", 1);
                let source = base.text.replacen(done, &cancelled, 1);
                let flags = SourceSaveFlags {
                    line_ids: base.line_ids,
                    merge: false,
                    front_block: false,
                };
                let save = apply_page_source_inner(
                    pool,
                    DEV,
                    mat,
                    page.as_str(),
                    source,
                    base.source,
                    flags,
                );
                capture_op_refs(Box::pin(save)).await.unwrap().op_refs
            }
        };
        mat.flush_background().await.unwrap();
        refs
    }

    async fn indexed(&self, id: &BlockId) -> bool {
        sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM fts_blocks WHERE block_id = ?)")
            .bind(id.as_str())
            .fetch_one(&self.pool)
            .await
            .unwrap()
    }
}

/// The state cycle passes DONE on its way to CANCELLED, so the next occurrence
/// is there already.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancelling_a_completed_task_trashes_its_open_next_occurrence_on_every_path() {
    for path in PATHS {
        let v = Vault::new().await;
        let page = v.page().await;
        let id = v.daily_under("water", Some(&page)).await;
        v.set(&id, "DONE", false).await;
        let note = v.block("a note", Some(&v.next().await)).await;
        v.mat.flush_background().await.unwrap();
        assert!(v.indexed(&note).await, "sanity: the note is indexed");
        let completed = tasks(&[("DONE", DAY_1), ("TODO", DAY_2)]);
        let ended = tasks(&[("CANCELLED", DAY_1)]);

        let refs = v.cancel(path, &id, &page).await;
        assert_eq!(v.tasks().await, ended, "{path:?}");
        assert!(!v.live(&note).await, "its sub-block goes too, {path:?}");
        assert!(!v.indexed(&note).await, "and leaves the index, {path:?}");

        let undone = v.undo(refs).await;
        assert_eq!(v.tasks().await, completed, "one undo, {path:?}");
        assert!(v.live(&note).await, "with its sub-block, {path:?}");

        v.redo(undone).await;
        assert_eq!(v.tasks().await, ended, "redo, {path:?}");
        assert!(!v.live(&note).await, "redo, {path:?}");
    }
}

/// Not one made and trashed at once, which the Trash would show.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancelling_an_open_task_makes_no_occurrence() {
    let v = Vault::new().await;
    let id = v.daily("water").await;

    v.set(&id, "CANCELLED", false).await;

    let made: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE content = 'water'")
        .fetch_one(&v.pool)
        .await
        .unwrap();
    assert_eq!(made, 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancelling_leaves_every_other_task_of_the_page() {
    for path in PATHS {
        let v = Vault::new().await;
        let page = v.page().await;
        let first = v.daily_under("water", Some(&page)).await;
        v.set(&first, "DONE", false).await;
        let second = v.next().await;
        v.set(&second, "DONE", false).await;
        let other = v.daily_under("water", Some(&page)).await;
        v.set(&other, "DONE", false).await;

        v.cancel(path, &first, &page).await;

        assert_eq!(
            v.tasks().await,
            tasks(&[
                ("CANCELLED", DAY_1),
                ("DONE", DAY_2),
                ("TODO", "2025-06-17"),
                ("DONE", DAY_1),
                ("TODO", DAY_2),
            ]),
            "the done next one, the one made from it, another series, {path:?}"
        );
    }
}

/// Skipping one already completed changes nothing else: its next occurrence
/// is there.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn skipping_a_completed_task_keeps_its_next_occurrence() {
    let v = Vault::new().await;
    let id = v.daily("water").await;
    v.set(&id, "DONE", false).await;
    v.set(&id, "CANCELLED", true).await;
    assert_eq!(
        v.tasks().await,
        tasks(&[("CANCELLED", DAY_1), ("TODO", DAY_2)])
    );

    v.set(&id, "CANCELLED", false).await;
    assert_eq!(
        v.tasks().await,
        tasks(&[("CANCELLED", DAY_1), ("TODO", DAY_2)]),
        "a task already cancelled ends nothing"
    );
}

/// Nor when its next occurrence is on another date by now, or was completed.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn skipping_a_completed_task_makes_no_second_occurrence() {
    let v = Vault::new().await;
    let id = v.daily("water").await;
    v.set(&id, "DONE", false).await;
    let next = v.next().await;
    set_due_date_inner(
        &v.pool,
        DEV,
        &v.mat,
        next.as_str().into(),
        Some("2025-07-01".into()),
    )
    .await
    .unwrap();
    v.set(&id, "CANCELLED", true).await;
    assert_eq!(
        v.tasks().await,
        tasks(&[("CANCELLED", DAY_1), ("TODO", "2025-07-01")]),
        "moved"
    );

    let v = Vault::new().await;
    let id = v.daily("water").await;
    v.set(&id, "DONE", false).await;
    v.set(&v.next().await, "DONE", false).await;
    v.set(&id, "CANCELLED", true).await;
    assert_eq!(
        v.tasks().await,
        tasks(&[
            ("CANCELLED", DAY_1),
            ("DONE", DAY_2),
            ("TODO", "2025-06-17")
        ]),
        "completed"
    );
}

/// A task completed in a batch has no next occurrence, so skipping it makes one.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn skipping_a_task_completed_in_a_batch_makes_its_next_occurrence() {
    let v = Vault::new().await;
    let id = v.daily("water").await;
    set_todo_state_batch_inner(&v.pool, DEV, &v.mat, vec![id.clone()], Some("DONE".into()))
        .await
        .unwrap();
    v.set(&id, "CANCELLED", true).await;
    assert_eq!(
        v.tasks().await,
        tasks(&[("CANCELLED", DAY_1), ("TODO", DAY_2)])
    );
}

/// A batch that cancels a task and its next occurrence keeps both, and one
/// occurrence nested in another goes to the Trash with it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_batch_ends_each_series_once() {
    let v = Vault::new().await;
    let ids = vec![v.daily("water").await, v.daily("water").await];
    for id in &ids {
        v.set(id, "DONE", false).await;
    }
    let next: Vec<String> =
        sqlx::query_scalar("SELECT id FROM blocks WHERE due_date = '2025-06-16' ORDER BY id")
            .fetch_all(&v.pool)
            .await
            .unwrap();
    sqlx::query("UPDATE blocks SET parent_id = ? WHERE id = ?")
        .bind(&next[0])
        .bind(&next[1])
        .execute(&v.pool)
        .await
        .unwrap();
    let cancel = |ids: Vec<BlockId>| {
        set_todo_state_batch_inner(&v.pool, DEV, &v.mat, ids, Some("CANCELLED".into()))
    };
    cancel(ids.clone()).await.unwrap();
    assert_eq!(
        v.tasks().await,
        tasks(&[("CANCELLED", DAY_1), ("CANCELLED", DAY_1)])
    );

    let v = Vault::new().await;
    let id = v.daily("water").await;
    v.set(&id, "DONE", false).await;
    let both = vec![id, v.next().await];
    set_todo_state_batch_inner(&v.pool, DEV, &v.mat, both, Some("CANCELLED".into()))
        .await
        .unwrap();
    assert_eq!(
        v.tasks().await,
        tasks(&[("CANCELLED", DAY_1), ("CANCELLED", DAY_2)])
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn skipping_means_nothing_for_another_state() {
    let v = Vault::new().await;
    let id = v.daily("water").await;
    v.set(&id, "DOING", true).await;
    assert_eq!(v.tasks().await, tasks(&[("DOING", DAY_1)]));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_batch_answers_how_many_repeating_tasks_it_completed() {
    let v = Vault::new().await;
    let open = v.daily("water").await;
    let done = v.daily("water").await;
    let plain = v.block("plain", None).await;
    let gone = v.daily("water").await;
    sqlx::query("UPDATE blocks SET deleted_at = 1 WHERE id = ?")
        .bind(gone.as_str())
        .execute(&v.pool)
        .await
        .unwrap();
    let ids = vec![open, done, plain, gone];

    let skipped = |state: &'static str| {
        let ids = ids.clone();
        let v = &v;
        async move {
            let set =
                set_todo_state_batch_reporting_inner(&v.pool, DEV, &v.mat, ids, Some(state.into()))
                    .await
                    .unwrap();
            (set.updated, set.repeats_skipped)
        }
    };
    assert_eq!(
        skipped("DOING").await,
        (3, 0),
        "a state that completes nothing"
    );
    sqlx::query("UPDATE blocks SET todo_state = 'DONE' WHERE id = ?")
        .bind(ids[1].as_str())
        .execute(&v.pool)
        .await
        .unwrap();
    assert_eq!(
        skipped("DONE").await,
        (3, 1),
        "the open repeating task, not the done, the plain or the deleted one"
    );
    assert_eq!(skipped("CANCELLED").await, (3, 0));
}
