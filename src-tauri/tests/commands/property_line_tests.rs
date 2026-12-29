//! `key:: value` lines on the markdown surfaces: the
//! recurrence rule as property lines (P4), a line with no value clearing the
//! property in Edit as Markdown (P7), key spelling folded to the reserved key
//! or definition, and a refused value kept as text on import and paste
//! while Edit as Markdown refuses the save naming the line.

use crate::prelude::*;

use super::page_cmd_tests::{
    counts, dup_child, dup_children, dup_page, dup_storage, dup_twin_page, page_source, paste_text,
    save_source, with,
};

/// A value [`set`] writes, in the column its type takes.
enum Value<'a> {
    Text(&'a str),
    Num(f64),
    Date(&'a str),
    Ref(&'a BlockId),
}

/// Set `key` on `block` through the property command.
async fn set(pool: &SqlitePool, mat: &Materializer, block: &BlockId, key: &str, value: Value<'_>) {
    try_set(pool, mat, block, key, value).await.unwrap();
}

/// [`set`], answering the command's refusal.
async fn try_set(
    pool: &SqlitePool,
    mat: &Materializer,
    block: &BlockId,
    key: &str,
    value: Value<'_>,
) -> Result<(), AppError> {
    let (text, num, date, reference) = match value {
        Value::Text(text) => (Some(text.to_owned()), None, None, None),
        Value::Num(num) => (None, Some(num), None, None),
        Value::Date(date) => (None, None, Some(date.to_owned()), None),
        Value::Ref(id) => (None, None, None, Some(id.as_str().to_owned())),
    };
    set_property_inner(
        pool,
        DEV,
        mat,
        block.as_str().into(),
        key.into(),
        text,
        num,
        date,
        reference,
        None,
        None,
    )
    .await
    .map(drop)
}

/// A task on `page` repeating weekly, four times at most, until the end of
/// 2026, as the recurrence flow leaves it after its first completion.
async fn repeating_task(pool: &SqlitePool, mat: &Materializer, page: &BlockId) -> BlockId {
    let task = dup_child(pool, mat, page, "water the plants").await;
    set_todo_state_inner(pool, DEV, mat, task.as_str().into(), Some("TODO".into()))
        .await
        .unwrap();
    set(pool, mat, &task, "repeat", Value::Text("+1w")).await;
    set(pool, mat, &task, "repeat-until", Value::Date("2026-12-31")).await;
    set(pool, mat, &task, "repeat-count", Value::Num(4.0)).await;
    set(pool, mat, &task, "repeat-seq", Value::Num(1.0)).await;
    set(
        pool,
        mat,
        &task,
        "repeat-origin",
        Value::Text(task.as_str()),
    )
    .await;
    settle(mat).await;
    task
}

async fn import(
    pool: &SqlitePool,
    mat: &Materializer,
    dir: &std::path::Path,
    md: &str,
    file: &str,
) -> agaric_engine::import::ImportResult {
    let result = import_markdown_inner(
        pool,
        DEV,
        mat,
        dir,
        md.into(),
        Some(file.into()),
        TEST_SPACE_ID.into(),
        None,
    )
    .await
    .unwrap();
    settle(mat).await;
    result
}

/// The live page titled `title`.
async fn page_titled(pool: &SqlitePool, title: &str) -> BlockId {
    let id: String = sqlx::query_scalar(
        "SELECT id FROM blocks WHERE block_type = 'page' AND content = ? AND deleted_at IS NULL",
    )
    .bind(title)
    .fetch_one(pool)
    .await
    .unwrap();
    BlockId::from_trusted(&id)
}

/// The ids of `parent`'s live children in sibling order.
async fn child_ids(pool: &SqlitePool, parent: &BlockId) -> Vec<BlockId> {
    dup_children(pool, parent)
        .await
        .into_iter()
        .map(|(id, _)| BlockId::from_trusted(&id))
        .collect()
}

fn reviewer_row(target: &BlockId) -> String {
    format!(
        "reviewer text=None num=None date=None ref={:?} bool=None",
        Some(target.as_str())
    )
}

/// What the recurrence rule stores, in `dup_storage` order.
const RULE_ROWS: [&str; 3] = [
    r#"repeat text=Some("+1w") num=None date=None ref=None bool=None"#,
    "repeat-count text=None num=Some(4.0) date=None ref=None bool=None",
    r#"repeat-until text=None num=None date=Some("2026-12-31") ref=None bool=None"#,
];

/// Edit as Markdown shows a repeating task's rule as `repeat`, `repeat-count`
/// and `repeat-until` lines and saves an edit to them; `repeat-seq` and
/// `repeat-origin`, which describe one occurrence, stay hidden and untouched.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn page_source_renders_and_reads_the_recurrence_lines() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let page = dup_page(&pool, &mat, "Chores").await;
    let task = repeating_task(&pool, &mat, &page).await;
    let base = page_source(&pool, &page).await;
    let rule = "  repeat:: +1w\n  repeat-count:: 4\n  repeat-until:: 2026-12-31\n";
    assert!(
        base.contains(&format!("- [ ] water the plants ^{task}\n{rule}")),
        "{base}"
    );
    assert!(
        !base.contains("repeat-seq") && !base.contains("repeat-origin"),
        "{base}"
    );

    let source = with(
        &with(&base, "  repeat:: +1w\n", "  repeat:: +2w\n"),
        "  repeat-count:: 4\n",
        "",
    );
    let report = save_source(&pool, &mat, &page, &source, &base)
        .await
        .unwrap();

    assert_eq!(counts(&report), [0, 0, 0, 0, 1, 1], "one set, one deleted");
    let stored = dup_storage(&pool, &task).await;
    assert_eq!(
        stored[1..],
        [
            r#"repeat text=Some("+2w") num=None date=None ref=None bool=None"#.to_owned(),
            format!(
                "repeat-origin text={:?} num=None date=None ref=None bool=None",
                Some(task.as_str())
            ),
            "repeat-seq text=None num=Some(1.0) date=None ref=None bool=None".to_owned(),
            RULE_ROWS[2].to_owned(),
        ],
        "the rule is the buffer's; the occurrence's bookkeeping is untouched"
    );
}

/// `key::` and `key:: ` both delete the property, in any spelling
/// that folds to it: no raw error code, no line appended as text, and the
/// block keeps its anchor.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn apply_page_source_a_line_with_no_value_deletes_the_property() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let page = dup_page(&pool, &mat, "Clear").await;
    let block = dup_child(&pool, &mat, &page, "has both").await;
    set_priority_inner(&pool, DEV, &mat, block.as_str().into(), Some("2".into()))
        .await
        .unwrap();
    set(&pool, &mat, &block, "note", Value::Text("open")).await;
    settle(&mat).await;
    let base = page_source(&pool, &page).await;
    let source = with(
        &with(&base, "  priority:: 2\n", "  Priority::\n"),
        "  note:: open\n",
        "  note:: \n",
    );

    let report = save_source(&pool, &mat, &page, &source, &base)
        .await
        .unwrap();

    assert_eq!(counts(&report), [0, 0, 0, 0, 0, 2], "both are deleted");
    assert!(report.warnings.is_empty(), "{:?}", report.warnings);
    assert_eq!(
        dup_storage(&pool, &block).await,
        vec!["columns todo=None priority=None scheduled=None due=None"]
    );
    assert_eq!(
        dup_children(&pool, &page).await,
        vec![(block.clone().into_string(), "has both".to_owned())],
        "the block keeps its text and its id"
    );
    assert_eq!(
        page_source(&pool, &page).await,
        format!("has both ^{block}\n")
    );
}

