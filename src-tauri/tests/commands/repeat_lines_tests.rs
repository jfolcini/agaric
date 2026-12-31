//! The lines under a repeating task: what its next occurrence copies, what it
//! does not, and what an undo and a second device make of them.
//!
//! A page is written and read as its Document text, which shows a line's place,
//! text, task state, dates and properties at once. The date a task was
//! completed on, today, reads `TODAY`.

use crate::prelude::*;
use crate::repeat_cancel_tests::Vault;
use agaric_engine::loro::doc_key::doc_of;
use agaric_store::op::OpRef;
use agaric_store::space::SpaceId;
use agaric_sync::sync_protocol::loro_sync::{ApplyOutcome, apply_remote, prepare_outgoing};

impl Vault {
    /// A page of the test space holding `text`.
    async fn written(&self, text: &str) -> BlockId {
        let page = space_page(&self.pool, &self.mat).await;
        self.write(&page, text).await;
        page
    }

    async fn write(&self, page: &BlockId, text: &str) {
        let line_ids = text.split('\n').map(|_| None).collect();
        let base = self.buffer(page).await;
        self.apply(page, text.to_owned(), base.source, line_ids)
            .await;
    }

    async fn purge(&self, id: BlockId) {
        delete_block_inner(&self.pool, self.dev, &self.mat, id.clone())
            .await
            .unwrap();
        purge_block_inner(&self.pool, self.dev, &self.mat, id)
            .await
            .unwrap();
        settle(&self.mat).await;
    }

    /// Save the page with each line of its text as `edit` makes it, or without
    /// it, as *Edit as Markdown* does, and the refs its undo entry holds.
    async fn edit(&self, page: &BlockId, edit: impl Fn(&str) -> Option<String>) -> Vec<OpRef> {
        let base = self.buffer(page).await;
        let (text, line_ids): (Vec<_>, Vec<_>) = base
            .text
            .split('\n')
            .zip(base.line_ids)
            .filter_map(|(line, id)| Some((edit(line)?, id)))
            .unzip();
        self.apply(page, text.join("\n"), base.source, line_ids)
            .await
    }

    async fn apply(
        &self,
        page: &BlockId,
        text: String,
        base: String,
        line_ids: Vec<Option<String>>,
    ) -> Vec<OpRef> {
        let merge = false;
        let flags = SourceSaveFlags {
            merge,
            front_block: false,
            line_ids,
        };
        let (pool, mat) = (&self.pool, &self.mat);
        let save = apply_page_source_inner(pool, self.dev, mat, page.as_str(), text, base, flags);
        let saved = capture_op_refs(Box::pin(save)).await.unwrap();
        settle(mat).await;
        saved.op_refs
    }

    async fn buffer(&self, page: &BlockId) -> PageBuffer {
        get_page_buffer_inner(&self.pool, page.as_str())
            .await
            .unwrap()
    }

    /// The page's text.
    async fn text(&self, page: &BlockId) -> String {
        let today = chrono::Local::now().format("%Y-%m-%d").to_string();
        self.buffer(page).await.text.replace(&today, "TODAY")
    }

    /// The live blocks whose text is `content`, oldest first.
    async fn all(&self, content: &str) -> Vec<BlockId> {
        sqlx::query_scalar(
            "SELECT id FROM blocks WHERE content = ? AND deleted_at IS NULL ORDER BY id",
        )
        .bind(content)
        .fetch_all(&self.pool)
        .await
        .unwrap()
        .into_iter()
        .map(|id: String| BlockId::from(id))
        .collect()
    }

    /// The only live block whose text is `content`.
    async fn one(&self, content: &str) -> BlockId {
        let [id] = self.all(content).await.try_into().unwrap();
        id
    }

    /// The old and the new block whose text is `content`.
    async fn pair(&self, content: &str) -> [BlockId; 2] {
        self.all(content).await.try_into().unwrap()
    }

    /// Declare `key` with the type `value_type` and set it on `id`.
    async fn add_property(&self, id: &BlockId, key: &str, value_type: &str, value: &str) {
        let (pool, mat) = (&self.pool, &self.mat);
        let (def, ty) = (key.to_owned(), value_type.to_owned());
        create_property_def_inner(pool, self.dev, mat, TEST_SPACE_ID, def, ty, None)
            .await
            .unwrap();
        let of_type = |ty: &str| (value_type == ty).then(|| value.to_owned());
        set_property_inner(
            pool,
            self.dev,
            mat,
            id.as_str().into(),
            key.into(),
            None,
            None,
            of_type("date"),
            of_type("ref"),
            None,
            None,
        )
        .await
        .unwrap();
        settle(mat).await;
    }

