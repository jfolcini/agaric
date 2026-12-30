use super::*;
use crate::commands::{
    create_block_inner, create_block_inner_with_space, create_space_inner, restore_block_inner,
    set_property_inner,
};
use crate::db::init_pool;
use crate::materializer::Materializer;
use agaric_engine::loro::doc_key::doc_of;
use agaric_store::space::{SpaceId, SpaceScope};
use agaric_store::task_locals::Actor;
use sqlx::SqlitePool;
use std::path::PathBuf;
use tempfile::TempDir;

const DEV: &str = "test-mcp-rw-dev";

async fn test_pool() -> (SqlitePool, TempDir) {
    let dir = TempDir::new().unwrap();
    let db_path: PathBuf = dir.path().join("test.db");
    let pool = init_pool(&db_path).await.unwrap();
    (pool, dir)
}

fn test_ctx_agent() -> ActorContext {
    ActorContext {
        actor: Actor::Agent {
            name: "test-agent".to_string(),
        },
        request_id: "req-rw".to_string(),
    }
}

/// Create a fresh space and return its ULID. Every rw
/// tool now requires a `space_id` argument, so the per-test fixture
/// seeds at least one real space block (with `is_space = 'true'`) so
/// the helper's `validate_block_in_space` lookup has something to
/// match.
async fn mk_space(pool: &SqlitePool, name: &str) -> String {
    let materializer = Materializer::new(pool.clone());
    create_space_inner(pool, DEV, &materializer, name.into(), None)
        .await
        .expect("create_space must succeed")
        .into_string()
}

/// Shorthand for the per-test fixture. Returns
/// `(tools, materializer, pool, space_id, tempdir)` so every test
/// can thread a real space ULID through the rw tool calls.
async fn mk_tools() -> (ReadWriteTools, Materializer, SqlitePool, String, TempDir) {
    let (pool, dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let tools = ReadWriteTools::new(
        pool.clone(),
        pool.clone(),
        mat.clone(),
        DEV.to_string(),
        dir.path().to_path_buf(),
    );
    let space_id = mk_space(&pool, " test space").await;
    (tools, mat, pool, space_id, dir)
}

async fn settle(mat: &Materializer) {
    mat.flush_background().await.unwrap();
}

// -------------------------------------------------------------------
// list_tools — snapshot of the wire contract
// -------------------------------------------------------------------

/// The write tools in their order, then every read-only tool in RO's order,
/// each name once.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_tools_advertises_the_rw_tools() {
    let (tools, _mat, _pool, _space, _dir) = mk_tools().await;
    let descs = tools.list_tools();
    let names: Vec<&str> = descs.iter().map(|d| d.name.as_str()).collect();
    let ro = crate::mcp::tools_ro::list_tool_descriptions();
    let mut expected = vec![
        "append_block",
        "update_block_content",
        "set_property",
        "add_tag",
        "create_page",
        "delete_block",
        "append_markdown",
        "move_page_to_space",
        "create_tag",
        "delete_property",
        "undo",
        "capture",
        "move_blocks",
        "remove_tag",
        "restore_block",
        "batch",
        "edit_page_markdown",
        "set_page_aliases",
        "attach_file",
        "add_meeting",
    ];
    expected.extend(ro.iter().map(|d| d.name.as_str()));
    assert_eq!(
        names, expected,
        "tool order is part of the wire contract: write tools, then the read-only ones",
    );
    let unique: std::collections::HashSet<&str> = names.iter().copied().collect();
    assert_eq!(
        unique.len(),
        names.len(),
        "a tool is listed twice: {names:?}"
    );
}

#[test]
fn is_write_tool_knows_each_write_tool_and_no_read_tool() {
    for tool in list_tool_descriptions() {
        let writes = write_tool_descriptions()
            .iter()
            .any(|write| write.name == tool.name);
        assert_eq!(is_write_tool(&tool.name), writes, "{}", tool.name);
    }
}

#[test]
fn snapshot_tool_descriptions() {
    // The read tools' descriptions are `tools_ro`'s snapshot.
    let descs = write_tool_descriptions();
    let wire: Value = serde_json::to_value(&descs).unwrap();
    insta::assert_yaml_snapshot!("tool_descriptions_rw", wire);
}