/// A `key::` line with no value for a key its block does not hold clears
/// nothing, so it is what the user typed: it stays as text in the block, a new
/// block's too, and the next save of the page reads it back as that text.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn apply_page_source_keeps_a_line_with_no_value_for_a_key_not_held_as_text() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let page = dup_page(&pool, &mat, "Recipes").await;
    let block = dup_child(&pool, &mat, &page, "soup").await;
    settle(&mat).await;
    let base = page_source(&pool, &page).await;
    let line = format!("soup ^{block}\n");
    let source = format!(
        "{}\nbread\n  Flour::\n",
        with(&base, &line, &format!("{line}  Ingredients::\n"))
    );

    let report = save_source(&pool, &mat, &page, &source, &base)
        .await
        .unwrap();

    assert_eq!(counts(&report), [1, 1, 0, 0, 0, 0]);
    assert!(report.warnings.is_empty(), "{:?}", report.warnings);
    let contents: Vec<String> = dup_children(&pool, &page)
        .await
        .into_iter()
        .map(|(_, content)| content)
        .collect();
    assert_eq!(contents, ["soup\nIngredients::", "bread\nFlour::"]);
    assert_eq!(dup_storage(&pool, &block).await, [NO_COLUMNS]);

    let saved = page_source(&pool, &page).await;
    let report = save_source(&pool, &mat, &page, &saved, &saved)
        .await
        .unwrap();
    assert_eq!(counts(&report), [0; 6], "it reads back as the text it is");
}

