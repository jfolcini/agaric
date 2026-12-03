//! `set_canvas_properties` (#7214): a canvas page's marker and its cards'
//! place, shape, colour and connectors, written in one transaction.

use super::prelude::*;

const EDGE: &str = "canvas_edge_01J7214CANVASTARGET000000001";

fn set(block: &BlockId, key: &str, value: &str) -> CanvasWrite {
    CanvasWrite {
        block_id: block.clone(),
        key: key.into(),
        value: Some(value.into()),
    }
}

fn delete(block: &BlockId, key: &str) -> CanvasWrite {
    CanvasWrite {
        block_id: block.clone(),
        key: key.into(),
        value: None,
    }
}

async fn prop(pool: &SqlitePool, block: &BlockId, key: &str) -> Option<String> {
    get_property_inner(pool, block, key)
        .await
        .unwrap()
        .map(|row| row.value_text.expect("canvas values are text"))
}

async fn op_count(pool: &SqlitePool) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM op_log")
        .fetch_one(pool)
        .await
        .unwrap()
}

/// A page with two cards.
async fn board(pool: &SqlitePool, mat: &Materializer) -> [BlockId; 3] {
    let page = space_page(pool, mat).await;
    let a = append_child(pool, mat, &page, "card a").await;
    let b = append_child(pool, mat, &page, "card b").await;
    settle(mat).await;
    [page, a, b]
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_canvas_properties_writes_every_key_kind_in_one_seq_range() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let [page, a, _b] = board(&pool, &mat).await;
    let writes = vec![
        set(&page, "canvas", "true"),
        set(&a, "canvas_rect", "[0,0,240,120]"),
        set(&a, "canvas_shape", "ellipse"),
        set(&a, "canvas_color", "blue"),
        set(&a, EDGE, r#"{"line":"dashed"}"#),
    ];

    let resp = capture_op_refs(set_canvas_properties_inner(
        &pool,
        DEV,
        &mat,
        writes.clone(),
    ))
    .await
    .unwrap();
    settle(&mat).await;

    assert_eq!(prop(&pool, &page, "canvas").await.as_deref(), Some("true"));
    assert_eq!(
        prop(&pool, &a, "canvas_rect").await.as_deref(),
        Some("[0,0,240,120]")
    );
    assert_eq!(
        prop(&pool, &a, "canvas_shape").await.as_deref(),
        Some("ellipse")
    );
    assert_eq!(
        prop(&pool, &a, "canvas_color").await.as_deref(),
        Some("blue")
    );
    assert_eq!(
        prop(&pool, &a, EDGE).await.as_deref(),
        Some(r#"{"line":"dashed"}"#)
    );
    assert_eq!(resp.op_refs.len(), 5, "one op per write");
    let first = resp.op_refs[0].seq;
    for (i, (r, write)) in resp.op_refs.iter().zip(&writes).enumerate() {
        assert_eq!(r.device_id, DEV, "ref {i} is this device's");
        assert_eq!(
            r.seq,
            first + i64::try_from(i).unwrap(),
            "ref {i} continues one seq range"
        );
        let (op_type, block_id, key): (String, Option<String>, String) = sqlx::query_as(
            "SELECT op_type, block_id, json_extract(payload, '$.key') FROM op_log \
             WHERE device_id = ? AND seq = ?",
        )
        .bind(&r.device_id)
        .bind(r.seq)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(op_type, "set_property", "ref {i} names a set_property op");
        assert_eq!(
            block_id.as_deref(),
            Some(write.block_id.as_str()),
            "ref {i} names write {i}'s block (request order)"
        );
        assert_eq!(key, write.key, "ref {i} names write {i}'s key");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_canvas_properties_refuses_an_empty_or_oversize_list() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let [_page, a, _b] = board(&pool, &mat).await;
    let before = op_count(&pool).await;

    let empty = set_canvas_properties_inner(&pool, DEV, &mat, vec![]).await;
    assert!(
        matches!(empty, Err(AppError::Validation { .. })),
        "an empty list is refused: {empty:?}"
    );

    let over = vec![set(&a, "canvas_color", "blue"); pagination::MAX_BATCH_BLOCK_IDS + 1];
    let err = set_canvas_properties_inner(&pool, DEV, &mat, over)
        .await
        .unwrap_err();
    assert_eq!(
        err.to_string(),
        format!(
            "Validation error: writes length {} exceeds maximum {}",
            pagination::MAX_BATCH_BLOCK_IDS + 1,
            pagination::MAX_BATCH_BLOCK_IDS
        ),
        "an oversize list is refused with the cap's message"
    );
    assert_eq!(
        prop(&pool, &a, "canvas_color").await,
        None,
        "nothing written"
    );
    assert_eq!(op_count(&pool).await, before, "no op appended");
}

/// A key on the wrong kind of block, or a key that is not a canvas's, fails
/// the whole call, the valid write before it included.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_canvas_properties_refuses_a_key_on_the_wrong_block_kind_or_not_a_canvas_key() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let [page, a, b] = board(&pool, &mat).await;
    let gone = BlockId::from("01HZZZZZZZZZZZZZZZZZZZZZZZ");
    let before = op_count(&pool).await;

    for (case, bad) in [
        (
            "a key that is not a canvas's on a missing block",
            set(&gone, "status", "x"),
        ),
        (
            "a card key on a page",
            set(&page, "canvas_rect", "[0,0,1,1]"),
        ),
        ("a connector on a page", set(&page, EDGE, "{}")),
        ("the marker on a content block", set(&b, "canvas", "true")),
        ("a key that is not a canvas's", set(&b, "status", "done")),
        (
            "a removal of a key that is not a canvas's",
            delete(&b, "status"),
        ),
    ] {
        let result = set_canvas_properties_inner(
            &pool,
            DEV,
            &mat,
            vec![set(&a, "canvas_color", "blue"), bad],
        )
        .await;
        assert!(
            matches!(result, Err(AppError::Validation { code: None, .. })),
            "{case} is an uncoded validation error: {result:?}"
        );
        assert_eq!(
            prop(&pool, &a, "canvas_color").await,
            None,
            "{case}: the valid write before it is not kept"
        );
    }
    assert_eq!(prop(&pool, &page, "canvas_rect").await, None);
    assert_eq!(prop(&pool, &b, "canvas").await, None);
    assert_eq!(prop(&pool, &b, "status").await, None);
    assert_eq!(op_count(&pool).await, before, "no op appended");
}

/// A write the property layer refuses part-way (a connector key past 64
/// characters) rolls back every write before it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_canvas_properties_rolls_back_every_write_when_one_is_refused() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let [page, a, b] = board(&pool, &mat).await;
    let before = op_count(&pool).await;
    let too_long = format!("canvas_edge_{}", "A".repeat(60));

    let result = set_canvas_properties_inner(
        &pool,
        DEV,
        &mat,
        vec![
            set(&page, "canvas", "true"),
            set(&a, "canvas_rect", "[0,0,240,120]"),
            set(&b, &too_long, "{}"),
            set(&b, "canvas_rect", "[300,0,240,120]"),
        ],
    )
    .await;

    assert!(
        matches!(result, Err(AppError::Validation { .. })),
        "the over-long key is refused: {result:?}"
    );
    assert_eq!(
        prop(&pool, &page, "canvas").await,
        None,
        "marker rolled back"
    );
    assert_eq!(
        prop(&pool, &a, "canvas_rect").await,
        None,
        "rect rolled back"
    );
    assert_eq!(prop(&pool, &b, "canvas_rect").await, None, "never written");
    assert_eq!(op_count(&pool).await, before, "no op appended");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_canvas_properties_skips_a_missing_or_trashed_block_and_writes_the_rest() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let [_page, a, b] = board(&pool, &mat).await;
    set_canvas_properties_inner(&pool, DEV, &mat, vec![set(&b, "canvas_rect", "[0,0,9,9]")])
        .await
        .unwrap();
    delete_block_inner(&pool, DEV, &mat, b.clone())
        .await
        .unwrap();
    settle(&mat).await;
    let gone = BlockId::from("01HZZZZZZZZZZZZZZZZZZZZZZZ");
    let before = op_count(&pool).await;

    let resp = capture_op_refs(set_canvas_properties_inner(
        &pool,
        DEV,
        &mat,
        vec![
            set(&gone, "canvas_rect", "[0,0,1,1]"),
            set(&b, "canvas_rect", "[0,0,2,2]"),
            delete(&b, "canvas_rect"),
            set(&a, "canvas_rect", "[0,0,3,3]"),
        ],
    ))
    .await
    .unwrap();

    assert_eq!(resp.op_refs.len(), 1, "only the live card is written");
    assert_eq!(op_count(&pool).await, before + 1);
    assert_eq!(
        prop(&pool, &a, "canvas_rect").await.as_deref(),
        Some("[0,0,3,3]")
    );
    assert_eq!(
        prop(&pool, &b, "canvas_rect").await.as_deref(),
        Some("[0,0,9,9]"),
        "trashed: neither set nor removed"
    );

    let all_skipped = capture_op_refs(set_canvas_properties_inner(
        &pool,
        DEV,
        &mat,
        vec![set(&gone, "canvas_rect", "[0,0,1,1]")],
    ))
    .await
    .unwrap();
    assert_eq!(
        all_skipped.op_refs.len(),
        0,
        "an all-skipped batch has no refs"
    );
    assert_eq!(op_count(&pool).await, before + 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn set_canvas_properties_deletes_a_held_key_and_appends_nothing_for_an_absent_one() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let [_page, a, b] = board(&pool, &mat).await;
    set_canvas_properties_inner(&pool, DEV, &mat, vec![set(&a, EDGE, "{}")])
        .await
        .unwrap();
    settle(&mat).await;
    let before = op_count(&pool).await;

    let resp = capture_op_refs(set_canvas_properties_inner(
        &pool,
        DEV,
        &mat,
        vec![
            delete(&b, EDGE),
            delete(&a, EDGE),
            delete(&a, "canvas_color"),
        ],
    ))
    .await
    .unwrap();
    settle(&mat).await;

    assert_eq!(resp.op_refs.len(), 1, "only the held connector is deleted");
    assert_eq!(op_count(&pool).await, before + 1);
    let op_type: String =
        sqlx::query_scalar("SELECT op_type FROM op_log WHERE device_id = ? AND seq = ?")
            .bind(&resp.op_refs[0].device_id)
            .bind(resp.op_refs[0].seq)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(op_type, "delete_property");
    assert_eq!(prop(&pool, &a, EDGE).await, None, "connector removed");
}

/// One undo of the returned refs puts back each value the batch replaced or
/// removed, and removes each it added.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_of_set_canvas_properties_restores_each_prior() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    let [_page, a, b] = board(&pool, &mat).await;
    set_canvas_properties_inner(
        &pool,
        DEV,
        &mat,
        vec![
            set(&a, "canvas_rect", "[0,0,240,120]"),
            set(&b, "canvas_color", "rose"),
        ],
    )
    .await
    .unwrap();
    settle(&mat).await;

    let resp = capture_op_refs(set_canvas_properties_inner(
        &pool,
        DEV,
        &mat,
        vec![
            set(&a, "canvas_rect", "[40,40,240,120]"),
            delete(&b, "canvas_color"),
            set(&b, "canvas_shape", "diamond"),
        ],
    ))
    .await
    .unwrap();
    settle(&mat).await;
    assert_eq!(resp.op_refs.len(), 3);

    let results = undo_ops_inner(&pool, DEV, &mat, resp.op_refs.clone())
        .await
        .unwrap();
    settle(&mat).await;

    assert_eq!(results.len(), 3, "one reverse op per ref");
    assert_eq!(
        prop(&pool, &a, "canvas_rect").await.as_deref(),
        Some("[0,0,240,120]"),
        "the replaced rect is back"
    );
    assert_eq!(
        prop(&pool, &b, "canvas_color").await.as_deref(),
        Some("rose"),
        "the removed colour is back"
    );
    assert_eq!(
        prop(&pool, &b, "canvas_shape").await,
        None,
        "the added shape is gone"
    );
}
