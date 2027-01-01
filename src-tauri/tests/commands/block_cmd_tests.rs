use crate::prelude::*;
use agaric_engine::draft;
use agaric_engine::loro::doc_key::doc_of;
use agaric_lib::soft_delete;

/// Exercise the production bytes-ingest path while allowing older domain
/// fixtures to keep preparing deterministic files under the test app-data
/// directory. The caller-supplied path is read only by this test helper; the
/// production command always generates its own `attachments/<ULID>` path.
#[allow(clippy::too_many_arguments)]
async fn add_attachment_for_test(
    pool: &SqlitePool,
    device_id: &str,
    materializer: &Materializer,
    app_data_dir: &std::path::Path,
    block_id: BlockId,
    filename: String,
    mime_type: String,
    size_bytes: i64,
    fs_path: String,
    _precomputed_hash: Option<String>,
) -> Result<AttachmentRow, AppError> {
    let source_path = app_data_dir.join(fs_path);
    let bytes = tokio::fs::read(&source_path).await?;
    let actual_size = i64::try_from(bytes.len()).unwrap_or(i64::MAX);
    // This is a FIXTURE consistency assertion, not a guard. It used to
    // return an `AppError::Validation` carrying production's exact "attachment
    // size mismatch" wording, which meant a future size-mismatch test routed
    // through this helper would have asserted against the helper's own copy and
    // passed with the production guard deleted. Panicking with harness-specific
    // wording makes that impossible: the only way to observe a size-mismatch
    // *error* is to reach the real `verify_written_attachment`.
    assert_eq!(
        actual_size,
        size_bytes,
        "add_attachment_for_test fixture bug: {} declares {size_bytes} bytes but holds {actual_size}",
        source_path.display()
    );
    let result = add_attachment_with_bytes_inner(
        pool,
        device_id,
        materializer,
        app_data_dir,
        block_id,
        filename,
        mime_type,
        bytes,
    )
    .await;
    if let Ok(row) = &result {
        let stored_path = app_data_dir.join(&row.fs_path);
        if stored_path != source_path {
            tokio::fs::remove_file(source_path).await?;
        }
    }
    result
}

// ======================================================================
// create_block
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_block_returns_correct_fields_and_persists() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let resp = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "hello world".into(),
        None,
        Some(0),
    )
    .await
    .unwrap();

    assert_eq!(resp.block_type, "content", "block_type should match input");
    assert_eq!(
        resp.content,
        Some("hello world".into()),
        "content should match input"
    );
    assert!(resp.parent_id.is_none(), "top-level block has no parent");
    // Index 0 (first child) ⇒ provisional dense 1-based rank 1.
    assert_eq!(resp.position, Some(1), "index 0 ⇒ position 1");
    assert!(resp.deleted_at.is_none(), "new block should not be deleted");

    // Verify persistence in DB via direct query
    let row = get_block_inner(&pool, resp.id.clone()).await.unwrap();
    assert_eq!(row.id, resp.id, "DB row should match response ID");
    assert_eq!(
        row.block_type, "content",
        "DB block_type should be persisted"
    );
    assert_eq!(
        row.content,
        Some("hello world".into()),
        "DB content should be persisted"
    );
    assert_eq!(row.position, Some(1), "DB position should be persisted");
    assert!(
        row.deleted_at.is_none(),
        "DB row should not be soft-deleted"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_block_generates_valid_ulid() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let resp = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "test".into(),
        None,
        None,
    )
    .await
    .unwrap();

    assert_eq!(
        resp.id.as_str().len(),
        26,
        "ULID should be 26 Crockford base32 characters"
    );
    assert!(
        resp.id.as_str().chars().all(|c| c.is_ascii_alphanumeric()),
        "ULID should only contain alphanumeric characters"
    );
    assert!(
        BlockId::from_string(resp.id.as_str()).is_ok(),
        "response ID should parse as a valid ULID"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_block_with_parent_sets_parent_id() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let parent = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "parent".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();

    settle(&mat).await;

    let child = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "child".into(),
        Some(parent.id.clone()),
        Some(1),
    )
    .await
    .unwrap();

    assert_eq!(
        child.parent_id,
        Some(parent.id),
        "child.parent_id should match parent's ID"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_block_nonexistent_parent_returns_not_found() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let result = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "child".into(),
        Some("NONEXISTENT_PARENT".into()),
        Some(1),
    )
    .await;

    assert!(
        matches!(result, Err(AppError::NotFound(_))),
        "should return NotFound for nonexistent parent"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_block_deleted_parent_returns_not_found() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let parent = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "parent".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();

    mat.flush_background().await.unwrap();

    delete_block_inner(&pool, DEV, &mat, parent.id.clone())
        .await
        .unwrap();

    mat.flush_background().await.unwrap();

    let result = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "child".into(),
        Some(parent.id),
        Some(1),
    )
    .await;

    assert!(
        matches!(result, Err(AppError::NotFound(_))),
        "should return NotFound for deleted parent"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_block_under_tag_parent_returns_validation_error() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    insert_block(&pool, "CB_TAG_PAR", "tag", "urgent", None, Some(1)).await;

    let result = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "child".into(),
        Some("CB_TAG_PAR".into()),
        Some(1),
    )
    .await;

    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "the tag view is read-only, so a create under a tag should be rejected, got: {result:?}"
    );

    let children: i64 = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM blocks WHERE parent_id = ?",
        "CB_TAG_PAR"
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(children, 0, "the tag should still have no children");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_block_writes_op_to_op_log() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "logged".into(),
        None,
        None,
    )
    .await
    .unwrap();

    let count: i64 = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM op_log WHERE device_id = ? AND op_type = 'create_block'",
        DEV
    )
    .fetch_one(&pool)
    .await
    .unwrap();

    assert_eq!(count, 1, "exactly one create_block op should be logged");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_block_invalid_block_type_returns_validation_error() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let result = create_block_inner(
        &pool,
        DEV,
        &mat,
        "invalid_type".into(),
        "hello".into(),
        None,
        None,
    )
    .await;

    let err = result.unwrap_err();
    assert!(
        matches!(err, AppError::Validation { .. }),
        "should return Validation error, got: {err:?}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_block_all_valid_types_accepted() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    for block_type in &["content", "tag", "page"] {
        let resp = create_block_inner(
            &pool,
            DEV,
            &mat,
            block_type.to_string(),
            format!("test {block_type}"),
            None,
            None,
        )
        .await;

        assert!(resp.is_ok(), "block_type '{block_type}' should be accepted");
        assert_eq!(
            resp.unwrap().block_type,
            *block_type,
            "returned block_type should match"
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_block_with_empty_content_succeeds() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let resp = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        String::new(),
        None,
        None,
    )
    .await
    .unwrap();

    assert_eq!(
        resp.content,
        Some(String::new()),
        "empty content should be stored as-is"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_block_with_unicode_content_preserves_text() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let unicode_content = "Hello 世界! 🌍 Ñoño café résumé";
    let resp = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        unicode_content.into(),
        None,
        None,
    )
    .await
    .unwrap();

    assert_eq!(
        resp.content,
        Some(unicode_content.into()),
        "unicode content should be preserved exactly"
    );

    // Also verify round-trip through DB
    let row = get_block_inner(&pool, resp.id).await.unwrap();
    assert_eq!(
        row.content,
        Some(unicode_content.into()),
        "DB should preserve unicode content"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_block_rejects_oversized_content() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let oversized = "x".repeat(MAX_CONTENT_LENGTH + 1);
    let result =
        create_block_inner(&pool, DEV, &mat, "content".into(), oversized, None, None).await;

    let err = result.unwrap_err();
    assert!(
        matches!(err, AppError::Validation { .. }),
        "should return Validation error for oversized content, got: {err:?}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_block_accepts_content_at_max_length() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let at_limit = "x".repeat(MAX_CONTENT_LENGTH);
    let result = create_block_inner(&pool, DEV, &mat, "content".into(), at_limit, None, None).await;

    assert!(
        result.is_ok(),
        "content of exactly MAX_CONTENT_LENGTH bytes should be accepted, got: {:?}",
        result.unwrap_err()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_block_index_zero_creates_as_first_child() {
    // `index` is a 0-based sibling slot. Slot 0 ("first child") is valid
    // — the old "position must be positive" rejection is gone. The optimistic
    // write carries the provisional dense 1-based rank = index + 1.
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let resp = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "hello".into(),
        None,
        Some(0),
    )
    .await
    .unwrap();

    assert_eq!(
        resp.position,
        Some(1),
        "index 0 (first child) ⇒ provisional dense rank 1"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_block_negative_index_clamps_to_first() {
    // A stray negative `index` is silently clamped to 0 (first child)
    // rather than rejected — the old "position must be positive" error is gone.
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let resp = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "hello".into(),
        None,
        Some(-1),
    )
    .await
    .unwrap();

    assert_eq!(
        resp.position,
        Some(1),
        "negative index clamps to 0 ⇒ provisional dense rank 1"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_block_huge_index_lands_at_the_end() {
    // #400: `index` is a slot, so an absurdly large one is the end, not an
    // overflow or a refusal.
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let resp = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "hello".into(),
        None,
        Some(agaric_store::pagination::NULL_POSITION_SENTINEL),
    )
    .await
    .expect("a huge slot index clamps to the end, it is not rejected (#400)");

    assert_eq!(resp.position, Some(1), "the only block");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_block_huge_index_clamps_below_sentinel() {
    // #400 supersedes #383: `new_index` is a 0-based slot, so a move can no
    // longer be rejected for targeting the sentinel. An absurd slot must clamp
    // gracefully (no overflow) and the provisional `new_position` must stay
    // strictly below NULL_POSITION_SENTINEL.
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    insert_block(&pool, "MV_SENT_PAR", "page", "parent", None, Some(1)).await;
    insert_block(
        &pool,
        "MV_SENT_CHD",
        "content",
        "child",
        Some("MV_SENT_PAR"),
        Some(1),
    )
    .await;

    let resp = move_block_inner(
        &pool,
        DEV,
        &mat,
        "MV_SENT_CHD".into(),
        None,
        agaric_store::pagination::NULL_POSITION_SENTINEL,
    )
    .await
    .expect("a huge slot index clamps to the end, it is not rejected (#400)");

    assert_eq!(
        resp.new_position,
        agaric_store::pagination::NULL_POSITION_SENTINEL - 1,
        "provisional new_position must be clamped to exactly NULL_POSITION_SENTINEL - 1, got {}",
        resp.new_position
    );
}

// ======================================================================
// `create_block_inner_with_space` (IPC tightening)
// ======================================================================
//
// The IPC `create_block` Tauri command delegates to
// `create_block_inner_with_space`, which enforces the
// "every page belongs to a space" invariant at the IPC boundary so a
// misbehaving frontend (e.g. a stale `createBlock({ blockType: 'page' })`
// callsite) cannot leak unscoped pages into the materialized state.

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_block_with_page_and_space_id_is_one_op_7901() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    agaric_lib::spaces::bootstrap_spaces_for_test(&pool, DEV)
        .await
        .unwrap();

    let before_ops: i64 = sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM op_log")
        .fetch_one(&pool)
        .await
        .unwrap();

    let block = create_block_inner_with_space(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Hello space".into(),
        None,
        None,
        &SpaceScope::Active(SpaceId::from_trusted(
            agaric_lib::spaces::bootstrap::SPACE_PERSONAL_ULID,
        )),
        // Server-generated id (test).
        None,
    )
    .await
    .expect("create_block(page, spaceId=Personal) must succeed");

    assert_eq!(block.block_type, "page");
    assert_eq!(block.content.as_deref(), Some("Hello space"));
    assert_eq!(
        block
            .page_id
            .as_ref()
            .map(agaric_core::ulid::BlockId::as_str),
        Some(block.id.as_str()),
        "page block must materialize page_id = self"
    );

    let after_ops: i64 = sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM op_log")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(after_ops - before_ops, 1, "the create names the space");

    let space_ref: Option<String> =
        sqlx::query_scalar::<_, Option<String>>("SELECT space_id FROM blocks WHERE id = ?")
            .bind(&block.id)
            .fetch_optional(&pool)
            .await
            .unwrap()
            .flatten();
    assert_eq!(
        space_ref.as_deref(),
        Some(agaric_lib::spaces::bootstrap::SPACE_PERSONAL_ULID),
        "space_id must point at the Personal space"
    );

    // The page must surface from `list_blocks(blockType='page', spaceId=Personal)` —
    // the very pagination path PageBrowser uses. Without the space property
    // It would silently disappear (root cause).
    assign_all_to_test_space(&pool).await;
    let page = list_blocks_inner(
        &pool,
        None,
        Some("page".into()),
        None, // tag_id
        None, // agenda_date
        None, // agenda_date_start
        None, // agenda_date_end
        None, // agenda_source
        None, // exclude_todo_states
        None, // cursor
        None, // limit
        agaric_lib::spaces::bootstrap::SPACE_PERSONAL_ULID.to_string(),
    )
    .await
    .unwrap();
    assert!(
        page.items.iter().any(|b| b.id == block.id.as_str()),
        "newly-created page must surface in scoped list_blocks(page, Personal); got {} items",
        page.items.len(),
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_block_non_page_ignores_space_id() {
    // Other block types pass through to `create_block_inner` unchanged
    // — `space_id` (when supplied) is ignored, no validation error.
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    agaric_lib::spaces::bootstrap_spaces_for_test(&pool, DEV)
        .await
        .unwrap();

    // First create a page parent so the content block has somewhere to go.
    let page = create_block_inner_with_space(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Parent".into(),
        None,
        None,
        &SpaceScope::Active(SpaceId::from_trusted(
            agaric_lib::spaces::bootstrap::SPACE_PERSONAL_ULID,
        )),
        // Server-generated id (test).
        None,
    )
    .await
    .unwrap();

    // Content blocks ignore `scope`.
    let block = create_block_inner_with_space(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "child".into(),
        Some(page.id.clone()),
        None,
        &test_space_scope(),
        // Server-generated id (test).
        None,
    )
    .await
    .expect("content block create must succeed");
    assert_eq!(block.block_type, "content");
    assert_eq!(block.content.as_deref(), Some("child"));
}

// ----------------------------------------------------------------------
// A tag name is unique per space at creation, mirroring the page
// title rule: the header's "Create" and the `#name` input rule must
// land on ONE tag, whichever cache each of them consulted.
// ----------------------------------------------------------------------

async fn create_tag(
    pool: &SqlitePool,
    mat: &Materializer,
    name: &str,
    space_ulid: &str,
) -> BlockRow {
    create_block_inner_with_space(
        pool,
        DEV,
        mat,
        "tag".into(),
        name.into(),
        None,
        None,
        &SpaceScope::Active(SpaceId::from_trusted(space_ulid)),
        None,
    )
    .await
    .expect("create tag in space")
}

async fn count_ops(pool: &SqlitePool) -> i64 {
    sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM op_log")
        .fetch_one(pool)
        .await
        .unwrap()
}

/// Live tag rows whose name folds (ASCII) to `name`, as `(id, space_id)`.
async fn live_tags_named(pool: &SqlitePool, name: &str) -> Vec<(String, Option<String>)> {
    sqlx::query_as::<_, (String, Option<String>)>(
        "SELECT id, space_id FROM blocks \
         WHERE block_type = 'tag' AND deleted_at IS NULL AND content = ? COLLATE NOCASE \
         ORDER BY id",
    )
    .bind(name)
    .fetch_all(pool)
    .await
    .unwrap()
}

/// A live tag already named `content` in the space — under the engine's
/// normalized identity, so a case variant too — is the answer: the existing
/// row back, no new row, no new op.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_block_tag_resolves_to_existing_name_in_same_space_5236() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    agaric_lib::spaces::bootstrap_spaces_for_test(&pool, DEV)
        .await
        .unwrap();
    let personal = agaric_lib::spaces::bootstrap::SPACE_PERSONAL_ULID;

    let first = create_tag(&pool, &mat, "project", personal).await;
    settle(&mat).await;
    let ops_before = count_ops(&pool).await;

    let second = create_tag(&pool, &mat, "Project", personal).await;

    assert_eq!(
        second.id, first.id,
        "same name in the same space resolves to the existing tag"
    );
    assert_eq!(
        second.content.as_deref(),
        Some("project"),
        "the existing tag's own spelling comes back, not the request's"
    );
    assert_eq!(
        count_ops(&pool).await,
        ops_before,
        "resolving appends no op"
    );
    assert_eq!(
        live_tags_named(&pool, "project").await,
        vec![(first.id.to_string(), Some(personal.to_owned()))],
        "exactly one live `project` tag exists"
    );
}

/// Uniqueness is per space: the same name in another space is a second tag,
/// each stamped with its own space.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_block_tag_same_name_in_other_space_creates_5236() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    agaric_lib::spaces::bootstrap_spaces_for_test(&pool, DEV)
        .await
        .unwrap();
    let personal = agaric_lib::spaces::bootstrap::SPACE_PERSONAL_ULID;
    let work = agaric_lib::spaces::bootstrap::SPACE_WORK_ULID;

    let in_personal = create_tag(&pool, &mat, "todo", personal).await;
    settle(&mat).await;
    let in_work = create_tag(&pool, &mat, "todo", work).await;

    assert_ne!(
        in_work.id, in_personal.id,
        "a cross-space name pair is two tags"
    );
    assert_eq!(
        live_tags_named(&pool, "todo").await,
        vec![
            (in_personal.id.to_string(), Some(personal.to_owned())),
            (in_work.id.to_string(), Some(work.to_owned())),
        ],
        "one live `todo` per space, each in its own space"
    );
}

/// Only LIVE tags hold a name: after the tag is soft-deleted the name is free
/// again and a create makes a fresh tag.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_block_tag_reuses_name_of_deleted_tag_5236() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    agaric_lib::spaces::bootstrap_spaces_for_test(&pool, DEV)
        .await
        .unwrap();
    let personal = agaric_lib::spaces::bootstrap::SPACE_PERSONAL_ULID;

    let first = create_tag(&pool, &mat, "project", personal).await;
    settle(&mat).await;
    delete_block_inner(&pool, DEV, &mat, first.id.clone())
        .await
        .expect("delete the tag");
    settle(&mat).await;

    let second = create_tag(&pool, &mat, "project", personal).await;

    assert_ne!(second.id, first.id, "a deleted tag does not hold its name");
    assert_eq!(
        live_tags_named(&pool, "project").await,
        vec![(second.id.to_string(), Some(personal.to_owned()))],
        "the fresh tag is the only live `project`"
    );
}

// ----------------------------------------------------------------------
// The same per-space tag-name rule on rename and restore: either one
// leaving two live tags under one normalized name hides one of them from the
// tags cache, so both are refused with `DuplicatePageTitle`.
// ----------------------------------------------------------------------

fn assert_duplicate_name_refusal<T: std::fmt::Debug>(result: Result<T, AppError>) {
    let err = result.expect_err("a duplicate tag name or page title in the space must be refused");
    assert_eq!(
        err.validation_code(),
        Some(agaric_core::error::ValidationCode::DuplicatePageTitle),
        "refusal must carry the DuplicatePageTitle code; got: {err:?}"
    );
}

async fn is_deleted(pool: &SqlitePool, id: &BlockId) -> bool {
    sqlx::query_scalar::<_, Option<i64>>("SELECT deleted_at FROM blocks WHERE id = ?")
        .bind(id.as_str())
        .fetch_one(pool)
        .await
        .unwrap()
        .is_some()
}

/// A tag in `space_ulid` named `name`, soft-deleted; returns it and its
/// `deleted_at` (the restore ref).
async fn trashed_tag(
    pool: &SqlitePool,
    mat: &Materializer,
    name: &str,
    space_ulid: &str,
) -> (BlockId, i64) {
    let tag = create_tag(pool, mat, name, space_ulid).await;
    settle(mat).await;
    let deleted = delete_block_inner(pool, DEV, mat, tag.id.clone())
        .await
        .expect("delete the tag");
    settle(mat).await;
    (tag.id, deleted.deleted_at)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn edit_block_rejects_tag_rename_onto_live_tag_name_5281() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    agaric_lib::spaces::bootstrap_spaces_for_test(&pool, DEV)
        .await
        .unwrap();
    let personal = agaric_lib::spaces::bootstrap::SPACE_PERSONAL_ULID;
    let _meeting = create_tag(&pool, &mat, "meeting", personal).await;
    let notes = create_tag(&pool, &mat, "notes", personal).await;
    settle(&mat).await;
    let ops_before = count_ops(&pool).await;

    let result = edit_block_inner(&pool, DEV, &mat, notes.id.clone(), "meeting".into()).await;
    assert_eq!(
        result.as_ref().err().map(ToString::to_string).as_deref(),
        Some("Validation error: a tag named 'meeting' already exists in this space")
    );
    assert_duplicate_name_refusal(result);

    assert_eq!(
        page_content(&pool, &notes.id).await.as_deref(),
        Some("notes")
    );
    assert_eq!(
        count_ops(&pool).await,
        ops_before,
        "a refusal appends no op"
    );
}

/// The identity is `normalize_tag_name`, so a case variant is the same name.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn edit_block_rejects_tag_rename_onto_case_variant_5281() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    agaric_lib::spaces::bootstrap_spaces_for_test(&pool, DEV)
        .await
        .unwrap();
    let personal = agaric_lib::spaces::bootstrap::SPACE_PERSONAL_ULID;
    let _meeting = create_tag(&pool, &mat, "meeting", personal).await;
    let notes = create_tag(&pool, &mat, "notes", personal).await;
    settle(&mat).await;

    assert_duplicate_name_refusal(
        edit_block_inner(&pool, DEV, &mat, notes.id.clone(), "Meeting".into()).await,
    );

    assert_eq!(
        page_content(&pool, &notes.id).await.as_deref(),
        Some("notes")
    );
}

/// The tag being renamed is not its own clash.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn edit_block_allows_tag_rename_to_case_variant_of_itself_5281() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    agaric_lib::spaces::bootstrap_spaces_for_test(&pool, DEV)
        .await
        .unwrap();
    let personal = agaric_lib::spaces::bootstrap::SPACE_PERSONAL_ULID;
    let meeting = create_tag(&pool, &mat, "meeting", personal).await;
    settle(&mat).await;

    edit_block_inner(&pool, DEV, &mat, meeting.id.clone(), "Meeting".into())
        .await
        .expect("a tag may be renamed to a case variant of its own name");

    assert_eq!(
        page_content(&pool, &meeting.id).await.as_deref(),
        Some("Meeting")
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn edit_block_allows_tag_name_held_in_other_space_5281() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    agaric_lib::spaces::bootstrap_spaces_for_test(&pool, DEV)
        .await
        .unwrap();
    let personal = agaric_lib::spaces::bootstrap::SPACE_PERSONAL_ULID;
    let work = agaric_lib::spaces::bootstrap::SPACE_WORK_ULID;
    let _meeting = create_tag(&pool, &mat, "meeting", personal).await;
    let notes = create_tag(&pool, &mat, "notes", work).await;
    settle(&mat).await;

    edit_block_inner(&pool, DEV, &mat, notes.id.clone(), "meeting".into())
        .await
        .expect("a cross-space tag-name pair is legitimate");

    assert_eq!(
        page_content(&pool, &notes.id).await.as_deref(),
        Some("meeting")
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn edit_block_allows_tag_name_held_only_by_trashed_tag_5281() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    agaric_lib::spaces::bootstrap_spaces_for_test(&pool, DEV)
        .await
        .unwrap();
    let personal = agaric_lib::spaces::bootstrap::SPACE_PERSONAL_ULID;
    let _trashed = trashed_tag(&pool, &mat, "meeting", personal).await;
    let notes = create_tag(&pool, &mat, "notes", personal).await;
    settle(&mat).await;

    edit_block_inner(&pool, DEV, &mat, notes.id.clone(), "meeting".into())
        .await
        .expect("a trashed tag does not hold its name");

    assert_eq!(
        page_content(&pool, &notes.id).await.as_deref(),
        Some("meeting")
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_block_rejects_tag_whose_name_a_live_tag_holds_5281() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    agaric_lib::spaces::bootstrap_spaces_for_test(&pool, DEV)
        .await
        .unwrap();
    let personal = agaric_lib::spaces::bootstrap::SPACE_PERSONAL_ULID;
    let (trashed, deleted_at) = trashed_tag(&pool, &mat, "meeting", personal).await;
    let _live = create_tag(&pool, &mat, "Meeting", personal).await;
    settle(&mat).await;
    let ops_before = count_ops(&pool).await;

    assert_duplicate_name_refusal(
        restore_block_inner(&pool, DEV, &mat, trashed.clone(), deleted_at).await,
    );

    assert!(
        is_deleted(&pool, &trashed).await,
        "the tag stays in the trash"
    );
    assert_eq!(
        count_ops(&pool).await,
        ops_before,
        "a refusal appends no op"
    );
}

/// The batch is atomic: one clashing tag refuses the whole call, so the other
/// listed block stays in the trash too.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_blocks_by_ids_rejects_tag_whose_name_a_live_tag_holds_5281() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    agaric_lib::spaces::bootstrap_spaces_for_test(&pool, DEV)
        .await
        .unwrap();
    let personal = agaric_lib::spaces::bootstrap::SPACE_PERSONAL_ULID;
    let (bystander, _) = trashed_tag(&pool, &mat, "notes", personal).await;
    let (trashed, _) = trashed_tag(&pool, &mat, "meeting", personal).await;
    let _live = create_tag(&pool, &mat, "meeting", personal).await;
    settle(&mat).await;
    let ops_before = count_ops(&pool).await;

    assert_duplicate_name_refusal(
        restore_blocks_by_ids_inner(&pool, DEV, &mat, vec![bystander.clone(), trashed.clone()])
            .await,
    );

    assert!(is_deleted(&pool, &bystander).await, "nothing is restored");
    assert!(is_deleted(&pool, &trashed).await, "nothing is restored");
    assert_eq!(
        count_ops(&pool).await,
        ops_before,
        "a refusal appends no op"
    );
}

/// Two trashed tags of one name revived by ONE batch would collide with each
/// other, though no live tag holds the name beforehand.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_blocks_by_ids_rejects_two_same_name_tags_in_one_batch_5281() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    agaric_lib::spaces::bootstrap_spaces_for_test(&pool, DEV)
        .await
        .unwrap();
    let personal = agaric_lib::spaces::bootstrap::SPACE_PERSONAL_ULID;
    let (first, _) = trashed_tag(&pool, &mat, "meeting", personal).await;
    let (second, _) = trashed_tag(&pool, &mat, "meeting", personal).await;

    assert_duplicate_name_refusal(
        restore_blocks_by_ids_inner(&pool, DEV, &mat, vec![first.clone(), second.clone()]).await,
    );

    assert!(is_deleted(&pool, &first).await, "nothing is restored");
    assert!(is_deleted(&pool, &second).await, "nothing is restored");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_tag_without_a_live_namesake_succeeds_5281() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    agaric_lib::spaces::bootstrap_spaces_for_test(&pool, DEV)
        .await
        .unwrap();
    let personal = agaric_lib::spaces::bootstrap::SPACE_PERSONAL_ULID;
    let work = agaric_lib::spaces::bootstrap::SPACE_WORK_ULID;
    let (single, deleted_at) = trashed_tag(&pool, &mat, "meeting", personal).await;
    let (batched, _) = trashed_tag(&pool, &mat, "notes", personal).await;
    let _elsewhere = create_tag(&pool, &mat, "meeting", work).await;
    settle(&mat).await;

    restore_block_inner(&pool, DEV, &mat, single.clone(), deleted_at)
        .await
        .expect("a namesake in another space does not block a restore");
    restore_blocks_by_ids_inner(&pool, DEV, &mat, vec![batched.clone()])
        .await
        .expect("no live namesake, no refusal");

    assert!(!is_deleted(&pool, &single).await);
    assert!(!is_deleted(&pool, &batched).await);
}

// ----------------------------------------------------------------------
// A new tag name holds no whitespace: a create or a rename onto
// one is refused with `TagNameWhitespace`, and a tag named before the rule
// keeps resolving, restoring and undoing under its name.
// ----------------------------------------------------------------------

fn assert_spaced_tag_name_refusal<T: std::fmt::Debug>(result: Result<T, AppError>, name: &str) {
    let err = result.expect_err("a tag name holding whitespace must be refused");
    assert_eq!(
        err.validation_code(),
        Some(agaric_core::error::ValidationCode::TagNameWhitespace),
        "refusal of {name:?} must carry the TagNameWhitespace code; got: {err:?}"
    );
}

/// A tag named `name` in `space_ulid` as one from before the rule: made by
/// the plain create, which runs no name rule, and stamped into the space.
async fn tag_named_before_the_rule(
    pool: &SqlitePool,
    mat: &Materializer,
    name: &str,
    space_ulid: &str,
) -> BlockId {
    let tag = create_block_inner(pool, DEV, mat, "tag".into(), name.into(), None, None)
        .await
        .expect("create the tag");
    assign_to_space(pool, tag.id.as_str(), space_ulid).await;
    settle(mat).await;
    tag.id
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_tag_refuses_a_name_holding_whitespace_6278() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    agaric_lib::spaces::bootstrap_spaces_for_test(&pool, DEV)
        .await
        .unwrap();
    let personal = agaric_lib::spaces::bootstrap::SPACE_PERSONAL_ULID;
    let ops_before = count_ops(&pool).await;

    for name in ["deep work", "deep\twork", "deep\u{a0}work", "deep "] {
        let result = create_block_inner_with_space(
            &pool,
            DEV,
            &mat,
            "tag".into(),
            name.into(),
            None,
            None,
            &SpaceScope::Active(SpaceId::from_trusted(personal)),
            None,
        )
        .await;
        assert_spaced_tag_name_refusal(result, name);
        assert_eq!(
            live_tags_named(&pool, name).await,
            Vec::new(),
            "a refused create makes no tag named {name:?}"
        );
    }
    assert_eq!(
        count_ops(&pool).await,
        ops_before,
        "a refusal appends no op"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn edit_block_refuses_a_tag_rename_holding_whitespace_6278() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    agaric_lib::spaces::bootstrap_spaces_for_test(&pool, DEV)
        .await
        .unwrap();
    let personal = agaric_lib::spaces::bootstrap::SPACE_PERSONAL_ULID;
    let notes = create_tag(&pool, &mat, "notes", personal).await;
    settle(&mat).await;
    let ops_before = count_ops(&pool).await;

    let result = edit_block_inner(&pool, DEV, &mat, notes.id.clone(), "deep work".into()).await;
    assert_eq!(
        result.as_ref().err().map(ToString::to_string).as_deref(),
        Some("Validation error: the tag name 'deep work' holds whitespace; use '-' instead"),
        "the refusal suggests `-`"
    );
    assert_spaced_tag_name_refusal(result, "deep work");

    assert_eq!(
        page_content(&pool, &notes.id).await.as_deref(),
        Some("notes"),
        "a refused rename keeps the name"
    );
    assert_eq!(
        count_ops(&pool).await,
        ops_before,
        "a refusal appends no op"
    );
}

/// A create of an existing spaced tag's name, in any case, is that tag, and
/// its owner can rename it to the dashed form.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_tag_named_before_the_rule_still_resolves_and_renames_6278() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    agaric_lib::spaces::bootstrap_spaces_for_test(&pool, DEV)
        .await
        .unwrap();
    let personal = agaric_lib::spaces::bootstrap::SPACE_PERSONAL_ULID;
    let old = tag_named_before_the_rule(&pool, &mat, "multi word", personal).await;

    let resolved = create_tag(&pool, &mat, "Multi Word", personal).await;
    assert_eq!(resolved.id, old, "the create resolves to the existing tag");
    assert_eq!(
        live_tags_named(&pool, "Multi Word").await,
        vec![(old.to_string(), Some(personal.to_owned()))],
        "and creates none"
    );

    edit_block_inner(&pool, DEV, &mat, old.clone(), "multi-word".into())
        .await
        .expect("a spaced tag may be renamed to a name without whitespace");
    assert_eq!(
        page_content(&pool, &old).await.as_deref(),
        Some("multi-word"),
        "the rename to the dashed form lands"
    );
}

/// The rule is a create's and a rename's: an undo and a restore bring a tag's
/// own earlier name back.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_tag_named_before_the_rule_undoes_and_restores_6278() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    agaric_lib::spaces::bootstrap_spaces_for_test(&pool, DEV)
        .await
        .unwrap();
    let personal = agaric_lib::spaces::bootstrap::SPACE_PERSONAL_ULID;
    let old = tag_named_before_the_rule(&pool, &mat, "multi word", personal).await;
    edit_block_inner(&pool, DEV, &mat, old.clone(), "multi-word".into())
        .await
        .expect("rename to the dashed form");
    settle(&mat).await;
    let rename = sqlx::query_scalar::<_, i64>(
        "SELECT seq FROM op_log WHERE op_type = 'edit_block' ORDER BY seq DESC LIMIT 1",
    )
    .fetch_one(&pool)
    .await
    .unwrap();

    revert_ops_inner(
        &pool,
        DEV,
        &mat,
        vec![agaric_store::op::OpRef {
            device_id: DEV.into(),
            seq: rename,
        }],
    )
    .await
    .expect("an undo brings the spaced name back");
    assert_eq!(
        page_content(&pool, &old).await.as_deref(),
        Some("multi word"),
        "the undo brings the spaced name back"
    );

    settle(&mat).await;
    let deleted = delete_block_inner(&pool, DEV, &mat, old.clone())
        .await
        .expect("delete the tag");
    settle(&mat).await;
    restore_block_inner(&pool, DEV, &mat, old.clone(), deleted.deleted_at)
        .await
        .expect("a restore brings the spaced tag back");
    assert!(!is_deleted(&pool, &old).await, "the tag is live again");
}

/// A page in `space_ulid` titled `title`, soft-deleted; returns it and its
/// `deleted_at` (the restore ref).
async fn trashed_page(
    pool: &SqlitePool,
    mat: &Materializer,
    title: &str,
    space_ulid: &str,
) -> (BlockId, i64) {
    let page = create_page_in_space_inner(pool, DEV, mat, None, title.into(), space_ulid.into())
        .await
        .expect("create page in space");
    settle(mat).await;
    let deleted = delete_block_inner(pool, DEV, mat, page.clone())
        .await
        .expect("delete the page");
    settle(mat).await;
    (page, deleted.deleted_at)
}

/// Page titles are unique per space too, so restoring a page
/// whose title a live page has taken since is refused the way a tag is. Once
/// the title is free again the same restore goes through.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_block_rejects_page_whose_title_a_live_page_holds_6051() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    agaric_lib::spaces::bootstrap_spaces_for_test(&pool, DEV)
        .await
        .unwrap();
    let personal = agaric_lib::spaces::bootstrap::SPACE_PERSONAL_ULID;
    let (trashed, deleted_at) = trashed_page(&pool, &mat, "Home", personal).await;
    let live = create_page_in_space_inner(&pool, DEV, &mat, None, "Home".into(), personal.into())
        .await
        .unwrap();
    settle(&mat).await;
    let ops_before = count_ops(&pool).await;

    assert_duplicate_name_refusal(
        restore_block_inner(&pool, DEV, &mat, trashed.clone(), deleted_at).await,
    );
    assert!(
        is_deleted(&pool, &trashed).await,
        "the page stays in the trash"
    );
    assert_eq!(
        count_ops(&pool).await,
        ops_before,
        "a refusal appends no op"
    );

    delete_block_inner(&pool, DEV, &mat, live).await.unwrap();
    settle(&mat).await;
    restore_block_inner(&pool, DEV, &mat, trashed.clone(), deleted_at)
        .await
        .expect("with the title free again, the page restores");
    assert!(!is_deleted(&pool, &trashed).await);
}

/// The batch, which "Restore all" drains in chunks, refuses whole: the
/// bystander listed beside the clashing page stays in the trash too.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_blocks_by_ids_rejects_page_whose_title_a_live_page_holds_6051() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    agaric_lib::spaces::bootstrap_spaces_for_test(&pool, DEV)
        .await
        .unwrap();
    let personal = agaric_lib::spaces::bootstrap::SPACE_PERSONAL_ULID;
    let (bystander, _) = trashed_tag(&pool, &mat, "notes", personal).await;
    let (trashed, _) = trashed_page(&pool, &mat, "Home", personal).await;
    let _live = create_page_in_space_inner(&pool, DEV, &mat, None, "Home".into(), personal.into())
        .await
        .unwrap();
    settle(&mat).await;
    let ops_before = count_ops(&pool).await;

    assert_duplicate_name_refusal(
        restore_blocks_by_ids_inner(&pool, DEV, &mat, vec![bystander.clone(), trashed.clone()])
            .await,
    );

    assert!(is_deleted(&pool, &bystander).await, "nothing is restored");
    assert!(is_deleted(&pool, &trashed).await, "nothing is restored");
    assert_eq!(
        count_ops(&pool).await,
        ops_before,
        "a refusal appends no op"
    );
}

// ======================================================================
// edit_block
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn edit_block_updates_content() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let created = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "original".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();

    let edited = edit_block_inner(&pool, DEV, &mat, created.id.clone(), "updated".into())
        .await
        .unwrap();

    assert_eq!(
        edited.content,
        Some("updated".into()),
        "edited content should reflect new value"
    );

    // Verify in DB
    let row = sqlx::query!("SELECT content FROM blocks WHERE id = ?", created.id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        row.content,
        Some("updated".into()),
        "DB content should be updated"
    );
}

/// A content block holding `first`, then edited to `current` as a peer's edit
/// would leave it.
async fn block_edited_under_an_editor(
    pool: &SqlitePool,
    mat: &Materializer,
    first: &str,
    current: &str,
) -> BlockId {
    let created = create_block_inner(
        pool,
        DEV,
        mat,
        "content".into(),
        first.into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    edit_block_inner(pool, DEV, mat, created.id.clone(), current.into())
        .await
        .unwrap();
    created.id
}

async fn stored_and_logged_text(pool: &SqlitePool, id: &BlockId) -> (Option<String>, String) {
    let stored: Option<String> = sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
        .bind(id.as_str())
        .fetch_one(pool)
        .await
        .unwrap();
    let logged: String = sqlx::query_scalar(
        "SELECT json_extract(payload, '$.to_text') FROM op_log \
         WHERE op_type = 'edit_block' ORDER BY seq DESC LIMIT 1",
    )
    .fetch_one(pool)
    .await
    .unwrap();
    (stored, logged)
}

/// An editor that started from text the block no longer holds has its
/// change replayed on the current text: the row, the answer and the op all
/// carry both edits.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn edit_block_rebases_a_stale_edit_onto_the_current_text_6533() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let id = block_edited_under_an_editor(&pool, &mat, "Hello world", "HELLO world").await;

    let edited = edit_block_inner_with_base(
        &pool,
        DEV,
        &mat,
        id.clone(),
        "Hello WORLD".into(),
        Some("Hello world".into()),
    )
    .await
    .unwrap();

    assert_eq!(edited.content.as_deref(), Some("HELLO WORLD"));
    assert_eq!(
        stored_and_logged_text(&pool, &id).await,
        (Some("HELLO WORLD".into()), "HELLO WORLD".into())
    );
}

/// Undoing a rebased edit gives back the text the block held before
/// it, the peer's, not the text the editor started from.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undoing_a_rebased_edit_restores_the_peers_text_6533() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let id = block_edited_under_an_editor(&pool, &mat, "Hello world", "HELLO world").await;
    let edited = capture_op_refs(edit_block_inner_with_base(
        &pool,
        DEV,
        &mat,
        id.clone(),
        "Hello WORLD".into(),
        Some("Hello world".into()),
    ))
    .await
    .unwrap();

    undo_ops_inner(&pool, DEV, &mat, edited.op_refs)
        .await
        .unwrap();

    let stored: Option<String> = sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
        .bind(id.as_str())
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(stored.as_deref(), Some("HELLO world"));
}

/// Changes that share text are not merged: the text sent is written.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn edit_block_writes_an_overlapping_stale_edit_as_sent_6533() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let id = block_edited_under_an_editor(&pool, &mat, "Hello world", "HELLO world").await;

    let edited = edit_block_inner_with_base(
        &pool,
        DEV,
        &mat,
        id.clone(),
        "Help world".into(),
        Some("Hello world".into()),
    )
    .await
    .unwrap();

    assert_eq!(edited.content.as_deref(), Some("Help world"));
    assert_eq!(
        stored_and_logged_text(&pool, &id).await,
        (Some("Help world".into()), "Help world".into())
    );
}

/// The length cap applies to the text written: two appends that each
/// fit can exceed it together, and then nothing is written.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn edit_block_refuses_a_rebased_text_over_the_length_cap_6533() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let half = "a".repeat(MAX_CONTENT_LENGTH / 2);
    let current = format!("{half}{}", "b".repeat(half.len()));
    let id = block_edited_under_an_editor(&pool, &mat, &half, &current).await;

    let result =
        edit_block_inner_with_base(&pool, DEV, &mat, id.clone(), format!("{half}c"), Some(half))
            .await;

    // `assert!`, not `unwrap_err` or `assert_eq!`: a failure would print the whole text.
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "a rebased text over the cap must be refused"
    );
    assert!(
        stored_and_logged_text(&pool, &id).await == (Some(current.clone()), current),
        "a refused edit must write nothing"
    );
}

/// An edit only changes `content`; the returned `BlockRow` must
/// carry the block's existing task metadata (todo_state / priority /
/// due_date / scheduled_date) rather than hardcoding them to `None`. A
/// consumer applying the response optimistically must not wipe task state.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn edit_block_response_preserves_task_fields() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let created = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "original".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();

    // Set task metadata on the block via the dedicated setters.
    set_todo_state_inner(
        &pool,
        DEV,
        &mat,
        created.id.as_str().into(),
        Some("DOING".into()),
    )
    .await
    .unwrap();
    set_priority_inner(
        &pool,
        DEV,
        &mat,
        created.id.as_str().into(),
        Some("1".into()),
    )
    .await
    .unwrap();
    set_due_date_inner(
        &pool,
        DEV,
        &mat,
        created.id.as_str().into(),
        Some("2026-06-15".into()),
    )
    .await
    .unwrap();
    set_scheduled_date_inner(
        &pool,
        DEV,
        &mat,
        created.id.as_str().into(),
        Some("2026-06-14".into()),
    )
    .await
    .unwrap();

    // Edit only the content.
    let edited = edit_block_inner(&pool, DEV, &mat, created.id.clone(), "updated".into())
        .await
        .unwrap();

    assert_eq!(edited.content, Some("updated".into()), "content updated");
    // The four task fields must survive the edit (were hardcoded None before).
    assert_eq!(
        edited.todo_state,
        Some("DOING".into()),
        "todo_state must be preserved in the edit response"
    );
    assert_eq!(
        edited.priority,
        Some("1".into()),
        "priority must be preserved in the edit response"
    );
    assert_eq!(
        edited.due_date,
        Some("2026-06-15".into()),
        "due_date must be preserved in the edit response"
    );
    assert_eq!(
        edited.scheduled_date,
        Some("2026-06-14".into()),
        "scheduled_date must be preserved in the edit response"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn edit_block_sequential_edits_chain_prev_edit() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let created = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "v1".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();

    // First edit
    edit_block_inner(&pool, DEV, &mat, created.id.clone(), "v2".into())
        .await
        .unwrap();

    // Second edit — should have prev_edit pointing to the first edit
    edit_block_inner(&pool, DEV, &mat, created.id.clone(), "v3".into())
        .await
        .unwrap();

    // Check the last op_log entry has prev_edit set
    let row = sqlx::query!(
        "SELECT payload FROM op_log \
         WHERE op_type = 'edit_block' \
         ORDER BY seq DESC LIMIT 1",
    )
    .fetch_one(&pool)
    .await
    .unwrap();

    let payload: serde_json::Value = serde_json::from_str(&row.payload).unwrap();
    assert!(
        !payload["prev_edit"].is_null(),
        "prev_edit should be set on second edit"
    );
}

/// B.1 parity: after the rewrite from
/// `json_extract(payload, '$.block_id')` + `ORDER BY created_at DESC`
/// to `block_id = ?` + `ORDER BY (seq DESC, device_id DESC)`,
/// `find_prev_edit_in_tx` must still chain the most-recent edit
/// across multiple edits — this is the same contract the lookup served
/// before the rewrite. Three sequential edits inside one second
/// (`created_at` would tie at millisecond resolution) prove that the
/// new ordering picks the highest-seq edit unambiguously.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn edit_block_prev_edit_picks_highest_seq_after_b1_rewrite() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let created = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "v1".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();

    edit_block_inner(&pool, DEV, &mat, created.id.clone(), "v2".into())
        .await
        .unwrap();
    edit_block_inner(&pool, DEV, &mat, created.id.clone(), "v3".into())
        .await
        .unwrap();
    edit_block_inner(&pool, DEV, &mat, created.id.clone(), "v4".into())
        .await
        .unwrap();

    // The op_log holds: 1 create + 3 edit ops. The latest edit's
    // `prev_edit` must reference the second-latest edit, i.e. the op
    // with the second-highest `seq` for this block.
    let rows = sqlx::query!(
        "SELECT seq, payload FROM op_log \
         WHERE block_id = ? AND op_type = 'edit_block' \
         ORDER BY seq DESC",
        created.id,
    )
    .fetch_all(&pool)
    .await
    .unwrap();

    assert_eq!(rows.len(), 3, "three edit_block ops expected");

    // Latest op_log row = v4 edit. Its prev_edit must point at the v3 edit.
    // `prev_edit` serializes as a `[device_id, seq]` JSON array
    // (`Option<(String, i64)>`); see `op.rs::edit_block_prev_edit_serializes_as_array_or_null`.
    let latest_payload: serde_json::Value = serde_json::from_str(&rows[0].payload).unwrap();
    let prev_edit = latest_payload["prev_edit"]
        .as_array()
        .expect(" B.1: prev_edit must be set after sequential edits, even with native column");
    assert_eq!(prev_edit.len(), 2, "prev_edit is (device_id, seq) tuple");
    let prev_seq = prev_edit[1].as_i64().unwrap();
    assert_eq!(
        prev_seq, rows[1].seq,
        " B.1: prev_edit.seq must point at the second-latest edit (highest-seq predecessor)"
    );
}

/// A live `page` block titled `title`, stamped into `space_id`.
async fn page_in_space(
    pool: &SqlitePool,
    mat: &Materializer,
    title: &str,
    space_id: &str,
) -> BlockId {
    let page = create_block_inner(pool, DEV, mat, "page".into(), title.into(), None, None)
        .await
        .unwrap();
    assign_to_space(pool, page.id.as_str(), space_id).await;
    page.id
}

async fn page_content(pool: &SqlitePool, id: &BlockId) -> Option<String> {
    sqlx::query_scalar::<_, Option<String>>("SELECT content FROM blocks WHERE id = ?")
        .bind(id.as_str())
        .fetch_one(pool)
        .await
        .unwrap()
}

/// Renaming a page to a title another live page of the same space
/// carries is refused with `DuplicatePageTitle`, and nothing is written.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn edit_block_rejects_duplicate_page_title_in_space() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    ensure_test_space(&pool).await;
    let _home = page_in_space(&pool, &mat, "Home", TEST_SPACE_ID).await;
    let other = page_in_space(&pool, &mat, "Other", TEST_SPACE_ID).await;

    let err = edit_block_inner(&pool, DEV, &mat, other.clone(), "Home".into())
        .await
        .expect_err("duplicate title in the same space must be refused");

    assert_eq!(
        err.validation_code(),
        Some(agaric_core::error::ValidationCode::DuplicatePageTitle),
        "refusal must carry the DuplicatePageTitle code; got: {err:?}"
    );
    assert_eq!(
        err.to_string(),
        "Validation error: a page titled 'Home' already exists in this space"
    );
    assert_eq!(page_content(&pool, &other).await.as_deref(), Some("Other"));
}

/// The page being renamed is not its own clash.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn edit_block_allows_page_rename_to_own_title() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    ensure_test_space(&pool).await;
    let home = page_in_space(&pool, &mat, "Home", TEST_SPACE_ID).await;

    let row = edit_block_inner(&pool, DEV, &mat, home.clone(), "Home".into())
        .await
        .expect("a page may be renamed to its own title");

    assert_eq!(row.content.as_deref(), Some("Home"));
}

/// Two pre-existing duplicates are legacy state; renaming one of
/// them to a fresh title must still go through.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn edit_block_allows_renaming_one_of_two_duplicates_to_fresh_title() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    ensure_test_space(&pool).await;
    let _first = page_in_space(&pool, &mat, "Home", TEST_SPACE_ID).await;
    let second = page_in_space(&pool, &mat, "Home", TEST_SPACE_ID).await;

    edit_block_inner(&pool, DEV, &mat, second.clone(), "Fresh".into())
        .await
        .expect("renaming a duplicate to a fresh title must succeed");

    assert_eq!(page_content(&pool, &second).await.as_deref(), Some("Fresh"));
}

/// Uniqueness is per space: a title held in another space is free.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn edit_block_allows_page_title_held_in_other_space() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    ensure_test_space(&pool).await;
    ensure_test_space_b(&pool).await;
    let _home_a = page_in_space(&pool, &mat, "Home", TEST_SPACE_ID).await;
    let other_b = page_in_space(&pool, &mat, "Other", TEST_SPACE_B_ID).await;

    edit_block_inner(&pool, DEV, &mat, other_b.clone(), "Home".into())
        .await
        .expect("a cross-space title pair is legitimate");

    assert_eq!(page_content(&pool, &other_b).await.as_deref(), Some("Home"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn edit_block_nonexistent_returns_not_found() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let result = edit_block_inner(&pool, DEV, &mat, "NONEXISTENT".into(), "text".into()).await;

    assert!(
        matches!(result, Err(AppError::NotFound(_))),
        "should return NotFound for nonexistent block"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn edit_block_deleted_block_returns_not_found() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let created = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "soon deleted".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();

    delete_block_inner(&pool, DEV, &mat, created.id.clone())
        .await
        .unwrap();

    let result = edit_block_inner(&pool, DEV, &mat, created.id, "should fail".into()).await;

    assert!(
        matches!(result, Err(AppError::NotFound(_))),
        "editing a deleted block should return NotFound"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn edit_block_with_unicode_preserves_text() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let created = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "original".into(),
        None,
        None,
    )
    .await
    .unwrap();

    let unicode = "日本語テスト 🎌 über";
    let edited = edit_block_inner(&pool, DEV, &mat, created.id, unicode.into())
        .await
        .unwrap();

    assert_eq!(
        edited.content,
        Some(unicode.into()),
        "unicode content should survive edit round-trip"
    );
}

// ── edit_block edge cases ───────────────────────────────────────────

/// Editing a block to an empty string must succeed — empty content is
/// valid (e.g. a cleared paragraph before the user types new text).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn edit_block_with_empty_to_text() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let created = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "non-empty".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();

    let edited = edit_block_inner(&pool, DEV, &mat, created.id.clone(), String::new())
        .await
        .unwrap();

    assert_eq!(
        edited.content,
        Some(String::new()),
        "editing to empty string must succeed and store empty content"
    );

    // Verify in DB
    let row = sqlx::query!("SELECT content FROM blocks WHERE id = ?", created.id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        row.content,
        Some(String::new()),
        "empty string must be persisted in DB"
    );
}

/// Editing a block with the exact same content it already has must still
/// succeed (the command layer does not short-circuit on identical content).
/// An op_log entry IS written because the command doesn't diff content —
/// that's a valid design choice for idempotent replay.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn edit_block_with_identical_content_is_noop() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let created = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "same text".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();

    // Count ops before the "no-change" edit
    let ops_before: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM op_log")
        .fetch_one(&pool)
        .await
        .unwrap();

    // Edit with identical content
    let edited = edit_block_inner(&pool, DEV, &mat, created.id.clone(), "same text".into())
        .await
        .unwrap();

    assert_eq!(
        edited.content,
        Some("same text".into()),
        "content must be returned unchanged"
    );

    // The command layer does not diff — an op IS still written
    let ops_after: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM op_log")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        ops_after,
        ops_before + 1,
        "an edit_block op is written even for identical content"
    );

    // Verify DB content is unchanged
    let row = sqlx::query!("SELECT content FROM blocks WHERE id = ?", created.id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        row.content,
        Some("same text".into()),
        "DB content should remain unchanged"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn edit_block_rejects_oversized_content() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create a block to edit
    let created = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "original".into(),
        None,
        None,
    )
    .await
    .unwrap();

    let oversized = "x".repeat(MAX_CONTENT_LENGTH + 1);
    let result = edit_block_inner(&pool, DEV, &mat, created.id, oversized).await;

    let err = result.unwrap_err();
    assert!(
        matches!(err, AppError::Validation { .. }),
        "should return Validation error for oversized content, got: {err:?}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn edit_block_accepts_content_at_max_length() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let created = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "original".into(),
        None,
        None,
    )
    .await
    .unwrap();

    let at_limit = "x".repeat(MAX_CONTENT_LENGTH);
    let result = edit_block_inner(&pool, DEV, &mat, created.id, at_limit).await;

    assert!(
        result.is_ok(),
        "edit with exactly MAX_CONTENT_LENGTH bytes should be accepted, got: {:?}",
        result.unwrap_err()
    );
}

// ======================================================================
// delete_block
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_block_cascades_to_children() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let parent = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "parent".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    // Creating a page dispatches background materializer tasks (pages cache
    // rebuild, page_id updates). Wait for them to complete before adding a
    // child — otherwise the child's parent FK resolution can race with the
    // materializer's page-cache transaction and fail intermittently.
    settle(&mat).await;

    let _child = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "child".into(),
        Some(parent.id.clone()),
        Some(1),
    )
    .await
    .unwrap();

    let resp = delete_block_inner(&pool, DEV, &mat, parent.id)
        .await
        .unwrap();

    assert_eq!(resp.descendants_affected, 2, "parent + child = 2 affected");
    assert!(resp.deleted_at > 0, "deleted_at timestamp should be set");

    let op_count: i64 = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM op_log WHERE device_id = ? AND op_type = 'delete_block'",
        DEV
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        op_count, 1,
        "delete_block_inner should append exactly one op regardless of descendant count"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_block_already_deleted_returns_invalid_operation() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let created = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "delete me".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();

    delete_block_inner(&pool, DEV, &mat, created.id.clone())
        .await
        .unwrap();

    let result = delete_block_inner(&pool, DEV, &mat, created.id).await;
    assert!(
        matches!(result, Err(AppError::InvalidOperation(_))),
        "second delete should return InvalidOperation"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_block_nonexistent_returns_not_found() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let result = delete_block_inner(&pool, DEV, &mat, "GHOST".into()).await;
    assert!(
        matches!(result, Err(AppError::NotFound(_))),
        "deleting a nonexistent block should return NotFound"
    );
}

/// I-CommandsCRUD-2 regression — block_id arguments must be normalised to
/// uppercase at the SQL boundary. AGENTS.md invariant #8 mandates
/// Crockford-uppercase ULIDs for blake3 hash determinism, but raw `String`
/// args from MCP tools / sync replay / scripted imports can arrive
/// lowercase. SQLite text comparison is byte-exact, so without
/// normalisation the WHERE id = ? lookup would silently miss the row and
/// surface as a confusing `NotFound`. This test inserts an uppercase
/// block, then calls `delete_block_inner` with the lowercase form and
/// expects the call to succeed.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_block_normalises_lowercase_block_id() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    insert_block(&pool, "BLKNORM01", "content", "lowered", None, Some(1)).await;

    // Pre-fix this would have returned NotFound because SQLite compares
    // 'BLKNORM01' (stored) vs 'blknorm01' (queried) byte-for-byte.
    let resp = delete_block_inner(&pool, DEV, &mat, "blknorm01".into())
        .await
        .expect("lowercase block_id must be normalised to uppercase before SQL lookup");
    assert_eq!(
        resp.block_id, "BLKNORM01",
        "response should echo the canonical uppercase id"
    );

    let row = sqlx::query!("SELECT deleted_at FROM blocks WHERE id = ?", "BLKNORM01")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(
        row.deleted_at.is_some(),
        "block should be soft-deleted after the lowercase delete call"
    );
}

/// The SINGLE-block trash cascade crosses a nested-page boundary
/// exactly as the batch one does (pinned by
/// `delete_blocks_by_ids_reports_cascaded_nested_pages_4480` further down this
/// file), so this command must hand back the page ids it swept too.
///
/// A deleted page's nested PAGE children are therefore tombstoned along
/// with it, and until #4523 the reply carried only a COUNT, so
/// `usePageDeleteAction` could evict nothing but the one id it had sent. The
/// `[[` picker went on offering the cascaded nested pages — rows now sitting
/// in the trash — for the rest of the session, and selecting one linked to a
/// trashed page.
///
/// NON-TAUTOLOGY — what each assertion rules out:
///   * `affected_page_ids` containing the CONTENT ids → the `block_type =
///     'page'` filter is missing; content events would burn the frontend's
///     `NAME_CACHE_FANOUT_MAX_IDS` budget on rows the picker cannot hold. The
///     fixture nests content under BOTH pages so a filter that only happens to
///     work at depth 1 still fails here.
///   * `affected_page_ids` containing `DB4523_SIB` → the query is returning
///     the space's pages rather than the COHORT's pages. The sibling is live
///     and in the same space precisely so that mistake cannot pass.
///   * `affected_page_ids` equal to `[DB4523_PAGE]` → the cascade half is
///     missing; `DB4523_KID` was never named by the caller and is the whole
///     point of the field.
///   * the listing assertions prove the eviction is actually OWED: the two
///     cascaded pages really do stop being offerable in the space, while the
///     sibling really does remain — the two halves of #4523's acceptance
///     criterion, read off the backend rather than the picker.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_block_reports_cascaded_nested_pages_4523() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    seed_space(&pool, "DB4523_SPACE").await;
    insert_block(&pool, "DB4523_PAGE", "page", "Parent", None, Some(1)).await;
    insert_block(
        &pool,
        "DB4523_CONTENT",
        "content",
        "c",
        Some("DB4523_PAGE"),
        Some(1),
    )
    .await;
    insert_block(
        &pool,
        "DB4523_KID",
        "page",
        "Kid",
        Some("DB4523_PAGE"),
        Some(2),
    )
    .await;
    insert_block(
        &pool,
        "DB4523_KIDCONTENT",
        "content",
        "kc",
        Some("DB4523_KID"),
        Some(1),
    )
    .await;
    insert_block(&pool, "DB4523_SIB", "page", "Sibling", None, Some(3)).await;

    // Every page genuinely in the space, through the production path, so the
    // listing assertions below are about the delete and not about a missing
    // space stamp.
    move_blocks_to_space_inner(
        &pool,
        DEV,
        &mat,
        vec![
            "DB4523_PAGE".into(),
            "DB4523_KID".into(),
            "DB4523_SIB".into(),
        ],
        "DB4523_SPACE".into(),
        &[],
    )
    .await
    .unwrap();
    settle(&mat).await;
    let baseline: Vec<String> = list_all_pages_in_space_inner(&pool, "DB4523_SPACE", None)
        .await
        .unwrap()
        .into_iter()
        .map(|r| r.id.to_string())
        .collect();
    for id in ["DB4523_PAGE", "DB4523_KID", "DB4523_SIB"] {
        assert!(
            baseline.contains(&id.to_string()),
            "baseline: {id} must be offerable before the delete (got {baseline:?})"
        );
    }

    // Delete ONLY the parent — what the confirm dialog sends when the user
    // trashes that one page.
    let resp = delete_block_inner(&pool, DEV, &mat, "DB4523_PAGE".into())
        .await
        .unwrap();
    settle(&mat).await;

    assert_eq!(
        resp.descendants_affected, 4,
        "the cascade crosses the nested-page boundary: the page + its content \
         + the nested page + the nested page's content"
    );

    let mut pages = resp.affected_page_ids.clone();
    pages.sort();
    assert_eq!(
        pages,
        vec!["DB4523_KID".to_string(), "DB4523_PAGE".to_string()],
        "affected_page_ids must be exactly the PAGE members of the cohort — \
         the deleted seed AND the nested page the caller never named, and \
         neither content block nor the untouched sibling (got {:?})",
        resp.affected_page_ids
    );

    // The eviction is genuinely owed: both reported pages have stopped being
    // offerable, and the sibling has not.
    let after: Vec<String> = list_all_pages_in_space_inner(&pool, "DB4523_SPACE", None)
        .await
        .unwrap()
        .into_iter()
        .map(|r| r.id.to_string())
        .collect();
    for id in ["DB4523_PAGE", "DB4523_KID"] {
        assert!(
            !after.contains(&id.to_string()),
            "{id} was tombstoned and must drop out of the space listing (got {after:?})"
        );
    }
    assert!(
        after.contains(&"DB4523_SIB".to_string()),
        "the untouched sibling must still be offerable (got {after:?})"
    );
    let sib_deleted: Option<i64> = sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = ?")
        .bind("DB4523_SIB")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(
        sib_deleted.is_none(),
        "the sibling must not be swept by the deleted page's cascade"
    );
}

/// `DeleteResponse.block_id` echoes the CANONICAL seed id, not the
/// spelling the caller used.
///
/// `usePageDeleteAction` unions the reply's seed with `affected_page_ids` and
/// hands the set to `notifyPagesRemoved`, which evicts `[[` picker cache
/// entries by exact id. Those entries are keyed on the canonical uppercase
/// form, so an echo of the caller's spelling would contribute an event that
/// matches nothing whenever the caller passed a lowercase ULID — the seed
/// would silently keep its cache entry while every cascaded page lost theirs.
///
/// This is pinned HERE rather than in the hook's own tests because the mock
/// `delete_block` handler returns `block_id: blockId` verbatim, so
/// `resp.block_id === id` in the mock by construction and a frontend
/// assertion would hold whether or not the production command normalises.
/// Normalisation happens in `BlockId::from`, which is
/// `to_ascii_uppercase` (`agaric-core/src/ulid.rs:323`), and this is the
/// nearest test that can actually observe it.
///
/// The lowercase argument is what makes the assertion non-vacuous: passing the
/// canonical spelling would pass against an implementation that echoed the
/// input unchanged.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_block_canonicalises_the_echoed_seed_id_4523() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    seed_space(&pool, "DB4523C_SPACE").await;
    insert_block(&pool, "DB4523C_PAGE", "page", "Parent", None, Some(1)).await;
    insert_block(
        &pool,
        "DB4523C_KID",
        "page",
        "Kid",
        Some("DB4523C_PAGE"),
        Some(1),
    )
    .await;
    move_blocks_to_space_inner(
        &pool,
        DEV,
        &mat,
        vec!["DB4523C_PAGE".into(), "DB4523C_KID".into()],
        "DB4523C_SPACE".into(),
        &[],
    )
    .await
    .unwrap();
    settle(&mat).await;

    // The caller hands in a NON-canonical spelling, which is what the hook
    // would forward if a call site ever lowercased an id in transit.
    let resp = delete_block_inner(&pool, DEV, &mat, "db4523c_page".into())
        .await
        .unwrap();
    settle(&mat).await;

    assert_eq!(
        resp.block_id, "DB4523C_PAGE",
        "block_id must be the canonical uppercase seed, not the caller's \
         spelling — the picker cache is keyed on the canonical form, so an \
         echoed 'db4523c_page' would evict nothing (got {:?})",
        resp.block_id
    );

    // And the cohort it is unioned with is in the same casing, so the set the
    // hook builds is internally consistent rather than half-normalised.
    let mut pages = resp.affected_page_ids.clone();
    pages.sort();
    assert_eq!(
        pages,
        vec!["DB4523C_KID".to_string(), "DB4523C_PAGE".to_string()],
        "affected_page_ids must carry the same canonical casing as block_id \
         (got {:?})",
        resp.affected_page_ids
    );
}

/// #4523 error paths — a REFUSED delete must not report a cohort, because the
/// caller turns a reported cohort straight into `[[` cache evictions and an
/// eviction for a page that is still live is the mirror-image bug: the picker
/// stops offering a page the user still has.
///
/// Three refusals, each reached by a different guard inside
/// `delete_block_inner`, and all three asserted against the SAME live space so
/// the "nothing was evicted" claim is a listing fact rather than a claim about
/// the error variant:
///
///   * `NotFound` — a ghost id, refused by the existence probe.
///   * `InvalidOperation` — an already-deleted seed, refused by the
///     `deleted_at IS NOT NULL` probe. This is the one that matters most for
///     this field: a lenient re-delete returning `Ok` with the cohort would
///     make the frontend evict a second time and show a success toast for a
///     no-op.
///   * `InvalidOperation` — a non-empty SPACE, refused by the child-page
///     count. The space's pages are exactly the rows a spurious cohort would
///     name, so this is where a cohort read hoisted above the guards would
///     show up.
///
/// The `is_err()` assertions alone would pass against a version that
/// tombstoned rows and *then* returned the error, which is why every arm is
/// followed by the space listing being unchanged.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_block_refusals_report_no_cohort_to_evict_4523() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    seed_space(&pool, "DB4523E_SPACE").await;
    insert_block(&pool, "DB4523E_LIVE", "page", "Live", None, Some(1)).await;
    insert_block(&pool, "DB4523E_GONE", "page", "Gone", None, Some(2)).await;
    move_blocks_to_space_inner(
        &pool,
        DEV,
        &mat,
        vec!["DB4523E_LIVE".into(), "DB4523E_GONE".into()],
        "DB4523E_SPACE".into(),
        &[],
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Take DB4523E_GONE out of circulation through the production path, so the
    // already-deleted arm below is refused by the real guard.
    let gone = delete_block_inner(&pool, DEV, &mat, "DB4523E_GONE".into())
        .await
        .unwrap();
    assert_eq!(
        gone.affected_page_ids,
        vec!["DB4523E_GONE".to_string()],
        "control: the successful delete DOES report its own page, so the empty \
         cohorts below are a property of the refusals and not of the fixture"
    );
    settle(&mat).await;

    let offerable = |pool: SqlitePool| async move {
        let mut ids: Vec<String> = list_all_pages_in_space_inner(&pool, "DB4523E_SPACE", None)
            .await
            .unwrap()
            .into_iter()
            .map(|r| r.id.to_string())
            .collect();
        ids.sort();
        ids
    };
    let before = offerable(pool.clone()).await;
    assert_eq!(
        before,
        vec!["DB4523E_LIVE".to_string()],
        "fixture: exactly the one live page is offerable going into the refusals"
    );

    // (a) ghost id.
    assert!(
        matches!(
            delete_block_inner(&pool, DEV, &mat, "DB4523E_GHOST".into()).await,
            Err(AppError::NotFound(_))
        ),
        "a ghost id must be refused, not reported as a deleted cohort"
    );

    // (b) already-deleted seed.
    assert!(
        matches!(
            delete_block_inner(&pool, DEV, &mat, "DB4523E_GONE".into()).await,
            Err(AppError::InvalidOperation(_))
        ),
        "a second delete must be refused, not report the cohort again"
    );

    // (c) a space that still holds pages.
    assert!(
        matches!(
            delete_block_inner(&pool, DEV, &mat, "DB4523E_SPACE".into()).await,
            Err(AppError::InvalidOperation(_))
        ),
        "deleting a non-empty space must be refused"
    );

    settle(&mat).await;
    assert_eq!(
        offerable(pool.clone()).await,
        before,
        "no refusal may tombstone anything — the set of offerable pages must be \
         byte-identical to the pre-refusal listing, or the caller would owe an \
         eviction the reply never told it about"
    );
    // Read the rows directly as well. The listing above cannot see the SPACE
    // block (it is not a page in itself), so a refusal that stamped its target
    // and only THEN returned the error — the shape a guard hoisted below the
    // cascade would produce — would slip past a listing-only check.
    for (id, expect_deleted) in [
        ("DB4523E_LIVE", false),
        ("DB4523E_GONE", true),
        ("DB4523E_SPACE", false),
    ] {
        let deleted_at: Option<i64> =
            sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = ?")
                .bind(id)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(
            deleted_at.is_some(),
            expect_deleted,
            "{id}: a refused delete must leave every row exactly as it found it"
        );
    }
}

// ======================================================================
// restore_block
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_block_restores_block_and_descendants() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Use direct inserts for setup to avoid materializer write contention
    insert_block(&pool, "RST_PAR", "page", "parent", None, Some(1)).await;
    insert_block(
        &pool,
        "RST_CHD",
        "content",
        "child",
        Some("RST_PAR"),
        Some(1),
    )
    .await;

    // Cascade soft-delete directly
    let (ts, _) = soft_delete::cascade_soft_delete(&pool, &mat, DEV, "RST_PAR")
        .await
        .unwrap();

    let rest_resp = restore_block_inner(&pool, DEV, &mat, "RST_PAR".into(), ts)
        .await
        .unwrap();

    assert_eq!(rest_resp.restored_count, 2, "parent + child restored");

    let row = sqlx::query!("SELECT deleted_at FROM blocks WHERE id = ?", "RST_PAR")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(
        row.deleted_at.is_none(),
        "parent should no longer be deleted after restore"
    );
}

/// The `#[tauri::command]` wrapper runs `restore_block_inner` under
/// `capture_op_refs`; the one ref it harvests names the restore, and undoing it
/// trashes the block again, so a page-level undo after a restore undoes the
/// restore rather than the delete before it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_block_op_refs_undo_the_restore_5691() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    insert_block(&pool, "RST_REF", "content", "restored", None, Some(1)).await;
    let deleted = delete_block_inner(&pool, DEV, &mat, "RST_REF".into())
        .await
        .unwrap();

    let resp = capture_op_refs(restore_block_inner(
        &pool,
        DEV,
        &mat,
        "RST_REF".into(),
        deleted.deleted_at,
    ))
    .await
    .unwrap();
    settle(&mat).await;

    assert_eq!(resp.inner.restored_count, 1);
    let [op_ref] = resp.op_refs.as_slice() else {
        panic!("one op ref, got {:?}", resp.op_refs);
    };
    let (op_type, block_id): (String, Option<String>) =
        sqlx::query_as("SELECT op_type, block_id FROM op_log WHERE device_id = ? AND seq = ?")
            .bind(&op_ref.device_id)
            .bind(op_ref.seq)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(op_type, "restore_block");
    assert_eq!(block_id.as_deref(), Some("RST_REF"));

    let undone = undo_op_inner(&pool, DEV, &mat, op_ref.clone())
        .await
        .unwrap();
    settle(&mat).await;
    assert_eq!(undone.reversed_op_type, "restore_block");
    let deleted_at: Option<i64> = sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = ?")
        .bind("RST_REF")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(
        deleted_at.is_some(),
        "undoing the restore trashes the block again"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_block_not_deleted_returns_invalid_operation() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    insert_block(&pool, "ALIVE01", "content", "alive", None, Some(1)).await;

    let result = restore_block_inner(&pool, DEV, &mat, "ALIVE01".into(), FIXED_TS).await;

    assert!(
        matches!(result, Err(AppError::InvalidOperation(_))),
        "restoring a non-deleted block should return InvalidOperation"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_block_nonexistent_returns_not_found() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let result = restore_block_inner(&pool, DEV, &mat, "GHOST".into(), FIXED_TS).await;

    assert!(
        matches!(result, Err(AppError::NotFound(_))),
        "restoring a nonexistent block should return NotFound"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_block_mismatched_deleted_at_returns_invalid_operation() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    insert_block(&pool, "MISMATCH1", "content", "test", None, Some(1)).await;
    let (ts, _) = soft_delete::cascade_soft_delete(&pool, &mat, DEV, "MISMATCH1")
        .await
        .unwrap();

    let wrong_ts = ts + 1;
    let result = restore_block_inner(&pool, DEV, &mat, "MISMATCH1".into(), wrong_ts).await;

    let err = result.unwrap_err();
    assert!(
        matches!(err, AppError::InvalidOperation(_)),
        "mismatched deleted_at should return InvalidOperation, got: {err:?}"
    );
}

// ======================================================================
// purge_block
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn purge_block_physically_removes_from_db() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    insert_block(&pool, "PURGE1", "content", "doomed", None, Some(1)).await;

    // Soft-delete first (purge requires prior soft-delete)
    soft_delete::cascade_soft_delete(&pool, &mat, DEV, "PURGE1")
        .await
        .unwrap();

    let resp = purge_block_inner(&pool, DEV, &mat, "PURGE1".into())
        .await
        .unwrap();

    assert_eq!(
        resp.purged_count, 1,
        "single block should have purged_count=1"
    );

    let exists = sqlx::query!(r#"SELECT 1 as "v: i32" FROM blocks WHERE id = ?"#, "PURGE1")
        .fetch_optional(&pool)
        .await
        .unwrap();
    assert!(
        exists.is_none(),
        "block should be physically gone after purge"
    );
}

// ======================================================================
// Purge must never unlink bytes a SURVIVING row still references
//
// Since the content-hash dedup, N `attachments` rows legitimately
// share ONE canonical file: `add_attachment_with_bytes_inner` points a new row at the
// existing `attachment_blobs.on_disk_path` when the hash matches, and
// `backfill_attachment_blobs` repoints every duplicate-hash row onto one
// canonical path at boot. All three purge paths used to capture
// `SELECT fs_path FROM attachments WHERE block_id IN (<member>)` and
// `remove_file` each captured path post-commit with only a path-SHAPE check,
// so purging one block deleted bytes other blocks' rows still pointed at.
//
// Byte reclamation now belongs solely to `cleanup_orphaned_attachments`,
// which unlinks a file only when NO row references it — the same rule
// `delete_attachment_inner` and the dedup branch of `add_attachment_with_bytes_inner`
// already follow. These tests pin that on every purge path.
// ======================================================================

/// The bytes shared by both attachment rows in [`shared_blob_fixture`].
const SHARED_BLOB_BYTES: &[u8] = b"shared-blob-bytes";

/// Two blocks over ONE deduped blob, with the doomed one soft-deleted and
/// ready to purge.
struct SharedBlobFixture {
    pool: SqlitePool,
    /// Owns the app-data dir; must outlive the test body.
    dir: tempfile::TempDir,
    mat: Materializer,
    /// The canonical blob file BOTH rows' `fs_path` points at (app-relative).
    canonical_rel: String,
    /// The redundant duplicate written for the second add. No row references
    /// it, so the GC — and only the GC — may reclaim it; its disappearance is
    /// this test's signal that a GC pass ran to completion.
    duplicate_rel: String,
    /// The surviving block's attachment id.
    keep_attachment_id: BlockId,
}

/// Attach the SAME bytes to `KEEPBLK` and `DOOMBLK` through the live byte IPC,
/// then soft-delete `DOOMBLK` so any purge path can take it.
async fn shared_blob_fixture() -> SharedBlobFixture {
    let (pool, dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let app_data_dir = dir.path().to_path_buf();
    // The GC pass needs the app-data dir to locate `attachments/`.
    mat.set_app_data_dir(app_data_dir.clone());

    insert_block(&pool, "KEEPBLK", "content", "survivor", None, Some(1)).await;
    insert_block(&pool, "DOOMBLK", "content", "doomed", None, Some(2)).await;

    let keep = add_attachment_with_bytes_inner(
        &pool,
        DEV,
        &mat,
        &app_data_dir,
        "KEEPBLK".into(),
        "banner.png".into(),
        "image/png".into(),
        SHARED_BLOB_BYTES.to_vec(),
    )
    .await
    .unwrap();
    let canonical_rel = keep.fs_path.clone();
    let doomed = add_attachment_with_bytes_inner(
        &pool,
        DEV,
        &mat,
        &app_data_dir,
        "DOOMBLK".into(),
        "banner.png".into(),
        "image/png".into(),
        SHARED_BLOB_BYTES.to_vec(),
    )
    .await
    .unwrap();

    // Precondition, not decoration: if the second add did NOT dedup onto the
    // first add's file there is no sharing and the regression is unprovable.
    assert_eq!(
        doomed.fs_path, canonical_rel,
        "#1993 dedup precondition: the second add must point at the FIRST \
         add's canonical file, otherwise this fixture proves nothing"
    );

    let attachment_dir = app_data_dir.join("attachments");
    let disk_paths: Vec<String> = std::fs::read_dir(&attachment_dir)
        .unwrap()
        .map(|entry| {
            format!(
                "attachments/{}",
                entry.unwrap().file_name().to_string_lossy()
            )
        })
        .collect();
    assert_eq!(
        disk_paths.len(),
        2,
        "the deduped second add must leave one redundant file for GC"
    );
    let duplicate_rel = disk_paths
        .into_iter()
        .find(|path| path != &canonical_rel)
        .expect("one generated path must be the unreferenced duplicate");
    // Old enough that the GC takes an unreferenced one as an orphan.
    agaric_lib::materializer::age_past_reap_window(&attachment_dir);

    soft_delete::cascade_soft_delete(&pool, &mat, DEV, "DOOMBLK")
        .await
        .unwrap();

    SharedBlobFixture {
        pool,
        dir,
        mat,
        canonical_rel,
        duplicate_rel,
        keep_attachment_id: keep.id,
    }
}

/// Poll `cond` for up to ~4 s. Returns whether it ever held.
async fn wait_until(mut cond: impl FnMut() -> bool) -> bool {
    for _ in 0..200 {
        if cond() {
            return true;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    false
}

/// Assert the post-purge invariants shared by all three purge paths.
///
/// Waits for the enqueued `CleanupOrphanedAttachments` pass to reclaim the
/// unreferenced duplicate first — that is the signal a full GC pass ran, so
/// the "canonical file still there" assertion below is a real statement about
/// the settled state rather than a race the purge simply hadn't lost yet.
///
/// The wait is ASSERTED, not merely awaited: if the purge stopped enqueuing
/// the GC pass, the poll would simply time out and every remaining assertion
/// here would pass vacuously (an un-run GC trivially fails to delete the
/// canonical file). Failing on the timeout keeps this helper a statement about
/// a settled post-GC state and doubles as the per-path "purge still reclaims
/// bytes" check.
async fn assert_shared_blob_survived(f: &SharedBlobFixture, purge_path: &str) {
    let app_data_dir = f.dir.path();
    let duplicate = app_data_dir.join(&f.duplicate_rel);
    assert!(
        wait_until(|| !duplicate.exists()).await,
        "{purge_path}: the purge must enqueue a `CleanupOrphanedAttachments` \
         pass that reclaims the unreferenced duplicate — it never ran, so the \
         assertions below would be vacuous (and purge would leak bytes)"
    );

    let canonical = app_data_dir.join(&f.canonical_rel);
    assert!(
        canonical.exists(),
        "{purge_path}: purging DOOMBLK unlinked the canonical blob file that \
         KEEPBLK's surviving attachment row still points at — #3259 data loss"
    );

    let bytes = read_attachment_inner(&f.pool, app_data_dir, f.keep_attachment_id.clone())
        .await
        .unwrap_or_else(|e| {
            panic!(
                "{purge_path}: the surviving block's attachment must still be \
                 readable after the purge, got {e:?}"
            )
        });
    assert_eq!(
        bytes, SHARED_BLOB_BYTES,
        "{purge_path}: surviving attachment must still yield the original bytes"
    );

    // The doomed block's row is gone; the survivor's row is untouched.
    let doomed_rows: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM attachments WHERE block_id = 'DOOMBLK'")
            .fetch_one(&f.pool)
            .await
            .unwrap();
    assert_eq!(
        doomed_rows, 0,
        "{purge_path}: the purged block's attachment ROW must be deleted"
    );
    let keep_rows: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM attachments WHERE block_id = 'KEEPBLK'")
            .fetch_one(&f.pool)
            .await
            .unwrap();
    assert_eq!(
        keep_rows, 1,
        "{purge_path}: the surviving block's attachment row must be untouched"
    );

    // `attachment_blobs` stays consistent: the shared hash still maps to the
    // canonical file, and that file is still on disk (so a re-add of the same
    // bytes dedups onto a path that actually exists).
    let blob_paths: Vec<String> =
        sqlx::query_scalar("SELECT on_disk_path FROM attachment_blobs ORDER BY on_disk_path")
            .fetch_all(&f.pool)
            .await
            .unwrap();
    assert_eq!(
        blob_paths,
        vec![f.canonical_rel.clone()],
        "{purge_path}: the blob row must survive and still map the shared \
         hash to the canonical (still-present) file"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn purge_block_keeps_blob_shared_with_a_surviving_block() {
    let f = shared_blob_fixture().await;
    purge_block_inner(&f.pool, DEV, &f.mat, "DOOMBLK".into())
        .await
        .unwrap();
    assert_shared_blob_survived(&f, "purge_block_inner").await;
    f.mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn purge_all_deleted_keeps_blob_shared_with_a_surviving_block() {
    let f = shared_blob_fixture().await;
    // Only DOOMBLK is soft-deleted, so "empty trash" takes exactly it.
    purge_all_deleted_inner(&f.pool, DEV, &f.mat).await.unwrap();
    assert_shared_blob_survived(&f, "purge_all_deleted_inner").await;
    f.mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn purge_blocks_by_ids_keeps_blob_shared_with_a_surviving_block() {
    let f = shared_blob_fixture().await;
    purge_blocks_by_ids_inner(&f.pool, DEV, &f.mat, vec!["DOOMBLK".into()])
        .await
        .unwrap();
    assert_shared_blob_survived(&f, "purge_blocks_by_ids_inner").await;
    f.mat.shutdown();
}

/// The other half of the contract: dropping the eager unlink must not turn
/// purge into a byte LEAK. When the purged row held the last reference, the
/// `CleanupOrphanedAttachments` pass the purge enqueues reclaims both the
/// file and the now-dangling `attachment_blobs` row.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn purge_block_reclaims_genuinely_unreferenced_attachment_bytes() {
    let (pool, dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let app_data_dir = dir.path().to_path_buf();
    mat.set_app_data_dir(app_data_dir.clone());

    insert_block(&pool, "PURGEATT", "content", "doomed", None, Some(1)).await;

    let attachment = add_attachment_with_bytes_inner(
        &pool,
        DEV,
        &mat,
        &app_data_dir,
        "PURGEATT".into(),
        "doomed.png".into(),
        "image/png".into(),
        b"img".to_vec(),
    )
    .await
    .unwrap();

    agaric_lib::materializer::age_past_reap_window(&app_data_dir.join(&attachment.fs_path));

    // Soft-delete then purge (purge requires a prior soft-delete).
    soft_delete::cascade_soft_delete(&pool, &mat, DEV, "PURGEATT")
        .await
        .unwrap();
    purge_block_inner(&pool, DEV, &mat, "PURGEATT".into())
        .await
        .unwrap();

    // The GC pass is enqueued post-commit and runs on the background
    // consumer; poll for its effect.
    let target = app_data_dir.join(&attachment.fs_path);
    assert!(
        wait_until(|| !target.exists()).await,
        "purge must still reclaim bytes NOTHING references (via the \
         refcount-aware GC pass it enqueues) — dropping the eager unlink \
         must not leak files forever (#85 F2 / #3259)"
    );

    // The GC prunes blob rows AFTER its file walk, so poll rather than
    // reading once the instant the file disappears.
    let mut blob_rows: i64 = -1;
    for _ in 0..200 {
        blob_rows = sqlx::query_scalar("SELECT COUNT(*) FROM attachment_blobs")
            .fetch_one(&pool)
            .await
            .unwrap();
        if blob_rows == 0 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    assert_eq!(
        blob_rows, 0,
        "the GC's `on_disk_path NOT IN (SELECT fs_path FROM attachments)` \
         prune must also drop the now-dangling blob row"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn purge_block_nonexistent_returns_not_found() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let result = purge_block_inner(&pool, DEV, &mat, "GHOST".into()).await;
    assert!(
        matches!(result, Err(AppError::NotFound(_))),
        "purging a nonexistent block should return NotFound"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn purge_block_not_deleted_returns_invalid_operation() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    insert_block(&pool, "PURGE_ALIVE", "content", "alive", None, Some(1)).await;

    let result = purge_block_inner(&pool, DEV, &mat, "PURGE_ALIVE".into()).await;
    let err = result.unwrap_err();
    assert!(
        matches!(err, AppError::InvalidOperation(_)),
        "purging a non-deleted block should return InvalidOperation, got: {err:?}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn purge_block_inner_cleans_page_aliases() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    insert_block(
        &pool,
        "PURGE_PA_CMD",
        "page",
        "page with alias",
        None,
        Some(1),
    )
    .await;
    sqlx::query("INSERT INTO page_aliases (page_id, alias) VALUES (?, ?)")
        .bind("PURGE_PA_CMD")
        .bind("my-alias")
        .execute(&pool)
        .await
        .unwrap();

    let count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM page_aliases WHERE page_id = 'PURGE_PA_CMD'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(count, 1, "alias should exist before purge");

    soft_delete::cascade_soft_delete(&pool, &mat, DEV, "PURGE_PA_CMD")
        .await
        .unwrap();

    purge_block_inner(&pool, DEV, &mat, "PURGE_PA_CMD".into())
        .await
        .unwrap();

    let alias_count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM page_aliases WHERE page_id = 'PURGE_PA_CMD'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        alias_count, 0,
        "page_aliases should be cleaned after purge_block_inner"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn purge_block_inner_cleans_projected_agenda_cache() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    insert_block(&pool, "PURGE_PAC_CMD", "content", "task", None, Some(1)).await;
    sqlx::query(
        "INSERT INTO projected_agenda_cache (block_id, projected_date, source) VALUES (?, ?, ?)",
    )
    .bind("PURGE_PAC_CMD")
    .bind("2025-06-15")
    .bind("due_date")
    .execute(&pool)
    .await
    .unwrap();

    let count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM projected_agenda_cache WHERE block_id = 'PURGE_PAC_CMD'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        count, 1,
        "projected_agenda_cache row should exist before purge"
    );

    soft_delete::cascade_soft_delete(&pool, &mat, DEV, "PURGE_PAC_CMD")
        .await
        .unwrap();

    purge_block_inner(&pool, DEV, &mat, "PURGE_PAC_CMD".into())
        .await
        .unwrap();

    let cache_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM projected_agenda_cache WHERE block_id = 'PURGE_PAC_CMD'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        cache_count, 0,
        "projected_agenda_cache should be cleaned after purge_block_inner"
    );
}

// ======================================================================
// Shared block_cleanup helpers: purge satellite-table cascade +
// page_id/space_id rederive (pins the drift fix where the history.rs
// reverse arms used to skip the space_id step).
// ======================================================================

/// The shared `purge_subtree_tables` helper must erase rows from EVERY
/// satellite table for the whole subtree — not just the root. Seeds one
/// row per satellite table keyed to a descendant (or a tag/link pointing
/// into the subtree), purges the root, and asserts each table is empty.
/// This is the regression guard for "a new table referencing blocks.id was
/// added to only some of the duplicated purge chains".
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn purge_block_cascades_all_satellite_tables() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // page ROOT664 → child C664 → grandchild G664; plus a sibling TAG664
    // used as a tag target and an EXT664 outside the subtree to prove the
    // link/tag cleanup keys on subtree membership of either endpoint.
    insert_block(&pool, "ROOT664", "page", "root page", None, Some(1)).await;
    insert_block(&pool, "C664", "content", "child", Some("ROOT664"), Some(1)).await;
    insert_block(
        &pool,
        "G664",
        "content",
        "grandchild",
        Some("C664"),
        Some(1),
    )
    .await;
    insert_block(
        &pool,
        "TAG664",
        "content",
        "a tag block",
        Some("ROOT664"),
        Some(2),
    )
    .await;
    insert_block(&pool, "EXT664", "page", "outside page", None, Some(2)).await;

    // Seed one row in every satellite table the purge chain sweeps. Each
    // row is keyed so the subtree-membership predicate (block_id / tag_id /
    // page_id / source_id / target_id / inherited_from / value_ref) fires.
    let now = agaric_lib::db::now_ms();
    sqlx::query("INSERT INTO block_tags (block_id, tag_id) VALUES ('G664', 'TAG664')")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO block_tag_inherited (block_id, tag_id, inherited_from) \
         VALUES ('G664', 'TAG664', 'C664')",
    )
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO block_properties (block_id, key, value_text) VALUES ('C664', 'k', 'v')",
    )
    .execute(&pool)
    .await
    .unwrap();
    // value_ref pointing INTO the subtree from an outside block — the chain
    // DELETEs the whole property row (migration 0062 rationale).
    sqlx::query(
        "INSERT INTO block_properties (block_id, key, value_ref) VALUES ('EXT664', 'ref', 'G664')",
    )
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query("INSERT INTO block_links (source_id, target_id) VALUES ('C664', 'EXT664')")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO agenda_cache (date, block_id, source) VALUES ('2025-06-15', 'C664', 'due_date')")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO tags_cache (tag_id, name, usage_count, updated_at) VALUES ('TAG664', 'tag664', 1, '0')")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO pages_cache (page_id, title, updated_at) VALUES ('ROOT664', 'root', ?)",
    )
    .bind(now)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO block_drafts (block_id, content, updated_at) VALUES ('C664', 'draft', '0')",
    )
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query("INSERT INTO page_aliases (page_id, alias) VALUES ('ROOT664', 'root-alias')")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO projected_agenda_cache (block_id, projected_date, source) VALUES ('G664', '2025-06-16', 'scheduled_date')")
        .execute(&pool)
        .await
        .unwrap();

    // Purge requires a prior soft-delete of the root subtree.
    soft_delete::cascade_soft_delete(&pool, &mat, DEV, "ROOT664")
        .await
        .unwrap();
    purge_block_inner(&pool, DEV, &mat, "ROOT664".into())
        .await
        .unwrap();

    // Every satellite row that referenced the subtree must be gone, and so
    // must every block in the subtree.
    let checks: &[(&str, &str)] = &[
        ("block_tags", "tag_id = 'TAG664' OR block_id = 'G664'"),
        ("block_tag_inherited", "block_id = 'G664'"),
        (
            "block_properties",
            "block_id = 'C664' OR value_ref = 'G664'",
        ),
        ("block_links", "source_id = 'C664' OR target_id = 'C664'"),
        ("agenda_cache", "block_id = 'C664'"),
        ("tags_cache", "tag_id = 'TAG664'"),
        ("pages_cache", "page_id = 'ROOT664'"),
        ("block_drafts", "block_id = 'C664'"),
        ("page_aliases", "page_id = 'ROOT664'"),
        ("projected_agenda_cache", "block_id = 'G664'"),
        ("blocks", "id IN ('ROOT664', 'C664', 'G664', 'TAG664')"),
    ];
    for (table, predicate) in checks {
        let n: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
            "SELECT COUNT(*) FROM {table} WHERE {predicate}"
        )))
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(
            n, 0,
            "purge must cascade-clean {table} for the subtree (left {n} row(s))"
        );
    }
}

/// Ids that drifted in the Trash are right after the restore, also below a page
/// in the page, and the restore touches nothing beside what came back (#7901).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_restore_rederives_the_ids_of_what_came_back_alone_7901() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    for (id, kind, parent) in [
        ("TOP79", "page", None),
        ("A79", "content", Some("TOP79")),
        ("NEST79", "page", Some("A79")),
        ("B79", "content", Some("NEST79")),
        ("SIDE79", "content", Some("TOP79")),
    ] {
        insert_block(&pool, id, kind, id, parent, Some(1)).await;
    }
    let drift = async || {
        sqlx::query("UPDATE blocks SET page_id = 'SIDE79' WHERE block_type != 'page'")
            .execute(&pool)
            .await
            .unwrap();
    };
    let page_ids = async || {
        sqlx::query_scalar::<_, Option<String>>(
            "SELECT page_id FROM blocks WHERE id IN ('A79', 'B79', 'SIDE79') ORDER BY id",
        )
        .fetch_all(&pool)
        .await
        .unwrap()
        .into_iter()
        .map(Option::unwrap_or_default)
        .collect::<Vec<_>>()
    };
    let restore_after_delete = async |id: &str| {
        let deleted = delete_block_inner(&pool, DEV, &mat, id.into())
            .await
            .unwrap();
        mat.flush_background().await.unwrap();
        drift().await;
        restore_block_inner(&pool, DEV, &mat, id.into(), deleted.deleted_at)
            .await
            .unwrap();
        page_ids().await
    };

    assert_eq!(
        restore_after_delete("A79").await,
        ["TOP79", "NEST79", "SIDE79"],
        "the block beside it is not the restore's to repair"
    );
    assert_eq!(
        restore_after_delete("TOP79").await,
        ["TOP79", "NEST79", "TOP79"]
    );
}

/// A move re-parents a multi-level subtree to another page; the shared
/// `rederive_page_and_space_ids` helper must refresh BOTH `page_id` and
/// `space_id` for the whole subtree SYNCHRONOUSLY (before the async
/// `RebuildPageIds` chain lands). Assertions read state WITHOUT
/// `flush_background`, so they observe only the in-tx rederive, pinning the
/// drift fix. Undoing the move takes the subtree back to the prior parent's
/// page and to the space that page is in by then.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_and_its_undo_rederive_page_and_space_ids_synchronously() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Space B is the stale stamp, and where page A goes before the undo.
    ensure_test_space(&pool).await; // TEST_SPACE_ID
    ensure_test_space_b(&pool).await; // TEST_SPACE_B_ID

    // Source page A with a 2-level subtree: A → child → grand.
    let page_a = create_block_inner(&pool, DEV, &mat, "page".into(), "A".into(), None, Some(1))
        .await
        .unwrap();
    let child = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "child".into(),
        Some(page_a.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    let grand = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "grand".into(),
        Some(child.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    // Destination page B, in the same space.
    let page_b = create_block_inner(&pool, DEV, &mat, "page".into(), "B".into(), None, Some(2))
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    // Stamp page-group space membership directly (as the materializer would)
    // so the rederive has a non-NULL owning-page space_id to copy.
    assign_to_space(&pool, page_a.id.as_str(), TEST_SPACE_ID).await;
    assign_to_space(&pool, page_b.id.as_str(), TEST_SPACE_ID).await;
    assign_to_space(&pool, grand.id.as_str(), TEST_SPACE_B_ID).await;

    let child_id = child.id.clone().into_string();
    let grand_id = grand.id.clone().into_string();

    // --- MOVE child (with its grandchild) from A to B. No flush after, so
    //     only the synchronous in-tx rederive is under test. ---
    move_block_inner(
        &pool,
        DEV,
        &mat,
        child.id.clone(),
        Some(page_b.id.clone()),
        1,
    )
    .await
    .unwrap();

    let read_pid_sid = |id: String| {
        let pool = pool.clone();
        async move {
            sqlx::query_as::<_, (Option<String>, Option<String>)>(
                "SELECT page_id, space_id FROM blocks WHERE id = ?",
            )
            .bind(id)
            .fetch_one(&pool)
            .await
            .unwrap()
        }
    };

    let (c_pid, c_sid) = read_pid_sid(child_id.clone()).await;
    let (g_pid, g_sid) = read_pid_sid(grand_id.clone()).await;
    assert_eq!(
        c_pid.as_deref(),
        Some(page_b.id.as_str()),
        "moved child page_id → B"
    );
    assert_eq!(
        g_pid.as_deref(),
        Some(page_b.id.as_str()),
        "moved grandchild page_id → B"
    );
    assert_eq!(
        c_sid.as_deref(),
        Some(TEST_SPACE_ID),
        "moved child stays in space A"
    );
    assert_eq!(
        g_sid.as_deref(),
        Some(TEST_SPACE_ID),
        "moved grandchild space_id → its page's space (sync) — this is the step the undo arm used to skip"
    );

    // --- UNDO the move, page A having moved to another space since. ---
    assign_to_space(&pool, page_a.id.as_str(), TEST_SPACE_B_ID).await;
    let move_ref = newest_op_ref(&pool, "move_block", child_id.as_str()).await;
    undo_op_inner(&pool, DEV, &mat, move_ref).await.unwrap();

    for id in [child_id, grand_id] {
        assert_eq!(
            read_pid_sid(id.clone()).await,
            (
                Some(page_a.id.as_str().to_owned()),
                Some(TEST_SPACE_B_ID.to_owned())
            ),
            "{id}: the undo takes the subtree to A and its space"
        );
    }
}

/// Read every block's `(id, page_id, space_id)` triple, ordered, so the
/// in-tx rederive state can be diffed against a full canonical rebuild.
async fn snapshot_page_space_ids(
    pool: &sqlx::SqlitePool,
) -> Vec<(String, Option<String>, Option<String>)> {
    sqlx::query_as::<_, (String, Option<String>, Option<String>)>(
        "SELECT id, page_id, space_id FROM blocks ORDER BY id",
    )
    .fetch_all(pool)
    .await
    .unwrap()
}

/// A cross-parent move of a subtree that CONTAINS a nested page must
/// NOT flatten that nested page's descendants onto the outer page. The in-tx
/// `rederive_page_and_space_ids` cascade stops at nested-page boundaries, so a
/// content block under the nested page keeps the nested page's `page_id` and
/// the nested page's authoritative `space_id`.
///
/// STRONGEST FORM: after the move (observing ONLY the synchronous in-tx
/// rederive — no `flush_background`), a full canonical `rebuild_page_ids` +
/// `rebuild_space_ids` produces a ZERO-row diff. i.e. in-tx == full rebuild.
///
/// A move stays in its space, so the nested page is the one in another space
/// (B), and `sib` carries a stale space for the space step to correct.
///
/// Tree under source page A (space A):
///   root(content) → { sib(content), nested(page, space B) → inner(content)
///                                                          → deep(content) }
/// Move `root` from page A to destination page B (space A). Expected:
///   root, sib   → page B, space A   (plain descendants follow the moved root)
///   nested      → page nested (self), space B   (page keeps own attribution)
///   inner, deep → page nested, space B          (NOT flattened to page B)
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_subtree_with_nested_page_keeps_nested_page_ids_2906() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    ensure_test_space(&pool).await; // space A
    ensure_test_space_b(&pool).await; // space B

    let page_a = create_block_inner(&pool, DEV, &mat, "page".into(), "A".into(), None, Some(1))
        .await
        .unwrap();
    let page_b = create_block_inner(&pool, DEV, &mat, "page".into(), "B".into(), None, Some(2))
        .await
        .unwrap();
    let root = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "root".into(),
        Some(page_a.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    let sib = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "sib".into(),
        Some(root.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    let nested = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "nested".into(),
        Some(root.id.clone()),
        Some(2),
    )
    .await
    .unwrap();
    let inner = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "inner".into(),
        Some(nested.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    let deep = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "deep".into(),
        Some(inner.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    // Authoritative page-group spaces: A + B in space A, nested in space B.
    assign_to_space(&pool, page_a.id.as_str(), TEST_SPACE_ID).await;
    assign_to_space(&pool, nested.id.as_str(), TEST_SPACE_B_ID).await;
    assign_to_space(&pool, page_b.id.as_str(), TEST_SPACE_ID).await;
    // Normalize the baseline so every block carries its correct page_id/space_id
    // (inner/deep → page nested / space B) before the move under test.
    agaric_store::cache::rebuild_page_ids(&pool).await.unwrap();
    agaric_store::cache::rebuild_space_ids(&pool).await.unwrap();
    assign_to_space(&pool, sib.id.as_str(), TEST_SPACE_B_ID).await;

    let read = |id: String| {
        let pool = pool.clone();
        async move {
            sqlx::query_as::<_, (Option<String>, Option<String>)>(
                "SELECT page_id, space_id FROM blocks WHERE id = ?",
            )
            .bind(id)
            .fetch_one(&pool)
            .await
            .unwrap()
        }
    };

    // --- MOVE root (with its whole subtree) from A to B. No flush after, so
    //     ONLY the synchronous in-tx rederive is under test. ---
    move_block_inner(
        &pool,
        DEV,
        &mat,
        root.id.clone(),
        Some(page_b.id.clone()),
        1,
    )
    .await
    .unwrap();

    let nested_id = nested.id.as_str();
    let (root_p, root_s) = read(root.id.clone().into_string()).await;
    let (sib_p, sib_s) = read(sib.id.clone().into_string()).await;
    let (nested_p, nested_s) = read(nested.id.clone().into_string()).await;
    let (inner_p, inner_s) = read(inner.id.clone().into_string()).await;
    let (deep_p, deep_s) = read(deep.id.clone().into_string()).await;

    // Plain descendants follow the moved root onto page B, in its space.
    assert_eq!(
        root_p.as_deref(),
        Some(page_b.id.as_str()),
        "root page_id → B"
    );
    assert_eq!(
        root_s.as_deref(),
        Some(TEST_SPACE_ID),
        "root stays in space A"
    );
    assert_eq!(
        sib_p.as_deref(),
        Some(page_b.id.as_str()),
        "sib page_id → B"
    );
    assert_eq!(
        sib_s.as_deref(),
        Some(TEST_SPACE_ID),
        "sib's stale space_id → its page's space"
    );

    // The nested page keeps its own attribution (page = self, space B).
    assert_eq!(
        nested_p.as_deref(),
        Some(nested_id),
        "nested page keeps own page_id"
    );
    assert_eq!(
        nested_s.as_deref(),
        Some(TEST_SPACE_B_ID),
        "nested page keeps its authoritative space B (pages are not re-attributed by a move)"
    );

    // THE BUG: inner/deep must NOT be flattened onto page B / space A — they
    // keep the nested page's attribution.
    assert_eq!(
        inner_p.as_deref(),
        Some(nested_id),
        "inner keeps nested page's page_id (NOT flattened to outer page B)"
    );
    assert_eq!(
        inner_s.as_deref(),
        Some(TEST_SPACE_B_ID),
        "inner keeps nested page's space B (NOT flattened to space A)"
    );
    assert_eq!(
        deep_p.as_deref(),
        Some(nested_id),
        "deep keeps nested page's page_id (NOT flattened to outer page B)"
    );
    assert_eq!(
        deep_s.as_deref(),
        Some(TEST_SPACE_B_ID),
        "deep keeps nested page's space B (NOT flattened to space A)"
    );

    // STRONGEST FORM: the in-tx rederive already equals the full canonical
    // rebuild — running it changes ZERO rows.
    let before = snapshot_page_space_ids(&pool).await;
    agaric_store::cache::rebuild_page_ids(&pool).await.unwrap();
    agaric_store::cache::rebuild_space_ids(&pool).await.unwrap();
    let after = snapshot_page_space_ids(&pool).await;
    assert_eq!(
        before, after,
        "in-tx rederive must match a full RebuildPageIds/rebuild_space_ids (zero-row diff)"
    );
}

/// #2906 no-regression companion: a plain subtree move (NO nested page) must
/// re-derive `page_id`/`space_id` for every descendant AND still equal a full
/// canonical rebuild (zero-row diff). A move stays in its space, so `child`
/// and `grand` carry a stale space (B) for the space step to correct, and
/// `root` none of its own.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_plain_subtree_matches_full_rebuild_2906() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    ensure_test_space(&pool).await; // space A
    ensure_test_space_b(&pool).await; // space B

    let page_a = create_block_inner(&pool, DEV, &mat, "page".into(), "A".into(), None, Some(1))
        .await
        .unwrap();
    let page_b = create_block_inner(&pool, DEV, &mat, "page".into(), "B".into(), None, Some(2))
        .await
        .unwrap();
    let root = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "root".into(),
        Some(page_a.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    let child = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "child".into(),
        Some(root.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    let grand = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "grand".into(),
        Some(child.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    mat.flush_background().await.unwrap();

    assign_to_space(&pool, page_a.id.as_str(), TEST_SPACE_ID).await;
    assign_to_space(&pool, page_b.id.as_str(), TEST_SPACE_ID).await;
    agaric_store::cache::rebuild_page_ids(&pool).await.unwrap();
    agaric_store::cache::rebuild_space_ids(&pool).await.unwrap();
    assign_to_space(&pool, child.id.as_str(), TEST_SPACE_B_ID).await;
    assign_to_space(&pool, grand.id.as_str(), TEST_SPACE_B_ID).await;
    sqlx::query("UPDATE blocks SET space_id = NULL WHERE id = ?")
        .bind(root.id.as_str())
        .execute(&pool)
        .await
        .unwrap();

    // --- MOVE root (with child+grand) from A to B; no flush. ---
    move_block_inner(
        &pool,
        DEV,
        &mat,
        root.id.clone(),
        Some(page_b.id.clone()),
        1,
    )
    .await
    .unwrap();

    // Every moved block must now be on page B, in its space (plain cascade).
    for id in [
        root.id.clone().into_string(),
        child.id.clone().into_string(),
        grand.id.clone().into_string(),
    ] {
        let (p, s) = sqlx::query_as::<_, (Option<String>, Option<String>)>(
            "SELECT page_id, space_id FROM blocks WHERE id = ?",
        )
        .bind(&id)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(p.as_deref(), Some(page_b.id.as_str()), "{id} page_id → B");
        assert_eq!(s.as_deref(), Some(TEST_SPACE_ID), "{id} space_id → A");
    }

    // Zero-row diff vs the full canonical rebuild.
    let before = snapshot_page_space_ids(&pool).await;
    agaric_store::cache::rebuild_page_ids(&pool).await.unwrap();
    agaric_store::cache::rebuild_space_ids(&pool).await.unwrap();
    let after = snapshot_page_space_ids(&pool).await;
    assert_eq!(
        before, after,
        "plain subtree move must match a full rebuild (zero-row diff)"
    );
}

// ======================================================================
// Restore_blocks_by_ids / purge_blocks_by_ids
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_blocks_by_ids_clears_deleted_at_for_n_blocks() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Seed N=4 independently soft-deleted top-level blocks. Different
    // `deleted_at` values stress the multi-root semantic — the "all"
    // variant's roots-share-timestamp shortcut does not apply here.
    for i in 0..4 {
        let id = format!("RBBI{i:03}");
        insert_block(&pool, &id, "content", "rbbi", None, Some(1)).await;
        soft_delete::cascade_soft_delete(&pool, &mat, DEV, &id)
            .await
            .unwrap();
    }

    let ids: Vec<String> = (0..4).map(|i| format!("RBBI{i:03}")).collect();
    let resp = restore_blocks_by_ids_inner(
        &pool,
        DEV,
        &mat,
        ids.clone().into_iter().map(Into::into).collect::<Vec<_>>(),
    )
    .await
    .unwrap();

    assert_eq!(resp.affected_count, 4, "all 4 roots should restore");

    for id in &ids {
        let row = sqlx::query!("SELECT deleted_at FROM blocks WHERE id = ?", id)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert!(
            row.deleted_at.is_none(),
            "block {id} should no longer be soft-deleted"
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_blocks_by_ids_restores_descendants_too() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Two roots, each with a child — cascade-deleted as a single subtree
    // per root. The batch restore should clear `deleted_at` on parents
    // AND children for both roots.
    insert_block(&pool, "RBBIPAR1", "page", "p1", None, Some(1)).await;
    insert_block(
        &pool,
        "RBBICHD1",
        "content",
        "c1",
        Some("RBBIPAR1"),
        Some(1),
    )
    .await;
    insert_block(&pool, "RBBIPAR2", "page", "p2", None, Some(2)).await;
    insert_block(
        &pool,
        "RBBICHD2",
        "content",
        "c2",
        Some("RBBIPAR2"),
        Some(1),
    )
    .await;
    soft_delete::cascade_soft_delete(&pool, &mat, DEV, "RBBIPAR1")
        .await
        .unwrap();
    soft_delete::cascade_soft_delete(&pool, &mat, DEV, "RBBIPAR2")
        .await
        .unwrap();

    let resp =
        restore_blocks_by_ids_inner(&pool, DEV, &mat, vec!["RBBIPAR1".into(), "RBBIPAR2".into()])
            .await
            .unwrap();

    assert_eq!(
        resp.affected_count, 4,
        "two parents + two children should all restore"
    );
    for id in &["RBBIPAR1", "RBBICHD1", "RBBIPAR2", "RBBICHD2"] {
        let row = sqlx::query!("SELECT deleted_at FROM blocks WHERE id = ?", id)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert!(row.deleted_at.is_none(), "{id} should be restored");
    }
}

/// A MISSING id is still silently skipped — there is nothing to restore, and
/// the chunked "restore all in this space" flow legitimately races a
/// concurrent purge of the same row. Mirrors
/// `purge_blocks_by_ids_skips_missing`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_blocks_by_ids_skips_missing() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let resp = restore_blocks_by_ids_inner(&pool, DEV, &mat, vec!["RBBIGHOST".into()])
        .await
        .unwrap();
    assert_eq!(resp.affected_count, 0, "missing ids skip; count must be 0");
}

/// A LIVE id is REFUSED, not skipped — `restore_block_inner` refuses
/// the same id with `block '<id>' is not deleted`, and a batch that silently
/// skipped it left a permanent batch-vs-fold output divergence (the mirror
/// image of the purge asymmetry, one function away).
///
/// This test previously asserted the OPPOSITE (`restore_blocks_by_ids_skips_
/// non_deleted`, "alive + missing ids both skip"). The two halves of that
/// claim were never the same claim: nothing is destroyed by naming a
/// nonexistent id, whereas a live id is a caller whose input disagrees with
/// the world, which the single path treats as an error. The missing half is
/// kept above; the live half is inverted here.
///
/// The refusal must hold in a MIXED batch, where a valid soft-deleted root
/// would otherwise carry the call through — that is the shape that diverged
/// from the fold, and this asserts the whole batch rolls back.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_blocks_by_ids_refuses_a_live_id() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    insert_block(&pool, "RBBIALIVE", "content", "alive", None, Some(1)).await;
    insert_block(&pool, "RBBIDEAD", "content", "dead", None, Some(2)).await;
    delete_block_inner(&pool, DEV, &mat, "RBBIDEAD".into())
        .await
        .expect("soft-delete the restorable root");

    let err = restore_blocks_by_ids_inner(
        &pool,
        DEV,
        &mat,
        vec!["RBBIALIVE".into(), "RBBIDEAD".into(), "RBBIGHOST".into()],
    )
    .await
    .expect_err("a live id must be refused, not silently skipped");
    assert!(
        matches!(err, AppError::InvalidOperation(ref m) if m == "block 'RBBIALIVE' is not deleted"),
        "refusal must reproduce restore_block_inner's message byte-for-byte: {err:?}"
    );

    // Nothing was restored: the refusal aborts the whole transaction, so the
    // soft-deleted root that shared the batch is still tombstoned.
    let row = sqlx::query!("SELECT deleted_at FROM blocks WHERE id = ?", "RBBIDEAD")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(
        row.deleted_at.is_some(),
        "RBBIDEAD must stay tombstoned after a refused batch restore"
    );
    let row = sqlx::query!("SELECT deleted_at FROM blocks WHERE id = ?", "RBBIALIVE")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(
        row.deleted_at.is_none(),
        "live block must remain alive after a refused restore call"
    );
}

/// The refusal above claims to reproduce the single path's message
/// "byte-for-byte". With ONE live id that is trivially true; with TWO it is a
/// claim about WHICH id gets named, and the fold and the batch answer
/// differently unless the probe is ordered.
///
/// The fold refuses the first live id in INPUT order. The probe that shipped
/// was `SELECT b.id FROM blocks b WHERE b.id IN (SELECT value FROM json_each)
/// … LIMIT 1`, which SQLite plans as `SEARCH b` driving a `LIST SUBQUERY` — it
/// walks the `blocks` PK index and takes the lowest matching id, ignoring input
/// order entirely. So the ids here are deliberately in DESCENDING order: input
/// order names `ZZZ`, index order names `AAA`. Ascending input would pass
/// either way, which is why it is not the case under test.
///
/// What this test actually distinguishes, stated precisely because the
/// distinction is not the obvious one: reverting the probe to that shipped
/// shape reddens it (verified on both paths, separately). Deleting ONLY the
/// `ORDER BY je.key` from the current shape does NOT redden it, because
/// `FROM json_each(?1) je JOIN blocks b` plans as `SCAN je` → `SEARCH b`, so
/// the driving table is already the input array and rows arrive in input order
/// by luck of the plan. The `ORDER BY` is retained precisely because that is
/// luck: it is not free to depend on which table SQLite chooses to drive, and
/// nothing here would notice if a future index or SQLite release flipped it.
///
/// Both batch paths are covered: the restore probe and the purge probe
/// (which shipped unordered). Pinning only one would leave the identical
/// defect standing in its twin — the exact shape of the divergence #3838 exists
/// to close.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn batch_live_id_refusal_names_the_first_id_in_input_order() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Two LIVE blocks whose id order is the REVERSE of their input order.
    insert_block(&pool, "AAALIVE", "content", "a", None, Some(1)).await;
    insert_block(&pool, "ZZZLIVE", "content", "z", None, Some(2)).await;

    let err =
        restore_blocks_by_ids_inner(&pool, DEV, &mat, vec!["ZZZLIVE".into(), "AAALIVE".into()])
            .await
            .expect_err("a live id must be refused");
    assert!(
        matches!(err, AppError::InvalidOperation(ref m) if m == "block 'ZZZLIVE' is not deleted"),
        "restore must refuse the FIRST live id in INPUT order, as the fold does \
         (an unordered LIMIT 1 names 'AAALIVE' instead): {err:?}"
    );

    let err = purge_blocks_by_ids_inner(&pool, DEV, &mat, vec!["ZZZLIVE".into(), "AAALIVE".into()])
        .await
        .expect_err("a live id must be refused");
    assert!(
        matches!(err, AppError::InvalidOperation(ref m)
            if m == "block 'ZZZLIVE' must be soft-deleted before purging"),
        "purge must refuse the FIRST live id in INPUT order, as the fold does \
         (an unordered LIMIT 1 names 'AAALIVE' instead): {err:?}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_blocks_by_ids_empty_input_returns_validation_error() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let result = restore_blocks_by_ids_inner(&pool, DEV, &mat, vec![]).await;
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "empty input must return Validation error"
    );
}

/// Input list above the batch cap rejects with
/// `Validation`. Mirrors the delete + purge sibling rejection paths so
/// the per-call cap is uniformly enforced across the four `*_by_ids`
/// commands.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_blocks_by_ids_rejects_oversize_list() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let oversize: Vec<String> = (0..=agaric_store::pagination::MAX_BATCH_BLOCK_IDS)
        .map(|i| format!("ID{i}"))
        .collect();
    let result = restore_blocks_by_ids_inner(
        &pool,
        DEV,
        &mat,
        oversize.into_iter().map(Into::into).collect::<Vec<_>>(),
    )
    .await;
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "oversize list must reject with Validation, got {result:?}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_blocks_by_ids_writes_one_op_log_seq_range() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Seed 3 soft-deleted roots.
    for i in 0..3 {
        let id = format!("RBBOPS{i}");
        insert_block(&pool, &id, "content", "rbbops", None, Some(1)).await;
        soft_delete::cascade_soft_delete(&pool, &mat, DEV, &id)
            .await
            .unwrap();
    }

    // Snapshot the current max seq before the batch call.
    let before_max: i64 =
        sqlx::query_scalar::<_, Option<i64>>("SELECT MAX(seq) FROM op_log WHERE device_id = ?")
            .bind(DEV)
            .fetch_one(&pool)
            .await
            .unwrap()
            .unwrap_or(0);

    let ids: Vec<String> = (0..3).map(|i| format!("RBBOPS{i}")).collect();
    restore_blocks_by_ids_inner(
        &pool,
        DEV,
        &mat,
        ids.into_iter().map(Into::into).collect::<Vec<_>>(),
    )
    .await
    .unwrap();

    // The 3 RestoreBlock ops should have consecutive seqs (no gaps,
    // i.e. one tx, atomic). Read all RestoreBlock op seqs since the
    // baseline; assert they form a contiguous run of length 3.
    let seqs: Vec<i64> = sqlx::query_scalar::<_, i64>(
        "SELECT seq FROM op_log \
         WHERE device_id = ? AND op_type = 'restore_block' AND seq > ? \
         ORDER BY seq ASC",
    )
    .bind(DEV)
    .bind(before_max)
    .fetch_all(&pool)
    .await
    .unwrap();

    assert_eq!(seqs.len(), 3, "exactly 3 RestoreBlock ops appended");
    for w in seqs.windows(2) {
        assert_eq!(
            w[1] - w[0],
            1,
            "ops should be a contiguous seq range (no interleaved writes from other txs)"
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn purge_blocks_by_ids_clears_all_related_state() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Seed a soft-deleted block with rows in several dependent tables;
    // assert each table is wiped after the batch purge.
    insert_block(&pool, "PBBISTATE", "content", "doomed", None, Some(1)).await;
    // block_properties — owned property
    sqlx::query("INSERT INTO block_properties (block_id, key, value_text) VALUES (?, ?, ?)")
        .bind("PBBISTATE")
        .bind("note")
        .bind("hello")
        .execute(&pool)
        .await
        .unwrap();
    // attachments
    sqlx::query(
        "INSERT INTO attachments (id, block_id, mime_type, filename, size_bytes, fs_path, created_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind("ATTPBBI001")
    .bind("PBBISTATE")
    .bind("text/plain")
    .bind("pbbistate.txt")
    .bind(11_i64)
    .bind("attachments/pbbistate.txt")
    .bind(FIXED_TS)
    .execute(&pool)
    .await
    .unwrap();
    // block_drafts (post-migration 0038 schema: block_id PK + content + updated_at)
    sqlx::query("INSERT INTO block_drafts (block_id, content, updated_at) VALUES (?, ?, ?)")
        .bind("PBBISTATE")
        .bind("draft text")
        .bind(FIXED_TS)
        .execute(&pool)
        .await
        .unwrap();
    // page_aliases (the row only matters per-id; block_type is content
    // here but the aliases FK only checks block existence)
    sqlx::query("INSERT INTO page_aliases (page_id, alias) VALUES (?, ?)")
        .bind("PBBISTATE")
        .bind("doomed-alias")
        .execute(&pool)
        .await
        .unwrap();
    // projected_agenda_cache
    sqlx::query(
        "INSERT INTO projected_agenda_cache (block_id, projected_date, source) VALUES (?, ?, ?)",
    )
    .bind("PBBISTATE")
    .bind("2025-06-15")
    .bind("due_date")
    .execute(&pool)
    .await
    .unwrap();

    soft_delete::cascade_soft_delete(&pool, &mat, DEV, "PBBISTATE")
        .await
        .unwrap();

    let resp = purge_blocks_by_ids_inner(&pool, DEV, &mat, vec!["PBBISTATE".into()])
        .await
        .unwrap();
    assert_eq!(resp.affected_count, 1, "single block should have purged");

    // Each cleanup-chain table should be empty for this block_id.
    let assertions: &[(&str, &str)] = &[
        ("blocks", "id"),
        ("block_properties", "block_id"),
        ("attachments", "block_id"),
        ("block_drafts", "block_id"),
        ("page_aliases", "page_id"),
        ("projected_agenda_cache", "block_id"),
    ];
    for (table, col) in assertions {
        let n: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
            "SELECT COUNT(*) FROM {table} WHERE {col} = ?"
        )))
        .bind("PBBISTATE")
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(
            n, 0,
            "{table}.{col}=PBBISTATE rows should be gone after purge"
        );
    }
}

/// A MISSING id is still silently skipped — nothing exists to destroy, and
/// the chunked "empty trash in this space" flow legitimately races a
/// concurrent purge of the same row.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn purge_blocks_by_ids_skips_missing() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let resp = purge_blocks_by_ids_inner(&pool, DEV, &mat, vec!["PBBIGHOST".into()])
        .await
        .unwrap();
    assert_eq!(resp.affected_count, 0, "missing ids skip; count must be 0");
}

/// A LIVE id is REFUSED, not skipped — `purge_block_inner` refuses the
/// same id, and the pre-fix "silently drop it" reading was only ever true of
/// the OP LOG: the physical cascade was seeded from the raw input list and
/// hard-deleted the live block's whole subtree with no op and no sync.
///
/// The refusal must hold even in a MIXED batch, where a valid soft-deleted
/// root would otherwise carry the cascade over the live row — that is the
/// shape that lost data, and this asserts the whole batch rolls back.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn purge_blocks_by_ids_refuses_a_live_id() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    insert_block(&pool, "PBBIALIVE", "content", "alive", None, Some(1)).await;
    insert_block(&pool, "PBBIDEAD", "content", "dead", None, Some(2)).await;
    delete_block_inner(&pool, DEV, &mat, "PBBIDEAD".into())
        .await
        .expect("soft-delete the purgeable root");

    let err = purge_blocks_by_ids_inner(
        &pool,
        DEV,
        &mat,
        vec!["PBBIALIVE".into(), "PBBIDEAD".into(), "PBBIGHOST".into()],
    )
    .await
    .expect_err("a live id must be refused, not silently dropped");
    assert!(
        matches!(err, AppError::InvalidOperation(ref m) if m.contains("PBBIALIVE")),
        "refusal must name the live block: {err:?}"
    );

    // Nothing was purged: the live block AND the soft-deleted root both
    // survive, because the refusal aborts the whole transaction.
    for id in ["PBBIALIVE", "PBBIDEAD"] {
        let n = sqlx::query_scalar!("SELECT COUNT(*) FROM blocks WHERE id = ?", id)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(n, 1, "{id} must survive a refused batch purge");
    }
    let row = sqlx::query!("SELECT deleted_at FROM blocks WHERE id = ?", "PBBIALIVE")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(
        row.deleted_at.is_none(),
        "live block must remain alive after a refused purge call"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn purge_blocks_by_ids_empty_input_returns_validation_error() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let result = purge_blocks_by_ids_inner(&pool, DEV, &mat, vec![]).await;
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "empty input must return Validation error"
    );
}

// Delete_blocks_by_ids atomic-abort, verified against the
// ACTUAL production seam.
//
// The audit asked for a "genuine mid-tx rollback" where a valid block's
// soft-delete is *written and then reverted*. Reading `delete_blocks_by_ids_inner`
// (crud.rs) closely, that exact shape does NOT exist: every per-root failure
// guard runs BEFORE any write. The order inside the single `BEGIN IMMEDIATE`
// tx is:
//   1. resolve `live_roots` (read-only),
//   2. the non-empty-space refusal guard over EVERY root (read-only; aborts
//      with `InvalidOperation` if any root is a populated space),
//   3. ONLY THEN the per-root op_log appends, and
//   4. the single cascade `UPDATE blocks SET deleted_at = ?`.
// So the space refusal is structurally a *pre-write* abort: when it fires no
// `op_log` row and no `deleted_at` write has happened yet for ANY root,
// deletable or not. There is no inducible point where one root's soft-delete
// is committed to the tx and a LATER root then aborts the same tx (the only
// post-`begin_immediate` per-root steps —
// `resolve_block_space`, the cascade CTE, the tag/pages-cache recompute — are
// all read-only or bounded SQL that cannot fail for valid rows). Engineering a
// "written-then-reverted" delete would require reordering the guard, i.e. a
// production change, which #2049 explicitly forbids.
//
// What IS genuinely testable, and what this test proves (strictly stronger
// than the pre-tx capacity-reject below, which never opens a tx at all):
// the space refusal fires INSIDE the IMMEDIATE tx and the whole batch is
// all-or-nothing — a co-batched, genuinely-deletable block is NOT
// partially soft-deleted and contributes NO op_log row. A POSITIVE CONTROL
// (the same block deleted ALONE) proves the block really was deletable, so
// its survival in the mixed batch is caused by the abort, not by the block
// being independently un-deletable (the trivial-pass trap #2049 is about).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_blocks_by_ids_space_refusal_aborts_whole_batch() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // A registered space (`mark_block_as_space` fires the 0089 trigger that
    // inserts the `spaces` registry row) made NON-EMPTY by a child page whose
    // `blocks.space_id` points at it — the exact condition the per-root guard
    // refuses (`cannot delete space '…': it contains N pages`).
    insert_block(&pool, "DBI_SPACE", "page", "Space", None, None).await;
    mark_block_as_space(&pool, "DBI_SPACE").await;
    insert_block(&pool, "DBI_CHILD_PG", "page", "child page", None, Some(1)).await;
    sqlx::query("UPDATE blocks SET space_id = ? WHERE id = ?")
        .bind("DBI_SPACE")
        .bind("DBI_CHILD_PG")
        .execute(&pool)
        .await
        .unwrap();

    // A plain content block that IS deletable on its own (the positive control
    // below proves it).
    insert_block(&pool, "DBI_DELME", "content", "delete me", None, Some(2)).await;

    let pre_ops: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM op_log WHERE device_id = ?", DEV)
        .fetch_one(&pool)
        .await
        .unwrap();

    // Mixed batch: the deletable block FIRST, the non-empty space SECOND.
    // The whole tx must abort with InvalidOperation.
    let result = delete_blocks_by_ids_inner(
        &pool,
        DEV,
        &mat,
        vec!["DBI_DELME".into(), "DBI_SPACE".into()],
    )
    .await;
    assert!(
        matches!(result, Err(AppError::InvalidOperation(_))),
        "deleting a non-empty space in the batch must abort with InvalidOperation, got {result:?}"
    );

    // All-or-nothing: the co-batched deletable block is NOT soft-deleted …
    let delme_deleted: Option<i64> =
        sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = ?")
            .bind("DBI_DELME")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert!(
        delme_deleted.is_none(),
        "aborted batch must leave the co-batched deletable block's deleted_at NULL \
         (no partial soft-delete), got {delme_deleted:?}"
    );
    // … and NO op_log row was persisted for the aborted batch.
    let post_ops: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM op_log WHERE device_id = ?", DEV)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        pre_ops, post_ops,
        "aborted batch must persist zero op_log rows (no DeleteBlock op for the deletable root)"
    );

    // POSITIVE CONTROL — the same block, deleted ALONE, IS soft-deleted. This
    // proves DBI_DELME was genuinely deletable, so its survival above is the
    // abort's doing, not a trivial "nothing was ever deletable" pass.
    let control = delete_blocks_by_ids_inner(&pool, DEV, &mat, vec!["DBI_DELME".into()])
        .await
        .expect("the deletable block must delete cleanly when batched alone")
        .deleted_count;
    assert_eq!(control, 1, "control: exactly one block soft-deleted");
    let delme_deleted_after: Option<i64> =
        sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = ?")
            .bind("DBI_DELME")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert!(
        delme_deleted_after.is_some(),
        "control: the block's deleted_at must be stamped when deleted alone"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn purge_blocks_by_ids_rejects_oversized_batch() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Capacity check kicks in BEFORE any tx work — the cap rejection
    // path is itself a fast `Validation` return that never opens a transaction.
    insert_block(&pool, "PBBIROLL", "content", "doomed", None, Some(1)).await;
    soft_delete::cascade_soft_delete(&pool, &mat, DEV, "PBBIROLL")
        .await
        .unwrap();

    let oversized: Vec<String> = (0..=agaric_store::pagination::MAX_BATCH_BLOCK_IDS)
        .map(|i| format!("X{i:04}"))
        .collect();
    let result = purge_blocks_by_ids_inner(
        &pool,
        DEV,
        &mat,
        oversized.into_iter().map(Into::into).collect::<Vec<_>>(),
    )
    .await;
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "oversized input must return Validation"
    );

    // The pre-existing soft-deleted block must still be there — i.e.
    // the rejected call did not partially mutate state.
    let exists: Option<i64> = sqlx::query_scalar::<_, i64>("SELECT 1 FROM blocks WHERE id = ?")
        .bind("PBBIROLL")
        .fetch_optional(&pool)
        .await
        .unwrap();
    assert!(
        exists.is_some(),
        "block must remain after a rejected oversized batch"
    );
}

// ======================================================================
// list_blocks
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_blocks_no_filters_returns_top_level() {
    let (pool, _dir) = test_pool().await;

    insert_block(&pool, "TOP1", "content", "a", None, Some(1)).await;
    insert_block(&pool, "TOP2", "content", "b", None, Some(2)).await;
    insert_block(&pool, "CHILD1", "content", "c", Some("TOP1"), Some(1)).await;

    assign_all_to_test_space(&pool).await;
    let resp = list_blocks_inner(
        &pool,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        TEST_SPACE_ID.into(), //  Phase 2: space_id unscoped
    )
    .await
    .unwrap();

    assert_eq!(
        resp.items.len(),
        2,
        "should only return top-level blocks (parent_id IS NULL)"
    );
    let ids: Vec<&str> = resp.items.iter().map(|b| b.id.as_str()).collect();
    assert!(ids.contains(&"TOP1"), "TOP1 should be in results");
    assert!(ids.contains(&"TOP2"), "TOP2 should be in results");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_blocks_with_block_type_filter() {
    let (pool, _dir) = test_pool().await;

    insert_block(&pool, "PAGE1", "page", "my page", None, Some(1)).await;
    insert_block(&pool, "TAG1", "tag", "urgent", None, None).await;
    insert_block(&pool, "CONT1", "content", "hello", None, Some(2)).await;

    assign_all_to_test_space(&pool).await;
    let resp = list_blocks_inner(
        &pool,
        None,
        Some("page".into()),
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        TEST_SPACE_ID.into(), //  Phase 2: space_id unscoped
    )
    .await
    .unwrap();

    assert_eq!(resp.items.len(), 1, "should filter to page type only");
    assert_eq!(resp.items[0].id, "PAGE1", "only page block should match");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_blocks_with_parent_id_filter() {
    let (pool, _dir) = test_pool().await;

    insert_block(&pool, "PAR", "page", "parent", None, Some(1)).await;
    insert_block(&pool, "CH1", "content", "child 1", Some("PAR"), Some(1)).await;
    insert_block(&pool, "CH2", "content", "child 2", Some("PAR"), Some(2)).await;
    insert_block(&pool, "OTHER", "content", "other", None, Some(2)).await;

    assign_all_to_test_space(&pool).await;
    let resp = list_blocks_inner(
        &pool,
        Some("PAR".into()),
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        TEST_SPACE_ID.into(), //  Phase 2: space_id unscoped
    )
    .await
    .unwrap();

    assert_eq!(resp.items.len(), 2, "should return only children of PAR");
    let ids: Vec<&str> = resp.items.iter().map(|b| b.id.as_str()).collect();
    assert!(ids.contains(&"CH1"), "CH1 should be in children results");
    assert!(ids.contains(&"CH2"), "CH2 should be in children results");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_blocks_with_tag_id_filter() {
    let (pool, _dir) = test_pool().await;

    // Create a tag and a content block, then associate them
    insert_block(&pool, "TAG_FILTER", "tag", "urgent", None, None).await;
    insert_block(&pool, "TAGGED_BLK", "content", "tagged item", None, Some(1)).await;
    sqlx::query("INSERT INTO block_tags (block_id, tag_id) VALUES (?, ?)")
        .bind("TAGGED_BLK")
        .bind("TAG_FILTER")
        .execute(&pool)
        .await
        .unwrap();

    assign_all_to_test_space(&pool).await;
    let resp = list_blocks_inner(
        &pool,
        None,
        None,
        Some("TAG_FILTER".into()),
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        TEST_SPACE_ID.into(), //  Phase 2: space_id unscoped
    )
    .await
    .unwrap();

    assert_eq!(
        resp.items.len(),
        1,
        "should return blocks tagged with TAG_FILTER"
    );
    assert_eq!(
        resp.items[0].id, "TAGGED_BLK",
        "tagged block should be returned"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_blocks_show_deleted_returns_trash() {
    let (pool, _dir) = test_pool().await;

    insert_block(&pool, "ALIVE", "content", "alive", None, Some(1)).await;
    insert_block(&pool, "DEAD", "content", "dead", None, Some(2)).await;

    sqlx::query("UPDATE blocks SET deleted_at = ? WHERE id = 'DEAD'")
        .bind(FIXED_TS)
        .execute(&pool)
        .await
        .unwrap();

    assign_all_to_test_space(&pool).await;
    let resp = list_trash_inner(&pool, None, None, TEST_SPACE_ID.into(), false)
        .await
        .unwrap();

    assert_eq!(
        resp.items.len(),
        1,
        "trash should contain only deleted blocks"
    );
    assert_eq!(
        resp.items[0].id, "DEAD",
        "only deleted block should appear in trash"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_blocks_rejects_conflicting_filters() {
    let (pool, _dir) = test_pool().await;

    // parent_id + block_type
    assign_all_to_test_space(&pool).await;
    let result = list_blocks_inner(
        &pool,
        Some("P1".into()),
        Some("page".into()),
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        TEST_SPACE_ID.into(), //  Phase 2: space_id unscoped
    )
    .await;
    assert!(
        matches!(result, Err(AppError::Validation { message: ref msg, .. }) if msg.contains("conflicting filters")),
        "parent_id + block_type should be rejected: {result:?}"
    );

    // parent_id + agenda_date
    let result = list_blocks_inner(
        &pool,
        Some("P1".into()),
        None,
        None,
        Some("2025-01-15".into()),
        None,
        None,
        None,
        None,
        None,
        None,
        TEST_SPACE_ID.into(), //  Phase 2: space_id unscoped
    )
    .await;
    assert!(
        matches!(result, Err(AppError::Validation { message: ref msg, .. }) if msg.contains("conflicting filters")),
        "parent_id + agenda_date should be rejected: {result:?}"
    );

    // Three filters at once
    let result = list_blocks_inner(
        &pool,
        Some("P1".into()),
        Some("page".into()),
        Some("T1".into()),
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        TEST_SPACE_ID.into(), //  Phase 2: space_id unscoped
    )
    .await;
    assert!(
        matches!(result, Err(AppError::Validation { message: ref msg, .. }) if msg.contains("conflicting filters")),
        "three filters should be rejected: {result:?}"
    );
}

// Phase 4 — the legacy `list_blocks_rejects_space_id_with_*`
// tests (agenda_date / agenda_date_range / tag_id) have been removed.
// Phase 4 dropped the rejection guard: agenda and tag filters now
// thread `space_id` through their pagination helpers
// (`pagination::list_agenda`, `list_agenda_range`, `list_by_tag`), so
// the combination is supported and returns the correct space-scoped
// result set. Coverage of the success path lives alongside the other
// space-scoped tests in `agenda_cmd_tests.rs::*_feat3p4` and
// `block_cmd_tests.rs::list_blocks_single_filter_is_accepted`.

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_blocks_single_filter_is_accepted() {
    let (pool, _dir) = test_pool().await;
    assign_all_to_test_space(&pool).await;

    // Each single filter should succeed (may return empty results — that's fine).
    assert!(
        list_blocks_inner(
            &pool,
            Some("P1".into()),
            None,
            None,
            None,
            None,
            None,
            None,
            None,
            None,
            None,
            TEST_SPACE_ID.into(), //  Phase 2: space_id unscoped
        )
        .await
        .is_ok(),
        "parent_id alone should be accepted"
    );
    assert!(
        list_blocks_inner(
            &pool,
            None,
            Some("page".into()),
            None,
            None,
            None,
            None,
            None,
            None,
            None,
            None,
            TEST_SPACE_ID.into(), //  Phase 2: space_id unscoped
        )
        .await
        .is_ok(),
        "block_type alone should be accepted"
    );
    assert!(
        list_trash_inner(&pool, None, None, TEST_SPACE_ID.into(), false)
            .await
            .is_ok(),
        "list_trash alone should be accepted"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_blocks_empty_db_returns_empty_page() {
    let (pool, _dir) = test_pool().await;

    assign_all_to_test_space(&pool).await;
    let resp = list_blocks_inner(
        &pool,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        TEST_SPACE_ID.into(), //  Phase 2: space_id unscoped
    )
    .await
    .unwrap();

    assert!(
        resp.items.is_empty(),
        "empty DB should return empty items list"
    );
    assert!(
        resp.next_cursor.is_none(),
        "empty DB should have no next cursor"
    );
}

// ======================================================================
// get_block
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn get_block_returns_single_block() {
    let (pool, _dir) = test_pool().await;

    insert_block(&pool, "BLK001", "content", "hello", None, Some(1)).await;

    let block = get_block_inner(&pool, "BLK001".into()).await.unwrap();
    assert_eq!(block.id, "BLK001", "returned block ID should match");
    assert_eq!(block.block_type, "content", "block_type should be content");
    assert_eq!(
        block.content,
        Some("hello".into()),
        "content should match inserted value"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn get_block_nonexistent_returns_not_found() {
    let (pool, _dir) = test_pool().await;

    let result = get_block_inner(&pool, "NOPE".into()).await;
    assert!(
        matches!(result, Err(AppError::NotFound(_))),
        "get_block on nonexistent ID should return NotFound"
    );
}

/// Pin the deliberate "include soft-deleted rows" contract on
/// `get_block_inner`. Trash UI / restore / purge / undo / snapshot
/// flows depend on this shape: the public read surfaces moved to
/// [`get_active_block_inner`] (which filters `deleted_at IS NULL`)
/// In the audit, leaving `get_block_inner` for callers that
/// genuinely need to inspect tombstoned rows. If a future refactor
/// adds the filter back into this function, this test fails — at
/// which point either the trash/restore flows need their own helper
/// or the audit conclusion needs to be revisited.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn get_block_inner_returns_soft_deleted_block() {
    let (pool, _dir) = test_pool().await;

    insert_block(&pool, "DELBLK", "content", "will be deleted", None, Some(1)).await;

    // Soft-delete the block
    sqlx::query("UPDATE blocks SET deleted_at = ? WHERE id = 'DELBLK'")
        .bind(FIXED_TS)
        .execute(&pool)
        .await
        .unwrap();

    // get_block_inner must still return soft-deleted rows so trash /
    // restore / undo paths can inspect them (unlike list_blocks which
    // excludes deleted rows by default, and unlike get_active_block_inner
    // which surfaces them as NotFound).
    let block = get_block_inner(&pool, "DELBLK".into()).await.unwrap();
    assert_eq!(
        block.id, "DELBLK",
        "deleted block should still be retrievable"
    );
    assert_eq!(
        block.deleted_at,
        Some(FIXED_TS),
        "get_block_inner should return deleted_at for soft-deleted blocks"
    );
}

// ======================================================================
// get_active_block_inner
// ======================================================================

/// Pin that `get_active_block_inner` returns active rows.
/// The active-only counterpart of `get_block_inner` is the public
/// read surface (Tauri IPC `get_block`, MCP `get_block`,
/// `export_page_markdown_inner`, `get_page_inner`). On a live row
/// it must round-trip the same shape as `get_block_inner`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn get_active_block_inner_returns_live_block() {
    let (pool, _dir) = test_pool().await;

    insert_block(&pool, "LIVE01", "content", "alive", None, Some(1)).await;

    let block = get_active_block_inner(&pool, "LIVE01".into())
        .await
        .unwrap();
    assert_eq!(block.id, "LIVE01", "returned block ID should match");
    assert_eq!(
        block.content,
        Some("alive".into()),
        "content should match inserted value"
    );
    assert!(
        block.deleted_at.is_none(),
        "live block must not carry deleted_at"
    );
}

/// Pin that `get_active_block_inner` rejects soft-deleted
/// rows with `NotFound`. This is the bug-fix contract: a tombstoned
/// row must NEVER reach the public read surface. If a future
/// refactor drops the `AND deleted_at IS NULL` predicate from the
/// SQL, this test fails and the leak is caught at CI time.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn get_active_block_inner_returns_not_found_for_soft_deleted() {
    let (pool, _dir) = test_pool().await;

    insert_block(&pool, "TOMB01", "content", "tombstoned", None, Some(1)).await;

    // Soft-delete the block.
    sqlx::query("UPDATE blocks SET deleted_at = ? WHERE id = 'TOMB01'")
        .bind(FIXED_TS)
        .execute(&pool)
        .await
        .unwrap();

    let result = get_active_block_inner(&pool, "TOMB01".into()).await;
    assert!(
        matches!(result, Err(AppError::NotFound(_))),
        "get_active_block_inner must surface soft-deleted rows as NotFound, got: {result:?}"
    );
}

/// Pin that `get_active_block_inner` returns NotFound for
/// IDs that don't exist at all (same shape as `get_block_inner` for
/// missing rows — the predicate just adds a second case where we
/// hit NotFound).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn get_active_block_inner_nonexistent_returns_not_found() {
    let (pool, _dir) = test_pool().await;

    let result = get_active_block_inner(&pool, "NOPE".into()).await;
    assert!(
        matches!(result, Err(AppError::NotFound(_))),
        "get_active_block_inner on a missing ID should return NotFound, got: {result:?}"
    );
}

// ======================================================================
// move_block
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_block_basic_reparent() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Setup: two parents and a child under parent A
    insert_block(&pool, "MV_PAR_A", "page", "parent A", None, Some(1)).await;
    insert_block(&pool, "MV_PAR_B", "page", "parent B", None, Some(2)).await;
    insert_block(
        &pool,
        "MV_CHILD",
        "content",
        "child",
        Some("MV_PAR_A"),
        Some(1),
    )
    .await;

    let resp = move_block_inner(
        &pool,
        DEV,
        &mat,
        "MV_CHILD".into(),
        Some("MV_PAR_B".into()),
        5,
    )
    .await
    .unwrap();

    assert_eq!(
        resp.block_id, "MV_CHILD",
        "block_id should match moved block"
    );
    assert_eq!(
        resp.new_parent_id,
        Some("MV_PAR_B".into()),
        "new_parent_id should be parent B"
    );
    // New_index 5 ⇒ provisional dense 1-based rank = new_index + 1 = 6.
    assert_eq!(
        resp.new_position, 6,
        "new_index 5 ⇒ provisional dense rank 6"
    );

    // Verify DB state
    let row = sqlx::query!(
        "SELECT parent_id, position FROM blocks WHERE id = ?",
        "MV_CHILD"
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        row.parent_id,
        Some("MV_PAR_B".into()),
        "parent_id should be updated in DB"
    );
    assert_eq!(
        row.position,
        Some(6),
        "provisional rank should be updated in DB"
    );

    // Verify op_log entry
    let count: i64 = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM op_log WHERE device_id = ? AND op_type = 'move_block'",
        DEV
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(count, 1, "exactly one move_block op should be logged");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_block_to_root() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Setup: a parent and a child under it
    insert_block(&pool, "MV_ROOT_PAR", "page", "parent", None, Some(1)).await;
    insert_block(
        &pool,
        "MV_ROOT_CHD",
        "content",
        "child",
        Some("MV_ROOT_PAR"),
        Some(1),
    )
    .await;

    // Move child to root (new_parent_id = None)
    let resp = move_block_inner(&pool, DEV, &mat, "MV_ROOT_CHD".into(), None, 10)
        .await
        .unwrap();

    assert_eq!(
        resp.block_id, "MV_ROOT_CHD",
        "block_id should match moved block"
    );
    assert!(
        resp.new_parent_id.is_none(),
        "new_parent_id should be None for root move"
    );
    // New_index 10 ⇒ provisional dense 1-based rank = new_index + 1 = 11.
    assert_eq!(
        resp.new_position, 11,
        "new_index 10 ⇒ provisional dense rank 11"
    );

    // Verify DB state
    let row = sqlx::query!(
        "SELECT parent_id, position FROM blocks WHERE id = ?",
        "MV_ROOT_CHD"
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(
        row.parent_id.is_none(),
        "parent_id should be NULL in DB after move to root"
    );
    assert_eq!(
        row.position,
        Some(11),
        "provisional rank should be updated in DB"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_block_nonexistent_returns_not_found() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let result = move_block_inner(&pool, DEV, &mat, "NONEXISTENT".into(), None, 1).await;

    assert!(
        matches!(result, Err(AppError::NotFound(_))),
        "should return NotFound for nonexistent block"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_block_deleted_returns_error() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    insert_block(&pool, "MV_DEL", "content", "deleted block", None, Some(1)).await;

    // Soft-delete the block
    sqlx::query("UPDATE blocks SET deleted_at = ? WHERE id = 'MV_DEL'")
        .bind(FIXED_TS)
        .execute(&pool)
        .await
        .unwrap();

    let result = move_block_inner(&pool, DEV, &mat, "MV_DEL".into(), None, 1).await;

    assert!(
        matches!(result, Err(AppError::NotFound(_))),
        "moving a deleted block should return NotFound"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_block_to_deleted_parent_returns_error() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    insert_block(&pool, "MV_BLK", "content", "block", None, Some(1)).await;
    insert_block(&pool, "MV_DEL_PAR", "page", "deleted parent", None, Some(2)).await;

    // Soft-delete the parent
    sqlx::query("UPDATE blocks SET deleted_at = ? WHERE id = 'MV_DEL_PAR'")
        .bind(FIXED_TS)
        .execute(&pool)
        .await
        .unwrap();

    let result = move_block_inner(
        &pool,
        DEV,
        &mat,
        "MV_BLK".into(),
        Some("MV_DEL_PAR".into()),
        1,
    )
    .await;

    assert!(
        matches!(result, Err(AppError::NotFound(_))),
        "moving to a deleted parent should return NotFound"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_block_to_tag_parent_returns_validation_error() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    insert_block(&pool, "MV_TAG_PAGE", "page", "page", None, Some(1)).await;
    insert_block(
        &pool,
        "MV_TAG_BLK",
        "content",
        "block",
        Some("MV_TAG_PAGE"),
        Some(1),
    )
    .await;
    insert_block(&pool, "MV_TAG_PAR", "tag", "urgent", None, Some(2)).await;

    let result = move_block_inner(
        &pool,
        DEV,
        &mat,
        "MV_TAG_BLK".into(),
        Some("MV_TAG_PAR".into()),
        1,
    )
    .await;

    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "the tag view is read-only, so a move under a tag should be rejected, got: {result:?}"
    );

    let children: i64 = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM blocks WHERE parent_id = ?",
        "MV_TAG_PAR"
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(children, 0, "the tag should still have no children");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_block_to_self_returns_error() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    insert_block(&pool, "MV_SELF", "content", "self ref", None, Some(1)).await;

    let result = move_block_inner(
        &pool,
        DEV,
        &mat,
        "MV_SELF".into(),
        Some("MV_SELF".into()),
        1,
    )
    .await;

    assert!(
        matches!(result, Err(AppError::InvalidOperation(_))),
        "block_id == new_parent_id should return InvalidOperation, got: {result:?}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_block_cycle_grandchild_to_grandparent_returns_error() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Build A→B→C hierarchy
    insert_block(&pool, "CYC_A", "page", "A", None, Some(1)).await;
    insert_block(&pool, "CYC_B", "content", "B", Some("CYC_A"), Some(1)).await;
    insert_block(&pool, "CYC_C", "content", "C", Some("CYC_B"), Some(1)).await;

    // Try moving A under C — should create cycle A→B→C→A
    let result = move_block_inner(&pool, DEV, &mat, "CYC_A".into(), Some("CYC_C".into()), 1).await;

    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "moving A under its grandchild C should detect cycle, got: {result:?}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_block_to_non_ancestor_succeeds() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Build A→B and separate C
    insert_block(&pool, "NC_A", "page", "A", None, Some(1)).await;
    insert_block(&pool, "NC_B", "content", "B", Some("NC_A"), Some(1)).await;
    insert_block(&pool, "NC_C", "page", "C", None, Some(2)).await;

    // Move B under C — no cycle, should succeed
    let resp = move_block_inner(&pool, DEV, &mat, "NC_B".into(), Some("NC_C".into()), 1)
        .await
        .unwrap();

    assert_eq!(
        resp.new_parent_id,
        Some("NC_C".into()),
        "block should be reparented to C"
    );
}

// ── #928: subtree-aware depth clamp ──────────────────────────────
//
// Finding 1c's depth-clamp case: the clamp must account for the MOVED
// block's own subtree depth, not just the target parent's depth. A
// shallow target + a deep moved subtree can still overflow
// MAX_BLOCK_DEPTH. `move_block_inner` computes
// `parent_depth + 1 + subtree_depth` and rejects when it exceeds the
// bound — this pins the subtree dimension the single-block test above
// (a depth-1 loose block) does not exercise.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_block_with_deep_subtree_exceeding_max_depth_returns_validation_error() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Target chain: page → t1 → … → t10 (target leaf at depth 10).
    let target_depth = MAX_BLOCK_DEPTH / 2; // 10
    insert_block(&pool, "SUB_PAGE", "page", "root", None, Some(1)).await;
    let mut target_parent = "SUB_PAGE".to_string();
    for i in 1..=target_depth {
        let id = format!("SUB_T{i:02}");
        insert_block(&pool, &id, "content", "t", Some(&target_parent), Some(1)).await;
        target_parent = id;
    }

    // Moved subtree: a separate chain m_root → m1 → … → m11 whose own
    // depth (subtree_depth = 11) plus the target leaf's depth (10) plus 1
    // for the move exceeds MAX_BLOCK_DEPTH (20).
    insert_block(&pool, "SUB_MROOT", "content", "m", None, Some(99)).await;
    let mut moved_parent = "SUB_MROOT".to_string();
    for i in 1..=(MAX_BLOCK_DEPTH / 2 + 1) {
        let id = format!("SUB_M{i:02}");
        insert_block(&pool, &id, "content", "m", Some(&moved_parent), Some(1)).await;
        moved_parent = id;
    }

    // parent_depth(target leaf)=10, subtree_depth(m_root)=11 ⇒
    // 10 + 1 + 11 = 22 > 20 ⇒ Validation.
    let result = move_block_inner(
        &pool,
        DEV,
        &mat,
        "SUB_MROOT".into(),
        Some(target_parent.into()),
        0,
    )
    .await;

    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "moving a deep subtree past MAX_BLOCK_DEPTH must return Validation, got: {result:?}"
    );
}

// ── #74: max nesting depth guard ─────────────────────────────────

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_block_exceeding_max_depth_returns_validation_error() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Build a chain of MAX_BLOCK_DEPTH levels: page→b1→b2→...→b20
    insert_block(&pool, "DEPTH_PAGE", "page", "root", None, Some(1)).await;
    let mut parent = "DEPTH_PAGE".to_string();
    for i in 1..=MAX_BLOCK_DEPTH {
        let id = format!("DEPTH_{i:02}");
        insert_block(
            &pool,
            &id,
            "content",
            &format!("level {i}"),
            Some(&parent),
            Some(1),
        )
        .await;
        parent = id;
    }

    // Create a loose block to try nesting under the deepest
    insert_block(&pool, "DEPTH_EXTRA", "content", "extra", None, Some(99)).await;

    // Try moving the loose block under the deepest level — should fail
    let result = move_block_inner(
        &pool,
        DEV,
        &mat,
        "DEPTH_EXTRA".into(),
        Some(parent.into()),
        1,
    )
    .await;

    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "moving beyond MAX_BLOCK_DEPTH should return Validation, got: {result:?}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_block_at_depth_limit_succeeds() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Build a chain of MAX_BLOCK_DEPTH - 1 levels
    insert_block(&pool, "DLIM_PAGE", "page", "root", None, Some(1)).await;
    let mut parent = "DLIM_PAGE".to_string();
    for i in 1..MAX_BLOCK_DEPTH {
        let id = format!("DLIM_{i:02}");
        insert_block(
            &pool,
            &id,
            "content",
            &format!("level {i}"),
            Some(&parent),
            Some(1),
        )
        .await;
        parent = id;
    }

    // Create a loose block and move under the (MAX_BLOCK_DEPTH - 1)th level — should succeed
    insert_block(&pool, "DLIM_OK", "content", "ok", None, Some(99)).await;

    let result = move_block_inner(&pool, DEV, &mat, "DLIM_OK".into(), Some(parent.into()), 1).await;

    assert!(
        result.is_ok(),
        "moving to exactly MAX_BLOCK_DEPTH should succeed, got: {result:?}"
    );
}

// ── MAX_BLOCK_DEPTH enforced in create_block_in_tx ─────────────────
//
// `move_block_inner` already rejects moves that would push the subtree past
// The documented limit (docs/architecture/data-and-events.md § Everything is a block). closed the asymmetry on
// the create side: a user used to be able to repeatedly create blocks under
// the deepest leaf and drift past the bound. The recursive CTE inside
// `create_block_in_tx` now computes parent_depth and rejects when
// parent_depth + 1 > MAX_BLOCK_DEPTH.

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_block_at_max_depth_succeeds() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Build a chain of MAX_BLOCK_DEPTH - 1 levels under a page. The deepest
    // existing block is at depth (MAX_BLOCK_DEPTH - 1); creating one more
    // under it lands at exactly MAX_BLOCK_DEPTH = OK.
    insert_block(&pool, "CDLIM_PAGE", "page", "root", None, Some(1)).await;
    let mut parent = "CDLIM_PAGE".to_string();
    for i in 1..MAX_BLOCK_DEPTH {
        let id = format!("CDLIM_{i:02}");
        insert_block(
            &pool,
            &id,
            "content",
            &format!("level {i}"),
            Some(&parent),
            Some(1),
        )
        .await;
        parent = id;
    }

    let result = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "at-limit".into(),
        Some(parent.into()),
        Some(1),
    )
    .await;

    assert!(
        result.is_ok(),
        "create at exactly MAX_BLOCK_DEPTH should succeed, got: {result:?}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_block_exceeding_max_depth_returns_validation_error() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Build a chain of MAX_BLOCK_DEPTH levels: page→b1→...→b20. The deepest
    // existing block is at depth MAX_BLOCK_DEPTH; creating one more under it
    // would push the new block to depth MAX_BLOCK_DEPTH + 1 = rejected.
    insert_block(&pool, "CDOVER_PAGE", "page", "root", None, Some(1)).await;
    let mut parent = "CDOVER_PAGE".to_string();
    for i in 1..=MAX_BLOCK_DEPTH {
        let id = format!("CDOVER_{i:02}");
        insert_block(
            &pool,
            &id,
            "content",
            &format!("level {i}"),
            Some(&parent),
            Some(1),
        )
        .await;
        parent = id;
    }

    let result = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "over-limit".into(),
        Some(parent.into()),
        Some(1),
    )
    .await;

    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "creating beyond MAX_BLOCK_DEPTH should return Validation, got: {result:?}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_block_at_root_with_no_parent_skips_depth_check() {
    // Regression guard: when `parent_id = None`, the new depth check
    // must NOT fire — root-level page creation is unconstrained by the
    // depth limit (the page itself sits at depth 0).
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let result = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "root-page".into(),
        None,
        Some(1),
    )
    .await;

    assert!(
        result.is_ok(),
        "creating a root-level block (no parent) must succeed regardless of depth, got: {result:?}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_block_with_subtree_exceeding_max_depth_returns_validation_error() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Build a deep parent chain of 17 levels: page→d1→d2→...→d17
    insert_block(&pool, "SUB_PAGE", "page", "root", None, Some(1)).await;
    let mut parent = "SUB_PAGE".to_string();
    for i in 1..=17_i64 {
        let id = format!("SUB_P{i:02}");
        insert_block(
            &pool,
            &id,
            "content",
            &format!("parent {i}"),
            Some(&parent),
            Some(1),
        )
        .await;
        parent = id;
    }

    // Build a detached subtree: A→B→C→D (depth 3 below A)
    insert_block(&pool, "SUB_A", "content", "a", None, Some(90)).await;
    insert_block(&pool, "SUB_B", "content", "b", Some("SUB_A"), Some(1)).await;
    insert_block(&pool, "SUB_C", "content", "c", Some("SUB_B"), Some(1)).await;
    insert_block(&pool, "SUB_D", "content", "d", Some("SUB_C"), Some(1)).await;

    // Moving A under d17 means D ends up at depth 17+1+3 = 21 > 20
    let result = move_block_inner(&pool, DEV, &mat, "SUB_A".into(), Some(parent.into()), 1).await;

    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "moving subtree that would exceed depth limit should fail, got: {result:?}"
    );
}

// ======================================================================
// Attachment commands
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn add_attachment_creates_row() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create a block to attach to
    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "hello".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();

    // File must exist on disk under app_data_dir before the row commits.
    let app_data_dir = _dir.path();
    std::fs::create_dir_all(app_data_dir.join("attachments")).unwrap();
    let bytes: Vec<u8> = vec![0u8; 1024];
    std::fs::write(app_data_dir.join("attachments/photo.png"), &bytes).unwrap();

    let att = add_attachment_for_test(
        &pool,
        DEV,
        &mat,
        app_data_dir,
        block.id.clone(),
        "photo.png".into(),
        "image/png".into(),
        1024,
        "attachments/photo.png".into(),
        None,
    )
    .await
    .unwrap();

    assert_eq!(att.block_id, block.id, "attachment block_id should match");
    assert_eq!(
        att.filename, "photo.png",
        "attachment filename should match"
    );
    assert_eq!(
        att.mime_type, "image/png",
        "attachment mime_type should match"
    );
    assert_eq!(att.size_bytes, 1024, "attachment size should match");
    assert!(
        att.fs_path.starts_with("attachments/"),
        "attachment fs_path must be backend-generated under attachments/"
    );
    assert!(
        app_data_dir.join(&att.fs_path).is_file(),
        "backend-generated attachment file must exist"
    );
    assert!(
        !att.id.as_str().is_empty(),
        "attachment should have a generated ID"
    );
    assert!(att.created_at > 0, "created_at should be set");

    // Verify persistence in DB via direct query
    let db_row = sqlx::query_as!(
        AttachmentRow,
        "SELECT id, block_id, mime_type, filename, size_bytes, fs_path, created_at, content_hash \
         FROM attachments WHERE id = ?",
        att.id
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(db_row.id, att.id, "DB row id should match returned id");
    assert_eq!(db_row.block_id, block.id, "DB row block_id should match");
    assert_eq!(db_row.filename, "photo.png", "DB row filename should match");

    mat.shutdown();
}

/// Attaching a file persists a `content_hash` equal to the
/// blake3 hex digest of the bytes — and equal to the value the file-sync
/// hasher (`read_attachment_file`) computes for the same bytes.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn add_attachment_persists_blake3_content_hash() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "h".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();

    let app_data_dir = _dir.path();
    std::fs::create_dir_all(app_data_dir.join("attachments")).unwrap();
    // Non-trivial, deterministic bytes so the hash is meaningful.
    let bytes: Vec<u8> = (0u8..=200).cycle().take(4096).collect();
    let fs_path = "attachments/hashme.bin";
    std::fs::write(app_data_dir.join(fs_path), &bytes).unwrap();

    let size = i64::try_from(bytes.len()).unwrap();
    let att = add_attachment_for_test(
        &pool,
        DEV,
        &mat,
        app_data_dir,
        block.id.clone(),
        "hashme.bin".into(),
        "application/zip".into(),
        size,
        fs_path.into(),
        None,
    )
    .await
    .unwrap();

    // The returned row carries the hash.
    let returned = att
        .content_hash
        .clone()
        .expect("attach should populate content_hash");

    // It must equal a raw blake3 of the bytes.
    let expected_raw = blake3::hash(&bytes).to_hex().to_string();
    assert_eq!(
        returned, expected_raw,
        "content_hash should be blake3 of bytes"
    );

    // It must equal what the SYNC hasher computes for the same bytes — this is
    // the cross-check that the persisted hash matches the sync scheme.
    let (_b, sync_hash) =
        agaric_sync::sync_files::read_attachment_file(app_data_dir, &att.fs_path).unwrap();
    assert_eq!(returned, sync_hash, "content_hash should match sync hasher");

    // And it must be persisted in the DB row, not just on the returned struct.
    let db_hash: Option<String> =
        sqlx::query_scalar!("SELECT content_hash FROM attachments WHERE id = ?", att.id)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        db_hash.as_deref(),
        Some(expected_raw.as_str()),
        "persisted content_hash should match"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn rename_attachment_updates_filename() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "hello".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();

    let app_data_dir = _dir.path();
    std::fs::create_dir_all(app_data_dir.join("attachments")).unwrap();
    std::fs::write(app_data_dir.join("attachments/photo.png"), vec![0u8; 16]).unwrap();

    let att = add_attachment_for_test(
        &pool,
        DEV,
        &mat,
        app_data_dir,
        block.id.clone(),
        "photo.png".into(),
        "image/png".into(),
        16,
        "attachments/photo.png".into(),
        None,
    )
    .await
    .unwrap();

    // Happy path: rename succeeds and the new filename is persisted.
    rename_attachment_inner(&pool, DEV, &mat, att.id.clone(), "diagram.png".into())
        .await
        .unwrap();
    settle(&mat).await;

    let renamed = sqlx::query_scalar!("SELECT filename FROM attachments WHERE id = ?", att.id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(renamed, "diagram.png", "filename should be updated");

    // The fs_path (on-disk location) must NOT change — only the display name.
    let fs_path = sqlx::query_scalar!("SELECT fs_path FROM attachments WHERE id = ?", att.id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        fs_path, att.fs_path,
        "rename must not move the underlying file"
    );

    // Error path: renaming a non-existent attachment returns an error, not a panic.
    let missing = agaric_core::ulid::AttachmentId::from_trusted("00000000000000000000000000");
    let err = rename_attachment_inner(&pool, DEV, &mat, missing, "whatever.png".into()).await;
    assert!(err.is_err(), "renaming a missing attachment should error");

    mat.shutdown();
}

/// #2989 (SECURITY): `rename_attachment_inner` must reject path-traversal /
/// otherwise-unsafe display filenames so a traversal name (`../../evil.sh`)
/// can never be STORED (the stored `filename` is later joined to build
/// human-readable export/ZIP paths). Pre-fix the command only checked
/// `is_empty()`, so every `bad` case below was accepted — this test fails
/// against the pre-fix code (non-tautology). Legitimate names (spaces, dots,
/// unicode) must still pass unchanged.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn rename_attachment_rejects_traversal_filenames() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "hello".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();

    let app_data_dir = _dir.path();
    std::fs::create_dir_all(app_data_dir.join("attachments")).unwrap();
    std::fs::write(app_data_dir.join("attachments/photo.png"), vec![0u8; 16]).unwrap();

    let att = add_attachment_for_test(
        &pool,
        DEV,
        &mat,
        app_data_dir,
        block.id.clone(),
        "photo.png".into(),
        "image/png".into(),
        16,
        "attachments/photo.png".into(),
        None,
    )
    .await
    .unwrap();

    // Every unsafe shape must be rejected with a Validation error.
    let over_length = "a".repeat(256); // 256 bytes > 255 cap
    let bad_names: &[&str] = &[
        "../../evil.sh", // POSIX traversal
        "..\\evil.sh",   // Windows traversal (backslash separator)
        "sub/dir/x.png", // interior separator
        ".",             // current dir
        "..",            // parent dir
        "...",           // dots-only
        "   ",           // whitespace-only -> empty after trim
        "",              // empty
        "evil\0.sh",     // NUL / control char (path truncation vector)
        over_length.as_str(),
    ];

    for bad in bad_names {
        let res =
            rename_attachment_inner(&pool, DEV, &mat, att.id.clone(), (*bad).to_string()).await;
        assert!(
            matches!(res, Err(AppError::Validation { .. })),
            "rename to {bad:?} must be rejected with a Validation error, got {res:?}"
        );

        // A rejected rename must NOT mutate the stored filename.
        let current = sqlx::query_scalar!("SELECT filename FROM attachments WHERE id = ?", att.id)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(
            current, "photo.png",
            "rejected rename to {bad:?} must leave the stored filename unchanged"
        );
    }

    // Legitimate names still succeed and are stored verbatim (interior spaces,
    // interior dots, unicode letters).
    for good in ["report 2024.pdf", "my.file.pdf", "résumé.pdf"] {
        rename_attachment_inner(&pool, DEV, &mat, att.id.clone(), good.to_string())
            .await
            .unwrap_or_else(|e| panic!("legitimate rename to {good:?} must succeed, got {e:?}"));
        settle(&mat).await;
        let current = sqlx::query_scalar!("SELECT filename FROM attachments WHERE id = ?", att.id)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(
            current, good,
            "legitimate filename {good:?} must persist unchanged"
        );
    }

    // Leading/trailing whitespace is normalized away (interior spaces kept).
    rename_attachment_inner(
        &pool,
        DEV,
        &mat,
        att.id.clone(),
        "  spaced name.pdf  ".into(),
    )
    .await
    .unwrap();
    settle(&mat).await;
    let trimmed = sqlx::query_scalar!("SELECT filename FROM attachments WHERE id = ?", att.id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        trimmed, "spaced name.pdf",
        "leading/trailing whitespace should be trimmed, interior spaces kept"
    );

    mat.shutdown();
}

/// #2989 (SECURITY): the live bytes-ingest path must reject a
/// traversal-shaped display filename at creation time (pre-fix it applied NO
/// filename check at all, so this fails against pre-fix code — non-tautology).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn add_attachment_rejects_traversal_filename() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "hello".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();

    let app_data_dir = _dir.path();
    std::fs::create_dir_all(app_data_dir.join("attachments")).unwrap();
    std::fs::write(app_data_dir.join("attachments/blob.png"), vec![0u8; 16]).unwrap();

    // Traversal-shaped DISPLAY filename. The production path is generated by
    // the backend, so this isolates filename validation from storage naming.
    let res = add_attachment_for_test(
        &pool,
        DEV,
        &mat,
        app_data_dir,
        block.id.clone(),
        "../../evil.sh".into(),
        "image/png".into(),
        16,
        "attachments/blob.png".into(),
        None,
    )
    .await;
    assert!(
        matches!(res, Err(AppError::Validation { .. })),
        "add with a traversal display filename must be rejected, got {res:?}"
    );

    // No row should have been inserted for the rejected add.
    let count: i64 = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM attachments WHERE block_id = ?",
        block.id
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(count, 0, "rejected add must not insert an attachments row");

    // A legitimate filename with the same bytes succeeds and stores verbatim.
    let ok = add_attachment_for_test(
        &pool,
        DEV,
        &mat,
        app_data_dir,
        block.id.clone(),
        "diagram final.png".into(),
        "image/png".into(),
        16,
        "attachments/blob.png".into(),
        None,
    )
    .await
    .expect("legitimate add must succeed");
    assert_eq!(ok.filename, "diagram final.png");

    mat.shutdown();
}

/// #3029 (SECURITY, defense-in-depth for #2989): the sync/replay APPLY path
/// writes a PEER-supplied filename with no origination guard. Driving
/// `apply_add_attachment_tx` / `apply_rename_attachment_tx` directly with a
/// hostile `../../evil.sh` (as a compromised peer's synced op would) must
/// store a SANITIZED name — never a traversal-shaped one — and must NOT error
/// (a reject would wedge the apply pipeline). Pre-fix these binds were raw, so
/// this fails against pre-fix code (non-tautology).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn apply_attachment_sanitizes_peer_traversal_filename_3029() {
    use agaric_core::ulid::BlockId;
    use agaric_store::op::{AddAttachmentPayload, RenameAttachmentPayload};

    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "hello".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();

    // A legitimate attachment to later rename via the apply path.
    let app_data_dir = _dir.path();
    std::fs::create_dir_all(app_data_dir.join("attachments")).unwrap();
    std::fs::write(app_data_dir.join("attachments/blob.png"), vec![0u8; 16]).unwrap();
    let att = add_attachment_for_test(
        &pool,
        DEV,
        &mat,
        app_data_dir,
        block.id.clone(),
        "photo.png".into(),
        "image/png".into(),
        16,
        "attachments/blob.png".into(),
        None,
    )
    .await
    .unwrap();
    settle(&mat).await;

    let mut conn = pool.acquire().await.unwrap();

    // (1) APPLY of a peer `add_attachment` carrying a POSIX-traversal filename.
    let hostile_add = AddAttachmentPayload {
        attachment_id: BlockId::from_trusted("01ARZ3NDEKTSV4RRFFQ69G5FAV"),
        block_id: block.id.clone(),
        mime_type: "text/plain".into(),
        filename: "../../evil.sh".into(),
        size_bytes: 4,
        fs_path: "attachments/01ARZ3NDEKTSV4RRFFQ69G5FAV".into(),
        content_hash: None,
    };
    agaric_engine::apply::attachments::apply_add_attachment_tx(
        &mut conn,
        hostile_add,
        1_600_000_000_000,
    )
    .await
    .expect("apply add must NOT error on a hostile filename (sanitize, not reject)");

    let added: String = sqlx::query_scalar("SELECT filename FROM attachments WHERE id = ?")
        .bind("01ARZ3NDEKTSV4RRFFQ69G5FAV")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(
        !added.contains('/') && !added.contains('\\'),
        "stored add filename {added:?} must not contain a path separator"
    );
    assert_ne!(
        added, "../../evil.sh",
        "traversal filename must be sanitized"
    );

    // (2) APPLY of a peer `rename_attachment` carrying a Windows-traversal name.
    let hostile_rename = RenameAttachmentPayload {
        attachment_id: att.id.clone(),
        old_filename: "photo.png".into(),
        new_filename: "..\\..\\evil.sh".into(),
    };
    agaric_engine::apply::attachments::apply_rename_attachment_tx(&mut conn, hostile_rename)
        .await
        .expect("apply rename must NOT error on a hostile filename (sanitize, not reject)");

    let renamed: String = sqlx::query_scalar("SELECT filename FROM attachments WHERE id = ?")
        .bind(att.id.as_str())
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(
        !renamed.contains('/') && !renamed.contains('\\'),
        "stored rename filename {renamed:?} must not contain a path separator"
    );
    assert_ne!(
        renamed, "..\\..\\evil.sh",
        "traversal rename filename must be sanitized"
    );

    drop(conn);
    mat.shutdown();
}

/// Push every `delete_attachment` op past the GC's undo-retention
/// horizon.
///
/// `cleanup_orphaned_attachments` now keeps the bytes a recent
/// `delete_attachment` names, so an undo of that delete still has a file to
/// restore. The tests below are about the sweep's ORDINARY reclamation duty,
/// which starts once the window has passed — so they age the op first rather
/// than assert the pre-#4250 behaviour of reclaiming immediately.
///
/// The bound comes from `DELETED_ATTACHMENT_RETENTION_MS` rather than a
/// literal, so shortening the window cannot leave these tests silently
/// exercising the inside-the-window case. `op_log`'s migration-0036
/// immutability triggers forbid a bare `UPDATE`, hence the same
/// enable/disable bracket compaction uses.
async fn age_delete_attachment_ops_past_the_undo_horizon(pool: &SqlitePool) {
    let aged =
        agaric_store::db::now_ms() - agaric_lib::materializer::DELETED_ATTACHMENT_RETENTION_MS - 1;
    let mut tx = pool.begin().await.unwrap();
    agaric_store::op_log::enable_op_log_mutation_bypass(&mut tx)
        .await
        .unwrap();
    sqlx::query("UPDATE op_log SET created_at = ? WHERE op_type = ?")
        .bind(aged)
        .bind("delete_attachment")
        .execute(&mut *tx)
        .await
        .unwrap();
    agaric_store::op_log::disable_op_log_mutation_bypass(&mut tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_attachment_removes_row() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create a block and an attachment
    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "hello".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();

    let app_data_dir = _dir.path();
    std::fs::create_dir_all(app_data_dir.join("attachments")).unwrap();
    let bytes: Vec<u8> = vec![0u8; 2048];
    std::fs::write(app_data_dir.join("attachments/doc.pdf"), &bytes).unwrap();

    let att = add_attachment_for_test(
        &pool,
        DEV,
        &mat,
        app_data_dir,
        block.id.clone(),
        "doc.pdf".into(),
        "application/pdf".into(),
        2048,
        "attachments/doc.pdf".into(),
        None,
    )
    .await
    .unwrap();
    let full_path = app_data_dir.join(&att.fs_path);

    // Delete it
    delete_attachment_inner(&pool, DEV, &mat, app_data_dir, att.id.clone())
        .await
        .unwrap();

    // Verify it's gone from the DB
    let maybe = sqlx::query!(
        r#"SELECT 1 as "v: i32" FROM attachments WHERE id = ?"#,
        att.id
    )
    .fetch_optional(&pool)
    .await
    .unwrap();
    assert!(maybe.is_none(), "attachment should be deleted from DB");

    // Byte reclamation is deferred to GC. The row is gone, but the
    // file survives until `cleanup_orphaned_attachments` runs (delete no
    // longer unlinks eagerly — see `delete_attachment_inner`).
    assert!(
        full_path.exists(),
        "attachment file should still be on disk immediately after delete (reclaimed by GC)"
    );

    // Run the GC pass → the now-unreferenced file is reclaimed.
    // The sweep keeps a recently-deleted attachment's bytes for undo,
    // so reach the ordinary reclamation case by aging the delete op past the
    // retention window first.
    age_delete_attachment_ops_past_the_undo_horizon(&pool).await;
    agaric_lib::materializer::age_past_reap_window(&app_data_dir.join("attachments"));
    agaric_lib::materializer::cleanup_orphaned_attachments(&pool, None, app_data_dir)
        .await
        .unwrap();
    assert!(
        !full_path.exists(),
        "attachment file should be removed from disk after cleanup_orphaned_attachments"
    );

    mat.shutdown();
}

/// Happy path: `delete_attachment_inner` must commit a
/// `DeleteAttachment` op-log entry whose `fs_path` matches the original
/// `add_attachment` fs_path, and remove the DB row. #1993: the on-disk file
/// is NOT unlinked eagerly — byte reclamation is deferred to the GC pass, so
/// the file is reclaimed only after `cleanup_orphaned_attachments` runs.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_attachment_unlinks_file_and_records_fs_path_in_op_log() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "with attachment".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();

    let app_data_dir = _dir.path();
    std::fs::create_dir_all(app_data_dir.join("attachments")).unwrap();
    let bytes: Vec<u8> = vec![0u8; 64];
    let rel_path = "attachments/c3b_happy.pdf";
    std::fs::write(app_data_dir.join(rel_path), &bytes).unwrap();

    let att = add_attachment_for_test(
        &pool,
        DEV,
        &mat,
        app_data_dir,
        block.id.clone(),
        "c3b_happy.pdf".into(),
        "application/pdf".into(),
        64,
        rel_path.into(),
        None,
    )
    .await
    .unwrap();
    let full_path = app_data_dir.join(&att.fs_path);

    // Sanity: file is present before delete.
    assert!(
        full_path.exists(),
        "fixture file must be on disk before delete"
    );

    delete_attachment_inner(&pool, DEV, &mat, app_data_dir, att.id.clone())
        .await
        .expect("delete_attachment_inner happy path must succeed");

    // (a) DB row gone.
    let maybe = sqlx::query!(
        r#"SELECT 1 as "v: i32" FROM attachments WHERE id = ?"#,
        att.id
    )
    .fetch_optional(&pool)
    .await
    .unwrap();
    assert!(maybe.is_none(), "attachment row must be deleted from DB");

    // (b) #1993: on-disk file survives the delete (reclamation deferred to
    // GC), then is reclaimed by `cleanup_orphaned_attachments`.
    assert!(
        full_path.exists(),
        "attachment file at {} must still be present immediately after delete (GC reclaims it)",
        full_path.display()
    );
    // The sweep keeps a recently-deleted attachment's bytes for undo,
    // so reach the ordinary reclamation case by aging the delete op past the
    // retention window first.
    age_delete_attachment_ops_past_the_undo_horizon(&pool).await;
    agaric_lib::materializer::age_past_reap_window(&app_data_dir.join("attachments"));
    agaric_lib::materializer::cleanup_orphaned_attachments(&pool, None, app_data_dir)
        .await
        .unwrap();
    assert!(
        !full_path.exists(),
        "attachment file at {} must be unlinked after GC",
        full_path.display()
    );

    // (c) Op log contains a `delete_attachment` whose payload carries the
    // expected `fs_path`. Walk the log directly so we check the persisted
    // shape (this is what remote peers and the orphan-attachment GC pass will see).
    let ops = agaric_store::op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    let del_op = ops
        .iter()
        .find(|o| o.op_type == "delete_attachment")
        .expect("op log must contain a delete_attachment entry");
    let parsed: agaric_store::op::DeleteAttachmentPayload =
        serde_json::from_str(&del_op.payload).expect("delete_attachment payload must parse");
    assert_eq!(
        parsed.attachment_id.as_str(),
        att.id,
        "op-log payload attachment_id must match"
    );
    assert_eq!(
        parsed.fs_path, att.fs_path,
        "op-log payload fs_path must match the original add_attachment fs_path"
    );
    // The PERSISTED shape carries the delete-time `filename` too — this
    // is what remote peers and the reverse read back. The post-rename case is
    // covered end-to-end by
    // `materializer::tests::attachments_gc::undo_of_delete_attachment_restores_the_name_the_row_held_at_delete_time_4262`;
    // what is pinned here is that the field reaches the op log at all, rather
    // than being defaulted to the legacy "nothing was recorded" empty string.
    assert_eq!(
        parsed.filename, att.filename,
        "#4262: op-log payload filename must carry the name captured from the \
         live row inside the delete's transaction"
    );

    mat.shutdown();
}

/// When the on-disk file has already been removed (e.g., the user
/// pruned the attachments directory by hand, or a previous failed delete
/// already unlinked it), `delete_attachment_inner` must still succeed —
/// the op-log entry is authoritative, the missing file is logged at info
/// level, and the row is removed from the DB.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_attachment_succeeds_when_file_already_missing_on_disk() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "ghost".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();

    let app_data_dir = _dir.path();
    std::fs::create_dir_all(app_data_dir.join("attachments")).unwrap();
    let rel_path = "attachments/c3b_ghost.pdf";
    std::fs::write(app_data_dir.join(rel_path), b"x").unwrap();

    let att = add_attachment_for_test(
        &pool,
        DEV,
        &mat,
        app_data_dir,
        block.id.clone(),
        "c3b_ghost.pdf".into(),
        "application/pdf".into(),
        1,
        rel_path.into(),
        None,
    )
    .await
    .unwrap();
    let full_path = app_data_dir.join(&att.fs_path);

    // Simulate the user (or a previous botched delete) removing the file
    // out from under us.
    std::fs::remove_file(&full_path).unwrap();
    assert!(
        !full_path.exists(),
        "precondition: file must be missing before delete"
    );

    // Must still succeed: missing file is non-fatal.
    delete_attachment_inner(&pool, DEV, &mat, app_data_dir, att.id.clone())
        .await
        .expect("delete must succeed even if the on-disk file is already gone");

    // DB row is gone.
    let maybe = sqlx::query!(
        r#"SELECT 1 as "v: i32" FROM attachments WHERE id = ?"#,
        att.id
    )
    .fetch_optional(&pool)
    .await
    .unwrap();
    assert!(maybe.is_none(), "DB row must be deleted");

    // Op log entry was still written.
    let ops = agaric_store::op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    assert!(
        ops.iter().any(|o| o.op_type == "delete_attachment"),
        "op-log must contain a delete_attachment entry"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn add_attachment_validates_size_limit() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create a block
    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "hello".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();

    // Attempt to attach a file exceeding 50 MB
    let over_limit = MAX_ATTACHMENT_SIZE + 1;
    let result = add_attachment_with_bytes_inner(
        &pool,
        DEV,
        &mat,
        _dir.path(),
        block.id.clone(),
        "big.bin".into(),
        "application/zip".into(),
        vec![0; usize::try_from(over_limit).unwrap()],
    )
    .await;

    assert!(result.is_err(), "should reject oversized attachment");
    match result.unwrap_err() {
        AppError::Validation { message: msg, .. } => {
            assert!(
                msg.contains("exceeds maximum"),
                "error should mention size limit: {msg}"
            );
        }
        other => panic!("expected Validation error, got: {other:?}"),
    }

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn add_attachment_validates_mime_type() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "hello".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();

    let result = add_attachment_with_bytes_inner(
        &pool,
        DEV,
        &mat,
        _dir.path(),
        block.id.clone(),
        "virus.exe".into(),
        "application/x-msdownload".into(),
        vec![0; 1024],
    )
    .await;

    assert!(result.is_err(), "should reject disallowed MIME type");
    match result.unwrap_err() {
        AppError::Validation { message: msg, .. } => {
            assert!(
                msg.contains("not allowed"),
                "error should mention MIME not allowed: {msg}"
            );
        }
        other => panic!("expected Validation error, got: {other:?}"),
    }

    mat.shutdown();
}

// ----------------------------------------------------------------------
// Post-write verification guards (`verify_written_attachment`)
//
// #3319 removed the renderer-supplied `fs_path` IPC and with it
// `add_attachment_inner`, the seam the previous coverage
// (`add_attachment_size_mismatch_returns_validation_error`,
// `add_attachment_returns_io_error_when_file_missing_on_disk`) drove. Those
// tests could declare a `size_bytes` that disagreed with the file on disk, or
// name a path that was never written. The bytes path derives `size_bytes` from
// the buffer and generates its own `attachments/<ULID>` storage path, so
// neither failure is provokable through the public entry point without racing
// the filesystem — but both production guards were RETAINED, so they are
// covered here against the extracted function the ingest path calls.
// ----------------------------------------------------------------------

/// Stat guard: if the just-written bytes cannot be stat'd, the upload must fail
/// with `AppError::Io` rather than committing a row that points at a
/// non-existent file (which would later trip the sync layer's
/// `MissingAttachment` path).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn verify_written_attachment_missing_file_returns_io_error() {
    let dir = tempfile::TempDir::new().unwrap();
    // Deliberately never created on disk.
    let missing = dir.path().join("attachments/GHOST");

    let result = agaric_lib::commands::attachments::verify_written_attachment(&missing, 1024).await;

    match result {
        Err(AppError::Io(err)) => assert_eq!(
            err.kind(),
            std::io::ErrorKind::NotFound,
            "stat guard must surface the underlying NotFound: {err:?}"
        ),
        other => panic!("expected AppError::Io for an unstattable attachment, got: {other:?}"),
    }
}

/// Size-mismatch guard: a recorded `size_bytes` that disagrees with the
/// on-disk `metadata.len()` must surface as `AppError::Validation` — in *all*
/// builds, not via a `debug_assert_eq!` that compiles out in release — and the
/// rejected bytes must be unlinked.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn verify_written_attachment_size_mismatch_returns_validation_error() {
    let dir = tempfile::TempDir::new().unwrap();
    std::fs::create_dir_all(dir.path().join("attachments")).unwrap();
    let path = dir.path().join("attachments/MISMATCH");
    // 32 bytes on disk, 64 recorded. Both are well under MAX_ATTACHMENT_SIZE,
    // so the length comparison is the only failure path exercised here.
    std::fs::write(&path, vec![0u8; 32]).unwrap();

    let result = agaric_lib::commands::attachments::verify_written_attachment(&path, 64).await;

    match result {
        Err(AppError::Validation { message: msg, .. }) => {
            assert!(
                msg.contains("size mismatch") && msg.contains("64") && msg.contains("32"),
                "error message must report both recorded and on-disk sizes: {msg}"
            );
        }
        other => panic!("expected AppError::Validation for size mismatch, got: {other:?}"),
    }

    assert!(
        !path.exists(),
        "size-mismatch rejection must unlink the bytes it rejected"
    );
}

/// The guards must not false-positive: a file whose length matches the recorded
/// size passes and is left in place for `persist_attachment` to commit.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn verify_written_attachment_accepts_matching_size_and_keeps_bytes() {
    let dir = tempfile::TempDir::new().unwrap();
    std::fs::create_dir_all(dir.path().join("attachments")).unwrap();
    let path = dir.path().join("attachments/MATCH");
    std::fs::write(&path, vec![7u8; 32]).unwrap();

    agaric_lib::commands::attachments::verify_written_attachment(&path, 32)
        .await
        .expect("matching on-disk length must pass verification");

    assert!(path.exists(), "an accepted upload must keep its bytes");
}

/// Wiring: the bytes-ingest path runs the verification against the file it
/// actually wrote, so the committed row's `size_bytes` always agrees with
/// storage.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn add_attachment_with_bytes_verifies_stored_size_against_disk() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "verified".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();

    let row = add_attachment_with_bytes_inner(
        &pool,
        DEV,
        &mat,
        _dir.path(),
        block.id.clone(),
        "ok.png".into(),
        "image/png".into(),
        vec![3u8; 128],
    )
    .await
    .unwrap();

    let on_disk = std::fs::metadata(_dir.path().join(&row.fs_path))
        .unwrap()
        .len();
    assert_eq!(row.size_bytes, 128, "row must record the ingested length");
    assert_eq!(
        on_disk, 128,
        "the verified file on disk must have the recorded length"
    );
    agaric_lib::commands::attachments::verify_written_attachment(
        &_dir.path().join(&row.fs_path),
        row.size_bytes,
    )
    .await
    .expect("a committed row must satisfy the post-write guards");

    mat.shutdown();
}

// ----------------------------------------------------------------------
// Guard INVOCATION
//
// The three tests above call `verify_written_attachment` themselves, so they
// prove the guard bodies are correct and nothing more: delete the
// `verify_written_attachment(...)` call from `add_attachment_with_bytes_inner`
// and every one of them — including the happy-path wiring test — stays green,
// because a successful upload behaves identically whether or not the guard ran.
// An uncalled guard is exactly as absent as a deleted one.
//
// The two tests below close that gap. Each arms the `write_fault` seam so the
// bytes on disk stop matching the buffer the caller handed in, then drives the
// REAL public entry point and demands a rejection. A rejection can only come
// from the production call site: with the call removed, `persist_attachment`
// commits a row for a blob that is missing or the wrong length and the entry
// point returns `Ok`. They are therefore mutation tests for the call, not for
// the function — and they equally kill the "guard body replaced by `Ok(())`"
// mutant.
// ----------------------------------------------------------------------

/// Size-mismatch guard, through the public entry point: when storage ends up
/// holding a different number of bytes than the caller supplied, the upload
/// must be rejected, no row may be committed, and the bytes must be unlinked.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn add_attachment_with_bytes_rejects_when_stored_length_diverges() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "diverging".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();

    agaric_lib::commands::attachments::write_fault::arm_truncate(_dir.path());

    let result = add_attachment_with_bytes_inner(
        &pool,
        DEV,
        &mat,
        _dir.path(),
        block.id.clone(),
        "short.png".into(),
        "image/png".into(),
        vec![5u8; 128],
    )
    .await;

    match result {
        Err(AppError::Validation { message: msg, .. }) => assert!(
            msg.contains("size mismatch") && msg.contains("128") && msg.contains("1 bytes"),
            "rejection must report both the recorded and the on-disk length: {msg}"
        ),
        other => panic!(
            "the bytes-ingest path must reject a blob whose stored length diverges — is \
             `verify_written_attachment` still CALLED by `add_attachment_with_bytes_inner`? \
             got: {other:?}"
        ),
    }

    let count: i64 = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM attachments WHERE block_id = ?",
        block.id
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        count, 0,
        "a row must never be committed for bytes whose on-disk length disagrees with it"
    );

    let leftovers: Vec<_> = std::fs::read_dir(_dir.path().join("attachments"))
        .expect("the attachments dir must exist after a write")
        .map(|entry| entry.expect("read attachments dir entry").path())
        .collect();
    assert!(
        leftovers.is_empty(),
        "the rejected upload must unlink its bytes, found: {leftovers:?}"
    );

    mat.shutdown();
}

/// Stat guard, through the public entry point: when the freshly written blob is
/// gone by the time it is read back, the upload must fail rather than commit a
/// row pointing at storage that does not exist (which the sync layer would
/// later surface as `MissingAttachment`).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn add_attachment_with_bytes_rejects_when_stored_bytes_vanish() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "vanishing".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();

    agaric_lib::commands::attachments::write_fault::arm_unlink(_dir.path());

    let result = add_attachment_with_bytes_inner(
        &pool,
        DEV,
        &mat,
        _dir.path(),
        block.id.clone(),
        "gone.png".into(),
        "image/png".into(),
        vec![6u8; 64],
    )
    .await;

    match result {
        Err(AppError::Io(err)) => assert_eq!(
            err.kind(),
            std::io::ErrorKind::NotFound,
            "the stat guard must surface the underlying NotFound: {err:?}"
        ),
        other => panic!(
            "the bytes-ingest path must reject an upload whose stored bytes vanished — is \
             `verify_written_attachment` still CALLED by `add_attachment_with_bytes_inner`? \
             got: {other:?}"
        ),
    }

    let count: i64 = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM attachments WHERE block_id = ?",
        block.id
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        count, 0,
        "a row must never be committed for a blob that is not on disk"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_attachments_returns_for_block() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Create two blocks
    let block_a = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "block a".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();

    let block_b = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "block b".into(),
        None,
        Some(2),
    )
    .await
    .unwrap();

    // Set up the on-disk attachment fixtures (stat-check inside tx).
    let app_data_dir = _dir.path();
    std::fs::create_dir_all(app_data_dir.join("attachments")).unwrap();
    std::fs::write(app_data_dir.join("attachments/a1.png"), vec![0u8; 100]).unwrap();
    std::fs::write(app_data_dir.join("attachments/a2.pdf"), vec![0u8; 200]).unwrap();
    std::fs::write(app_data_dir.join("attachments/b1.txt"), vec![0u8; 50]).unwrap();

    // Add 2 attachments to block_a
    add_attachment_for_test(
        &pool,
        DEV,
        &mat,
        app_data_dir,
        block_a.id.clone(),
        "a1.png".into(),
        "image/png".into(),
        100,
        "attachments/a1.png".into(),
        None,
    )
    .await
    .unwrap();

    add_attachment_for_test(
        &pool,
        DEV,
        &mat,
        app_data_dir,
        block_a.id.clone(),
        "a2.pdf".into(),
        "application/pdf".into(),
        200,
        "attachments/a2.pdf".into(),
        None,
    )
    .await
    .unwrap();

    // Add 1 attachment to block_b
    add_attachment_for_test(
        &pool,
        DEV,
        &mat,
        app_data_dir,
        block_b.id.clone(),
        "b1.txt".into(),
        "text/plain".into(),
        50,
        "attachments/b1.txt".into(),
        None,
    )
    .await
    .unwrap();

    // List for block_a — should get 2
    let list_a = list_attachments_inner(&pool, block_a.id.clone())
        .await
        .unwrap();
    assert_eq!(list_a.len(), 2, "block_a should have 2 attachments");
    assert_eq!(
        list_a[0].filename, "a1.png",
        "first attachment should be a1.png"
    );
    assert_eq!(
        list_a[1].filename, "a2.pdf",
        "second attachment should be a2.pdf"
    );

    // List for block_b — should get 1
    let list_b = list_attachments_inner(&pool, block_b.id.clone())
        .await
        .unwrap();
    assert_eq!(list_b.len(), 1, "block_b should have 1 attachment");
    assert_eq!(
        list_b[0].filename, "b1.txt",
        "block_b attachment should be b1.txt"
    );

    mat.shutdown();
}

// ======================================================================
// List_attachments_batch
//
// The previous `get_batch_attachment_counts_*` tests
// were retired with the command — counts are now derived as `rows.len()`
// from this batch's response on the frontend.
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_attachments_batch_returns_full_lists_per_block() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Three blocks: A (2 attachments), B (1 attachment), C (0 attachments).
    let block_a = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "block a".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    let block_b = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "block b".into(),
        None,
        Some(2),
    )
    .await
    .unwrap();
    let block_c = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "block c".into(),
        None,
        Some(3),
    )
    .await
    .unwrap();

    let app_data_dir = _dir.path();
    std::fs::create_dir_all(app_data_dir.join("attachments")).unwrap();
    std::fs::write(app_data_dir.join("attachments/a1.png"), vec![0u8; 10]).unwrap();
    std::fs::write(app_data_dir.join("attachments/a2.pdf"), vec![0u8; 20]).unwrap();
    std::fs::write(app_data_dir.join("attachments/b1.txt"), vec![0u8; 5]).unwrap();

    add_attachment_for_test(
        &pool,
        DEV,
        &mat,
        app_data_dir,
        block_a.id.clone(),
        "a1.png".into(),
        "image/png".into(),
        10,
        "attachments/a1.png".into(),
        None,
    )
    .await
    .unwrap();
    add_attachment_for_test(
        &pool,
        DEV,
        &mat,
        app_data_dir,
        block_a.id.clone(),
        "a2.pdf".into(),
        "application/pdf".into(),
        20,
        "attachments/a2.pdf".into(),
        None,
    )
    .await
    .unwrap();
    add_attachment_for_test(
        &pool,
        DEV,
        &mat,
        app_data_dir,
        block_b.id.clone(),
        "b1.txt".into(),
        "text/plain".into(),
        5,
        "attachments/b1.txt".into(),
        None,
    )
    .await
    .unwrap();

    let grouped = list_attachments_batch_inner(
        &pool,
        vec![block_a.id.clone(), block_b.id.clone(), block_c.id.clone()],
    )
    .await
    .unwrap();

    let a_rows = grouped
        .get(block_a.id.as_str())
        .expect("block_a must be present");
    assert_eq!(a_rows.len(), 2, "block_a should have 2 attachments");

    // The batch query orders each block's Vec by `(created_at, id)`. We assert
    // the returned order matches that key rather than hard-coding `a1` first:
    // attachment ids are generated with the non-monotonic `Ulid::generate()`, so two
    // rows that land in the same `created_at` millisecond have an `id` order
    // decided by random ULID bits — assuming insertion order would equal id
    // order is the exact flake this test must not reintroduce. We instead
    // verify (a) the content set is correct and (b) the rows are sorted by the
    // query's actual ordering key, which is the contract the frontend relies on.
    let returned: Vec<(i64, &str)> = a_rows
        .iter()
        .map(|r| (r.created_at, r.id.as_str()))
        .collect();
    let mut sorted = returned.clone();
    sorted.sort_unstable();
    assert_eq!(
        returned, sorted,
        "block_a's attachments must be returned sorted by (created_at, id)"
    );
    let filenames: std::collections::HashSet<&str> =
        a_rows.iter().map(|r| r.filename.as_str()).collect();
    assert_eq!(
        filenames,
        ["a1.png", "a2.pdf"].into_iter().collect(),
        "block_a must contain exactly a1.png and a2.pdf"
    );
    let mime_for = |name: &str| {
        a_rows
            .iter()
            .find(|r| r.filename == name)
            .map_or("<missing>", |r| r.mime_type.as_str())
    };
    assert_eq!(mime_for("a1.png"), "image/png");
    assert_eq!(mime_for("a2.pdf"), "application/pdf");

    let b_rows = grouped
        .get(block_b.id.as_str())
        .expect("block_b must be present");
    assert_eq!(b_rows.len(), 1, "block_b should have 1 attachment");
    assert_eq!(b_rows[0].filename, "b1.txt");
    assert_eq!(b_rows[0].mime_type, "text/plain");

    assert!(
        !grouped.contains_key(block_c.id.as_str()),
        "block_c (no attachments) must be absent from the map, not present with an empty Vec"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_attachments_batch_empty_input_returns_empty_map() {
    let (pool, _dir) = test_pool().await;

    let grouped = list_attachments_batch_inner(&pool, vec![]).await.unwrap();
    assert!(
        grouped.is_empty(),
        "empty input must return an empty map (not an error)"
    );
}

/// `list_attachments_batch_inner` must share the
/// [`agaric_store::pagination::MAX_BATCH_BLOCK_IDS`] cap with the rest of the batch
/// family: an over-cap `block_ids` list rejects with Validation before
/// serialising the whole array into a single `json_each(?1)` scan.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_attachments_batch_rejects_oversize() {
    let (pool, _dir) = test_pool().await;

    let oversize: Vec<String> = (0..=agaric_store::pagination::MAX_BATCH_BLOCK_IDS)
        .map(|i| format!("ID{i}"))
        .collect();
    let big = list_attachments_batch_inner(
        &pool,
        oversize.into_iter().map(Into::into).collect::<Vec<_>>(),
    )
    .await;
    assert!(
        matches!(big, Err(agaric_core::error::AppError::Validation { .. })),
        "oversize input must reject with Validation"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_attachments_batch_unknown_ids_omitted() {
    let (pool, _dir) = test_pool().await;

    let grouped = list_attachments_batch_inner(&pool, vec!["NONEXISTENT_ULID_01HZ".into()])
        .await
        .unwrap();
    assert!(
        grouped.is_empty(),
        "unknown block IDs must be silently omitted from the result map"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_attachments_batch_filters_by_block_id() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block_a = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "block a".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    let block_b = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "block b".into(),
        None,
        Some(2),
    )
    .await
    .unwrap();

    let app_data_dir = _dir.path();
    std::fs::create_dir_all(app_data_dir.join("attachments")).unwrap();
    std::fs::write(app_data_dir.join("attachments/a1.png"), vec![0u8; 10]).unwrap();
    std::fs::write(app_data_dir.join("attachments/b1.txt"), vec![0u8; 5]).unwrap();

    add_attachment_for_test(
        &pool,
        DEV,
        &mat,
        app_data_dir,
        block_a.id.clone(),
        "a1.png".into(),
        "image/png".into(),
        10,
        "attachments/a1.png".into(),
        None,
    )
    .await
    .unwrap();
    add_attachment_for_test(
        &pool,
        DEV,
        &mat,
        app_data_dir,
        block_b.id.clone(),
        "b1.txt".into(),
        "text/plain".into(),
        5,
        "attachments/b1.txt".into(),
        None,
    )
    .await
    .unwrap();

    // Only ask about block_a — block_b's row must be filtered out by the IN clause.
    let grouped = list_attachments_batch_inner(&pool, vec![block_a.id.clone()])
        .await
        .unwrap();

    let a_rows = grouped
        .get(block_a.id.as_str())
        .expect("block_a must be present");
    assert_eq!(a_rows.len(), 1, "block_a should have 1 attachment");
    assert_eq!(a_rows[0].filename, "a1.png");
    assert!(
        !grouped.contains_key(block_b.id.as_str()),
        "block_b must not appear when only block_a was requested"
    );
    assert_eq!(
        grouped.len(),
        1,
        "result map must contain exactly the one queried block"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_attachments_batch_attachment_row_shape_matches_list_attachments() {
    // Pins the contract that the batch IPC returns identical per-row shape
    // to the single-block IPC. Frontend code that previously read a row
    // from `list_attachments` must be able to read the same row from
    // `list_attachments_batch` without any field mapping.
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "shape block".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();

    let app_data_dir = _dir.path();
    std::fs::create_dir_all(app_data_dir.join("attachments")).unwrap();
    std::fs::write(app_data_dir.join("attachments/shape.png"), vec![0u8; 7]).unwrap();

    add_attachment_for_test(
        &pool,
        DEV,
        &mat,
        app_data_dir,
        block.id.clone(),
        "shape.png".into(),
        "image/png".into(),
        7,
        "attachments/shape.png".into(),
        None,
    )
    .await
    .unwrap();

    let single = list_attachments_inner(&pool, block.id.clone())
        .await
        .unwrap();
    let batch = list_attachments_batch_inner(&pool, vec![block.id.clone()])
        .await
        .unwrap();

    assert_eq!(single.len(), 1, "single-block IPC should return 1 row");
    let batch_rows = batch
        .get(block.id.as_str())
        .expect("block must be present in batch");
    assert_eq!(batch_rows.len(), 1, "batch IPC should return 1 row");

    let s = &single[0];
    let b = &batch_rows[0];
    assert_eq!(s.id, b.id, "id must match");
    assert_eq!(s.block_id, b.block_id, "block_id must match");
    assert_eq!(s.mime_type, b.mime_type, "mime_type must match");
    assert_eq!(s.filename, b.filename, "filename must match");
    assert_eq!(s.size_bytes, b.size_bytes, "size_bytes must match");
    assert_eq!(s.fs_path, b.fs_path, "fs_path must match");
    assert_eq!(s.created_at, b.created_at, "created_at must match");

    mat.shutdown();
}

/// #1993 ingest dedup via `add_attachment_with_bytes_inner`: adding the SAME
/// bytes to two different blocks produces TWO `attachments` rows, ONE
/// `attachment_blobs` row, ONE file on disk, and BOTH rows read the bytes.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn add_attachment_with_bytes_dedups_identical_bytes_1993() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let app_data_dir = _dir.path();

    let block_a = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "a".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    let block_b = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "b".into(),
        None,
        Some(2),
    )
    .await
    .unwrap();

    let bytes: Vec<u8> = b"the very same bytes for two blocks".to_vec();

    let row_a = add_attachment_with_bytes_inner(
        &pool,
        DEV,
        &mat,
        app_data_dir,
        block_a.id.clone(),
        "x.bin".into(),
        "application/zip".into(),
        bytes.clone(),
    )
    .await
    .expect("first add succeeds");
    let row_b = add_attachment_with_bytes_inner(
        &pool,
        DEV,
        &mat,
        app_data_dir,
        block_b.id.clone(),
        "y.bin".into(),
        "application/zip".into(),
        bytes.clone(),
    )
    .await
    .expect("second add succeeds (dedup)");

    // Two distinct attachment rows.
    assert_ne!(row_a.id, row_b.id);
    // Both rows resolve to the SAME canonical blob file.
    assert_eq!(
        row_a.fs_path, row_b.fs_path,
        "second row must be repointed at the first row's blob file"
    );
    // Exactly one blob.
    let blobs: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM attachment_blobs")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(blobs, 1, "identical bytes → one blob");

    // The ingest dedup repoints row B at row A's blob and leaves the
    // freshly-written redundant duplicate on disk — byte reclamation is
    // deferred to the GC pass (no racy eager unlink). So two files exist now.
    let count_files = |dir: std::path::PathBuf| async move {
        let mut files = 0u32;
        let mut rd = tokio::fs::read_dir(dir).await.unwrap();
        while let Ok(Some(e)) = rd.next_entry().await {
            if e.file_type().await.unwrap().is_file() {
                files += 1;
            }
        }
        files
    };
    assert_eq!(
        count_files(app_data_dir.join("attachments")).await,
        2,
        "redundant duplicate persists until GC (eager unlink removed for race-safety)"
    );

    // Both rows read back the bytes (both resolve the canonical blob file).
    let read_a = read_attachment_inner(&pool, app_data_dir, row_a.id.clone())
        .await
        .unwrap();
    let read_b = read_attachment_inner(&pool, app_data_dir, row_b.id.clone())
        .await
        .unwrap();
    assert_eq!(read_a, bytes);
    assert_eq!(read_b, bytes);

    // Run GC → the unreferenced redundant duplicate is reclaimed race-free,
    // leaving exactly one file for the shared bytes.
    agaric_lib::materializer::age_past_reap_window(&app_data_dir.join("attachments"));
    agaric_lib::materializer::cleanup_orphaned_attachments(&pool, None, app_data_dir)
        .await
        .unwrap();
    assert_eq!(
        count_files(app_data_dir.join("attachments")).await,
        1,
        "GC reclaims the redundant duplicate, leaving one file for the shared bytes"
    );
    // Reads still succeed after GC (the canonical file survives).
    assert_eq!(
        read_attachment_inner(&pool, app_data_dir, row_a.id.clone())
            .await
            .unwrap(),
        bytes
    );

    mat.shutdown();
}

/// Bytes whose stored file was lost are stored again when they are re-added:
/// the new row names a file that is on disk, and the blob mapping follows it,
/// so the fresh copy is referenced and a GC pass keeps it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn re_adding_bytes_whose_stored_file_is_gone_stores_them_again() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let app_data_dir = _dir.path();

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "a".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    let bytes: Vec<u8> = b"bytes whose first copy goes missing".to_vec();
    let add = || {
        add_attachment_with_bytes_inner(
            &pool,
            DEV,
            &mat,
            app_data_dir,
            block.id.clone(),
            "x.bin".into(),
            "application/zip".into(),
            bytes.clone(),
        )
    };

    let lost = add().await.expect("first add succeeds");
    std::fs::remove_file(app_data_dir.join(&lost.fs_path)).unwrap();
    let again = add().await.expect("re-adding the bytes succeeds");

    assert_eq!(
        read_attachment_inner(&pool, app_data_dir, again.id.clone())
            .await
            .expect("the re-added attachment reads back"),
        bytes
    );
    let mapped: String = sqlx::query_scalar("SELECT on_disk_path FROM attachment_blobs")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(mapped, again.fs_path, "the mapping follows the fresh copy");

    agaric_lib::materializer::age_past_reap_window(&app_data_dir.join("attachments"));
    agaric_lib::materializer::cleanup_orphaned_attachments(&pool, None, app_data_dir)
        .await
        .unwrap();
    assert_eq!(
        read_attachment_inner(&pool, app_data_dir, again.id.clone())
            .await
            .expect("the fresh copy survives a GC pass"),
        bytes
    );

    mat.shutdown();
}

/// #1993 delete keeps shared blob: two rows share a blob; deleting one leaves
/// the file + the other row readable. Deleting the second makes the file an
/// orphan that the GC reclaims.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_attachment_keeps_shared_blob_1993() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let app_data_dir = _dir.path();

    let block_a = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "a".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    let block_b = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "b".into(),
        None,
        Some(2),
    )
    .await
    .unwrap();

    let bytes: Vec<u8> = b"shared blob delete test bytes".to_vec();
    let row_a = add_attachment_with_bytes_inner(
        &pool,
        DEV,
        &mat,
        app_data_dir,
        block_a.id.clone(),
        "x.bin".into(),
        "application/zip".into(),
        bytes.clone(),
    )
    .await
    .unwrap();
    let row_b = add_attachment_with_bytes_inner(
        &pool,
        DEV,
        &mat,
        app_data_dir,
        block_b.id.clone(),
        "y.bin".into(),
        "application/zip".into(),
        bytes.clone(),
    )
    .await
    .unwrap();
    let shared_path = row_a.fs_path.clone();
    assert_eq!(shared_path, row_b.fs_path);

    // Delete row A. The shared file must survive (row B references it).
    delete_attachment_inner(&pool, DEV, &mat, app_data_dir, row_a.id.clone())
        .await
        .unwrap();
    assert!(
        app_data_dir.join(&shared_path).exists(),
        "shared blob file must survive while row B references it"
    );
    // Row B still reads the bytes.
    let read_b = read_attachment_inner(&pool, app_data_dir, row_b.id.clone())
        .await
        .unwrap();
    assert_eq!(read_b, bytes);

    // Delete row B → no live row references the file. #1993: the delete does
    // NOT unlink eagerly (reclamation deferred to GC), so the file survives.
    delete_attachment_inner(&pool, DEV, &mat, app_data_dir, row_b.id.clone())
        .await
        .unwrap();
    assert!(
        app_data_dir.join(&shared_path).exists(),
        "blob file survives the delete itself; GC reclaims it"
    );

    // Run GC → file + orphaned blob row are reclaimed race-free.
    // The sweep keeps a recently-deleted attachment's bytes for undo,
    // so reach the ordinary reclamation case by aging the delete op past the
    // retention window first.
    age_delete_attachment_ops_past_the_undo_horizon(&pool).await;
    agaric_lib::materializer::age_past_reap_window(&app_data_dir.join("attachments"));
    agaric_lib::materializer::cleanup_orphaned_attachments(&pool, None, app_data_dir)
        .await
        .unwrap();
    assert!(
        !app_data_dir.join(&shared_path).exists(),
        "blob file must be unlinked by GC once the last reference is deleted"
    );
    let blobs: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM attachment_blobs")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(blobs, 0, "orphaned blob row pruned by GC");

    mat.shutdown();
}

// ======================================================================
// Draft autosave commands
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn save_and_flush_draft() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Missing-or-deleted target check precondition: target block must exist + not be soft-deleted
    // for the flush to actually emit an edit_block op. Without this row, flush_draft_inner
    // (correctly) drops the orphan draft and returns Ok with zero ops appended.
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position) \
         VALUES (?, 'content', 'initial', NULL, 1)",
    )
    .bind("01HZ000000000000000000DRF01")
    .execute(&pool)
    .await
    .unwrap();

    // Save a draft
    draft::save_draft(
        &pool,
        DEV,
        "01HZ000000000000000000DRF01",
        "draft content",
        None,
    )
    .await
    .unwrap();

    // Verify it persists
    let d = draft::get_draft(&pool, "01HZ000000000000000000DRF01")
        .await
        .unwrap()
        .expect("draft should exist after save");
    assert_eq!(
        d.content, "draft content",
        "saved draft content should match"
    );

    // Flush the draft (writes edit_block op + deletes draft row)
    flush_draft_inner(&pool, DEV, "01HZ000000000000000000DRF01".into(), &mat)
        .await
        .unwrap();

    // Draft should be gone
    assert!(
        draft::get_draft(&pool, "01HZ000000000000000000DRF01")
            .await
            .unwrap()
            .is_none(),
        "draft must be deleted after flush"
    );

    // An edit_block op should exist in the log
    let ops = agaric_store::op_log::get_ops_since(&ReadPool(pool.clone()), DEV, 0)
        .await
        .unwrap();
    assert_eq!(ops.len(), 1, "flush must produce one op");
    assert_eq!(
        ops[0].op_type, "edit_block",
        "flushed op should be edit_block"
    );

    mat.shutdown();
}

#[tokio::test]
async fn delete_draft_removes_entry() {
    let (pool, _dir) = test_pool().await;

    // migration 0038: seed the parent block so save_draft satisfies
    // the FK from block_drafts.block_id to blocks(id).
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position) \
         VALUES (?, 'content', '', NULL, 0)",
    )
    .bind("01HZ000000000000000000DRF02")
    .execute(&pool)
    .await
    .unwrap();

    // Save a draft
    draft::save_draft(
        &pool,
        DEV,
        "01HZ000000000000000000DRF02",
        "to be deleted",
        None,
    )
    .await
    .unwrap();

    // Verify it exists
    assert!(
        draft::get_draft(&pool, "01HZ000000000000000000DRF02")
            .await
            .unwrap()
            .is_some(),
        "draft should exist after save"
    );

    // Delete it
    draft::delete_draft(&pool, "01HZ000000000000000000DRF02")
        .await
        .unwrap();

    // Verify it's gone
    assert!(
        draft::get_draft(&pool, "01HZ000000000000000000DRF02")
            .await
            .unwrap()
            .is_none(),
        "draft must be gone after delete"
    );
}

#[tokio::test]
async fn list_drafts_returns_all_drafts() {
    let (pool, _dir) = test_pool().await;

    // Start with no drafts
    let result = list_drafts_inner(&pool).await.unwrap();
    assert!(result.is_empty(), "should start with zero drafts");

    // Seed parent blocks so save_draft satisfies the FK
    // (`block_drafts.block_id REFERENCES blocks(id) ON DELETE CASCADE`,
    // migration 0038).
    for id in ["01HZ000000000000000000DRF03", "01HZ000000000000000000DRF04"] {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'content', '', NULL, 0)",
        )
        .bind(id)
        .execute(&pool)
        .await
        .unwrap();
    }

    // Save two drafts
    draft::save_draft(
        &pool,
        DEV,
        "01HZ000000000000000000DRF03",
        "content one",
        None,
    )
    .await
    .unwrap();
    draft::save_draft(
        &pool,
        DEV,
        "01HZ000000000000000000DRF04",
        "content two",
        None,
    )
    .await
    .unwrap();

    let result = list_drafts_inner(&pool).await.unwrap();
    assert_eq!(result.len(), 2, "should return both drafts");
}

// ======================================================================
// Flush_all_drafts — single-IPC boot recovery
// ======================================================================

/// No drafts → 0 flushed, no op_log rows, single tx commits cleanly.
#[tokio::test]
async fn flush_all_drafts_no_drafts_returns_zero() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let baseline_ops = sqlx::query_scalar!("SELECT COUNT(*) FROM op_log")
        .fetch_one(&pool)
        .await
        .unwrap();

    let result = flush_all_drafts_inner(&pool, DEV, &mat).await.unwrap();

    assert_eq!(result.flushed, 0, "no drafts → flushed must be 0");

    let after_ops = sqlx::query_scalar!("SELECT COUNT(*) FROM op_log")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        after_ops, baseline_ops,
        "no-op flush must not append any op_log rows"
    );

    mat.shutdown();
}

/// Three drafts on three live blocks → exactly 3 new `edit_block` ops
/// AND all 3 drafts deleted from `block_drafts`.
#[tokio::test]
async fn flush_all_drafts_writes_one_op_log_row_per_draft() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Three live blocks. FK requires the `blocks` row first.
    let block_ids = [
        "01HZ000000000000000FA00001",
        "01HZ000000000000000FA00002",
        "01HZ000000000000000FA00003",
    ];
    for id in block_ids {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'content', 'initial', NULL, 1)",
        )
        .bind(id)
        .execute(&pool)
        .await
        .unwrap();
    }

    // Seed three drafts.
    for (i, id) in block_ids.iter().enumerate() {
        draft::save_draft(&pool, DEV, id, &format!("flushed-content-{i}"), None)
            .await
            .unwrap();
    }

    let baseline_edit_ops: i64 =
        sqlx::query_scalar!("SELECT COUNT(*) FROM op_log WHERE op_type = 'edit_block'")
            .fetch_one(&pool)
            .await
            .unwrap();

    let result = flush_all_drafts_inner(&pool, DEV, &mat).await.unwrap();

    assert_eq!(result.flushed, 3, "all three drafts must be flushed");

    let after_edit_ops: i64 =
        sqlx::query_scalar!("SELECT COUNT(*) FROM op_log WHERE op_type = 'edit_block'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        after_edit_ops - baseline_edit_ops,
        3,
        "exactly one edit_block op must be appended per flushed draft"
    );

    // Every draft row is gone.
    let remaining: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM block_drafts")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        remaining, 0,
        "all draft rows must be deleted after flush_all_drafts"
    );

    // Each block has its own edit_block op (per-block, not lumped).
    for id in block_ids {
        let n: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM op_log WHERE op_type = 'edit_block' AND block_id = ?",
        )
        .bind(id)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(
            n, 1,
            "block {id} must receive exactly one edit_block op from the batch"
        );
    }

    mat.shutdown();
}

/// One oversized draft is skipped — every other draft in the batch
/// still flushes, and the offender's row survives so its text is not lost.
///
/// Trigger: oversized content (oversized-content check) on one of three drafts. The two
/// valid drafts must land their `edit_block` ops and lose their draft rows;
/// the oversized row must keep its content and gain no op.
#[tokio::test]
async fn flush_all_drafts_skips_oversized_draft_and_flushes_the_rest_3262() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Three live blocks: two valid + one that will hold oversized content.
    let valid_a = "01HZ000000000000000FA00010";
    let valid_b = "01HZ000000000000000FA00011";
    let oversized_id = "01HZ000000000000000FA00012";
    for id in [valid_a, valid_b, oversized_id] {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'content', 'initial', NULL, 1)",
        )
        .bind(id)
        .execute(&pool)
        .await
        .unwrap();
    }

    // Two healthy drafts via the public API.
    draft::save_draft(&pool, DEV, valid_a, "valid content A", None)
        .await
        .unwrap();
    draft::save_draft(&pool, DEV, valid_b, "valid content B", None)
        .await
        .unwrap();

    // Third draft seeded directly with oversized content so it slips past
    // any future cap on `save_draft`.
    let oversized = "x".repeat(agaric_engine::block_ops::MAX_CONTENT_LENGTH + 1);
    sqlx::query(
        "INSERT INTO block_drafts (block_id, content, updated_at) \
         VALUES (?, ?, 1735689600000)",
    )
    .bind(oversized_id)
    .bind(&oversized)
    .execute(&pool)
    .await
    .unwrap();

    let baseline_drafts: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM block_drafts")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(baseline_drafts, 3, "fixture must seed exactly three drafts");

    let result = flush_all_drafts_inner(&pool, DEV, &mat)
        .await
        .expect("an oversized draft must not fail the batch");
    assert_eq!(
        result.flushed, 2,
        "only the two valid drafts are consumed; the skipped row is not"
    );

    // Both valid drafts flushed: one edit_block op each, draft rows gone.
    for id in [valid_a, valid_b] {
        let ops: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM op_log WHERE op_type = 'edit_block' AND block_id = ?",
        )
        .bind(id)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(ops, 1, "block {id} must receive exactly one edit_block op");
    }

    // The oversized draft: no op appended, row intact with its content.
    let oversized_ops: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM op_log WHERE op_type = 'edit_block' AND block_id = ?",
    )
    .bind(oversized_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        oversized_ops, 0,
        "the oversized draft must not append an over-cap op"
    );

    let remaining: Vec<(String, String)> =
        sqlx::query_as("SELECT block_id, content FROM block_drafts")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(
        remaining.len(),
        1,
        "only the oversized draft row may survive the batch"
    );
    assert_eq!(remaining[0].0, oversized_id);
    assert_eq!(
        remaining[0].1, oversized,
        "the skipped row must keep the user's text verbatim"
    );

    mat.shutdown();
}

// ======================================================================
// Phase 2 — SpaceScope parity test (blocks/queries.rs)
// ======================================================================
//
// Asserts that `batch_resolve_inner` honours the `&SpaceScope` boundary:
// each space drops the other's targets so the frontend's resolve store
// renders them via the broken-link branch.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn batch_resolve_scope_parity() {
    let (pool, _dir) = test_pool().await;

    ensure_test_space(&pool).await;
    ensure_test_space_b(&pool).await;
    insert_block(&pool, "P18_BR_A", "page", "Page A", None, None).await;
    insert_block(&pool, "P18_BR_B", "page", "Page B", None, None).await;
    assign_to_space(&pool, "P18_BR_A", TEST_SPACE_ID).await;
    assign_to_space(&pool, "P18_BR_B", TEST_SPACE_B_ID).await;

    let active_a = batch_resolve_inner(
        &pool,
        vec!["P18_BR_A".into(), "P18_BR_B".into()],
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_ID)),
    )
    .await
    .unwrap();
    assert_eq!(
        active_a.len(),
        1,
        "Active(TEST_SPACE_ID) must drop the foreign-space target; got {active_a:?}"
    );
    assert_eq!(active_a[0].id, "P18_BR_A");

    let active_b = batch_resolve_inner(
        &pool,
        vec!["P18_BR_A".into(), "P18_BR_B".into()],
        &SpaceScope::Active(SpaceId::from_trusted(TEST_SPACE_B_ID)),
    )
    .await
    .unwrap();
    assert_eq!(
        active_b.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(),
        vec!["P18_BR_B"]
    );
}

// ======================================================================
// First_child_for_blocks_inner
// ======================================================================
//
// Asserts the per-parent first-child batch query used by the templates
// preview path: `(position ASC, id ASC)` ordering, conflict/soft-delete
// exclusion, and empty-input contract.

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn first_child_for_blocks_returns_first_by_position() {
    let (pool, _dir) = test_pool().await;

    insert_block(&pool, "FC_PAR", "page", "parent", None, Some(1)).await;
    insert_block(&pool, "FC_C2", "content", "second", Some("FC_PAR"), Some(2)).await;
    insert_block(&pool, "FC_C1", "content", "first", Some("FC_PAR"), Some(1)).await;
    insert_block(&pool, "FC_C3", "content", "third", Some("FC_PAR"), Some(3)).await;

    let map = first_child_for_blocks_inner(&pool, vec!["FC_PAR".into()])
        .await
        .unwrap();

    let row = map.get("FC_PAR").expect("FC_PAR has children");
    assert_eq!(
        row.id, "FC_C1",
        "the position=1 child must win the (position ASC, id ASC) ordering; got {row:?}"
    );
    assert_eq!(row.content.as_deref(), Some("first"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn first_child_for_blocks_sorts_null_position_after_positioned_siblings() {
    let (pool, _dir) = test_pool().await;

    insert_block(&pool, "FC_NULL_PAR", "page", "parent", None, Some(1)).await;
    // A pre-position-normalization snapshot can restore a genuine NULL even
    // though current writers persist the sentinel. SQLite sorts NULL first
    // under a bare ASC, so this fixture distinguishes the canonical COALESCE
    // order from the old window-function order.
    insert_block(
        &pool,
        "FC_NULL_LEGACY",
        "content",
        "legacy null",
        Some("FC_NULL_PAR"),
        None,
    )
    .await;
    insert_block(
        &pool,
        "FC_NULL_POSITIONED",
        "content",
        "positioned",
        Some("FC_NULL_PAR"),
        Some(1),
    )
    .await;

    let map = first_child_for_blocks_inner(&pool, vec!["FC_NULL_PAR".into()])
        .await
        .unwrap();
    let canonical = agaric_store::pagination::list_children(
        &pool,
        Some("FC_NULL_PAR"),
        &agaric_store::pagination::PageRequest::new(None, Some(2)).unwrap(),
        None,
    )
    .await
    .unwrap();

    let row = map.get("FC_NULL_PAR").expect("FC_NULL_PAR has children");
    assert_eq!(
        row.id, "FC_NULL_POSITIONED",
        "NULL position must sort at NULL_POSITION_SENTINEL after every positioned sibling; got {row:?}"
    );
    assert_eq!(
        row.id.as_str(),
        canonical.items[0].id.as_str(),
        "batched first-child lookup must agree with canonical list_children ordering"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn first_child_for_blocks_breaks_ties_by_id() {
    let (pool, _dir) = test_pool().await;

    insert_block(&pool, "FC_TIE_PAR", "page", "parent", None, Some(1)).await;
    // Two children at the same position. ULID `01...A` lex-precedes
    // `01...B`, so the lower-id row must surface as the first child.
    insert_block(
        &pool,
        "01TIE0000000000000000000A",
        "content",
        "low-id",
        Some("FC_TIE_PAR"),
        Some(5),
    )
    .await;
    insert_block(
        &pool,
        "01TIE0000000000000000000B",
        "content",
        "high-id",
        Some("FC_TIE_PAR"),
        Some(5),
    )
    .await;

    let map = first_child_for_blocks_inner(&pool, vec!["FC_TIE_PAR".into()])
        .await
        .unwrap();

    let row = map.get("FC_TIE_PAR").expect("FC_TIE_PAR has children");
    assert_eq!(
        row.id, "01TIE0000000000000000000A",
        "ties on `position` must break by `id ASC`; lower ULID must win. got {row:?}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn first_child_for_blocks_excludes_deleted() {
    let (pool, _dir) = test_pool().await;

    insert_block(&pool, "FC_EX_PAR", "page", "parent", None, Some(1)).await;
    // Position-1 child is soft-deleted; position-3 child is the active
    // first sibling. The query must skip the deleted row and surface
    // position-3.
    insert_block(
        &pool,
        "FC_EX_DEL",
        "content",
        "deleted",
        Some("FC_EX_PAR"),
        Some(1),
    )
    .await;
    sqlx::query("UPDATE blocks SET deleted_at = 1767225600000 WHERE id = 'FC_EX_DEL'")
        .execute(&pool)
        .await
        .unwrap();
    insert_block(
        &pool,
        "FC_EX_OK",
        "content",
        "active",
        Some("FC_EX_PAR"),
        Some(3),
    )
    .await;

    let map = first_child_for_blocks_inner(&pool, vec!["FC_EX_PAR".into()])
        .await
        .unwrap();

    let row = map
        .get("FC_EX_PAR")
        .expect("FC_EX_PAR has at least one active child");
    assert_eq!(
        row.id, "FC_EX_OK",
        "the deleted (pos=1) row must be excluded so position-3 wins as \
         the first ACTIVE sibling. got {row:?}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn first_child_for_blocks_empty_input_returns_empty_map() {
    let (pool, _dir) = test_pool().await;

    let map = first_child_for_blocks_inner(&pool, vec![]).await.unwrap();
    assert!(
        map.is_empty(),
        "empty input must short-circuit to an empty map (no DB hit), got {map:?}"
    );
}

// ======================================================================
// Delete_blocks_by_ids batch
// ======================================================================

/// Seeded parent + child + grandchild, calling
/// `delete_blocks_by_ids_inner` with the parent's id alone must
/// soft-delete every descendant via the recursive CTE. Mirrors the
/// single-row `delete_block_cascades_descendants` regression
/// behaviourally (one root, full subtree affected).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_blocks_by_ids_cascades_descendants() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let parent = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "parent".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;
    let child = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "child".into(),
        Some(parent.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;
    let grandchild = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "grandchild".into(),
        Some(child.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    let affected = delete_blocks_by_ids_inner(&pool, DEV, &mat, vec![parent.id.clone()])
        .await
        .unwrap()
        .deleted_count;
    assert_eq!(
        affected, 3,
        "parent + child + grandchild = 3 rows soft-deleted"
    );

    for id in [&parent.id, &child.id, &grandchild.id] {
        let deleted_at: Option<i64> =
            sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = ?")
                .bind(id)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert!(
            deleted_at.is_some(),
            "block {id} must be soft-deleted by the cascade"
        );
    }
}

/// The batch trash cascade DOES cross a nested-page boundary (unlike
/// `move_blocks_to_space`, pinned not to further up this file), so the command
/// must hand back the page ids it swept.
///
/// A selected page's nested PAGE children are therefore tombstoned along
/// with it, and until #4480 the reply was a bare COUNT, so
/// `PageBrowserBatchToolbar.handleTrash` could only evict the roots it had
/// sent. The `[[` picker went on offering the cascaded nested pages — rows now
/// sitting in the trash — for the rest of the session.
///
/// NON-TAUTOLOGY — what each assertion rules out:
///   * `affected_page_ids` containing the CONTENT ids → the `block_type =
///     'page'` filter is missing; content events would burn the frontend's
///     `NAME_CACHE_FANOUT_MAX_IDS` budget on rows the picker cannot hold.
///   * `affected_page_ids` containing `DBI4480_SIB` → the query is returning
///     the space's pages rather than the COHORT's pages. The sibling is live
///     and in the same space precisely so that mistake cannot pass.
///   * `affected_page_ids` equal to the input list → the cascade half is
///     missing; `DBI4480_KID` was never sent by the caller and is the whole
///     point of the field.
///   * the listing asserts prove the eviction is actually OWED: the two
///     cascaded pages really do stop being offerable in the space, while the
///     sibling really does remain.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_blocks_by_ids_reports_cascaded_nested_pages_4480() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    seed_space(&pool, "DBI4480_SPACE").await;
    insert_block(&pool, "DBI4480_PAGE", "page", "Parent", None, Some(1)).await;
    insert_block(
        &pool,
        "DBI4480_CONTENT",
        "content",
        "c",
        Some("DBI4480_PAGE"),
        Some(1),
    )
    .await;
    insert_block(
        &pool,
        "DBI4480_KID",
        "page",
        "Kid",
        Some("DBI4480_PAGE"),
        Some(2),
    )
    .await;
    insert_block(
        &pool,
        "DBI4480_KIDCONTENT",
        "content",
        "kc",
        Some("DBI4480_KID"),
        Some(1),
    )
    .await;
    insert_block(&pool, "DBI4480_SIB", "page", "Sibling", None, Some(3)).await;

    // Every page genuinely in the space, through the production path, so the
    // listing assertions below are about the delete and not about a missing
    // space stamp.
    move_blocks_to_space_inner(
        &pool,
        DEV,
        &mat,
        vec![
            "DBI4480_PAGE".into(),
            "DBI4480_KID".into(),
            "DBI4480_SIB".into(),
        ],
        "DBI4480_SPACE".into(),
        &[],
    )
    .await
    .unwrap();
    settle(&mat).await;
    let baseline: Vec<String> = list_all_pages_in_space_inner(&pool, "DBI4480_SPACE", None)
        .await
        .unwrap()
        .into_iter()
        .map(|r| r.id.to_string())
        .collect();
    for id in ["DBI4480_PAGE", "DBI4480_KID", "DBI4480_SIB"] {
        assert!(
            baseline.contains(&id.to_string()),
            "baseline: {id} must be offerable before the trash (got {baseline:?})"
        );
    }

    // Trash ONLY the parent — what the toolbar sends when the user selects the
    // parent row alone.
    let resp = delete_blocks_by_ids_inner(&pool, DEV, &mat, vec!["DBI4480_PAGE".into()])
        .await
        .unwrap();
    settle(&mat).await;

    assert_eq!(
        resp.deleted_count, 4,
        "the cascade crosses the nested-page boundary: parent + its content + \
         the nested page + the nested page's content"
    );

    let mut pages = resp.affected_page_ids.clone();
    pages.sort();
    assert_eq!(
        pages,
        vec!["DBI4480_KID".to_string(), "DBI4480_PAGE".to_string()],
        "affected_page_ids must be exactly the PAGE members of the cohort — \
         the selected root AND the nested page the caller never sent, and \
         neither content block nor the untouched sibling (got {:?})",
        resp.affected_page_ids
    );

    // The eviction is genuinely owed: both reported pages have stopped being
    // offerable, and the sibling has not.
    let after: Vec<String> = list_all_pages_in_space_inner(&pool, "DBI4480_SPACE", None)
        .await
        .unwrap()
        .into_iter()
        .map(|r| r.id.to_string())
        .collect();
    for id in ["DBI4480_PAGE", "DBI4480_KID"] {
        assert!(
            !after.contains(&id.to_string()),
            "{id} was tombstoned and must drop out of the space listing (got {after:?})"
        );
    }
    assert!(
        after.contains(&"DBI4480_SIB".to_string()),
        "the untouched sibling must still be offerable (got {after:?})"
    );
    let sib_deleted: Option<i64> = sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = ?")
        .bind("DBI4480_SIB")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(
        sib_deleted.is_none(),
        "the sibling must not be swept by another root's cascade"
    );
}

/// A single batch that mixes a PAGE root and a CONTENT
/// root must delete both correctly. The per-root fan-out reads each
/// root's `block_type` (now carried on the `live_roots` probe rather
/// than a per-root `SELECT block_type`) to narrow the rebuild fan-out
/// for a CONTENT root, so this exercises BOTH branches in one batch and
/// pins that the block_type carried alongside `id` is the right one per
/// root.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_blocks_by_ids_mixed_block_types_delete_correctly() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // A PAGE root (with a content child, so the cascade is non-trivial).
    let page_root = create_block_inner(&pool, DEV, &mat, "page".into(), "P".into(), None, Some(1))
        .await
        .unwrap();
    settle(&mat).await;
    let page_child = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "p-child".into(),
        Some(page_root.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // An independent CONTENT root (with its own child).
    let content_root = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "C".into(),
        None,
        Some(2),
    )
    .await
    .unwrap();
    settle(&mat).await;
    let content_child = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "c-child".into(),
        Some(content_root.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Batch-delete BOTH roots in one call: page root FIRST, content root
    // SECOND, so a per-root/id mix-up (wrong block_type paired with a root)
    // would surface here.
    let affected = delete_blocks_by_ids_inner(
        &pool,
        DEV,
        &mat,
        vec![page_root.id.clone(), content_root.id.clone()],
    )
    .await
    .unwrap()
    .deleted_count;
    assert_eq!(
        affected, 4,
        "page root + its child + content root + its child = 4 rows soft-deleted"
    );

    for id in [
        &page_root.id,
        &page_child.id,
        &content_root.id,
        &content_child.id,
    ] {
        let deleted_at: Option<i64> =
            sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = ?")
                .bind(id)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert!(
            deleted_at.is_some(),
            "block {id} must be soft-deleted by the mixed-type batch cascade"
        );
    }
}

/// `delete_blocks_by_ids_inner` writes ONE
/// `delete_block` op_log row per RESOLVED root. Two independent roots
/// + their children = 2 op_log rows total (cascade is captured by
/// the recursive UPDATE, not re-emitted as ops).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_blocks_by_ids_writes_one_op_per_root_in_one_tx() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let r1 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "r1".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    let r2 = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "r2".into(),
        None,
        Some(2),
    )
    .await
    .unwrap();
    let _r1c = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "r1c".into(),
        Some(r1.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    let _r2c = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "r2c".into(),
        Some(r2.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    // Snapshot current op_log seq range so we can assert ONE
    // contiguous range covers the entire batch (no foreign tx
    // sneaking in between).
    let pre_max: i64 = sqlx::query_scalar!(
        "SELECT COALESCE(MAX(seq), 0) FROM op_log WHERE device_id = ?",
        DEV
    )
    .fetch_one(&pool)
    .await
    .unwrap();

    let affected = delete_blocks_by_ids_inner(&pool, DEV, &mat, vec![r1.id, r2.id])
        .await
        .unwrap()
        .deleted_count;
    assert_eq!(affected, 4, "2 roots + 2 children = 4 cascade rows");

    let post_max: i64 = sqlx::query_scalar!(
        "SELECT COALESCE(MAX(seq), 0) FROM op_log WHERE device_id = ?",
        DEV
    )
    .fetch_one(&pool)
    .await
    .unwrap();

    let delete_count: i64 = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM op_log \
         WHERE device_id = ? AND op_type = 'delete_block' AND seq > ?",
        DEV,
        pre_max,
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        delete_count, 2,
        "exactly two delete_block ops (one per root) — descendants \
         covered by the recursive UPDATE, not re-emitted"
    );
    // Op_log seq range must be contiguous (no gaps from competing tx).
    assert_eq!(
        post_max - pre_max,
        2,
        "the 2 ops must occupy a single contiguous seq range under \
         one IMMEDIATE tx; got pre={pre_max} post={post_max}"
    );
}

/// Already-soft-deleted block in the input list
/// is silently skipped (no double-delete, no extra op_log row).
/// Calling with the SAME id twice in a row yields zero work the
/// second time.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_blocks_by_ids_skips_already_deleted() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let b = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "b".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    let first = delete_blocks_by_ids_inner(&pool, DEV, &mat, vec![b.id.clone()])
        .await
        .unwrap()
        .deleted_count;
    assert_eq!(first, 1, "first call soft-deletes the block");

    let second = delete_blocks_by_ids_inner(&pool, DEV, &mat, vec![b.id.clone()])
        .await
        .unwrap()
        .deleted_count;
    assert_eq!(
        second, 0,
        "second call must skip the now-deleted block — zero affected"
    );

    let op_count: i64 = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM op_log WHERE op_type = 'delete_block' AND block_id = ?",
        b.id
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        op_count, 1,
        "exactly one delete_block op total — the no-op second call \
         must NOT append a duplicate op_log row"
    );
}

/// Missing ids in the input list silently drop out
/// (mirror of the `set_todo_state_batch` lenient-skip semantic). A
/// batch that contains ONLY ghosts must commit cleanly with zero
/// affected rows and zero op_log writes.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_blocks_by_ids_only_ghosts_returns_zero() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let pre_max: i64 = sqlx::query_scalar!(
        "SELECT COALESCE(MAX(seq), 0) FROM op_log WHERE device_id = ?",
        DEV
    )
    .fetch_one(&pool)
    .await
    .unwrap();

    let affected =
        delete_blocks_by_ids_inner(&pool, DEV, &mat, vec!["GHOST1".into(), "GHOST2".into()])
            .await
            .unwrap()
            .deleted_count;
    assert_eq!(affected, 0, "no live roots → zero affected");

    let post_max: i64 = sqlx::query_scalar!(
        "SELECT COALESCE(MAX(seq), 0) FROM op_log WHERE device_id = ?",
        DEV
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        pre_max, post_max,
        "no op_log rows must be appended when every input id is missing"
    );
}

/// Mixed input (one live, one ghost): the live
/// root is soft-deleted, the ghost is silently dropped. The whole tx
/// commits — partial misses must NOT abort the batch.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_blocks_by_ids_partial_miss_commits_live_subset() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let live = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "live".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    let affected =
        delete_blocks_by_ids_inner(&pool, DEV, &mat, vec![live.id.clone(), "GHOST".into()])
            .await
            .unwrap()
            .deleted_count;
    assert_eq!(affected, 1, "the live root is soft-deleted; ghost ignored");

    let deleted_at: Option<i64> = sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = ?")
        .bind(&live.id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(deleted_at.is_some(), "live root must be soft-deleted");
}

/// Empty input list rejects with `Validation`
/// (mirrors every other batch boundary in the surface).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_blocks_by_ids_rejects_empty_list() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let result = delete_blocks_by_ids_inner(&pool, DEV, &mat, vec![]).await;
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "empty list must reject with Validation, got {result:?}"
    );
}

/// Input list above the batch cap rejects with
/// `Validation` (defends the writer-lock blast radius).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_blocks_by_ids_rejects_oversize_list() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let oversize: Vec<String> = (0..=agaric_store::pagination::MAX_BATCH_BLOCK_IDS)
        .map(|i| format!("ID{i}"))
        .collect();
    let result = delete_blocks_by_ids_inner(
        &pool,
        DEV,
        &mat,
        oversize.into_iter().map(Into::into).collect::<Vec<_>>(),
    )
    .await;
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "oversize list must reject with Validation, got {result:?}"
    );
}

/// Selecting both an ancestor and one of its
/// descendants in the same batch must NOT double-count (the
/// recursive CTE walks the union; the descendant is already covered
/// by the ancestor's subtree). Anchors the FE refactor: the FE no
/// Longer needs the ancestor-pre-walk because the backend
/// coalesces.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_blocks_by_ids_coalesces_ancestor_plus_descendant() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let ancestor = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "anc".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;
    let descendant = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "desc".into(),
        Some(ancestor.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    settle(&mat).await;

    let affected = delete_blocks_by_ids_inner(
        &pool,
        DEV,
        &mat,
        vec![ancestor.id.clone(), descendant.id.clone()],
    )
    .await
    .unwrap()
    .deleted_count;
    assert_eq!(
        affected, 2,
        "both selected rows are soft-deleted: ancestor and its descendant"
    );

    // Two delete_block ops: one per RESOLVED root in the input list.
    // The descendant was a live root at probe time too — we don't
    // pre-filter the input set on the backend, so its op fires.
    // Verify exactly TWO ops landed (no descendant-cascade ops).
    let op_count: i64 = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM op_log \
         WHERE device_id = ? AND op_type = 'delete_block' \
           AND (block_id = ? OR block_id = ?)",
        DEV,
        ancestor.id,
        descendant.id,
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        op_count, 2,
        "one op per resolved root in the input list (ancestor + descendant); \
         the cascade UPDATE does NOT emit ops for the implicit subtree members"
    );
}

/// Id casing must be normalised to uppercase
/// before SQL touch (AGENTS.md invariant #8). Lower-case input
/// resolves the same row as upper-case.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_blocks_by_ids_normalises_lowercase_block_id() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    insert_block(&pool, "DBI_NORM_01", "content", "lowered", None, Some(1)).await;

    let affected = delete_blocks_by_ids_inner(&pool, DEV, &mat, vec!["dbi_norm_01".into()])
        .await
        .unwrap()
        .deleted_count;
    assert_eq!(
        affected, 1,
        "lowercase id must be normalised to uppercase before SQL membership probe"
    );
}

// ======================================================================
// #81 / move_blocks_to_space (bulk move-to-space)
// ======================================================================

/// Seed the synthetic test space as a real space block (so the upfront
/// `is_space = 'true'` validation passes).
async fn seed_space(pool: &SqlitePool, space_id: &str) {
    insert_block(pool, space_id, "page", "Space", None, None).await;
    mark_block_as_space(pool, space_id).await;
}

/// Happy path: N blocks moved to a target space writes N `set_property`
/// (space) ops in a single contiguous seq range and N materialised
/// `block_properties(space)` rows.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_blocks_to_space_moves_all_in_one_tx() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    seed_space(&pool, "MBS_SPACE").await;
    let mut ids = Vec::new();
    for i in 0..4 {
        let id = format!("MBS_BLK_{i}");
        // Titled apart: the space they move into holds a title once.
        insert_block(&pool, &id, "page", &id, None, Some(i + 1)).await;
        ids.push(id);
    }

    let pre_max: i64 = sqlx::query_scalar!(
        "SELECT COALESCE(MAX(seq), 0) FROM op_log WHERE device_id = ?",
        DEV
    )
    .fetch_one(&pool)
    .await
    .unwrap();

    let moved = move_blocks_to_space_inner(
        &pool,
        DEV,
        &mat,
        ids.clone().into_iter().map(Into::into).collect::<Vec<_>>(),
        "MBS_SPACE".into(),
        &[],
    )
    .await
    .unwrap();
    assert_eq!(moved, 4, "all four blocks should be reported as moved");

    let post_max: i64 = sqlx::query_scalar!(
        "SELECT COALESCE(MAX(seq), 0) FROM op_log WHERE device_id = ?",
        DEV
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        post_max - pre_max,
        4,
        "the 4 set_property(space) ops must occupy a single contiguous seq range"
    );

    for id in &ids {
        // Phase 2: space membership lives in `blocks.space_id` (the
        // sole source of truth; the `block_properties(key='space')` row was
        // retired in migration 0087).
        let space_ref: Option<String> =
            sqlx::query_scalar::<_, Option<String>>("SELECT space_id FROM blocks WHERE id = ?")
                .bind(id)
                .fetch_optional(&pool)
                .await
                .unwrap()
                .flatten();
        assert_eq!(
            space_ref.as_deref(),
            Some("MBS_SPACE"),
            "block {id} must carry the target space_id"
        );
    }

    // The `space` key's `property_definitions` declaration is now
    // fetched ONCE before the loop and fed to every per-block write via
    // `set_property_in_tx_with_declaration`. Behaviour must be identical:
    // EXACTLY the 4 moved blocks carry the target space_id, proving the
    // hoisted declaration was applied to each iteration (none skipped, no
    // extra rows written).
    let with_space: i64 = sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*) FROM blocks WHERE space_id = ? AND id LIKE 'MBS_BLK_%'",
    )
    .bind("MBS_SPACE")
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        with_space, 4,
        "the hoisted space declaration must land on every moved block (#2201)"
    );
}

/// Re-homing: a block already in space A moves to space B (the `space`
/// ref is overwritten, not duplicated).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_blocks_to_space_rehomes_existing_member() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    seed_space(&pool, "MBS2_SPACE_A").await;
    seed_space(&pool, "MBS2_SPACE_B").await;
    insert_block(&pool, "MBS2_BLK", "page", "pg", None, Some(1)).await;
    assign_to_space(&pool, "MBS2_BLK", "MBS2_SPACE_A").await;

    let moved = move_blocks_to_space_inner(
        &pool,
        DEV,
        &mat,
        vec!["MBS2_BLK".into()],
        "MBS2_SPACE_B".into(),
        &[],
    )
    .await
    .unwrap();
    assert_eq!(moved, 1);

    // Phase 2: the single `blocks.space_id` column is rehomed to B
    // (the sole source of truth; the `block_properties(key='space')` row was
    // retired in migration 0087). A column UPDATE is inherently single-valued,
    // so "exactly one space pointing at B" maps to the column equalling B.
    let space_id: Option<String> =
        sqlx::query_scalar::<_, Option<String>>("SELECT space_id FROM blocks WHERE id = ?")
            .bind("MBS2_BLK")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(space_id.as_deref(), Some("MBS2_SPACE_B"));
}

/// #533 regression: moving a *populated* page to another space must
/// propagate the denormalized `blocks.space_id` to the page's content
/// descendants — not just the page row. A space-property change enqueues
/// no `RebuildPageIds`, so the synchronous group update in
/// `set_property_in_tx` is the only thing that keeps the child's
/// space-filtered reads correct.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_blocks_to_space_propagates_space_id_to_descendants_533() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    seed_space(&pool, "MBS6_SPACE_A").await;
    seed_space(&pool, "MBS6_SPACE_B").await;
    // A page with a content child; `insert_block` stamps child.page_id =
    // parent (MBS6_PAGE), the shape the production path produces.
    insert_block(&pool, "MBS6_PAGE", "page", "pg", None, Some(1)).await;
    insert_block(
        &pool,
        "MBS6_CHILD",
        "content",
        "c",
        Some("MBS6_PAGE"),
        Some(1),
    )
    .await;

    // Move the page to A, then rehome to B — both via the production path.
    move_blocks_to_space_inner(
        &pool,
        DEV,
        &mat,
        vec!["MBS6_PAGE".into()],
        "MBS6_SPACE_A".into(),
        &[],
    )
    .await
    .unwrap();
    let child_a: Option<String> =
        sqlx::query_scalar("SELECT space_id FROM blocks WHERE id = 'MBS6_CHILD'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        child_a.as_deref(),
        Some("MBS6_SPACE_A"),
        "child must inherit the page's space_id on the first assignment"
    );

    move_blocks_to_space_inner(
        &pool,
        DEV,
        &mat,
        vec!["MBS6_PAGE".into()],
        "MBS6_SPACE_B".into(),
        &[],
    )
    .await
    .unwrap();
    let page_b: Option<String> =
        sqlx::query_scalar("SELECT space_id FROM blocks WHERE id = 'MBS6_PAGE'")
            .fetch_one(&pool)
            .await
            .unwrap();
    let child_b: Option<String> =
        sqlx::query_scalar("SELECT space_id FROM blocks WHERE id = 'MBS6_CHILD'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        page_b.as_deref(),
        Some("MBS6_SPACE_B"),
        "page space_id rehomed to B"
    );
    assert_eq!(
        child_b.as_deref(),
        Some("MBS6_SPACE_B"),
        "child space_id must rehome to B with its page (regression: was left stale at A)"
    );
}

/// Whether the engine holds `id`, in `space`.
fn doc_holds(mat: &Materializer, space: &str, id: &str) -> bool {
    let space = agaric_store::space::SpaceId::from_trusted(space);
    let mut guard = mat
        .loro_state()
        .registry
        .for_doc(&doc_of(&space), DEV)
        .expect("for_doc");
    let engine = guard.engine_mut();
    engine.contains_block(id) && engine.space_of(id).as_deref() == Some(space.as_str())
}

/// `id`'s parent in the engine, which must hold it.
fn doc_parent(mat: &Materializer, space: &str, id: &str) -> Option<String> {
    let space = agaric_store::space::SpaceId::from_trusted(space);
    let mut guard = mat
        .loro_state()
        .registry
        .for_doc(&doc_of(&space), DEV)
        .expect("for_doc");
    guard.engine_mut().read_parent(id).expect("read_parent")
}

/// The counterpart of the test above, and the fact that decides
/// what a batch move owes the `[[` picker's ORIGIN-space name cache.
///
/// #533 pins that a *content* descendant follows its page across
/// `move_blocks_to_space`. A nested PAGE does not, and the picker offers
/// PAGES. Two independent mechanisms say so and this test holds both to it:
///
///  * the synchronous fan-out is `project_set_property_to_sql`'s
///    `UPDATE blocks SET space_id = ? WHERE id = ? OR page_id = ?`, and a page
///    block's `page_id` is its OWN id (the `page_id_self_for_pages` CHECK,
///    migration 0073), so a nested page can never match its parent's fan-out;
///  * the background reconciler agrees by construction —
///    `cache::page_id::rebuild_space_ids` carries `WHERE block_type != 'page'`
///    because a page's own `space_id` is authoritative and is never re-derived
///    from an ancestor.
///
/// The frontend consequence, which is the whole point of pinning it: after a
/// batch move of a page with page children, those children are STILL IN THE
/// ORIGIN SPACE. The origin picker offering them is correct, not stale, and
/// `PageBrowserBatchToolbar.handleMoveToSpace`'s roots-only eviction fan-out
/// is therefore exactly right. This test is what stops the next reader from
/// "fixing" it to evict descendants that never left.
///
/// NON-TAUTOLOGY — how a wrong implementation fails here. The assertions run
/// against `list_all_pages_in_space_inner`, the very query that FILLS the
/// picker cache, not against `blocks.space_id` alone:
///   * a fan-out that DID drag nested pages along → `MBS7_KID` disappears from
///     A's listing and appears in B's; both listing asserts fail.
///   * a listing that returned every page regardless of space → the moved ROOT
///     `MBS7_PAGE` would still be in A; that assert fails.
///   * a listing that returned nothing → the `contains` asserts fail.
/// The nested page's own CONTENT child is asserted too: it is behind the page
/// boundary and must not be re-attributed either.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_blocks_to_space_leaves_nested_pages_in_the_origin_space_4480() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    seed_space(&pool, "MBS7_SPACE_A").await;
    seed_space(&pool, "MBS7_SPACE_B").await;
    // Parent page, a nested PAGE child under it, a CONTENT child of each, and
    // an unrelated sibling page that never moves.
    insert_block(&pool, "MBS7_PAGE", "page", "Parent", None, Some(1)).await;
    insert_block(
        &pool,
        "MBS7_CONTENT",
        "content",
        "c",
        Some("MBS7_PAGE"),
        Some(1),
    )
    .await;
    insert_block(&pool, "MBS7_KID", "page", "Kid", Some("MBS7_PAGE"), Some(2)).await;
    insert_block(
        &pool,
        "MBS7_KIDCONTENT",
        "content",
        "kc",
        Some("MBS7_KID"),
        Some(1),
    )
    .await;
    insert_block(&pool, "MBS7_SIB", "page", "Sibling", None, Some(3)).await;

    // Everything genuinely lands in ORIGIN space A first, through the
    // production path — so the "still in A" assertions below cannot pass by
    // the rows simply never having had a space.
    move_blocks_to_space_inner(
        &pool,
        DEV,
        &mat,
        vec!["MBS7_PAGE".into(), "MBS7_KID".into(), "MBS7_SIB".into()],
        "MBS7_SPACE_A".into(),
        &[],
    )
    .await
    .unwrap();
    settle(&mat).await;
    let baseline = list_all_pages_in_space_inner(&pool, "MBS7_SPACE_A", None)
        .await
        .unwrap();
    let baseline: Vec<String> = baseline.into_iter().map(|r| r.id.to_string()).collect();
    for id in ["MBS7_PAGE", "MBS7_KID", "MBS7_SIB"] {
        assert!(
            baseline.contains(&id.to_string()),
            "baseline: {id} must be offered by space A's page listing before the move \
             (got {baseline:?})"
        );
    }

    // Batch-move ONLY the parent page — exactly what the Pages-view batch
    // toolbar sends when the user selects the parent row.
    move_blocks_to_space_inner(
        &pool,
        DEV,
        &mat,
        vec!["MBS7_PAGE".into()],
        "MBS7_SPACE_B".into(),
        &[],
    )
    .await
    .unwrap();
    settle(&mat).await;

    let space_of = |id: &'static str| {
        let pool = pool.clone();
        async move {
            sqlx::query_scalar::<_, Option<String>>("SELECT space_id FROM blocks WHERE id = ?")
                .bind(id)
                .fetch_one(&pool)
                .await
                .unwrap()
        }
    };
    assert_eq!(
        space_of("MBS7_PAGE").await.as_deref(),
        Some("MBS7_SPACE_B"),
        "the selected root moves to B"
    );
    assert_eq!(
        space_of("MBS7_CONTENT").await.as_deref(),
        Some("MBS7_SPACE_B"),
        "the root's CONTENT child follows it to B (#533)"
    );
    assert_eq!(
        space_of("MBS7_KID").await.as_deref(),
        Some("MBS7_SPACE_A"),
        "a nested PAGE does NOT follow its parent: its own space_id is \
         authoritative and stays in the ORIGIN space A"
    );
    assert_eq!(
        space_of("MBS7_KIDCONTENT").await.as_deref(),
        Some("MBS7_SPACE_A"),
        "content behind the nested-page boundary stays with the nested page in A"
    );

    // The picker's own source of truth, which is what the frontend caches.
    let after_a: Vec<String> = list_all_pages_in_space_inner(&pool, "MBS7_SPACE_A", None)
        .await
        .unwrap()
        .into_iter()
        .map(|r| r.id.to_string())
        .collect();
    assert!(
        !after_a.contains(&"MBS7_PAGE".to_string()),
        "the moved root must leave space A's listing (got {after_a:?})"
    );
    assert!(
        after_a.contains(&"MBS7_KID".to_string()),
        "the nested page is STILL offerable in the ORIGIN space — the origin \
         [[ cache keeping it is correct, not stale (got {after_a:?})"
    );
    assert!(
        after_a.contains(&"MBS7_SIB".to_string()),
        "the untouched sibling is still offered in A (got {after_a:?})"
    );

    let after_b: Vec<String> = list_all_pages_in_space_inner(&pool, "MBS7_SPACE_B", None)
        .await
        .unwrap()
        .into_iter()
        .map(|r| r.id.to_string())
        .collect();
    assert!(
        after_b.contains(&"MBS7_PAGE".to_string()),
        "the moved root is offered by the DESTINATION space (got {after_b:?})"
    );
    assert!(
        !after_b.contains(&"MBS7_KID".to_string()),
        "the nested page must NOT appear in the destination space — it never \
         moved (got {after_b:?})"
    );

    // The engine agrees with the columns above.
    for (space, ids) in [
        (
            "MBS7_SPACE_A",
            ["MBS7_KID", "MBS7_KIDCONTENT", "MBS7_SIB"].as_slice(),
        ),
        ("MBS7_SPACE_B", ["MBS7_PAGE", "MBS7_CONTENT"].as_slice()),
    ] {
        for id in ids {
            assert!(
                doc_holds(&mat, space, id),
                "{id} is in {space} in the engine"
            );
        }
    }
    // Its parent left the space, so the nested page is a root of A now, its
    // own subtree intact: a page takes the space of the page it is under.
    assert_eq!(
        doc_parent(&mat, "MBS7_SPACE_A", "MBS7_KID"),
        None,
        "the nested page is a root in the engine"
    );
    assert_eq!(
        doc_parent(&mat, "MBS7_SPACE_A", "MBS7_KIDCONTENT").as_deref(),
        Some("MBS7_KID"),
        "the nested page's content child stays under it"
    );
    let kid_parent: Option<String> =
        sqlx::query_scalar("SELECT parent_id FROM blocks WHERE id = ?")
            .bind("MBS7_KID")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(kid_parent, None, "the nested page is a root in SQL");
}

/// The Pages-view link counts and the Tags-view usage counts stop
/// counting a page's blocks once it moves to another space. The
/// `block_links` / `block_tags` / `block_tag_refs` rows survive the move by
/// design, so this is the count statements' space predicate plus the
/// rebuilds the `space` op must enqueue, exercised through the real path.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_blocks_to_space_rescopes_link_and_tag_counts_5275() {
    use agaric_lib::commands::pages::{
        ListPagesWithMetadataFilter, PageSort, list_pages_with_metadata_inner,
    };

    const SPACE_A: &str = "MBS8_SPACE_A";
    const SPACE_B: &str = "MBS8_SPACE_B";

    async fn inbound_count(pool: &SqlitePool, space_id: &str, page_id: &BlockId) -> i64 {
        let filter = ListPagesWithMetadataFilter {
            sort: PageSort::Alphabetical,
            space_id: space_id.to_owned(),
            filters: vec![],
        };
        let resp = list_pages_with_metadata_inner(pool, filter, None, Some(50))
            .await
            .unwrap();
        resp.items
            .iter()
            .find(|row| row.id == *page_id)
            .unwrap_or_else(|| panic!("page {page_id} must be listed in space {space_id}"))
            .inbound_link_count
    }

    async fn usage_count(pool: &SqlitePool, space_id: &str, tag_id: &BlockId) -> i64 {
        list_all_tags_in_space_inner(pool, space_id)
            .await
            .unwrap()
            .iter()
            .find(|row| row.tag_id == tag_id.as_str())
            .unwrap_or_else(|| panic!("tag {tag_id} must be listed in space {space_id}"))
            .usage_count
    }

    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    seed_space(&pool, SPACE_A).await;
    seed_space(&pool, SPACE_B).await;
    let in_a = SpaceScope::Active(SpaceId::from_trusted(SPACE_A));
    let create = async |block_type: &str, content: String, parent: Option<BlockId>| {
        create_block_inner_with_space(
            &pool,
            DEV,
            &mat,
            block_type.into(),
            content,
            parent,
            None,
            &in_a,
            None,
        )
        .await
        .unwrap()
        .id
    };

    // All in A: target page T, source page S, tag x, and the page P that
    // moves. P's block links to T and holds x both inline and explicitly;
    // S's block links to P.
    let target = create("page", "T".into(), None).await;
    let source = create("page", "S".into(), None).await;
    let moving = create("page", "P".into(), None).await;
    let tag = create("tag", "x".into(), None).await;
    let moving_block = create(
        "content",
        format!("see [[{target}]] #[{tag}]"),
        Some(moving.clone()),
    )
    .await;
    create("content", format!("see [[{moving}]]"), Some(source.clone())).await;
    add_tag_inner(&pool, DEV, &mat, moving_block, tag.clone())
        .await
        .unwrap();
    settle(&mat).await;

    assert_eq!(
        inbound_count(&pool, SPACE_A, &target).await,
        1,
        "P links to T"
    );
    assert_eq!(
        inbound_count(&pool, SPACE_A, &moving).await,
        1,
        "S links to P"
    );
    assert_eq!(
        usage_count(&pool, SPACE_A, &tag).await,
        1,
        "P's block holds x"
    );

    move_blocks_to_space_inner(&pool, DEV, &mat, vec![moving.clone()], SPACE_B.into(), &[])
        .await
        .unwrap();
    settle(&mat).await;

    assert_eq!(
        inbound_count(&pool, SPACE_A, &target).await,
        0,
        "T's only linker left A, so A's Pages view must not count it"
    );
    assert_eq!(
        inbound_count(&pool, SPACE_B, &moving).await,
        0,
        "P's only linker stayed in A, so B's Pages view must not count it"
    );
    assert_eq!(
        usage_count(&pool, SPACE_A, &tag).await,
        0,
        "x's only holder left A, so A's Tags view must not count it"
    );
}

/// The graph follows a page between spaces. `page_link_cache.space_id`
/// holds the space an edge's two pages share, and the scoped graph read filters
/// on it alone, so the `space` op's dispatch must rebuild the cache: without
/// that, a moved page's edges keep answering for the space it left.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_blocks_to_space_moves_the_graph_edges_5426() {
    const SPACE_A: &str = "MBS10_SPACE_A";
    const SPACE_B: &str = "MBS10_SPACE_B";

    async fn graph(pool: &SqlitePool, space_id: &str) -> Vec<(String, String)> {
        let mut edges: Vec<(String, String)> = list_page_links_inner(
            pool,
            &SpaceScope::Active(SpaceId::from_trusted(space_id)),
            None,
        )
        .await
        .unwrap()
        .edges
        .into_iter()
        .map(|l| (l.source_id.into(), l.target_id.into()))
        .collect();
        edges.sort();
        edges
    }

    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    seed_space(&pool, SPACE_A).await;
    seed_space(&pool, SPACE_B).await;
    let in_a = SpaceScope::Active(SpaceId::from_trusted(SPACE_A));
    let create = async |block_type: &str, content: String, parent: Option<BlockId>| {
        create_block_inner_with_space(
            &pool,
            DEV,
            &mat,
            block_type.into(),
            content,
            parent,
            None,
            &in_a,
            None,
        )
        .await
        .unwrap()
        .id
    };

    // Page P links to page T, both in A.
    let target = create("page", "T".into(), None).await;
    let moving = create("page", "P".into(), None).await;
    create("content", format!("see [[{target}]]"), Some(moving.clone())).await;
    settle(&mat).await;
    let p_to_t = (moving.to_string(), target.to_string());
    assert_eq!(
        graph(&pool, SPACE_A).await,
        vec![p_to_t.clone()],
        "P links to T inside A"
    );

    // P leaves for B: the edge crosses spaces and belongs to neither graph.
    move_blocks_to_space_inner(&pool, DEV, &mat, vec![moving.clone()], SPACE_B.into(), &[])
        .await
        .unwrap();
    settle(&mat).await;
    assert_eq!(
        graph(&pool, SPACE_A).await,
        Vec::<(String, String)>::new(),
        "P left A, so A's graph must drop P -> T"
    );
    assert_eq!(
        graph(&pool, SPACE_B).await,
        Vec::<(String, String)>::new(),
        "T is still in A, so B's graph must not show P -> T"
    );

    // T follows: the edge is inside B now.
    move_blocks_to_space_inner(&pool, DEV, &mat, vec![target.clone()], SPACE_B.into(), &[])
        .await
        .unwrap();
    settle(&mat).await;
    assert_eq!(
        graph(&pool, SPACE_B).await,
        vec![p_to_t],
        "with both pages in B, B's graph must show P -> T"
    );
}

/// A link written while its page is in another space than its target is
/// declined; the page's move back must index it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn moving_a_page_back_links_what_was_written_while_it_was_away() {
    const SPACE_A: &str = "MBS12_SPACE_A";
    const SPACE_B: &str = "MBS12_SPACE_B";

    async fn backlinks_in_a(pool: &SqlitePool, target: &BlockId) -> Vec<String> {
        let scope = SpaceScope::Active(SpaceId::from_trusted(SPACE_A));
        let mut ids: Vec<String> = get_backlinks_inner(pool, target.clone(), None, None, &scope)
            .await
            .unwrap()
            .items
            .into_iter()
            .map(|row| row.id.to_string())
            .collect();
        ids.sort();
        ids
    }

    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    seed_space(&pool, SPACE_A).await;
    seed_space(&pool, SPACE_B).await;
    let create = async |space: &str, block_type: &str, content: String, parent: Option<BlockId>| {
        create_block_inner_with_space(
            &pool,
            DEV,
            &mat,
            block_type.into(),
            content,
            parent,
            None,
            &SpaceScope::Active(SpaceId::from_trusted(space)),
            None,
        )
        .await
        .unwrap()
        .id
    };

    let target = create(SPACE_A, "page", "T".into(), None).await;
    let moving = create(SPACE_A, "page", "P".into(), None).await;
    let link = format!("see [[{target}]]");
    let before = create(SPACE_A, "content", link.clone(), Some(moving.clone())).await;
    settle(&mat).await;
    move_blocks_to_space_inner(&pool, DEV, &mat, vec![moving.clone()], SPACE_B.into(), &[])
        .await
        .unwrap();
    settle(&mat).await;
    // The page already holds the link, so a second one is accepted.
    let away = create(SPACE_B, "content", link, Some(moving.clone())).await;
    settle(&mat).await;

    move_blocks_to_space_inner(&pool, DEV, &mat, vec![moving], SPACE_A.into(), &[])
        .await
        .unwrap();
    settle(&mat).await;

    let mut both = vec![before.to_string(), away.to_string()];
    both.sort();
    assert_eq!(backlinks_in_a(&pool, &target).await, both);
}

/// The other direction: the target moves to the space of the page that links
/// to it, and the link declined while they were apart is indexed.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn moving_a_target_to_its_linking_page_links_what_was_declined() {
    const SPACE_A: &str = "MBS13_SPACE_A";
    const SPACE_B: &str = "MBS13_SPACE_B";

    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    seed_space(&pool, SPACE_A).await;
    seed_space(&pool, SPACE_B).await;
    let create = async |space: &str, block_type: &str, content: String, parent: Option<BlockId>| {
        create_block_inner_with_space(
            &pool,
            DEV,
            &mat,
            block_type.into(),
            content,
            parent,
            None,
            &SpaceScope::Active(SpaceId::from_trusted(space)),
            None,
        )
        .await
        .unwrap()
        .id
    };

    let target = create(SPACE_A, "page", "T".into(), None).await;
    let linking = create(SPACE_A, "page", "P".into(), None).await;
    let link = format!("see [[{target}]]");
    let before = create(SPACE_A, "content", link.clone(), Some(linking.clone())).await;
    settle(&mat).await;
    move_blocks_to_space_inner(&pool, DEV, &mat, vec![linking.clone()], SPACE_B.into(), &[])
        .await
        .unwrap();
    settle(&mat).await;
    let away = create(SPACE_B, "content", link, Some(linking)).await;
    settle(&mat).await;

    move_blocks_to_space_inner(&pool, DEV, &mat, vec![target.clone()], SPACE_B.into(), &[])
        .await
        .unwrap();
    settle(&mat).await;

    let scope = SpaceScope::Active(SpaceId::from_trusted(SPACE_B));
    let mut linked: Vec<String> = get_backlinks_inner(&pool, target, None, None, &scope)
        .await
        .unwrap()
        .items
        .into_iter()
        .map(|row| row.id.to_string())
        .collect();
    linked.sort();
    let mut both = vec![before.to_string(), away.to_string()];
    both.sort();
    assert_eq!(linked, both);
}

/// `block_tag_refs` drops a ref from a source in another space than
/// its tag only when it indexes the source, so the tag's own `space` move must
/// re-index the blocks that name it: moving the tag away drops the ref, moving
/// it back re-admits it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn moving_a_tag_to_another_space_rescopes_its_inline_refs_6209() {
    const SPACE_A: &str = "MBS11_SPACE_A";
    const SPACE_B: &str = "MBS11_SPACE_B";

    async fn tagged_in_a(pool: &SqlitePool, tag: &BlockId) -> Vec<String> {
        query_by_tags_inner(
            pool,
            vec![tag.to_string()],
            vec![],
            "or".into(),
            None,
            None,
            None,
            &SpaceScope::Active(SpaceId::from_trusted(SPACE_A)),
            None,
        )
        .await
        .unwrap()
        .items
        .into_iter()
        .map(|row| row.id.to_string())
        .collect()
    }

    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    seed_space(&pool, SPACE_A).await;
    seed_space(&pool, SPACE_B).await;
    let in_a = SpaceScope::Active(SpaceId::from_trusted(SPACE_A));
    let create = async |block_type: &str, content: String, parent: Option<BlockId>| {
        create_block_inner_with_space(
            &pool,
            DEV,
            &mat,
            block_type.into(),
            content,
            parent,
            None,
            &in_a,
            None,
        )
        .await
        .unwrap()
        .id
    };

    let page = create("page", "P".into(), None).await;
    let tag = create("tag", "x".into(), None).await;
    let holder = create("content", format!("see #[{tag}]"), Some(page))
        .await
        .to_string();
    settle(&mat).await;
    assert_eq!(
        tagged_in_a(&pool, &tag).await,
        vec![holder.clone()],
        "the block in A names x, which is in A"
    );

    move_blocks_to_space_inner(&pool, DEV, &mat, vec![tag.clone()], SPACE_B.into(), &[])
        .await
        .unwrap();
    settle(&mat).await;
    assert_eq!(
        tagged_in_a(&pool, &tag).await,
        Vec::<String>::new(),
        "x left A, so the block in A no longer references it"
    );

    move_blocks_to_space_inner(&pool, DEV, &mat, vec![tag.clone()], SPACE_A.into(), &[])
        .await
        .unwrap();
    settle(&mat).await;
    assert_eq!(
        tagged_in_a(&pool, &tag).await,
        vec![holder],
        "x came back to A, so the block in A references it again"
    );
}

/// A page or tag create stamps `space` too, but that op is not
/// dispatched: the `space` arm enqueues the vault-wide rebuilds a move
/// needs, and a fresh block has nothing to re-scope.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_in_space_does_not_dispatch_the_space_op_5275() {
    use std::sync::atomic::Ordering;

    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    seed_space(&pool, "MBS9_SPACE").await;
    let in_space = SpaceScope::Active(SpaceId::from_trusted("MBS9_SPACE"));
    let bg = || mat.metrics().bg_processed.load(Ordering::Relaxed);
    let create = async |block_type: &str, content: &str| {
        create_block_inner_with_space(
            &pool,
            DEV,
            &mat,
            block_type.into(),
            content.into(),
            None,
            None,
            &in_space,
            None,
        )
        .await
        .unwrap();
        settle(&mat).await;
    };

    let before = bg();
    create("page", "P").await;
    // RebuildPagesCache, UpdateFtsBlock, ReindexBlockLinks, ReindexBlockTagRefs
    // and the flush barrier; nothing from the `space` op.
    assert_eq!(bg() - before, 5);

    let before = bg();
    create("tag", "x").await;
    // RebuildTagsCache, UpdateFtsBlock, SetBlockPageId, ReindexBlockLinks,
    // ReindexBlockTagRefs and the flush barrier; nothing from the `space` op.
    assert_eq!(bg() - before, 6);
}

/// Lenient batch: missing / soft-deleted ids are silently skipped; only
/// the live subset is moved.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_blocks_to_space_skips_missing_and_deleted() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    seed_space(&pool, "MBS3_SPACE").await;
    let live = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "live".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();
    let deleted = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "gone".into(),
        None,
        Some(2),
    )
    .await
    .unwrap();
    settle(&mat).await;
    delete_block_inner(&pool, DEV, &mat, deleted.id.clone())
        .await
        .unwrap();
    settle(&mat).await;

    let moved = move_blocks_to_space_inner(
        &pool,
        DEV,
        &mat,
        vec![live.id.clone(), deleted.id, "MBS3_GHOST".into()],
        "MBS3_SPACE".into(),
        &[],
    )
    .await
    .unwrap();
    assert_eq!(moved, 1, "only the live block is moved");

    // Phase 2: assert membership via `blocks.space_id`.
    let space_ref: Option<String> =
        sqlx::query_scalar::<_, Option<String>>("SELECT space_id FROM blocks WHERE id = ?")
            .bind(&live.id)
            .fetch_optional(&pool)
            .await
            .unwrap()
            .flatten();
    assert_eq!(space_ref.as_deref(), Some("MBS3_SPACE"));
}

/// ULID normalisation: lowercase block + space ids resolve.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_blocks_to_space_normalises_lowercase_ids() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    seed_space(&pool, "MBS4_SPACE").await;
    insert_block(&pool, "MBS4_BLK01", "page", "pg", None, Some(1)).await;

    let moved = move_blocks_to_space_inner(
        &pool,
        DEV,
        &mat,
        vec!["mbs4_blk01".into()],
        "mbs4_space".into(),
        &[],
    )
    .await
    .unwrap();
    assert_eq!(moved, 1, "lowercase ids must normalise to uppercase match");
}

/// Empty input list rejected up-front.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_blocks_to_space_rejects_empty_list() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    seed_space(&pool, "MBS5_SPACE").await;

    let result =
        move_blocks_to_space_inner(&pool, DEV, &mat, vec![], "MBS5_SPACE".into(), &[]).await;
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "empty block_ids must be rejected, got {result:?}"
    );
}

/// Over-cap input list rejected up-front.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_blocks_to_space_rejects_oversize_list() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    seed_space(&pool, "MBS6_SPACE").await;

    let oversize: Vec<String> = (0..=agaric_store::pagination::MAX_BATCH_BLOCK_IDS)
        .map(|i| format!("MBS6_{i:026}"))
        .collect();
    let result = move_blocks_to_space_inner(
        &pool,
        DEV,
        &mat,
        oversize.into_iter().map(Into::into).collect::<Vec<_>>(),
        "MBS6_SPACE".into(),
        &[],
    )
    .await;
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "oversize block_ids must be rejected, got {result:?}"
    );
}

/// A `space_id` that is not a live `is_space = 'true'` block aborts the
/// whole batch with `Validation` and writes nothing.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_blocks_to_space_rejects_non_space_target() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // A plain page that is NOT flagged is_space.
    insert_block(&pool, "MBS7_NOTSPACE", "page", "not a space", None, None).await;
    insert_block(&pool, "MBS7_BLK", "page", "pg", None, Some(1)).await;

    let result = move_blocks_to_space_inner(
        &pool,
        DEV,
        &mat,
        vec!["MBS7_BLK".into()],
        "MBS7_NOTSPACE".into(),
        &[],
    )
    .await;
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "non-space target must be rejected, got {result:?}"
    );

    // Nothing was written by the aborted batch — the block's
    // `space_id` column stays NULL.
    let space_id: Option<String> = sqlx::query_scalar("SELECT space_id FROM blocks WHERE id = ?")
        .bind("MBS7_BLK")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(space_id, None, "aborted batch must not set space_id");
}

/// `move_blocks_to_space` atomic abort, with a positive control that
/// makes the rollback assertion non-trivial.
///
/// Honest scope note (the heart of #2049): `move_blocks_to_space_inner`
/// validates the SINGLE target `space_id` ONCE inside the IMMEDIATE tx but
/// BEFORE the per-block write loop, and resolves block liveness (`alive`) above
/// the loop too. Every block in the batch is moved to the SAME target, so there
/// is no per-item failure mode: the batch either rejects wholesale (bad target)
/// or every live block is moved. A "valid block written, then a later block
/// fails mid-loop" cannot be engineered for a uniform valid target without a
/// production change — the per-block `set_property_in_tx` `space` backstop
/// checks the same (registered) target for all blocks, the `space_id` FK is
/// satisfied for a registered target, and the only per-row CHECK
/// (`page_id_self_for_pages`) rejects the corrupting setup itself. The genuine
/// guarantee under test is: the wholesale target-validation abort happens
/// INSIDE the tx and is all-or-nothing.
///
/// A POSITIVE CONTROL first proves the same two blocks DO each gain a
/// `blocks.space_id` write + one `set_property(space)` op_log row under a VALID
/// target, so the post-abort "space_id NULL / zero new ops" assertions are
/// meaningful (they show a write that WOULD have landed did not).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_blocks_to_space_atomic_rollback_on_inner_failure() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // A valid registered space target for the control.
    seed_space(&pool, "MBS_RB_SPACE").await;
    // A plain page that is NOT flagged is_space — the abort target.
    insert_block(&pool, "MBS_RB_NOTSPACE", "page", "not a space", None, None).await;

    insert_block(&pool, "MBS_RB_A", "page", "pgA", None, Some(1)).await;
    insert_block(&pool, "MBS_RB_B", "page", "pgB", None, Some(2)).await;

    // ── POSITIVE CONTROL ──────────────────────────────────────────────
    let ctrl_pre_max: i64 = sqlx::query_scalar!(
        "SELECT COALESCE(MAX(seq), 0) FROM op_log WHERE device_id = ?",
        DEV
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    let ctrl = move_blocks_to_space_inner(
        &pool,
        DEV,
        &mat,
        vec!["MBS_RB_A".into(), "MBS_RB_B".into()],
        "MBS_RB_SPACE".into(),
        &[],
    )
    .await
    .expect("valid target must commit for the control");
    assert_eq!(ctrl, 2, "control: both blocks moved");
    for id in ["MBS_RB_A", "MBS_RB_B"] {
        let sid: Option<String> =
            sqlx::query_scalar::<_, Option<String>>("SELECT space_id FROM blocks WHERE id = ?")
                .bind(id)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(
            sid.as_deref(),
            Some("MBS_RB_SPACE"),
            "control: block {id} must carry the target space_id"
        );
    }
    let ctrl_ops: i64 = sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*) FROM op_log WHERE device_id = ? AND seq > ? AND op_type = 'set_property'",
    )
    .bind(DEV)
    .bind(ctrl_pre_max)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(ctrl_ops, 2, "control: one set_property(space) op per block");

    // Reset membership so the abort branch starts from a clean slate.
    sqlx::query("UPDATE blocks SET space_id = NULL WHERE id IN (?, ?)")
        .bind("MBS_RB_A")
        .bind("MBS_RB_B")
        .execute(&pool)
        .await
        .unwrap();

    // ── ATOMIC ABORT ──────────────────────────────────────────────────
    let pre_max: i64 = sqlx::query_scalar!(
        "SELECT COALESCE(MAX(seq), 0) FROM op_log WHERE device_id = ?",
        DEV
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    let result = move_blocks_to_space_inner(
        &pool,
        DEV,
        &mat,
        vec!["MBS_RB_A".into(), "MBS_RB_B".into()],
        "MBS_RB_NOTSPACE".into(),
        &[],
    )
    .await;
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "non-space target must abort the batch with Validation, got {result:?}"
    );

    // Atomic: no op_log rows added, no space_id writes landed.
    let post_max: i64 = sqlx::query_scalar!(
        "SELECT COALESCE(MAX(seq), 0) FROM op_log WHERE device_id = ?",
        DEV
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(pre_max, post_max, "aborted batch must add zero op_log rows");
    for id in ["MBS_RB_A", "MBS_RB_B"] {
        let sid: Option<String> =
            sqlx::query_scalar::<_, Option<String>>("SELECT space_id FROM blocks WHERE id = ?")
                .bind(id)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(
            sid, None,
            "block {id} space_id must remain NULL after the aborted batch"
        );
    }
}

// ======================================================================
// Create_blocks_batch
// ======================================================================

/// N input specs land as N blocks AND N op_log
/// rows that all share a single contiguous seq range (one tx, no
/// foreign tx interleaving). Mirrors the
/// `delete_blocks_by_ids_writes_one_op_per_root_in_one_tx` pattern.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_blocks_batch_inserts_n_blocks_in_one_tx() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let pre_max: i64 = sqlx::query_scalar!(
        "SELECT COALESCE(MAX(seq), 0) FROM op_log WHERE device_id = ?",
        DEV
    )
    .fetch_one(&pool)
    .await
    .unwrap();

    let n: usize = 5;
    let specs: Vec<agaric_lib::commands::CreateBlockSpec> = (0..n)
        .map(|i| agaric_lib::commands::CreateBlockSpec {
            block_type: "content".into(),
            content: format!("line {i}"),
            parent_id: None,
            position: None,
            parent_index: None,
            block_id: None,
            typed_properties: std::collections::HashMap::new(),
            properties: std::collections::HashMap::new(),
        })
        .collect();

    let created = agaric_lib::commands::create_blocks_batch_inner(&pool, DEV, &mat, specs)
        .await
        .unwrap();
    assert_eq!(created.len(), n, "returned vec length matches input length");

    // Block rows persisted.
    for (i, row) in created.iter().enumerate() {
        let persisted: Option<String> =
            sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
                .bind(&row.id)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(
            persisted,
            Some(format!("line {i}")),
            "block {i} content must be persisted"
        );
    }

    // Op_log rows: exactly N create_block ops, all in one contiguous
    // seq range from `pre_max + 1` to `pre_max + n`.
    let post_max: i64 = sqlx::query_scalar!(
        "SELECT COALESCE(MAX(seq), 0) FROM op_log WHERE device_id = ?",
        DEV
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        post_max - pre_max,
        i64::try_from(n).expect("count fits in i64"),
        "exactly N seq slots consumed under one IMMEDIATE tx; \
         pre={pre_max} post={post_max}"
    );

    let create_count: i64 = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM op_log \
         WHERE device_id = ? AND op_type = 'create_block' AND seq > ?",
        DEV,
        pre_max,
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        create_count,
        i64::try_from(n).expect("count fits in i64"),
        "exactly N create_block op_log rows under this batch"
    );
}

/// The `#[tauri::command]` wrapper runs `create_blocks_batch_inner`
/// under `capture_op_refs`; the refs it harvests are one per spec, in append
/// order, each naming that spec's `create_block` op, and `undo_ops` over them
/// reverts the whole batch.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_blocks_batch_op_refs_undo_the_whole_batch_5140() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let n: usize = 3;
    let specs: Vec<CreateBlockSpec> = (0..n)
        .map(|i| CreateBlockSpec {
            block_type: "content".into(),
            content: format!("line {i}"),
            parent_id: None,
            position: None,
            parent_index: None,
            block_id: None,
            typed_properties: std::collections::HashMap::new(),
            properties: std::collections::HashMap::new(),
        })
        .collect();

    let resp = capture_op_refs(async {
        create_blocks_batch_inner(&pool, DEV, &mat, specs)
            .await
            .map(|blocks| CreatedBlocks { blocks })
    })
    .await
    .unwrap();
    let blocks = &resp.inner.blocks;
    assert_eq!(blocks.len(), n, "one row per spec");
    assert_eq!(resp.op_refs.len(), n, "one op ref per spec");

    for (i, r) in resp.op_refs.iter().enumerate() {
        let (op_type, block_id): (String, Option<String>) =
            sqlx::query_as("SELECT op_type, block_id FROM op_log WHERE device_id = ? AND seq = ?")
                .bind(&r.device_id)
                .bind(r.seq)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(op_type, "create_block", "ref {i} names a create_block op");
        assert_eq!(
            block_id.as_deref(),
            Some(blocks[i].id.as_str()),
            "ref {i} names the block returned at index {i} (append order)"
        );
    }

    let results = undo_ops_inner(&pool, DEV, &mat, resp.op_refs.clone())
        .await
        .unwrap();
    settle(&mat).await;
    assert_eq!(results.len(), n, "one reverse op per ref");

    for (i, b) in blocks.iter().enumerate() {
        let deleted_at: Option<i64> =
            sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = ?")
                .bind(b.id.as_str())
                .fetch_one(&pool)
                .await
                .unwrap();
        assert!(
            deleted_at.is_some(),
            "block {i} must be soft-deleted after undoing its create"
        );
    }
}

/// An invalid `block_type` mid-batch must roll the
/// whole transaction back. After the call returns Err, neither the
/// blocks table nor the op_log carries any rows from the attempted
/// batch.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_blocks_batch_atomic_rollback() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let pre_block_count: i64 =
        sqlx::query_scalar!("SELECT COUNT(*) FROM blocks WHERE deleted_at IS NULL")
            .fetch_one(&pool)
            .await
            .unwrap();
    let pre_op_count: i64 =
        sqlx::query_scalar!("SELECT COUNT(*) FROM op_log WHERE device_id = ?", DEV)
            .fetch_one(&pool)
            .await
            .unwrap();

    // Spec 0 is valid, spec 1 has an unknown block_type, spec 2 is
    // valid but should never run because spec 1 aborts the tx via `?`.
    let specs = vec![
        agaric_lib::commands::CreateBlockSpec {
            block_type: "content".into(),
            content: "valid first".into(),
            parent_id: None,
            position: None,
            parent_index: None,
            block_id: None,
            typed_properties: std::collections::HashMap::new(),
            properties: std::collections::HashMap::new(),
        },
        agaric_lib::commands::CreateBlockSpec {
            block_type: "not_a_real_type".into(),
            content: "this errors".into(),
            parent_id: None,
            position: None,
            parent_index: None,
            block_id: None,
            typed_properties: std::collections::HashMap::new(),
            properties: std::collections::HashMap::new(),
        },
        agaric_lib::commands::CreateBlockSpec {
            block_type: "content".into(),
            content: "valid third".into(),
            parent_id: None,
            position: None,
            parent_index: None,
            block_id: None,
            typed_properties: std::collections::HashMap::new(),
            properties: std::collections::HashMap::new(),
        },
    ];

    let result = agaric_lib::commands::create_blocks_batch_inner(&pool, DEV, &mat, specs).await;
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "invalid block_type must reject with Validation, got {result:?}"
    );

    let post_block_count: i64 =
        sqlx::query_scalar!("SELECT COUNT(*) FROM blocks WHERE deleted_at IS NULL")
            .fetch_one(&pool)
            .await
            .unwrap();
    let post_op_count: i64 =
        sqlx::query_scalar!("SELECT COUNT(*) FROM op_log WHERE device_id = ?", DEV)
            .fetch_one(&pool)
            .await
            .unwrap();

    assert_eq!(
        pre_block_count, post_block_count,
        "atomic rollback: zero new rows in `blocks` (the valid first spec must NOT survive)"
    );
    assert_eq!(
        pre_op_count, post_op_count,
        "atomic rollback: zero new rows in `op_log` (no partial create_block ops persisted)"
    );
}

/// Empty input rejects with Validation; oversize
/// input rejects with Validation. Mirror of
/// `delete_blocks_by_ids_rejects_empty_list` /
/// `…_rejects_oversize_list`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_blocks_batch_rejects_empty_oversize() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let empty = agaric_lib::commands::create_blocks_batch_inner(&pool, DEV, &mat, vec![]).await;
    assert!(
        matches!(empty, Err(AppError::Validation { .. })),
        "empty list must reject with Validation, got {empty:?}"
    );

    let oversize: Vec<agaric_lib::commands::CreateBlockSpec> = (0
        ..=agaric_store::pagination::MAX_BATCH_BLOCK_IDS)
        .map(|i| agaric_lib::commands::CreateBlockSpec {
            block_type: "content".into(),
            content: format!("c{i}"),
            parent_id: None,
            position: None,
            parent_index: None,
            block_id: None,
            typed_properties: std::collections::HashMap::new(),
            properties: std::collections::HashMap::new(),
        })
        .collect();
    let result = agaric_lib::commands::create_blocks_batch_inner(&pool, DEV, &mat, oversize).await;
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "oversize list must reject with Validation, got {result:?}"
    );
}

/// Each spec carries `properties`. After commit,
/// every spec's block exists AND its properties land in either
/// `block_properties` (non-reserved keys) or the corresponding column
/// on `blocks` (reserved keys: `todo_state` / `priority` / `due_date`
/// / `scheduled_date`). Mirrors `import_markdown_inner`'s
/// per-block + per-property loop.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_blocks_batch_with_properties() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let mut props_a: std::collections::HashMap<String, String> = std::collections::HashMap::new();
    // Reserved → blocks column. Property def for `priority` only
    // accepts `1` / `2` / `3` (see `agaric_lib::commands::properties` defaults),
    // so we use `1` here rather than the alphabetic `A` from earlier
    // schemas.
    props_a.insert("priority".into(), "1".into());
    props_a.insert("project".into(), "agaric".into()); // non-reserved → block_properties

    let mut props_b: std::collections::HashMap<String, String> = std::collections::HashMap::new();
    props_b.insert("todo_state".into(), "TODO".into()); // reserved → blocks column

    let specs = vec![
        agaric_lib::commands::CreateBlockSpec {
            block_type: "content".into(),
            content: "with reserved + non-reserved props".into(),
            parent_id: None,
            position: None,
            parent_index: None,
            block_id: None,
            typed_properties: std::collections::HashMap::new(),
            properties: props_a,
        },
        agaric_lib::commands::CreateBlockSpec {
            block_type: "content".into(),
            content: "todo block".into(),
            parent_id: None,
            position: None,
            parent_index: None,
            block_id: None,
            typed_properties: std::collections::HashMap::new(),
            properties: props_b,
        },
    ];

    let created = agaric_lib::commands::create_blocks_batch_inner(&pool, DEV, &mat, specs)
        .await
        .unwrap();
    assert_eq!(created.len(), 2);

    let id_a = &created[0].id;
    let id_b = &created[1].id;

    // Reserved key on block A: `priority` lives on the blocks row.
    let prio_a: Option<String> = sqlx::query_scalar("SELECT priority FROM blocks WHERE id = ?")
        .bind(id_a)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        prio_a,
        Some("1".into()),
        "priority must land on blocks.priority via reserved-key dispatch"
    );

    // Non-reserved on block A: `project` lives on block_properties.
    let project_a: Option<String> = sqlx::query_scalar(
        "SELECT value_text FROM block_properties WHERE block_id = ? AND key = 'project'",
    )
    .bind(id_a)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        project_a,
        Some("agaric".into()),
        "non-reserved key must land in block_properties.value_text"
    );

    // Reserved on block B: `todo_state` lives on blocks row.
    let todo_b: Option<String> = sqlx::query_scalar("SELECT todo_state FROM blocks WHERE id = ?")
        .bind(id_b)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        todo_b,
        Some("TODO".into()),
        "todo_state must land on blocks.todo_state via reserved-key dispatch"
    );

    // Op_log: 2 create_block + 3 set_property (priority, project for A
    // + todo_state for B). All under one device. Verify the count
    // matches the property + block ops we sent.
    let create_count: i64 = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM op_log \
         WHERE device_id = ? AND op_type = 'create_block' \
           AND (block_id = ? OR block_id = ?)",
        DEV,
        id_a,
        id_b,
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(create_count, 2, "exactly 2 create_block ops");

    let set_prop_count: i64 = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM op_log \
         WHERE device_id = ? AND op_type = 'set_property' \
           AND (block_id = ? OR block_id = ?)",
        DEV,
        id_a,
        id_b,
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        set_prop_count, 3,
        "exactly 3 set_property ops (priority + project for A, todo_state for B)"
    );
}

/// A `due_date` property in a batch spec must be stored/validated
/// as a date on `blocks.due_date`, not rejected. Before the fix the caller
/// passed the value as `value_text`, which `validate_property_value` step 3
/// rejects ("requires value_date"), aborting the whole all-or-nothing tx.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_blocks_batch_with_due_date_stores_as_date() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let mut props: std::collections::HashMap<String, String> = std::collections::HashMap::new();
    props.insert("due_date".into(), "2026-01-01".into());
    props.insert("scheduled_date".into(), "2026-02-02".into());

    let specs = vec![agaric_lib::commands::CreateBlockSpec {
        block_type: "content".into(),
        content: "dated task".into(),
        parent_id: None,
        position: None,
        parent_index: None,
        block_id: None,
        typed_properties: std::collections::HashMap::new(),
        properties: props,
    }];

    let created = agaric_lib::commands::create_blocks_batch_inner(&pool, DEV, &mat, specs)
        .await
        .expect("batch with a due_date must NOT abort the whole import (#623)");
    assert_eq!(created.len(), 1);
    let id = &created[0].id;

    // The dates must land on the native blocks columns (date shape), not in
    // block_properties as text.
    let (due, scheduled): (Option<String>, Option<String>) =
        sqlx::query_as("SELECT due_date, scheduled_date FROM blocks WHERE id = ?")
            .bind(id)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        due,
        Some("2026-01-01".into()),
        "due_date must materialize to blocks.due_date as a date"
    );
    assert_eq!(
        scheduled,
        Some("2026-02-02".into()),
        "scheduled_date must materialize to blocks.scheduled_date as a date"
    );

    // And NOT be mis-stored as a block_properties text row.
    let prop_rows: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM block_properties WHERE block_id = ? AND key IN ('due_date', 'scheduled_date')",
    )
    .bind(id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        prop_rows, 0,
        "reserved date keys are column-backed, never block_properties rows"
    );
}

/// A template insert as `/template` sends it: one batch whose nested
/// specs name their parent by its index in the batch, with a typed property
/// of every kind beside the text ones.
fn template_spec(
    content: &str,
    parent_id: Option<&str>,
    parent_index: Option<u32>,
) -> agaric_lib::commands::CreateBlockSpec {
    agaric_lib::commands::CreateBlockSpec {
        block_type: "content".into(),
        content: content.into(),
        parent_id: parent_id.map(BlockId::from),
        parent_index,
        block_id: None,
        position: None,
        properties: std::collections::HashMap::new(),
        typed_properties: std::collections::HashMap::new(),
    }
}

/// `(parent_id, position, todo_state, priority, due_date, scheduled_date)`.
type BlockColumns = (
    Option<String>,
    Option<i64>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
);

/// `(key, value_text, value_num, value_date, value_ref, value_bool)`.
type PropertyColumns = (
    String,
    Option<String>,
    Option<f64>,
    Option<String>,
    Option<String>,
    Option<i64>,
);

async fn block_and_op_counts(pool: &SqlitePool) -> (i64, i64) {
    let blocks: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM blocks")
        .fetch_one(pool)
        .await
        .unwrap();
    let ops: i64 = sqlx::query_scalar!("SELECT COUNT(*) FROM op_log")
        .fetch_one(pool)
        .await
        .unwrap();
    (blocks, ops)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_blocks_batch_lands_a_nested_template_with_typed_properties_6530() {
    use agaric_lib::commands::SetPropertyArgs;
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    // In a space that declares `kickoff` a date and `related` a ref: with no
    // definition each is text.
    let page = super::page_cmd_tests::dup_page(&pool, &mat, "Monday")
        .await
        .into_string();
    for (key, value_type) in [("kickoff", "date"), ("related", "ref")] {
        let (key, value_type) = (key.into(), value_type.into());
        create_property_def_inner(&pool, DEV, &mat, TEST_SPACE_ID, key, value_type, None)
            .await
            .unwrap();
    }

    let mut todo = template_spec("Prepare slides", Some(&page), None);
    for (key, value) in [
        ("todo_state", "TODO"),
        ("priority", "1"),
        ("due_date", "2026-12-01"),
        ("owner", "alice"),
    ] {
        todo.properties.insert(key.into(), value.into());
    }
    for (key, value) in [
        (
            "effort",
            SetPropertyArgs {
                value_num: Some(3.0),
                ..Default::default()
            },
        ),
        (
            "reviewed",
            SetPropertyArgs {
                value_bool: Some(true),
                ..Default::default()
            },
        ),
        (
            "kickoff",
            SetPropertyArgs {
                value_date: Some("2026-11-01".into()),
                ..Default::default()
            },
        ),
        (
            "related",
            SetPropertyArgs {
                value_ref: Some(page.clone()),
                ..Default::default()
            },
        ),
    ] {
        todo.typed_properties.insert(key.into(), value);
    }
    let mut child = template_spec("Book the room", None, Some(0));
    child
        .properties
        .insert("scheduled_date".into(), "2026-11-30".into());
    let specs = vec![
        todo,
        child,
        template_spec("Nested deeper", None, Some(1)),
        template_spec("Second top", Some(&page), None),
    ];

    let (_, ops_before) = block_and_op_counts(&pool).await;
    let created = agaric_lib::commands::create_blocks_batch_inner(&pool, DEV, &mat, specs)
        .await
        .unwrap();
    let ids: Vec<String> = created.iter().map(|b| b.id.as_str().to_owned()).collect();
    assert_eq!(ids.len(), 4, "one block per spec");

    let mut rows = Vec::new();
    for id in &ids {
        let row: BlockColumns = sqlx::query_as(
            "SELECT parent_id, position, todo_state, priority, due_date, scheduled_date \
                 FROM blocks WHERE id = ?",
        )
        .bind(id)
        .fetch_one(&pool)
        .await
        .unwrap();
        rows.push(row);
    }
    let parents: Vec<Option<String>> = rows.iter().map(|r| r.0.clone()).collect();
    assert_eq!(
        parents,
        vec![
            Some(page.clone()),
            Some(ids[0].clone()),
            Some(ids[1].clone()),
            Some(page.clone())
        ],
        "each nested spec lands under the block its parent_index names"
    );
    assert_eq!(
        (rows[0].1, rows[3].1),
        (Some(1), Some(2)),
        "the top-level specs keep their order under the page"
    );
    assert_eq!(
        (
            rows[0].2.as_deref(),
            rows[0].3.as_deref(),
            rows[0].4.as_deref()
        ),
        (Some("TODO"), Some("1"), Some("2026-12-01")),
        "task state, priority and due date land on the block's columns"
    );
    assert_eq!(
        rows[1].5.as_deref(),
        Some("2026-11-30"),
        "the child keeps its scheduled date"
    );

    let props: Vec<PropertyColumns> = sqlx::query_as(
        "SELECT key, value_text, value_num, value_date, value_ref, value_bool \
             FROM block_properties WHERE block_id = ? \
               AND key IN ('owner', 'effort', 'reviewed', 'kickoff', 'related') ORDER BY key",
    )
    .bind(&ids[0])
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        props,
        vec![
            ("effort".into(), None, Some(3.0), None, None, None),
            (
                "kickoff".into(),
                None,
                None,
                Some("2026-11-01".into()),
                None,
                None
            ),
            ("owner".into(), Some("alice".into()), None, None, None, None),
            ("related".into(), None, None, None, Some(page.clone()), None),
            ("reviewed".into(), None, None, None, None, Some(1)),
        ],
        "every property lands in the column of its type"
    );

    let (_, ops_after) = block_and_op_counts(&pool).await;
    assert_eq!(
        ops_after - ops_before,
        4 + 9,
        "four create_block ops and nine set_property ops, nothing else"
    );
}

/// The whole template is one transaction: a property the last spec
/// cannot hold refuses the batch, and nothing before it lands.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_blocks_batch_failing_last_spec_lands_nothing_6530() {
    use agaric_lib::commands::SetPropertyArgs;
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let page = create_block_inner(&pool, DEV, &mat, "page".into(), "Monday".into(), None, None)
        .await
        .unwrap()
        .id
        .into_string();
    let mut last = template_spec("Deeper", None, Some(1));
    last.typed_properties.insert(
        "kickoff".into(),
        SetPropertyArgs {
            value_date: Some("not-a-date".into()),
            ..Default::default()
        },
    );
    let specs = vec![
        template_spec("Top", Some(&page), None),
        template_spec("Child", None, Some(0)),
        last,
    ];

    let before = block_and_op_counts(&pool).await;
    let result = agaric_lib::commands::create_blocks_batch_inner(&pool, DEV, &mat, specs).await;
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "an invalid date on the last spec refuses the batch, got {result:?}"
    );
    assert_eq!(
        block_and_op_counts(&pool).await,
        before,
        "no block and no op of the batch survives"
    );
}

/// A `parent_index` must name an earlier spec, and never beside a
/// `parent_id`; either mistake is refused before the first write.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_blocks_batch_refuses_a_bad_parent_index_before_writing_6530() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let page = create_block_inner(&pool, DEV, &mat, "page".into(), "Monday".into(), None, None)
        .await
        .unwrap()
        .id
        .into_string();
    let before = block_and_op_counts(&pool).await;

    for (label, specs) in [
        (
            "a parent_index naming the spec itself",
            vec![
                template_spec("Top", Some(&page), None),
                template_spec("Self", None, Some(1)),
            ],
        ),
        (
            "a parent_index naming a later spec",
            vec![
                template_spec("Early", None, Some(1)),
                template_spec("Late", Some(&page), None),
            ],
        ),
        (
            "a parent_index beside a parent_id",
            vec![
                template_spec("Top", Some(&page), None),
                template_spec("Both", Some(&page), Some(0)),
            ],
        ),
    ] {
        let result = agaric_lib::commands::create_blocks_batch_inner(&pool, DEV, &mat, specs).await;
        assert!(
            matches!(result, Err(AppError::Validation { .. })),
            "{label} is refused, got {result:?}"
        );
        assert_eq!(
            block_and_op_counts(&pool).await,
            before,
            "{label} writes nothing"
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn edit_block_cross_space_content_rejected() {
    // Editing a block to reference a block in a different
    // space is rejected.
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    ensure_test_space(&pool).await;
    ensure_test_space_b(&pool).await;

    let src = create_block_inner(&pool, DEV, &mat, "content".into(), "src".into(), None, None)
        .await
        .unwrap();
    let target = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "target".into(),
        None,
        None,
    )
    .await
    .unwrap();
    assign_to_space(&pool, src.id.as_str(), TEST_SPACE_ID).await;
    assign_to_space(&pool, target.id.as_str(), TEST_SPACE_B_ID).await;

    let result = edit_block_inner(
        &pool,
        DEV,
        &mat,
        src.id.clone(),
        format!("see [[{}]]", target.id),
    )
    .await;
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "cross-space content edit must be rejected, got {result:?}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_block_cross_space_content_rejected() {
    // Creating a block (under a page in space A) whose content
    // references a block in space B is rejected.
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    ensure_test_space(&pool).await;
    ensure_test_space_b(&pool).await;

    let page_a = create_block_inner(&pool, DEV, &mat, "page".into(), "Page A".into(), None, None)
        .await
        .unwrap();
    assign_to_space(&pool, page_a.id.as_str(), TEST_SPACE_ID).await;
    let target = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "target".into(),
        None,
        None,
    )
    .await
    .unwrap();
    assign_to_space(&pool, target.id.as_str(), TEST_SPACE_B_ID).await;

    // A child under page_a (resolves to space A) referencing the space-B target.
    let result = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        format!("see [[{}]]", target.id),
        Some(page_a.id.clone()),
        None,
    )
    .await;
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "cross-space content on create must be rejected, got {result:?}"
    );
}

/// #5272 fixture: `page` and `target` start in space A, `block` under `page`
/// links `target` while both are in A, then the real "Move to space" path
/// moves `target` to space B, so the stored link is now cross-space. Returns
/// `(page, target, block)`.
async fn seed_link_made_cross_space_5272(
    pool: &SqlitePool,
    mat: &Materializer,
) -> (BlockRow, BlockRow, BlockRow) {
    seed_space(pool, "X5272_SPACE_A").await;
    seed_space(pool, "X5272_SPACE_B").await;
    let page = create_block_inner(pool, DEV, mat, "page".into(), "Home".into(), None, None)
        .await
        .unwrap();
    let target = create_block_inner(pool, DEV, mat, "page".into(), "Target".into(), None, None)
        .await
        .unwrap();
    move_blocks_to_space_inner(
        pool,
        DEV,
        mat,
        vec![page.id.clone(), target.id.clone()],
        "X5272_SPACE_A".into(),
        &[],
    )
    .await
    .unwrap();
    settle(mat).await;
    let block = create_block_inner(
        pool,
        DEV,
        mat,
        "content".into(),
        format!("see [[{}]]", target.id),
        Some(page.id.clone()),
        None,
    )
    .await
    .expect("a same-space link is accepted");
    move_blocks_to_space_inner(
        pool,
        DEV,
        mat,
        vec![target.id.clone()],
        "X5272_SPACE_B".into(),
        &[],
    )
    .await
    .unwrap();
    settle(mat).await;
    (page, target, block)
}

/// After "Move to space" a block holding a link whose target moved
/// renders a broken chip and must stay editable: only a token the page did
/// not already hold is a new cross-space reference.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn edit_block_keeps_link_made_cross_space_by_move_5272() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let (_page, target, block) = seed_link_made_cross_space_5272(&pool, &mat).await;

    let kept = format!("see [[{}]]", target.id);
    edit_block_inner(&pool, DEV, &mat, block.id.clone(), kept)
        .await
        .expect("an edit that keeps the stored link must save");
    let appended = format!("see [[{}]] tomorrow", target.id);
    edit_block_inner(&pool, DEV, &mat, block.id.clone(), appended.clone())
        .await
        .expect("an edit that adds text around the stored link must save");
    let stored = get_block_inner(&pool, block.id.clone()).await.unwrap();
    assert_eq!(
        stored.content.as_deref(),
        Some(appended.as_str()),
        "the accepted edit must persist"
    );

    // A second space-B page the page never linked is still a new
    // cross-space reference, even next to the tolerated one.
    let other = create_block_inner(&pool, DEV, &mat, "page".into(), "Other".into(), None, None)
        .await
        .unwrap();
    move_blocks_to_space_inner(
        &pool,
        DEV,
        &mat,
        vec![other.id.clone()],
        "X5272_SPACE_B".into(),
        &[],
    )
    .await
    .unwrap();
    settle(&mat).await;
    let result = edit_block_inner(
        &pool,
        DEV,
        &mat,
        block.id.clone(),
        format!("see [[{}]] and [[{}]]", target.id, other.id),
    )
    .await;
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "a link the page never held must still be refused, got {result:?}"
    );
    let stored = get_block_inner(&pool, block.id.clone()).await.unwrap();
    assert_eq!(
        stored.content.as_deref(),
        Some(appended.as_str()),
        "the refused edit must not persist"
    );
}

/// The create-side rule the recurrence sibling and the page-source
/// save rely on: a new block may carry a cross-space token a live block of
/// its page already holds. The scope is the page: another page in the same
/// space that never held the token still refuses it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_block_accepts_cross_space_link_its_page_already_holds_5272() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let (page, target, _block) = seed_link_made_cross_space_5272(&pool, &mat).await;

    let content = format!("also [[{}]]", target.id);
    let created = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        content.clone(),
        Some(page.id.clone()),
        None,
    )
    .await
    .expect("a create carrying a link its page already holds must save");
    let stored = get_block_inner(&pool, created.id.clone()).await.unwrap();
    assert_eq!(
        stored.content.as_deref(),
        Some(content.as_str()),
        "the accepted create must persist"
    );

    let other_page = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Elsewhere".into(),
        None,
        None,
    )
    .await
    .unwrap();
    move_blocks_to_space_inner(
        &pool,
        DEV,
        &mat,
        vec![other_page.id.clone()],
        "X5272_SPACE_A".into(),
        &[],
    )
    .await
    .unwrap();
    settle(&mat).await;
    let result = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        content,
        Some(other_page.id.clone()),
        None,
    )
    .await;
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "a page that never held the link must still refuse it, got {result:?}"
    );
}

// ======================================================================
// Bytes-over-IPC attachment add/read
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn add_attachment_with_bytes_writes_persists_and_reads_back() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let app_data_dir = _dir.path();

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "hello".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();

    let bytes: Vec<u8> = vec![1, 2, 3, 4, 5, 6, 7, 8];
    let att = add_attachment_with_bytes_inner(
        &pool,
        DEV,
        &mat,
        app_data_dir,
        block.id.clone(),
        "photo.png".into(),
        "image/png".into(),
        bytes.clone(),
    )
    .await
    .unwrap();

    assert_eq!(att.block_id, block.id);
    assert_eq!(att.size_bytes, 8);
    assert!(
        att.fs_path.starts_with("attachments/"),
        "backend-generated path must live under attachments/, got {}",
        att.fs_path
    );

    // Bytes were written to disk at the generated path.
    let on_disk = std::fs::read(app_data_dir.join(&att.fs_path)).unwrap();
    assert_eq!(on_disk, bytes, "file on disk must match the uploaded bytes");

    // read_attachment returns the same bytes.
    let read_back = read_attachment_inner(&pool, app_data_dir, att.id.clone())
        .await
        .unwrap();
    assert_eq!(
        read_back, bytes,
        "read_attachment must return the uploaded bytes"
    );

    // The `read_attachment` command wraps those bytes in a
    // `tauri::ipc::Response`, which MUST resolve to a raw octet-stream body
    // (`InvokeResponseBody::Raw`) — not a JSON `number[]`. That raw body is
    // what makes `invoke` resolve an ArrayBuffer on the frontend with zero
    // JSON encoding. Assert the body variant + byte-identity directly (the
    // command wrapper itself only adds `Response::new(...)` over `read_back`).
    use tauri::ipc::{InvokeResponseBody, IpcResponse, Response};
    let response = Response::new(read_back.clone());
    match IpcResponse::body(response).expect("Response body must resolve") {
        InvokeResponseBody::Raw(raw) => assert_eq!(
            raw, bytes,
            "#2654: read_attachment must ship raw bytes, byte-identical to the upload"
        ),
        InvokeResponseBody::Json(json) => panic!(
            "#2654: read_attachment must ship a Raw body, not JSON number[]; got Json({json})"
        ),
    }

    mat.shutdown();
}

/// The bytes path hashes the in-memory buffer instead of re-reading
/// the file from disk. The stored `content_hash` must be byte-identical to
/// BOTH `blake3::hash(&bytes).to_hex()` (the precomputed hash) AND the hash
/// the disk-read helper (`read_attachment_file`) produces for the same
/// bytes — proving the perf shortcut did not change the persisted value or
/// the content-addressed dedup key.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn add_attachment_with_bytes_stores_in_memory_hash_matching_disk_2192() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let app_data_dir = _dir.path();

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "hashme".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();

    let bytes: Vec<u8> = b"hash these exact bytes in memory and off disk".to_vec();
    let att = add_attachment_with_bytes_inner(
        &pool,
        DEV,
        &mat,
        app_data_dir,
        block.id.clone(),
        "h.bin".into(),
        "application/zip".into(),
        bytes.clone(),
    )
    .await
    .unwrap();

    let in_memory_hash = blake3::hash(&bytes).to_hex().to_string();
    assert_eq!(
        att.content_hash.as_deref(),
        Some(in_memory_hash.as_str()),
        "#2192: stored content_hash must equal blake3(bytes).to_hex()"
    );

    // The disk-read helper hashes the same bytes it reads back; that hash must
    // match too (the two paths must be byte-identical).
    let (_disk_bytes, disk_hash) =
        agaric_sync::sync_files::read_attachment_file(app_data_dir, &att.fs_path).unwrap();
    assert_eq!(
        att.content_hash.as_deref(),
        Some(disk_hash.as_str()),
        "#2192: in-memory hash must equal the disk-read hash for the same bytes"
    );

    mat.shutdown();
}

/// Pasting the SAME bytes twice must content-address-dedup to exactly
/// one `attachment_blobs` row (the in-memory hash is the dedup key, so the
/// second paste's hash matches the first and reuses its blob).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn add_attachment_with_bytes_identical_paste_dedups_to_one_blob_2192() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let app_data_dir = _dir.path();

    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "paste".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();

    let bytes: Vec<u8> = b"clipboard bytes pasted twice".to_vec();

    let first = add_attachment_with_bytes_inner(
        &pool,
        DEV,
        &mat,
        app_data_dir,
        block.id.clone(),
        "p1.bin".into(),
        "application/zip".into(),
        bytes.clone(),
    )
    .await
    .expect("first paste succeeds");
    let second = add_attachment_with_bytes_inner(
        &pool,
        DEV,
        &mat,
        app_data_dir,
        block.id.clone(),
        "p2.bin".into(),
        "application/zip".into(),
        bytes.clone(),
    )
    .await
    .expect("second identical paste succeeds (dedup)");

    // Two attachment rows, same content hash, same canonical blob path.
    assert_ne!(first.id, second.id);
    assert_eq!(
        first.content_hash, second.content_hash,
        "identical bytes must hash identically"
    );
    assert_eq!(
        first.fs_path, second.fs_path,
        "second paste must be repointed at the first paste's blob file"
    );

    // Exactly one blob row for the two identical pastes.
    let blobs: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM attachment_blobs")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        blobs, 1,
        "#2192: identical pastes must dedup to one blob row"
    );

    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn add_attachment_with_bytes_rejects_disallowed_mime_without_writing() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let app_data_dir = _dir.path();
    let block = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "x".into(),
        None,
        Some(1),
    )
    .await
    .unwrap();

    let result = add_attachment_with_bytes_inner(
        &pool,
        DEV,
        &mat,
        app_data_dir,
        block.id.clone(),
        "evil.exe".into(),
        "application/x-msdownload".into(),
        vec![0u8; 16],
    )
    .await;
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "disallowed MIME must be rejected, got {result:?}"
    );
    assert!(
        !attachments_dir_has_files(app_data_dir),
        "a rejected (bad-MIME) upload must not write any file"
    );
    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn add_attachment_with_bytes_cleans_up_when_block_missing() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let app_data_dir = _dir.path();

    // No such block → the live bytes command returns NotFound *after* writing,
    // so it must unlink the rejected upload.
    let result = add_attachment_with_bytes_inner(
        &pool,
        DEV,
        &mat,
        app_data_dir,
        "01HZ0000000000000000NOBLK1".into(),
        "photo.png".into(),
        "image/png".into(),
        vec![9u8; 32],
    )
    .await;
    assert!(
        matches!(result, Err(AppError::NotFound(_))),
        "missing block must be NotFound, got {result:?}"
    );
    assert!(
        !attachments_dir_has_files(app_data_dir),
        "bytes written before a rejected add must be cleaned up"
    );
    mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn read_attachment_missing_id_is_not_found() {
    let (pool, _dir) = test_pool().await;
    let app_data_dir = _dir.path();
    let result =
        read_attachment_inner(&pool, app_data_dir, "01HZ0000000000000000NOATT1".into()).await;
    assert!(
        matches!(result, Err(AppError::NotFound(_))),
        "unknown attachment id must be NotFound, got {result:?}"
    );
}

/// What the ZIP export asks and answers about one attachment on disk, one
/// whose file is gone (as before a sync has brought it) and one with no row.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn check_attachment_file_and_the_export_tell_files_apart_8341() {
    use agaric_core::ulid::AttachmentId;
    use agaric_lib::commands::attachments::check_attachment_file_inner;
    use agaric_lib::commands::export_zip::{ExportedAttachment, attachment_files};

    let (pool, dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let block = create_block_inner(&pool, DEV, &mat, "content".into(), "b".into(), None, None)
        .await
        .unwrap();
    let mut ids = Vec::new();
    for (name, bytes) in [("a.png", vec![1u8; 32]), ("b.png", vec![2u8; 32])] {
        let row = add_attachment_with_bytes_inner(
            &pool,
            DEV,
            &mat,
            dir.path(),
            block.id.clone(),
            name.into(),
            "image/png".into(),
            bytes,
        )
        .await
        .unwrap();
        ids.push((row.id, dir.path().join(row.fs_path)));
    }
    let [(here, here_path), (gone, gone_path)] = ids.try_into().unwrap();
    std::fs::remove_file(&gone_path).unwrap();

    check_attachment_file_inner(&pool, dir.path(), here.clone())
        .await
        .unwrap();
    let missing_file = check_attachment_file_inner(&pool, dir.path(), gone.clone()).await;
    assert!(
        matches!(missing_file, Err(AppError::Io(_))),
        "{missing_file:?}"
    );

    let exported = |id: &AttachmentId, path: &str| ExportedAttachment {
        attachment_id: id.clone(),
        path: path.to_owned(),
    };
    // In the order asked for, not the table's.
    assert_eq!(
        attachment_files(
            &pool,
            dir.path(),
            vec![exported(&gone, "assets/b"), exported(&here, "assets/a")]
        )
        .await
        .unwrap(),
        [
            ("assets/b".to_owned(), gone_path),
            ("assets/a".to_owned(), here_path),
        ]
    );
    let no_row = attachment_files(
        &pool,
        dir.path(),
        vec![exported(&"01HZ0000000000000000NOATT1".into(), "assets/x")],
    )
    .await;
    assert!(matches!(no_row, Err(AppError::NotFound(_))), "{no_row:?}");
    mat.shutdown();
}

/// True iff `<app_data_dir>/attachments` exists and contains at least one entry.
fn attachments_dir_has_files(app_data_dir: &std::path::Path) -> bool {
    let dir = app_data_dir.join("attachments");
    std::fs::read_dir(&dir).is_ok_and(|mut entries| entries.next().is_some())
}

// ======================================================================
// move_blocks_batch
// ======================================================================

/// Snapshot the canonical layout `(id, parent_id, position)` for every block,
/// ordered by id — used to assert two move strategies converge on the SAME
/// blocks table.
async fn snapshot_layout(pool: &SqlitePool) -> Vec<(String, Option<String>, Option<i64>)> {
    sqlx::query_as::<_, (String, Option<String>, Option<i64>)>(
        "SELECT id, parent_id, position FROM blocks ORDER BY id",
    )
    .fetch_all(pool)
    .await
    .unwrap()
}

/// Ordered `move_block` op targets from the op_log (by per-device seq).
async fn move_ops_in_order(pool: &SqlitePool) -> Vec<String> {
    sqlx::query_scalar::<_, String>(
        "SELECT block_id FROM op_log \
         WHERE op_type = 'move_block' AND device_id = ? AND block_id IS NOT NULL \
         ORDER BY seq",
    )
    .bind(DEV)
    .fetch_all(pool)
    .await
    .unwrap()
}

/// Seed a fixture: page P with roots A,B,C,D (positions 1..4) and an empty
/// destination page Q. Shared by the equivalence test's two pools so their
/// starting layouts (and ids) are byte-for-byte identical.
async fn seed_batch_fixture(pool: &SqlitePool) {
    insert_block(pool, "P", "page", "page", None, Some(1)).await;
    insert_block(pool, "Q", "page", "dest", None, Some(2)).await;
    insert_block(pool, "A", "content", "A", Some("P"), Some(1)).await;
    insert_block(pool, "B", "content", "B", Some("P"), Some(2)).await;
    insert_block(pool, "C", "content", "C", Some("P"), Some(3)).await;
    insert_block(pool, "D", "content", "D", Some("P"), Some(4)).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_blocks_batch_reparents_k_blocks_positions_and_ops_in_order() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    seed_batch_fixture(&pool).await;

    // Move A, B, C under Q starting at slot 0 → consecutive slots 0,1,2.
    let resp = move_blocks_batch_inner(
        &pool,
        DEV,
        &mat,
        vec!["A".into(), "B".into(), "C".into()],
        Some("Q".into()),
        0,
    )
    .await
    .unwrap();

    // One MoveResponse per moved root, in input order.
    assert_eq!(resp.len(), 3);
    assert_eq!(resp[0].block_id, "A");
    assert_eq!(resp[1].block_id, "B");
    assert_eq!(resp[2].block_id, "C");
    for r in &resp {
        assert_eq!(r.new_parent_id, Some("Q".into()));
    }

    // All three now parented under Q at consecutive provisional ranks 1,2,3.
    for (id, want_pos) in [("A", 1), ("B", 2), ("C", 3)] {
        let row = sqlx::query!("SELECT parent_id, position FROM blocks WHERE id = ?", id)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(row.parent_id, Some("Q".into()), "{id} should be under Q");
        assert_eq!(row.position, Some(want_pos), "{id} provisional rank");
    }
    // D untouched under P.
    let d = sqlx::query!("SELECT parent_id FROM blocks WHERE id = 'D'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(d.parent_id, Some("P".into()));

    // Exactly K move_block ops, in the same order as the input.
    assert_eq!(
        move_ops_in_order(&pool).await,
        vec!["A".to_string(), "B".to_string(), "C".to_string()],
        "op_log should carry K MoveBlock ops in input order"
    );
}

/// The `#[tauri::command]` wrapper runs `move_blocks_batch_inner`
/// under `capture_op_refs`; the refs it harvests are one per moved root, in
/// input order, each naming that root's `move_block` op, and `undo_ops` over
/// them restores the exact pre-move layout.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_blocks_batch_op_refs_undo_the_whole_batch_5140() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let p = create_block_inner(&pool, DEV, &mat, "page".into(), "P".into(), None, Some(0))
        .await
        .unwrap();
    let q = create_block_inner(&pool, DEV, &mat, "page".into(), "Q".into(), None, Some(1))
        .await
        .unwrap();
    settle(&mat).await;
    let mut roots: Vec<BlockId> = Vec::new();
    for (i, label) in ["A", "B", "C"].iter().enumerate() {
        let b = create_block_inner(
            &pool,
            DEV,
            &mat,
            "content".into(),
            (*label).into(),
            Some(p.id.clone()),
            Some(i64::try_from(i).unwrap()),
        )
        .await
        .unwrap();
        roots.push(b.id);
    }
    settle(&mat).await;

    // Live children of `parent` as `(id, position)` in sibling order.
    let layout = |parent: String| {
        let pool = pool.clone();
        async move {
            sqlx::query_as::<_, (String, Option<i64>)>(
                "SELECT id, position FROM blocks WHERE parent_id = ? AND deleted_at IS NULL \
                 ORDER BY position ASC, id ASC",
            )
            .bind(&parent)
            .fetch_all(&pool)
            .await
            .unwrap()
        }
    };
    let p_id = p.id.clone().into_string();
    let q_id = q.id.clone().into_string();
    let before = layout(p_id.clone()).await;
    assert_eq!(before.len(), 3, "sanity: A, B, C under P");
    assert!(layout(q_id.clone()).await.is_empty(), "sanity: Q empty");

    let resp = capture_op_refs(async {
        move_blocks_batch_inner(&pool, DEV, &mat, roots.clone(), Some(q.id.clone()), 0)
            .await
            .map(|moves| MovedBlocks { moves })
    })
    .await
    .unwrap();
    let moves = &resp.inner.moves;
    assert_eq!(moves.len(), 3, "one row per moved root");
    assert_eq!(resp.op_refs.len(), 3, "one op ref per moved root");

    for (i, r) in resp.op_refs.iter().enumerate() {
        let (op_type, block_id): (String, Option<String>) =
            sqlx::query_as("SELECT op_type, block_id FROM op_log WHERE device_id = ? AND seq = ?")
                .bind(&r.device_id)
                .bind(r.seq)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(op_type, "move_block", "ref {i} names a move_block op");
        assert_eq!(
            block_id.as_deref(),
            Some(moves[i].block_id.as_str()),
            "ref {i} names the root returned at index {i} (input order)"
        );
    }
    settle(&mat).await;
    let under_q: Vec<String> = layout(q_id.clone())
        .await
        .into_iter()
        .map(|(id, _)| id)
        .collect();
    assert_eq!(
        under_q,
        roots
            .iter()
            .map(|b| b.as_str().to_owned())
            .collect::<Vec<_>>(),
        "sanity: the batch landed A, B, C under Q"
    );

    let results = undo_ops_inner(&pool, DEV, &mat, resp.op_refs.clone())
        .await
        .unwrap();
    settle(&mat).await;
    assert_eq!(results.len(), 3, "one reverse op per ref");

    assert_eq!(
        layout(p_id).await,
        before,
        "undoing the batch by its refs restores the exact pre-move layout under P"
    );
    assert!(layout(q_id).await.is_empty(), "Q is empty again");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_blocks_batch_equivalent_to_sequential_singles() {
    // Pool 1: K sequential single moves at slots start, start+1, start+2.
    let (pool_seq, _d1) = test_pool().await;
    let mat_seq = Materializer::new(pool_seq.clone());
    seed_batch_fixture(&pool_seq).await;
    move_block_inner(&pool_seq, DEV, &mat_seq, "A".into(), Some("Q".into()), 0)
        .await
        .unwrap();
    move_block_inner(&pool_seq, DEV, &mat_seq, "B".into(), Some("Q".into()), 1)
        .await
        .unwrap();
    move_block_inner(&pool_seq, DEV, &mat_seq, "C".into(), Some("Q".into()), 2)
        .await
        .unwrap();

    // Pool 2: one batch move of the same run at the same start slot.
    let (pool_batch, _d2) = test_pool().await;
    let mat_batch = Materializer::new(pool_batch.clone());
    seed_batch_fixture(&pool_batch).await;
    move_blocks_batch_inner(
        &pool_batch,
        DEV,
        &mat_batch,
        vec!["A".into(), "B".into(), "C".into()],
        Some("Q".into()),
        0,
    )
    .await
    .unwrap();

    assert_eq!(
        snapshot_layout(&pool_seq).await,
        snapshot_layout(&pool_batch).await,
        "batch move must produce an identical blocks table to K sequential singles"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_blocks_batch_cycle_rolls_back_whole_tx() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    // A → A1 (A1 is A's child); B is an unrelated root.
    insert_block(&pool, "CB_A", "page", "A", None, Some(1)).await;
    insert_block(&pool, "CB_A1", "content", "A1", Some("CB_A"), Some(1)).await;
    insert_block(&pool, "CB_B", "content", "B", None, Some(2)).await;

    // Batch: move B (ok) then A under A1 (cycle — A1 is inside A's subtree).
    let result = move_blocks_batch_inner(
        &pool,
        DEV,
        &mat,
        vec!["CB_B".into(), "CB_A".into()],
        Some("CB_A1".into()),
        0,
    )
    .await;
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "target inside a moved subtree must be a cycle, got {result:?}"
    );

    // Whole tx rolled back: NOTHING moved (B's earlier successful move undone too).
    let b = sqlx::query!("SELECT parent_id FROM blocks WHERE id = 'CB_B'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(
        b.parent_id.is_none(),
        "B must stay at root — batch rolled back"
    );
    let a = sqlx::query!("SELECT parent_id FROM blocks WHERE id = 'CB_A'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(
        a.parent_id.is_none(),
        "A must stay at root — batch rolled back"
    );
    let ops = sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*) FROM op_log WHERE op_type = 'move_block' AND device_id = ?",
    )
    .bind(DEV)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(ops, 0, "no move op should survive a rolled-back batch");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_blocks_batch_depth_cap_rolls_back() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Target chain: page → t1 → … → t10 (leaf at depth 10).
    let target_depth = MAX_BLOCK_DEPTH / 2; // 10
    insert_block(&pool, "DB_PAGE", "page", "root", None, Some(1)).await;
    let mut target_parent = "DB_PAGE".to_string();
    for i in 1..=target_depth {
        let id = format!("DB_T{i:02}");
        insert_block(&pool, &id, "content", "t", Some(&target_parent), Some(1)).await;
        target_parent = id;
    }
    // Moved subtree m_root → … whose own depth overflows MAX_BLOCK_DEPTH when
    // nested under the deep target leaf.
    insert_block(&pool, "DB_MROOT", "content", "m", None, Some(99)).await;
    let mut moved_parent = "DB_MROOT".to_string();
    for i in 1..=(MAX_BLOCK_DEPTH / 2 + 1) {
        let id = format!("DB_M{i:02}");
        insert_block(&pool, &id, "content", "m", Some(&moved_parent), Some(1)).await;
        moved_parent = id;
    }

    let result = move_blocks_batch_inner(
        &pool,
        DEV,
        &mat,
        vec!["DB_MROOT".into()],
        Some(target_parent.clone().into()),
        0,
    )
    .await;
    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "over-deep batch move must be a Validation error, got {result:?}"
    );
    // Rolled back: MROOT still at root.
    let m = sqlx::query!("SELECT parent_id FROM blocks WHERE id = 'DB_MROOT'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(
        m.parent_id.is_none(),
        "MROOT must stay at root — batch rolled back"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_blocks_batch_empty_and_oversized_rejected() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let empty = move_blocks_batch_inner(&pool, DEV, &mat, vec![], None, 0).await;
    assert!(
        matches!(empty, Err(AppError::Validation { .. })),
        "empty list must be a Validation error, got {empty:?}"
    );

    let oversized: Vec<BlockId> = (0..=agaric_store::pagination::MAX_BATCH_BLOCK_IDS)
        .map(|i| format!("X{i:026}").into())
        .collect();
    let big = move_blocks_batch_inner(&pool, DEV, &mat, oversized, None, 0).await;
    assert!(
        matches!(big, Err(AppError::Validation { .. })),
        "over-cap list must be a Validation error, got {big:?}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_blocks_batch_cross_page_rederives_descendant_page_ids() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Page A with a child → grandchild subtree; empty destination page B.
    let page_a = create_block_inner(&pool, DEV, &mat, "page".into(), "A".into(), None, Some(1))
        .await
        .unwrap();
    let child = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "child".into(),
        Some(page_a.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    let grand = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "grand".into(),
        Some(child.id.clone()),
        Some(1),
    )
    .await
    .unwrap();
    let page_b = create_block_inner(&pool, DEV, &mat, "page".into(), "B".into(), None, Some(2))
        .await
        .unwrap();
    mat.flush_background().await.unwrap();

    let child_id = child.id.clone().into_string();
    let grand_id = grand.id.clone().into_string();

    move_blocks_batch_inner(
        &pool,
        DEV,
        &mat,
        vec![child.id.clone()],
        Some(page_b.id.clone()),
        0,
    )
    .await
    .unwrap();

    // Moved subtree (child + grandchild) now owned by page B — synchronous in-tx
    // rederive, mirroring single move_block.
    let pb = page_b.id.clone().into_string();
    let child_page: Option<String> =
        sqlx::query_scalar::<_, Option<String>>("SELECT page_id FROM blocks WHERE id = ?")
            .bind(&child_id)
            .fetch_one(&pool)
            .await
            .unwrap();
    let grand_page: Option<String> =
        sqlx::query_scalar::<_, Option<String>>("SELECT page_id FROM blocks WHERE id = ?")
            .bind(&grand_id)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        child_page,
        Some(pb.clone()),
        "child page_id must rederive to B"
    );
    assert_eq!(
        grand_page,
        Some(pb),
        "grandchild page_id must rederive to B"
    );
}

// ======================================================================
// An append records the slot it resolved to
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn append_records_live_child_count_and_lands_before_trailing_tombstone() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let page = space_page(&pool, &mat).await;
    let a = append_child(&pool, &mat, &page, "A").await;
    let b = append_child(&pool, &mat, &page, "B").await;
    let x = append_child(&pool, &mat, &page, "X").await;
    delete_block_inner(&pool, DEV, &mat, x.clone())
        .await
        .unwrap();
    settle(&mat).await;

    let d = append_child(&pool, &mat, &page, "D").await;
    settle(&mat).await;

    let payload: String = sqlx::query_scalar(
        "SELECT payload FROM op_log WHERE block_id = ? AND op_type = 'create_block'",
    )
    .bind(d.as_str())
    .fetch_one(&pool)
    .await
    .unwrap();
    let create: agaric_store::op::CreateBlockPayload = serde_json::from_str(&payload).unwrap();
    assert_eq!(
        create.index,
        Some(2),
        "the append records the slot it resolved to: two live siblings"
    );
    assert_eq!(
        live_children(&pool, &page).await,
        [a.as_str(), b.as_str(), d.as_str()],
        "D is the last live child"
    );
    let ranks: Vec<(String, i64)> =
        sqlx::query_as("SELECT id, position FROM blocks WHERE parent_id = ? ORDER BY position, id")
            .bind(page.as_str())
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(
        ranks,
        [
            (a.into_string(), 1),
            (b.into_string(), 2),
            (d.into_string(), 3),
            (x.into_string(), 4),
        ],
        "D takes the slot before the trailing tombstone, which is ranked after it"
    );
}

/// The SQL-only fallback (a parent the engine lacks) writes the payload's
/// provisional `index + 1`; with tombstones ahead of the live tail that would
/// sort the append before a live sibling, so the append fixup lifts it to the
/// tail.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn append_on_sql_only_fallback_lands_after_live_tail_past_tombstones() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let page = BlockId::new();
    insert_block(
        &pool,
        page.as_str(),
        "page",
        "Not in the doc",
        None,
        Some(1),
    )
    .await;
    let a = append_child(&pool, &mat, &page, "A").await;
    let b = append_child(&pool, &mat, &page, "B").await;
    let c = append_child(&pool, &mat, &page, "C").await;
    delete_block_inner(&pool, DEV, &mat, a.clone())
        .await
        .unwrap();
    delete_block_inner(&pool, DEV, &mat, b.clone())
        .await
        .unwrap();
    settle(&mat).await;

    let d = append_child(&pool, &mat, &page, "D").await;

    assert_eq!(
        live_children(&pool, &page).await,
        [c.as_str(), d.as_str()],
        "D is appended after C"
    );
    let rank: i64 = sqlx::query_scalar("SELECT position FROM blocks WHERE id = ?")
        .bind(d.as_str())
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        rank, 4,
        "D's rank is one past the live tail, not the live-child count + 1"
    );
}

/// A page made under another one without a space of its own is in the space of
/// the page above it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_page_made_under_a_page_is_in_its_space_7901() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    agaric_lib::spaces::bootstrap_spaces_for_test(&pool, DEV)
        .await
        .unwrap();
    let personal = agaric_lib::spaces::bootstrap::SPACE_PERSONAL_ULID;
    let outer = create_page_in_space_inner(&pool, DEV, &mat, None, "Outer".into(), personal.into())
        .await
        .unwrap();

    let inner = create_block_inner(
        &pool,
        DEV,
        &mat,
        "page".into(),
        "Inner".into(),
        Some(outer),
        None,
    )
    .await
    .unwrap()
    .id;

    let space: Option<String> = sqlx::query_scalar("SELECT space_id FROM blocks WHERE id = ?")
        .bind(inner.as_str())
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(space.as_deref(), Some(personal));
}

// ======================================================================
// Page mode's batches: client ids, and a batch delete as N deletes
// ======================================================================

/// A content spec under `parent`, at `position` (1-based), named `block_id`.
fn client_spec(
    block_id: BlockId,
    content: &str,
    parent: &BlockId,
    position: Option<i64>,
) -> CreateBlockSpec {
    CreateBlockSpec {
        block_type: "content".into(),
        content: content.into(),
        parent_id: Some(parent.clone()),
        parent_index: None,
        block_id: Some(block_id),
        position,
        properties: std::collections::HashMap::new(),
        typed_properties: std::collections::HashMap::new(),
    }
}

/// `(op_type, block_id, created_at)` of each op `refs` names, in order.
async fn ops_named(
    pool: &SqlitePool,
    refs: &[agaric_store::op::OpRef],
) -> Vec<(String, String, i64)> {
    let mut out = Vec::with_capacity(refs.len());
    for r in refs {
        out.push(
            sqlx::query_as(
                "SELECT op_type, block_id, created_at FROM op_log WHERE device_id = ? AND seq = ?",
            )
            .bind(&r.device_id)
            .bind(r.seq)
            .fetch_one(pool)
            .await
            .unwrap(),
        );
    }
    out
}

/// Page mode creates under its own ids: each spec's id is the block's, a
/// later spec may sit under an earlier one's, and positions count with the
/// earlier specs in place, all inside the one transaction.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_blocks_batch_keeps_client_ids_6559() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let page = space_page(&pool, &mat).await;
    let alpha = append_child(&pool, &mat, &page, "alpha").await;
    let [parent, child, after] = [BlockId::new(), BlockId::new(), BlockId::new()];

    let created = create_blocks_batch_inner(
        &pool,
        DEV,
        &mat,
        vec![
            client_spec(parent.clone(), "parent", &page, Some(1)),
            client_spec(child.clone(), "child", &parent, Some(1)),
            client_spec(after.clone(), "after", &page, Some(3)),
        ],
    )
    .await
    .unwrap();
    settle(&mat).await;

    let ids: Vec<&str> = created.iter().map(|b| b.id.as_str()).collect();
    assert_eq!(ids, [parent.as_str(), child.as_str(), after.as_str()]);
    assert_eq!(
        live_children(&pool, &page).await,
        [parent.as_str(), alpha.as_str(), after.as_str()]
    );
    assert_eq!(live_children(&pool, &parent).await, [child.as_str()]);
    mat.shutdown();
}

/// A client id a block holds, live or trashed, one an earlier spec took, or a
/// malformed one, is refused as `create_block` refuses it, and rolls the whole
/// batch back: the fresh spec before it is not created either.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_blocks_batch_refused_client_id_rolls_back_6559() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let page = create_block_inner(&pool, DEV, &mat, "page".into(), "P".into(), None, None)
        .await
        .unwrap();
    let live = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "live".into(),
        Some(page.id.clone()),
        None,
    )
    .await
    .unwrap();
    let trashed = create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "trashed".into(),
        Some(page.id.clone()),
        None,
    )
    .await
    .unwrap();
    delete_block_inner(&pool, DEV, &mat, trashed.id.clone())
        .await
        .unwrap();
    settle(&mat).await;
    let ops_before: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM op_log")
        .fetch_one(&pool)
        .await
        .unwrap();
    let twice = BlockId::new();

    for (case, second, malformed) in [
        ("a live block's id", live.id.clone(), false),
        ("a trashed block's id", trashed.id.clone(), false),
        ("an id given twice", twice.clone(), false),
        (
            "a malformed id",
            BlockId::from_trusted("not-a-valid-ulid"),
            true,
        ),
    ] {
        let fresh = BlockId::new();
        let first = if second == twice {
            twice.clone()
        } else {
            fresh.clone()
        };
        let err = create_blocks_batch_inner(
            &pool,
            DEV,
            &mat,
            vec![
                client_spec(first, "fresh", &page.id, None),
                client_spec(second.clone(), "usurper", &page.id, None),
            ],
        )
        .await
        .expect_err("a refused client id refuses the batch");
        if malformed {
            assert!(matches!(err, AppError::Ulid(_)), "{case}");
        } else {
            assert!(matches!(err, AppError::Conflict(_)), "{case}");
        }
        let held: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE id IN (?, ?)")
            .bind(fresh.as_str())
            .bind(twice.as_str())
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(held, 0, "{case}: nothing of the batch is created");
    }
    let ops_after: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM op_log")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(ops_after, ops_before, "no refused batch appends an op");
    let usurped: String = sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
        .bind(live.id.as_str())
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(usurped, "live");
    mat.shutdown();
}

/// Two roots, the first with a child, under a fresh page; returns `(root_a, child_a, root_b)`.
async fn two_roots(pool: &SqlitePool, mat: &Materializer) -> (BlockId, BlockId, BlockId) {
    let page = create_block_inner(pool, DEV, mat, "page".into(), "P".into(), None, None)
        .await
        .unwrap();
    let mut made = Vec::new();
    for (content, parent) in [("a", &page.id), ("b", &page.id)] {
        made.push(
            create_block_inner(
                pool,
                DEV,
                mat,
                "content".into(),
                content.into(),
                Some(parent.clone()),
                None,
            )
            .await
            .unwrap()
            .id,
        );
    }
    let child = create_block_inner(
        pool,
        DEV,
        mat,
        "content".into(),
        "a child".into(),
        Some(made[0].clone()),
        None,
    )
    .await
    .unwrap()
    .id;
    settle(mat).await;
    (made[0].clone(), child, made[1].clone())
}

/// `delete_blocks_by_ids` over N roots appends what N `delete_block` calls
/// append, one `delete_block` op per root, its refs in the order given, and
/// stamps every root and descendant with the one `deleted_at` it returns.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_blocks_by_ids_answers_as_n_deletes_6559() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let (a, a_child, b) = two_roots(&pool, &mat).await;
    let (sa, _, sb) = two_roots(&pool, &mat).await;

    let batch = capture_op_refs(delete_blocks_by_ids_inner(
        &pool,
        DEV,
        &mat,
        vec![b.clone(), a.clone()],
    ))
    .await
    .unwrap();
    let mut singles = Vec::new();
    for id in [&sb, &sa] {
        singles.push(
            capture_op_refs(delete_block_inner(&pool, DEV, &mat, id.clone()))
                .await
                .unwrap(),
        );
    }
    settle(&mat).await;

    let deleted_at = batch.inner.deleted_at.expect("roots were live");
    let batch_ops = ops_named(&pool, &batch.op_refs).await;
    assert_eq!(
        batch_ops,
        [
            ("delete_block".to_owned(), b.as_str().to_owned(), deleted_at),
            ("delete_block".to_owned(), a.as_str().to_owned(), deleted_at),
        ]
    );
    let single_refs: Vec<agaric_store::op::OpRef> =
        singles.iter().flat_map(|s| s.op_refs.clone()).collect();
    let single_ops = ops_named(&pool, &single_refs).await;
    assert_eq!(
        single_ops
            .iter()
            .map(|(op_type, _, _)| op_type.as_str())
            .collect::<Vec<_>>(),
        ["delete_block", "delete_block"]
    );
    assert_eq!(
        batch.inner.deleted_count,
        i64::try_from(
            singles
                .iter()
                .map(|s| s.inner.descendants_affected)
                .sum::<u64>()
        )
        .unwrap()
    );
    for id in [&a, &a_child, &b] {
        let stamped: Option<i64> = sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = ?")
            .bind(id.as_str())
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(
            stamped,
            Some(deleted_at),
            "{id} carries the batch's deleted_at"
        );
    }

    let again = delete_blocks_by_ids_inner(&pool, DEV, &mat, vec![a.clone(), b.clone()])
        .await
        .unwrap();
    assert_eq!((again.deleted_count, again.deleted_at), (0, None));
    mat.shutdown();
}

/// The roots of one batch delete share its `deleted_at`, yet `restore_block`
/// with it brings back one root's cohort, as after N single deletes.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_after_a_batch_delete_brings_back_one_root_6559() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let (a, a_child, b) = two_roots(&pool, &mat).await;
    let deleted_at = delete_blocks_by_ids_inner(&pool, DEV, &mat, vec![a.clone(), b.clone()])
        .await
        .unwrap()
        .deleted_at
        .expect("roots were live");
    settle(&mat).await;

    let restored = restore_block_inner(&pool, DEV, &mat, a.clone(), deleted_at)
        .await
        .unwrap();
    settle(&mat).await;

    assert_eq!(restored.restored_count, 2);
    let mut states = Vec::new();
    for id in [&a, &a_child, &b] {
        let stamped: Option<i64> = sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = ?")
            .bind(id.as_str())
            .fetch_one(&pool)
            .await
            .unwrap();
        states.push(stamped);
    }
    assert_eq!(states, [None, None, Some(deleted_at)]);
    mat.shutdown();
}