    async fn edit_text(&self, id: &BlockId, text: String) {
        edit_block_inner(&self.pool, self.dev, &self.mat, id.clone(), text)
            .await
            .unwrap();
        settle(&self.mat).await;
    }

    async fn exec(&self, sql: &'static str, id: &BlockId) {
        let query = sqlx::query(sql).bind(id.as_str());
        query.execute(&self.pool).await.unwrap();
    }

    /// Complete the task and see its next occurrence made with nothing under
    /// it, though it has a line.
    async fn completes_without_its_lines(&self, task: &BlockId, why: &str) {
        self.set(task, "DONE", false).await;
        let [done, next] = self.pair("review").await;
        let state = "SELECT todo_state || ' ' || due_date FROM blocks WHERE id = ?";
        assert_eq!(
            self.column(state, &done).await,
            ["DONE 2025-06-15"],
            "{why}"
        );
        assert_eq!(
            self.column(state, &next).await,
            ["TODO 2025-06-22"],
            "{why}"
        );
        let under = "SELECT id FROM blocks WHERE parent_id = ? LIMIT 1";
        assert_eq!(self.column(under, &done).await.len(), 1, "sanity, {why}");
        assert_eq!(
            self.column(under, &next).await,
            Vec::<String>::new(),
            "{why}"
        );
    }

    async fn column(&self, sql: &'static str, id: &BlockId) -> Vec<String> {
        sqlx::query_scalar(sql)
            .bind(id.as_str())
            .fetch_all(&self.pool)
            .await
            .unwrap()
    }

    async fn tags(&self, id: &BlockId) -> Vec<String> {
        self.column(
            "SELECT tag_id FROM block_tags WHERE block_id = ? ORDER BY tag_id",
            id,
        )
        .await
    }

    async fn keys(&self, id: &BlockId) -> Vec<String> {
        self.column(
            "SELECT key FROM block_properties WHERE block_id = ? ORDER BY key",
            id,
        )
        .await
    }

    async fn tag(&self, name: &str) -> BlockId {
        let scope = test_space_scope();
        let (kind, name) = ("tag".into(), name.into());
        create_block_inner_with_space(
            &self.pool, self.dev, &self.mat, kind, name, None, None, &scope, None,
        )
        .await
        .unwrap()
        .id
    }

    async fn attach_tag(&self, id: &BlockId, tag: &BlockId) {
        add_tag_inner(&self.pool, self.dev, &self.mat, id.clone(), tag.clone())
            .await
            .unwrap();
    }
}

const WEEKLY: &str = "\
- [ ] review 🔁 every week 📅 2025-06-15
  - [x] inbox
    + why
  - [/] mail
    - [-] lists
      - [ ] deep
  - bullet
  1. first
  2. second
  + # Notes
    effort:: 3
  - [ ] pay ⏫
";

