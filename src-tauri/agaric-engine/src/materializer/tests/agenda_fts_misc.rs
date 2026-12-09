use super::*;

// ======================================================================
// + L9: `DeferredNotification.record` is `Arc<OpRecord>` and
// the `enqueue_*_background` family on `CommandTx` accepts
// `impl Into<Arc<OpRecord>>`. Together these let the producer wrap
// once and the dispatch + post-commit borrow share the record by
// refcount.
//
// This regression test exercises the `Arc<OpRecord>` shift on the
// `MaterializeTask::ApplyOp(Arc<OpRecord>)` path: the foreground
// handler calls `apply_op(record: &Arc<OpRecord>, ...)` which builds a
// `DeferredNotification` via `Arc::clone(record)`. We assert the
// post-call refcount goes down to 1 (the test's local handle), proving
// the dispatcher dropped its clone after firing the notification.
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn apply_op_arc_record_does_not_leak_strong_count() {
    let (pool, _dir) = test_pool().await;
    insert_block_direct(&pool, "ARC_OP_1", "content", "block-content").await;

    // Build the op record, then wrap in `Arc`. The dispatcher will
    // `Arc::clone` it inside `MaterializeTask::ApplyOp` and again inside
    // `DeferredNotification`; both clones must drop before the call
    // returns.
    let raw = make_op_record(
        &pool,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: BlockId::test_id("ARC_OP_1"),
            to_text: "edited-content".into(),
            prev_edit: None,
            prior_text: None,
        }),
    )
    .await;
    let record = StdArc::new(raw);
    assert_eq!(
        StdArc::strong_count(&record),
        1,
        "freshly-wrapped Arc starts at strong_count 1"
    );

    // Drive the ApplyOp through the foreground handler. The Arc inside
    // the task is cloned from our local handle, so the strong_count
    // observed by the handler is 2; the handler in turn `Arc::clone`s
    // for its `DeferredNotification` push (refcount 3 inside the call)
    // and drops both back when the handler returns.
    let task = MaterializeTask::ApplyOp(StdArc::clone(&record));
    handle_foreground_task(&pool, &task, &crate::loro::shared::LoroState::new())
        .await
        .unwrap();
    drop(task);

    // After the handler returns and the task is dropped, only our
    // local handle remains.
    assert_eq!(
        StdArc::strong_count(&record),
        1,
        "/L9: ApplyOp dispatch must not leak Arc<OpRecord> clones \
         beyond the handler invocation (got strong_count = {})",
        StdArc::strong_count(&record)
    );
}

// ======================================================================
// RemoveTag runs under transaction (via apply_op)
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn remove_tag_handler_cleans_inherited() {
    let (pool, _dir) = test_pool().await;

    // Setup: block with a tag and child inheriting
    insert_block_direct(&pool, "RT_PARENT", "page", "parent page").await;
    insert_block_direct(&pool, "RT_TAG", "tag", "urgent").await;
    sqlx::query("UPDATE blocks SET parent_id = 'RT_PARENT' WHERE id = 'RT_TAG'")
        .execute(&pool)
        .await
        .ok(); // ignore if fails

    insert_block_tag(&pool, "RT_PARENT", "RT_TAG").await;

    // Insert a child block
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position) VALUES (?, ?, ?, ?, ?)",
    )
    .bind("RT_CHILD")
    .bind("content")
    .bind("child")
    .bind("RT_PARENT")
    .bind(1_i64)
    .execute(&pool)
    .await
    .unwrap();

    // Propagate tag to descendants manually
    {
        let mut conn = pool.acquire().await.unwrap();
        agaric_store::tag_inheritance::propagate_tag_to_descendants(
            &mut conn,
            "RT_PARENT",
            "RT_TAG",
        )
        .await
        .unwrap();
    }

    // Verify child inherited the tag
    let inherited: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM block_tag_inherited WHERE block_id = 'RT_CHILD' AND tag_id = 'RT_TAG'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(inherited, 1, "child should inherit tag before removal");

    // Remove the tag via handler
    let r = make_op_record(
        &pool,
        OpPayload::RemoveTag(agaric_store::op::RemoveTagPayload {
            block_id: BlockId::test_id("RT_PARENT"),
            tag_id: BlockId::test_id("RT_TAG"),
        }),
    )
    .await;
    let task = MaterializeTask::ApplyOp(StdArc::new(r));
    handle_foreground_task(&pool, &task, &crate::loro::shared::LoroState::new())
        .await
        .unwrap();

    // Verify direct tag is gone
    let direct: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM block_tags WHERE block_id = 'RT_PARENT' AND tag_id = 'RT_TAG'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(direct, 0, "direct tag should be removed");

    // Verify inherited tag is cleaned up
    let inherited_after: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM block_tag_inherited WHERE block_id = 'RT_CHILD' AND tag_id = 'RT_TAG'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        inherited_after, 0,
        "inherited tag should be cleaned up after removal"
    );
}

// ======================================================================
// Create_block dispatch enqueues RebuildProjectedAgendaCache
// ======================================================================

#[tokio::test]
async fn dispatch_create_block_enqueues_projected_agenda_cache() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    let r = make_op_record(
        &pool,
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::test_id("DISP_PAC_1"),
            block_type: "content".into(),
            parent_id: None,
            position: Some(1),
            index: None,
            content: "test dispatch".into(),
        }),
    )
    .await;

    // dispatch_background only enqueues bg tasks (no fg)
    mat.dispatch_background(&r).unwrap();

    // Flush background and verify the projected agenda cache rebuild ran
    // (RebuildProjectedAgendaCache is a no-op on an empty DB but the task
    // should have been enqueued and processed without error)
    mat.flush_background().await.unwrap();

    // If the task was enqueued, bg_processed should have at least the
    // expected tasks: RebuildTagInheritanceCache + RebuildProjectedAgendaCache + UpdateFtsBlock
    assert!(
        mat.metrics().bg_processed.load(AtomicOrdering::Relaxed) >= 2,
        "should have processed at least 2 background tasks (tag inheritance + projected agenda cache)"
    );
}