/// A key names the reserved key or definition it folds to, whatever its case
/// or `-`/`_`, and is written back canonical; `due` is a key of
/// its own, not `due_date`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn apply_page_source_folds_a_key_to_its_canonical_spelling() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let page = dup_page(&pool, &mat, "Spelling").await;
    let block = dup_child(&pool, &mat, &page, "task").await;
    settle(&mat).await;
    let base = page_source(&pool, &page).await;
    let line = format!("task ^{block}\n");
    let typed = "  Priority:: 2\n  due-date:: 2026-05-01\n  Scheduled_Date:: 2026-04-01\n  \
                 REPEAT:: +1d\n  due:: 2026-06-01\n";
    let source = with(&base, &line, &format!("{line}{typed}"));

    let report = save_source(&pool, &mat, &page, &source, &base)
        .await
        .unwrap();

    assert_eq!(counts(&report), [0, 0, 0, 0, 5, 0]);
    assert_eq!(
        dup_storage(&pool, &block).await,
        vec![
            r#"columns todo=None priority=Some("2") scheduled=Some("2026-04-01") due=Some("2026-05-01")"#.to_owned(),
            r#"due text=Some("2026-06-01") num=None date=None ref=None bool=None"#.to_owned(),
            r#"repeat text=Some("+1d") num=None date=None ref=None bool=None"#.to_owned(),
        ]
    );
    assert_eq!(
        page_source(&pool, &page).await,
        format!(
            "task ^{block}\n  priority:: 2\n  scheduled_date:: 2026-04-01\n  \
             due_date:: 2026-05-01\n  due:: 2026-06-01\n  repeat:: +1d\n"
        ),
        "written back canonical"
    );

    let saved = page_source(&pool, &page).await;
    let refused = with(
        &saved,
        "  due_date:: 2026-05-01\n",
        "  Due-Date:: tomorrow\n",
    );
    let result = save_source(&pool, &mat, &page, &refused, &saved).await;
    assert!(
        matches!(&result, Err(AppError::Validation { message, .. })
            if message.contains("`Due-Date:: tomorrow`")),
        "a refused value refuses the save naming the line as typed: {result:?}"
    );
}

/// A key its block already holds as written names that property, whatever it
/// folds to: a save that leaves such a line alone leaves the property
/// alone, and one that edits its value keeps its key. Keys were stored as
/// typed before #5160 D13, so an older `Priority` or `due-date` is a property of
/// its own.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn apply_page_source_leaves_a_key_held_in_another_spelling_as_it_is() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let page = dup_page(&pool, &mat, "Older").await;
    let block = dup_child(&pool, &mat, &page, "imported").await;
    let other = dup_child(&pool, &mat, &page, "other").await;
    set(&pool, &mat, &block, "due_date", Value::Date("2026-01-01")).await;
    set(&pool, &mat, &block, "due-date", Value::Text("2026-02-02")).await;
    set(&pool, &mat, &block, "Priority", Value::Text("high")).await;
    settle(&mat).await;
    let stored = dup_storage(&pool, &block).await;
    let base = page_source(&pool, &page).await;
    let line = format!("other ^{other}\n");
    let source = with(&base, &line, &format!("other, edited ^{other}\n"));

    let report = save_source(&pool, &mat, &page, &source, &base)
        .await
        .unwrap();

    assert_eq!(counts(&report), [0, 1, 0, 0, 0, 0], "only the text changes");
    assert_eq!(dup_storage(&pool, &block).await, stored);

    let saved = page_source(&pool, &page).await;
    let edited = with(&saved, "  Priority:: high\n", "  Priority:: low\n");
    save_source(&pool, &mat, &page, &edited, &saved)
        .await
        .unwrap();
    assert_eq!(
        dup_storage(&pool, &block).await[1..],
        [
            r#"Priority text=Some("low") num=None date=None ref=None bool=None"#,
            r#"due-date text=Some("2026-02-02") num=None date=None ref=None bool=None"#,
        ]
    );
}

