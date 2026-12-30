//! Where a paste into a block's text lands, and the paste of blocks a cut took
//! away: the same blocks at the new place.

use crate::prelude::*;
use agaric_store::op::OpRef;

use super::page_cmd_tests::{dup_child, dup_page, dup_storage, paste, paste_into, paste_text};

/// The live blocks under `parent`, one line each in document order, two spaces
/// a level, a listed block's or a task's marker before its text.
fn outline<'a>(
    pool: &'a SqlitePool,
    parent: &'a BlockId,
    depth: usize,
) -> std::pin::Pin<Box<dyn Future<Output = Vec<String>> + Send + 'a>> {
    Box::pin(async move {
        let rows: Vec<(BlockId, String, Option<String>, Option<String>)> = sqlx::query_as(
            "SELECT b.id, b.content, b.todo_state, p.value_text FROM blocks b \
             LEFT JOIN block_properties p ON p.block_id = b.id AND p.key = 'listStyle' \
             WHERE b.parent_id = ? AND b.deleted_at IS NULL ORDER BY b.position, b.id",
        )
        .bind(parent.as_str())
        .fetch_all(pool)
        .await
        .unwrap();
        let mut lines = Vec::new();
        for (id, content, todo, style) in rows {
            let style = style.map_or_default(|s| format!("({s}) "));
            let todo = todo.map_or_default(|t| format!("({t}) "));
            lines.push(format!("{}{style}{todo}{content}", "  ".repeat(depth)));
            lines.extend(outline(pool, &id, depth + 1).await);
        }
        lines
    })
}

async fn lines(pool: &SqlitePool, page: &BlockId) -> Vec<String> {
    outline(pool, page, 0).await
}

/// One paste per place the caret can be and per kind of clipboard: a list or a
/// document's blocks never join a line, and the line stays as it is; plain
/// paragraphs split it; one plain block goes into it. One undo takes each back.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_paste_into_a_blocks_text_lands_where_the_clipboard_belongs() {
    const LIST: &str = "- one\n  - two\n- three";
    const PARAGRAPHS: &str = "one\n\ntwo\n\nthree";
    let listed = ["(bullet) one", "  (bullet) two", "(bullet) three"];
    let with = |before: &[&str], pasted: &[&str], after: &[&str]| -> Vec<String> {
        [before, pasted, after]
            .concat()
            .iter()
            .map(|line| (*line).to_owned())
            .collect()
    };
    for (case, takes_one, stored, cursor, text, expected) in [
        (
            "a list at the end of a line",
            false,
            "Hello",
            ("Hello", ""),
            LIST,
            with(&["Hello", "  kid"], &listed, &[]),
        ),
        (
            "a list at the start of a line",
            false,
            "Hello",
            ("", "Hello"),
            LIST,
            with(&[], &listed, &["Hello", "  kid"]),
        ),
        (
            "a list at the start of a heading's text",
            false,
            "## Hello",
            ("## ", "Hello"),
            LIST,
            with(&[], &listed, &["## Hello", "  kid"]),
        ),
        (
            "a list in the middle of a line",
            false,
            "Hello world",
            ("Hello ", "world"),
            LIST,
            with(&["Hello world", "  kid"], &listed, &[]),
        ),
        (
            "a list into an empty block",
            true,
            "",
            ("", ""),
            LIST,
            with(
                &["(bullet) one", "  kid", "  (bullet) two", "(bullet) three"],
                &[],
                &[],
            ),
        ),
        (
            "a heading with its text into an empty heading",
            true,
            "## ",
            ("## ", ""),
            "# Title\n\nText",
            with(&["# Title", "  kid", "Text"], &[], &[]),
        ),
        (
            "paragraphs in the middle of a line",
            true,
            "Hello world",
            ("Hello ", "world"),
            PARAGRAPHS,
            with(&["Hello one", "  kid", "two", "threeworld"], &[], &[]),
        ),
        (
            "paragraphs at the end of a line",
            false,
            "Hello",
            ("Hello", ""),
            PARAGRAPHS,
            with(&["Hello", "  kid"], &["one", "two", "three"], &[]),
        ),
        (
            "paragraphs at the start of a line",
            false,
            "Hello",
            ("", "Hello"),
            PARAGRAPHS,
            with(&[], &["one", "two", "three"], &["Hello", "  kid"]),
        ),
        (
            "one paragraph of two lines",
            true,
            "Hello world",
            ("Hello ", " world"),
            "two\nlines",
            with(&["Hello two\nlines world", "  kid"], &[], &[]),
        ),
        (
            "one listed line after text",
            false,
            "Hello",
            ("Hello", ""),
            "- milk",
            with(&["Hello", "  kid"], &["(bullet) milk"], &[]),
        ),
        (
            "one task after a line break",
            false,
            "Hello\n",
            ("Hello\n", ""),
            "- [ ] milk",
            with(&["Hello\n", "  kid"], &["(TODO) milk"], &[]),
        ),
        (
            "a paragraph and code in the middle of a line",
            false,
            "Hello world",
            ("Hello ", "world"),
            "First\n\n```\ncode\n```",
            with(&["Hello world", "  kid"], &["First", "```\ncode\n```"], &[]),
        ),
        (
            "a quote in the middle of a line",
            false,
            "Hello world",
            ("Hello ", "world"),
            "> said",
            with(&["Hello world", "  kid"], &["> said"], &[]),
        ),
        (
            "a table in the middle of a line",
            false,
            "Hello world",
            ("Hello ", "world"),
            "| a | b |\n| --- | --- |\n| 1 | 2 |",
            with(
                &["Hello world", "  kid"],
                &["| a | b |\n| --- | --- |\n| 1 | 2 |"],
                &[],
            ),
        ),
    ] {
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());
        let page = dup_page(&pool, &mat, "Dest").await;
        let anchor = dup_child(&pool, &mat, &page, stored).await;
        dup_child(&pool, &mat, &anchor, "kid").await;
        dup_child(&pool, &mat, &page, "next").await;
        settle(&mat).await;
        let before = lines(&pool, &page).await;

        let resp = paste_into(&pool, &mat, &anchor, text, cursor).await;

        let mut expected = expected;
        expected.push("next".to_owned());
        assert_eq!(lines(&pool, &page).await, expected, "{case}");
        assert_eq!(
            resp.inner.blocks.iter().any(|b| b.id == anchor),
            takes_one,
            "{case}: the anchor is returned when it took a pasted block"
        );

        undo_ops_inner(&pool, DEV, &mat, resp.op_refs.clone())
            .await
            .unwrap();
        settle(&mat).await;
        assert_eq!(lines(&pool, &page).await, before, "{case}: one undo");
    }
}