// ======================================================================
// #2196: MoveBlock makes projected_agenda_cache authoritative on a
// template-status flip. Moving a repeating block INTO a template page must
// rebuild the cache so the block's stale projections are dropped — the cache
// itself is correct, not merely masked by the read-path `NOT EXISTS(template)`
// subquery. Before the fix the MoveBlock dispatch arm enqueued no
// projected-agenda rebuild, leaving a stale row behind.
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn move_block_into_template_page_rebuilds_projected_agenda_cache() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // A due_date near "today" so the daily-repeating block projects at least
    // one occurrence within the cache's bounded materialization horizon (the
    // task handler rebuilds against `chrono::Local::now()`).
    let due = chrono::Local::now()
        .date_naive()
        .format("%Y-%m-%d")
        .to_string();

    // Normal source page (page_id = self, per the 0073 page-id invariant).
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, page_id) \
         VALUES ('MV_SRC_PAGE', 'page', 'src', 'MV_SRC_PAGE')",
    )
    .execute(&pool)
    .await
    .unwrap();
    // Template destination page: carries a `template` property row, which is
    // exactly what excludes its owned repeating blocks from the projected
    // agenda cache (`cache/projected_agenda.rs` NOT EXISTS(template) guard).
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, page_id) \
         VALUES ('MV_TPL_PAGE', 'page', 'tpl', 'MV_TPL_PAGE')",
    )
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO block_properties (block_id, key, value_bool) \
         VALUES ('MV_TPL_PAGE', 'template', 1)",
    )
    .execute(&pool)
    .await
    .unwrap();

    // A repeating block, initially owned by the NON-template source page.
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, page_id, due_date) \
         VALUES ('MV_REP_1', 'content', 'daily standup', 'MV_SRC_PAGE', 'MV_SRC_PAGE', ?)",
    )
    .bind(&due)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO block_properties (block_id, key, value_text) \
         VALUES ('MV_REP_1', 'repeat', 'daily')",
    )
    .execute(&pool)
    .await
    .unwrap();

    // Build the cache while the block lives on a normal page → it IS present.
    agaric_store::cache::rebuild_projected_agenda_cache(&pool)
        .await
        .unwrap();
    let before: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM projected_agenda_cache WHERE block_id = 'MV_REP_1'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(
        before > 0,
        "a repeating block on a normal page must populate the projected agenda \
         cache before the move (got {before} rows)"
    );

    // Apply the DB effect of the move: the foreground move command already
    // reparents the block and re-derives its `page_id` in-tx BEFORE dispatch.
    // The cache is now STALE — it still lists MV_REP_1 even though its owning
    // page is a template.
    sqlx::query(
        "UPDATE blocks SET parent_id = 'MV_TPL_PAGE', page_id = 'MV_TPL_PAGE' \
         WHERE id = 'MV_REP_1'",
    )
    .execute(&pool)
    .await
    .unwrap();

    // Dispatch the move op and drain the background queue. With the #2196 fix
    // the MoveBlock arm enqueues RebuildProjectedAgendaCache, which recomputes
    // the cache against the corrected DB state and drops the now
    // template-owned block. Without the fix, no projected rebuild is enqueued
    // and the stale row survives.
    let mv = make_op_record(
        &pool,
        OpPayload::MoveBlock(MoveBlockPayload {
            block_id: BlockId::test_id("MV_REP_1"),
            new_parent_id: Some(BlockId::test_id("MV_TPL_PAGE")),
            new_position: 0,
            new_index: Some(0),
            prior: None,
        }),
    )
    .await;
    mat.dispatch_background(&mv).unwrap();
    mat.flush_background().await.unwrap();

    let after: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM projected_agenda_cache WHERE block_id = 'MV_REP_1'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        after, 0,
        "#2196: after moving a repeating block INTO a template page, \
         projected_agenda_cache must no longer contain its stale rows — the \
         cache itself is authoritative, not just the read-path template \
         subquery (got {after} rows)"
    );
}

// Barrier race — tasks after a barrier in the same batch must
// complete before the barrier signals the caller.
// ======================================================================

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn flush_background_completes_tasks_after_barrier() {
    use sqlx::Row;

    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Insert two tag blocks so the cache rebuilds have data to process.
    insert_block_direct(&pool, "BAR_TAG_1", "tag", "barrier-tag-1").await;
    insert_block_direct(&pool, "BAR_PAGE_1", "page", "barrier-page-1").await;

    // Enqueue: RebuildTagsCache, then a Barrier, then RebuildPagesCache.
    // Before the fix the barrier would signal immediately, and the pages
    // cache rebuild that follows it in the same batch could run AFTER
    // flush_background() returned.
    mat.enqueue_background(MaterializeTask::RebuildTagsCache)
        .await
        .unwrap();
    mat.enqueue_background(MaterializeTask::RebuildPagesCache)
        .await
        .unwrap();

    // flush_background sends its own Barrier and waits on it.
    mat.flush_background().await.unwrap();

    // After flush returns, BOTH cache rebuilds must have completed.
    let tag_row = sqlx::query("SELECT name FROM tags_cache WHERE tag_id = 'BAR_TAG_1'")
        .fetch_optional(&pool)
        .await
        .unwrap();
    assert!(
        tag_row.is_some(),
        "tags_cache should contain BAR_TAG_1 after flush"
    );
    assert_eq!(
        tag_row.unwrap().get::<String, _>("name"),
        "barrier-tag-1",
        "tag name in cache should match after flush"
    );

    let page_row = sqlx::query("SELECT title FROM pages_cache WHERE page_id = 'BAR_PAGE_1'")
        .fetch_optional(&pool)
        .await
        .unwrap();
    assert!(
        page_row.is_some(),
        "pages_cache should contain BAR_PAGE_1 after flush — task after barrier was not completed before signal"
    );
    assert_eq!(
        page_row.unwrap().get::<String, _>("title"),
        "barrier-page-1",
        "page title in cache should match after flush"
    );

    // Both tasks (+ the barrier itself) should be counted.
    assert!(
        mat.metrics().bg_processed.load(AtomicOrdering::Relaxed) >= 3,
        "should have processed RebuildTagsCache + Barrier + RebuildPagesCache"
    );
}

// ======================================================================
// Adaptive FTS optimize threshold — scales with corpus size
// ======================================================================

#[tokio::test]
async fn adaptive_fts_threshold_small_db() {
    // With a small DB (< 5M blocks), the threshold stays at 500.
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    insert_block_direct(&pool, "ADAPT_SM", "content", "small db block").await;

    // The Materializer constructor spawns a background task that reads the
    // actual block count from the DB and writes it to `cached_block_count`.
    // Wait for that to complete deterministically so the test sees a stable
    // count, then verify the threshold = max(500, count/10_000) = 500 still
    // holds for a small DB.
    //
    // Previously this was a 1-second polling loop on `> 0`, which raced
    // Under nextest parallelism.
    mat.wait_for_initial_block_count_cache().await;
    let cached = mat
        .metrics()
        .cached_block_count
        .load(AtomicOrdering::Relaxed);
    assert!(
        cached < 5_000_000,
        "cached block count should reflect a small DB (< 5M blocks); got {cached}"
    );

    // Simulate 499 prior edits and pin last-optimize to now so the
    // time-based path does not fire.
    mat.metrics()
        .fts_edits_since_optimize
        .store(499, AtomicOrdering::Relaxed);
    // Millis since epoch fits in u64 for millions of years; saturate on overflow.
    let now_ms = u64::try_from(
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis(),
    )
    .unwrap_or(u64::MAX);
    mat.metrics()
        .fts_last_optimize_ms
        .store(now_ms, AtomicOrdering::Relaxed);

    // The 500th edit should trigger FtsOptimize and reset the counter.
    let r = make_op_record(
        &pool,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: BlockId::test_id("ADAPT_SM"),
            to_text: "edited-500".into(),
            prev_edit: None,
            prior_text: None,
        }),
    )
    .await;
    dispatch_content_edit(&mat, &r);

    assert_eq!(
        mat.metrics()
            .fts_edits_since_optimize
            .load(AtomicOrdering::Relaxed),
        0,
        "counter should reset to 0 — FtsOptimize was enqueued at the 500-edit threshold"
    );

    // Flush to confirm the FtsOptimize task was actually processed.
    mat.flush_background().await.unwrap();
}

#[tokio::test]
async fn adaptive_fts_threshold_large_corpus() {
    // When cached_block_count is high, the threshold rises above 500.
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    insert_block_direct(&pool, "ADAPT_LG", "content", "large db block").await;

    // The Materializer constructor spawns a background task that reads the
    // actual block count from the DB and writes it to `cached_block_count`.
    // Wait for that deterministically before simulating the 10M-block
    // count below — otherwise the stale writer races our `.store(10M)` and
    // Clobbers it with the real count.
    mat.wait_for_initial_block_count_cache().await;

    // Simulate a 10 M-block corpus.
    // threshold = max(500, 10_000_000 / 10_000) = max(500, 1000) = 1000
    mat.metrics()
        .cached_block_count
        .store(10_000_000, AtomicOrdering::Relaxed);

    // Millis since epoch fits in u64 for millions of years; saturate on overflow.
    let now_ms = u64::try_from(
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis(),
    )
    .unwrap_or(u64::MAX);
    mat.metrics()
        .fts_last_optimize_ms
        .store(now_ms, AtomicOrdering::Relaxed);

    // At 500 edits the old fixed threshold would fire, but the adaptive
    // threshold is 1000, so no optimize yet.
    mat.metrics()
        .fts_edits_since_optimize
        .store(499, AtomicOrdering::Relaxed);
    let r = make_op_record(
        &pool,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: BlockId::test_id("ADAPT_LG"),
            to_text: "edit-500".into(),
            prev_edit: None,
            prior_text: None,
        }),
    )
    .await;
    dispatch_content_edit(&mat, &r);
    assert_eq!(
        mat.metrics()
            .fts_edits_since_optimize
            .load(AtomicOrdering::Relaxed),
        500,
        "counter should stay at 500 — threshold is 1000 for a 10M-block corpus"
    );

    // At 1000 edits the adaptive threshold is reached.
    mat.metrics()
        .fts_edits_since_optimize
        .store(999, AtomicOrdering::Relaxed);
    mat.metrics()
        .fts_last_optimize_ms
        .store(now_ms, AtomicOrdering::Relaxed);
    let r2 = make_op_record(
        &pool,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: BlockId::test_id("ADAPT_LG"),
            to_text: "edit-1000".into(),
            prev_edit: None,
            prior_text: None,
        }),
    )
    .await;
    dispatch_content_edit(&mat, &r2);
    assert_eq!(
        mat.metrics()
            .fts_edits_since_optimize
            .load(AtomicOrdering::Relaxed),
        0,
        "counter should reset to 0 — FtsOptimize fires at the 1000-edit adaptive threshold"
    );

    mat.flush_background().await.unwrap();
}