/// A key that folds to two definitions names neither: it stays as typed,
/// so `Due-Date::` with a `due-date` definition beside `due_date` is a
/// property of its own, not a guess between them.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn import_markdown_keeps_a_key_two_definitions_fold_to_as_typed() {
    let (pool, dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    ensure_test_space(&pool).await;
    mark_block_as_space(&pool, TEST_SPACE_ID).await;
    create_test_property_def(&pool, "due-date".into(), "text".into(), None)
        .await
        .unwrap();

    let result = import(
        &pool,
        &mat,
        dir.path(),
        "- task\n  Due-Date:: soon\n",
        "Tie.md",
    )
    .await;

    assert!(result.warnings.is_empty(), "{:?}", result.warnings);
    let page = page_titled(&pool, "Tie").await;
    assert_eq!(
        dup_storage(&pool, &child_ids(&pool, &page).await[0]).await,
        [
            NO_COLUMNS,
            r#"Due-Date text=Some("soon") num=None date=None ref=None bool=None"#,
            BULLET_ROW,
        ]
    );
}

/// A `repeat` rule the recurrence engine cannot read is refused as any other
/// refused value is: Edit as Markdown refuses the save naming the
/// line, and an import keeps the line as text with a warning.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_repeat_rule_the_engine_cannot_read_is_refused() {
    let (pool, dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let page = dup_page(&pool, &mat, "Rules").await;
    let block = dup_child(&pool, &mat, &page, "task").await;
    settle(&mat).await;
    let base = page_source(&pool, &page).await;
    let line = format!("task ^{block}\n");
    let typed = with(&base, &line, &format!("{line}  repeat:: every tuesday\n"));

    let result = save_source(&pool, &mat, &page, &typed, &base).await;

    assert!(
        matches!(&result, Err(AppError::Validation { message, .. })
            if message.contains("`repeat:: every tuesday`")),
        "{result:?}"
    );
    assert_eq!(dup_storage(&pool, &block).await, [NO_COLUMNS]);

    let md = "- task\n  repeat:: every tuesday\n";
    let result = import(&pool, &mat, dir.path(), md, "Rules copy.md").await;
    let copy = page_titled(&pool, "Rules copy").await;
    let imported = &dup_children(&pool, &copy).await[0];
    assert_eq!(imported.1, "task\nrepeat:: every tuesday");
    let named = result
        .warnings
        .iter()
        .filter(|w| w.contains("`repeat:: every tuesday`"))
        .count();
    assert_eq!(named, 1, "{:?}", result.warnings);
}

/// A ref value written as a block id names a live block of the anchor's space:
/// a block copied with a ref into another space and pasted there keeps
/// that line as text with a warning, and the rest of the paste goes through.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn paste_blocks_keeps_a_ref_id_of_another_space_as_text() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let page = dup_page(&pool, &mat, "Refs").await;
    ensure_test_space_b(&pool).await;
    mark_block_as_space(&pool, TEST_SPACE_B_ID).await;
    let elsewhere = create_page_in_space_inner(
        &pool,
        DEV,
        &mat,
        None,
        "Elsewhere".into(),
        TEST_SPACE_B_ID.into(),
    )
    .await
    .unwrap();
    create_test_property_def(&pool, "reviewer".into(), "ref".into(), None)
        .await
        .unwrap();
    let anchor = dup_child(&pool, &mat, &page, "anchor").await;
    settle(&mat).await;
    // A `+` item is a plain block, so its only rows are its property lines.
    let text = format!("+ copied\n  reviewer:: {elsewhere}\n");

    let pasted = paste_blocks_inner(&pool, DEV, &mat, anchor, paste_text(&text), None)
        .await
        .unwrap();
    settle(&mat).await;

    assert_eq!(pasted.warnings.len(), 1, "{:?}", pasted.warnings);
    assert!(
        pasted.warnings[0].contains("another space"),
        "{:?}",
        pasted.warnings
    );
    let copy = &pasted.blocks[0].id;
    assert_eq!(
        dup_children(&pool, &page).await[1],
        (
            copy.clone().into_string(),
            format!("copied\nreviewer:: {elsewhere}")
        )
    );
    assert_eq!(dup_storage(&pool, copy).await, [NO_COLUMNS]);
}

/// An import reads keys as the buffer does.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn import_markdown_folds_a_key_to_its_canonical_spelling() {
    let (pool, dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    ensure_test_space(&pool).await;
    mark_block_as_space(&pool, TEST_SPACE_ID).await;
    let md = "- task\n  Priority:: 1\n  due-date:: 2026-05-01\n  Scheduled_Date:: 2026-04-01\n  \
              due:: 2026-06-01\n  Owner:: ann\n";

    let result = import(&pool, &mat, dir.path(), md, "Folded.md").await;

    assert!(result.warnings.is_empty(), "{:?}", result.warnings);
    let page = page_titled(&pool, "Folded").await;
    let task = &child_ids(&pool, &page).await[0];
    assert_eq!(
        dup_storage(&pool, task).await,
        vec![
            r#"columns todo=None priority=Some("1") scheduled=Some("2026-04-01") due=Some("2026-05-01")"#.to_owned(),
            r#"Owner text=Some("ann") num=None date=None ref=None bool=None"#.to_owned(),
            r#"due text=Some("2026-06-01") num=None date=None ref=None bool=None"#.to_owned(),
            BULLET_ROW.to_owned(),
        ],
        "a key no definition folds to stays as typed"
    );
}