/// Pasted over a selection, a list leaves the block the text around it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_list_pasted_over_a_selection_takes_the_selected_text_out() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let page = dup_page(&pool, &mat, "Dest").await;
    let anchor = dup_child(&pool, &mat, &page, "Hello big world").await;
    settle(&mat).await;

    let splice = PasteSplice {
        before: "Hello ".into(),
        after: " world".into(),
        remaining: Some("Hello  world".into()),
    };
    paste_blocks_inner(
        &pool,
        DEV,
        &mat,
        anchor,
        paste_text("- a\n- b"),
        Some(splice),
    )
    .await
    .unwrap();
    settle(&mat).await;

    assert_eq!(
        lines(&pool, &page).await,
        ["Hello  world", "(bullet) a", "(bullet) b"]
    );
}

fn cut_input(text: &str, cut: &[&BlockId]) -> PasteInput {
    PasteInput::Blocks {
        text: text.into(),
        cut: cut.iter().map(|id| (*id).clone()).collect(),
    }
}

async fn cut(pool: &SqlitePool, mat: &Materializer, blocks: &[&BlockId]) -> Vec<OpRef> {
    let ids = blocks.iter().map(|id| (*id).clone()).collect();
    let cut = capture_op_refs(delete_blocks_by_ids_inner(pool, DEV, mat, ids))
        .await
        .unwrap();
    settle(mat).await;
    cut.op_refs
}

/// A copy of one block made in Agaric is that block even when it is one plain
/// line; several paragraphs split the line, as from anywhere else.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_copied_block_never_joins_a_line() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let page = dup_page(&pool, &mat, "Dest").await;
    let anchor = dup_child(&pool, &mat, &page, "Hello world").await;
    settle(&mat).await;

    let splice = PasteSplice {
        before: "Hello ".into(),
        after: "world".into(),
        remaining: None,
    };
    paste_blocks_inner(
        &pool,
        DEV,
        &mat,
        anchor.clone(),
        cut_input("one line\n", &[]),
        Some(splice.clone()),
    )
    .await
    .unwrap();
    settle(&mat).await;

    assert_eq!(lines(&pool, &page).await, ["Hello world", "one line"]);

    paste_blocks_inner(
        &pool,
        DEV,
        &mat,
        anchor,
        cut_input("one\n\ntwo\n", &[]),
        Some(splice),
    )
    .await
    .unwrap();
    settle(&mat).await;

    assert_eq!(
        lines(&pool, &page).await,
        ["Hello one", "twoworld", "one line"]
    );
}