// ──────────────────────────────────────────────────────────────────────
// Dispatch_background_or_warn
// ──────────────────────────────────────────────────────────────────────

#[tokio::test]
async fn dispatch_background_or_warn_succeeds_when_queue_open() {
    // Happy path: on a running materializer the helper must dispatch the
    // record's background cache tasks without surfacing any error. It
    // returns `()` so the assertion is that the parallel `dispatch_background`
    // call on an equivalent record returns `Ok` — if that path is exercised
    // cleanly, the helper's `Ok` arm is covered.
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let record = make_op_record(
        &pool,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: BlockId::test_id("BLK_OR_WARN"),
            to_text: "new content".into(),
            prev_edit: None,
            prior_text: None,
        }),
    )
    .await;

    // Sanity: plain dispatch must succeed on an open materializer.
    assert!(
        mat.dispatch_background(&record).is_ok(),
        "plain dispatch_background must succeed so the helper's Ok arm is exercised"
    );

    // The helper must also run to completion without panic.
    mat.dispatch_background_or_warn(&record);

    mat.shutdown();
}

#[tokio::test]
async fn dispatch_background_or_warn_swallows_error_after_shutdown() {
    // Error path: once the materializer is shut down the background queue
    // is closed, so `dispatch_background` returns `Err(Channel(..))`. The
    // `_or_warn` helper must log that error at warn level and return
    // normally — it is explicitly fire-and-forget and must never unwind
    // the caller.
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool);
    mat.shutdown();
    tokio::time::sleep(Duration::from_millis(100)).await;

    // Use a fake record so we do not need the op log. The helper only
    // reads `record.op_type` and `record.payload` for dispatch routing.
    let record = fake_op_record("edit_block", r#"{"block_id":"SHUTDOWN_TARGET"}"#);

    // Confirm the underlying dispatch does error so we're exercising
    // the branch that invokes `tracing::warn!`…
    assert!(
        mat.dispatch_background(&record).is_err(),
        "dispatch_background is expected to fail after shutdown so the helper's warn branch is exercised"
    );
    // …and confirm the helper itself does not panic or propagate.
    mat.dispatch_background_or_warn(&record);
}

#[tokio::test]
async fn dispatch_background_or_warn_handles_unknown_op_type_gracefully() {
    // The inner dispatch emits its own warn for an unknown op_type and
    // returns `Ok(())`. The helper should still be callable and must not
    // log a second warn or panic. Exercises the `Ok` arm directly.
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool);
    let record = fake_op_record("not_a_real_op", "{}");
    mat.dispatch_background_or_warn(&record);
    mat.shutdown();
}

/// `dispatch_background_or_warn`'s `tracing::warn!` must include
/// `seq` and `device_id` so triage on the user's own device can find
/// the offending row in `op_log` (mirrors the `dedup.rs` parse-error
/// pattern). With a malformed `create_block` payload `enqueue_background_tasks`
/// returns `Err` from the inner `serde_json::from_str::<CreateBlockHint>`
/// — exercising the warn branch — and the captured log output must
/// surface both fields.
#[tokio::test]
async fn dispatch_background_or_warn_logs_seq_and_device_id_on_serde_error() {
    use tracing_subscriber::layer::SubscriberExt;

    /// Thread-safe buffered writer for in-process log capture (mirrors
    /// the helper in `sync_protocol/tests.rs` and `db.rs` tests; see
    /// AGENTS.md § "Test helper duplication is intentional").
    #[derive(Clone, Default)]
    struct WarnBufWriter(std::sync::Arc<std::sync::Mutex<Vec<u8>>>);

    impl std::io::Write for WarnBufWriter {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(buf);
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for WarnBufWriter {
        type Writer = WarnBufWriter;
        fn make_writer(&'a self) -> Self::Writer {
            self.clone()
        }
    }

    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool);

    let writer = WarnBufWriter::default();
    let subscriber = tracing_subscriber::registry()
        .with(tracing_subscriber::EnvFilter::new("agaric=warn"))
        .with(
            tracing_subscriber::fmt::layer()
                .with_writer(writer.clone())
                .with_ansi(false),
        );
    let _guard = tracing::subscriber::set_default(subscriber);

    // A `create_block` op with malformed JSON payload trips the
    // `serde_json::from_str::<CreateBlockHint>(&record.payload)?` at
    // `dispatch.rs:111` and surfaces an `Err` to `dispatch_background_or_warn`.
    let record = fake_op_record("create_block", "{not valid json");

    // Sanity: confirm the inner dispatch actually errors so the warn
    // branch is exercised rather than the silent Ok path.
    assert!(
        mat.dispatch_background(&record).is_err(),
        "malformed create_block payload must trip serde and return Err so the warn arm is exercised"
    );
    mat.dispatch_background_or_warn(&record);

    let contents = {
        let bytes = writer.0.lock().unwrap();
        String::from_utf8_lossy(&bytes).into_owned()
    };
    assert!(
        contents.contains(&format!("seq={}", record.seq)),
        "warn log must include seq={}, got: {contents:?}",
        record.seq
    );
    assert!(
        contents.contains(&format!("device_id={}", record.device_id)),
        "warn log must include device_id={}, got: {contents:?}",
        record.device_id
    );
    assert!(
        contents.contains("op_type=create_block"),
        "warn log must include op_type=create_block, got: {contents:?}"
    );

    mat.shutdown();
}

// ---------------------------------------------------------------------------
// Enqueue_full_cache_rebuild helper
// ---------------------------------------------------------------------------

/// The canonical fan-out list must contain the nine block-referencing
/// cache rebuild variants in a fixed order. Adding a 10th cache means
/// extending this array; the dispatch arms pick it up automatically.
/// Any drift between the delete/restore/purge arms and this constant is
/// a regression.
#[test]
fn full_cache_rebuild_tasks_has_nine_entries_in_canonical_order() {
    let tasks = &super::super::dispatch::FULL_CACHE_REBUILD_TASKS;
    // #6216: `RebuildBlockTagRefsCache` leads, so `RebuildTagsCache` counts
    // the refs it re-derives however the set splits across drains.
    let labels: Vec<String> = tasks.iter().map(|t| format!("{t:?}")).collect();
    assert_eq!(
        labels,
        [
            "RebuildBlockTagRefsCache",
            "RebuildTagsCache",
            "RebuildPagesCache",
            "RebuildPagesCacheCounts",
            "RebuildAgendaCache",
            "RebuildProjectedAgendaCache",
            "RebuildTagInheritanceCache",
            "RebuildPageIds",
            "RebuildPageLinkCache",
        ],
        "FULL_CACHE_REBUILD_TASKS must hold the 9 block-referencing caches in this order"
    );
}