/// A ref value is a page by `[[Title]]` or by a plain title, as a typed name
/// resolves: a title two pages tie on, the lowest id. A
/// title none has stays text in its block with a warning naming the line.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn import_markdown_resolves_a_ref_value_by_title() {
    let (pool, dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let alice = dup_page(&pool, &mat, "Alice").await;
    let twin = dup_page(&pool, &mat, "Twin").await;
    let twin_lower = dup_twin_page(&pool, &mat, "twin").await;
    let holder = BlockId::from_trusted(twin.as_str().min(twin_lower.as_str()));
    create_test_property_def(&pool, "reviewer".into(), "ref".into(), None)
        .await
        .unwrap();
    let md = "- a\n  reviewer:: [[Alice]]\n- b\n  reviewer:: alice\n- c\n  reviewer:: TWIN\n\
              - d\n  reviewer:: Nobody\n";

    let result = import(&pool, &mat, dir.path(), md, "Reviews.md").await;

    let page = page_titled(&pool, "Reviews").await;
    let children = dup_children(&pool, &page).await;
    let contents: Vec<&str> = children.iter().map(|(_, c)| c.as_str()).collect();
    assert_eq!(contents, ["a", "b", "c", "d\nreviewer:: Nobody"]);
    let ids = child_ids(&pool, &page).await;
    for id in &ids[..2] {
        let rows = dup_storage(&pool, id).await;
        assert_eq!(rows[1..], [BULLET_ROW.to_owned(), reviewer_row(&alice)]);
    }
    let rows = dup_storage(&pool, &ids[2]).await;
    assert_eq!(rows[1..], [BULLET_ROW.to_owned(), reviewer_row(&holder)]);
    let rows = dup_storage(&pool, &ids[3]).await;
    assert_eq!(rows[1..], [BULLET_ROW], "nothing is stored but the bullet");
    let named: Vec<&String> = result
        .warnings
        .iter()
        .filter(|w| w.contains("`reviewer:: TWIN`") || w.contains("`reviewer:: Nobody`"))
        .collect();
    assert_eq!(named.len(), 1, "{:?}", result.warnings);
}

/// A text value under a `ref` definition names its target as a typed line
/// does, so the block editor's `reviewer:: Alice` is Alice: a
/// block id, `[[Title]]` or a title of a page in the block's space; a title
/// two pages tie on, the lowest id. A title none has is refused.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_property_reads_a_ref_value_typed_as_text() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let page = dup_page(&pool, &mat, "Typed").await;
    let alice = dup_page(&pool, &mat, "Alice").await;
    let twin = dup_page(&pool, &mat, "Twin").await;
    let twin_lower = dup_twin_page(&pool, &mat, "twin").await;
    let holder = BlockId::from_trusted(twin.as_str().min(twin_lower.as_str()));
    create_test_property_def(&pool, "reviewer".into(), "ref".into(), None)
        .await
        .unwrap();
    let block = dup_child(&pool, &mat, &page, "task").await;
    settle(&mat).await;

    try_set(&pool, &mat, &block, "reviewer", Value::Text("TWIN"))
        .await
        .unwrap();
    assert_eq!(dup_storage(&pool, &block).await[1], reviewer_row(&holder));
    for typed in ["Alice", "[[alice]]", alice.as_str()] {
        try_set(&pool, &mat, &block, "reviewer", Value::Text("Typed"))
            .await
            .unwrap();
        try_set(&pool, &mat, &block, "reviewer", Value::Text(typed))
            .await
            .unwrap();
        assert_eq!(
            dup_storage(&pool, &block).await[1],
            reviewer_row(&alice),
            "{typed}"
        );
    }
    let result = try_set(&pool, &mat, &block, "reviewer", Value::Text("Nobody")).await;
    assert!(
        matches!(&result, Err(AppError::Validation { .. })),
        "Nobody: {result:?}"
    );
    let both = set_property_inner(
        &pool,
        DEV,
        &mat,
        block.as_str().into(),
        "reviewer".into(),
        Some("Typed".into()),
        None,
        None,
        Some(alice.as_str().into()),
        None,
        None,
    )
    .await;
    assert!(
        matches!(&both, Err(AppError::Validation { .. })),
        "a text beside a ref is two values, not one: {both:?}"
    );
    assert_eq!(dup_storage(&pool, &block).await[1], reviewer_row(&alice));
}