/// `before`, a page whose first line is a weekly task due 2025-06-15, once
/// that task is DONE, and then its next occurrence with `lines` under it.
fn completed(before: &str, lines: &str) -> String {
    let (task, _) = before.split_once('\n').unwrap();
    let done = before.replacen("- [ ] ", "- [x] ", 1);
    let done = done.replacen("2025-06-15", "2025-06-15 ✅ TODAY", 1);
    let next = task.replacen("2025-06-15", "2025-06-22", 1);
    format!("{done}{next}\n{lines}")
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_next_occurrence_has_every_line_in_order_with_its_tasks_open() {
    let v = Vault::new().await;
    let page = v.written(WEEKLY).await;
    let before = v.text(&page).await;

    v.set(&v.one("review").await, "DONE", false).await;

    let lines = "  - [ ] inbox
    + why
  - [ ] mail
    - [ ] lists
      - [ ] deep
  - bullet
  1. first
  2. second
  + # Notes
    effort:: 3
  - [ ] pay ⏫
";
    assert_eq!(v.text(&page).await, completed(&before, lines));
    let [_, inbox] = v.pair("inbox").await;
    assert_eq!(v.keys(&inbox).await, ["created_at"], "no old completed_at");
    let [_, why] = v.pair("why").await;
    assert_eq!(v.keys(&why).await, Vec::<String>::new());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn one_undo_leaves_the_page_as_it_was_and_a_redo_brings_the_lines_back() {
    let v = Vault::new().await;
    let page = v.written(WEEKLY).await;
    let task = v.one("review").await;
    let before = v.buffer(&page).await;

    let refs = v.set(&task, "DONE", false).await;
    let done = v.buffer(&page).await;

    let undone = v.undo(refs).await;
    let after = v.buffer(&page).await;
    assert_eq!(after.source, before.source, "undo");

    v.redo(undone).await;
    assert_eq!(v.buffer(&page).await.source, done.source, "redo");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_lines_own_dates_move_with_the_task_and_no_other_date_does() {
    let v = Vault::new().await;
    let page = v
        .written(
            "\
- [ ] review 🔁 every week 📅 2025-06-15
  - [ ] ask ⏳ 2025-05-30 📅 2025-06-13
  - since 2025-06-13
",
        )
        .await;
    let since = v.one("since 2025-06-13").await;
    v.add_property(&since, "since", "date", "2025-06-13").await;
    let before = v.text(&page).await;

    v.set(&v.one("review").await, "DONE", false).await;

    let lines = "  - [ ] ask ⏳ 2025-06-06 📅 2025-06-20
  - since 2025-06-13
    since:: 2025-06-13
";
    assert_eq!(v.text(&page).await, completed(&before, lines));
}

/// A task with only a scheduled date moves its lines as far as that one.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_scheduled_task_moves_the_dates_of_its_lines_as_well() {
    let v = Vault::new().await;
    let text = "- [ ] review 🔁 every week ⏳ 2025-06-15\n  - [ ] ask 📅 2025-06-13\n";
    let page = v.written(text).await;
    v.set(&v.one("review").await, "DONE", false).await;
    let text = v.text(&page).await;
    assert!(
        text.ends_with("⏳ 2025-06-22\n  - [ ] ask 📅 2025-06-20\n"),
        "{text}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_repeating_line_is_copied_once_and_starts_a_series_of_its_own() {
    let v = Vault::new().await;
    let page = v
        .written(
            "\
- [ ] review 🔁 every week 📅 2025-06-15
  - [ ] bins 🔁 every day ⏳ 2025-06-13 📅 2025-06-14
    - to the kerb
  - [ ] last
",
        )
        .await;
    v.set(&v.one("bins").await, "DONE", false).await;
    let [_, second] = v.pair("bins").await;
    v.edit_text(&second, "bins and boxes".into()).await;
    v.set(&second, "DONE", false).await;
    let before = v.text(&page).await;
    assert_eq!(
        before.matches("- to the kerb").count(),
        3,
        "sanity: {before}"
    );

    v.set(&v.one("review").await, "DONE", false).await;

    let lines = "  - [ ] bins and boxes 🔁 every day ⏳ 2025-06-20 📅 2025-06-21
    - to the kerb
  - [ ] last
";
    assert_eq!(v.text(&page).await, completed(&before, lines));
    let copy = v.all("bins and boxes").await.pop().unwrap();
    assert_eq!(
        v.keys(&copy).await,
        ["created_at", "repeat"],
        "neither repeat-origin nor repeat-seq"
    );

    v.set(&copy, "DONE", false).await;
    let text = v.text(&page).await;
    assert_eq!(
        text.matches("⏳ 2025-06-21 📅 2025-06-22").count(),
        1,
        "the copy goes on by itself: {text}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn tags_references_and_shown_files_are_copied_and_attached_files_and_pages_are_not() {
    let v = Vault::new().await;
    let page = v
        .written("- [ ] review 🔁 every week 📅 2025-06-15\n  - photo\n    - inbox\n  - link\n")
        .await;
    let task = v.one("review").await;
    let (photo, inbox, link) = (
        v.one("photo").await,
        v.one("inbox").await,
        v.one("link").await,
    );
    let home = v.tag("home").await;
    v.attach_tag(&task, &home).await;
    v.attach_tag(&inbox, &home).await;
    let nested = create_page_in_space_inner(
        &v.pool,
        v.dev,
        &v.mat,
        Some(task.to_string()),
        "Below".into(),
        TEST_SPACE_ID.into(),
    )
    .await
    .unwrap();
    let on_nested = v.block("on that page", Some(&nested)).await;
    let dir = tempfile::TempDir::new().unwrap();
    let mut files = Vec::new();
    for name in ["shown.png", "attached.png"] {
        let (pool, name, mime) = (&v.pool, name.into(), "image/png".into());
        let (block, bytes) = (photo.clone(), b"png".to_vec());
        let file = add_attachment_with_bytes_inner(
            pool,
            v.dev,
            &v.mat,
            dir.path(),
            block,
            name,
            mime,
            bytes,
        );
        files.push(file.await.unwrap().id);
    }
    let picture = format!("![shown.png](attachment:{})", files[0]);
    v.edit_text(&photo, picture.clone()).await;
    let reference = format!("see (({inbox}))");
    v.edit_text(&link, reference.clone()).await;
    v.add_property(&link, "about", "ref", inbox.as_str()).await;

    v.set(&task, "DONE", false).await;

    let [_, copy] = v.pair("inbox").await;
    assert_eq!(v.tags(&copy).await, [home.to_string()]);
    let [_, copy] = v.pair(&picture).await;
    assert_eq!(v.tags(&copy).await, Vec::<String>::new());
    let files_of = "SELECT filename FROM attachments WHERE block_id = ? ORDER BY filename";
    assert_eq!(v.column(files_of, &copy).await, Vec::<String>::new());
    assert_eq!(
        v.column(files_of, &photo).await,
        ["attached.png", "shown.png"]
    );
    let [_, copy] = v.pair(&reference).await;
    let about = "SELECT value_ref FROM block_properties WHERE block_id = ? AND key = 'about'";
    assert_eq!(v.column(about, &copy).await, [inbox.to_string()]);
    assert_eq!(v.all("Below").await, [nested]);
    assert_eq!(v.all("on that page").await, [on_nested]);
    let text = v.text(&page).await;
    assert_eq!(text.matches("- ").count(), 8, "four lines, twice: {text}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn several_tasks_completed_at_once_copy_nothing() {
    let v = Vault::new().await;
    let page = v.written(WEEKLY).await;
    let before = v.text(&page).await;
    let ids = vec![v.one("review").await];
    set_todo_state_batch_inner(&v.pool, v.dev, &v.mat, ids, Some("DONE".into()))
        .await
        .unwrap();
    let done = before.replacen("[ ] review", "[x] review", 1).replacen(
        "2025-06-15",
        "2025-06-15 ✅ TODAY",
        1,
    );
    assert_eq!(v.text(&page).await, done);
}

/// Each made in SQL alone: the copy reads nothing else, and is refused before
/// it writes.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_line_that_cannot_be_copied_leaves_the_occurrence_bare() {
    for (why, sql) in [
        (
            "a carriage return",
            "UPDATE blocks SET content = 'one' || char(13) || '- two' WHERE id = ?",
        ),
        (
            "a date past the last one",
            "UPDATE blocks SET due_date = '9999-12-30' WHERE id = ?",
        ),
        (
            "a reference to a block of another space",
            "UPDATE block_properties SET value_ref = (
                 SELECT id FROM blocks WHERE content = 'Elsewhere')
             WHERE key = 'about' AND block_id = ?",
        ),
        (
            "text a key held before it was made a reference",
            "UPDATE block_properties SET value_ref = NULL, value_text = 'Bob'
             WHERE key = 'about' AND block_id = ?",
        ),
    ] {
        let v = Vault::new().await;
        v.written("- [ ] review 🔁 every week 📅 2025-06-15\n  - line\n")
            .await;
        let other = create_space_inner(&v.pool, v.dev, &v.mat, "Other".into(), None)
            .await
            .unwrap()
            .into_string();
        let title = "Elsewhere".into();
        create_page_in_space_inner(&v.pool, v.dev, &v.mat, None, title, other)
            .await
            .unwrap();
        let line = v.one("line").await;
        v.add_property(&line, "about", "ref", line.as_str()).await;
        v.exec(sql, &line).await;
        v.completes_without_its_lines(&v.one("review").await, why)
            .await;
    }
}

/// The most changes one undo takes back in the tests of [`LINES`].
const CAP: usize = 50;

/// 26 lines `line` under a task, more than half of [`CAP`].
const LINES: &str = "
    WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 26)
    INSERT INTO blocks (id, block_type, content, parent_id, position, page_id, space_id)
    SELECT printf('01KZZZZZZZZZZZZZZZZZZ%05d', i), 'content', 'line', t.id, i,
           t.page_id, t.space_id
    FROM n, blocks t WHERE t.id = ?";

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn lines_within_one_undo_are_copied() {
    let v = Vault::new().await;
    v.written("- [ ] review 🔁 every week 📅 2025-06-15\n")
        .await;
    let task = v.one("review").await;
    v.exec(LINES, &task).await;

    pagination::with_lowered_cap(CAP, v.set(&task, "DONE", false)).await;

    let [_, next] = v.pair("review").await;
    let copied = "SELECT id FROM blocks WHERE parent_id = ? AND content = 'line'";
    assert_eq!(v.column(copied, &next).await.len(), 26);
}

/// The lines are within one undo, and what each holds counts as well.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn lines_too_many_for_one_undo_leave_the_occurrence_bare() {
    for (why, sql) in [
        (
            "a property each",
            "INSERT INTO block_properties (block_id, key, value_num)
             SELECT id, 'effort', 3 FROM blocks WHERE parent_id = ?",
        ),
        (
            "a task each",
            "UPDATE blocks SET todo_state = 'TODO' WHERE parent_id = ?",
        ),
        (
            "a tag each",
            "INSERT INTO block_tags (block_id, tag_id)
             SELECT id, (SELECT id FROM blocks WHERE content = 'home')
             FROM blocks WHERE parent_id = ?",
        ),
    ] {
        let v = Vault::new().await;
        v.written("- [ ] review 🔁 every week 📅 2025-06-15\n")
            .await;
        v.tag("home").await;
        let task = v.one("review").await;
        v.exec(LINES, &task).await;
        v.exec(sql, &task).await;
        pagination::with_lowered_cap(CAP, v.completes_without_its_lines(&task, why)).await;
    }
}

/// The copy shows what the save leaves, wherever in the page the task is.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn completing_in_a_saved_page_copies_the_lines_as_saved() {
    let v = Vault::new().await;
    let page = v
        .written(
            "\
- [ ] review 🔁 every week 📅 2025-06-15
  - inbox
  - mail
    - lists
  - [ ] bins 🔁 every day 📅 2025-06-14
",
        )
        .await;
    let before = v.buffer(&page).await;

    let refs = v
        .edit(&page, |line| match line.trim_start() {
            "- mail" => None,
            "- lists" => Some("  - every list".into()),
            line if line.contains("inbox") => Some("  - inbox zero".into()),
            _ => Some(line.replacen("[ ]", "[x]", 1)),
        })
        .await;

    assert_eq!(
        v.text(&page).await,
        "\
- [x] review 🔁 every week 📅 2025-06-15 ✅ TODAY
  - inbox zero
  - every list
  - [x] bins 🔁 every day 📅 2025-06-14 ✅ TODAY
  - [ ] bins 🔁 every day 📅 2025-06-15
- [ ] review 🔁 every week 📅 2025-06-22
  - inbox zero
  - every list
  - [ ] bins 🔁 every day 📅 2025-06-21
"
    );
    v.undo(refs).await;
    assert_eq!(v.buffer(&page).await.source, before.source, "one undo");
}