/// `enqueue_full_cache_rebuild` must push each of the seven canonical
/// tasks through the background queue and let the consumer process them.
/// Using `bg_processed` as the observability signal rather than queue
/// inspection keeps the test robust against consumer timing.
///
/// Note: `flush_background` enqueues a `Barrier` task that also counts as
/// processed, so the expected delta is `7 + 1 = 8`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn enqueue_full_cache_rebuild_dispatches_all_six_tasks() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool);

    let before = mat.metrics().bg_processed.load(AtomicOrdering::Relaxed);
    mat.enqueue_full_cache_rebuild()
        .expect("enqueue_full_cache_rebuild must succeed on a fresh materializer");
    mat.flush_background()
        .await
        .expect("flush_background must succeed after enqueuing the rebuild fan-out");
    let after = mat.metrics().bg_processed.load(AtomicOrdering::Relaxed);

    // 9 rebuild tasks + 1 flush Barrier (#2042 added RebuildPagesCacheCounts).
    assert_eq!(
        after - before,
        10,
        "enqueue_full_cache_rebuild must dispatch exactly the 9 FULL_CACHE_REBUILD_TASKS entries (before={before}, after={after}, expected 9 + 1 flush barrier)"
    );
}

/// `dispatch_op` on a `DeleteBlock` op must produce the full cache fan-out
/// less `RebuildPageIds` (#6522) + a `RemoveFtsBlock` for the target, plus
/// the flush barrier. This guards against the delete arm drifting away
/// from `enqueue_full_cache_rebuild`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn dispatch_delete_block_enqueues_full_cache_rebuild_plus_fts_removal() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    insert_block_direct(&pool, "BLK-M39-D", "content", "to delete").await;

    let before_bg = mat.metrics().bg_processed.load(AtomicOrdering::Relaxed);
    let r = make_op_record(
        &pool,
        OpPayload::DeleteBlock(DeleteBlockPayload {
            block_id: BlockId::test_id("blk-m39-d"),
        }),
    )
    .await;
    mat.dispatch_op(&r).await.unwrap();
    mat.flush_foreground().await.unwrap();
    mat.flush_background().await.unwrap();
    let after_bg = mat.metrics().bg_processed.load(AtomicOrdering::Relaxed);

    // 8 rebuild tasks + 1 RemoveFtsBlock + 1 flush Barrier = 10: the full set
    // without `RebuildPageIds`, which a delete cannot need (#6522).
    assert_eq!(
        after_bg - before_bg,
        10,
        "delete_block must enqueue 8 cache rebuilds + 1 RemoveFtsBlock (+ 1 flush barrier)"
    );
}

/// `dispatch_op` on a `RestoreBlock` op must produce the full cache fan-out
/// less `RebuildPageIds` (#6522) + a per-block `ReindexBlockLinks` (#4209) +
/// an `UpdateFtsBlock` for the target, plus the flush barrier.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn dispatch_restore_block_enqueues_full_cache_rebuild_plus_fts_update() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    insert_block_direct(&pool, "BLK-M39-R", "content", "was deleted").await;
    soft_delete_block_direct(&pool, "BLK-M39-R").await;

    let before_bg = mat.metrics().bg_processed.load(AtomicOrdering::Relaxed);
    let r = make_op_record(
        &pool,
        OpPayload::RestoreBlock(RestoreBlockPayload {
            block_id: BlockId::test_id("blk-m39-r"),
            deleted_at_ref: FIXED_TS,
        }),
    )
    .await;
    mat.dispatch_op(&r).await.unwrap();
    mat.flush_foreground().await.unwrap();
    mat.flush_background().await.unwrap();
    let after_bg = mat.metrics().bg_processed.load(AtomicOrdering::Relaxed);

    // 8 rebuild tasks + 1 ReindexBlockLinks + 1 UpdateFtsBlock + 1 flush
    // Barrier = 11: the full set without `RebuildPageIds`, which a restore
    // cannot need (#6522). #4209 added the per-block link reindex — the
    // restore is the third way a block becomes linkable, and it is the only
    // member of this set that re-derives `block_links` from content rather
    // than folding it.
    assert_eq!(
        after_bg - before_bg,
        11,
        "restore_block must enqueue 8 cache rebuilds + 1 ReindexBlockLinks + \
         1 UpdateFtsBlock (+ 1 flush barrier)"
    );
}

/// `dispatch_op` on a `PurgeBlock` op must produce the full cache fan-out,
/// `RebuildPageIds` included (#6522), + a `RemoveFtsBlock` for the target,
/// plus the flush barrier.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn dispatch_purge_block_enqueues_full_cache_rebuild_plus_fts_removal() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    insert_block_direct(&pool, "BLK-M39-P", "content", "to purge").await;

    let before_bg = mat.metrics().bg_processed.load(AtomicOrdering::Relaxed);
    let r = make_op_record(
        &pool,
        OpPayload::PurgeBlock(PurgeBlockPayload {
            block_id: BlockId::test_id("blk-m39-p"),
            space_id: None,
        }),
    )
    .await;
    mat.dispatch_op(&r).await.unwrap();
    mat.flush_foreground().await.unwrap();
    mat.flush_background().await.unwrap();
    let after_bg = mat.metrics().bg_processed.load(AtomicOrdering::Relaxed);

    // 9 rebuild tasks + 1 RemoveFtsBlock + 1 flush Barrier = 11
    // (#2042 added RebuildPagesCacheCounts to the fan-out).
    assert_eq!(
        after_bg - before_bg,
        11,
        "purge_block must enqueue 9 cache rebuilds + 1 RemoveFtsBlock (+ 1 flush barrier)"
    );
}

// Regression for the materializer's `OpType::PurgeBlock` path:
// before the fix, the DELETE FROM block_tag_inherited only matched
// block_id / inherited_from, so rows whose `tag_id` column pointed at
// the purged tag were left behind and triggered FK error 787 when the
// tag row was about to be physically removed. Dispatch a PurgeBlock op
// for a soft-deleted tag that is still inherited by alive blocks and
// verify the handler commits cleanly.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn apply_op_purge_block_removes_block_tag_inherited_when_block_is_tag() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());

    // Alive ancestor (page), alive child block, alive tag.
    insert_block_direct(&pool, "M_BUG46_ANC", "page", "alive ancestor").await;
    insert_block_direct(&pool, "M_BUG46_BLK", "content", "alive child").await;
    insert_block_direct(&pool, "M_BUG46_TAG", "tag", "doomed tag").await;

    // Inheritance row keyed on the tag via `tag_id` — the column the
    // original fix missed. block_id + inherited_from point at alive
    // blocks so only `tag_id` references the soft-deleted tag.
    sqlx::query(
        "INSERT INTO block_tag_inherited (block_id, tag_id, inherited_from) VALUES (?, ?, ?)",
    )
    .bind("M_BUG46_BLK")
    .bind("M_BUG46_TAG")
    .bind("M_BUG46_ANC")
    .execute(&pool)
    .await
    .unwrap();

    // Soft-delete the tag (leaves ancestor + child alive).
    soft_delete_block_direct(&pool, "M_BUG46_TAG").await;

    // Drive a PurgeBlock op through apply_op. Before the fix this
    // returned an FK-constraint error because `block_tag_inherited.tag_id`
    // still referenced M_BUG46_TAG when the core table DELETE ran.
    let r = make_op_record(
        &pool,
        OpPayload::PurgeBlock(PurgeBlockPayload {
            block_id: BlockId::test_id("M_BUG46_TAG"),
            space_id: None,
        }),
    )
    .await;
    mat.dispatch_op(&r).await.unwrap();
    mat.flush().await.unwrap();

    // Tag is physically gone.
    let tag_exists = sqlx::query("SELECT id FROM blocks WHERE id = 'M_BUG46_TAG'")
        .fetch_optional(&pool)
        .await
        .unwrap();
    assert!(
        tag_exists.is_none(),
        "tag block must be physically removed after PurgeBlock apply_op"
    );

    // Alive ancestor + child untouched.
    let anc_exists = sqlx::query("SELECT id FROM blocks WHERE id = 'M_BUG46_ANC'")
        .fetch_optional(&pool)
        .await
        .unwrap();
    assert!(anc_exists.is_some(), "alive ancestor must remain");
    let blk_exists = sqlx::query("SELECT id FROM blocks WHERE id = 'M_BUG46_BLK'")
        .fetch_optional(&pool)
        .await
        .unwrap();
    assert!(blk_exists.is_some(), "alive child must remain");

    // Zero rows reference M_BUG46_TAG in any column of block_tag_inherited.
    let refs: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM block_tag_inherited \
         WHERE block_id = ? OR tag_id = ? OR inherited_from = ?",
    )
    .bind("M_BUG46_TAG")
    .bind("M_BUG46_TAG")
    .bind("M_BUG46_TAG")
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        refs, 0,
        "no block_tag_inherited row may reference the purged tag in any column"
    );
}