// -------------------------------------------------------------------
// append_block
// -------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn append_block_happy_path() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let parent = create_block_inner_with_space(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Parent".into(),
        None,
        Some(1),
        &SpaceScope::Active(SpaceId::from_trusted(&space)),
        // Server-generated id (test).
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;

    let result = tools
        .call_tool(
            "append_block",
            json!({"parent_id": parent.id.clone(), "content": "hello", "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect("happy path");
    assert_eq!(result["block_type"], "content");
    assert_eq!(result["parent_id"], parent.id.as_str());
    assert_eq!(result["content"], "hello");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn append_block_rejects_unknown_field() {
    let (tools, _mat, _pool, _space, _dir) = mk_tools().await;
    let err = tools
        .call_tool("append_block", json!({"bogus": 1}), &test_ctx_agent())
        .await
        .expect_err("must reject unknown field");
    assert!(
        matches!(err, AppError::Validation { .. }),
        "unknown-field must surface as Validation (→ -32602), got {err:?}",
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn append_block_missing_parent_id_returns_not_found() {
    let (tools, _mat, _pool, space, _dir) = mk_tools().await;
    let err = tools
        .call_tool(
            "append_block",
            json!({"parent_id": "01ARZ3NDEKTSV4RRFFQ69G5FAV", "content": "x", "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect_err("unknown parent must error");
    assert!(
        matches!(err, AppError::NotFound(_)),
        "missing parent must surface as NotFound (→ -32001), got {err:?}",
    );
}

/// The schema declares `position` `minimum: 1`, but serde does not
/// honour JSON-Schema constraints. `position: 0` must now be rejected loudly
/// with a Validation error (→ -32602) instead of being silently clamped to
/// the first child.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn append_block_position_zero_rejected() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let parent = create_block_inner_with_space(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Parent".into(),
        None,
        Some(1),
        &SpaceScope::Active(SpaceId::from_trusted(&space)),
        // Server-generated id (test).
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;

    let err = tools
        .call_tool(
            "append_block",
            json!({"parent_id": parent.id.clone(), "content": "x", "position": 0, "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect_err("position 0 must be rejected");
    assert!(
        matches!(err, AppError::Validation { .. }),
        "position 0 must surface as Validation (→ -32602), got {err:?}",
    );
}

/// A negative `position` (e.g. an LLM agent emitting -5) must also be
/// rejected loudly rather than clamped, and never reaches the `saturating_sub`
/// underflow backstop.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn append_block_negative_position_rejected() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let parent = create_block_inner_with_space(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Parent".into(),
        None,
        Some(1),
        &SpaceScope::Active(SpaceId::from_trusted(&space)),
        // Server-generated id (test).
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;

    let err = tools
        .call_tool(
            "append_block",
            json!({"parent_id": parent.id.clone(), "content": "x", "position": -5, "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect_err("negative position must be rejected");
    assert!(
        matches!(err, AppError::Validation { .. }),
        "negative position must surface as Validation (→ -32602), got {err:?}",
    );
}

/// `position: 1` is the smallest valid 1-based position and must still
/// succeed, mapping to index 0 (the first child).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn append_block_position_one_maps_to_first_child() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let parent = create_block_inner_with_space(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Parent".into(),
        None,
        Some(1),
        &SpaceScope::Active(SpaceId::from_trusted(&space)),
        // Server-generated id (test).
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;

    let result = tools
        .call_tool(
            "append_block",
            json!({"parent_id": parent.id.clone(), "content": "first", "position": 1, "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect("position 1 must succeed");
    assert_eq!(result["parent_id"], parent.id.as_str());
    assert_eq!(result["content"], "first");
}

// -------------------------------------------------------------------
// append_markdown
// -------------------------------------------------------------------

/// The live children of `parent`, as their content, in order.
async fn child_contents(pool: &SqlitePool, parent: &str) -> Vec<String> {
    sqlx::query_scalar(
        "SELECT content FROM blocks WHERE parent_id = ? AND deleted_at IS NULL \
         ORDER BY position, id",
    )
    .bind(parent)
    .fetch_all(pool)
    .await
    .unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn append_markdown_lands_the_outline_at_its_position() {
    let (tools, mat, pool, space, emitter, _dir) = mk_tools_recording().await;
    let page = mk_page(&pool, &mat, &space, "Page").await;
    create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "last".into(),
        Some(BlockId::from_trusted(&page)),
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;

    let result = tools
        .call_tool(
            "append_markdown",
            json!({
                "parent_id": page.to_lowercase(),
                // A heading owns what is indented under it, as a paste reads it.
                "markdown": "# Head\n\n  - item\n",
                "position": 1,
                "space_id": space,
            }),
            &test_ctx_agent(),
        )
        .await
        .expect("happy path");
    settle(&mat).await;

    let blocks = result["blocks"].as_array().expect("blocks array");
    assert_eq!(blocks.len(), 2, "the heading and its item, got {blocks:?}");
    assert_eq!(blocks[0]["parent_id"], page.as_str());
    assert_eq!(
        blocks[1]["parent_id"], blocks[0]["id"],
        "the item nests under the heading"
    );
    assert_eq!(
        child_contents(&pool, &page).await,
        ["# Head", "last"],
        "position 1 lands the outline before the existing child"
    );
    assert_eq!(emitter.blocks_changed(), vec![vec![page.clone()]]);

    let err = tools
        .call_tool(
            "append_markdown",
            json!({"parent_id": page, "markdown": "- x", "position": 0, "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect_err("position 0 must be rejected");
    assert!(matches!(err, AppError::Validation { .. }), "got {err:?}");
}

/// #6277 G3 — only a file import brings the files an `attachments::` line
/// names, so an agent's append keeps the line as the block's text, never a
/// property.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn append_markdown_keeps_an_attachments_line_as_text() {
    let (tools, mat, pool, space, _emitter, _dir) = mk_tools_recording().await;
    let page = mk_page(&pool, &mat, &space, "Page").await;

    tools
        .call_tool(
            "append_markdown",
            json!({
                "parent_id": page,
                "markdown": "- a\n  attachments:: [report.pdf](report.pdf)\n",
                "space_id": space,
            }),
            &test_ctx_agent(),
        )
        .await
        .expect("append");
    settle(&mat).await;

    assert_eq!(
        child_contents(&pool, &page).await,
        ["a\nattachments:: [report.pdf](report.pdf)"]
    );
    let stored: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM block_properties WHERE key = 'attachments'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(stored, 0);
}

/// Obsidian Tasks signifiers at the end of a task line are its
/// fields: a done task's `✅` date is its `completed_at`, not the day of the
/// append, and one that cannot be read stays text, named in the warnings.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn append_markdown_reads_a_task_lines_tasks_fields() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let page = mk_page(&pool, &mat, &space, "Page").await;
    settle(&mat).await;

    let result = tools
        .call_tool(
            "append_markdown",
            json!({
                "parent_id": page,
                "markdown": "- [ ] plan ⏫ 📅 2026-10-05 🔁 every 2 days\n\
                             - [x] ship ✅ 2026-10-03\n- [ ] call ⏳ tomorrow\n",
                "space_id": space,
            }),
            &test_ctx_agent(),
        )
        .await
        .expect("happy path");
    settle(&mat).await;

    assert_eq!(
        result["warnings"],
        json!(["1 Tasks signifier(s) could not be read and were kept as text"])
    );
    assert_eq!(
        child_contents(&pool, &page).await,
        ["plan", "ship", "call ⏳ tomorrow"]
    );
    type Row = (
        String,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
    );
    let fields: Vec<Row> = sqlx::query_as(
            "SELECT b.content, b.priority, b.due_date, \
                    (SELECT value_text FROM block_properties WHERE block_id = b.id AND key = 'repeat'), \
                    (SELECT value_date FROM block_properties \
                     WHERE block_id = b.id AND key = 'completed_at') \
             FROM blocks b WHERE b.parent_id = ? ORDER BY b.position",
        )
        .bind(&page)
        .fetch_all(&pool)
        .await
        .unwrap();
    let some = |s: &str| Some(s.to_string());
    assert_eq!(
        fields,
        [
            (
                "plan".into(),
                some("1"),
                some("2026-10-05"),
                some("+2d"),
                None
            ),
            ("ship".into(), None, None, None, some("2026-10-03")),
            ("call ⏳ tomorrow".into(), None, None, None, None),
        ]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn append_markdown_cross_space_rejected() {
    let (tools, mat, pool, space_a, _dir) = mk_tools().await;
    let space_b = mk_space(&pool, " space B").await;
    let page_b = mk_page(&pool, &mat, &space_b, "PageB").await;
    settle(&mat).await;

    let err = tools
        .call_tool(
            "append_markdown",
            json!({"parent_id": page_b, "markdown": "- x", "space_id": space_a}),
            &test_ctx_agent(),
        )
        .await
        .expect_err("cross-space append must be denied");
    assert!(
        matches!(err, AppError::Validation { .. }),
        "cross-space append must surface as Validation (→ -32602), got {err:?}",
    );
    assert!(
        child_contents(&pool, &page_b).await.is_empty(),
        "nothing was appended"
    );
}

/// #6033 S4 — Markdown an agent appends lands with Logseq's `^^` highlight and
/// LaTeX's math in Agaric's form, as a paste writes them.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn append_markdown_writes_foreign_highlight_and_math_in_agarics_form() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let page = mk_page(&pool, &mat, &space, "Page").await;
    settle(&mat).await;

    tools
        .call_tool(
            "append_markdown",
            json!({
                "parent_id": page,
                "markdown": "a ^^b^^\n\n\\(x^2\\)\n\n```math\ny\n```\n",
                "space_id": space,
            }),
            &test_ctx_agent(),
        )
        .await
        .expect("happy path");
    settle(&mat).await;

    assert_eq!(
        child_contents(&pool, &page).await,
        ["a ==b==", "$x^2$", "$$\ny\n$$"],
        "each foreign form is stored in Agaric's form"
    );
}

/// #6033 S5b — content an agent writes reads an Obsidian note embed as a
/// paste does: the whole content embeds the page, an embed among text links
/// it, and a file embed stays text.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn update_block_content_reads_obsidian_note_embeds() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let page = mk_page(&pool, &mat, &space, "Page").await;
    let note = mk_page(&pool, &mat, &space, "Note").await;
    let block = mk_child_of(&pool, &mat, &page, "draft").await;
    settle(&mat).await;

    for (content, expected) in [
        ("![[Note]]", format!("{{{{embed [[{note}]]}}}}")),
        ("see ![[Note]]", format!("see [[{note}]]")),
        ("![[img.png]]", "![[img.png]]".to_string()),
    ] {
        let result = tools
            .call_tool(
                "update_block_content",
                json!({"block_id": block, "content": content, "space_id": space}),
                &test_ctx_agent(),
            )
            .await
            .expect("happy path");
        assert_eq!(result["content"], expected, "{content}");
    }
}

// -------------------------------------------------------------------
// update_block_content
// -------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn update_block_content_happy_path() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    // Edited block lives under a page in the test space so its
    // owning page carries `space = <space>` per validate_block_in_space.
    let parent = create_block_inner_with_space(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "ParentPage".into(),
        None,
        Some(1),
        &SpaceScope::Active(SpaceId::from_trusted(&space)),
        // Server-generated id (test).
        None,
    )
    .await
    .unwrap();
    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "before".into(),
        Some(parent.id),
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    let result = tools
        .call_tool(
            "update_block_content",
            json!({"block_id": block.id.clone(), "content": "after", "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect("happy path");
    assert_eq!(result["id"], block.id.as_str());
    assert_eq!(result["content"], "after");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn update_block_content_missing_block_returns_not_found() {
    let (tools, _mat, _pool, space, _dir) = mk_tools().await;
    let err = tools
        .call_tool(
            "update_block_content",
            json!({"block_id": "NOPE", "content": "x", "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect_err("missing block");
    assert!(matches!(err, AppError::NotFound(_)), "got {err:?}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn update_block_content_rejects_unknown_field() {
    let (tools, _mat, _pool, space, _dir) = mk_tools().await;
    let err = tools
        .call_tool(
            "update_block_content",
            json!({"block_id": "A", "content": "b", "space_id": space, "extra": true}),
            &test_ctx_agent(),
        )
        .await
        .expect_err("unknown field");
    assert!(matches!(err, AppError::Validation { .. }), "got {err:?}");
}

/// The text after "It holds:" in the refusal of an edit made from a text
/// the block no longer holds.
fn held_now(err: &AppError) -> &str {
    let AppError::Validation { message, code } = err else {
        panic!("a validation error, got {err:?}");
    };
    assert_eq!(*code, Some(ValidationCode::RequiresRefresh), "{message}");
    let (said, held) = message.split_once('\n').expect("the text on its own line");
    assert!(
        said.contains("does not hold the text given as `base`") && said.ends_with("It holds:"),
        "{message}"
    );
    held
}

/// The user changes a block after the agent read it. An edit that says what
/// it was made from is refused with the text the block holds now, as the
/// agent reads it, and writes nothing; made again from that text it lands, as
/// does one made from the stored text.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn update_block_content_made_from_a_text_the_block_no_longer_holds_is_refused() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let page = mk_page(&pool, &mat, &space, "Journal").await;
    let marta = mk_page(&pool, &mat, &space, "Marta").await;
    let block = mk_child_of(&pool, &mat, &page, &format!("[[{marta}]] called")).await;
    settle(&mat).await;
    let ctx = test_ctx_agent();
    let read = tools
        .call_tool(
            "get_block",
            json!({ "block_id": block, "space_id": space }),
            &ctx,
        )
        .await
        .unwrap();
    let read = read["content"].as_str().unwrap();
    assert_eq!(read, "[[Marta]] called", "the fixture");
    crate::commands::edit_block_inner(
        &pool,
        DEV,
        &mat,
        BlockId::from_trusted(&block),
        format!("[[{marta}]] called twice"),
    )
    .await
    .unwrap();
    settle(&mat).await;
    let before = op_count(&pool).await;
    let edit = |content: &'static str, base: String| {
        tools.call_tool(
            "update_block_content",
            json!({ "block_id": block, "content": content, "base": base, "space_id": space }),
            &ctx,
        )
    };

    let err = edit("[[Marta]] wrote", read.to_owned())
        .await
        .expect_err("the block changed after it was read");

    let held = held_now(&err);
    assert_eq!(held, "[[Marta]] called twice");
    assert_eq!(op_count(&pool).await, before, "no op was written");
    assert_eq!(
        child_contents(&pool, &page).await,
        [format!("[[{marta}]] called twice")]
    );

    edit("[[Marta]] wrote", held.to_owned())
        .await
        .expect("made from the text the refusal gave");
    assert_eq!(
        child_contents(&pool, &page).await,
        [format!("[[{marta}]] wrote")]
    );
    edit("done", format!("[[{marta}]] wrote"))
        .await
        .expect("made from the stored text");
    assert_eq!(child_contents(&pool, &page).await, ["done"]);
}

/// A page's title is given as it is stored, a token in it included, by the
/// read tools and by the refusal.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn update_block_content_refusal_gives_a_page_title_as_stored() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let marta = mk_page(&pool, &mat, &space, "Marta").await;
    let title = format!("About [[{marta}]]");
    let page = mk_page(&pool, &mat, &space, &title).await;
    settle(&mat).await;

    let err = tools
        .call_tool(
            "update_block_content",
            json!({ "block_id": page, "content": "Renamed", "base": "About her", "space_id": space }),
            &test_ctx_agent(),
        )
        .await
        .expect_err("the title is another");

    assert_eq!(held_now(&err), title);
}

/// In a batch the refusal takes the other ops with it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn batch_refuses_an_update_made_from_a_text_the_block_no_longer_holds() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let page = mk_page(&pool, &mat, &space, "P").await;
    let a = mk_child_of(&pool, &mat, &page, "A").await;
    let b = mk_child_of(&pool, &mat, &page, "B").await;
    settle(&mat).await;
    let before = op_count(&pool).await;
    let ctx = test_ctx_agent();
    let batch = |base: &'static str| {
        tools.call_tool(
            "batch",
            json!({
                "ops": [
                    { "op": "update_block_content", "block_id": a, "content": "A2" },
                    { "op": "update_block_content", "block_id": b, "content": "B2", "base": base },
                ],
                "space_id": space,
            }),
            &ctx,
        )
    };

    let err = batch("an older B").await.expect_err("B is another text");

    assert!(
        matches!(&err, AppError::Validation { message, .. }
            if message.starts_with("ops[1]: ") && message.ends_with("It holds:\nB")),
        "got {err:?}"
    );
    assert_eq!(op_count(&pool).await, before, "no op was written");
    assert_eq!(child_contents(&pool, &page).await, ["A", "B"]);

    batch("B").await.expect("made from the text B holds");
    assert_eq!(child_contents(&pool, &page).await, ["A2", "B2"]);
}

// -------------------------------------------------------------------
// set_property
// -------------------------------------------------------------------

/// Helper that creates a parent page in `space` and a content
/// block under it, returning the content block's row. Used by every
/// set_property / delete_block test that needs an in-space target.
async fn mk_in_space_content_block(
    pool: &SqlitePool,
    mat: &Materializer,
    space: &str,
    content: &str,
) -> agaric_store::pagination::BlockRow {
    let parent = create_block_inner_with_space(
        pool,
        DEV,
        mat,
        "page".into(),
        "ParentPage".into(),
        None,
        Some(1),
        &SpaceScope::Active(SpaceId::from_trusted(space)),
        // Server-generated id (test).
        None,
    )
    .await
    .unwrap();
    create_block_inner(
        pool,
        DEV,
        mat,
        "content".into(),
        content.into(),
        Some(parent.id),
        Some(1),
    )
    .await
    .unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_happy_path() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let block = mk_in_space_content_block(&pool, &mat, &space, "task").await;
    settle(&mat).await;

    // `assignee` is a text-typed default definition (migration 0014)
    // — using it avoids conflating set_property dispatch with the
    // per-definition type validation.
    let result = tools
        .call_tool(
            "set_property",
            json!({
                "block_id": block.id.clone(),
                "key": "assignee",
                "value_text": "alice",
                "space_id": space,
            }),
            &test_ctx_agent(),
        )
        .await
        .expect("happy path");
    assert_eq!(result["id"], block.id.as_str());
}

/// A datetime key takes a date and time as the agent wrote it, alone,
/// in a batch and item for item in a list, and holds it in its stored form;
/// a day is refused, and a date key still takes only a day.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_reads_a_datetime_keys_value_6758() {
    use agaric_store::op::PropertyDefState;
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let block = mk_in_space_content_block(&pool, &mat, &space, "task").await;
    for (key, value_type, multiple) in [
        ("starts", "datetime", false),
        ("sessions", "datetime", true),
        ("day", "date", false),
    ] {
        let def = PropertyDefState {
            value_type: value_type.into(),
            options: None,
            multiple,
            description: None,
        };
        crate::commands::create_property_def_state_inner(&pool, DEV, &mat, &space, key.into(), def)
            .await
            .unwrap();
    }
    settle(&mat).await;
    let call = |name: &'static str, args: Value| {
        let (tools, ctx) = (&tools, test_ctx_agent());
        async move { tools.call_tool(name, args, &ctx).await }
    };
    let set = |key: &'static str, extra: Value| {
        let mut args = json!({ "block_id": block.id.clone(), "key": key, "space_id": space });
        args.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        call("set_property", args)
    };
    let held = |key: &'static str, slot: &'static str| {
        let read = call(
            "get_block",
            json!({ "block_id": block.id.clone(), "space_id": space }),
        );
        async move {
            let read = read.await.expect("get_block");
            let rows = read["properties"].as_array().unwrap().clone();
            let row = rows.into_iter().find(|row| row["key"] == key);
            row.map_or(Value::Null, |row| row[slot].clone())
        }
    };
    let message = |err: AppError| match err {
        AppError::Validation { message, .. } => message,
        other => panic!("expected a Validation, got {other:?}"),
    };

    set(
        "starts",
        json!({ "value_date": "2026-11-14 09:30:20+01:00" }),
    )
    .await
    .expect("a datetime with an offset");
    assert_eq!(
        held("starts", "value_date").await,
        json!("2026-11-14T08:30Z")
    );
    let batch = json!({
        "ops": [{ "op": "set_property", "block_id": block.id.clone(), "key": "starts", "value_date": "2026-11-14T10:45-05:00" }],
        "space_id": space,
    });
    call("batch", batch).await.expect("a datetime in a batch");
    assert_eq!(
        held("starts", "value_date").await,
        json!("2026-11-14T15:45Z")
    );
    set(
        "sessions",
        json!({ "value_list": ["2026-11-14T09:30+01:00", "2026-11-15T08:30Z"] }),
    )
    .await
    .expect("a list of datetimes");
    assert_eq!(
        held("sessions", "value_list").await,
        json!(["2026-11-14T08:30Z", "2026-11-15T08:30Z"])
    );

    let a_day = set("starts", json!({ "value_date": "2026-11-14" })).await;
    assert_eq!(
        message(a_day.expect_err("a day is no datetime")),
        "Invalid datetime: '2026-11-14'. Expected YYYY-MM-DDTHH:MMZ, in UTC."
    );
    let a_time = set("day", json!({ "value_date": "2026-11-14T09:30+01:00" })).await;
    assert_eq!(
        message(a_time.expect_err("a date key takes a day")),
        "Invalid date format: '2026-11-14T09:30+01:00'. Expected YYYY-MM-DD."
    );
    assert_eq!(
        held("starts", "value_date").await,
        json!("2026-11-14T15:45Z")
    );
}

/// A name beyond a to z the space has is written, alone and in a batch, and
/// deleted, whichever Unicode form the agent spells it in; a new one is
/// refused.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_name_beyond_a_to_z_the_space_has_is_found_in_either_unicode_form() {
    let (tools, mat, pool, space, emitter, _dir) = mk_tools_recording().await;
    let block = mk_in_space_content_block(&pool, &mat, &space, "table").await;
    // The row a sync brings from a later release.
    sqlx::query(
        "INSERT INTO block_properties (block_id, key, value_text) VALUES (?, 'Größe', 'a')",
    )
    .bind(block.id.as_str())
    .execute(&pool)
    .await
    .unwrap();
    let call = |name: &'static str, key: &str, value: Option<&str>| {
        let mut args = json!({ "block_id": block.id.as_str(), "key": key, "space_id": space });
        if let Some(value) = value {
            args["value_text"] = json!(value);
        }
        if name == "batch" {
            args.as_object_mut().unwrap().remove("space_id");
            args["op"] = json!("set_property");
            args = json!({ "ops": [args], "space_id": space });
        }
        let (tools, ctx) = (&tools, test_ctx_agent());
        async move { tools.call_tool(name, args, &ctx).await }
    };
    let held = || async {
        sqlx::query_as::<_, (String, String)>(
            "SELECT key, value_text FROM block_properties WHERE block_id = ? AND value_text NOT NULL",
        )
        .bind(block.id.as_str())
        .fetch_all(&pool)
        .await
        .unwrap()
    };
    let other_form = "Gro\u{308}ße";

    call("set_property", other_form, Some("b"))
        .await
        .expect("alone");
    assert_eq!(held().await, [("Größe".to_owned(), "b".to_owned())]);
    call("batch", other_form, Some("c"))
        .await
        .expect("in a batch");
    assert_eq!(held().await, [("Größe".to_owned(), "c".to_owned())]);
    for name in ["set_property", "batch"] {
        let refused = call(name, "Länge", Some("5")).await;
        assert!(
            matches!(refused, Err(AppError::Validation { .. })),
            "{name}: {refused:?}"
        );
    }
    call("delete_property", other_form, None)
        .await
        .expect("delete");
    assert_eq!(held().await, []);
    for (_, keys) in emitter.property_changed() {
        assert_eq!(keys, ["Größe"]);
    }
}

/// A key whose definition holds several values takes `value_list`,
/// alone and in a batch, a ref item by its page's title; the read tools show
/// the list; any other key refuses one, and a list beside a single value is
/// two values.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_takes_a_list_for_a_key_that_holds_one_6741() {
    use agaric_store::op::PropertyDefState;
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let block = mk_in_space_content_block(&pool, &mat, &space, "task").await;
    for (key, value_type) in [("authors", "text"), ("related", "ref")] {
        let def = PropertyDefState {
            value_type: value_type.into(),
            options: None,
            multiple: true,
            description: None,
        };
        crate::commands::create_property_def_state_inner(&pool, DEV, &mat, &space, key.into(), def)
            .await
            .unwrap();
    }
    settle(&mat).await;
    let call = |name: &'static str, args: Value| {
        let (tools, ctx) = (&tools, test_ctx_agent());
        async move { tools.call_tool(name, args, &ctx).await }
    };
    let set = |key: &'static str, extra: Value| {
        let mut args = json!({ "block_id": block.id.clone(), "key": key, "space_id": space });
        args.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        call("set_property", args)
    };
    let held = |key: &'static str| {
        let read = call(
            "get_block",
            json!({ "block_id": block.id.clone(), "space_id": space }),
        );
        async move {
            let read = read.await.expect("get_block");
            let rows = read["properties"].as_array().unwrap().clone();
            let row = rows.into_iter().find(|row| row["key"] == key);
            row.map_or(Value::Null, |row| row["value_list"].clone())
        }
    };

    set("authors", json!({ "value_list": ["Smith, John", "Doe"] }))
        .await
        .expect("a list under a key that holds one");
    assert_eq!(held("authors").await, json!(["Smith, John", "Doe"]));
    set("related", json!({ "value_list": ["[[ParentPage]]"] }))
        .await
        .expect("a ref item by its title");
    let parent = block.parent_id.clone().unwrap().into_string();
    assert_eq!(held("related").await, json!([parent]));

    let batch = json!({
        "ops": [{ "op": "set_property", "block_id": block.id.clone(), "key": "authors", "value_list": ["Zed"] }],
        "space_id": space,
    });
    call("batch", batch).await.expect("a list in a batch");
    assert_eq!(held("authors").await, json!(["Zed"]));

    let message = |err: AppError| match err {
        AppError::Validation { message, .. } => message,
        other => panic!("expected a Validation, got {other:?}"),
    };
    let on_single = set("assignee", json!({ "value_list": ["alice"] })).await;
    let refused = message(on_single.expect_err("a key that holds one value"));
    assert!(refused.contains("holds one value, not a list"), "{refused}");
    let both = set("authors", json!({ "value_list": ["a"], "value_text": "b" })).await;
    let refused = message(both.expect_err("two values"));
    assert!(refused.contains("exactly 1 non-null value"), "{refused}");
    let single = set("authors", json!({ "value_text": "b" })).await;
    let refused = message(single.expect_err("a single value under a list key"));
    assert!(refused.contains("holds a list"), "{refused}");
    assert_eq!(
        held("authors").await,
        json!(["Zed"]),
        "a refusal writes nothing"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_missing_block_returns_not_found() {
    let (tools, _mat, _pool, space, _dir) = mk_tools().await;
    let err = tools
        .call_tool(
            "set_property",
            json!({"block_id": "NOPE", "key": "assignee", "value_text": "alice", "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect_err("missing block");
    assert!(matches!(err, AppError::NotFound(_)), "got {err:?}");
}

/// A repeating task with no due or scheduled date is done, makes no next
/// occurrence, and the result says why; a dated one makes it and says nothing.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_done_on_an_undated_repeat_reports_repeat_needs_date() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let set = |block: &str, key: &str, value: Value| {
        let mut args = json!({ "block_id": block, "key": key, "space_id": &space });
        args.as_object_mut()
            .unwrap()
            .extend(value.as_object().unwrap().clone());
        let tools = &tools;
        async move {
            tools
                .call_tool("set_property", args, &test_ctx_agent())
                .await
        }
    };
    let undated = mk_in_space_content_block(&pool, &mat, &space, "undated").await;
    let dated = mk_in_space_content_block(&pool, &mat, &space, "dated").await;
    let batched = mk_in_space_content_block(&pool, &mat, &space, "batched").await;
    for block in [&undated, &dated, &batched] {
        set(
            block.id.as_str(),
            "repeat",
            json!({ "value_text": "weekly" }),
        )
        .await
        .unwrap();
    }
    set(
        dated.id.as_str(),
        "due_date",
        json!({ "value_date": "2026-06-01" }),
    )
    .await
    .unwrap();
    settle(&mat).await;

    let done = |block: &str| set(block, "todo_state", json!({ "value_text": "DONE" }));
    let undated_result = done(undated.id.as_str()).await.unwrap();
    let dated_result = done(dated.id.as_str()).await.unwrap();
    let batch = json!({
        "ops": [{ "op": "set_property", "block_id": batched.id.clone(), "key": "todo_state", "value_text": "DONE" }],
        "space_id": &space,
    });
    let batch_result = tools
        .call_tool("batch", batch, &test_ctx_agent())
        .await
        .unwrap();
    settle(&mat).await;

    assert_eq!(undated_result["todo_state"], "DONE");
    assert_eq!(undated_result["repeat_needs_date"], true);
    assert_eq!(dated_result["repeat_needs_date"], Value::Null);
    assert_eq!(batch_result["results"][0]["repeat_needs_date"], true);
    let contents: Vec<String> = sqlx::query_scalar(
        "SELECT content FROM blocks WHERE todo_state = 'TODO' AND deleted_at IS NULL",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        contents,
        ["dated"],
        "only the dated task made a next occurrence"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_rejects_multiple_value_fields() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let block = mk_in_space_content_block(&pool, &mat, &space, "task").await;
    settle(&mat).await;

    let err = tools
        .call_tool(
            "set_property",
            json!({
                "block_id": block.id,
                "key": "assignee",
                "value_text": "alice",
                "value_num": 3.0,
                "space_id": space,
            }),
            &test_ctx_agent(),
        )
        .await
        .expect_err("exactly one value must be set");
    assert!(
        matches!(err, AppError::Validation { .. }),
        "double-value must surface as Validation, got {err:?}",
    );
}

/// #697 happy path: `value_bool` is accepted at the MCP boundary and
/// threads through to a `value_type = 'boolean'` definition. Before
/// The fix, `deny_unknown_fields` rejected the very slot the
/// error message told the agent to use.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_accepts_value_bool_697() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let block = mk_in_space_content_block(&pool, &mat, &space, "task").await;
    // Boolean-typed definition so the value lands in value_bool.
    crate::commands::create_property_def_inner(
        &pool,
        DEV,
        &mat,
        &space,
        "archived".into(),
        "boolean".into(),
        None,
    )
    .await
    .expect("boolean property def");
    settle(&mat).await;

    let result = tools
        .call_tool(
            "set_property",
            json!({
                "block_id": block.id.clone(),
                "key": "archived",
                "value_bool": true,
                "space_id": space,
            }),
            &test_ctx_agent(),
        )
        .await
        .expect("#697: value_bool must be accepted at the MCP boundary");
    assert_eq!(result["id"], block.id.as_str());
    settle(&mat).await;

    let stored: Option<bool> = sqlx::query_scalar(
        "SELECT value_bool FROM block_properties WHERE block_id = ? AND key = 'archived'",
    )
    .bind(block.id.as_str())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(stored, Some(true), "value_bool must land in the bool slot");
}

/// #697 schema/message coherence: the error for a zero-value call
/// advertises value_bool — assert the advertised slot now parses (i.e.
/// the schema lists it and serde accepts it alongside the other four).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_error_message_slots_match_schema_697() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let block = mk_in_space_content_block(&pool, &mat, &space, "task").await;
    settle(&mat).await;

    let err = tools
        .call_tool(
            "set_property",
            json!({"block_id": block.id.clone(), "key": "assignee", "space_id": &space}),
            &test_ctx_agent(),
        )
        .await
        .expect_err("zero values must error");
    let AppError::Validation { message: msg, .. } = err else {
        panic!("expected Validation");
    };
    assert!(
        msg.contains("value_bool"),
        " message advertises value_bool: {msg}"
    );

    // Every slot named in the message must be a schema property —
    // an agent that follows the error must not hit a parse failure.
    let desc = tool_desc_set_property();
    let props = desc.input_schema["properties"]
        .as_object()
        .expect("schema properties");
    for slot in [
        "value_text",
        "value_num",
        "value_date",
        "value_ref",
        "value_bool",
    ] {
        assert!(
            msg.contains(slot),
            " message must advertise `{slot}`: {msg}"
        );
        assert!(
            props.contains_key(slot),
            "schema must accept advertised slot `{slot}` (#697)"
        );
    }
}

/// Providing value_bool alongside another slot still trips the
/// exactly-one invariant (value_bool participates in the count).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_value_bool_counts_toward_exactly_one_697() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let block = mk_in_space_content_block(&pool, &mat, &space, "task").await;
    settle(&mat).await;

    let err = tools
        .call_tool(
            "set_property",
            json!({
                "block_id": block.id,
                "key": "assignee",
                "value_text": "alice",
                "value_bool": true,
                "space_id": space,
            }),
            &test_ctx_agent(),
        )
        .await
        .expect_err("two slots must error");
    assert!(matches!(err, AppError::Validation { .. }), "got {err:?}");
}

// -------------------------------------------------------------------
// Value_text size cap at the MCP boundary
// -------------------------------------------------------------------

/// Value_text larger than MAX_CONTENT_LENGTH (the cap the IPC
/// layer enforces on block content) is rejected with a Validation
/// error naming the cap, BEFORE any DB work.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_rejects_oversized_value_text_699() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let block = mk_in_space_content_block(&pool, &mat, &space, "task").await;
    settle(&mat).await;

    let oversized = "x".repeat(crate::commands::MAX_CONTENT_LENGTH + 1);
    let err = tools
        .call_tool(
            "set_property",
            json!({
                "block_id": block.id,
                "key": "assignee",
                "value_text": oversized,
                "space_id": space,
            }),
            &test_ctx_agent(),
        )
        .await
        .expect_err("oversized value_text must be rejected (#699)");
    match err {
        AppError::Validation { message: msg, .. } => {
            assert!(
                msg.contains("value_text length"),
                "message names the field: {msg}"
            );
            assert!(
                msg.contains(&crate::commands::MAX_CONTENT_LENGTH.to_string()),
                "message names the cap: {msg}"
            );
        }
        other => panic!("expected Validation, got {other:?}"),
    }
}

/// #699 boundary: a value_text of exactly MAX_CONTENT_LENGTH bytes
/// passes the boundary check (parity with the block-content cap, which
/// is exclusive at `> MAX_CONTENT_LENGTH`).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_accepts_value_text_at_cap_699() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let block = mk_in_space_content_block(&pool, &mat, &space, "task").await;
    settle(&mat).await;

    let at_cap = "x".repeat(crate::commands::MAX_CONTENT_LENGTH);
    let result = tools
        .call_tool(
            "set_property",
            json!({
                "block_id": block.id.clone(),
                "key": "assignee",
                "value_text": at_cap,
                "space_id": space,
            }),
            &test_ctx_agent(),
        )
        .await
        .expect("value_text at exactly the cap must pass the boundary check");
    assert_eq!(result["id"], block.id.as_str());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_rejects_zero_value_fields() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let block = mk_in_space_content_block(&pool, &mat, &space, "task").await;
    settle(&mat).await;

    let err = tools
        .call_tool(
            "set_property",
            json!({"block_id": block.id, "key": "assignee", "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect_err("zero values must error");
    assert!(matches!(err, AppError::Validation { .. }), "got {err:?}");
}

// -------------------------------------------------------------------
// add_tag
// -------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn add_tag_happy_path() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let block = mk_in_space_content_block(&pool, &mat, &space, "c").await;
    let tag = create_block_inner(&pool, DEV, &mat, "tag".into(), "work".into(), None, None)
        .await
        .unwrap();
    // Tags must be in the same space as the source block
    set_property_inner(
        &pool,
        DEV,
        &mat,
        tag.id.as_str().into(),
        "space".into(),
        None,
        None,
        None,
        Some(space.clone()),
        None,
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;

    let result = tools
        .call_tool(
            "add_tag",
            json!({"block_id": block.id.clone(), "tag_id": tag.id.clone(), "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect("happy path");
    assert_eq!(result["block_id"], block.id.as_str());
    assert_eq!(result["tag_id"], tag.id.as_str());
}

/// An agent that tags a block writes the tag's default once, whether it
/// attaches the tag, writes it in a new block or tags in a batch, and one
/// `undo` takes back both.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_tag_an_agent_gives_brings_its_default_7857() {
    use crate::commands::set_property_list_inner;
    use agaric_store::op::{PropertyList, PropertyListItem, PropertyValueFields};
    use agaric_store::task_locals::{LAST_APPEND, take_appends};
    use std::cell::RefCell;

    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let call = |tool: &'static str, args: Value| {
        let tools = &tools;
        async move { tools.call_tool(tool, args, &test_ctx_agent()).await }
    };
    let block = mk_in_space_content_block(&pool, &mat, &space, "c").await;
    let other = mk_in_space_content_block(&pool, &mat, &space, "d").await;
    let tag = mk_tag_in(&pool, &mat, &space).await;
    let keys = vec![PropertyListItem::Text("stage".into())];
    for (key, value) in [
        (
            "tag_properties",
            PropertyValueFields {
                value_list: Some(PropertyList(keys)),
                ..Default::default()
            },
        ),
        (
            "tag_defaults",
            PropertyValueFields {
                value_text: Some(r#"{"stage":"draft"}"#.into()),
                ..Default::default()
            },
        ),
    ] {
        set_property_list_inner(&pool, DEV, &mat, tag.as_str().into(), key.into(), value)
            .await
            .unwrap();
    }
    settle(&mat).await;
    let stage = |id: String| {
        let pool = pool.clone();
        async move {
            sqlx::query_scalar::<_, Option<String>>(
                "SELECT value_text FROM block_properties WHERE block_id = ? AND key = 'stage'",
            )
            .bind(id)
            .fetch_optional(&pool)
            .await
            .unwrap()
            .flatten()
        }
    };

    let (_, op_refs) = LAST_APPEND
        .scope(RefCell::new(Vec::new()), async {
            let added = call(
                "add_tag",
                json!({ "block_id": block.id, "tag_id": tag, "space_id": space }),
            )
            .await
            .expect("add_tag");
            (added, take_appends())
        })
        .await;
    assert_eq!(op_refs.len(), 2, "the tag and its default");
    assert_eq!(stage(block.id.to_string()).await.as_deref(), Some("draft"));
    let refs: Vec<Value> = op_refs
        .iter()
        .map(|r| json!({ "device_id": r.device_id, "seq": r.seq }))
        .collect();
    call("undo", json!({ "op_refs": refs, "space_id": space }))
        .await
        .expect("the agent's own ops undo");
    assert_eq!(stage(block.id.to_string()).await, None);

    call(
        "batch",
        json!({
            "ops": [{ "op": "add_tag", "block_id": other.id, "tag_id": tag }],
            "space_id": space,
        }),
    )
    .await
    .expect("batch");
    assert_eq!(stage(other.id.to_string()).await.as_deref(), Some("draft"));

    let trashed = mk_in_space_content_block(&pool, &mat, &space, "t").await;
    call(
        "batch",
        json!({
            "ops": [
                { "op": "add_tag", "block_id": trashed.id, "tag_id": tag },
                { "op": "delete_block", "block_id": trashed.id },
            ],
            "space_id": space,
        }),
    )
    .await
    .expect("a batch that tags a block and trashes it");
    assert_eq!(stage(trashed.id.to_string()).await, None);

    let appended = call(
        "append_block",
        json!({ "parent_id": block.id, "content": format!("#[{tag}]"), "space_id": space }),
    )
    .await
    .expect("append_block");
    let appended = appended["id"].as_str().expect("the block's id").to_owned();
    assert_eq!(stage(appended).await.as_deref(), Some("draft"));

    let edited = mk_in_space_content_block(&pool, &mat, &space, "e").await;
    call(
        "update_block_content",
        json!({ "block_id": edited.id, "content": format!("e #[{tag}]"), "space_id": space }),
    )
    .await
    .expect("update_block_content");
    assert_eq!(stage(edited.id.to_string()).await.as_deref(), Some("draft"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn add_tag_missing_tag_returns_not_found() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let block = mk_in_space_content_block(&pool, &mat, &space, "c").await;
    settle(&mat).await;

    let err = tools
        .call_tool(
            "add_tag",
            json!({"block_id": block.id, "tag_id": "01ARZ3NDEKTSV4RRFFQ69G5FAV", "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect_err("missing tag");
    assert!(matches!(err, AppError::NotFound(_)), "got {err:?}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn add_tag_non_tag_target_is_invalid_operation() {
    // Pass a content block as tag_id — must surface InvalidOperation,
    // confirming the tool does NOT create tags.
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let parent = create_block_inner_with_space(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "ParentPage".into(),
        None,
        Some(1),
        &SpaceScope::Active(SpaceId::from_trusted(&space)),
        // Server-generated id (test).
        None,
    )
    .await
    .unwrap();
    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "c".into(),
        Some(parent.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    let other = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "not-a-tag".into(),
        Some(parent.id.clone()),
        Some(2),
    )
    .await
    .unwrap();
    settle(&mat).await;

    let err = tools
        .call_tool(
            "add_tag",
            json!({"block_id": block.id, "tag_id": other.id, "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect_err("non-tag block as tag_id");
    assert!(
        matches!(err, AppError::InvalidOperation(_)),
        "non-tag target must surface as InvalidOperation, got {err:?}",
    );
}

// -------------------------------------------------------------------
// create_page
// -------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_page_happy_path_sets_block_type_page() {
    let (tools, _mat, _pool, space, _dir) = mk_tools().await;
    let result = tools
        .call_tool(
            "create_page",
            json!({"title": "My New Page", "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect("happy path");
    assert_eq!(
        result["block_type"], "page",
        "create_page must always produce a page block",
    );
    assert_eq!(result["content"], "My New Page");
    assert!(
        result["parent_id"].is_null(),
        "pages created via MCP are top-level (parent_id = null)",
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_page_rejects_unknown_field() {
    let (tools, _mat, _pool, space, _dir) = mk_tools().await;
    let err = tools
        .call_tool(
            "create_page",
            json!({"title": "X", "space_id": space, "parent_id": "Y"}),
            &test_ctx_agent(),
        )
        .await
        .expect_err("parent_id is not a valid field for create_page");
    assert!(matches!(err, AppError::Validation { .. }), "got {err:?}");
}

// -------------------------------------------------------------------
// Create_page enforces space_id
// -------------------------------------------------------------------

/// Invoking `create_page` with no `space_id` argument must
/// fail at parse_args (`-32602 invalid params`) — `space_id` is a
/// required field on the wire schema.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_page_without_space_rejected() {
    let (tools, _mat, _pool, _space, _dir) = mk_tools().await;
    let err = tools
        .call_tool(
            "create_page",
            json!({"title": "Spaceless"}),
            &test_ctx_agent(),
        )
        .await
        .expect_err("missing space_id must be rejected");
    assert!(
        matches!(err, AppError::Validation { .. }),
        "missing space_id must surface as Validation (→ -32602), got {err:?}",
    );
}

/// The page row must carry its space after a successful
/// create_page call. The bug this regression-tests for is the MCP path
/// bypassing `create_block_inner_with_space` so the page landed without
/// its space membership and dropped out of every space-scoped query
/// downstream. Space membership is the `blocks.space_id`
/// column (the sole source of truth), so assert the page's `space_id`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_page_writes_space_property() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let result = tools
        .call_tool(
            "create_page",
            json!({"title": "Stamped", "space_id": &space}),
            &test_ctx_agent(),
        )
        .await
        .expect("happy path");
    settle(&mat).await;

    let page_id = result["id"].as_str().expect("id in response").to_string();
    let stamped: Option<String> = sqlx::query_scalar("SELECT space_id FROM blocks WHERE id = ?")
        .bind(&page_id)
        .fetch_optional(&pool)
        .await
        .unwrap();
    assert_eq!(
        stamped.as_deref(),
        Some(space.as_str()),
        "create_page must stamp the page with `space_id = <space_id>`",
    );
}

// -------------------------------------------------------------------
// delete_block
// -------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_block_happy_path() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let block = mk_in_space_content_block(&pool, &mat, &space, "doomed").await;
    settle(&mat).await;

    let result = tools
        .call_tool(
            "delete_block",
            json!({"block_id": block.id.clone(), "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect("happy path");
    assert_eq!(result["block_id"], block.id.as_str());
    assert!(
        result["deleted_at"].is_i64(),
        "delete_block must return a deleted_at timestamp (epoch-ms) for the restore ref",
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_block_missing_returns_not_found() {
    let (tools, _mat, _pool, space, _dir) = mk_tools().await;
    let err = tools
        .call_tool(
            "delete_block",
            json!({"block_id": "NOPE", "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect_err("unknown block");
    assert!(matches!(err, AppError::NotFound(_)), "got {err:?}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_block_already_deleted_is_invalid_operation() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let block = mk_in_space_content_block(&pool, &mat, &space, "doomed").await;
    settle(&mat).await;
    // First delete — should succeed.
    tools
        .call_tool(
            "delete_block",
            json!({"block_id": block.id.clone(), "space_id": &space}),
            &test_ctx_agent(),
        )
        .await
        .expect("first delete");
    // Second delete — InvalidOperation.
    let err = tools
        .call_tool(
            "delete_block",
            json!({"block_id": block.id, "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect_err("double delete must fail");
    assert!(
        matches!(err, AppError::InvalidOperation(_)),
        "double-delete must surface as InvalidOperation, got {err:?}",
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_block_is_reversible_via_restore() {
    // The whole contract hinges on "agents only get
    // reversible ops" — pin that every delete_block output can be
    // fed straight back to `restore_block_inner` to recover the
    // block.
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let block = mk_in_space_content_block(&pool, &mat, &space, "recoverable").await;
    settle(&mat).await;

    let deleted = tools
        .call_tool(
            "delete_block",
            json!({"block_id": block.id.clone(), "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect("delete");
    let deleted_at = deleted["deleted_at"]
        .as_i64()
        .expect("deleted_at timestamp");

    let restore = restore_block_inner(&pool, DEV, &mat, block.id, deleted_at).await;
    assert!(
        restore.is_ok(),
        "delete_block output must be usable as a restore ref: {restore:?}",
    );
}

// -------------------------------------------------------------------
// List_spaces on the RW registry (RW-only space discovery)
// -------------------------------------------------------------------

/// #2728 happy path: `list_spaces` dispatched through the RW registry
/// returns the same `{ id, name, is_default }` rows the RO surface
/// returns, proving the RW dispatcher reaches the shared
/// `list_spaces_registry_inner` data function rather than a stub. Also
/// pins the discovery loop the issue is about: an RW-only agent (no RO
/// socket) can take an id straight out of `list_spaces` and use it as the
/// `space_id` argument of a genuine write tool.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_spaces_happy_path_returns_spaces_with_default_flag() {
    // Use a bare pool (not `mk_tools`, which auto-seeds one space) so the
    // row count/order assertions below match the RO surface's equivalent
    // test exactly.
    let (pool, dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let tools = ReadWriteTools::new(
        pool.clone(),
        pool.clone(),
        mat.clone(),
        DEV.to_string(),
        dir.path().to_path_buf(),
    );
    crate::spaces::bootstrap_spaces_for_test(&pool, DEV)
        .await
        .unwrap();

    let result = tools
        .call_tool("list_spaces", json!({}), &test_ctx_agent())
        .await
        .expect("happy path");
    let rows = result.as_array().expect("list_spaces returns a JSON array");
    assert_eq!(rows.len(), 2, "bootstrap seeds exactly two spaces");

    let names: Vec<&str> = rows
        .iter()
        .map(|r| r["name"].as_str().expect("name string"))
        .collect();
    assert_eq!(names, vec!["Personal", "Work"], "alphabetical by name");

    let personal = &rows[0];
    assert_eq!(
        personal["id"].as_str(),
        Some(crate::spaces::SPACE_PERSONAL_ULID),
        "Personal carries the reserved seeded ULID",
    );
    assert_eq!(
        personal["is_default"],
        json!(true),
        "Personal is the default space",
    );
    assert_eq!(
        rows[1]["is_default"],
        json!(false),
        "non-Personal spaces are not default",
    );

    // The bug this closes: before #2728, an agent connected solely to the
    // RW socket had no in-band way to learn a `space_id` at all. Prove the
    // id returned here is directly usable by a real write tool.
    let space_id = personal["id"].as_str().unwrap().to_string();
    let page = tools
        .call_tool(
            "create_page",
            json!({"title": "Discovered via RW list_spaces", "space_id": space_id}),
            &test_ctx_agent(),
        )
        .await
        .expect("a list_spaces id must satisfy a space_id-requiring RW tool");
    assert_eq!(page["block_type"], "page");
}

// -------------------------------------------------------------------
// Unknown tool name → NotFound
// -------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn unknown_tool_returns_not_found() {
    let (tools, _mat, _pool, _space, _dir) = mk_tools().await;
    let err = tools
        .call_tool("no_such_tool", json!({}), &test_ctx_agent())
        .await
        .expect_err("unknown tool");
    assert!(matches!(err, AppError::NotFound(_)), "got {err:?}");
}

// -------------------------------------------------------------------
// End-to-end attribution — slice 1 + slice 2 integration
// -------------------------------------------------------------------

/// The whole point of slice 2: a write-tool invocation against an
/// agent ActorContext must land an `origin = 'agent:<name>'` row in
/// `op_log`. Removing this test drops the attribution guarantee on
/// the floor.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn append_block_stamps_origin_agent_in_op_log() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    // Seed a parent page via the direct backend path — writes
    // origin='user' for that op.
    let parent = create_block_inner_with_space(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "ParentPage".into(),
        None,
        Some(1),
        &SpaceScope::Active(SpaceId::from_trusted(&space)),
        // Server-generated id (test).
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Invoke the MCP write tool under an agent-scoped context.
    tools
        .call_tool(
            "append_block",
            json!({"parent_id": parent.id, "content": "agent-authored", "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect("agent append");

    // The most recent create_block op must be attributed to the
    // agent. An ORDER BY seq DESC avoids races with the seeded
    // parent op by picking the last write.
    let origin: String = sqlx::query_scalar(
        "SELECT origin FROM op_log WHERE op_type = 'create_block' ORDER BY seq DESC LIMIT 1",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        origin, "agent:test-agent",
        "agent-invoked append_block must stamp op_log.origin='agent:<name>'",
    );
}

/// Mirror for `delete_block` — the reversible delete path must also
/// stamp agent origin so activity-feed Undo can filter by it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_block_stamps_origin_agent_in_op_log() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let block = mk_in_space_content_block(&pool, &mat, &space, "doomed").await;
    settle(&mat).await;

    tools
        .call_tool(
            "delete_block",
            json!({"block_id": block.id.clone(), "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect("agent delete");

    let origin: String = sqlx::query_scalar(
        "SELECT origin FROM op_log WHERE op_type = 'delete_block' ORDER BY seq DESC LIMIT 1",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        origin, "agent:test-agent",
        "agent-invoked delete_block must stamp op_log.origin='agent:<name>'",
    );
}

/// Slice 3: every RW-tool-written op must populate the
/// `LAST_APPEND` task-local so the dispatch layer can attach an
/// `OpRef` to the emitted `mcp:activity` entry. This test pins the
/// invariant by driving `append_block` inside an explicit
/// `LAST_APPEND.scope(...)` and draining the captured list after
/// the call.
///
/// Today `append_block` is a single-op tool, so the drained
/// list contains exactly one entry. The test asserts the `len ==
/// 1` shape directly so a future regression that drops appends
/// (or doubles them) is caught here, not in the dispatch layer.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn append_block_populates_last_append_inside_scope() {
    use agaric_store::task_locals::{LAST_APPEND, take_appends};
    use std::cell::RefCell;

    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let parent = create_block_inner_with_space(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Parent".into(),
        None,
        Some(1),
        &SpaceScope::Active(SpaceId::from_trusted(&space)),
        // Server-generated id (test).
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;

    let captured = LAST_APPEND
        .scope(RefCell::new(Vec::new()), async {
            tools
                .call_tool(
                    "append_block",
                    json!({"parent_id": parent.id.clone(), "content": "hello", "space_id": space}),
                    &test_ctx_agent(),
                )
                .await
                .expect("happy path");
            take_appends()
        })
        .await;

    assert_eq!(
        captured.len(),
        1,
        "append_block is a single-op tool — expected exactly one OpRef, got {captured:?}",
    );
    let op_ref = &captured[0];
    assert_eq!(
        op_ref.device_id, DEV,
        "op_ref.device_id must match the tools' configured device id",
    );
    assert!(
        op_ref.seq > 0,
        "op_ref.seq must be > 0 for a real append, got {}",
        op_ref.seq,
    );
}

// -------------------------------------------------------------------
// MCP-level concurrent-write stress test
//
// The RW handlers are 1:1 with `*_inner` calls, each opening its
// own `BEGIN IMMEDIATE` transaction. The inner-test level exercises
// `BEGIN IMMEDIATE` correctness, but no test interleaves multiple
// agent connections across `append_block` / `add_tag` / `delete_block`
// AT THE MCP BOUNDARY. This stress test fills that gap so a future
// refactor that bypassed the inner — or added an MCP-side cache that
// subverted `BEGIN IMMEDIATE` — would surface as duplicate-seq
// failures or FK violations under contention.
//
// Closes.
// -------------------------------------------------------------------

/// 4 agent connections × 6 iterations × `append_block + add_tag` plus
/// a single frontend-side writer doing 12 `create_block_inner` calls.
/// Total expected blocks: 4×6 (agent appends) + 12 (frontend) = 36.
/// All ops must succeed; final block count must match exactly; no FK
/// violations on the agent-tag join.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn concurrent_rw_clients_serialize_correctly() {
    use std::sync::Arc;

    let (tools, mat, pool, space, _dir) = mk_tools().await;

    // Seed: one page (parent_id for every append) + one tag. The page
    // must live in the test space so the per-agent `append_block`
    // calls pass `validate_block_in_space`.
    let page = create_block_inner_with_space(
        &pool,
        DEV,
        &mat,
        "page".into(),
        " stress page".into(),
        None,
        Some(1),
        &SpaceScope::Active(SpaceId::from_trusted(&space)),
        // Server-generated id (test).
        None,
    )
    .await
    .unwrap();
    let tag = create_block_inner(
        &pool,
        DEV,
        &mat,
        "tag".into(),
        "stress-tag".into(),
        None,
        Some(2),
    )
    .await
    .unwrap();
    // Tags must be in the same space as the source block
    set_property_inner(
        &pool,
        DEV,
        &mat,
        tag.id.as_str().into(),
        "space".into(),
        None,
        None,
        None,
        Some(space.clone()),
        None,
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;

    let tools = Arc::new(tools);
    const AGENTS: usize = 4;
    const ITERS_PER_AGENT: usize = 6;
    const FRONTEND_ITERS: usize = 12;

    // Per-agent task: append a block, then add the seeded tag.
    let mut agent_handles = Vec::with_capacity(AGENTS);
    for agent_idx in 0..AGENTS {
        let tools = tools.clone();
        let parent_id = page.id.clone();
        let tag_id = tag.id.clone();
        let space_id = space.clone();
        agent_handles.push(tokio::spawn(async move {
            for iter in 0..ITERS_PER_AGENT {
                let ctx = ActorContext {
                    actor: Actor::Agent {
                        name: format!("stress-agent-{agent_idx}"),
                    },
                    request_id: format!("a{agent_idx}-i{iter}"),
                };
                let append_resp = tools
                    .call_tool(
                        "append_block",
                        json!({
                            "parent_id": parent_id,
                            "content": format!("agent {agent_idx} block {iter}"),
                            "space_id": space_id,
                        }),
                        &ctx,
                    )
                    .await
                    .unwrap_or_else(|e| {
                        panic!("append_block failed (agent {agent_idx}, iter {iter}): {e:?}")
                    });
                let block_id = append_resp["id"].as_str().unwrap().to_string();
                tools
                    .call_tool(
                        "add_tag",
                        json!({"block_id": block_id, "tag_id": tag_id, "space_id": space_id}),
                        &ctx,
                    )
                    .await
                    .unwrap_or_else(|e| {
                        panic!("add_tag failed (agent {agent_idx}, iter {iter}): {e:?}")
                    });
            }
        }));
    }

    // Concurrent frontend writer (uses *_inner directly, simulating
    // the Tauri command path). Mirrors the pattern in
    // `concurrent_appends_same_device_serialize_correctly`.
    let frontend_handle = {
        let pool = pool.clone();
        let mat = mat.clone();
        let parent_id = page.id.clone();
        tokio::spawn(async move {
            for iter in 0..FRONTEND_ITERS {
                create_block_inner(
                    &pool,
                    DEV,
                    &mat,
                    "content".into(),
                    format!("frontend block {iter}"),
                    Some(parent_id.as_str().into()),
                    Some(i64::try_from(iter + 100).expect("test iteration index fits i64")),
                )
                .await
                .unwrap_or_else(|e| panic!("frontend create failed (iter {iter}): {e:?}"));
            }
        })
    };

    for h in agent_handles {
        h.await.expect("agent task joined");
    }
    frontend_handle.await.expect("frontend task joined");
    settle(&mat).await;

    // Assert exact final block count: 1 space + 1 page + 1 tag + 4×6
    // agent blocks + 12 frontend blocks = 39. The space block comes
    // From `mk_space` (fixture seed).
    let total_blocks: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blocks")
        .fetch_one(&pool)
        .await
        .unwrap();
    let expected = 3 + AGENTS * ITERS_PER_AGENT + FRONTEND_ITERS;
    assert_eq!(
        usize::try_from(total_blocks).expect("test row count is non-negative and fits usize"),
        expected,
        "concurrent agent + frontend writes must produce exact block count \
         (1 space + 1 page + 1 tag + {AGENTS}×{ITERS_PER_AGENT} agent + {FRONTEND_ITERS} frontend = {expected})",
    );

    // Assert every agent-created block has the seeded tag — proves
    // `add_tag` was not lost under contention. Frontend blocks have
    // no tag, so we count agent-created blocks via a pattern match
    // on content.
    let agent_blocks_with_tag: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM block_tags bt \
         JOIN blocks b ON b.id = bt.block_id \
         WHERE bt.tag_id = ? AND b.content LIKE 'agent %'",
    )
    .bind(&tag.id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        usize::try_from(agent_blocks_with_tag)
            .expect("test row count is non-negative and fits usize"),
        AGENTS * ITERS_PER_AGENT,
        "every agent block must carry the seeded tag — add_tag must not be lost under contention",
    );

    // Assert no FK violations or orphan rows: every block_tags row
    // references real blocks.
    let orphan_tag_refs: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM block_tags bt \
         WHERE NOT EXISTS (SELECT 1 FROM blocks b WHERE b.id = bt.block_id)",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        orphan_tag_refs, 0,
        "no block_tags rows may reference missing blocks (FK invariant)"
    );

    // op_log monotonicity: every (device_id, seq) pair is unique.
    let dup_ops: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM (\
            SELECT device_id, seq, COUNT(*) c FROM op_log \
            GROUP BY device_id, seq HAVING c > 1\
         )",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        dup_ops, 0,
        "op_log must contain no duplicate (device_id, seq) pairs under contention"
    );
}

// -------------------------------------------------------------------
// Cross-space write rejection
//
// One regression test per rw tool that takes a block ID input. Each
// test seeds two spaces (A and B), creates a target block in space B,
// then asks the tool to mutate it under `space_id = A`. Every call
// must surface `AppError::Validation` from the
// `validate_block_in_space` helper, BEFORE the inner reaches the op
// log. (`add_tag` doubles as the witness that the block_id arm
// fires; `tag_id` is intentionally not validated because tags are
// global.)
// -------------------------------------------------------------------

/// An agent scoped to space A must not be able to append
/// content under a parent block whose owning page lives in space B.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn append_block_cross_space_rejected() {
    let (tools, mat, pool, space_a, _dir) = mk_tools().await;
    let space_b = mk_space(&pool, " space B").await;
    // Parent page lives in space B.
    let parent_b = create_block_inner_with_space(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "ParentB".into(),
        None,
        Some(1),
        &SpaceScope::Active(SpaceId::from_trusted(&space_b)),
        // Server-generated id (test).
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;

    let err = tools
        .call_tool(
            "append_block",
            // Agent claims to be in space A; parent lives in space B.
            json!({"parent_id": parent_b.id, "content": "x", "space_id": space_a}),
            &test_ctx_agent(),
        )
        .await
        .expect_err("cross-space append must be denied");
    assert!(
        matches!(err, AppError::Validation { .. }),
        "cross-space append must surface as Validation (→ -32602), got {err:?}",
    );
}

/// Agent in space A, target block in space B → reject.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn update_block_cross_space_rejected() {
    let (tools, mat, pool, space_a, _dir) = mk_tools().await;
    let space_b = mk_space(&pool, " space B").await;
    let block_b = mk_in_space_content_block(&pool, &mat, &space_b, "B-block").await;
    settle(&mat).await;

    let err = tools
        .call_tool(
            "update_block_content",
            json!({"block_id": block_b.id, "content": "hijack", "space_id": space_a}),
            &test_ctx_agent(),
        )
        .await
        .expect_err("cross-space update must be denied");
    assert!(
        matches!(err, AppError::Validation { .. }),
        "cross-space update must surface as Validation, got {err:?}",
    );
}

/// Agent in space A, target block in space B → reject.
/// Pinned: validation must fire BEFORE the exactly-one-value check
/// inside `set_property_inner` (the latter would otherwise leak a
/// false-negative path where the cross-space write succeeded
/// silently).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_cross_space_rejected() {
    let (tools, mat, pool, space_a, _dir) = mk_tools().await;
    let space_b = mk_space(&pool, " space B").await;
    let block_b = mk_in_space_content_block(&pool, &mat, &space_b, "B-block").await;
    settle(&mat).await;

    let err = tools
        .call_tool(
            "set_property",
            json!({
                "block_id": block_b.id,
                "key": "assignee",
                "value_text": "alice",
                "space_id": space_a,
            }),
            &test_ctx_agent(),
        )
        .await
        .expect_err("cross-space set_property must be denied");
    assert!(
        matches!(err, AppError::Validation { .. }),
        "cross-space set_property must surface as Validation, got {err:?}",
    );
}

/// `space` is the column-backed space-membership key, not a
/// content property: `set_property_in_tx_with_declaration` exempts it from
/// the cross-space ref guard and projects it as
/// `UPDATE blocks SET space_id = ? WHERE id = ? OR page_id = ?`, i.e. the
/// canonical cross-space move of a page and every descendant.
/// `validate_block_in_space` cannot catch it — the block *is* still in the
/// declared space at check time. The tool must reject the key outright,
/// and the page must stay where it was.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_reserved_space_key_rejected() {
    let (tools, mat, pool, space_a, _dir) = mk_tools().await;
    let space_b = mk_space(&pool, " space B").await;
    let page_a = mk_page(&pool, &mat, &space_a, "PageA").await;
    settle(&mat).await;

    let err = tools
        .call_tool(
            "set_property",
            json!({
                "block_id": page_a.clone(),
                "key": "space",
                "value_ref": space_b,
                "space_id": space_a.clone(),
            }),
            &test_ctx_agent(),
        )
        .await
        .expect_err("the reserved `space` key must be rejected");
    assert!(
        matches!(err, AppError::Validation { .. }),
        "the reserved `space` key must surface as Validation, got {err:?}",
    );
    settle(&mat).await;

    let still: Option<String> = sqlx::query_scalar("SELECT space_id FROM blocks WHERE id = ?")
        .bind(&page_a)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        still.as_deref(),
        Some(space_a.as_str()),
        "the page must not have been re-homed into space B",
    );
}

/// A malformed `value_ref` used to be stored verbatim. The
/// cross-space guard tolerates a target that resolves to no space, so
/// `set_property` answered Ok and the agent believed it had linked a block
/// that does not exist. The lowercase arm pins that the strict parse did not
/// cost the case-insensitivity `normalize_ulid_arg` used to provide.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_malformed_value_ref_errors_rather_than_dangling() {
    let (tools, mat, pool, space_a, _dir) = mk_tools().await;
    let page_a = mk_page(&pool, &mat, &space_a, "PageA").await;
    let target = mk_in_space_content_block(&pool, &mat, &space_a, "target").await;
    settle(&mat).await;

    for bad in ["NOT-A-VALID-ULID", "01ARZ3NDEKTSV4RRFFQ69G5FA", ""] {
        let err = tools
            .call_tool(
                "set_property",
                json!({
                    "block_id": page_a.clone(),
                    "key": "linked_page",
                    "value_ref": bad,
                    "space_id": space_a.clone(),
                }),
                &test_ctx_agent(),
            )
            .await
            .expect_err("a malformed value_ref must not be stored");
        assert!(
            matches!(err, AppError::Ulid(_)),
            "value_ref {bad:?} must surface as AppError::Ulid, got {err:?}",
        );
    }
    // A lowercase but well-formed ref still resolves.
    tools
        .call_tool(
            "set_property",
            json!({
                "block_id": page_a.clone(),
                "key": "linked_page",
                "value_ref": target.id.as_str().to_lowercase(),
                "space_id": space_a.clone(),
            }),
            &test_ctx_agent(),
        )
        .await
        .expect("a lowercase well-formed ref must still be accepted");
    settle(&mat).await;
    let saved: Option<String> = sqlx::query_scalar(
        "SELECT value_text FROM block_properties WHERE block_id = ? AND key = 'linked_page'",
    )
    .bind(&page_a)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        saved.as_deref(),
        Some(target.id.as_str()),
        "the lowercase ref must be stored in canonical uppercase form",
    );
}

/// Agent in space A, target block in space B, tag is
/// global → reject. Verifies the helper checks the *target* block
/// (`block_id`) and not the global `tag_id`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn add_tag_cross_space_rejected() {
    let (tools, mat, pool, space_a, _dir) = mk_tools().await;
    let space_b = mk_space(&pool, " space B").await;
    let block_b = mk_in_space_content_block(&pool, &mat, &space_b, "B-block").await;
    let tag = create_block_inner(&pool, DEV, &mat, "tag".into(), "global".into(), None, None)
        .await
        .unwrap();
    settle(&mat).await;

    let err = tools
        .call_tool(
            "add_tag",
            json!({"block_id": block_b.id, "tag_id": tag.id, "space_id": space_a}),
            &test_ctx_agent(),
        )
        .await
        .expect_err("cross-space add_tag must be denied");
    assert!(
        matches!(err, AppError::Validation { .. }),
        "cross-space add_tag must surface as Validation, got {err:?}",
    );
}

/// Agent in space A, target block in space B → reject.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_block_cross_space_rejected() {
    let (tools, mat, pool, space_a, _dir) = mk_tools().await;
    let space_b = mk_space(&pool, " space B").await;
    let block_b = mk_in_space_content_block(&pool, &mat, &space_b, "B-doomed").await;
    settle(&mat).await;

    let err = tools
        .call_tool(
            "delete_block",
            json!({"block_id": block_b.id, "space_id": space_a}),
            &test_ctx_agent(),
        )
        .await
        .expect_err("cross-space delete must be denied");
    assert!(
        matches!(err, AppError::Validation { .. }),
        "cross-space delete must surface as Validation, got {err:?}",
    );
}

// ===================================================================
// View-change event emission (blocks:changed /
// block:properties-changed). Every RW tool must propagate its committed
// write to open views, not just to the mcp:activity feed. These tests
// inject a RecordingViewChangeEmitter and assert the emitted payloads.
// ===================================================================

use crate::mcp::view_notify::RecordingViewChangeEmitter;

/// `mk_tools` sibling that installs a recording view-change emitter so a
/// test can assert the `blocks:changed` / `block:properties-changed`
/// payloads each RW tool emits after it commits.
async fn mk_tools_recording() -> (
    ReadWriteTools,
    Materializer,
    SqlitePool,
    String,
    Arc<RecordingViewChangeEmitter>,
    TempDir,
) {
    let (pool, dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let emitter = Arc::new(RecordingViewChangeEmitter::new());
    let tools = ReadWriteTools::new(
        pool.clone(),
        pool.clone(),
        mat.clone(),
        DEV.to_string(),
        dir.path().to_path_buf(),
    )
    .with_view_emitter(emitter.clone());
    let space_id = mk_space(&pool, " test space").await;
    (tools, mat, pool, space_id, emitter, dir)
}

/// Create a page in `space` and return its ULID, so the blocks:changed
/// tests can assert the resolved owning-page id.
async fn mk_page(pool: &SqlitePool, mat: &Materializer, space: &str, title: &str) -> String {
    create_block_inner_with_space(
        pool,
        DEV,
        mat,
        "page".into(),
        title.into(),
        None,
        Some(1),
        &SpaceScope::Active(SpaceId::from_trusted(space)),
        // Server-generated id (test).
        None,
    )
    .await
    .unwrap()
    .id
    .into_string()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn append_block_emits_blocks_changed_for_owning_page() {
    let (tools, mat, pool, space, emitter, _dir) = mk_tools_recording().await;
    let page_id = mk_page(&pool, &mat, &space, "Page").await;
    settle(&mat).await;

    tools
        .call_tool(
            "append_block",
            json!({"parent_id": page_id.clone(), "content": "hello", "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect("append happy path");

    // The appended block's owning page is `page_id` — the same set
    // `SyncEvent::Complete` would thread for a synced equivalent.
    assert_eq!(
        emitter.blocks_changed(),
        vec![vec![page_id]],
        "append_block must emit blocks:changed with the owning page id",
    );
    // The agent's op is a page op the positional undo numbers.
    assert_eq!(emitter.local_ops_appended(), vec![true]);
    // Content-only write emits no property-changed event.
    assert!(emitter.property_changed().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn update_block_content_emits_blocks_changed_for_owning_page() {
    let (tools, mat, pool, space, emitter, _dir) = mk_tools_recording().await;
    let page_id = mk_page(&pool, &mat, &space, "Page").await;
    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "before".into(),
        Some(agaric_core::ulid::BlockId::from_trusted(&page_id)),
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    tools
        .call_tool(
            "update_block_content",
            json!({"block_id": block.id.as_str(), "content": "after", "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect("update happy path");

    assert_eq!(
        emitter.blocks_changed(),
        vec![vec![page_id]],
        "update_block_content must emit blocks:changed with the owning page id",
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_block_emits_blocks_changed_for_owning_page() {
    let (tools, mat, pool, space, emitter, _dir) = mk_tools_recording().await;
    let page_id = mk_page(&pool, &mat, &space, "Page").await;
    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "doomed".into(),
        Some(agaric_core::ulid::BlockId::from_trusted(&page_id)),
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    tools
        .call_tool(
            "delete_block",
            json!({"block_id": block.id.as_str(), "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect("delete happy path");

    // Soft-delete leaves the parent chain intact, so the owning page still
    // resolves and the page reloads to drop the block from its tree.
    assert_eq!(
        emitter.blocks_changed(),
        vec![vec![page_id]],
        "delete_block must emit blocks:changed with the owning page id",
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_page_emits_blocks_changed_for_itself() {
    let (tools, _mat, _pool, space, emitter, _dir) = mk_tools_recording().await;

    let result = tools
        .call_tool(
            "create_page",
            json!({"title": "Fresh", "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect("create_page happy path");
    let new_page_id = result["id"].as_str().unwrap().to_string();

    // A page resolves to itself (page_id = id), so blocks:changed carries the
    // new page's own id.
    assert_eq!(
        emitter.blocks_changed(),
        vec![vec![new_page_id]],
        "create_page must emit blocks:changed with the new page's own id",
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn add_tag_emits_blocks_changed_for_owning_page() {
    let (tools, mat, pool, space, emitter, _dir) = mk_tools_recording().await;
    let page_id = mk_page(&pool, &mat, &space, "Page").await;
    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "taggable".into(),
        Some(agaric_core::ulid::BlockId::from_trusted(&page_id)),
        Some(1),
    )
    .await
    .unwrap();
    let tag = create_block_inner(&pool, DEV, &mat, "tag".into(), "global".into(), None, None)
        .await
        .unwrap();
    settle(&mat).await;

    tools
        .call_tool(
            "add_tag",
            json!({"block_id": block.id.as_str(), "tag_id": tag.id.as_str(), "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect("add_tag happy path");

    assert_eq!(
        emitter.blocks_changed(),
        vec![vec![page_id]],
        "add_tag must emit blocks:changed with the tagged block's owning page id",
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_emits_blocks_changed_and_property_changed() {
    let (tools, mat, pool, space, emitter, _dir) = mk_tools_recording().await;
    let page_id = mk_page(&pool, &mat, &space, "Page").await;
    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "task".into(),
        Some(agaric_core::ulid::BlockId::from_trusted(&page_id)),
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    tools
        .call_tool(
            "set_property",
            json!({
                "block_id": block.id.as_str(),
                "key": "assignee",
                "value_text": "alice",
                "space_id": space,
            }),
            &test_ctx_agent(),
        )
        .await
        .expect("set_property happy path");

    // A property write emits BOTH the page-keyed blocks:changed AND the
    // existing block:properties-changed.
    assert_eq!(
        emitter.blocks_changed(),
        vec![vec![page_id]],
        "set_property must emit blocks:changed with the owning page id",
    );

    // Payload PARITY with the local `set_property` command: it emits
    // `property_changed_events([block_id], &[key])` →
    // `PropertyChangedEvent { block_id, changed_keys: [key] }`. The MCP write
    // must emit the byte-identical payload so the FE property-change dispatcher
    // needs no changes.
    let recorded = emitter.property_changed();
    assert_eq!(recorded.len(), 1, "exactly one property-changed emission");
    let (recorded_block_id, recorded_keys) = &recorded[0];
    assert_eq!(recorded_block_id.as_str(), block.id.as_str());
    assert_eq!(recorded_keys, &vec!["assignee".to_string()]);

    // Serialise the MCP-emitted payload and the local-command payload and
    // assert they are identical JSON — the concrete "payload-equal" evidence.
    use agaric_sync::sync_events::PropertyChangedEvent;
    let mcp_payload = serde_json::to_value(PropertyChangedEvent {
        block_id: recorded_block_id.clone(),
        changed_keys: recorded_keys.clone(),
    })
    .unwrap();
    let local_command_payload = serde_json::to_value(PropertyChangedEvent {
        block_id: block.id.as_str().to_string(),
        changed_keys: vec!["assignee".to_string()],
    })
    .unwrap();
    assert_eq!(
        mcp_payload, local_command_payload,
        "MCP set_property property-changed payload must equal the local command's",
    );
}

// -------------------------------------------------------------------
// move_page_to_space / create_tag / delete_property
// -------------------------------------------------------------------

async fn space_of(pool: &SqlitePool, block_id: &str) -> Option<String> {
    sqlx::query_scalar("SELECT space_id FROM blocks WHERE id = ?")
        .bind(block_id)
        .fetch_one(pool)
        .await
        .unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_page_to_space_moves_page_and_descendants() {
    let (tools, mat, pool, space_a, emitter, _dir) = mk_tools_recording().await;
    let space_b = mk_space(&pool, " space B").await;
    let child = mk_in_space_content_block(&pool, &mat, &space_a, "child").await;
    let page_id = child.parent_id.clone().unwrap().into_string();
    settle(&mat).await;

    let result = tools
        .call_tool(
            "move_page_to_space",
            json!({"page_id": page_id.clone(), "space_id": space_a, "target_space_id": space_b}),
            &test_ctx_agent(),
        )
        .await
        .expect("happy path");
    settle(&mat).await;

    assert_eq!(
        result,
        json!({"page_id": page_id.clone(), "space_id": space_b.clone()})
    );
    assert_eq!(
        space_of(&pool, &page_id).await.as_deref(),
        Some(space_b.as_str())
    );
    assert_eq!(
        space_of(&pool, child.id.as_str()).await.as_deref(),
        Some(space_b.as_str()),
        "the page's blocks move with it",
    );
    assert_eq!(emitter.blocks_changed(), vec![vec![page_id]]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_page_to_space_cross_space_source_rejected() {
    let (tools, mat, pool, space_a, _dir) = mk_tools().await;
    let space_b = mk_space(&pool, " space B").await;
    let page_b = mk_page(&pool, &mat, &space_b, "PageB").await;
    settle(&mat).await;

    let err = tools
        .call_tool(
            "move_page_to_space",
            json!({"page_id": page_b.clone(), "space_id": space_a.clone(), "target_space_id": space_a}),
            &test_ctx_agent(),
        )
        .await
        .expect_err("a page of another space must not move");
    assert!(matches!(err, AppError::Validation { .. }), "got {err:?}");
    assert_eq!(
        space_of(&pool, &page_b).await.as_deref(),
        Some(space_b.as_str())
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_page_to_space_non_page_rejected() {
    let (tools, mat, pool, space_a, _dir) = mk_tools().await;
    let space_b = mk_space(&pool, " space B").await;
    let block = mk_in_space_content_block(&pool, &mat, &space_a, "c").await;
    let tag = create_block_inner_with_space(
        &pool,
        DEV,
        &mat,
        "tag".into(),
        "work".into(),
        None,
        None,
        &SpaceScope::Active(SpaceId::from_trusted(&space_a)),
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;

    for id in [block.id.as_str(), tag.id.as_str()] {
        let err = tools
            .call_tool(
                "move_page_to_space",
                json!({"page_id": id, "space_id": space_a.clone(), "target_space_id": space_b.clone()}),
                &test_ctx_agent(),
            )
            .await
            .expect_err("only a page moves");
        assert!(matches!(err, AppError::Validation { .. }), "got {err:?}");
        assert_eq!(space_of(&pool, id).await.as_deref(), Some(space_a.as_str()));
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_page_to_space_target_not_a_live_space_rejected() {
    let (tools, mat, pool, space_a, _dir) = mk_tools().await;
    let page = mk_page(&pool, &mat, &space_a, "Page").await;
    let not_a_space = mk_page(&pool, &mat, &space_a, "Other").await;
    settle(&mat).await;

    let err = tools
        .call_tool(
            "move_page_to_space",
            json!({"page_id": page.clone(), "space_id": space_a.clone(), "target_space_id": not_a_space}),
            &test_ctx_agent(),
        )
        .await
        .expect_err("the target must be a live space");
    assert!(matches!(err, AppError::Validation { .. }), "got {err:?}");
    assert_eq!(
        space_of(&pool, &page).await.as_deref(),
        Some(space_a.as_str())
    );
}

/// A page whose title the target space holds stays put, and the agent
/// is told the clash in the words a rename gets.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_page_to_space_onto_a_taken_title_rejected() {
    let (tools, mat, pool, space_a, _dir) = mk_tools().await;
    let space_b = mk_space(&pool, " space B").await;
    let page = mk_page(&pool, &mat, &space_a, "Inbox").await;
    mk_page(&pool, &mat, &space_b, "Inbox").await;
    settle(&mat).await;

    let err = tools
        .call_tool(
            "move_page_to_space",
            json!({"page_id": page.clone(), "space_id": space_a.clone(), "target_space_id": space_b}),
            &test_ctx_agent(),
        )
        .await
        .expect_err("B already has an Inbox");
    assert!(
        matches!(&err, AppError::Validation { code: Some(ValidationCode::DuplicatePageTitle), message }
            if message == "a page titled 'Inbox' already exists in this space"),
        "got {err:?}"
    );
    assert_eq!(
        space_of(&pool, &page).await.as_deref(),
        Some(space_a.as_str())
    );
}

/// #5841 S0.6 — a page holding a value its target space defines another way
/// is refused until `acknowledge_property_loss` names the losses; the refusal
/// says which keys, how many values and what to pass, and passing it moves
/// the page and drops the value.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_page_to_space_refuses_a_lossy_move_until_acknowledged() {
    let (tools, mat, pool, space_a, _dir) = mk_tools().await;
    let space_b = mk_space(&pool, " space B").await;
    crate::commands::create_property_def_inner(
        &pool,
        DEV,
        &mat,
        &space_b,
        "stage".into(),
        "number".into(),
        None,
    )
    .await
    .unwrap();
    let page = mk_page(&pool, &mat, &space_a, "Page").await;
    set_property_inner(
        &pool,
        DEV,
        &mat,
        page.as_str().into(),
        "stage".into(),
        Some("draft".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;
    let ctx = test_ctx_agent();
    let call = |ack: Option<Value>| {
        let mut args = json!({
            "page_id": page.clone(),
            "space_id": space_a.clone(),
            "target_space_id": space_b.clone(),
        });
        if let Some(ack) = ack {
            args["acknowledge_property_loss"] = ack;
        }
        tools.call_tool("move_page_to_space", args, &ctx)
    };

    for ack in [None, Some(json!({"stage": 2}))] {
        let err = call(ack.clone())
            .await
            .expect_err("an unacknowledged loss is refused");
        assert_eq!(
            err.validation_code(),
            Some(ValidationCode::UnacknowledgedPropertyLoss),
            "ack {ack:?}: {err:?}"
        );
        let message = err.to_string();
        assert!(
            message.contains("stage (1)")
                && message.contains(r#""acknowledge_property_loss": {"stage":1}"#),
            "the refusal names the loss and what to pass: {message}"
        );
        assert_eq!(
            space_of(&pool, &page).await.as_deref(),
            Some(space_a.as_str())
        );
    }

    call(Some(json!({"stage": 1})))
        .await
        .expect("an acknowledged move goes through");
    settle(&mat).await;
    assert_eq!(
        space_of(&pool, &page).await.as_deref(),
        Some(space_b.as_str())
    );
    let held: Option<String> = sqlx::query_scalar(
        "SELECT value_text FROM block_properties WHERE block_id = ? AND key = 'stage'",
    )
    .bind(&page)
    .fetch_optional(&pool)
    .await
    .unwrap();
    assert_eq!(held, None, "the value the target types differently is gone");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_tag_creates_in_space_and_reuses_the_name() {
    let (tools, mat, pool, space, emitter, _dir) = mk_tools_recording().await;

    let first = tools
        .call_tool(
            "create_tag",
            json!({"name": "work", "space_id": space.clone()}),
            &test_ctx_agent(),
        )
        .await
        .expect("happy path");
    settle(&mat).await;
    let tag_id = first["id"].as_str().unwrap().to_owned();
    assert_eq!(first["block_type"], "tag");
    assert_eq!(
        space_of(&pool, &tag_id).await.as_deref(),
        Some(space.as_str())
    );

    let again = tools
        .call_tool(
            "create_tag",
            json!({"name": "work", "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect("same name");
    assert_eq!(
        again["id"],
        tag_id.as_str(),
        "the space's tag is returned, not a second one"
    );
    // A tag is on no page, so each call names the tag itself: the
    // empty set would reload every open page.
    assert_eq!(
        emitter.blocks_changed(),
        vec![vec![tag_id.clone()], vec![tag_id]],
        "create_tag must emit blocks:changed naming the tag",
    );
}

/// #6278 I4 — an agent's tag name holds no whitespace either: the call is
/// refused with the reason that suggests `-`, and nothing is created or sent.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_tag_refuses_a_name_holding_whitespace_6278() {
    let (tools, _mat, pool, space, emitter, _dir) = mk_tools_recording().await;

    let err = tools
        .call_tool(
            "create_tag",
            json!({"name": "deep work", "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect_err("a name holding whitespace is refused");

    assert_eq!(
        err.validation_code(),
        Some(agaric_core::error::ValidationCode::TagNameWhitespace),
        "got {err:?}"
    );
    assert!(err.to_string().contains("use '-' instead"), "got {err}");
    let tags: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE block_type = 'tag'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(tags, 0, "no tag was created");
    assert!(
        emitter.blocks_changed().is_empty(),
        "a refused create tells no view"
    );
}

/// The space's tag names as `list_all_tags_in_space` reads them at the moment
/// `blocks:changed` goes out: what a `#` picker refilling on that event gets.
struct TagNamesAtEmit {
    pool: SqlitePool,
    space_id: String,
    seen: std::sync::Mutex<Vec<Vec<String>>>,
}

impl ViewChangeEmitter for TagNamesAtEmit {
    fn emit_blocks_changed(&self, _changed_page_ids: Vec<String>) {
        let tags = tokio::task::block_in_place(|| {
            tokio::runtime::Handle::current().block_on(
                crate::commands::tags::list_all_tags_in_space_inner(&self.pool, &self.space_id),
            )
        })
        .expect("list the space's tags");
        self.seen
            .lock()
            .unwrap()
            .push(tags.into_iter().map(|tag| tag.name).collect());
    }

    fn emit_property_changed(&self, _block_id: String, _changed_keys: Vec<String>) {}
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_tag_signals_once_the_tag_list_holds_the_tag_6049() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let space_id = mk_space(&pool, " test space").await;
    let emitter = Arc::new(TagNamesAtEmit {
        pool: pool.clone(),
        space_id: space_id.clone(),
        seen: std::sync::Mutex::default(),
    });
    let tools = ReadWriteTools::new(
        pool.clone(),
        pool.clone(),
        mat,
        DEV.to_string(),
        std::env::temp_dir(),
    )
    .with_view_emitter(emitter.clone());

    tools
        .call_tool(
            "create_tag",
            json!({"name": "work", "space_id": space_id}),
            &test_ctx_agent(),
        )
        .await
        .expect("happy path");

    assert_eq!(
        *emitter.seen.lock().unwrap(),
        vec![vec!["work".to_owned()]],
        "a picker refilled on the signal must list the new tag",
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_property_cross_space_rejected() {
    let (tools, mat, pool, space_a, _dir) = mk_tools().await;
    let space_b = mk_space(&pool, " space B").await;
    let block = mk_in_space_content_block(&pool, &mat, &space_b, "task").await;
    set_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "assignee".into(),
        Some("alice".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;

    let err = tools
        .call_tool(
            "delete_property",
            json!({"block_id": block.id.as_str(), "key": "assignee", "space_id": space_a}),
            &test_ctx_agent(),
        )
        .await
        .expect_err("a block of another space must not lose a property");
    assert!(matches!(err, AppError::Validation { .. }), "got {err:?}");
    let kept: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM block_properties WHERE block_id = ? AND key = 'assignee'",
    )
    .bind(block.id.as_str())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(kept, 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_property_removes_the_property_and_notifies() {
    let (tools, mat, pool, space, emitter, _dir) = mk_tools_recording().await;
    let block = mk_in_space_content_block(&pool, &mat, &space, "task").await;
    let page_id = block.parent_id.clone().unwrap().into_string();
    set_property_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        "assignee".into(),
        Some("alice".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;

    let result = tools
        .call_tool(
            "delete_property",
            json!({"block_id": block.id.as_str(), "key": "assignee", "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect("happy path");

    assert_eq!(
        result,
        json!({"block_id": block.id.as_str(), "key": "assignee"})
    );
    let left: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM block_properties WHERE block_id = ? AND key = 'assignee'",
    )
    .bind(block.id.as_str())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(left, 0);
    assert_eq!(emitter.blocks_changed(), vec![vec![page_id]]);
    assert_eq!(
        emitter.property_changed(),
        vec![(block.id.as_str().to_owned(), vec!["assignee".to_owned()])],
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_property_space_key_rejected() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let page = mk_page(&pool, &mat, &space, "Page").await;
    settle(&mat).await;

    let err = tools
        .call_tool(
            "delete_property",
            json!({"block_id": page.clone(), "key": "space", "space_id": space.clone()}),
            &test_ctx_agent(),
        )
        .await
        .expect_err("the reserved `space` key must be rejected");
    assert!(matches!(err, AppError::Validation { .. }), "got {err:?}");
    settle(&mat).await;
    assert_eq!(
        space_of(&pool, &page).await.as_deref(),
        Some(space.as_str())
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_property_system_managed_key_rejected() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let block = mk_in_space_content_block(&pool, &mat, &space, "task").await;
    crate::commands::set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        block.id.as_str().into(),
        Some("DONE".into()),
    )
    .await
    .unwrap();
    settle(&mat).await;

    let err = tools
        .call_tool(
            "delete_property",
            json!({"block_id": block.id.as_str(), "key": "completed_at", "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect_err("a system-managed key must be refused");
    assert!(matches!(err, AppError::Validation { .. }), "got {err:?}");
    let kept: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM block_properties WHERE block_id = ? AND key = 'completed_at'",
    )
    .bind(block.id.as_str())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(kept, 1);
}

// -------------------------------------------------------------------
// undo — the happy path, through the op refs a write returns, is
// `rmcp_adapter::tests::rw_undo_reverts_an_append_through_its_returned_op_refs_5400`.
// -------------------------------------------------------------------

/// The ref of the op that created `block_id`.
async fn create_op_ref(pool: &SqlitePool, block_id: &str) -> Value {
    let (device_id, seq): (String, i64) = sqlx::query_as(
        "SELECT device_id, seq FROM op_log WHERE block_id = ? AND op_type = 'create_block'",
    )
    .bind(block_id)
    .fetch_one(pool)
    .await
    .unwrap();
    json!({ "device_id": device_id, "seq": seq })
}

async fn is_live(pool: &SqlitePool, block_id: &str) -> bool {
    sqlx::query_scalar::<_, Option<i64>>("SELECT deleted_at FROM blocks WHERE id = ?")
        .bind(block_id)
        .fetch_one(pool)
        .await
        .unwrap()
        .is_none()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_refuses_an_op_the_user_wrote_5400() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    // Written outside any agent scope, so its origin is `user`.
    let block = mk_in_space_content_block(&pool, &mat, &space, "mine").await;
    settle(&mat).await;
    let op_ref = create_op_ref(&pool, block.id.as_str()).await;

    let err = tools
        .call_tool(
            "undo",
            json!({ "op_refs": [op_ref], "space_id": space }),
            &test_ctx_agent(),
        )
        .await
        .expect_err("a user op must be refused");
    assert!(
        matches!(&err, AppError::Validation { message, .. } if message.contains("only its own ops")),
        "got {err:?}"
    );
    assert!(is_live(&pool, block.id.as_str()).await);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_unknown_op_ref_is_not_found_5400() {
    let (tools, _mat, _pool, space, _dir) = mk_tools().await;
    let err = tools
        .call_tool(
            "undo",
            json!({ "op_refs": [{ "device_id": DEV, "seq": 999_999 }], "space_id": space }),
            &test_ctx_agent(),
        )
        .await
        .expect_err("an unknown ref must be refused");
    assert!(matches!(err, AppError::NotFound(_)), "got {err:?}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_refuses_a_target_in_another_space_5400() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let other_space = mk_space(&pool, "other").await;
    let page = mk_page(&pool, &mat, &space, "P").await;
    settle(&mat).await;
    let appended = tools
        .call_tool(
            "append_block",
            json!({ "parent_id": page, "content": "agent text", "space_id": space }),
            &test_ctx_agent(),
        )
        .await
        .unwrap();
    let block_id = appended["id"].as_str().unwrap();
    let op_ref = create_op_ref(&pool, block_id).await;

    let err = tools
        .call_tool(
            "undo",
            json!({ "op_refs": [op_ref], "space_id": other_space }),
            &test_ctx_agent(),
        )
        .await
        .expect_err("a target in another space must be refused");
    assert!(
        matches!(&err, AppError::Validation { message, .. } if message.contains("belongs to space")),
        "got {err:?}"
    );
    assert!(is_live(&pool, block_id).await);
}

// -------------------------------------------------------------------
// capture
// -------------------------------------------------------------------

fn day(s: &str) -> chrono::NaiveDate {
    chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d").unwrap()
}

/// The live journal page for `date` in `space`, if any.
async fn day_page(pool: &SqlitePool, space: &str, date: &str) -> Option<String> {
    sqlx::query_scalar(
        "SELECT id FROM blocks WHERE block_type = 'page' AND content = ? AND space_id = ? \
         AND deleted_at IS NULL",
    )
    .bind(date)
    .bind(space)
    .fetch_optional(pool)
    .await
    .unwrap()
}

async fn op_count(pool: &SqlitePool) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM op_log")
        .fetch_one(pool)
        .await
        .unwrap()
}

/// A journal template in `space` holding one line.
async fn seed_journal_template(pool: &SqlitePool, mat: &Materializer, space: &str) {
    let template = mk_page(pool, mat, space, "Daily template").await;
    crate::commands::set_property_inner(
        pool,
        DEV,
        mat,
        agaric_core::ulid::ActiveBlockId::from(template.clone()),
        "journal-template".into(),
        Some("true".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    create_block_inner(
        pool,
        DEV,
        mat,
        "content".into(),
        "Template line".into(),
        Some(BlockId::from_trusted(&template)),
        None,
    )
    .await
    .unwrap();
}

/// A missing day is created with its template, the outline lands after the
/// template, a name creates its page in the day's space, and the call's op
/// refs, one activity entry's worth, undo all of it at once.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn capture_creates_a_missing_day_with_its_template_in_one_undo_5396() {
    use agaric_store::task_locals::{LAST_APPEND, take_appends};
    use std::cell::RefCell;

    let (tools, mat, pool, space, _dir) = mk_tools().await;
    seed_journal_template(&pool, &mat, &space).await;
    settle(&mat).await;

    let (result, op_refs) = LAST_APPEND
        .scope(RefCell::new(Vec::new()), async {
            let result = tools
                .call_tool(
                    "capture",
                    json!({
                        "content": "- thought on [[Fresh idea]]",
                        "date": "2026-03-01",
                        "space_id": space.to_lowercase(),
                    }),
                    &test_ctx_agent(),
                )
                .await
                .expect("capture into a new day");
            (result, take_appends())
        })
        .await;
    settle(&mat).await;

    let page = day_page(&pool, &space, "2026-03-01")
        .await
        .expect("the day was created");
    assert_eq!(result["page"]["id"], page.as_str());
    let fresh = result["blocks"][0]["id"].as_str().unwrap().to_owned();
    assert_eq!(
        child_contents(&pool, &page).await,
        [
            "Template line".to_owned(),
            format!("thought on [[{fresh}]]")
        ],
        "the template first, the capture after it"
    );
    let fresh_space: Option<String> =
        sqlx::query_scalar("SELECT space_id FROM blocks WHERE id = ?")
            .bind(&fresh)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(fresh_space.as_deref(), Some(space.as_str()));

    let refs: Vec<Value> = op_refs
        .iter()
        .map(|r| json!({ "device_id": r.device_id, "seq": r.seq }))
        .collect();
    tools
        .call_tool(
            "undo",
            json!({ "op_refs": refs, "space_id": space }),
            &test_ctx_agent(),
        )
        .await
        .expect("the capture's own ops undo");
    settle(&mat).await;
    assert_eq!(
        day_page(&pool, &space, "2026-03-01").await,
        None,
        "one undo removes the day"
    );
    let live: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM blocks WHERE (id = ?1 OR parent_id = ?1 OR id = ?2) \
         AND deleted_at IS NULL",
    )
    .bind(&page)
    .bind(&fresh)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        live, 0,
        "and with it the template copy, the capture and the page it created"
    );
}

/// An existing day gains the outline at its end; `today` and `yesterday`
/// resolve against the date the handler is given.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn capture_appends_at_the_end_of_an_existing_day_5396() {
    let (_tools, mat, pool, space, _dir) = mk_tools().await;
    let page = crate::commands::journal_for_date_inner(&pool, DEV, &mat, day("2026-03-01"), &space)
        .await
        .unwrap()
        .id;
    create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "first".into(),
        Some(page.clone()),
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;

    let emitter = NoopViewChangeEmitter;
    for (args, today) in [
        (
            json!({ "content": "- second\n- third", "space_id": space }),
            "2026-03-01",
        ),
        (
            json!({ "content": "fourth", "date": "yesterday", "space_id": space }),
            "2026-03-02",
        ),
    ] {
        handle_capture(&pool, &mat, DEV, &emitter, args, day(today))
            .await
            .expect("capture into the existing day");
    }
    settle(&mat).await;

    assert_eq!(
        child_contents(&pool, page.as_str()).await,
        ["first", "second", "third", "fourth"],
        "each capture lands at the end of the one day"
    );
    assert_eq!(
        day_page(&pool, &space, "2026-03-02").await,
        None,
        "`yesterday` read from 2026-03-02 is 2026-03-01, not the clock's day"
    );
}

/// A bad date, an unknown space, and an outline refused after the day would
/// have been created all write nothing, the day included.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn capture_refusals_write_nothing_5396() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    settle(&mat).await;
    let cap = 6;
    let too_many: String = (0..=cap).map(|i| format!("- line {i}\n")).collect();
    let before = op_count(&pool).await;

    let unknown_space = BlockId::new().into_string();
    for (what, args) in [
        (
            "bad date",
            json!({ "content": "x", "date": "2026-02-30", "space_id": space }),
        ),
        (
            "unknown space",
            json!({ "content": "x", "date": "2026-03-01", "space_id": unknown_space }),
        ),
        (
            "over the op cap",
            json!({ "content": too_many, "date": "2026-03-01", "space_id": space }),
        ),
    ] {
        let ctx = test_ctx_agent();
        let capture = tools.call_tool("capture", args, &ctx);
        let err = agaric_store::pagination::with_lowered_cap(cap, capture)
            .await
            .expect_err(what);
        assert!(
            matches!(err, AppError::Validation { .. }),
            "{what} must be Validation, got {err:?}"
        );
    }
    settle(&mat).await;
    assert_eq!(op_count(&pool).await, before, "no op was written");
    assert_eq!(day_page(&pool, &space, "2026-03-01").await, None);
}

// -------------------------------------------------------------------
// move_blocks / remove_tag / restore_block
// -------------------------------------------------------------------

async fn mk_child_of(pool: &SqlitePool, mat: &Materializer, parent: &str, text: &str) -> String {
    create_block_inner(
        pool,
        DEV,
        mat,
        "content".into(),
        text.into(),
        Some(BlockId::from_trusted(parent)),
        None,
    )
    .await
    .unwrap()
    .id
    .into_string()
}

async fn live_children(pool: &SqlitePool, parent: &str) -> Vec<String> {
    sqlx::query_scalar(
        "SELECT id FROM blocks WHERE parent_id = ? AND deleted_at IS NULL ORDER BY position, id",
    )
    .bind(parent)
    .fetch_all(pool)
    .await
    .unwrap()
}

async fn mk_tag_in(pool: &SqlitePool, mat: &Materializer, space: &str) -> String {
    create_block_inner_with_space(
        pool,
        DEV,
        mat,
        "tag".into(),
        "work".into(),
        None,
        None,
        &SpaceScope::Active(SpaceId::from_trusted(space)),
        None,
    )
    .await
    .unwrap()
    .id
    .into_string()
}

async fn tags_of(pool: &SqlitePool, block_id: &str) -> Vec<String> {
    sqlx::query_scalar("SELECT tag_id FROM block_tags WHERE block_id = ?")
        .bind(block_id)
        .fetch_all(pool)
        .await
        .unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_blocks_keeps_ids_and_backlinks_5399() {
    let (tools, mat, pool, space, emitter, _dir) = mk_tools_recording().await;
    let from = mk_page(&pool, &mat, &space, "From").await;
    let to = mk_page(&pool, &mat, &space, "To").await;
    let elsewhere = mk_page(&pool, &mat, &space, "Elsewhere").await;
    let x = mk_child_of(&pool, &mat, &from, "x").await;
    let x_child = mk_child_of(&pool, &mat, &x, "x child").await;
    let y = mk_child_of(&pool, &mat, &from, "y").await;
    let existing = mk_child_of(&pool, &mat, &to, "existing").await;
    let referrer = mk_child_of(&pool, &mat, &elsewhere, &format!("see (({x}))")).await;
    settle(&mat).await;

    let result = tools
        .call_tool(
            "move_blocks",
            json!({ "block_ids": [x, y], "parent_id": to, "position": 1, "space_id": space }),
            &test_ctx_agent(),
        )
        .await
        .expect("happy path");
    settle(&mat).await;

    let moved: Vec<&str> = result["moves"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["block_id"].as_str().unwrap())
        .collect();
    assert_eq!(moved, vec![x.as_str(), y.as_str()]);
    assert_eq!(
        live_children(&pool, &to).await,
        vec![x.clone(), y, existing]
    );
    assert!(live_children(&pool, &from).await.is_empty());
    assert_eq!(live_children(&pool, &x).await, vec![x_child]);
    let backlinks = crate::commands::list_backlinks_grouped_inner(
        &pool,
        BlockId::from_trusted(&x),
        None,
        None,
        None,
        None,
        &SpaceScope::Active(SpaceId::from_trusted(&space)),
        None,
    )
    .await
    .unwrap();
    let sources: Vec<&str> = backlinks
        .groups
        .iter()
        .flat_map(|g| g.blocks.iter().map(|b| b.id.as_str()))
        .collect();
    assert_eq!(sources, vec![referrer.as_str()]);
    let mut changed = emitter.blocks_changed();
    changed.iter_mut().for_each(|pages| pages.sort());
    let mut both = vec![from, to];
    both.sort();
    assert_eq!(
        changed,
        vec![both.clone()],
        "the old page and the new one reload"
    );

    let refs: Vec<Value> = sqlx::query_as::<_, (String, i64)>(
        "SELECT device_id, seq FROM op_log WHERE op_type = 'move_block'",
    )
    .fetch_all(&pool)
    .await
    .unwrap()
    .into_iter()
    .map(|(device_id, seq)| json!({ "device_id": device_id, "seq": seq }))
    .collect();
    tools
        .call_tool(
            "undo",
            json!({ "op_refs": refs, "space_id": space }),
            &test_ctx_agent(),
        )
        .await
        .expect("the agent undoes its own move");
    let mut changed = emitter.blocks_changed().pop().expect("undo emits");
    changed.sort();
    assert_eq!(changed, both, "undoing the move reloads both pages too");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_blocks_under_own_descendant_is_validation_5399() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let page = mk_page(&pool, &mat, &space, "P").await;
    let x = mk_child_of(&pool, &mat, &page, "x").await;
    let x_child = mk_child_of(&pool, &mat, &x, "x child").await;
    settle(&mat).await;

    let err = tools
        .call_tool(
            "move_blocks",
            json!({ "block_ids": [x], "parent_id": x_child, "space_id": space }),
            &test_ctx_agent(),
        )
        .await
        .expect_err("a cycle must be refused");
    assert!(matches!(err, AppError::Validation { .. }), "got {err:?}");
    assert_eq!(live_children(&pool, &page).await, vec![x.clone()]);
    assert_eq!(live_children(&pool, &x).await, vec![x_child]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_blocks_position_zero_rejected_5399() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let page = mk_page(&pool, &mat, &space, "P").await;
    let first = mk_child_of(&pool, &mat, &page, "first").await;
    let last = mk_child_of(&pool, &mat, &page, "last").await;
    settle(&mat).await;

    let err = tools
        .call_tool(
            "move_blocks",
            json!({ "block_ids": [last], "parent_id": page, "position": 0, "space_id": space }),
            &test_ctx_agent(),
        )
        .await
        .expect_err("position 0 must be refused, not clamped to the top");
    assert!(matches!(err, AppError::Validation { .. }), "got {err:?}");
    assert_eq!(live_children(&pool, &page).await, vec![first, last]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_blocks_cross_space_rejected_5399() {
    let (tools, mat, pool, space_a, _dir) = mk_tools().await;
    let space_b = mk_space(&pool, " space B").await;
    let page_a = mk_page(&pool, &mat, &space_a, "A").await;
    let page_b = mk_page(&pool, &mat, &space_b, "B").await;
    let block_a = mk_child_of(&pool, &mat, &page_a, "a").await;
    let block_b = mk_child_of(&pool, &mat, &page_b, "b").await;
    settle(&mat).await;

    for (block, parent) in [(&block_b, &page_a), (&block_a, &page_b)] {
        let err = tools
            .call_tool(
                "move_blocks",
                json!({ "block_ids": [block], "parent_id": parent, "space_id": space_a }),
                &test_ctx_agent(),
            )
            .await
            .expect_err("a block or parent of another space must be refused");
        assert!(
            matches!(&err, AppError::Validation { message, .. } if message.contains("belongs to space")),
            "got {err:?}"
        );
    }
    assert_eq!(live_children(&pool, &page_a).await, vec![block_a]);
    assert_eq!(live_children(&pool, &page_b).await, vec![block_b]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn remove_tag_removes_the_tag_5399() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let block = mk_in_space_content_block(&pool, &mat, &space, "c").await;
    let tag = mk_tag_in(&pool, &mat, &space).await;
    add_tag_inner(
        &pool,
        DEV,
        &mat,
        block.id.clone(),
        BlockId::from_trusted(&tag),
    )
    .await
    .unwrap();
    settle(&mat).await;

    let result = tools
        .call_tool(
            "remove_tag",
            json!({ "block_id": block.id.clone(), "tag_id": tag.clone(), "space_id": space }),
            &test_ctx_agent(),
        )
        .await
        .expect("happy path");
    assert_eq!(
        result,
        json!({ "block_id": block.id.as_str(), "tag_id": tag })
    );
    assert!(tags_of(&pool, block.id.as_str()).await.is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn remove_tag_cross_space_rejected_5399() {
    let (tools, mat, pool, space_a, _dir) = mk_tools().await;
    let space_b = mk_space(&pool, " space B").await;
    let block_b = mk_in_space_content_block(&pool, &mat, &space_b, "b").await;
    let tag_b = mk_tag_in(&pool, &mat, &space_b).await;
    add_tag_inner(
        &pool,
        DEV,
        &mat,
        block_b.id.clone(),
        BlockId::from_trusted(&tag_b),
    )
    .await
    .unwrap();
    settle(&mat).await;

    let err = tools
        .call_tool(
            "remove_tag",
            json!({ "block_id": block_b.id.clone(), "tag_id": tag_b.clone(), "space_id": space_a }),
            &test_ctx_agent(),
        )
        .await
        .expect_err("a block of another space must be refused");
    assert!(matches!(err, AppError::Validation { .. }), "got {err:?}");
    assert_eq!(tags_of(&pool, block_b.id.as_str()).await, vec![tag_b]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_block_restores_the_deleted_subtree_5399() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let page = mk_page(&pool, &mat, &space, "P").await;
    let x = mk_child_of(&pool, &mat, &page, "x").await;
    let x_child = mk_child_of(&pool, &mat, &x, "x child").await;
    let deleted = delete_block_inner(&pool, DEV, &mat, BlockId::from_trusted(&x))
        .await
        .unwrap();
    settle(&mat).await;
    assert!(!is_live(&pool, &x_child).await);

    let result = tools
        .call_tool(
            "restore_block",
            json!({ "block_id": x.clone(), "deleted_at": deleted.deleted_at, "space_id": space }),
            &test_ctx_agent(),
        )
        .await
        .expect("happy path");
    assert_eq!(result["restored_count"], 2);
    assert_eq!(live_children(&pool, &page).await, vec![x.clone()]);
    assert_eq!(live_children(&pool, &x).await, vec![x_child]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_block_cross_space_rejected_5399() {
    let (tools, mat, pool, space_a, _dir) = mk_tools().await;
    let space_b = mk_space(&pool, " space B").await;
    let block_b = mk_in_space_content_block(&pool, &mat, &space_b, "b").await;
    let deleted = delete_block_inner(&pool, DEV, &mat, block_b.id.clone())
        .await
        .unwrap();
    settle(&mat).await;

    let err = tools
        .call_tool(
            "restore_block",
            json!({ "block_id": block_b.id.clone(), "deleted_at": deleted.deleted_at, "space_id": space_a }),
            &test_ctx_agent(),
        )
        .await
        .expect_err("a block of another space must be refused");
    assert!(matches!(err, AppError::Validation { .. }), "got {err:?}");
    assert!(!is_live(&pool, block_b.id.as_str()).await);
}

// -------------------------------------------------------------------
// Names in place of ids, and in written content
// -------------------------------------------------------------------

async fn tag_named(pool: &SqlitePool, space: &str, name: &str) -> Vec<String> {
    sqlx::query_scalar(
        "SELECT id FROM blocks WHERE block_type = 'tag' AND content = ? AND space_id = ? \
         AND deleted_at IS NULL",
    )
    .bind(name)
    .bind(space)
    .fetch_all(pool)
    .await
    .unwrap()
}

async fn backlink_sources(pool: &SqlitePool, space: &str, target: &str) -> Vec<String> {
    crate::commands::list_backlinks_grouped_inner(
        pool,
        BlockId::from_trusted(target),
        None,
        None,
        None,
        None,
        &SpaceScope::Active(SpaceId::from_trusted(space)),
        None,
    )
    .await
    .unwrap()
    .groups
    .iter()
    .flat_map(|g| g.blocks.iter().map(|b| b.id.as_str().to_owned()))
    .collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn append_block_takes_its_parent_page_by_name_5397() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let page = mk_page(&pool, &mat, &space, "Project X").await;
    let dup_a = mk_page(&pool, &mat, &space, "Dup").await;
    // A create of `DUP` resolves to `Dup`: the tie sync or old data
    // leaves is seeded below the name check.
    let dup_b = create_block_inner(&pool, DEV, &mat, "page".into(), "DUP".into(), None, None)
        .await
        .unwrap()
        .id
        .into_string();
    crate::commands::tests::common::assign_to_space(&pool, &dup_b, &space).await;
    settle(&mat).await;

    let result = tools
        .call_tool(
            "append_block",
            json!({"parent_id": "project x", "content": "hello", "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect("a title in another case names the page");
    assert_eq!(result["parent_id"], page.as_str());
    assert!(result.get("warnings").is_none(), "no warnings, no key");

    // A tie links its lowest id, in content as in an argument.
    let holder = dup_a.as_str().min(dup_b.as_str());
    let result = tools
        .call_tool(
            "append_block",
            json!({"parent_id": page, "content": "see [[dup]]", "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect("a tie in content links the lowest id");
    assert_eq!(result["content"], format!("see [[{holder}]]"));
    assert!(result.get("warnings").is_none(), "no warnings, no key");

    let result = tools
        .call_tool(
            "append_block",
            json!({"parent_id": "dup", "content": "x", "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect("a tie names the lowest id");
    assert_eq!(result["parent_id"], holder);

    let err = tools
        .call_tool(
            "append_block",
            json!({"parent_id": "Nowhere", "content": "x", "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect_err("an unknown name must be refused");
    assert!(matches!(err, AppError::Validation { .. }), "got {err:?}");
    let other = if holder == dup_a.as_str() {
        dup_b.as_str()
    } else {
        dup_a.as_str()
    };
    assert_eq!(child_contents(&pool, holder).await, ["x"]);
    assert!(child_contents(&pool, other).await.is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn append_block_links_the_names_its_content_writes_5397() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let target = mk_page(&pool, &mat, &space, "Existing page").await;
    let inbox = mk_page(&pool, &mat, &space, "Inbox").await;
    settle(&mat).await;

    let result = tools
        .call_tool(
            "append_block",
            json!({
                "parent_id": inbox,
                "content": "see [[Existing page]] and #newtag",
                "space_id": space,
            }),
            &test_ctx_agent(),
        )
        .await
        .expect("happy path");
    settle(&mat).await;

    let tag = tag_named(&pool, &space, "newtag").await;
    assert_eq!(tag.len(), 1, "the tag is created once, in the space");
    let block = result["id"].as_str().unwrap().to_owned();
    assert_eq!(
        result["content"],
        format!("see [[{target}]] and #[{}]", tag[0]),
    );
    assert_eq!(
        backlink_sources(&pool, &space, &target).await,
        [block.as_str()]
    );
    let refs: Vec<String> =
        sqlx::query_scalar("SELECT tag_id FROM block_tag_refs WHERE source_id = ?")
            .bind(&block)
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(refs, tag, "the tag is attached as an inline ref");
}

/// A `[[Tag/x]]` an agent writes that names no page makes tag `x`
/// and its page, and links that page, as the editor and an import do; the
/// same link written again links the same page.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn append_and_update_link_a_tag_page_with_its_tag_6755() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let inbox = mk_page(&pool, &mat, &space, "Inbox").await;
    settle(&mat).await;

    let appended = tools
        .call_tool(
            "append_block",
            json!({"parent_id": inbox, "content": "see [[Tag/idea]]", "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect("append");
    let block = appended["id"].as_str().unwrap().to_owned();
    let updated = tools
        .call_tool(
            "update_block_content",
            json!({"block_id": block, "content": "about [[tag/IDEA]]", "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect("update");
    settle(&mat).await;

    assert_eq!(tag_named(&pool, &space, "idea").await.len(), 1, "one tag");
    let pages: Vec<String> = sqlx::query_scalar(
        "SELECT id FROM blocks WHERE block_type = 'page' AND content = 'Tag/idea' \
         AND space_id = ? AND deleted_at IS NULL",
    )
    .bind(&space)
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(pages.len(), 1, "one page");
    assert_eq!(appended["content"], format!("see [[{}]]", pages[0]));
    assert_eq!(updated["content"], format!("about [[{}]]", pages[0]));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn update_block_content_links_names_but_keeps_a_title_as_written_5397() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let target = mk_page(&pool, &mat, &space, "Existing page").await;
    let block = mk_child_of(&pool, &mat, &target, "draft").await;
    let ideas = mk_page(&pool, &mat, &space, "Ideas").await;
    settle(&mat).await;

    let result = tools
        .call_tool(
            "update_block_content",
            json!({"block_id": block, "content": "about [[existing PAGE]]", "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect("happy path");
    assert_eq!(result["content"], format!("about [[{target}]]"));

    let result = tools
        .call_tool(
            "update_block_content",
            json!({"block_id": ideas, "content": "Ideas #later", "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect("a page renames");
    assert_eq!(result["content"], "Ideas #later");
    assert!(tag_named(&pool, &space, "later").await.is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn tag_tools_take_a_tag_by_name_5397() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let block = mk_in_space_content_block(&pool, &mat, &space, "c").await;
    let tag = mk_tag_in(&pool, &mat, &space).await;
    settle(&mat).await;
    let block = block.id.into_string();

    tools
        .call_tool(
            "add_tag",
            json!({"block_id": block, "tag_id": "Work", "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect("add by name");
    assert_eq!(tags_of(&pool, &block).await, [tag]);

    tools
        .call_tool(
            "remove_tag",
            json!({"block_id": block, "tag_id": "work", "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect("remove by name");
    assert!(tags_of(&pool, &block).await.is_empty());

    let err = tools
        .call_tool(
            "add_tag",
            json!({"block_id": block, "tag_id": "play", "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect_err("an unknown tag name must be refused");
    assert!(matches!(err, AppError::Validation { .. }), "got {err:?}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_tools_take_pages_by_name_5397() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let other = mk_space(&pool, " other").await;
    let from = mk_page(&pool, &mat, &space, "From").await;
    let to = mk_page(&pool, &mat, &space, "To").await;
    let x = mk_child_of(&pool, &mat, &from, "x").await;
    settle(&mat).await;

    tools
        .call_tool(
            "move_blocks",
            json!({"block_ids": [x], "parent_id": "to", "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect("move under a page by name");
    assert_eq!(live_children(&pool, &to).await, [x]);

    let result = tools
        .call_tool(
            "move_page_to_space",
            json!({"page_id": "From", "space_id": space, "target_space_id": other}),
            &test_ctx_agent(),
        )
        .await
        .expect("move a page by name");
    assert_eq!(result["page_id"], from.as_str());
}

/// A ULID argument stays an id in any case, so the space check sees the block
/// the write lands under.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_lowercase_ulid_argument_is_still_the_id_5397() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let other = mk_space(&pool, " other").await;
    let page = mk_page(&pool, &mat, &space, "Here").await;
    let elsewhere = mk_page(&pool, &mat, &other, "There").await;
    settle(&mat).await;

    let result = tools
        .call_tool(
            "append_block",
            json!({"parent_id": page.to_lowercase(), "content": "x", "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect("happy path");
    assert_eq!(result["parent_id"], page.as_str());

    let err = tools
        .call_tool(
            "append_block",
            json!({"parent_id": elsewhere.to_lowercase(), "content": "x", "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect_err("a page of another space is refused");
    assert!(matches!(err, AppError::Validation { .. }), "got {err:?}");
    assert!(child_contents(&pool, &elsewhere).await.is_empty());
}

// -------------------------------------------------------------------
// One transaction per write
// -------------------------------------------------------------------

/// The write tools that address no existing block, so have no space to check.
const NO_TARGET: [&str; 3] = [TOOL_CREATE_PAGE, TOOL_CREATE_TAG, TOOL_CAPTURE];

/// Calls `name` and records the transactions it opened and the space checks it
/// ran, in order, under its name; returns its result.
async fn record_steps(
    steps: &mut std::collections::BTreeMap<&'static str, Vec<crate::db::WriteStep>>,
    tools: &ReadWriteTools,
    name: &'static str,
    args: Value,
) -> Value {
    let (result, taken) =
        crate::db::record_write_steps(Box::pin(tools.call_tool(name, args, &test_ctx_agent())))
            .await;
    steps.insert(name, taken);
    result.unwrap_or_else(|e| panic!("{name} must succeed: {e:?}"))
}

/// Every write tool `list_tools` lists opens one transaction and, unless it
/// addresses no existing block, checks its targets' space inside it; a `batch`
/// checks each op's in its one transaction.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn each_write_tool_checks_its_space_inside_its_one_transaction_5402() {
    use crate::db::WriteStep;

    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let target_space = mk_space(&pool, "target").await;
    let page = mk_page(&pool, &mat, &space, "P").await;
    let other_page = mk_page(&pool, &mat, &space, "Q").await;
    let block = mk_child_of(&pool, &mat, &page, "x").await;
    let batched = mk_child_of(&pool, &mat, &page, "z").await;
    let edited = mk_child_of(&pool, &mat, &page, "e").await;
    let tag = mk_tag_in(&pool, &mat, &space).await;
    settle(&mat).await;

    let mut steps = std::collections::BTreeMap::new();
    let appended = record_steps(
        &mut steps,
        &tools,
        "append_block",
        json!({ "parent_id": page, "content": "a", "space_id": space }),
    )
    .await;
    let calls = [
        (
            "append_markdown",
            json!({ "parent_id": page, "markdown": "- m", "space_id": space }),
        ),
        (
            "update_block_content",
            json!({ "block_id": block, "content": "y", "space_id": space }),
        ),
        (
            "set_property",
            json!({ "block_id": block, "key": "assignee", "value_text": "alice", "space_id": space }),
        ),
        (
            "delete_property",
            json!({ "block_id": block, "key": "assignee", "space_id": space }),
        ),
        (
            "add_tag",
            json!({ "block_id": block, "tag_id": tag, "space_id": space }),
        ),
        (
            "remove_tag",
            json!({ "block_id": block, "tag_id": tag, "space_id": space }),
        ),
        (
            "move_blocks",
            json!({ "block_ids": [block], "parent_id": other_page, "space_id": space }),
        ),
        (
            "set_page_aliases",
            json!({ "page_id": page, "aliases": ["alias"], "space_id": space }),
        ),
        ("create_page", json!({ "title": "New", "space_id": space })),
        ("create_tag", json!({ "name": "fresh", "space_id": space })),
        ("capture", json!({ "content": "c", "space_id": space })),
    ];
    for (name, args) in calls {
        record_steps(&mut steps, &tools, name, args).await;
    }
    let deleted = record_steps(
        &mut steps,
        &tools,
        "delete_block",
        json!({ "block_id": block, "space_id": space }),
    )
    .await;
    let op_ref = create_op_ref(&pool, appended["id"].as_str().unwrap()).await;
    let calls = [
        (
            "restore_block",
            json!({ "block_id": block, "deleted_at": deleted["deleted_at"], "space_id": space }),
        ),
        ("undo", json!({ "op_refs": [op_ref], "space_id": space })),
        (
            "move_page_to_space",
            json!({ "page_id": other_page, "space_id": space, "target_space_id": target_space }),
        ),
        (
            "batch",
            json!({
                "ops": [
                    { "op": "append_block", "parent_id": page, "content": "b" },
                    { "op": "update_block_content", "block_id": batched, "content": "z2" },
                    { "op": "set_property", "block_id": batched, "key": "assignee", "value_text": "bob" },
                    { "op": "add_tag", "block_id": batched, "tag_id": tag },
                    { "op": "delete_block", "block_id": batched },
                ],
                "space_id": space,
            }),
        ),
    ];
    for (name, args) in calls {
        record_steps(&mut steps, &tools, name, args).await;
    }
    settle(&mat).await;
    let base = read_markdown(&pool, &mat, &page, &space).await;
    record_steps(
        &mut steps,
        &tools,
        "edit_page_markdown",
        json!({
            "page_id": page,
            "markdown": with_block_moved_last(&base, &edited),
            "base": base,
            "space_id": space,
        }),
    )
    .await;
    let outside = TempDir::new().unwrap();
    record_steps(
        &mut steps,
        &tools,
        "attach_file",
        json!({
            "space_id": space,
            "block_id": page,
            "path": source_file(&outside, "a.txt", b"a"),
        }),
    )
    .await;
    record_steps(
        &mut steps,
        &tools,
        "add_meeting",
        json!({
            "space_id": space,
            "block_id": page,
            "audio_path": source_file(&outside, "a.ogg", b"OggS"),
        }),
    )
    .await;

    let reads: Vec<String> = tools_ro::list_tool_descriptions()
        .into_iter()
        .map(|tool| tool.name)
        .collect();
    let writes: Vec<String> = tools
        .list_tools()
        .into_iter()
        .map(|tool| tool.name)
        .filter(|name| !reads.contains(name))
        .collect();
    let mut untested: Vec<&String> = writes
        .iter()
        .filter(|name| !steps.contains_key(name.as_str()))
        .collect();
    untested.sort();
    assert_eq!(
        untested,
        Vec::<&String>::new(),
        "a write tool this test does not call: add a call above, and list it in NO_TARGET \
         if it addresses no existing block"
    );
    assert_eq!(
        steps.len(),
        writes.len(),
        "a call here to a tool `list_tools` does not list"
    );
    for name in NO_TARGET {
        assert!(
            writes.iter().any(|write| write == name),
            "{name} is not a write tool"
        );
    }

    let wrong: Vec<(&str, &Vec<WriteStep>)> = steps
        .iter()
        .filter(|&(name, taken)| {
            let checks_space = !NO_TARGET.contains(name);
            match taken.split_first() {
                Some((WriteStep::OpenTx, rest)) => {
                    rest.contains(&WriteStep::OpenTx)
                        || rest.contains(&WriteStep::SpaceCheck) != checks_space
                }
                _ => true,
            }
        })
        .map(|(name, taken)| (*name, taken))
        .collect();
    assert_eq!(
        wrong,
        [],
        "each write opens one transaction, and checks its targets' space inside it: wrap the \
         write in `with_space_guard`, or list a tool with no target block in NO_TARGET"
    );
}

/// `list_spaces` reads the reader pool, so it answers while every writer
/// connection is taken. The writer pool is closed here: asking it for a
/// connection then fails at once instead of waiting.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_spaces_answers_while_the_writers_are_busy_5402() {
    let dir = TempDir::new().unwrap();
    let pools = crate::db::init_pools(&dir.path().join("split.db"))
        .await
        .unwrap();
    let mat = Materializer::with_read_pool(pools.write.clone(), pools.read.clone());
    let tools = ReadWriteTools::new(
        pools.write.clone(),
        pools.read.clone(),
        mat.clone(),
        DEV.to_string(),
        dir.path().to_path_buf(),
    );
    let space = mk_space(&pools.write, "Readable").await;
    settle(&mat).await;

    pools.write.close().await;
    let spaces = tools
        .call_tool("list_spaces", json!({}), &test_ctx_agent())
        .await
        .expect("list_spaces must not ask for a writer connection");
    let ids: Vec<&str> = spaces
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["id"].as_str().unwrap())
        .collect();
    assert!(ids.contains(&space.as_str()), "got {spaces}");
}

/// A read tool on RW is RO's handler: the same call returns the same JSON on
/// both registries.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn reads_through_rw_match_ro_5379() {
    let (rw, mat, pool, space, dir) = mk_tools().await;
    let ro = crate::mcp::tools_ro::ReadOnlyTools::new(
        pool.clone(),
        pool.clone(),
        mat.clone(),
        DEV.to_string(),
        dir.path().to_path_buf(),
    );
    let page = mk_page(&pool, &mat, &space, "Haystack").await;
    mk_child_of(&pool, &mat, &page, "needle in the haystack").await;
    settle(&mat).await;

    for (tool, args) in [
        ("get_page", json!({"page_id": page, "space_id": space})),
        ("search", json!({"query": "needle", "space_id": space})),
    ] {
        let via_rw = rw
            .call_tool(tool, args.clone(), &test_ctx_agent())
            .await
            .unwrap_or_else(|e| panic!("{tool} on RW: {e:?}"));
        let via_ro = ro
            .call_tool(tool, args, &test_ctx_agent())
            .await
            .unwrap_or_else(|e| panic!("{tool} on RO: {e:?}"));
        assert_eq!(via_rw, via_ro, "{tool} differs between RW and RO");
        if tool == "search" {
            assert_eq!(
                via_rw["items"].as_array().map(Vec::len),
                Some(1),
                "got {via_rw}"
            );
        }
    }
}

/// On split pools, a block RW writes is readable through RW's read tools
/// straight after.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn rw_reads_its_own_write_5379() {
    let dir = TempDir::new().unwrap();
    let pools = crate::db::init_pools(&dir.path().join("split.db"))
        .await
        .unwrap();
    let mat = Materializer::with_read_pool(pools.write.clone(), pools.read.clone());
    let tools = ReadWriteTools::new(
        pools.write.clone(),
        pools.read.clone(),
        mat.clone(),
        DEV.to_string(),
        dir.path().to_path_buf(),
    );
    let space = mk_space(&pools.write, "Readable").await;
    let page = mk_page(&pools.write, &mat, &space, "Page").await;
    settle(&mat).await;

    let written = tools
        .call_tool(
            "append_block",
            json!({"parent_id": page, "content": "written by RW", "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect("append_block");
    let read = tools
        .call_tool(
            "get_block",
            json!({"block_id": written["id"], "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect("get_block on RW");
    assert_eq!(read["content"], "written by RW");
}

/// The one read tool that writes: a day `journal_for_date` creates on RW is
/// created on the writer pool (the reader pool refuses writes), as the agent,
/// and reaches open views as it does on RO.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn journal_for_date_on_rw_creates_the_day_as_the_agent_5379() {
    let dir = TempDir::new().unwrap();
    let pools = crate::db::init_pools(&dir.path().join("split.db"))
        .await
        .unwrap();
    let mat = Materializer::with_read_pool(pools.write.clone(), pools.read.clone());
    let emitter = Arc::new(RecordingViewChangeEmitter::new());
    let tools = ReadWriteTools::new(
        pools.write.clone(),
        pools.read.clone(),
        mat.clone(),
        DEV.to_string(),
        dir.path().to_path_buf(),
    )
    .with_view_emitter(emitter.clone());
    let space = mk_space(&pools.write, "Journal").await;
    let since = last_seq(&pools.write).await;
    let date = chrono::Local::now()
        .date_naive()
        .format("%Y-%m-%d")
        .to_string();
    let created = tools
        .call_tool(
            "journal_for_date",
            json!({"date": date, "space_id": space}),
            &test_ctx_agent(),
        )
        .await
        .expect("journal_for_date creates on the writer pool");
    let page_id = created["id"].as_str().expect("id present").to_string();
    assert_eq!(emitter.blocks_changed(), vec![vec![page_id]]);
    let origins: Vec<String> =
        sqlx::query_scalar("SELECT origin FROM op_log WHERE op_type = 'create_block' AND seq > ?")
            .bind(since)
            .fetch_all(&pools.write)
            .await
            .unwrap();
    assert_eq!(origins, vec!["agent:test-agent"]);
}

// -------------------------------------------------------------------
// batch / edit_page_markdown. That a batch is one activity entry
// and one undo is `rmcp_adapter::tests::rw_batch_is_one_activity_entry_and_one_undo_5399`.
// -------------------------------------------------------------------

/// The newest op's `seq`, so a test can read what a call wrote after it.
async fn last_seq(pool: &SqlitePool) -> i64 {
    sqlx::query_scalar("SELECT COALESCE(MAX(seq), 0) FROM op_log")
        .fetch_one(pool)
        .await
        .unwrap()
}

/// The types of the ops written after `seq`, oldest first.
async fn op_types_after(pool: &SqlitePool, seq: i64) -> Vec<String> {
    sqlx::query_scalar("SELECT op_type FROM op_log WHERE seq > ? ORDER BY seq")
        .bind(seq)
        .fetch_all(pool)
        .await
        .unwrap()
}

async fn property_count(pool: &SqlitePool, block_id: &str) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM block_properties WHERE block_id = ?")
        .bind(block_id)
        .fetch_one(pool)
        .await
        .unwrap()
}

/// `parent`'s children in `space`'s Loro engine, in order.
fn engine_children(mat: &Materializer, space: &str, parent: &str) -> Vec<String> {
    let space = SpaceId::from_trusted(space);
    let mut guard = mat
        .loro_state()
        .registry
        .for_doc(&doc_of(&space), DEV)
        .expect("the space's engine");
    guard
        .engine_mut()
        .children_ordered_block_ids(Some(parent))
        .expect("the engine's children")
}

/// Whether `space`'s Loro engine holds `block` deleted.
fn engine_deleted(mat: &Materializer, space: &str, block: &str) -> bool {
    let space = SpaceId::from_trusted(space);
    let mut guard = mat
        .loro_state()
        .registry
        .for_doc(&doc_of(&space), DEV)
        .expect("the space's engine");
    guard
        .engine_mut()
        .read_deleted(block)
        .expect("the engine holds the block")
}

/// Each tag op of a batch answers as the tool of its name does.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn batch_tag_ops_answer_the_block_and_the_tag() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let block = mk_in_space_content_block(&pool, &mat, &space, "c").await;
    let tag = mk_tag_in(&pool, &mat, &space).await;
    let op = |op: &str| json!({ "op": op, "block_id": block.id.clone(), "tag_id": tag });

    let result = tools
        .call_tool(
            "batch",
            json!({ "ops": [op("add_tag"), op("remove_tag")], "space_id": space }),
            &test_ctx_agent(),
        )
        .await
        .expect("happy path");

    let answer = json!({ "block_id": block.id.as_str(), "tag_id": tag });
    assert_eq!(result["results"], json!([answer, answer]));
}

/// Ops that wrote in the batch's transaction are rolled back with it when a
/// later op is refused: the refused op is one only running reveals, on the
/// block the op before it deleted. The engine takes each op as it runs, so it
/// is rewound too.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn batch_with_one_refused_op_writes_nothing_5399() {
    let (tools, mat, pool, space, emitter, _dir) = mk_tools_recording().await;
    let page = mk_page(&pool, &mat, &space, "P").await;
    let a = mk_child_of(&pool, &mat, &page, "A").await;
    let b = mk_child_of(&pool, &mat, &page, "B").await;
    settle(&mat).await;
    let before = op_count(&pool).await;
    let properties_before = property_count(&pool, &a).await;
    assert_eq!(
        engine_children(&mat, &space, &page),
        [a.clone(), b.clone()],
        "the engine holds the page as the batch finds it"
    );

    let err = tools
        .call_tool(
            "batch",
            json!({
                "ops": [
                    { "op": "append_block", "parent_id": page, "content": "new" },
                    { "op": "update_block_content", "block_id": a, "content": "A2" },
                    { "op": "set_property", "block_id": a, "key": "assignee", "value_text": "alice" },
                    { "op": "delete_block", "block_id": b },
                    { "op": "update_block_content", "block_id": b, "content": "B2" },
                ],
                "space_id": space,
            }),
            &test_ctx_agent(),
        )
        .await
        .expect_err("an op on a block the batch deleted is refused");
    assert!(
        matches!(&err, AppError::NotFound(message) if message.starts_with("ops[4]: ")),
        "the refusal names the op, got {err:?}"
    );
    settle(&mat).await;

    assert_eq!(op_count(&pool).await, before, "no op was written");
    assert_eq!(child_contents(&pool, &page).await, ["A", "B"]);
    assert_eq!(property_count(&pool, &a).await, properties_before);
    assert_eq!(
        engine_children(&mat, &space, &page),
        [a.clone(), b.clone()],
        "the engine kept an op the batch rolled back"
    );
    assert!(
        !engine_deleted(&mat, &space, &b),
        "B is deleted in the engine"
    );
    assert!(emitter.blocks_changed().is_empty(), "nothing to reload");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn batch_refuses_malformed_ops_5399() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let page = mk_page(&pool, &mat, &space, "P").await;
    let a = mk_child_of(&pool, &mat, &page, "A").await;
    settle(&mat).await;
    let before = op_count(&pool).await;
    let delete_a = json!({ "op": "delete_block", "block_id": a });
    let over_cap = vec![delete_a.clone(); agaric_store::pagination::MAX_BATCH_BLOCK_IDS + 1];

    for (what, ops, says) in [
        ("no ops", json!([]), "ops cannot be empty"),
        ("over the cap", json!(over_cap), "exceeds maximum"),
        ("no op name", json!([{ "block_id": a }]), "ops[0]: "),
        (
            "not a batch op",
            json!([delete_a, { "op": "create_page", "title": "x" }]),
            "ops[1]: tool `batch`: `create_page` is not a batch op",
        ),
        (
            "an argument its tool does not take",
            json!([{ "op": "delete_block", "block_id": a, "bogus": 1 }]),
            "ops[0]: tool `delete_block`",
        ),
    ] {
        let err = tools
            .call_tool(
                "batch",
                json!({ "ops": ops, "space_id": space }),
                &test_ctx_agent(),
            )
            .await
            .expect_err(what);
        assert!(
            matches!(&err, AppError::Validation { message, .. } if message.contains(says)),
            "{what}: got {err:?}"
        );
    }
    // A value_ref that is no ULID is `AppError::Ulid`, which names its op too.
    let err = tools
        .call_tool(
            "batch",
            json!({
                "ops": [
                    delete_a,
                    { "op": "set_property", "block_id": a, "key": "assignee", "value_ref": "nope" },
                ],
                "space_id": space,
            }),
            &test_ctx_agent(),
        )
        .await
        .expect_err("a value_ref that is no ULID");
    assert!(
        matches!(&err, AppError::Ulid(message) if message.starts_with("ops[1]: ")),
        "got {err:?}"
    );
    assert_eq!(op_count(&pool).await, before, "no op was written");
    assert!(is_live(&pool, &a).await);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn batch_op_on_another_space_is_refused_5399() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let other = mk_space(&pool, "other").await;
    let page = mk_page(&pool, &mat, &space, "Here").await;
    let elsewhere = mk_page(&pool, &mat, &other, "There").await;
    let a = mk_child_of(&pool, &mat, &page, "A").await;
    let x = mk_child_of(&pool, &mat, &elsewhere, "X").await;
    settle(&mat).await;
    let before = op_count(&pool).await;

    let err = tools
        .call_tool(
            "batch",
            json!({
                "ops": [
                    { "op": "update_block_content", "block_id": a, "content": "A2" },
                    { "op": "update_block_content", "block_id": x, "content": "X2" },
                ],
                "space_id": space,
            }),
            &test_ctx_agent(),
        )
        .await
        .expect_err("a block of another space is refused");
    assert!(
        matches!(&err, AppError::Validation { message, .. }
            if message.starts_with("ops[1]: ") && message.contains("belongs to space")),
        "got {err:?}"
    );
    assert_eq!(op_count(&pool).await, before, "no op was written");
    assert_eq!(child_contents(&pool, &page).await, ["A"]);
    assert_eq!(child_contents(&pool, &elsewhere).await, ["X"]);
}

/// A batch that would write more ops than one undo reverts is refused: each
/// state change writes two (the state and its stamp), so the input cap alone
/// lets this one through.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn batch_over_one_undo_is_refused_5399() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let page = mk_page(&pool, &mat, &space, "P").await;
    let a = mk_child_of(&pool, &mat, &page, "A").await;
    settle(&mat).await;
    let before = op_count(&pool).await;
    let cap = 6;
    let ops: Vec<Value> = (0..cap)
        .map(|i| {
            let state = if i % 2 == 0 { "TODO" } else { "DONE" };
            json!({ "op": "set_property", "block_id": a, "key": "todo_state", "value_text": state })
        })
        .collect();

    let ctx = test_ctx_agent();
    let batch = tools.call_tool("batch", json!({ "ops": ops, "space_id": space }), &ctx);
    let err = agaric_store::pagination::with_lowered_cap(cap, batch)
        .await
        .expect_err("more ops than one undo reverts");
    assert!(
        matches!(&err, AppError::Validation { message, .. }
            if message.starts_with("ops[") && message.contains("ops length")),
        "got {err:?}"
    );
    assert_eq!(op_count(&pool).await, before, "no op was written");
}

/// A batch reloads what it wrote once, as its tools would each: the page a
/// block left, the page it landed on, and the property set on it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn batch_notifies_the_pages_and_properties_it_wrote_5399() {
    let (tools, mat, pool, space, emitter, _dir) = mk_tools_recording().await;
    let src = mk_page(&pool, &mat, &space, "Src").await;
    let dst = mk_page(&pool, &mat, &space, "Dst").await;
    let a = mk_child_of(&pool, &mat, &src, "A").await;
    settle(&mat).await;

    tools
        .call_tool(
            "batch",
            json!({
                "ops": [
                    { "op": "set_property", "block_id": a, "key": "assignee", "value_text": "alice" },
                    { "op": "move_blocks", "block_ids": [a], "parent_id": dst },
                ],
                "space_id": space,
            }),
            &test_ctx_agent(),
        )
        .await
        .expect("a property and a move");

    let mut pages = emitter.blocks_changed();
    pages.iter_mut().for_each(|reloaded| reloaded.sort());
    let mut both = vec![src, dst];
    both.sort();
    assert_eq!(
        (pages, emitter.property_changed()),
        (vec![both], vec![(a, vec!["assignee".to_owned()])]),
    );
}

/// A delete's descendants leave the engine with the block it names, in a
/// batch as for a lone `delete_block`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn batch_delete_takes_the_descendants_out_of_the_engine_5399() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let page = mk_page(&pool, &mat, &space, "P").await;
    let parent = mk_child_of(&pool, &mat, &page, "X").await;
    let child = mk_child_of(&pool, &mat, &parent, "G").await;
    settle(&mat).await;
    assert!(
        !engine_deleted(&mat, &space, &child),
        "the engine holds G alive"
    );

    tools
        .call_tool(
            "batch",
            json!({
                "ops": [{ "op": "delete_block", "block_id": parent }],
                "space_id": space,
            }),
            &test_ctx_agent(),
        )
        .await
        .expect("delete a block with a child");
    settle(&mat).await;

    assert!(
        !is_live(&pool, &child).await,
        "the cascade deleted G in SQL"
    );
    assert!(engine_deleted(&mat, &space, &parent));
    assert!(
        engine_deleted(&mat, &space, &child),
        "G is still alive in the engine"
    );
}

/// An agent cannot be asked, so its cancel ends the series: the open occurrence
/// made from the task goes, with what is under it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancelling_a_completed_repeating_task_trashes_its_next_occurrence() {
    for tool in ["set_property", "batch"] {
        let (tools, mat, pool, space, _dir) = mk_tools().await;
        let page = mk_page(&pool, &mat, &space, "P").await;
        let task = mk_child_of(&pool, &mat, &page, "water").await;
        let set = async |key: &str, slot: &str, value: &str| {
            let mut args = json!({ "block_id": task, "key": key });
            args[slot] = json!(value);
            if tool == "batch" {
                args["op"] = json!("set_property");
                args = json!({ "ops": [args] });
            }
            args["space_id"] = json!(space);
            tools
                .call_tool(tool, args, &test_ctx_agent())
                .await
                .expect("set the property");
            settle(&mat).await;
        };
        set("due_date", "value_date", "2025-06-15").await;
        set("repeat", "value_text", "daily").await;
        set("todo_state", "value_text", "DONE").await;
        let next: String =
            sqlx::query_scalar("SELECT id FROM blocks WHERE due_date = '2025-06-16'")
                .fetch_one(&pool)
                .await
                .unwrap();
        let note = mk_child_of(&pool, &mat, &next, "a note").await;
        settle(&mat).await;
        let indexed = async || {
            sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM fts_blocks WHERE block_id = ?")
                .bind(&note)
                .fetch_one(&pool)
                .await
                .unwrap()
        };
        assert_eq!(indexed().await, 1, "sanity: the note is indexed");

        set("todo_state", "value_text", "CANCELLED").await;

        assert!(is_live(&pool, &task).await, "{tool}");
        assert!(!is_live(&pool, &next).await, "{tool}");
        assert!(!is_live(&pool, &note).await, "{tool}");
        assert_eq!(indexed().await, 0, "{tool}");
    }
}

/// The page's Markdown as the RO `get_page_markdown` hands it to an agent.
async fn read_markdown(pool: &SqlitePool, mat: &Materializer, page: &str, space: &str) -> String {
    let ro = crate::mcp::tools_ro::ReadOnlyTools::new(
        pool.clone(),
        pool.clone(),
        mat.clone(),
        DEV.to_string(),
        std::env::temp_dir(),
    );
    let read = ro
        .call_tool(
            "get_page_markdown",
            json!({ "page_id": page, "space_id": space }),
            &test_ctx_agent(),
        )
        .await
        .expect("read the page's source");
    read["markdown"].as_str().unwrap().to_owned()
}

/// `source`, plain blocks a blank line apart, with the one that ends with
/// `block`'s anchor moved to the end.
fn with_block_moved_last(source: &str, block: &str) -> String {
    let anchor = format!("^{block}");
    let mut blocks: Vec<&str> = source.trim_end_matches('\n').split("\n\n").collect();
    let at = blocks
        .iter()
        .position(|text| text.ends_with(&anchor))
        .expect("the block's text");
    let text = blocks.remove(at);
    blocks.push(text);
    blocks.join("\n\n") + "\n"
}

/// Read, move one block, write: one `MoveBlock`, and nothing else.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn edit_page_markdown_round_trip_writes_one_move_5399() {
    let (tools, mat, pool, space, emitter, _dir) = mk_tools_recording().await;
    let page = mk_page(&pool, &mat, &space, "P").await;
    let linked = mk_page(&pool, &mat, &space, "Q").await;
    // A link the source writes as a name, which the save must not rewrite.
    let a = mk_child_of(&pool, &mat, &page, &format!("A [[{linked}]]")).await;
    let b = mk_child_of(&pool, &mat, &page, "B").await;
    let c = mk_child_of(&pool, &mat, &page, "C").await;
    settle(&mat).await;
    let base = read_markdown(&pool, &mat, &page, &space).await;
    let since = last_seq(&pool).await;

    let result = tools
        .call_tool(
            "edit_page_markdown",
            json!({
                "page_id": "P",
                "markdown": with_block_moved_last(&base, &a),
                "base": base,
                "space_id": space,
            }),
            &test_ctx_agent(),
        )
        .await
        .expect("save the moved bullet");
    settle(&mat).await;

    assert_eq!(result["page_id"], page.as_str());
    assert_eq!(result["moved"], 1);
    assert_eq!(op_types_after(&pool, since).await, ["move_block"]);
    assert_eq!(live_children(&pool, &page).await, [b, c, a]);
    assert_eq!(emitter.blocks_changed(), [vec![page]]);
}

/// A base the page has moved on from is refused as Edit as Markdown
/// refuses it, so the agent reads again.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn edit_page_markdown_stale_base_is_refused_5399() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let page = mk_page(&pool, &mat, &space, "P").await;
    let a = mk_child_of(&pool, &mat, &page, "A").await;
    let b = mk_child_of(&pool, &mat, &page, "B").await;
    settle(&mat).await;
    let base = read_markdown(&pool, &mat, &page, &space).await;
    crate::commands::edit_block_inner(&pool, DEV, &mat, BlockId::from_trusted(&b), "B2".into())
        .await
        .unwrap();
    settle(&mat).await;
    let before = op_count(&pool).await;

    let err = tools
        .call_tool(
            "edit_page_markdown",
            json!({
                "page_id": page,
                "markdown": with_block_moved_last(&base, &a),
                "base": base,
                "space_id": space,
            }),
            &test_ctx_agent(),
        )
        .await
        .expect_err("a stale base is refused");
    assert_eq!(
        err.validation_code(),
        Some(agaric_core::error::ValidationCode::RequiresRefresh),
        "got {err:?}"
    );
    assert_eq!(op_count(&pool).await, before, "no op was written");
    assert_eq!(live_children(&pool, &page).await, [a, b]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn edit_page_markdown_cross_space_refused_5399() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let other = mk_space(&pool, "other").await;
    let page = mk_page(&pool, &mat, &other, "There").await;
    let a = mk_child_of(&pool, &mat, &page, "A").await;
    let b = mk_child_of(&pool, &mat, &page, "B").await;
    settle(&mat).await;
    let base = read_markdown(&pool, &mat, &page, &other).await;
    let before = op_count(&pool).await;

    let err = tools
        .call_tool(
            "edit_page_markdown",
            json!({
                "page_id": page,
                "markdown": with_block_moved_last(&base, &a),
                "base": base,
                "space_id": space,
            }),
            &test_ctx_agent(),
        )
        .await
        .expect_err("a page of another space is refused");
    assert!(
        matches!(&err, AppError::Validation { message, .. } if message.contains("belongs to space")),
        "got {err:?}"
    );
    assert_eq!(op_count(&pool).await, before, "no op was written");
    assert_eq!(live_children(&pool, &page).await, [a, b]);
}

/// A page titled `title` in `space`: bulleted `x` with the plain `y` under it,
/// the numbered `one` and `two`, the task `t` and the plain `p`. Returns the
/// page id and the blocks' ids in that order.
async fn mk_list_page(
    pool: &SqlitePool,
    mat: &Materializer,
    space: &str,
    title: &str,
) -> (String, Vec<String>) {
    let page = mk_page(pool, mat, space, title).await;
    let mut ids: Vec<String> = Vec::new();
    for (content, parent, style) in [
        ("x", None, Some("bullet")),
        ("y", Some(0), None),
        ("one", None, Some("ordered")),
        ("two", None, Some("ordered")),
        ("t", None, None),
        ("p", None, None),
    ] {
        let parent = parent.map_or(&page, |at: usize| &ids[at]);
        let block = mk_child_of(pool, mat, parent, content).await;
        if let Some(style) = style {
            set_property_inner(
                pool,
                DEV,
                mat,
                block.as_str().into(),
                "listStyle".into(),
                Some(style.into()),
                None,
                None,
                None,
                None,
                None,
            )
            .await
            .unwrap();
        }
        ids.push(block);
    }
    crate::commands::set_todo_state_inner(
        pool,
        DEV,
        mat,
        ids[4].as_str().into(),
        Some("TODO".into()),
    )
    .await
    .unwrap();
    settle(mat).await;
    (page, ids)
}

/// The page as get_page_markdown hands it to an agent to read.
async fn agent_read(tools: &ReadWriteTools, page: &str, space: &str) -> String {
    let read = tools
        .call_tool(
            "get_page_markdown",
            json!({ "page_id": page, "space_id": space }),
            &test_ctx_agent(),
        )
        .await
        .expect("read the page");
    read["markdown"].as_str().unwrap().to_owned()
}

/// `markdown` with each line's trailing ` ^ULID` removed.
fn without_anchors(markdown: &str) -> String {
    let lines: Vec<&str> = markdown
        .lines()
        .map(|line| match line.rsplit_once(" ^") {
            Some((text, id)) if BlockId::from_string(id).is_ok() => text,
            _ => line,
        })
        .collect();
    lines.join("\n") + "\n"
}

/// What get_page_markdown reads is the page's Document buffer, and sent back
/// unchanged as its own base it saves as nothing.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn edit_page_markdown_of_an_unchanged_read_writes_nothing_6190() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let (page, ids) = mk_list_page(&pool, &mat, &space, "P").await;
    let base = read_markdown(&pool, &mat, &page, &space).await;
    let [x, y, one, two, t, p] = &ids[..] else {
        panic!("six blocks");
    };
    assert_eq!(
        base,
        format!("- x ^{x}\n  + y ^{y}\n1. one ^{one}\n2. two ^{two}\n- [ ] t ^{t}\n\np ^{p}\n"),
        "the read is the Document buffer"
    );
    let before = op_count(&pool).await;

    let result = tools
        .call_tool(
            "edit_page_markdown",
            json!({ "page_id": page, "markdown": base, "base": base, "space_id": space }),
            &test_ctx_agent(),
        )
        .await
        .expect("an unchanged read saves");
    settle(&mat).await;

    assert_eq!(op_count(&pool).await, before, "no op was written: {result}");
}

/// A plain code block writes its `^ULID` on a line of its own after the
/// closing fence, which only the Document dialect reads as that block's
/// anchor: the save must split the agent's text in that dialect, or the
/// unchanged block is deleted and created again under a new id.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn edit_page_markdown_of_an_unchanged_code_block_writes_nothing_6190() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let page = mk_page(&pool, &mat, &space, "P").await;
    let code = mk_child_of(&pool, &mat, &page, "```sh\necho hi\n```").await;
    let after = mk_child_of(&pool, &mat, &page, "after").await;
    settle(&mat).await;
    let base = read_markdown(&pool, &mat, &page, &space).await;
    assert_eq!(
        base,
        format!("```sh\necho hi\n```\n^{code}\n\nafter ^{after}\n"),
        "the code block's anchor is a line of its own"
    );
    let before = op_count(&pool).await;

    let result = tools
        .call_tool(
            "edit_page_markdown",
            json!({ "page_id": page, "markdown": base, "base": base, "space_id": space }),
            &test_ctx_agent(),
        )
        .await
        .expect("an unchanged read saves");
    settle(&mat).await;

    assert_eq!(op_count(&pool).await, before, "no op was written: {result}");
}

/// An unchanged read sent back with CRLF or CR line ends, or opening with a
/// BOM, as some clients write text, saves as nothing: no block keeps its
/// ` ^ULID` as text, and the front matter still reads as the page's.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn edit_page_markdown_of_an_unchanged_crlf_or_bom_read_writes_nothing_6277() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let (page, _) = mk_list_page(&pool, &mat, &space, "P").await;
    seed_aliases(&pool, &mat, &page, &["alt"]).await;
    let base = read_markdown(&pool, &mat, &page, &space).await;
    assert!(
        base.starts_with("---\n"),
        "the read opens with front matter: {base}"
    );

    for markdown in [
        base.replace('\n', "\r\n"),
        base.replace('\n', "\r"),
        format!("\u{feff}{base}"),
    ] {
        let before = op_count(&pool).await;
        let result = tools
            .call_tool(
                "edit_page_markdown",
                json!({ "page_id": page, "markdown": markdown, "base": base, "space_id": space }),
                &test_ctx_agent(),
            )
            .await
            .expect("an unchanged read saves");
        settle(&mat).await;
        assert_eq!(
            op_count(&pool).await,
            before,
            "no op was written for {markdown:?}: {result}"
        );
    }
    assert_eq!(
        aliases_of(&pool, &page).await,
        ["alt"],
        "the aliases are kept"
    );
}

/// What an agent reads, appended under another page as it is, lands as the
/// same blocks with the same list kinds, under new ids, and nothing else: the
/// title is a field of the read, not a line of it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn get_page_markdown_appended_reads_back_as_the_blocks_read_6190() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let (page, _) = mk_list_page(&pool, &mat, &space, "P").await;
    let copy = mk_page(&pool, &mat, &space, "Copy").await;
    settle(&mat).await;
    let read = agent_read(&tools, &page, &space).await;

    tools
        .call_tool(
            "append_markdown",
            json!({ "parent_id": copy, "markdown": read, "space_id": space }),
            &test_ctx_agent(),
        )
        .await
        .expect("append what was read");
    settle(&mat).await;
    let again = agent_read(&tools, &copy, &space).await;

    assert_eq!(
        without_anchors(&again),
        without_anchors(&read),
        "read: {read}\nread again: {again}"
    );
    assert_eq!(
        without_anchors(&read),
        "- x\n  + y\n1. one\n2. two\n- [ ] t\n\np\n",
        "each list kind is read as its own"
    );
}

/// A ref to a block of the read page is read as `[[#^ULID]]`, and appended
/// under another page it is still the ref to that block.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_appended_read_keeps_a_ref_to_a_block_of_its_page() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let page = mk_page(&pool, &mat, &space, "P").await;
    let target = mk_child_of(&pool, &mat, &page, "target").await;
    mk_child_of(&pool, &mat, &page, &format!("see (({target}))")).await;
    let copy = mk_page(&pool, &mat, &space, "Copy").await;
    settle(&mat).await;
    let read = agent_read(&tools, &page, &space).await;
    assert!(read.contains(&format!("see [[#^{target}]]")), "{read}");

    tools
        .call_tool(
            "append_markdown",
            json!({ "parent_id": copy, "markdown": read, "space_id": space }),
            &test_ctx_agent(),
        )
        .await
        .expect("append what was read");
    settle(&mat).await;

    let stored: Vec<String> = sqlx::query_scalar(
        "SELECT content FROM blocks WHERE parent_id = ? AND deleted_at IS NULL ORDER BY position",
    )
    .bind(&copy)
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(stored, ["target".to_owned(), format!("see (({target}))")]);
}

/// A ref to a heading unique on the read page is read as `[[Title#Heading]]`,
/// and appended under another page it is still the ref to that heading.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_appended_read_keeps_a_ref_to_a_heading_of_its_page() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let page = mk_page(&pool, &mat, &space, "P").await;
    let target = mk_child_of(&pool, &mat, &page, "## Target").await;
    mk_child_of(&pool, &mat, &page, &format!("see (({target}))")).await;
    let copy = mk_page(&pool, &mat, &space, "Copy").await;
    settle(&mat).await;
    let read = agent_read(&tools, &page, &space).await;
    assert!(read.contains("see [[P#Target]]"), "{read}");

    tools
        .call_tool(
            "append_markdown",
            json!({ "parent_id": copy, "markdown": read, "space_id": space }),
            &test_ctx_agent(),
        )
        .await
        .expect("append what was read");
    settle(&mat).await;

    let stored: Vec<String> = sqlx::query_scalar(
        "SELECT content FROM blocks WHERE parent_id = ? AND deleted_at IS NULL ORDER BY position",
    )
    .bind(&copy)
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        stored,
        ["## Target".to_owned(), format!("see (({target}))")]
    );
}

// -------------------------------------------------------------------
// set_page_aliases
// -------------------------------------------------------------------

async fn aliases_of(pool: &SqlitePool, page: &str) -> Vec<String> {
    crate::commands::get_page_aliases_inner(pool, page)
        .await
        .unwrap()
}

/// Seed `page`'s aliases as the user would, outside any agent scope.
async fn seed_aliases(pool: &SqlitePool, mat: &Materializer, page: &str, aliases: &[&str]) {
    let aliases = aliases.iter().map(|a| (*a).to_owned()).collect();
    crate::commands::set_page_aliases_inner(pool, DEV, mat, page, aliases)
        .await
        .unwrap();
    settle(mat).await;
}

/// The call replaces the list, and its op refs, the ones its one activity
/// entry carries, revert as the feed's Undo does to the list before it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_page_aliases_replaces_the_list_and_one_undo_restores_it_5378() {
    use agaric_store::task_locals::{LAST_APPEND, take_appends};
    use std::cell::RefCell;

    let (tools, mat, pool, space, emitter, _dir) = mk_tools_recording().await;
    let page = mk_page(&pool, &mat, &space, "Home").await;
    seed_aliases(&pool, &mat, &page, &["old", "keep"]).await;

    let (result, op_refs) = LAST_APPEND
        .scope(RefCell::new(Vec::new()), async {
            let result = tools
                .call_tool(
                    "set_page_aliases",
                    json!({ "page_id": page, "aliases": ["keep", " new "], "space_id": space }),
                    &test_ctx_agent(),
                )
                .await
                .expect("happy path");
            (result, take_appends())
        })
        .await;
    settle(&mat).await;

    assert_eq!(
        result,
        json!({ "page_id": page, "aliases": ["keep", "new"] })
    );
    assert_eq!(aliases_of(&pool, &page).await, ["keep", "new"]);
    assert_eq!(emitter.blocks_changed(), vec![vec![page.clone()]]);

    // The activity feed's Undo: `revert_ops` on the entry's refs, as the user.
    crate::commands::revert_ops_inner(&pool, DEV, &mat, op_refs)
        .await
        .expect("the call's ops revert");
    settle(&mat).await;
    assert_eq!(aliases_of(&pool, &page).await, ["keep", "old"]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_page_aliases_unknown_page_is_not_found_5378() {
    let (tools, _mat, pool, space, _dir) = mk_tools().await;
    let missing = BlockId::new().into_string();
    let before = op_count(&pool).await;

    let err = tools
        .call_tool(
            "set_page_aliases",
            json!({ "page_id": missing, "aliases": ["a"], "space_id": space }),
            &test_ctx_agent(),
        )
        .await
        .expect_err("no such page");
    assert!(matches!(err, AppError::NotFound(_)), "got {err:?}");
    assert_eq!(op_count(&pool).await, before, "no op was written");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_page_aliases_non_page_is_not_found_5378() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let block = mk_in_space_content_block(&pool, &mat, &space, "c").await;
    settle(&mat).await;
    let before = op_count(&pool).await;

    let err = tools
        .call_tool(
            "set_page_aliases",
            json!({ "page_id": block.id.as_str(), "aliases": ["a"], "space_id": space }),
            &test_ctx_agent(),
        )
        .await
        .expect_err("only a page has aliases");
    assert!(matches!(err, AppError::NotFound(_)), "got {err:?}");
    assert_eq!(op_count(&pool).await, before, "no op was written");
    assert!(aliases_of(&pool, block.id.as_str()).await.is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_page_aliases_cross_space_rejected_5378() {
    let (tools, mat, pool, space_a, _dir) = mk_tools().await;
    let space_b = mk_space(&pool, " space B").await;
    let page_b = mk_page(&pool, &mat, &space_b, "PageB").await;
    seed_aliases(&pool, &mat, &page_b, &["b1"]).await;

    let err = tools
        .call_tool(
            "set_page_aliases",
            json!({ "page_id": page_b, "aliases": ["a"], "space_id": space_a }),
            &test_ctx_agent(),
        )
        .await
        .expect_err("a page of another space is refused");
    assert!(
        matches!(&err, AppError::Validation { message, .. } if message.contains("belongs to space")),
        "got {err:?}"
    );
    assert_eq!(aliases_of(&pool, &page_b).await, ["b1"]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_page_aliases_alias_held_by_another_page_rejected_5378() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let page = mk_page(&pool, &mat, &space, "Mine").await;
    let other = mk_page(&pool, &mat, &space, "Theirs").await;
    seed_aliases(&pool, &mat, &page, &["mine"]).await;
    seed_aliases(&pool, &mat, &other, &["taken"]).await;
    let before = op_count(&pool).await;

    let err = tools
        .call_tool(
            "set_page_aliases",
            json!({ "page_id": page, "aliases": ["fresh", "taken"], "space_id": space }),
            &test_ctx_agent(),
        )
        .await
        .expect_err("another page holds `taken`");
    assert_eq!(
        err.validation_code(),
        Some(agaric_core::error::ValidationCode::DuplicatePageAlias),
        "got {err:?}"
    );
    assert_eq!(op_count(&pool).await, before, "nothing was written");
    assert_eq!(aliases_of(&pool, &page).await, ["mine"]);
    assert_eq!(aliases_of(&pool, &other).await, ["taken"]);
}

// -------------------------------------------------------------------
// attach_file
// -------------------------------------------------------------------

/// `bytes` as the file `name` in `dir`, outside the vault, and its absolute
/// path.
fn source_file(dir: &TempDir, name: &str, bytes: &[u8]) -> String {
    let path = dir.path().join(name);
    std::fs::write(&path, bytes).unwrap();
    path.to_str().unwrap().to_owned()
}

/// The files in the vault's `attachments/` directory.
fn stored_files(vault: &TempDir) -> Vec<PathBuf> {
    match std::fs::read_dir(vault.path().join("attachments")) {
        Ok(entries) => entries.map(|entry| entry.unwrap().path()).collect(),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Vec::new(),
        Err(err) => panic!("reading the attachments directory: {err}"),
    }
}

async fn attachment_count(pool: &SqlitePool, block_id: &str) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM attachments WHERE block_id = ?")
        .bind(block_id)
        .fetch_one(pool)
        .await
        .unwrap()
}

/// `attach_file` of `args` refused as a Validation naming `problem`, with
/// nothing stored for its block.
async fn assert_attach_refused(
    tools: &ReadWriteTools,
    pool: &SqlitePool,
    vault: &TempDir,
    args: Value,
    problem: &str,
) {
    let block = args["block_id"].as_str().unwrap().to_owned();
    let err = tools
        .call_tool("attach_file", args.clone(), &test_ctx_agent())
        .await
        .expect_err("the file must be refused");
    assert!(
        matches!(&err, AppError::Validation { message, .. } if message.contains(problem)),
        "{args} must be refused naming `{problem}`, got {err:?}"
    );
    assert_eq!(
        stored_files(vault),
        Vec::<PathBuf>::new(),
        "a refused attach stores no bytes"
    );
    assert_eq!(
        attachment_count(pool, &block).await,
        0,
        "a refused attach adds no row"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn attach_file_copies_the_file_onto_the_block_5410() {
    let (tools, mat, pool, space, emitter, vault) = mk_tools_recording().await;
    let page = mk_page(&pool, &mat, &space, "Recordings").await;
    let block = mk_child_of(&pool, &mat, &page, "standup").await;
    settle(&mat).await;
    let outside = TempDir::new().unwrap();
    let bytes = b"OggS not really opus";
    let path = source_file(&outside, "standup.ogg", bytes);

    let row = tools
        .call_tool(
            "attach_file",
            json!({ "space_id": space, "block_id": block, "path": path }),
            &test_ctx_agent(),
        )
        .await
        .expect("a regular file under the cap is attached");

    assert_eq!(row["block_id"], block, "attached to the block named");
    assert_eq!(
        row["filename"], "standup.ogg",
        "the filename defaults to the path's"
    );
    assert_eq!(row["mime_type"], "audio/ogg", "the type is the extension's");
    assert_eq!(row["size_bytes"], bytes.len(), "the size is the file's");
    let stored = PathBuf::from(row["path"].as_str().expect("the row has its path"));
    assert!(
        stored.starts_with(vault.path()),
        "the copy is in the vault: {}",
        stored.display()
    );
    assert_eq!(
        std::fs::read(&stored).unwrap(),
        bytes,
        "the bytes stored are the file's"
    );
    assert_eq!(
        std::fs::read(&path).unwrap(),
        bytes,
        "the original is untouched"
    );
    let rows = crate::commands::list_attachments_inner(&pool, BlockId::from_trusted(&block))
        .await
        .unwrap();
    assert_eq!(rows.len(), 1, "the block has one attachment");
    assert_eq!(
        rows[0].id.as_str(),
        row["id"].as_str().unwrap(),
        "the row returned is the row stored"
    );
    assert_eq!(
        emitter.blocks_changed(),
        vec![vec![page]],
        "the block's page reloads"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn attach_file_takes_a_transcript_as_markdown_5410() {
    let (tools, mat, pool, space, _vault) = mk_tools().await;
    let block = mk_in_space_content_block(&pool, &mat, &space, "standup")
        .await
        .id
        .into_string();
    settle(&mat).await;
    let outside = TempDir::new().unwrap();
    let transcript = source_file(&outside, "standup.transcript.md", b"[00:01] hi\n");
    let summary = source_file(&outside, "notes.txt", b"We agreed.\n");

    let row = tools
        .call_tool(
            "attach_file",
            json!({ "space_id": space, "block_id": block, "path": transcript }),
            &test_ctx_agent(),
        )
        .await
        .expect("a transcript is attached");
    assert_eq!(row["filename"], "standup.transcript.md");
    assert_eq!(row["mime_type"], "text/markdown", "`.md` is Markdown");

    let row = tools
        .call_tool(
            "attach_file",
            json!({
                "space_id": space,
                "block_id": block,
                "path": summary,
                "filename": "standup.summary.md",
            }),
            &test_ctx_agent(),
        )
        .await
        .expect("a summary is attached under the name given");
    assert_eq!(row["filename"], "standup.summary.md", "`filename` is kept");
    assert_eq!(
        row["mime_type"], "text/markdown",
        "the type is the stored name's"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn attach_file_over_the_cap_is_refused_before_it_is_read_5410() {
    let (tools, mat, pool, space, vault) = mk_tools().await;
    let block = mk_in_space_content_block(&pool, &mat, &space, "long")
        .await
        .id
        .into_string();
    settle(&mat).await;
    let outside = TempDir::new().unwrap();
    let path = outside.path().join("long.ogg");
    // Sparse: the length is set and no byte is written.
    std::fs::File::create(&path)
        .unwrap()
        .set_len(crate::commands::MAX_ATTACHMENT_SIZE.unsigned_abs() + 1)
        .unwrap();

    // Only the size on disk, read before the bytes, says this.
    assert_attach_refused(
        &tools,
        &pool,
        &vault,
        json!({ "space_id": space, "block_id": block, "path": path }),
        "over the 50 MB attachment cap",
    )
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn attach_file_of_an_unknown_type_is_refused_5410() {
    let (tools, mat, pool, space, vault) = mk_tools().await;
    let block = mk_in_space_content_block(&pool, &mat, &space, "files")
        .await
        .id
        .into_string();
    settle(&mat).await;
    let outside = TempDir::new().unwrap();
    for (name, problem) in [
        ("setup.exe", "'exe'"),
        ("clip.mp4", "'mp4'"),
        ("README", "no extension"),
    ] {
        let path = source_file(&outside, name, b"bytes");
        assert_attach_refused(
            &tools,
            &pool,
            &vault,
            json!({ "space_id": space, "block_id": block, "path": path }),
            problem,
        )
        .await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn attach_file_refuses_a_directory_a_missing_file_and_a_relative_path_5410() {
    let (tools, mat, pool, space, vault) = mk_tools().await;
    let block = mk_in_space_content_block(&pool, &mat, &space, "files")
        .await
        .id
        .into_string();
    settle(&mat).await;
    let outside = TempDir::new().unwrap();
    let folder = outside.path().join("folder.ogg");
    std::fs::create_dir(&folder).unwrap();
    for (path, problem) in [
        (folder, "is a directory"),
        (outside.path().join("gone.ogg"), "does not exist"),
        (PathBuf::from("standup.ogg"), "is not an absolute path"),
    ] {
        assert_attach_refused(
            &tools,
            &pool,
            &vault,
            json!({ "space_id": space, "block_id": block, "path": path }),
            problem,
        )
        .await;
    }
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn attach_file_refuses_a_symlink_and_a_socket_5410() {
    let (tools, mat, pool, space, vault) = mk_tools().await;
    let block = mk_in_space_content_block(&pool, &mat, &space, "files")
        .await
        .id
        .into_string();
    settle(&mat).await;
    let outside = TempDir::new().unwrap();
    let real = source_file(&outside, "real.ogg", b"OggS");
    let link = outside.path().join("link.ogg");
    std::os::unix::fs::symlink(&real, &link).unwrap();
    let socket = outside.path().join("socket.ogg");
    let _listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();

    for (path, problem) in [
        (link, "is a symbolic link"),
        (socket, "is not a regular file"),
    ] {
        assert_attach_refused(
            &tools,
            &pool,
            &vault,
            json!({ "space_id": space, "block_id": block, "path": path }),
            problem,
        )
        .await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn attach_file_twice_with_the_same_bytes_shares_one_blob_5410() {
    let (tools, mat, pool, space, _vault) = mk_tools().await;
    let block = mk_in_space_content_block(&pool, &mat, &space, "takes")
        .await
        .id
        .into_string();
    settle(&mat).await;
    let outside = TempDir::new().unwrap();
    let bytes = b"the same take";
    let mut rows = Vec::new();
    for name in ["take-1.ogg", "take-2.ogg"] {
        let path = source_file(&outside, name, bytes);
        rows.push(
            tools
                .call_tool(
                    "attach_file",
                    json!({ "space_id": space, "block_id": block, "path": path }),
                    &test_ctx_agent(),
                )
                .await
                .expect("each copy is attached"),
        );
    }

    assert_ne!(rows[0]["id"], rows[1]["id"], "two attachments");
    assert_eq!(rows[0]["path"], rows[1]["path"], "both name one file");
    let hash = blake3::hash(bytes).to_hex().to_string();
    let blobs: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM attachment_blobs WHERE content_hash = ?")
            .bind(&hash)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(blobs, 1, "identical bytes are one blob");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn attach_file_is_the_agents_op_and_undo_takes_it_back_5410() {
    use agaric_store::task_locals::{LAST_APPEND, take_appends};
    use std::cell::RefCell;

    let (tools, mat, pool, space, _vault) = mk_tools().await;
    let block = mk_in_space_content_block(&pool, &mat, &space, "oops")
        .await
        .id
        .into_string();
    settle(&mat).await;
    let outside = TempDir::new().unwrap();
    let path = source_file(&outside, "oops.mp3", b"ID3 not really mp3");

    let refs = LAST_APPEND
        .scope(RefCell::new(Vec::new()), async {
            tools
                .call_tool(
                    "attach_file",
                    json!({ "space_id": space, "block_id": block, "path": path }),
                    &test_ctx_agent(),
                )
                .await
                .expect("attached");
            take_appends()
        })
        .await;
    assert_eq!(refs.len(), 1, "one op: {refs:?}");
    let (op_type, origin): (String, String) =
        sqlx::query_as("SELECT op_type, origin FROM op_log WHERE device_id = ? AND seq = ?")
            .bind(&refs[0].device_id)
            .bind(refs[0].seq)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(op_type, "add_attachment");
    assert_eq!(origin, "agent:test-agent", "the op is the agent's");
    assert_eq!(attachment_count(&pool, &block).await, 1);

    tools
        .call_tool(
            "undo",
            json!({ "op_refs": refs, "space_id": space }),
            &test_ctx_agent(),
        )
        .await
        .expect("the agent undoes its own attach");
    assert_eq!(
        attachment_count(&pool, &block).await,
        0,
        "undo removes the attachment"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn attach_file_to_a_block_of_another_space_is_refused_and_stores_nothing_5410() {
    let (tools, mat, pool, space, vault) = mk_tools().await;
    let other = mk_space(&pool, "other").await;
    let page = mk_page(&pool, &mat, &other, "Theirs").await;
    let block = mk_child_of(&pool, &mat, &page, "theirs").await;
    settle(&mat).await;
    let outside = TempDir::new().unwrap();
    let path = source_file(&outside, "mine.ogg", b"OggS");

    assert_attach_refused(
        &tools,
        &pool,
        &vault,
        json!({ "space_id": space, "block_id": block, "path": path }),
        "belongs to space",
    )
    .await;
}

#[test]
fn attach_file_reads_the_type_of_a_name_with_stray_spaces_5410() {
    assert_eq!(
        super::attachment_mime_type(" call.ogg ").expect("a padded name keeps its type"),
        "audio/ogg"
    );
}

// ── add_meeting ──────────────────────────────────────

/// The live children of `parent`, in order, as their contents.
async fn child_texts(pool: &SqlitePool, parent: &str) -> Vec<String> {
    sqlx::query_scalar(
        "SELECT COALESCE(content, '') FROM blocks \
         WHERE parent_id = ? AND deleted_at IS NULL ORDER BY position, id",
    )
    .bind(parent)
    .fetch_all(pool)
    .await
    .unwrap()
}

/// The (filename, type) of each attachment on `block`, by name.
async fn attached(pool: &SqlitePool, block: &str) -> Vec<(String, String)> {
    sqlx::query_as(
        "SELECT filename, mime_type FROM attachments WHERE block_id = ? ORDER BY filename",
    )
    .bind(block)
    .fetch_all(pool)
    .await
    .unwrap()
}

/// The title of the page holding `block`, a journal day for a meeting's link.
async fn journal_day_of(pool: &SqlitePool, block: &str) -> String {
    sqlx::query_scalar(
        "SELECT COALESCE(p.content, '') FROM blocks b JOIN blocks p ON p.id = b.parent_id \
         WHERE b.id = ?",
    )
    .bind(block)
    .fetch_one(pool)
    .await
    .unwrap()
}

async fn live_pages_titled(pool: &SqlitePool, space: &str, title: &str) -> i64 {
    sqlx::query_scalar(
        "SELECT COUNT(*) FROM blocks WHERE block_type = 'page' AND content = ? \
         AND space_id = ? AND deleted_at IS NULL",
    )
    .bind(title)
    .bind(space)
    .fetch_one(pool)
    .await
    .unwrap()
}

/// A template page of `space` holding `contents`.
async fn mk_template(
    pool: &SqlitePool,
    mat: &Materializer,
    space: &str,
    title: &str,
    contents: &[&str],
) -> String {
    let page = mk_page(pool, mat, space, title).await;
    crate::commands::set_property_inner(
        pool,
        DEV,
        mat,
        agaric_core::ulid::ActiveBlockId::from(page.clone()),
        "template".into(),
        Some("true".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    for content in contents {
        mk_child_of(pool, mat, &page, content).await;
    }
    page
}

async fn add_meeting(tools: &ReadWriteTools, args: Value) -> Result<Value, AppError> {
    tools
        .call_tool("add_meeting", args, &test_ctx_agent())
        .await
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn add_meeting_makes_the_page_links_the_day_and_attaches_the_files_5364() {
    use agaric_store::task_locals::{LAST_APPEND, take_appends};
    use std::cell::RefCell;

    let (tools, mat, pool, space, emitter, vault) = mk_tools_recording().await;
    let template = mk_template(&pool, &mat, &space, "Meeting notes", &["<% recording %>"]).await;
    settle(&mat).await;
    let outside = TempDir::new().unwrap();
    let audio = source_file(&outside, "standup.ogg", b"OggS audio");
    let transcript = source_file(&outside, "standup.txt", b"[00:00:04] **Alice:** Hi.");

    let (result, refs) = LAST_APPEND
        .scope(RefCell::new(Vec::new()), async {
            let result = add_meeting(
                &tools,
                json!({
                    "space_id": space,
                    "title": "Standup",
                    "date": "2031-03-14",
                    "template": "Meeting notes",
                    "audio_path": audio,
                    "transcript_path": transcript,
                    "summary_markdown": "Shipped it.",
                }),
            )
            .await
            .expect("a meeting is made");
            (result, take_appends())
        })
        .await;

    let page = result["page_id"].as_str().unwrap().to_owned();
    let recording = result["recording_block_id"].as_str().unwrap().to_owned();
    assert_eq!(
        live_pages_titled(&pool, &space, "Standup 2031-03-14").await,
        1
    );
    assert_eq!(
        child_texts(&pool, &page).await,
        vec!["Shipped it.".to_owned(), String::new()],
        "the summary above the template's recording block"
    );
    assert_eq!(
        attached(&pool, &recording).await,
        vec![
            ("standup.ogg".to_owned(), "audio/ogg".to_owned()),
            (
                "standup.transcript.md".to_owned(),
                "text/markdown".to_owned()
            ),
        ]
    );
    let rows = result["attachments"].as_array().unwrap();
    assert_eq!(rows.len(), 2);
    for row in rows {
        let stored = PathBuf::from(row["path"].as_str().unwrap());
        assert!(stored.starts_with(vault.path()), "{}", stored.display());
    }
    let link = result["link_block_id"].as_str().unwrap();
    let day: String = sqlx::query_scalar("SELECT parent_id FROM blocks WHERE id = ?")
        .bind(link)
        .fetch_one(&pool)
        .await
        .unwrap();
    let day_title: String = sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
        .bind(&day)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(day_title, "2031-03-14", "the meeting's day links it");
    assert_eq!(
        child_texts(&pool, &day).await.last().cloned(),
        Some(format!("[[{page}]]")),
        "the day's journal ends with the link"
    );
    let changed: Vec<String> = emitter.blocks_changed().concat();
    assert!(
        changed.contains(&page) && changed.contains(&day),
        "the meeting and the day reload: {changed:?}"
    );
    let origins: Vec<String> =
        sqlx::query_scalar("SELECT DISTINCT origin FROM op_log WHERE origin LIKE 'agent:%'")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(origins, vec!["agent:test-agent".to_owned()]);

    tools
        .call_tool(
            "undo",
            json!({ "op_refs": refs, "space_id": space }),
            &test_ctx_agent(),
        )
        .await
        .expect("one undo takes the meeting back");
    assert_eq!(
        live_pages_titled(&pool, &space, "Standup 2031-03-14").await,
        0
    );
    assert_eq!(attached(&pool, &recording).await, vec![]);
    let _ = template;
}

/// `date` or `template` alone, not only `title`, makes a new meeting, so each
/// is refused with `page` or `block_id` too.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn add_meeting_refuses_a_date_or_a_template_alone_with_a_target_5364() {
    let (tools, mat, pool, space, _vault) = mk_tools().await;
    let page = mk_page(&pool, &mat, &space, "Old").await;
    settle(&mat).await;

    for extra in [json!({ "date": "2031-03-14" }), json!({ "template": "T" })] {
        for target in ["page", "block_id"] {
            let mut args = json!({ "space_id": space, target: page });
            args.as_object_mut()
                .unwrap()
                .extend(extra.as_object().unwrap().clone());
            let err = add_meeting(&tools, args).await.unwrap_err();
            assert!(
                matches!(&err, AppError::Validation { .. })
                    && err
                        .to_string()
                        .contains("`title`, `date` and `template` make a new meeting"),
                "{target} with {extra}: got {err:?}"
            );
        }
    }
}
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn add_meeting_refuses_both_summaries_and_both_targets_5364() {
    let (tools, mat, pool, space, _vault) = mk_tools().await;
    let page = mk_page(&pool, &mat, &space, "Old").await;
    settle(&mat).await;
    let outside = TempDir::new().unwrap();
    let summary = source_file(&outside, "s.md", b"S");

    for (args, names) in [
        (
            json!({ "space_id": space, "summary_markdown": "S", "summary_path": summary }),
            "`summary_markdown` or `summary_path`",
        ),
        (
            json!({ "space_id": space, "page": page, "block_id": page }),
            "`page` or `block_id`",
        ),
        (
            json!({ "space_id": space, "page": page, "title": "T" }),
            "`title`, `date` and `template` make a new meeting",
        ),
    ] {
        let err = add_meeting(&tools, args).await.unwrap_err();
        assert!(
            matches!(&err, AppError::Validation { .. }) && err.to_string().contains(names),
            "{names}: got {err:?}"
        );
    }
    assert_eq!(
        live_pages_titled(
            &pool,
            &space,
            &format!("Meeting {}", chrono::Local::now().date_naive())
        )
        .await,
        0,
        "nothing was made"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn add_meeting_refuses_an_unknown_template_and_a_page_that_is_not_one_5364() {
    let (tools, mat, pool, space, _vault) = mk_tools().await;
    mk_page(&pool, &mat, &space, "Plain page").await;
    settle(&mat).await;

    for template in ["No such page", "Plain page"] {
        let err = add_meeting(
            &tools,
            json!({ "space_id": space, "date": "2031-03-14", "template": template }),
        )
        .await
        .unwrap_err();
        assert!(
            matches!(err, AppError::Validation { .. }),
            "{template}: got {err:?}"
        );
    }
    assert_eq!(
        live_pages_titled(&pool, &space, "Meeting 2031-03-14").await,
        0
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn add_meeting_adds_files_to_an_existing_meeting_by_page_or_block_5364() {
    let (tools, mat, _pool, space, _vault) = mk_tools().await;
    settle(&mat).await;
    let outside = TempDir::new().unwrap();
    let made = add_meeting(
        &tools,
        json!({
            "space_id": space,
            "title": "Retro",
            "date": "2031-03-14",
            "audio_path": source_file(&outside, "retro.ogg", b"OggS"),
        }),
    )
    .await
    .unwrap();
    let recording = made["recording_block_id"].as_str().unwrap().to_owned();

    let by_page = add_meeting(
        &tools,
        json!({
            "space_id": space,
            "page": "Retro 2031-03-14",
            "transcript_path": source_file(&outside, "retro.md", b"[00:01] Hi."),
        }),
    )
    .await
    .unwrap();
    assert_eq!(by_page["recording_block_id"], recording.as_str());
    assert_eq!(
        by_page["link_block_id"],
        Value::Null,
        "an existing meeting is not linked again"
    );

    let by_block = add_meeting(
        &tools,
        json!({
            "space_id": space,
            "block_id": recording,
            "summary_path": source_file(&outside, "retro-notes.md", b"Done."),
        }),
    )
    .await
    .unwrap();
    assert_eq!(
        by_block["attachments"][0]["filename"], "retro-notes.summary.md",
        "an attached summary takes its suffix"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn add_meeting_refuses_a_path_that_is_not_a_regular_file_5364() {
    let (tools, mat, pool, space, vault) = mk_tools().await;
    settle(&mat).await;
    let outside = TempDir::new().unwrap();

    let err = add_meeting(
        &tools,
        json!({
            "space_id": space,
            "date": "2031-03-14",
            "audio_path": outside.path().to_str().unwrap(),
        }),
    )
    .await
    .unwrap_err();

    assert!(
        matches!(&err, AppError::Validation { .. })
            && err.to_string().contains("tool `add_meeting`")
            && err.to_string().contains("is a directory"),
        "got {err:?}"
    );
    assert_eq!(
        live_pages_titled(&pool, &space, "Meeting 2031-03-14").await,
        0
    );
    assert!(
        !vault.path().join("attachments").exists(),
        "no bytes stored"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn add_meeting_on_a_block_of_another_space_is_refused_and_stores_nothing_5364() {
    let (tools, mat, pool, space, vault) = mk_tools().await;
    let other = mk_space(&pool, "other").await;
    let page = mk_page(&pool, &mat, &other, "Elsewhere").await;
    let block = mk_child_of(&pool, &mat, &page, "x").await;
    settle(&mat).await;
    let outside = TempDir::new().unwrap();

    let err = add_meeting(
        &tools,
        json!({
            "space_id": space,
            "block_id": block,
            "audio_path": source_file(&outside, "a.ogg", b"OggS"),
        }),
    )
    .await
    .unwrap_err();

    assert!(matches!(err, AppError::Validation { .. }), "got {err:?}");
    assert_eq!(attached(&pool, &block).await, vec![]);
    let stored = std::fs::read_dir(vault.path().join("attachments")).map_or(0, Iterator::count);
    assert_eq!(stored, 0, "the written bytes are removed");
}

/// The tool and the app's `add_meeting` command, given the same meeting, make
/// the same page: the command's input goes through `into_request` to the
/// inner the tool calls.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn add_meeting_makes_what_the_app_command_makes_5364() {
    use crate::commands::meeting_attachments as meeting;

    let (tools, mat, pool, space, vault) = mk_tools().await;
    let other = mk_space(&pool, "other").await;
    let contents = [
        "Attendees of <% page title %>",
        "<% recording %>",
        "Actions",
    ];
    mk_template(&pool, &mat, &space, "T", &contents).await;
    let other_template = mk_template(&pool, &mat, &other, "T", &contents).await;
    settle(&mat).await;
    let outside = TempDir::new().unwrap();
    let audio = b"OggS audio";
    let transcript = b"[00:00:04] Hi.";

    let tool = add_meeting(
        &tools,
        json!({
            "space_id": space,
            "title": "Sync",
            "date": "2031-03-14",
            "template": "T",
            "audio_path": source_file(&outside, "call.ogg", audio),
            "transcript_path": source_file(&outside, "call.md", transcript),
            "summary_markdown": "Recap.",
        }),
    )
    .await
    .unwrap();
    let input = meeting::AddMeetingInput {
        space_id: other.clone(),
        title: "Sync".into(),
        date: "2031-03-14".into(),
        template_id: Some(BlockId::from_trusted(&other_template)),
        link_block_id: None,
        audio: Some(meeting::MeetingFileInput {
            filename: "call.ogg".into(),
            bytes: audio.to_vec().into(),
        }),
        transcript: Some(meeting::MeetingFileInput {
            filename: "call.md".into(),
            bytes: transcript.to_vec().into(),
        }),
        summary_text: Some("Recap.".into()),
        summary_file: None,
    };
    let app = meeting::add_meeting_inner(
        &pool,
        DEV,
        &mat,
        vault.path(),
        input.into_request().unwrap(),
    )
    .await
    .unwrap();

    let tool_page = tool["page_id"].as_str().unwrap();
    assert_eq!(
        child_texts(&pool, tool_page).await,
        child_texts(&pool, app.page_id.as_str()).await,
    );
    assert_eq!(
        attached(&pool, tool["recording_block_id"].as_str().unwrap()).await,
        attached(&pool, app.recording_block_id.unwrap().as_str()).await,
    );
    assert_eq!(
        child_texts(&pool, tool_page).await,
        vec![
            "Attendees of Sync 2031-03-14".to_owned(),
            "Recap.".to_owned(),
            String::new(),
            "Actions".to_owned(),
        ]
    );
    let tool_link = tool["link_block_id"].as_str().unwrap();
    let app_link = app.link_block_id.expect("a new meeting is linked");
    assert_eq!(
        journal_day_of(&pool, tool_link).await,
        journal_day_of(&pool, app_link.as_str()).await,
    );
}

/// The tool and the inner, given the same meeting, make the same page: the
/// app's dialog calls the inner, so an agent's meeting comes out as the app's.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn add_meeting_makes_what_add_meeting_inner_makes_5364() {
    use crate::commands::meeting_attachments as meeting;

    let (tools, mat, pool, space, vault) = mk_tools().await;
    let other = mk_space(&pool, "other").await;
    let contents = [
        "Attendees of <% page title %>",
        "<% recording %>",
        "Actions",
    ];
    mk_template(&pool, &mat, &space, "T", &contents).await;
    let other_template = mk_template(&pool, &mat, &other, "T", &contents).await;
    settle(&mat).await;
    let outside = TempDir::new().unwrap();
    let audio = b"OggS audio";
    let transcript = b"[00:00:04] Hi.";

    let tool = add_meeting(
        &tools,
        json!({
            "space_id": space,
            "title": "Sync",
            "date": "2031-03-14",
            "template": "T",
            "audio_path": source_file(&outside, "call.ogg", audio),
            "transcript_path": source_file(&outside, "call.md", transcript),
            "summary_markdown": "Recap.",
        }),
    )
    .await
    .unwrap();
    let inner = meeting::add_meeting_inner(
        &pool,
        DEV,
        &mat,
        vault.path(),
        meeting::AddMeetingRequest {
            space_id: other.clone(),
            target: meeting::MeetingTarget::New {
                title: "Sync".into(),
                date: chrono::NaiveDate::from_ymd_opt(2031, 3, 14).unwrap(),
                template_id: Some(BlockId::from_trusted(&other_template)),
                link: meeting::MeetingLink::Journal(
                    chrono::NaiveDate::from_ymd_opt(2031, 3, 14).unwrap(),
                ),
            },
            audio: Some(meeting::MeetingFile {
                filename: "call.ogg".into(),
                bytes: audio.to_vec(),
            }),
            transcript: Some(meeting::MeetingFile {
                filename: "call.md".into(),
                bytes: transcript.to_vec(),
            }),
            summary: Some(meeting::MeetingSummary::Text("Recap.".into())),
        },
    )
    .await
    .unwrap();

    let tool_page = tool["page_id"].as_str().unwrap();
    assert_eq!(
        child_texts(&pool, tool_page).await,
        child_texts(&pool, inner.page_id.as_str()).await,
    );
    assert_eq!(
        attached(&pool, tool["recording_block_id"].as_str().unwrap()).await,
        attached(&pool, inner.recording_block_id.unwrap().as_str()).await,
    );
    assert_eq!(
        child_texts(&pool, tool_page).await,
        vec![
            "Attendees of Sync 2031-03-14".to_owned(),
            "Recap.".to_owned(),
            String::new(),
            "Actions".to_owned(),
        ]
    );
}

// -------------------------------------------------------------------
// Names in what the read tools return (#7792)
// -------------------------------------------------------------------

/// Every `content`, `before` and `after` string in `value` that holds `needle`.
fn texts_with<'a>(value: &'a Value, needle: &str, out: &mut Vec<&'a str>) {
    match value {
        Value::Object(fields) => {
            for (key, field) in fields {
                match field {
                    Value::String(text)
                        if ["content", "before", "after"].contains(&key.as_str())
                            && text.contains(needle) =>
                    {
                        out.push(text);
                    }
                    _ => texts_with(field, needle, out),
                }
            }
        }
        Value::Array(items) => {
            for item in items {
                texts_with(item, needle, out);
            }
        }
        _ => {}
    }
}

/// Every read tool that returns block text writes its links, tags and block
/// refs by name, and that text goes back through `update_block_content` as
/// the ids it stands for.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn read_tools_name_what_a_block_links_and_the_text_writes_back_7792() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let call = |tool: &'static str, args: Value| {
        let tools = &tools;
        async move {
            tools
                .call_tool(tool, args, &test_ctx_agent())
                .await
                .unwrap_or_else(|err| panic!("{tool}: {err:?}"))
        }
    };
    let id_of = |value: &Value| value["id"].as_str().expect("an id").to_owned();
    let mut pages = Vec::new();
    for title in ["Marta", "Journal"] {
        pages.push(id_of(
            &call("create_page", json!({ "title": title, "space_id": space })).await,
        ));
    }
    let (marta, journal) = (&pages[0], &pages[1]);
    let tag = id_of(&call("create_tag", json!({ "name": "travel", "space_id": space })).await);
    let flights = id_of(
        &call(
            "append_block",
            json!({ "parent_id": journal, "content": "Flights found", "space_id": space }),
        )
        .await,
    );
    let stored = format!("[[{marta}|She]] called, see (({flights})) and [[{marta}]] #[{tag}]");
    let named = format!("[[Marta|She]] called, see [[Journal#^{flights}]] and [[Marta]] #travel");
    let block = id_of(
        &call(
            "append_block",
            json!({ "parent_id": journal, "content": stored, "space_id": space }),
        )
        .await,
    );
    call(
        "set_property",
        json!({ "block_id": block, "key": "due_date", "value_date": "2026-12-24", "space_id": space }),
    )
    .await;
    settle(&mat).await;

    let leaf = json!({ "type": "Leaf", "primitive": { "type": "LinksTo", "target": marta } });
    for (tool, args) in [
        ("search", json!({ "query": "called", "space_id": space })),
        ("query", json!({ "where": leaf, "space_id": space })),
        ("get_block", json!({ "block_id": block, "space_id": space })),
        ("get_page", json!({ "page_id": journal, "space_id": space })),
        (
            "list_backlinks",
            json!({ "block_id": marta, "space_id": space }),
        ),
        (
            "get_agenda",
            json!({ "start_date": "2026-12-24", "end_date": "2026-12-24", "space_id": space }),
        ),
        (
            "block_history",
            json!({ "block_id": block, "space_id": space }),
        ),
        (
            "page_history",
            json!({ "page_id": journal, "space_id": space }),
        ),
    ] {
        let result = call(tool, args).await;
        let mut texts = Vec::new();
        texts_with(&result, "called", &mut texts);
        // A history row clips its text.
        let expected = if tool.ends_with("history") {
            format!("{}…", named.chars().take(80).collect::<String>())
        } else {
            named.clone()
        };
        assert_eq!(texts, [expected.as_str()], "{tool}: {result}");
    }

    // `match_offsets` point into the stored text, so a search that asks for
    // them keeps it.
    let offsets = call(
        "search",
        json!({
            "query": "called",
            "filter": { "case_sensitive": true },
            "include_match_offsets": true,
            "space_id": space,
        }),
    )
    .await;
    let row = &offsets["items"][0];
    let start = usize::try_from(row["match_offsets"][0]["start"].as_u64().unwrap()).unwrap();
    assert_eq!(row["content"], stored, "{offsets}");
    assert_eq!(stored.find("called"), Some(start), "{offsets}");

    call(
        "update_block_content",
        json!({ "block_id": block, "content": named.replace("called", "rang"), "space_id": space }),
    )
    .await;
    let content: String = sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
        .bind(&block)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(content, stored.replace("called", "rang"));

    call(
        "delete_block",
        json!({ "block_id": block, "space_id": space }),
    )
    .await;
    let trash = call("list_trash", json!({ "space_id": space })).await;
    assert_eq!(
        trash["items"][0]["content"],
        named.replace("called", "rang")
    );
}

/// A page's title is the name the tools take for the page, so it is given as
/// it is stored, a token in it included.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn read_tools_keep_a_token_in_a_page_title_7792() {
    let (tools, mat, pool, space, _dir) = mk_tools().await;
    let marta = mk_page(&pool, &mat, &space, "Marta").await;
    let title = format!("About [[{marta}]]");
    let page = mk_page(&pool, &mat, &space, &title).await;

    let read = tools
        .call_tool(
            "get_block",
            json!({ "block_id": page, "space_id": space }),
            &test_ctx_agent(),
        )
        .await
        .unwrap();

    assert_eq!(read["content"], title, "{read}");
}