/// The completed step goes to the Trash with the occurrence it is under.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_save_completes_a_step_of_the_occurrence_it_ends() {
    let v = Vault::new().await;
    let page = v
        .written(
            "\
- [ ] review 🔁 every week 📅 2025-06-15
  - [ ] bins 🔁 every day 📅 2025-06-14
",
        )
        .await;
    v.set(&v.one("review").await, "DONE", false).await;

    v.edit(&page, |line| {
        Some(match line {
            "  - [ ] bins 🔁 every day 📅 2025-06-21" => line.replacen("[ ]", "[x]", 1),
            line if line.contains("[x] review") => {
                "- [-] review 🔁 every week 📅 2025-06-15".into()
            }
            line => line.into(),
        })
    })
    .await;

    assert_eq!(
        v.text(&page).await,
        "\
- [-] review 🔁 every week 📅 2025-06-15
  - [ ] bins 🔁 every day 📅 2025-06-14
"
    );
}

/// The newest is not lost with an older one it was indented under.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_repeating_line_nested_in_its_older_occurrence_is_copied() {
    let v = Vault::new().await;
    let page = v
        .written(
            "\
- [ ] review 🔁 every week 📅 2025-06-15
  - [ ] bins 🔁 every day 📅 2025-06-14
",
        )
        .await;
    v.set(&v.one("bins").await, "DONE", false).await;
    v.edit(&page, |line| {
        Some(match line {
            "  - [ ] bins 🔁 every day 📅 2025-06-15" => format!("  {line}"),
            line => line.into(),
        })
    })
    .await;

    v.set(&v.one("review").await, "DONE", false).await;

    let text = v.text(&page).await;
    assert!(
        text.ends_with(
            "\
- [ ] review 🔁 every week 📅 2025-06-22
  - [ ] bins 🔁 every day 📅 2025-06-21
    - [ ] bins 🔁 every day 📅 2025-06-21
"
        ),
        "{text}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_skipped_occurrence_brings_its_lines_too() {
    let v = Vault::new().await;
    let page = v
        .written("- [ ] review 🔁 every week 📅 2025-06-15\n  - [x] inbox\n")
        .await;
    v.set(&v.one("review").await, "CANCELLED", true).await;
    assert_eq!(
        v.text(&page).await,
        "\
- [-] review 🔁 every week 📅 2025-06-15
  - [x] inbox ✅ TODAY
- [ ] review 🔁 every week 📅 2025-06-22
  - [ ] inbox
"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn ending_the_series_takes_the_copied_lines_and_one_written_there() {
    let v = Vault::new().await;
    let page = v
        .written("- [ ] review 🔁 every week 📅 2025-06-15\n  - [ ] inbox\n")
        .await;
    let task = v.one("review").await;
    v.set(&task, "DONE", false).await;
    let [_, next] = v.pair("review").await;
    v.block("ask about it", Some(&next)).await;
    let done = v.buffer(&page).await;

    let refs = v.set(&task, "CANCELLED", false).await;
    assert_eq!(
        v.text(&page).await,
        "- [-] review 🔁 every week 📅 2025-06-15\n  - [ ] inbox\n"
    );

    v.undo(refs).await;
    assert_eq!(v.buffer(&page).await.source, done.source, "one undo");
}

/// A page can be a task: its next occurrence is a page with the lines on it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_page_that_repeats_brings_its_lines() {
    let v = Vault::new().await;
    let page = v.written("- [x] inbox\n  + why\n").await;
    v.set(&page, "TODO", false).await;
    set_due_date_inner(
        &v.pool,
        v.dev,
        &v.mat,
        page.as_str().into(),
        Some("2025-06-15".into()),
    )
    .await
    .unwrap();
    v.exec(
        "INSERT INTO block_properties (block_id, key, value_text) VALUES (?, 'repeat', 'daily')",
        &page,
    )
    .await;

    v.set(&page, "DONE", false).await;

    let next: String = sqlx::query_scalar("SELECT id FROM blocks WHERE due_date = '2025-06-16'")
        .fetch_one(&v.pool)
        .await
        .unwrap();
    let text = v.text(&BlockId::from(next)).await;
    assert!(text.ends_with("---\n\n- [ ] inbox\n  + why\n"), "{text}");
}