/// A ref value a definition refuses is kept as inert text: the
/// name pass neither creates the page it names nor warns about it a second
/// time, on an import and on a paste. A `[[` the user escaped stays escaped.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_refused_ref_value_is_inert_text() {
    let (pool, dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let page = dup_page(&pool, &mat, "Paste").await;
    create_test_property_def(&pool, "reviewer".into(), "ref".into(), None)
        .await
        .unwrap();
    let anchor = dup_child(&pool, &mat, &page, "anchor").await;
    settle(&mat).await;
    let md = "- a\n  reviewer:: [[Nobody]]\n- c\n  reviewer:: \\[[Nobody]]\n";
    let kept = ["a\nreviewer:: \\[[Nobody]]", "c\nreviewer:: \\[[Nobody]]"];

    let result = import(&pool, &mat, dir.path(), md, "Refused.md").await;
    let pasted = paste_blocks_inner(&pool, DEV, &mat, anchor, paste_text(md), None)
        .await
        .unwrap();
    settle(&mat).await;

    let imported = page_titled(&pool, "Refused").await;
    let contents = |blocks: Vec<(String, String)>| -> Vec<String> {
        blocks.into_iter().map(|(_, content)| content).collect()
    };
    assert_eq!(contents(dup_children(&pool, &imported).await), kept);
    assert_eq!(contents(dup_children(&pool, &page).await)[1..], kept);
    for warnings in [&result.warnings, &pasted.warnings] {
        assert_eq!(warnings.len(), 2, "one per refused line: {warnings:?}");
    }
    let created: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM blocks WHERE block_type = 'page' AND content = 'Nobody'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(created, 0, "no page is created for a refused name");
}

/// Export → Import keeps a body ref property, written as a link to its target,
/// and a repeating task's rule.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn export_then_import_keeps_a_ref_property_and_the_recurrence_rule() {
    let (pool, dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let alice = dup_page(&pool, &mat, "Alice").await;
    create_test_property_def(&pool, "reviewer".into(), "ref".into(), None)
        .await
        .unwrap();
    let page = dup_page(&pool, &mat, "Weekly").await;
    let task = repeating_task(&pool, &mat, &page).await;
    set(&pool, &mat, &task, "reviewer", Value::Ref(&alice)).await;
    settle(&mat).await;
    let md = export_page_markdown_inner(&pool, page.as_str())
        .await
        .unwrap();
    assert!(md.contains("  reviewer:: [[Alice]]\n"), "{md}");

    let result = import(&pool, &mat, dir.path(), &md, "Weekly copy.md").await;

    assert!(result.warnings.is_empty(), "{:?}", result.warnings);
    let copy = page_titled(&pool, "Weekly copy").await;
    // The export's `# Weekly` names another page, so it stays a heading, which
    // owns nothing (decision 1, #6277): the task follows it.
    let imported = &child_ids(&pool, &copy).await[1];
    let stored = dup_storage(&pool, imported).await;
    assert_eq!(
        stored,
        vec![
            r#"columns todo=Some("TODO") priority=None scheduled=None due=None"#.to_owned(),
            RULE_ROWS[0].to_owned(),
            RULE_ROWS[1].to_owned(),
            RULE_ROWS[2].to_owned(),
            reviewer_row(&alice),
        ]
    );
}