/// Cut blocks come back as themselves on another page, in order, with what is
/// under them, their properties and the links to them; a second paste makes
/// copies. Each paste is one undo, and so is the cut.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_paste_of_cut_blocks_moves_them_and_a_second_one_copies() {
    const TEXT: &str = "- [ ] a\n  + a1\n\nb\n";
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let from = dup_page(&pool, &mat, "From").await;
    let a = dup_child(&pool, &mat, &from, "a").await;
    let a1 = dup_child(&pool, &mat, &a, "a1").await;
    dup_child(&pool, &mat, &from, "stays").await;
    let b = dup_child(&pool, &mat, &from, "b").await;
    set_todo_state_inner(&pool, DEV, &mat, a.as_str().into(), Some("TODO".into()))
        .await
        .unwrap();
    set_priority_inner(&pool, DEV, &mat, a.as_str().into(), Some("1".into()))
        .await
        .unwrap();
    let to = dup_page(&pool, &mat, "To").await;
    let anchor = dup_child(&pool, &mat, &to, "anchor").await;
    let link = dup_child(&pool, &mat, &to, &format!("see (({b}))")).await;
    settle(&mat).await;
    let stored = dup_storage(&pool, &a).await;
    let (from_before, to_before) = (lines(&pool, &from).await, lines(&pool, &to).await);

    let cut_refs = cut(&pool, &mat, &[&a, &b]).await;
    assert_eq!(lines(&pool, &from).await, ["stays"]);
    let paste_cut = || async {
        let resp = capture_op_refs(paste_blocks_inner(
            &pool,
            DEV,
            &mat,
            anchor.clone(),
            cut_input(TEXT, &[&a, &b]),
            None,
        ))
        .await
        .unwrap();
        settle(&mat).await;
        resp
    };
    let moved = paste_cut().await;

    let link_line = format!("see (({b}))");
    assert_eq!(
        lines(&pool, &to).await,
        ["anchor", "(TODO) a", "  a1", "b", &link_line]
    );
    let ids: Vec<BlockId> = moved
        .inner
        .blocks
        .iter()
        .map(|row| row.id.clone())
        .collect();
    assert_eq!(ids, [a.clone(), a1.clone(), b.clone()], "in document order");
    assert_eq!(dup_storage(&pool, &a).await, stored);
    let pages: Vec<BlockId> = sqlx::query_scalar("SELECT page_id FROM blocks WHERE id IN (?, ?)")
        .bind(a.as_str())
        .bind(a1.as_str())
        .fetch_all(&pool)
        .await
        .unwrap();
    assert_eq!(pages, [to.clone(), to.clone()]);
    let linked: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM block_links WHERE source_id = ? AND target_id = ?",
    )
    .bind(link.as_str())
    .bind(b.as_str())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(linked, 1, "the link to it");

    let copied = paste_cut().await;
    assert_eq!(copied.inner.blocks.len(), 3);
    assert!(
        copied.inner.blocks.iter().all(|row| !ids.contains(&row.id)),
        "a second paste makes copies"
    );

    for refs in [copied.op_refs, moved.op_refs.clone()] {
        undo_ops_inner(&pool, DEV, &mat, refs).await.unwrap();
        settle(&mat).await;
    }
    assert_eq!(lines(&pool, &to).await, to_before, "the paste taken back");
    assert_eq!(lines(&pool, &from).await, ["stays"], "to the Trash");

    let again = paste_cut().await;
    assert_eq!(again.inner.blocks[0].id, a, "an undone paste moves again");
    undo_ops_inner(&pool, DEV, &mat, again.op_refs)
        .await
        .unwrap();
    undo_ops_inner(&pool, DEV, &mat, cut_refs).await.unwrap();
    settle(&mat).await;
    assert_eq!(lines(&pool, &from).await, from_before, "the cut taken back");
}

/// Pasted over the whole text of a block with children, cut blocks land above
/// it, and its text is gone.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cut_blocks_pasted_over_a_parents_whole_text_take_the_text_out() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let page = dup_page(&pool, &mat, "Page").await;
    let a = dup_child(&pool, &mat, &page, "a").await;
    let anchor = dup_child(&pool, &mat, &page, "old").await;
    dup_child(&pool, &mat, &anchor, "kid").await;
    settle(&mat).await;
    cut(&pool, &mat, &[&a]).await;

    let splice = PasteSplice {
        before: String::new(),
        after: String::new(),
        remaining: Some(String::new()),
    };
    paste_blocks_inner(
        &pool,
        DEV,
        &mat,
        anchor,
        cut_input("a\n", &[&a]),
        Some(splice),
    )
    .await
    .unwrap();
    settle(&mat).await;

    assert_eq!(lines(&pool, &page).await, ["a", "", "  kid"]);
}