/// #3382: `fts_last_optimize_ms` firing proof.
///
/// This gauge is seeded to `now_ms` in `QueueMetrics::default`, so unlike a
/// counter it is non-zero from birth and "did it fire" really means "did it
/// ever advance past its seed". The three tests above `.store()` a value into
/// it as *setup* for the adaptive-threshold assertions and none reads it back,
/// so an optimize that silently stopped re-stamping would keep reporting
/// process-start time as though an optimize had just run. Drive the real
/// threshold crossing and require the stamp to move.
#[tokio::test]
async fn fts_optimize_restamps_fts_last_optimize_ms() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    insert_block_direct(&pool, "FTS_STAMP", "content", "stamp me").await;
    // The constructor's block-count refresh must land before we reason about
    // the adaptive threshold (see `adaptive_fts_threshold_small_corpus`).
    mat.wait_for_initial_block_count_cache().await;

    // Seed the stamp 10 s in the past: old enough that a stopped writer is
    // visible, recent enough that the hourly time-based trigger stays out of
    // it, so the 500-edit count threshold is what fires below.
    // Millis since epoch fits in u64 for millions of years; saturate on overflow.
    let now_ms = u64::try_from(
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis(),
    )
    .unwrap_or(u64::MAX);
    let seeded = now_ms - 10_000;
    mat.metrics()
        .fts_last_optimize_ms
        .store(seeded, AtomicOrdering::Relaxed);
    mat.metrics()
        .fts_edits_since_optimize
        .store(499, AtomicOrdering::Relaxed);

    let r = make_op_record(
        &pool,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: BlockId::test_id("FTS_STAMP"),
            to_text: "edited-500".into(),
            prev_edit: None,
            prior_text: None,
        }),
    )
    .await;
    dispatch_content_edit(&mat, &r);

    let stamped = mat
        .metrics()
        .fts_last_optimize_ms
        .load(AtomicOrdering::Relaxed);
    assert!(
        stamped > seeded,
        "crossing the FTS-optimize threshold must re-stamp fts_last_optimize_ms; \
         it still reads the seeded {seeded}"
    );

    mat.flush_background().await.unwrap();
}

// ======================================================================
// #3296 gap 2 — the UNHINTED `edit_block` fan-out must reindex FTS
// references, because that is the fan-out UNDO/REDO takes.
// ======================================================================

/// The `fts_blocks.stripped` text currently indexed for `block_id`.
async fn stripped_fts_text(pool: &SqlitePool, block_id: &str) -> String {
    // dynamic-sql: test-only read-back of the FTS shadow table.
    sqlx::query_scalar::<_, String>("SELECT stripped FROM fts_blocks WHERE block_id = ?")
        .bind(block_id)
        .fetch_one(pool)
        .await
        .expect("fts_blocks row for the referencing block")
}

/// Run PRODUCTION's whole background fan-out for an `edit_block` on `block_id`
/// with the given `block_type_hint` — the real dispatch table, not a
/// hand-picked task list, so a task the table forgets is a task this driver
/// does not run.
async fn drive_edit_block_fan_out(pool: &SqlitePool, block_id: &str, hint: Option<&str>) {
    let record = fake_op_record("edit_block", &format!(r#"{{"block_id":"{block_id}"}}"#));
    for task in invalidations_for_op(&record, hint, None).unwrap() {
        handle_background_task(pool, &task, None, None)
            .await
            .unwrap_or_else(|e| panic!("background task {task:?} failed: {e}"));
    }
}

/// #3296: rename a tag, then UNDO the rename, driving each step through the
/// fan-out production actually uses for it — and assert the referencing
/// block's FTS text follows BOTH ways.
///
/// The forward rename goes through `edit_block_inner` →
/// `enqueue_edit_background(record, "tag")`, i.e. `block_type_hint =
/// Some("tag")`. The UNDO goes through `revert_ops_inner` (and the two other
/// revert sites in `commands/history.rs`), which enqueue the reverse op via the
/// UNHINTED `CommandTx::enqueue_background` → `Materializer::dispatch_background`
/// → `enqueue_background_tasks(record, None, None)`. Remote replay and boot
/// take the same unhinted path; inbound sync enqueues its own reference
/// reindex (#5241, pinned below).
///
/// `agaric_store::fts::reindex_fts_references` is the ONLY thing that
/// re-resolves a referencing block's inline `#[ULID]` token to the tag's
/// current human-readable name — the unconditional `UpdateFtsBlock` refreshes
/// the renamed block's OWN row and nothing else. So a fan-out that omits
/// `ReindexFtsReferences` leaves every referencing block indexed under the name
/// the user just undid: searching the restored name misses them, searching the
/// undone name still matches them, and it survives restart.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_of_a_tag_rename_reindexes_fts_references_3296() {
    let (pool, _dir) = test_pool().await;

    // 26-char ULID-shaped ids so the `#[ULID]` TAG_REF regex matches.
    let tag_id = "01AAAAAAAAAAAAAAAAAAAA3296";
    let blk_id = "01AAAAAAAAAAAAAAAAAAB3296A";
    insert_block_direct(&pool, tag_id, "tag", "project").await;
    insert_block_direct(
        &pool,
        blk_id,
        "content",
        &format!("notes about #[{tag_id}]"),
    )
    .await;
    sqlx::query("INSERT INTO block_tags (block_id, tag_id) VALUES (?, ?)")
        .bind(blk_id)
        .bind(tag_id)
        .execute(&pool)
        .await
        .unwrap();

    // Index the referencing block once, so there is a resolved name to go stale.
    handle_background_task(
        &pool,
        &MaterializeTask::UpdateFtsBlock {
            block_id: StdArc::from(blk_id),
        },
        None,
        None,
    )
    .await
    .unwrap();
    let indexed = stripped_fts_text(&pool, blk_id).await;
    assert!(
        indexed.contains("project") && !indexed.contains("projects"),
        "fixture precondition: the referencing block must be indexed under the \
         ORIGINAL tag name, got {indexed:?}"
    );

    // --- forward rename: the HINTED fan-out (`enqueue_edit_background`) ---
    sqlx::query("UPDATE blocks SET content = 'projects' WHERE id = ?")
        .bind(tag_id)
        .execute(&pool)
        .await
        .unwrap();
    drive_edit_block_fan_out(&pool, tag_id, Some("tag")).await;
    let renamed = stripped_fts_text(&pool, blk_id).await;
    assert!(
        renamed.contains("projects"),
        "control: the Some(\"tag\") arm DOES enqueue ReindexFtsReferences, so the \
         referencing block must pick the new name up, got {renamed:?}"
    );

    // --- undo: the UNHINTED fan-out (`CommandTx::enqueue_background`) ---
    sqlx::query("UPDATE blocks SET content = 'project' WHERE id = ?")
        .bind(tag_id)
        .execute(&pool)
        .await
        .unwrap();
    drive_edit_block_fan_out(&pool, tag_id, None).await;
    let undone = stripped_fts_text(&pool, blk_id).await;
    assert!(
        !undone.contains("projects"),
        "#3296: undoing a tag rename must re-resolve every REFERENCING block's \
         FTS text — the no-hint edit_block fan-out omitted ReindexFtsReferences, \
         so fts_blocks.stripped still holds the post-rename name after the undo. \
         got {undone:?}"
    );
    assert!(
        undone.contains("project"),
        "the referencing block must be indexed under the RESTORED tag name after \
         the undo, got {undone:?}"
    );
}

// ======================================================================
// #5241 — a peer's page / tag rename must reach the FTS rows of the blocks
// that reference it, not only the renamed block's own row.
// ======================================================================

/// The `block_id`s FTS answers `query` with, sorted.
async fn fts_hits(pool: &SqlitePool, query: &str) -> Vec<String> {
    // dynamic-sql: test-only read-back of the FTS index.
    let mut ids: Vec<String> =
        sqlx::query_scalar::<_, String>("SELECT block_id FROM fts_blocks WHERE fts_blocks MATCH ?")
            .bind(query)
            .fetch_all(pool)
            .await
            .expect("fts_blocks MATCH");
    ids.sort();
    ids
}

/// Drive the inbound-sync fan-out for `changed` as a session does after
/// `apply_remote` projected the rows, and wait for everything it enqueued.
async fn drive_inbound_sync_fan_out(mat: &Materializer, changed: &[&str]) {
    let changed: Vec<BlockId> = changed.iter().map(|id| BlockId::test_id(id)).collect();
    mat.enqueue_inbound_sync_rebuilds(&changed, &[])
        .await
        .expect("enqueue inbound sync rebuilds");
    mat.flush_inbound_rebuild_debounce().await;
}

/// A peer renames a page. The rename reaches this device as the page's row
/// (already projected by `apply_remote`) plus `enqueue_inbound_sync_rebuilds`
/// for it — which refreshed only the page's own FTS row, so a block linking
/// the page stayed searchable under the old title and not the new one.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn inbound_page_rename_reindexes_the_referencing_blocks_5241() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    // 26-char ULID-shaped ids so the `[[ULID]]` PAGE_LINK regex matches.
    let page_id = "01AAAAAAAAAAAAAAAAAAPG5241";
    let note_id = "01AAAAAAAAAAAAAAAAAANT5241";
    insert_block_direct(&pool, page_id, "page", "Old Title").await;
    insert_block_direct(&pool, note_id, "content", &format!("see [[{page_id}]]")).await;
    // The link row and both FTS rows, as the import that brought them left them.
    drive_inbound_sync_fan_out(&mat, &[page_id, note_id]).await;
    assert_eq!(
        fts_hits(&pool, "Old Title").await,
        vec![note_id.to_string(), page_id.to_string()],
        "precondition: the referencing block is indexed under the original title"
    );

    // The peer's rename: `apply_remote` projects the page's row, then fans out.
    sqlx::query("UPDATE blocks SET content = 'New Title' WHERE id = ?")
        .bind(page_id)
        .execute(&pool)
        .await
        .unwrap();
    drive_inbound_sync_fan_out(&mat, &[page_id]).await;

    assert_eq!(
        fts_hits(&pool, "New Title").await,
        vec![note_id.to_string(), page_id.to_string()],
        "#5241: the block linking the renamed page must be found under the new title"
    );
    assert_eq!(
        fts_hits(&pool, "Old Title").await,
        Vec::<String>::new(),
        "#5241: nothing may still answer to the old title"
    );
    mat.shutdown();
}