/// A paste reads its property lines as an import does: a
/// value a definition refuses stays text in its block with a warning naming
/// it, a ref value is a page by its title, and a key folds.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn paste_blocks_keeps_a_refused_value_as_text_with_a_warning() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let page = dup_page(&pool, &mat, "Paste").await;
    let alice = dup_page(&pool, &mat, "Alice").await;
    create_test_property_def(&pool, "reviewer".into(), "ref".into(), None)
        .await
        .unwrap();
    create_test_property_def(&pool, "due".into(), "date".into(), None)
        .await
        .unwrap();
    let anchor = dup_child(&pool, &mat, &page, "anchor").await;
    settle(&mat).await;
    // `+` items are plain blocks, so a block's only rows are its property lines.
    let text = "+ a\n  priority:: high\n+ b\n  due:: tomorrow\n+ c\n  Priority:: 1\n  \
                reviewer:: Alice\n+ d\n  key:: \n";

    let pasted = paste_blocks_inner(&pool, DEV, &mat, anchor.clone(), paste_text(text), None)
        .await
        .unwrap();
    settle(&mat).await;

    assert_eq!(
        pasted.warnings.len(),
        2,
        "one per refused line: {:?}",
        pasted.warnings
    );
    assert!(
        pasted.warnings[0].contains("`priority:: high`"),
        "{:?}",
        pasted.warnings
    );
    assert!(
        pasted.warnings[1].contains("`due:: tomorrow`"),
        "{:?}",
        pasted.warnings
    );
    let contents: Vec<String> = dup_children(&pool, &page)
        .await
        .into_iter()
        .map(|(_, content)| content)
        .collect();
    assert_eq!(
        contents,
        [
            "anchor",
            "a\npriority:: high",
            "b\ndue:: tomorrow",
            "c",
            "d\nkey:: "
        ]
    );
    let ids = child_ids(&pool, &page).await;
    assert_eq!(
        dup_storage(&pool, &ids[1]).await,
        vec!["columns todo=None priority=None scheduled=None due=None"]
    );
    assert_eq!(
        dup_storage(&pool, &ids[3]).await,
        vec![
            r#"columns todo=None priority=Some("1") scheduled=None due=None"#.to_owned(),
            reviewer_row(&alice),
        ]
    );
}

/// Copy → paste keeps a repeating task repeating: the clipboard
/// writes the rule's lines and the paste reads them.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn copy_then_paste_keeps_a_repeating_task_repeating() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let page = dup_page(&pool, &mat, "Copy").await;
    let task = repeating_task(&pool, &mat, &page).await;
    let copied = get_blocks_source_inner(&pool, vec![task.clone()], true)
        .await
        .unwrap();

    let pasted = paste_blocks_inner(&pool, DEV, &mat, task.clone(), paste_text(&copied), None)
        .await
        .unwrap();
    settle(&mat).await;

    assert!(pasted.warnings.is_empty(), "{:?}", pasted.warnings);
    let copy = &pasted.blocks[0].id;
    assert_ne!(copy, &task);
    let stored = dup_storage(&pool, copy).await;
    assert_eq!(
        stored,
        vec![
            r#"columns todo=Some("TODO") priority=None scheduled=None due=None"#.to_owned(),
            RULE_ROWS[0].to_owned(),
            RULE_ROWS[1].to_owned(),
            RULE_ROWS[2].to_owned(),
        ],
        "the copy carries the rule, not the original's occurrence"
    );
}

const NO_COLUMNS: &str = "columns todo=None priority=None scheduled=None due=None";

/// The row a `- ` line stores: a Markdown file's `- x` is a bulleted block
/// (decision 1, #6277).
const BULLET_ROW: &str = r#"listStyle text=Some("bullet") num=None date=None ref=None bool=None"#;

/// The page titled `title`'s first block's text, and how many blocks it has.
async fn top_of(pool: &SqlitePool, title: &str) -> (String, usize) {
    let blocks = dup_children(pool, &page_titled(pool, title).await).await;
    (blocks[0].1.clone(), blocks.len())
}

/// A front-matter value its definition refuses is kept as text in the page's
/// first block, with a warning naming it, and the rest of the file imports. A
/// key with no value has nothing to keep.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn import_markdown_keeps_a_refused_front_matter_value_as_text() {
    let (pool, dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    ensure_test_space(&pool).await;
    mark_block_as_space(&pool, TEST_SPACE_ID).await;
    ensure_test_space_with_defs(&pool).await;
    let md = "---\npriority: 99\nStatus: active\ndue_date:\neffort: [big, huge]\n\
              reviewer: \"[[Nobody]]\"\n---\n- body\n";
    create_test_property_def(&pool, "effort".into(), "number".into(), None)
        .await
        .unwrap();
    create_test_property_def(&pool, "reviewer".into(), "ref".into(), None)
        .await
        .unwrap();

    let result = import(&pool, &mat, dir.path(), md, "Front.md").await;

    assert_eq!(result.blocks_created, 2);
    assert_eq!(
        top_of(&pool, "Front").await,
        (
            "priority: 99\neffort: big, huge\nreviewer: \\[[Nobody]]".to_owned(),
            2
        )
    );
    let kept: Vec<&str> = result
        .warnings
        .iter()
        .filter_map(|w| {
            w.strip_prefix("front matter `")?
                .split_once("` was kept as text: ")
        })
        .map(|(line, _)| line)
        .collect();
    assert_eq!(
        kept,
        ["priority: 99", "effort: big, huge", "reviewer: [[Nobody]]"],
        "{:?}",
        result.warnings
    );
    let page = page_titled(&pool, "Front").await;
    let stored = dup_storage(&pool, &page).await;
    assert_eq!(stored[0], NO_COLUMNS, "the page has no priority");
    assert!(
        stored.contains(
            &r#"status text=Some("active") num=None date=None ref=None bool=None"#.to_owned()
        ),
        "a key folds in front matter too: {stored:?}"
    );
}