/// Ship the document from one device to the other, then the other's
/// rebuilds, as a session does.
async fn sync(from: &Vault, to: &Vault, space: &SpaceId) {
    settle(&from.mat).await;
    let (sender, receiver) = (from.mat.loro_state(), to.mat.loro_state());
    let message = prepare_outgoing(&from.pool, &sender.registry, &doc_of(space), from.dev, None)
        .await
        .unwrap();
    let outcome = apply_remote(&to.pool, &receiver.registry, to.dev, message)
        .await
        .unwrap();
    let ApplyOutcome::Imported { changed_blocks, .. } = outcome else {
        panic!("a snapshot imports, got {outcome:?}");
    };
    to.mat
        .enqueue_inbound_sync_rebuilds(&changed_blocks, &[])
        .await
        .unwrap();
    to.mat.flush_inbound_rebuilds().await.unwrap();
}

/// Two devices holding the same page of tasks.
struct Devices {
    a: Vault,
    b: Vault,
    space: SpaceId,
    page: BlockId,
    task: BlockId,
}

impl Devices {
    async fn new() -> Self {
        Self::holding("- [ ] review 🔁 every week 📅 2025-06-15\n  - [x] inbox\n    + why\n").await
    }

    async fn holding(lines: &str) -> Self {
        let (a, b) = (Vault::on("device-A").await, Vault::on("device-B").await);
        for v in [&a, &b] {
            agaric_lib::spaces::bootstrap_spaces(&v.pool, v.dev, &v.mat)
                .await
                .unwrap();
        }
        let space = create_space_inner(&a.pool, a.dev, &a.mat, "Research".into(), None)
            .await
            .unwrap()
            .into_string();
        let title = "Chores".to_owned();
        let page = create_page_in_space_inner(&a.pool, a.dev, &a.mat, None, title, space.clone())
            .await
            .unwrap();
        a.write(&page, lines).await;
        let space = SpaceId::from_trusted(&space);
        sync(&a, &b, &space).await;
        let task = a.one("review").await;
        Self {
            a,
            b,
            space,
            page,
            task,
        }
    }
}