/// The tag half of #5241: a block carrying the renamed tag (a `block_tags`
/// row, the way a tagged block references a tag) follows the rename.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn inbound_tag_rename_reindexes_the_tagged_blocks_5241() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let tag_id = "01AAAAAAAAAAAAAAAAAATG5241";
    let note_id = "01AAAAAAAAAAAAAAAAAAN25241";
    insert_block_direct(&pool, tag_id, "tag", "alpha").await;
    insert_block_direct(
        &pool,
        note_id,
        "content",
        &format!("notes about #[{tag_id}]"),
    )
    .await;
    insert_block_tag(&pool, note_id, tag_id).await;
    drive_inbound_sync_fan_out(&mat, &[tag_id, note_id]).await;
    assert_eq!(
        fts_hits(&pool, "alpha").await,
        vec![note_id.to_string(), tag_id.to_string()],
        "precondition: the tagged block is indexed under the original tag name"
    );

    sqlx::query("UPDATE blocks SET content = 'omega' WHERE id = ?")
        .bind(tag_id)
        .execute(&pool)
        .await
        .unwrap();
    drive_inbound_sync_fan_out(&mat, &[tag_id]).await;

    assert_eq!(
        fts_hits(&pool, "omega").await,
        vec![note_id.to_string(), tag_id.to_string()],
        "#5241: the tagged block must be found under the new tag name"
    );
    assert_eq!(
        fts_hits(&pool, "alpha").await,
        Vec::<String>::new(),
        "#5241: nothing may still answer to the old tag name"
    );
    mat.shutdown();
}

// ======================================================================
// #6277 B3 — a `((ULID))` indexes as its target's first line, so an edit to
// the target re-strips the blocks that reference it, locally and from a peer.
// ======================================================================

/// A target block, and a note that references it, both indexed.
async fn seed_block_ref(mat: &Materializer, pool: &SqlitePool, target: &str, note: &str) {
    insert_block_direct(pool, target, "content", "Plan first\nbody").await;
    insert_block_direct(pool, note, "content", &format!("see (({target}))")).await;
    drive_inbound_sync_fan_out(mat, &[target, note]).await;
    assert_eq!(
        stripped_fts_text(pool, note).await,
        "see Plan first",
        "precondition: the note is indexed under the target's first line"
    );
}

async fn edit_first_line(pool: &SqlitePool, target: &str) {
    sqlx::query("UPDATE blocks SET content = 'Goal first\nbody' WHERE id = ?")
        .bind(target)
        .execute(pool)
        .await
        .unwrap();
}

/// A local edit takes the `Some("content")` fan-out `edit_block_inner` passes
/// for a content block.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn editing_a_block_ref_target_re_strips_the_ref_6277() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let target = "01AAAAAAAAAAAAAAAAAATR6277";
    let note = "01AAAAAAAAAAAAAAAAAANT6277";
    seed_block_ref(&mat, &pool, target, note).await;

    edit_first_line(&pool, target).await;
    drive_edit_block_fan_out(&pool, target, Some("content")).await;

    assert_eq!(stripped_fts_text(&pool, note).await, "see Goal first");
    mat.shutdown();
}

/// A peer's edit reaches this device through the inbound-sync fan-out.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn inbound_block_ref_target_edit_re_strips_the_ref_6277() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let target = "01AAAAAAAAAAAAAAAAAATS6277";
    let note = "01AAAAAAAAAAAAAAAAAANS6277";
    seed_block_ref(&mat, &pool, target, note).await;

    edit_first_line(&pool, target).await;
    drive_inbound_sync_fan_out(&mat, &[target]).await;

    assert_eq!(stripped_fts_text(&pool, note).await, "see Goal first");
    mat.shutdown();
}

/// A note that arrives before its target has only a `block_links_unresolved`
/// edge; the target's arrival must still re-strip it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_arriving_block_ref_target_re_strips_the_ref_6277() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let target = "01AAAAAAAAAAAAAAAAAATU6277";
    let note = "01AAAAAAAAAAAAAAAAAANU6277";
    insert_block_direct(&pool, note, "content", &format!("see (({target}))")).await;
    drive_inbound_sync_fan_out(&mat, &[note]).await;
    assert_eq!(
        stripped_fts_text(&pool, note).await,
        "see ",
        "precondition: a missing target strips to nothing"
    );

    insert_block_direct(&pool, target, "content", "Plan first\nbody").await;
    drive_inbound_sync_fan_out(&mat, &[target]).await;

    assert_eq!(stripped_fts_text(&pool, note).await, "see Plan first");
    mat.shutdown();
}