/// A Logseq page's leading `key::` lines are its properties, so a refused one
/// is kept at the top too, and the block a `collapsed::` line folds is still
/// that block with the text before it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_logseq_pages_refused_property_is_kept_above_its_folded_block() {
    let (pool, dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    ensure_test_space(&pool).await;
    mark_block_as_space(&pool, TEST_SPACE_ID).await;
    let md = "priority:: urgent\n\n- folded\n  collapsed:: true\n\t- child\n";

    let result = import_markdown_with_progress(
        &pool,
        DEV,
        &mat,
        dir.path(),
        md.into(),
        Some("Graph.md".into()),
        TEST_SPACE_ID.into(),
        agaric_engine::import::ImportDialect::LogseqOrg,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;

    let page = page_titled(&pool, "Graph").await;
    let blocks = dup_children(&pool, &page).await;
    let texts: Vec<&str> = blocks.iter().map(|(_, text)| text.as_str()).collect();
    assert_eq!(texts, ["priority: urgent", "folded"]);
    assert_eq!(result.collapsed, [blocks[1].0.clone()]);
}

/// A value is one of its key's options whatever its case.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_option_is_read_ignoring_case() {
    let (pool, dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    ensure_test_space(&pool).await;
    mark_block_as_space(&pool, TEST_SPACE_ID).await;
    ensure_test_space_with_defs(&pool).await;
    let md = "---\nstatus: Done\n---\n- body\n  status:: ACTIVE\n";

    let result = import(&pool, &mat, dir.path(), md, "Case.md").await;

    assert_eq!(result.warnings, Vec::<String>::new());
    let page = page_titled(&pool, "Case").await;
    let body = child_ids(&pool, &page).await.remove(0);
    for (block, value) in [(&page, "done"), (&body, "active")] {
        let stored = dup_storage(&pool, block).await;
        let row = format!(r#"status text=Some("{value}") num=None date=None ref=None bool=None"#);
        assert!(stored.contains(&row), "{stored:?}");
    }
}

/// A front-matter name with spaces is the key with hyphens, and a line no
/// property can hold is kept as text at the top, its list with it, each named
/// in a warning.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn front_matter_names_with_spaces_are_keys_and_unread_lines_are_text() {
    let (pool, dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    ensure_test_space(&pool).await;
    mark_block_as_space(&pool, TEST_SPACE_ID).await;
    let md = "---\nwriter: Ana\naño: 2020\nReading  time: 12\nfecha límite:\n  - mayo\n\
              - junio\nCreated at: Monday\nwriter: Eva\nmeta: {a: 1}\npriority: 99\n---\nbody\n";

    let result = import(&pool, &mat, dir.path(), md, "Nota.md").await;

    assert_eq!(
        top_of(&pool, "Nota").await,
        (
            "año: 2020\nfecha límite:\n  - mayo\n- junio\nCreated at: Monday\nwriter: Eva\n\
             meta: {a: 1}\npriority: 99"
                .to_owned(),
            2
        )
    );
    let page = page_titled(&pool, "Nota").await;
    let stored = dup_storage(&pool, &page).await;
    for (key, value) in [("writer", "Ana"), ("Reading-time", "12")] {
        let row = format!(r#"{key} text=Some("{value}") num=None date=None ref=None bool=None"#);
        assert!(stored.contains(&row), "{stored:?}");
    }
    for line in [
        "año: 2020",
        "fecha límite:",
        "Created at: Monday",
        "meta: {a: 1}",
        "priority: 99",
    ] {
        let named = result
            .warnings
            .iter()
            .filter(|w| w.starts_with(&format!("front matter `{line}` was kept as text: ")));
        assert_eq!(named.count(), 1, "`{line}` in {:?}", result.warnings);
    }
    assert!(
        result.warnings.contains(
            &"frontmatter key 'writer' appears more than once; keeping the first value, and the \
              other as text"
                .to_owned()
        ),
        "{:?}",
        result.warnings
    );
}