/// Pasted over the whole text of a block with children, a copied list takes that
/// text's place in one edit, so the block's history shows no blank version.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_list_pasted_over_a_parents_whole_text_edits_it_once() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let page = dup_page(&pool, &mat, "Page").await;
    let anchor = dup_child(&pool, &mat, &page, "old").await;
    dup_child(&pool, &mat, &anchor, "kid").await;
    settle(&mat).await;

    let splice = PasteSplice {
        before: String::new(),
        after: String::new(),
        remaining: Some(String::new()),
    };
    paste_blocks_inner(
        &pool,
        DEV,
        &mat,
        anchor.clone(),
        paste_text("- a\n- b"),
        Some(splice),
    )
    .await
    .unwrap();
    settle(&mat).await;

    assert_eq!(
        lines(&pool, &page).await,
        ["(bullet) a", "  kid", "(bullet) b"]
    );
    let edits: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM op_log WHERE op_type = 'edit_block' AND block_id = ?",
    )
    .bind(anchor.as_str())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(edits, 1);
}

/// Pasted over the whole text of a block with no children, cut blocks take its
/// place, and it is in the Trash with that text.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_cut_blocks_replace_keeps_its_text_in_the_trash() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let page = dup_page(&pool, &mat, "Page").await;
    let a = dup_child(&pool, &mat, &page, "a").await;
    let anchor = dup_child(&pool, &mat, &page, "old").await;
    settle(&mat).await;
    cut(&pool, &mat, &[&a]).await;

    let splice = PasteSplice {
        before: String::new(),
        after: String::new(),
        remaining: Some(String::new()),
    };
    paste_blocks_inner(
        &pool,
        DEV,
        &mat,
        anchor.clone(),
        cut_input("a\n", &[&a]),
        Some(splice),
    )
    .await
    .unwrap();
    settle(&mat).await;

    assert_eq!(lines(&pool, &page).await, ["a"]);
    let trashed: Option<String> =
        sqlx::query_scalar("SELECT content FROM blocks WHERE id = ? AND deleted_at IS NOT NULL")
            .bind(anchor.as_str())
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(trashed.as_deref(), Some("old"));
}

/// Cut blocks take the place of an empty block, and land above a line with the
/// caret at its start.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cut_blocks_land_at_the_caret_as_a_paste_does() {
    for (stored, cursor, expected) in [
        ("", ("", ""), vec!["first", "a", "b", "last"]),
        (
            "line",
            ("", "line"),
            vec!["first", "a", "b", "line", "last"],
        ),
        (
            "line",
            ("li", "ne"),
            vec!["first", "line", "a", "b", "last"],
        ),
    ] {
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());
        let page = dup_page(&pool, &mat, "Page").await;
        let a = dup_child(&pool, &mat, &page, "a").await;
        dup_child(&pool, &mat, &page, "first").await;
        let b = dup_child(&pool, &mat, &page, "b").await;
        let anchor = dup_child(&pool, &mat, &page, stored).await;
        dup_child(&pool, &mat, &page, "last").await;
        settle(&mat).await;
        let refs = cut(&pool, &mat, &[&a, &b]).await;
        let splice = PasteSplice {
            before: cursor.0.into(),
            after: cursor.1.into(),
            remaining: None,
        };
        let resp = capture_op_refs(paste_blocks_inner(
            &pool,
            DEV,
            &mat,
            anchor.clone(),
            cut_input("a\n\nb\n", &[&a, &b]),
            Some(splice),
        ))
        .await
        .unwrap();
        settle(&mat).await;

        assert_eq!(lines(&pool, &page).await, expected, "{cursor:?}");
        let ids: Vec<&BlockId> = resp.inner.blocks.iter().map(|row| &row.id).collect();
        assert_eq!(ids, [&a, &b], "{cursor:?}");

        undo_ops_inner(&pool, DEV, &mat, resp.op_refs)
            .await
            .unwrap();
        undo_ops_inner(&pool, DEV, &mat, refs).await.unwrap();
        settle(&mat).await;
        assert_eq!(
            lines(&pool, &page).await,
            ["a", "first", "b", stored, "last"],
            "{cursor:?}"
        );
    }
}