/// #6843: a purge takes the target's first line out of its referrers' index
/// text, here through an applied `PurgeBlock`. The target sits under the
/// purged root, so the referrers are looked up for the whole subtree.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_applied_purge_strips_the_target_from_the_ref_6843() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let root = "01AAAAAAAAAAAAAAAAAAR06843";
    let target = "01AAAAAAAAAAAAAAAAAATP6843";
    let note = "01AAAAAAAAAAAAAAAAAANP6843";
    insert_block_direct(&pool, root, "content", "root").await;
    seed_block_ref(&mat, &pool, target, note).await;
    sqlx::query("UPDATE blocks SET parent_id = ? WHERE id = ?")
        .bind(root)
        .bind(target)
        .execute(&pool)
        .await
        .unwrap();
    soft_delete_block_direct(&pool, root).await;

    let purge = make_op_record(
        &pool,
        OpPayload::PurgeBlock(PurgeBlockPayload {
            block_id: BlockId::test_id(root),
            space_id: None,
        }),
    )
    .await;
    mat.dispatch_op(&purge).await.unwrap();
    mat.flush().await.unwrap();

    assert_eq!(stripped_fts_text(&pool, note).await, "see ");
    mat.shutdown();
}

// ======================================================================
// #4733 — the delete/restore cohort must move OUT OF and BACK INTO
// `fts_blocks` as a whole, not one seed at a time.
// ======================================================================

/// Every `block_id` currently in the index, sorted.
async fn fts_indexed_ids(pool: &SqlitePool) -> Vec<String> {
    // dynamic-sql: test-only read-back of the FTS shadow table.
    let mut ids: Vec<String> = sqlx::query_scalar::<_, String>("SELECT block_id FROM fts_blocks")
        .fetch_all(pool)
        .await
        .expect("read fts_blocks");
    ids.sort();
    ids
}

/// A child block, so the fixture has a real `parent_id` chain to cascade
/// down (`insert_block_direct` only makes roots).
async fn insert_child_block(pool: &SqlitePool, id: &str, parent_id: &str, content: &str) {
    // dynamic-sql: test-only fixture seed (not a production query path).
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id) VALUES (?, 'content', ?, ?)",
    )
    .bind(id)
    .bind(content)
    .bind(parent_id)
    .execute(pool)
    .await
    .expect("seed a child block");
}

/// The `deleted_at` a cascade stamped on `block_id`, or `None` while it is live.
async fn tombstone_of(pool: &SqlitePool, block_id: &str) -> Option<i64> {
    // dynamic-sql: test-only read-back.
    sqlx::query_scalar::<_, Option<i64>>("SELECT deleted_at FROM blocks WHERE id = ?")
        .bind(block_id)
        .fetch_one(pool)
        .await
        .expect("read deleted_at")
}

/// P → C → G, plus an unrelated sibling root. The tests drive `dispatch_op`
/// (the remote / replay shape: `ApplyOp` → `apply_op` and its post-commit
/// fan-out) or `BatchApplyOps`; the LOCAL command sites are covered beside
/// the commands themselves (`commands::blocks::crud`).
async fn subtree_fixture(pool: &SqlitePool) {
    insert_block_direct(pool, "FTS-COHORT-P", "content", "parent body").await;
    insert_child_block(pool, "FTS-COHORT-C", "FTS-COHORT-P", "child body").await;
    insert_child_block(pool, "FTS-COHORT-G", "FTS-COHORT-C", "grandchild body").await;
    insert_block_direct(pool, "FTS-COHORT-X", "content", "unrelated body").await;
    agaric_store::fts::rebuild_fts_index(pool)
        .await
        .expect("seed the index the way boot does");
}

/// **#4733, the removal half.** Deleting a parent tombstones two nested
/// descendants, and every one of them must leave `fts_blocks`.
///
/// The delete arm emits `RemoveFtsBlock` for the seed ALONE and no
/// `RebuildFtsIndex` follows (it is not a member of
/// `FULL_CACHE_REBUILD_TASKS`), so before the post-commit cohort fan-out
/// `FTS-COHORT-C` and `FTS-COHORT-G` kept their rows until the next boot —
/// paying trigram index size and skewing bm25 corpus statistics for every
/// live search.
///
/// The row set, not a search result, is the observable: every search read
/// inner-joins `blocks` and filters `deleted_at IS NULL`
/// (`fts/search/fetch.rs`, `fts/toggle_filter.rs`), so the retained rows
/// were unreachable and no search assertion here could fail before the fix.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delete_of_a_subtree_de_indexes_every_descendant_4733() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    subtree_fixture(&pool).await;
    assert_eq!(
        fts_indexed_ids(&pool).await,
        vec![
            "FTS-COHORT-C".to_owned(),
            "FTS-COHORT-G".to_owned(),
            "FTS-COHORT-P".to_owned(),
            "FTS-COHORT-X".to_owned(),
        ],
        "the fixture must start fully indexed, or the delete has nothing to remove"
    );

    let r = make_op_record(
        &pool,
        OpPayload::DeleteBlock(DeleteBlockPayload {
            block_id: BlockId::test_id("fts-cohort-p"),
        }),
    )
    .await;
    mat.dispatch_op(&r).await.unwrap();
    mat.flush_foreground().await.unwrap();
    mat.flush_background().await.unwrap();

    // The cascade really ran: without this the row assertion below could
    // pass on a fixture where nothing was ever deleted.
    assert!(
        tombstone_of(&pool, "FTS-COHORT-G").await.is_some(),
        "the delete must have cascaded to the grandchild"
    );
    assert_eq!(
        fts_indexed_ids(&pool).await,
        vec!["FTS-COHORT-X".to_owned()],
        "only the untouched sibling may keep its row"
    );
}

/// **#4733, the `MoveBlock` tail — the third cascade.** A remote move can
/// un-delete a subtree without any `RestoreBlock` op existing, and its rows
/// have to come back with it.
///
/// The merge #4204/#4188/#4390 exist for: device A deletes P (cascading to C
/// and G) while device B moves C under a live root. Replaying both,
/// `unsweep_inherited_cohort_after_move` clears C's and G's INHERITED
/// tombstone — they are live and visible in the tree again. But the
/// `OpType::MoveBlock` arm of `invalidations_for_op` enqueues no FTS task at
/// all, deliberately: before #4733 the rule was "a tombstoned block may keep
/// its row, search filters `deleted_at` at read time", so there was nothing to
/// repair. Once the delete started REMOVING those rows, that same silence left
/// C and G live and unfindable until the next boot rebuild.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_un_sweeping_move_re_indexes_the_subtree_it_revived_4733() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    subtree_fixture(&pool).await;

    let del = make_op_record(
        &pool,
        OpPayload::DeleteBlock(DeleteBlockPayload {
            block_id: BlockId::test_id("fts-cohort-p"),
        }),
    )
    .await;
    mat.dispatch_op(&del).await.unwrap();
    mat.flush_foreground().await.unwrap();
    mat.flush_background().await.unwrap();
    assert_eq!(
        fts_indexed_ids(&pool).await,
        vec!["FTS-COHORT-X".to_owned()],
        "seed: the delete took the whole cohort out of the index"
    );

    // Device B's move, replayed after A's delete: C leaves the tombstoned
    // chain for a live root, so the tail un-sweeps C and G.
    let mv = make_op_record(
        &pool,
        OpPayload::MoveBlock(MoveBlockPayload {
            block_id: BlockId::test_id("fts-cohort-c"),
            new_parent_id: Some(BlockId::test_id("fts-cohort-x")),
            new_position: 0,
            new_index: Some(0),
            prior: None,
        }),
    )
    .await;
    mat.dispatch_op(&mv).await.unwrap();
    mat.flush_foreground().await.unwrap();
    mat.flush_background().await.unwrap();

    // The un-sweep really ran: without this the row assertion could pass on a
    // move that never crossed the live/tombstoned line at all.
    assert!(
        tombstone_of(&pool, "FTS-COHORT-G").await.is_none(),
        "the un-sweep must have revived the grandchild too"
    );
    assert_eq!(
        fts_indexed_ids(&pool).await,
        vec![
            "FTS-COHORT-C".to_owned(),
            "FTS-COHORT-G".to_owned(),
            "FTS-COHORT-X".to_owned(),
        ],
        "a block the move brought back to life must be findable again; P stays \
         deleted and stays out"
    );
}