const DONE: &str = "\
- [x] review 🔁 every week 📅 2025-06-15 ✅ TODAY
  - [x] inbox ✅ TODAY
    + why
";
const NEXT: &str = "\
- [ ] review 🔁 every week 📅 2025-06-22
  - [ ] inbox
    + why
";

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn two_devices_that_complete_it_offline_keep_both_and_go_on_with_one() {
    let Devices {
        a,
        b,
        space,
        page,
        task,
    } = Devices::new().await;
    a.set(&task, "DONE", false).await;
    b.set(&task, "DONE", false).await;
    sync(&a, &b, &space).await;
    sync(&b, &a, &space).await;

    for v in [&a, &b] {
        let text = v.text(&page).await;
        assert_eq!(text, format!("{DONE}{NEXT}{NEXT}"), "{}", v.dev);
    }
    let ids = a.buffer(&page).await.line_ids;
    assert_eq!(b.buffer(&page).await.line_ids, ids, "the same blocks");

    let [_, first, second] = a.all("review").await.try_into().unwrap();
    a.set(&first, "DONE", false).await;
    sync(&a, &b, &space).await;
    b.set(&second, "DONE", false).await;
    let text = b.text(&page).await;
    let further = NEXT.replace("2025-06-22", "2025-06-29");
    assert_eq!(text.matches(&further).count(), 1, "{text}");
    assert_eq!(text.matches("] review").count(), 4, "{text}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_series_from_another_device_ends_as_one_of_its_own() {
    let d = Devices::new().await;
    d.a.set(&d.task, "DONE", false).await;
    sync(&d.a, &d.b, &d.space).await;
    assert_eq!(d.b.text(&d.page).await, format!("{DONE}{NEXT}"), "sanity");

    d.b.set(&d.task, "CANCELLED", false).await;

    let ended = DONE.replacen("[x]", "[-]", 1).replacen(" ✅ TODAY", "", 1);
    assert_eq!(d.b.text(&d.page).await, ended);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_series_from_another_device_goes_on_once_its_first_task_is_purged() {
    let d = Devices::new().await;
    d.a.set(&d.task, "DONE", false).await;
    sync(&d.a, &d.b, &d.space).await;
    let v = &d.b;
    v.purge(d.task).await;

    let second = v.one("review").await;
    v.set(&second, "DONE", false).await;

    let done = DONE.replace("2025-06-15", "2025-06-22");
    let done = done.replace("[x] inbox ✅ TODAY", "[ ] inbox");
    let next = NEXT.replace("2025-06-22", "2025-06-29");
    assert_eq!(v.text(&d.page).await, format!("{done}{next}"));

    v.set(&second, "CANCELLED", false).await;
    let ended = done.replacen("[x]", "[-]", 1).replacen(" ✅ TODAY", "", 1);
    assert_eq!(v.text(&d.page).await, ended, "it is still one series");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_repeating_line_from_another_device_is_copied_once_after_its_first_is_purged() {
    let d = Devices::holding(
        "\
- [ ] review 🔁 every week 📅 2025-06-15
  - [ ] bins 🔁 every day 📅 2025-06-14
",
    )
    .await;
    let first = d.a.one("bins").await;
    d.a.set(&first, "DONE", false).await;
    sync(&d.a, &d.b, &d.space).await;
    let v = &d.b;
    v.purge(first).await;
    v.set(&v.one("bins").await, "DONE", false).await;

    v.set(&d.task, "DONE", false).await;

    let text = v.text(&d.page).await;
    let next = "\
- [ ] review 🔁 every week 📅 2025-06-22
  - [ ] bins 🔁 every day 📅 2025-06-22
";
    assert!(text.ends_with(next), "{text}");
}