/// The cut's page went to the Trash before the paste: the blocks move out and
/// the page stays there.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_paste_of_cut_blocks_leaves_their_deleted_page_in_the_trash() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let from = dup_page(&pool, &mat, "From").await;
    let a = dup_child(&pool, &mat, &from, "a").await;
    dup_child(&pool, &mat, &from, "left").await;
    let to = dup_page(&pool, &mat, "To").await;
    let anchor = dup_child(&pool, &mat, &to, "anchor").await;
    settle(&mat).await;
    cut(&pool, &mat, &[&a]).await;
    delete_block_inner(&pool, DEV, &mat, from.clone())
        .await
        .unwrap();
    settle(&mat).await;

    let resp = paste(&pool, &mat, &anchor, cut_input("a\n", &[&a])).await;

    assert_eq!(resp[0].id, a);
    assert_eq!(lines(&pool, &to).await, ["anchor", "a"]);
    assert_eq!(lines(&pool, &from).await, Vec::<String>::new());
    let deleted: Option<i64> = sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = ?")
        .bind(from.as_str())
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(deleted.is_some());
}

/// A cut block purged since is pasted as a copy, from the clipboard's text.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_paste_of_purged_cut_blocks_copies_the_text() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let page = dup_page(&pool, &mat, "Page").await;
    let a = dup_child(&pool, &mat, &page, "a").await;
    let anchor = dup_child(&pool, &mat, &page, "anchor").await;
    settle(&mat).await;
    cut(&pool, &mat, &[&a]).await;
    purge_block_inner(&pool, DEV, &mat, a.clone())
        .await
        .unwrap();
    settle(&mat).await;

    let resp = paste(&pool, &mat, &anchor, cut_input("a\n", &[&a])).await;

    assert_ne!(resp[0].id, a);
    assert_eq!(lines(&pool, &page).await, ["anchor", "a"]);
}

/// One of two cut blocks was put back from the Trash since: both are pasted as
/// copies, and the one put back stays where it is.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_paste_of_cut_blocks_leaves_one_put_back_where_it_is() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let from = dup_page(&pool, &mat, "From").await;
    let a = dup_child(&pool, &mat, &from, "a").await;
    let b = dup_child(&pool, &mat, &from, "b").await;
    let to = dup_page(&pool, &mat, "To").await;
    let anchor = dup_child(&pool, &mat, &to, "anchor").await;
    settle(&mat).await;
    cut(&pool, &mat, &[&a, &b]).await;
    restore_blocks_by_ids_inner(&pool, DEV, &mat, vec![a.clone()])
        .await
        .unwrap();
    settle(&mat).await;

    paste(&pool, &mat, &anchor, cut_input("a\n\nb\n", &[&a, &b])).await;

    assert_eq!(lines(&pool, &to).await, ["anchor", "a", "b"]);
    assert_eq!(lines(&pool, &from).await, ["a"]);
}

/// A new page took the name of the deleted one the cut came from: that page
/// stays in the Trash, so its name is nobody's to refuse.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_paste_of_cut_blocks_lands_where_their_deleted_pages_name_is_taken() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let from = dup_page(&pool, &mat, "Notes").await;
    let a = dup_child(&pool, &mat, &from, "a").await;
    settle(&mat).await;
    cut(&pool, &mat, &[&a]).await;
    delete_block_inner(&pool, DEV, &mat, from).await.unwrap();
    settle(&mat).await;
    let to = dup_page(&pool, &mat, "Notes").await;
    let anchor = dup_child(&pool, &mat, &to, "anchor").await;
    settle(&mat).await;

    let resp = paste(&pool, &mat, &anchor, cut_input("a\n", &[&a])).await;

    assert_eq!(resp[0].id, a);
    assert_eq!(lines(&pool, &to).await, ["anchor", "a"]);
}

/// The cut's parent stood above the block pasted at, and went to the Trash
/// since: it doesn't count as one of the places above.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_paste_of_cut_blocks_lands_at_the_caret_where_their_parent_stood_above() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let page = dup_page(&pool, &mat, "Page").await;
    let parent = dup_child(&pool, &mat, &page, "parent").await;
    let kid = dup_child(&pool, &mat, &parent, "kid").await;
    let x = dup_child(&pool, &mat, &page, "x").await;
    dup_child(&pool, &mat, &page, "y").await;
    settle(&mat).await;
    cut(&pool, &mat, &[&kid]).await;
    delete_block_inner(&pool, DEV, &mat, parent).await.unwrap();
    settle(&mat).await;

    let resp = paste(&pool, &mat, &x, cut_input("kid\n", &[&kid])).await;

    assert_eq!(resp[0].id, kid);
    assert_eq!(lines(&pool, &page).await, ["x", "kid", "y"]);
}