/// **#4733, the `MoveBlock` tail's other direction.** The mirror of the test
/// above, and the reason one list covers both: `sweep_move_under_tombstoned_ancestor`
/// tombstones a LIVE subtree moved under a tombstoned ancestor, so its rows
/// must GO — the same op type, the same silence from `invalidations_for_op`,
/// the opposite obligation. `reindex_fts_for_ids` re-derives membership per id
/// rather than assuming a direction, which is what lets one pass serve both.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_sweeping_move_de_indexes_the_subtree_it_buried_4733() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    subtree_fixture(&pool).await;

    let del = make_op_record(
        &pool,
        OpPayload::DeleteBlock(DeleteBlockPayload {
            block_id: BlockId::test_id("fts-cohort-p"),
        }),
    )
    .await;
    mat.dispatch_op(&del).await.unwrap();
    mat.flush_foreground().await.unwrap();
    mat.flush_background().await.unwrap();

    // X is live and indexed; moving it under the tombstoned P sweeps it into
    // P's trash cohort.
    let mv = make_op_record(
        &pool,
        OpPayload::MoveBlock(MoveBlockPayload {
            block_id: BlockId::test_id("fts-cohort-x"),
            new_parent_id: Some(BlockId::test_id("fts-cohort-p")),
            new_position: 0,
            new_index: Some(0),
            prior: None,
        }),
    )
    .await;
    mat.dispatch_op(&mv).await.unwrap();
    mat.flush_foreground().await.unwrap();
    mat.flush_background().await.unwrap();

    assert!(
        tombstone_of(&pool, "FTS-COHORT-X").await.is_some(),
        "the sweep must have tombstoned the moved block"
    );
    assert_eq!(
        fts_indexed_ids(&pool).await,
        Vec::<String>::new(),
        "a block the move buried owes no row either"
    );
}

/// **#4733, the restoring half.** Restoring the same seed must put every
/// descendant back: the removal above is what creates the obligation, so
/// leaving this arm alone would trade an oversized index for an
/// unsearchable one.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_of_a_subtree_re_indexes_every_descendant_4733() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    subtree_fixture(&pool).await;

    let del = make_op_record(
        &pool,
        OpPayload::DeleteBlock(DeleteBlockPayload {
            block_id: BlockId::test_id("fts-cohort-p"),
        }),
    )
    .await;
    mat.dispatch_op(&del).await.unwrap();
    mat.flush_foreground().await.unwrap();
    mat.flush_background().await.unwrap();
    let deleted_at_ref = tombstone_of(&pool, "FTS-COHORT-P")
        .await
        .expect("the seed is tombstoned");

    let res = make_op_record(
        &pool,
        OpPayload::RestoreBlock(RestoreBlockPayload {
            block_id: BlockId::test_id("fts-cohort-p"),
            deleted_at_ref,
        }),
    )
    .await;
    mat.dispatch_op(&res).await.unwrap();
    mat.flush_foreground().await.unwrap();
    mat.flush_background().await.unwrap();

    assert!(
        tombstone_of(&pool, "FTS-COHORT-G").await.is_none(),
        "the restore must have reached the grandchild"
    );
    assert_eq!(
        fts_indexed_ids(&pool).await,
        vec![
            "FTS-COHORT-C".to_owned(),
            "FTS-COHORT-G".to_owned(),
            "FTS-COHORT-P".to_owned(),
            "FTS-COHORT-X".to_owned(),
        ],
        "every restored block must be searchable again"
    );
}

/// **#4733, the ancestor chain.** Restoring a NESTED member un-deletes the
/// contiguous tombstoned ancestors above it (#1884). Those are live blocks
/// with content the delete de-indexed, and only a walk that goes UP as well
/// as down puts them back — the seed-only `UpdateFtsBlock` reaches neither.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restore_of_a_nested_block_re_indexes_its_un_deleted_ancestors_4733() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    subtree_fixture(&pool).await;

    let del = make_op_record(
        &pool,
        OpPayload::DeleteBlock(DeleteBlockPayload {
            block_id: BlockId::test_id("fts-cohort-p"),
        }),
    )
    .await;
    mat.dispatch_op(&del).await.unwrap();
    mat.flush_foreground().await.unwrap();
    mat.flush_background().await.unwrap();
    let deleted_at_ref = tombstone_of(&pool, "FTS-COHORT-G")
        .await
        .expect("the grandchild is tombstoned");

    // Restore the GRANDCHILD, not the seed.
    let res = make_op_record(
        &pool,
        OpPayload::RestoreBlock(RestoreBlockPayload {
            block_id: BlockId::test_id("fts-cohort-g"),
            deleted_at_ref,
        }),
    )
    .await;
    mat.dispatch_op(&res).await.unwrap();
    mat.flush_foreground().await.unwrap();
    mat.flush_background().await.unwrap();

    // The #1884 upward un-delete is what makes this test about ancestors;
    // assert it rather than assume it.
    assert!(
        tombstone_of(&pool, "FTS-COHORT-P").await.is_none(),
        "the restore must have un-deleted the ancestor chain (#1884)"
    );
    assert_eq!(
        fts_indexed_ids(&pool).await,
        vec![
            "FTS-COHORT-C".to_owned(),
            "FTS-COHORT-G".to_owned(),
            "FTS-COHORT-P".to_owned(),
            "FTS-COHORT-X".to_owned(),
        ],
        "an un-deleted ancestor is live and must be searchable"
    );
}

/// **#4733, the batch path.** `handle_foreground_task`'s `BatchApplyOps` arm
/// does not route through `apply_op`; it runs its own post-commit fan-out
/// loop, and it is the arm inbound sync delivers through — so both halves
/// need their own call there (the #4285 link repair's batch test, mirrored).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_batched_delete_and_restore_move_the_whole_cohort_4733() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    subtree_fixture(&pool).await;

    let del = make_op_record(
        &pool,
        OpPayload::DeleteBlock(DeleteBlockPayload {
            block_id: BlockId::test_id("fts-cohort-p"),
        }),
    )
    .await;
    mat.enqueue_foreground(MaterializeTask::BatchApplyOps(StdArc::new(vec![del])))
        .await
        .unwrap();
    mat.flush().await.unwrap();
    let deleted_at_ref = tombstone_of(&pool, "FTS-COHORT-G")
        .await
        .expect("the batch delete must have cascaded to the grandchild");
    assert_eq!(
        fts_indexed_ids(&pool).await,
        vec!["FTS-COHORT-X".to_owned()],
        "BatchApplyOps: only the untouched sibling may keep its row"
    );

    // Restore the GRANDCHILD so the ancestor chain is exercised on this arm too.
    let res = make_op_record(
        &pool,
        OpPayload::RestoreBlock(RestoreBlockPayload {
            block_id: BlockId::test_id("fts-cohort-g"),
            deleted_at_ref,
        }),
    )
    .await;
    mat.enqueue_foreground(MaterializeTask::BatchApplyOps(StdArc::new(vec![res])))
        .await
        .unwrap();
    mat.flush().await.unwrap();
    assert!(
        tombstone_of(&pool, "FTS-COHORT-P").await.is_none(),
        "the batch restore must have un-deleted the ancestor chain (#1884)"
    );
    assert_eq!(
        fts_indexed_ids(&pool).await,
        vec![
            "FTS-COHORT-C".to_owned(),
            "FTS-COHORT-G".to_owned(),
            "FTS-COHORT-P".to_owned(),
            "FTS-COHORT-X".to_owned(),
        ],
        "BatchApplyOps: the restored block and its un-deleted ancestors must be searchable"
    );
}
