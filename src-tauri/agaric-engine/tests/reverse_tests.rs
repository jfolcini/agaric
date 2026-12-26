// Test and bench bodies are exempt from the 70-code-line ceiling.
#![allow(clippy::too_many_lines)]
use agaric_core::error::AppError;
use agaric_core::ulid::BlockId;
use agaric_engine::reverse::*;
use agaric_store::op::*;
use agaric_store::op_log::append_local_op_at;
use agaric_store::test_support::test_pool;
use sqlx::SqlitePool;

const FIXED_TS: i64 = 1_736_942_400_000;
const TEST_DEVICE: &str = "test-device";

async fn append_op(
    pool: &SqlitePool,
    payload: OpPayload,
    ts: i64,
) -> agaric_store::op_log::OpRecord {
    append_local_op_at(pool, TEST_DEVICE, payload, ts)
        .await
        .unwrap()
}

/// Seed a REPLICATED (audit-only, `is_replicated = 1`) op — a row
/// ingested for provenance that is NEVER applied to local state.
///
/// Goes through the real ingest core (`dag::ingest_replicated_record`, the
/// function `agaric_sync::sync_protocol::insert_replicated_op` wraps; this
/// crate cannot name the sync crate) so the denormalized `block_id` column is
/// populated and the `is_replicated = 1` stamp is set exactly as a synced
/// audit row would be. Authored by a distinct
/// (foreign) `device_id` and serialized with the same inner-payload encoding as
/// the local append path, so `find_prior_*` sees a byte-faithful candidate row.
async fn append_replicated_op(
    pool: &SqlitePool,
    device_id: &str,
    seq: i64,
    mut payload: OpPayload,
    ts: i64,
) -> agaric_store::op_log::OpRecord {
    // Mirror the local append path: normalize ULIDs, then serialize the inner
    // payload (no `op_type` tag) exactly as `append_local_op_at` stores it.
    payload.normalize_block_ids();
    let op_type = payload.op_type_str().to_owned();
    let payload_json = agaric_store::op_log::serialize_inner_payload(&payload).unwrap();
    let hash = agaric_core::hash::compute_op_hash(device_id, seq, None, &op_type, &payload_json);
    let record = agaric_store::op_log::OpRecord {
        device_id: device_id.to_owned(),
        seq,
        parent_seqs: None,
        hash,
        op_type,
        payload: payload_json,
        created_at: ts,
        block_id: None,
    };
    agaric_engine::dag::ingest_replicated_record(pool, &record, "agent:codex")
        .await
        .expect("replicated audit op must ingest");
    agaric_store::op_log::get_op_by_seq(&agaric_store::db::ReadPool(pool.clone()), device_id, seq)
        .await
        .expect("replicated op must be readable")
}

#[tokio::test]
async fn reverse_create_block_produces_delete_block() {
    let (pool, _dir) = test_pool().await;
    let create = OpPayload::CreateBlock(CreateBlockPayload {
        block_id: BlockId::test_id("BLK1"),
        block_type: "content".into(),
        parent_id: None,
        position: Some(1),
        index: None,
        content: "hello".into(),
        space_id: None,
    });
    let rec = append_op(&pool, create, FIXED_TS).await;
    let reverse = compute_reverse(&pool, TEST_DEVICE, rec.seq).await.unwrap();
    assert!(matches!(reverse, OpPayload::DeleteBlock(ref p) if p.block_id == "BLK1"));
}

#[tokio::test]
async fn reverse_delete_block_produces_restore_block_with_deleted_at() {
    let (pool, _dir) = test_pool().await;
    let delete_ts: i64 = 1_736_946_000_000;
    let rec = append_op(
        &pool,
        OpPayload::DeleteBlock(DeleteBlockPayload {
            block_id: BlockId::test_id("BLK2"),
        }),
        delete_ts,
    )
    .await;
    let reverse = compute_reverse(&pool, TEST_DEVICE, rec.seq).await.unwrap();
    match reverse {
        OpPayload::RestoreBlock(ref p) => {
            assert_eq!(p.block_id, "BLK2");
            assert_eq!(p.deleted_at_ref, delete_ts);
        }
        _ => panic!("expected RestoreBlock"),
    }
}

#[tokio::test]
async fn reverse_edit_block_produces_edit_with_prior_text() {
    let (pool, _dir) = test_pool().await;
    append_op(
        &pool,
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::test_id("BLK3"),
            block_type: "content".into(),
            parent_id: None,
            position: Some(1),
            index: None,
            content: "original".into(),
            space_id: None,
        }),
        1_736_942_400_000,
    )
    .await;
    append_op(
        &pool,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: BlockId::test_id("BLK3"),
            to_text: "first edit".into(),
            prev_edit: None,
            prior_text: None,
        }),
        1_736_942_460_000,
    )
    .await;
    let rec = append_op(
        &pool,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: BlockId::test_id("BLK3"),
            to_text: "second edit".into(),
            prev_edit: None,
            prior_text: None,
        }),
        1_736_942_520_000,
    )
    .await;
    let reverse = compute_reverse(&pool, TEST_DEVICE, rec.seq).await.unwrap();
    match reverse {
        OpPayload::EditBlock(ref p) => {
            assert_eq!(p.to_text, "first edit");
            assert!(p.prev_edit.is_some());
        }
        _ => panic!("expected EditBlock"),
    }
}

/// Undo of an edit must restore the text of its CAUSAL predecessor
/// (`EditBlockPayload::prev_edit`), NOT the ancestor that merely happens to be
/// nearest in `(created_at, seq, device_id)` order. The two disagree under
/// cross-device clock skew, where a concurrent edit from another device lands
/// with a `created_at` BETWEEN the causal predecessor and the edit being
/// undone — `find_prior_text`'s timestamp scan would (wrongly) return that
/// intruder.
///
/// Scenario (same block, two devices, skewed clocks):
///   * `device-a` creates the block ("v0")           @ ts = T+0   (a, seq 1)
///   * `device-a` edits to "CORRECT-causal-prev"      @ ts = T+5   (a, seq 2)
///   * `device-b` edits to "WRONG-intruder"           @ ts = T+8   (b, seq 1)
///   * `device-b` edits to "latest", prev_edit=(a,2)  @ ts = T+10  (b, seq 2)
///
/// Undoing the last edit must restore "CORRECT-causal-prev" (its prev_edit
/// target), even though `find_prior_text` ordered by `(created_at, seq,
/// device_id)` would return "WRONG-intruder" (ts T+8 is the greatest key
/// strictly before T+10). The fix follows `prev_edit`; this test pins it.
#[tokio::test]
async fn reverse_edit_follows_prev_edit_not_timestamp_under_skew_1526() {
    let (pool, _dir) = test_pool().await;
    const DEV_A: &str = "device-a";
    const DEV_B: &str = "device-b";
    let blk = BlockId::test_id("SKEWBLK");

    // (a, seq 1) create "v0".
    append_local_op_at(
        &pool,
        DEV_A,
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: blk.clone(),
            block_type: "content".into(),
            parent_id: None,
            position: Some(1),
            index: None,
            content: "v0".into(),
            space_id: None,
        }),
        FIXED_TS,
    )
    .await
    .unwrap();

    // (a, seq 2) edit to the CAUSAL predecessor text @ T+5.
    let prev = append_local_op_at(
        &pool,
        DEV_A,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: blk.clone(),
            to_text: "CORRECT-causal-prev".into(),
            prev_edit: Some((DEV_A.to_string(), 1)),
            prior_text: None,
        }),
        FIXED_TS + 5,
    )
    .await
    .unwrap();
    assert_eq!(prev.seq, 2, "sanity: causal predecessor is (a, seq 2)");

    // (b, seq 1) concurrent INTRUDER edit @ T+8 — different device, NOT the
    // causal predecessor, but its timestamp sits between prev and the undo
    // target, so the timestamp scan would pick it.
    append_local_op_at(
        &pool,
        DEV_B,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: blk.clone(),
            to_text: "WRONG-intruder".into(),
            prev_edit: None,
            prior_text: None,
        }),
        FIXED_TS + 8,
    )
    .await
    .unwrap();

    // (b, seq 2) the edit we will undo @ T+10; prev_edit points at (a, 2).
    let undo_target = append_local_op_at(
        &pool,
        DEV_B,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: blk.clone(),
            to_text: "latest".into(),
            prev_edit: Some((DEV_A.to_string(), 2)),
            prior_text: None,
        }),
        FIXED_TS + 10,
    )
    .await
    .unwrap();

    // Sanity: the timestamp-ordered scan WOULD return the intruder — proving the
    // disagreement is real and the prev_edit branch is load-bearing.
    let by_timestamp = find_prior_text(
        &pool,
        blk.as_str(),
        undo_target.created_at,
        undo_target.seq,
        &undo_target.device_id,
    )
    .await
    .unwrap();
    assert_eq!(
        by_timestamp.as_deref(),
        Some("WRONG-intruder"),
        "sanity: the (created_at, seq, device_id) scan returns the intruder, \
         so following prev_edit must override it"
    );

    // The reverse must restore the CAUSAL predecessor's text, via prev_edit.
    let reverse = compute_reverse(&pool, DEV_B, undo_target.seq)
        .await
        .unwrap();
    match reverse {
        OpPayload::EditBlock(ref p) => assert_eq!(
            p.to_text, "CORRECT-causal-prev",
            "#1526: undo must restore the prev_edit target, not the \
             timestamp-nearest intruder"
        ),
        other => panic!("expected EditBlock, got {other:?}"),
    }
}

/// When `prev_edit` is `None` (e.g. legacy ops), the reverse falls back
/// to the timestamp-ordered `find_prior_text` — the pre-fix behaviour is
/// preserved for ops that carry no causal pointer.
#[tokio::test]
async fn reverse_edit_falls_back_to_timestamp_when_prev_edit_none_1526() {
    let (pool, _dir) = test_pool().await;
    append_op(
        &pool,
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::test_id("FALLBK"),
            block_type: "content".into(),
            parent_id: None,
            position: Some(1),
            index: None,
            content: "v0".into(),
            space_id: None,
        }),
        FIXED_TS,
    )
    .await;
    append_op(
        &pool,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: BlockId::test_id("FALLBK"),
            to_text: "prior".into(),
            prev_edit: None,
            prior_text: None,
        }),
        FIXED_TS + 5,
    )
    .await;
    let rec = append_op(
        &pool,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: BlockId::test_id("FALLBK"),
            to_text: "latest".into(),
            prev_edit: None,
            prior_text: None,
        }),
        FIXED_TS + 10,
    )
    .await;
    let reverse = compute_reverse(&pool, TEST_DEVICE, rec.seq).await.unwrap();
    match reverse {
        OpPayload::EditBlock(ref p) => assert_eq!(
            p.to_text, "prior",
            "prev_edit=None falls back to the timestamp-nearest prior op"
        ),
        other => panic!("expected EditBlock, got {other:?}"),
    }
}

/// A dangling `prev_edit` (its op removed by op-log compaction) falls
/// back to `find_prior_text` rather than erroring out — the timestamp scan is
/// the best remaining reconstruction.
#[tokio::test]
async fn reverse_edit_dangling_prev_edit_falls_back_to_timestamp_1526() {
    let (pool, _dir) = test_pool().await;
    append_op(
        &pool,
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::test_id("DANGLE"),
            block_type: "content".into(),
            parent_id: None,
            position: Some(1),
            index: None,
            content: "v0".into(),
            space_id: None,
        }),
        FIXED_TS,
    )
    .await;
    // The edit we undo references a NON-EXISTENT prev_edit (device, seq 999).
    let rec = append_op(
        &pool,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: BlockId::test_id("DANGLE"),
            to_text: "latest".into(),
            prev_edit: Some((TEST_DEVICE.to_string(), 999)),
            prior_text: None,
        }),
        FIXED_TS + 10,
    )
    .await;
    let reverse = compute_reverse(&pool, TEST_DEVICE, rec.seq).await.unwrap();
    match reverse {
        OpPayload::EditBlock(ref p) => assert_eq!(
            p.to_text, "v0",
            "dangling prev_edit falls back to the timestamp-nearest prior op (the create)"
        ),
        other => panic!("expected EditBlock, got {other:?}"),
    }
}

#[tokio::test]
async fn reverse_edit_block_when_prior_is_create_uses_content() {
    let (pool, _dir) = test_pool().await;
    append_op(
        &pool,
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::test_id("BLK4"),
            block_type: "content".into(),
            parent_id: None,
            position: Some(1),
            index: None,
            content: "from create".into(),
            space_id: None,
        }),
        1_736_942_400_000,
    )
    .await;
    let rec = append_op(
        &pool,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: BlockId::test_id("BLK4"),
            to_text: "edited".into(),
            prev_edit: None,
            prior_text: None,
        }),
        1_736_942_460_000,
    )
    .await;
    let reverse = compute_reverse(&pool, TEST_DEVICE, rec.seq).await.unwrap();
    match reverse {
        OpPayload::EditBlock(ref p) => assert_eq!(p.to_text, "from create"),
        _ => panic!("expected EditBlock"),
    }
}

#[tokio::test]
async fn reverse_move_block_produces_move_with_prior_position() {
    let (pool, _dir) = test_pool().await;
    append_op(
        &pool,
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::test_id("BLK5"),
            block_type: "content".into(),
            parent_id: Some(BlockId::test_id("P1")),
            position: Some(1),
            index: None,
            content: "test".into(),
            space_id: None,
        }),
        1_736_942_400_000,
    )
    .await;
    append_op(
        &pool,
        OpPayload::MoveBlock(MoveBlockPayload {
            block_id: BlockId::test_id("BLK5"),
            new_parent_id: Some(BlockId::test_id("P2")),
            new_position: 3,
            new_index: None,
            prior: None,
        }),
        1_736_942_460_000,
    )
    .await;
    let rec = append_op(
        &pool,
        OpPayload::MoveBlock(MoveBlockPayload {
            block_id: BlockId::test_id("BLK5"),
            new_parent_id: Some(BlockId::test_id("P3")),
            new_position: 5,
            new_index: None,
            prior: None,
        }),
        1_736_942_520_000,
    )
    .await;
    let reverse = compute_reverse(&pool, TEST_DEVICE, rec.seq).await.unwrap();
    match reverse {
        OpPayload::MoveBlock(ref p) => {
            assert_eq!(p.new_parent_id, Some(BlockId::test_id("P2")));
            assert_eq!(p.new_position, 3);
        }
        _ => panic!("expected MoveBlock"),
    }
}

#[tokio::test]
async fn reverse_move_block_when_prior_is_create_uses_create_position() {
    let (pool, _dir) = test_pool().await;
    append_op(
        &pool,
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::test_id("BLK6"),
            block_type: "content".into(),
            parent_id: Some(BlockId::test_id("ROOT")),
            position: Some(2),
            index: None,
            content: "test".into(),
            space_id: None,
        }),
        1_736_942_400_000,
    )
    .await;
    let rec = append_op(
        &pool,
        OpPayload::MoveBlock(MoveBlockPayload {
            block_id: BlockId::test_id("BLK6"),
            new_parent_id: Some(BlockId::test_id("OTHER")),
            new_position: 7,
            new_index: None,
            prior: None,
        }),
        1_736_942_460_000,
    )
    .await;
    let reverse = compute_reverse(&pool, TEST_DEVICE, rec.seq).await.unwrap();
    match reverse {
        OpPayload::MoveBlock(ref p) => {
            assert_eq!(p.new_parent_id, Some(BlockId::test_id("ROOT")));
            assert_eq!(p.new_position, 2);
        }
        _ => panic!("expected MoveBlock"),
    }
}

/// A `create_block` payload with neither `position` nor `index` (an append
/// recorded before #5155, or pre-#400 data without a position) cannot be
/// reversed into a valid `move_block`: the slot is unknown, and fabricating
/// one would silently reorder siblings. The reverse must surface
/// `NonReversible` explicitly.
#[tokio::test]
async fn reverse_move_block_when_prior_create_lacks_position_is_non_reversible() {
    let (pool, _dir) = test_pool().await;
    append_op(
        &pool,
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::test_id("BLK6NP"),
            block_type: "content".into(),
            parent_id: Some(BlockId::test_id("ROOTNP")),
            position: None,
            index: None,
            content: "ancient".into(),
            space_id: None,
        }),
        1_736_942_400_000,
    )
    .await;
    let rec = append_op(
        &pool,
        OpPayload::MoveBlock(MoveBlockPayload {
            block_id: BlockId::test_id("BLK6NP"),
            new_parent_id: Some(BlockId::test_id("OTHERNP")),
            new_position: 7,
            new_index: None,
            prior: None,
        }),
        1_736_942_460_000,
    )
    .await;
    let result = compute_reverse(&pool, TEST_DEVICE, rec.seq).await;
    assert!(
        matches!(
            result,
            Err(AppError::NonReversible { ref op_type }) if op_type == "move_block"
        ),
        "reverse of move_block must be NonReversible when the \
         prior create_block payload has position=None; got: {result:?}"
    );
}

#[tokio::test]
async fn reverse_add_tag_produces_remove_tag() {
    let (pool, _dir) = test_pool().await;
    let rec = append_op(
        &pool,
        OpPayload::AddTag(AddTagPayload {
            block_id: BlockId::test_id("BLK7"),
            tag_id: BlockId::test_id("TAG1"),
        }),
        FIXED_TS,
    )
    .await;
    let reverse = compute_reverse(&pool, TEST_DEVICE, rec.seq).await.unwrap();
    match reverse {
        OpPayload::RemoveTag(ref p) => {
            assert_eq!(p.block_id, "BLK7");
            assert_eq!(p.tag_id, "TAG1");
        }
        _ => panic!("expected RemoveTag"),
    }
}

#[tokio::test]
async fn reverse_remove_tag_produces_add_tag() {
    let (pool, _dir) = test_pool().await;
    let rec = append_op(
        &pool,
        OpPayload::RemoveTag(RemoveTagPayload {
            block_id: BlockId::test_id("BLK8"),
            tag_id: BlockId::test_id("TAG2"),
        }),
        FIXED_TS,
    )
    .await;
    let reverse = compute_reverse(&pool, TEST_DEVICE, rec.seq).await.unwrap();
    match reverse {
        OpPayload::AddTag(ref p) => {
            assert_eq!(p.block_id, "BLK8");
            assert_eq!(p.tag_id, "TAG2");
        }
        _ => panic!("expected AddTag"),
    }
}

#[tokio::test]
async fn reverse_set_property_with_prior_produces_set_property() {
    let (pool, _dir) = test_pool().await;
    append_op(
        &pool,
        OpPayload::SetProperty(SetPropertyPayload {
            block_id: BlockId::test_id("BLK9"),
            key: "priority".into(),
            value_text: Some("low".into()),
            value_num: None,
            value_date: None,
            value_ref: None,
            value_bool: None,
            prior: None,
            value_list: None,
        }),
        1_736_942_400_000,
    )
    .await;
    let rec = append_op(
        &pool,
        OpPayload::SetProperty(SetPropertyPayload {
            block_id: BlockId::test_id("BLK9"),
            key: "priority".into(),
            value_text: Some("high".into()),
            value_num: None,
            value_date: None,
            value_ref: None,
            value_bool: None,
            prior: None,
            value_list: None,
        }),
        1_736_942_460_000,
    )
    .await;
    let reverse = compute_reverse(&pool, TEST_DEVICE, rec.seq).await.unwrap();
    match reverse {
        OpPayload::SetProperty(ref p) => {
            assert_eq!(p.value_text, Some("low".into()));
        }
        _ => panic!("expected SetProperty"),
    }
}

#[tokio::test]
async fn reverse_first_set_property_produces_delete_property() {
    let (pool, _dir) = test_pool().await;
    let rec = append_op(
        &pool,
        OpPayload::SetProperty(SetPropertyPayload {
            block_id: BlockId::test_id("BLK9B"),
            key: "status".into(),
            value_text: Some("active".into()),
            value_num: None,
            value_date: None,
            value_ref: None,
            value_bool: None,
            prior: None,
            value_list: None,
        }),
        FIXED_TS,
    )
    .await;
    let reverse = compute_reverse(&pool, TEST_DEVICE, rec.seq).await.unwrap();
    assert!(
        matches!(reverse, OpPayload::DeleteProperty(ref p) if p.block_id == "BLK9B" && p.key == "status")
    );
}

#[tokio::test]
async fn reverse_delete_property_produces_set_property_with_prior() {
    let (pool, _dir) = test_pool().await;
    append_op(
        &pool,
        OpPayload::SetProperty(SetPropertyPayload {
            block_id: BlockId::test_id("BLK10"),
            key: "color".into(),
            value_text: Some("blue".into()),
            value_num: None,
            value_date: None,
            value_ref: None,
            value_bool: None,
            prior: None,
            value_list: None,
        }),
        1_736_942_400_000,
    )
    .await;
    let rec = append_op(
        &pool,
        OpPayload::DeleteProperty(DeletePropertyPayload {
            block_id: BlockId::test_id("BLK10"),
            key: "color".into(),
            prior: None,
        }),
        1_736_942_460_000,
    )
    .await;
    let reverse = compute_reverse(&pool, TEST_DEVICE, rec.seq).await.unwrap();
    match reverse {
        OpPayload::SetProperty(ref p) => assert_eq!(p.value_text, Some("blue".into())),
        _ => panic!("expected SetProperty"),
    }
}

/// `effort` as a number, the value shape both #5918 tests below carry.
fn effort(block_id: &BlockId, value_num: f64) -> SetPropertyPayload {
    SetPropertyPayload::with_value(
        block_id.clone(),
        "effort".into(),
        PropertyValueFields {
            value_num: Some(value_num),
            ..Default::default()
        },
    )
}

/// A delete restores the value it recorded, in both kernels, over the
/// op log's last local set. The value can change after that set without a
/// local op (a peer's write arrives through the engine), so the log answers
/// with a stale value or none at all.
#[tokio::test]
async fn reverse_delete_property_restores_its_recorded_prior_5918() {
    let (pool, _dir) = test_pool().await;
    let block_id = BlockId::test_id("BLK_5918_DEL");
    append_op(
        &pool,
        OpPayload::SetProperty(effort(&block_id, 1.0)),
        FIXED_TS,
    )
    .await;
    let delete = append_op(
        &pool,
        OpPayload::DeleteProperty(DeletePropertyPayload {
            block_id: block_id.clone(),
            key: "effort".into(),
            prior: Some(effort(&block_id, 2.5).value()),
        }),
        FIXED_TS + 1_000,
    )
    .await;

    let expected = OpPayload::SetProperty(effort(&block_id, 2.5));
    assert_eq!(
        compute_reverse(&pool, TEST_DEVICE, delete.seq)
            .await
            .unwrap(),
        expected,
        "single-op kernel: the recorded value, not the logged 1.0"
    );
    let batched: Vec<OpPayload> = compute_reverse_batch(
        &mut pool.acquire().await.unwrap(),
        std::slice::from_ref(&delete),
    )
    .await
    .unwrap()
    .into_iter()
    .map(Result::unwrap)
    .collect();
    assert_eq!(
        batched,
        vec![expected],
        "batch kernel: the recorded value, not the logged 1.0"
    );
}

/// Undoing a set that created its key appends a delete, and that
/// delete records the value the set wrote, so its own reverse (the redo)
/// needs no lookup either.
#[tokio::test]
async fn reverse_of_a_first_set_records_the_set_value_as_prior_5918() {
    let (pool, _dir) = test_pool().await;
    let block_id = BlockId::test_id("BLK_5918_SET");
    let set = append_op(
        &pool,
        OpPayload::SetProperty(effort(&block_id, 3.0)),
        FIXED_TS,
    )
    .await;

    let expected = OpPayload::DeleteProperty(DeletePropertyPayload {
        block_id: block_id.clone(),
        key: "effort".into(),
        prior: Some(effort(&block_id, 3.0).value()),
    });
    assert_eq!(
        compute_reverse(&pool, TEST_DEVICE, set.seq).await.unwrap(),
        expected,
        "single-op kernel"
    );
    let batched: Vec<OpPayload> = compute_reverse_batch(
        &mut pool.acquire().await.unwrap(),
        std::slice::from_ref(&set),
    )
    .await
    .unwrap()
    .into_iter()
    .map(Result::unwrap)
    .collect();
    assert_eq!(batched, vec![expected], "batch kernel");
}

/// A set restores the value it recorded, in both kernels, over the op
/// log's last local set. A peer's write arrives through the engine with no local
/// op, so the log answers with a stale value.
#[tokio::test]
async fn reverse_set_property_restores_its_recorded_prior_6014() {
    let (pool, _dir) = test_pool().await;
    let block_id = BlockId::test_id("BLK_6014_SET");
    append_op(
        &pool,
        OpPayload::SetProperty(effort(&block_id, 1.0)),
        FIXED_TS,
    )
    .await;
    let set = append_op(
        &pool,
        OpPayload::SetProperty(SetPropertyPayload {
            prior: Some(effort(&block_id, 2.5).value()),
            ..effort(&block_id, 4.0)
        }),
        FIXED_TS + 1_000,
    )
    .await;

    let expected = OpPayload::SetProperty(effort(&block_id, 2.5));
    assert_eq!(
        compute_reverse(&pool, TEST_DEVICE, set.seq).await.unwrap(),
        expected,
        "single-op kernel: the recorded value, not the logged 1.0"
    );
    let batched: Vec<OpPayload> = compute_reverse_batch(
        &mut pool.acquire().await.unwrap(),
        std::slice::from_ref(&set),
    )
    .await
    .unwrap()
    .into_iter()
    .map(Result::unwrap)
    .collect();
    assert_eq!(
        batched,
        vec![expected],
        "batch kernel: the recorded value, not the logged 1.0"
    );
}

/// A set that found its key absent records an empty `prior`, and both
/// kernels answer with a delete over the op log's last local set: that value was
/// deleted on a peer, which leaves no local op to say so.
#[tokio::test]
async fn reverse_set_property_over_an_absent_key_deletes_it_6014() {
    let (pool, _dir) = test_pool().await;
    let block_id = BlockId::test_id("BLK_6014_ABS");
    append_op(
        &pool,
        OpPayload::SetProperty(effort(&block_id, 1.0)),
        FIXED_TS,
    )
    .await;
    let set = append_op(
        &pool,
        OpPayload::SetProperty(SetPropertyPayload {
            prior: Some(PropertyValueFields::default()),
            ..effort(&block_id, 4.0)
        }),
        FIXED_TS + 1_000,
    )
    .await;

    let expected = OpPayload::DeleteProperty(DeletePropertyPayload {
        block_id: block_id.clone(),
        key: "effort".into(),
        prior: Some(effort(&block_id, 4.0).value()),
    });
    assert_eq!(
        compute_reverse(&pool, TEST_DEVICE, set.seq).await.unwrap(),
        expected,
        "single-op kernel: a delete, not the logged 1.0"
    );
    let batched: Vec<OpPayload> = compute_reverse_batch(
        &mut pool.acquire().await.unwrap(),
        std::slice::from_ref(&set),
    )
    .await
    .unwrap()
    .into_iter()
    .map(Result::unwrap)
    .collect();
    assert_eq!(
        batched,
        vec![expected],
        "batch kernel: a delete, not the logged 1.0"
    );
}

/// Both kernels' reverse of `rec`, which must agree.
async fn both_kernels(pool: &SqlitePool, rec: &agaric_store::op_log::OpRecord) -> OpPayload {
    let single = compute_reverse(pool, TEST_DEVICE, rec.seq).await.unwrap();
    let batched: Vec<OpPayload> = compute_reverse_batch(
        &mut pool.acquire().await.unwrap(),
        std::slice::from_ref(rec),
    )
    .await
    .unwrap()
    .into_iter()
    .map(Result::unwrap)
    .collect();
    assert_eq!(batched, vec![single.clone()], "the kernels disagree");
    single
}

/// A move restores the placement it recorded, in both kernels, over
/// the op log's last local placement. A peer's move arrives through the
/// engine with no local op, so the log answers with a stale slot.
#[tokio::test]
async fn reverse_move_block_restores_its_recorded_prior_6046() {
    let (pool, _dir) = test_pool().await;
    let block_id = BlockId::test_id("BLK_6046_MV");
    append_op(
        &pool,
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: block_id.clone(),
            block_type: "content".into(),
            parent_id: Some(BlockId::test_id("P1")),
            position: None,
            index: Some(0),
            content: "x".into(),
            space_id: None,
        }),
        FIXED_TS,
    )
    .await;
    let moved = append_op(
        &pool,
        OpPayload::MoveBlock(MoveBlockPayload {
            block_id: block_id.clone(),
            new_parent_id: Some(BlockId::test_id("P3")),
            new_position: 1,
            new_index: Some(0),
            prior: Some(BlockPlacement {
                parent_id: Some(BlockId::test_id("P2")),
                index: 4,
            }),
        }),
        FIXED_TS + 1_000,
    )
    .await;

    assert_eq!(
        both_kernels(&pool, &moved).await,
        OpPayload::MoveBlock(MoveBlockPayload {
            block_id,
            new_parent_id: Some(BlockId::test_id("P2")),
            new_position: 5,
            new_index: Some(4),
            prior: None,
        }),
        "the recorded slot under P2, not the create's slot under P1"
    );
}

/// An edit restores the text it recorded, in both kernels, over the
/// text its `prev_edit` pointer names: a Loro merge left the block holding
/// text no op wrote.
#[tokio::test]
async fn reverse_edit_block_restores_its_recorded_prior_text_6046() {
    let (pool, _dir) = test_pool().await;
    let block_id = BlockId::test_id("BLK_6046_ED");
    let created = append_op(
        &pool,
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: block_id.clone(),
            block_type: "content".into(),
            parent_id: None,
            position: Some(1),
            index: None,
            content: "logged".into(),
            space_id: None,
        }),
        FIXED_TS,
    )
    .await;
    let edit = append_op(
        &pool,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: block_id.clone(),
            to_text: "mine".into(),
            prev_edit: Some((created.device_id.clone(), created.seq)),
            prior_text: Some("merged".into()),
        }),
        FIXED_TS + 1_000,
    )
    .await;

    assert_eq!(
        both_kernels(&pool, &edit).await,
        OpPayload::EditBlock(EditBlockPayload {
            block_id,
            to_text: "merged".into(),
            prev_edit: Some((edit.device_id.clone(), edit.seq)),
            prior_text: None,
        }),
        "the recorded text, not the create's"
    );
}

/// `reverse_add_attachment` mints a SYNTHETIC `delete_attachment` — the only
/// producer of a `DeleteAttachmentPayload` that is not
/// `commands::attachments::delete_attachment_inner`.
///
/// This fixture seeds no `attachments` row, so it exercises #4259's
/// ROW-IS-GONE arm — the fallback where the add payload's own values are all
/// there is to carry. The live-row arm is
/// `reverse_add_attachment_describes_the_live_row_and_falls_back_when_it_is_gone_4259`.
///
/// Every field it carries is asserted, not just the variant and the id. Both
/// of the other two are forwarded from the add payload so the minted op is a
/// complete `DeleteAttachmentPayload` rather than a defaulted one:
/// `fs_path` so the reverse can unlink the file the add
/// created, and `filename` because an EMPTY `filename` is the legacy
/// "nothing was recorded" sentinel `adopt_delete_time_state` reads — minting
/// one would make a brand-new op indistinguishable from a pre-#4262 record.
/// Neither carry had an assertion before: dropping either line left the whole
/// suite green.
#[tokio::test]
async fn reverse_add_attachment_produces_delete_attachment() {
    let (pool, _dir) = test_pool().await;
    let rec = append_op(
        &pool,
        OpPayload::AddAttachment(AddAttachmentPayload {
            attachment_id: BlockId::test_id("ATT1"),
            block_id: BlockId::test_id("BLK11"),
            mime_type: "image/png".into(),
            filename: "photo.png".into(),
            size_bytes: 1024,
            fs_path: "/tmp/photo.png".into(),
            content_hash: None,
        }),
        FIXED_TS,
    )
    .await;
    let reverse = compute_reverse(&pool, TEST_DEVICE, rec.seq).await.unwrap();
    match reverse {
        OpPayload::DeleteAttachment(p) => {
            assert_eq!(p.attachment_id, "ATT1");
            assert_eq!(
                p.fs_path, "/tmp/photo.png",
                "#3706 review: the minted delete must name the file the add \
                 created, so the reverse can unlink it"
            );
            assert_eq!(
                p.filename, "photo.png",
                "#4262: the minted delete must carry the add's name — an empty \
                 one is the legacy sentinel, which would make this fresh op \
                 look like a pre-#4262 record to `adopt_delete_time_state`"
            );
        }
        other => panic!("expected DeleteAttachment, got {other:?}"),
    }
}

/// BOTH arms of the live-row read `reverse_add_attachment` gained.
///
/// The bug this closes is an asymmetry: `delete_attachment_inner` captures
/// `fs_path`/`filename` from the LIVE row, so a real `delete_attachment`
/// reflects a repoint or a rename, while the SYNTHETIC one minted by
/// `reverse_add_attachment` carried the add payload's creation-time values.
/// After a repoint onto a shared blob the original path is unreferenced, the
/// orphan GC reclaims it, and the redo of an undone add then hands the #3706
/// byte-existence guard a path that is gone — a false refusal over bytes that
/// are alive under the blob.
///
/// Both arms are asserted in one test on purpose. #4259 IS a half-covered
/// symmetry; pinning the adopt arm and leaving the fallback arm open would
/// reproduce the very shape of the bug in its own test.
///
///  * **Row present** — the minted delete must describe the row as it stands
///    NOW (the blob path, the renamed name), not as it was born. This half is
///    RED before the fix.
///  * **Row gone** — a legitimate, reachable state (undo of an add whose row a
///    later op already removed), and the defined fallback is the add payload's
///    own values, i.e. exactly the pre-#4259 behaviour for exactly the case
///    where nothing better exists. Refusing there instead would break undo of
///    an already-deleted attachment, which works today.
#[tokio::test]
async fn reverse_add_attachment_describes_the_live_row_and_falls_back_when_it_is_gone_4259() {
    let (pool, _dir) = test_pool().await;

    const ORIGINAL_PATH: &str = "attachments/ATT4259-original.png";
    const BLOB_PATH: &str = "attachments/ATT4259-blob.png";
    const ORIGINAL_NAME: &str = "photo.png";
    const RENAMED: &str = "receipt-2024.png";

    let block_id = BlockId::test_id("BLK4259");
    let att_id = BlockId::test_id("ATT4259");

    let rec = append_op(
        &pool,
        OpPayload::AddAttachment(AddAttachmentPayload {
            attachment_id: att_id.clone(),
            block_id: block_id.clone(),
            mime_type: "image/png".into(),
            filename: ORIGINAL_NAME.into(),
            size_bytes: 1024,
            fs_path: ORIGINAL_PATH.into(),
            content_hash: None,
        }),
        FIXED_TS,
    )
    .await;

    // -- arm 1: the live row exists, repointed AND renamed --------------
    //
    // `attachments.block_id` is a FK to `blocks` and `init_pool` runs with
    // `foreign_keys = ON`, so the holder block has to be real.
    sqlx::query("INSERT INTO blocks (id, block_type, content) VALUES (?, 'content', 'holder')")
        .bind(block_id.as_str())
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO attachments (id, block_id, mime_type, filename, size_bytes, fs_path, created_at) \
         VALUES (?, ?, 'image/png', ?, 1024, ?, 0)",
    )
    .bind(att_id.as_str())
    .bind(block_id.as_str())
    .bind(RENAMED)
    .bind(BLOB_PATH)
    .execute(&pool)
    .await
    .unwrap();

    match compute_reverse(&pool, TEST_DEVICE, rec.seq).await.unwrap() {
        OpPayload::DeleteAttachment(p) => {
            assert_eq!(p.attachment_id, att_id.as_str());
            assert_eq!(
                p.fs_path, BLOB_PATH,
                "#4259: the synthetic delete must name the path the LIVE row \
                 holds. Carrying {ORIGINAL_PATH} forward is what makes the redo \
                 of this undo stat a path the GC has reclaimed and refuse over \
                 bytes that are alive under the blob"
            );
            assert_eq!(
                p.filename, RENAMED,
                "#4259/#4262: the live row is read for BOTH fields \
                 `delete_attachment_inner` captures, or a synthetic delete still \
                 resurrects the name the user renamed away from"
            );
        }
        other => panic!("expected DeleteAttachment, got {other:?}"),
    }

    // -- arm 2: the row is gone (a later op removed it) -----------------
    sqlx::query("DELETE FROM attachments WHERE id = ?")
        .bind(att_id.as_str())
        .execute(&pool)
        .await
        .unwrap();

    match compute_reverse(&pool, TEST_DEVICE, rec.seq).await.unwrap() {
        OpPayload::DeleteAttachment(p) => {
            assert_eq!(
                p.fs_path, ORIGINAL_PATH,
                "#4259: with no row to read, the fallback is the add payload's \
                 own path — the pre-#4259 behaviour, kept deliberately. A reverse \
                 that failed or emitted an empty path here would break undo of an \
                 add whose attachment a later op already deleted"
            );
            assert_eq!(
                p.filename, ORIGINAL_NAME,
                "#4262: the fallback name must be the add payload's, never empty \
                 — an empty `filename` is the legacy sentinel \
                 `adopt_delete_time_state` reads, so minting one would make this \
                 fresh op look like a pre-#4262 record"
            );
        }
        other => panic!("expected DeleteAttachment, got {other:?}"),
    }
}

#[tokio::test]
async fn reverse_purge_block_returns_non_reversible_error() {
    let (pool, _dir) = test_pool().await;
    let rec = append_op(
        &pool,
        OpPayload::PurgeBlock(PurgeBlockPayload {
            block_id: BlockId::test_id("BLK12"),
            space_id: None,
            descendants: Vec::new(),
            page_id: None,
        }),
        FIXED_TS,
    )
    .await;
    let result = compute_reverse(&pool, TEST_DEVICE, rec.seq).await;
    assert!(
        matches!(result, Err(AppError::NonReversible { ref op_type }) if op_type == "purge_block")
    );
}

#[tokio::test]
async fn reverse_delete_attachment_returns_non_reversible_error() {
    let (pool, _dir) = test_pool().await;
    let rec = append_op(
        &pool,
        OpPayload::DeleteAttachment(DeleteAttachmentPayload {
            attachment_id: BlockId::test_id("ATT2"),
            fs_path: "/tmp/att2.bin".into(),
            filename: "att2.bin".into(),
        }),
        FIXED_TS,
    )
    .await;
    let result = compute_reverse(&pool, TEST_DEVICE, rec.seq).await;
    assert!(
        matches!(result, Err(AppError::NonReversible { ref op_type }) if op_type == "delete_attachment")
    );
}

#[tokio::test]
async fn reverse_restore_block_produces_delete_block() {
    let (pool, _dir) = test_pool().await;
    let rec = append_op(
        &pool,
        OpPayload::RestoreBlock(RestoreBlockPayload {
            block_id: BlockId::test_id("BLK14"),
            deleted_at_ref: 1_736_935_200_000,
        }),
        FIXED_TS,
    )
    .await;
    let reverse = compute_reverse(&pool, TEST_DEVICE, rec.seq).await.unwrap();
    assert!(matches!(reverse, OpPayload::DeleteBlock(ref p) if p.block_id == "BLK14"));
}

/// An `edit_block` with no reconstructable prior answers
/// `NonReversible`, NOT `NotFound`.
///
/// The condition is "no inverse exists for this op", which is what
/// `NonReversible` names — and, critically, it is the answer
/// `batch::build_reverse_edit_block` already gave for the identical input.
/// While the two kernels disagreed, the same op was FATAL under Ctrl+Z and
/// SKIPPABLE under a bulk restore; the parity oracle compares `Ok` payloads
/// only and could not see the split. The sibling `set_property` /
/// `delete_property` arms keep `NotFound` — those are genuinely missing
/// prior-context rows, not absent inverses.
#[tokio::test]
async fn reverse_edit_block_without_prior_returns_non_reversible_3645() {
    let (pool, _dir) = test_pool().await;
    let rec = append_op(
        &pool,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: BlockId::test_id("ORPHAN_EDIT"),
            to_text: "new text".into(),
            prev_edit: None,
            prior_text: None,
        }),
        FIXED_TS,
    )
    .await;
    let err = compute_reverse(&pool, TEST_DEVICE, rec.seq)
        .await
        .expect_err("an edit with no reconstructable prior has no inverse");
    assert!(
        matches!(&err, AppError::NonReversible { op_type } if op_type == "edit_block"),
        "#3645: expected NonReversible {{ op_type: \"edit_block\" }}, got {err:?}"
    );
    assert!(
        agaric_engine::reverse::is_skippable_non_reversible(&err),
        "#3645: the per-op kernel must emit the SAME skippable kind the batch \
         kernel emits for this input, got {err:?}"
    );
}

/// A move that records no prior placement and has no local create or
/// move behind it has no inverse. `NonReversible` lets "Restore page to here"
/// skip it; a `NotFound` aborted the whole restore.
#[tokio::test]
async fn reverse_move_block_without_any_prior_is_non_reversible_6046() {
    let (pool, _dir) = test_pool().await;
    let rec = append_op(
        &pool,
        OpPayload::MoveBlock(MoveBlockPayload {
            block_id: BlockId::test_id("ORPHAN_MOVE"),
            new_parent_id: Some(BlockId::test_id("P1")),
            new_position: 5,
            new_index: None,
            prior: None,
        }),
        FIXED_TS,
    )
    .await;
    let single = compute_reverse(&pool, TEST_DEVICE, rec.seq).await;
    assert!(
        matches!(&single, Err(AppError::NonReversible { op_type }) if op_type == "move_block"),
        "single-op kernel: got {single:?}"
    );
    let batched = compute_reverse_batch(
        &mut pool.acquire().await.unwrap(),
        std::slice::from_ref(&rec),
    )
    .await
    .expect("a move with no inverse is skippable, not fatal to the batch");
    assert!(
        matches!(batched.as_slice(), [Err(AppError::NonReversible { op_type })] if op_type == "move_block"),
        "batch kernel: got {batched:?}"
    );
}

#[tokio::test]
async fn reverse_delete_property_without_prior_returns_not_found() {
    let (pool, _dir) = test_pool().await;
    let rec = append_op(
        &pool,
        OpPayload::DeleteProperty(DeletePropertyPayload {
            block_id: BlockId::test_id("ORPHAN_PROP"),
            key: "color".into(),
            prior: None,
        }),
        FIXED_TS,
    )
    .await;
    assert!(matches!(
        compute_reverse(&pool, TEST_DEVICE, rec.seq).await,
        Err(AppError::NotFound(_))
    ));
}

#[tokio::test]
async fn reverse_delete_block_missing_block_returns_not_found() {
    let (pool, _dir) = test_pool().await;
    assert!(matches!(
        compute_reverse(&pool, TEST_DEVICE, 9999).await,
        Err(AppError::NotFound(_))
    ));
}

/// With a populated `op_log`, calling `compute_reverse` on a
/// `seq` that does not exist must return `AppError::NotFound` whose
/// message names the `(device_id, seq)` pair — not panic, not return
/// an empty payload, not silently succeed. The sibling test above
/// covers the empty-log case; this one differentiates a real gap from
/// "no ops at all" and pins the diagnostic shape we rely on in
/// support.
#[tokio::test]
async fn compute_reverse_with_nonexistent_seq_returns_not_found_with_populated_log() {
    let (pool, _dir) = test_pool().await;

    // Populate op_log with a real entry first so we can distinguish
    // "seq missing" from "no ops at all".
    let real = append_op(
        &pool,
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::test_id("BLK_GAP"),
            block_type: "content".into(),
            parent_id: None,
            position: Some(1),
            index: None,
            content: "real".into(),
            space_id: None,
        }),
        FIXED_TS,
    )
    .await;

    // Sanity: the real seq round-trips.
    let _ = compute_reverse(&pool, TEST_DEVICE, real.seq).await.unwrap();

    // A seq strictly greater than any real entry must be NotFound.
    let bogus_seq = real.seq + 1_000_000;
    let result = compute_reverse(&pool, TEST_DEVICE, bogus_seq).await;
    match result {
        Err(AppError::NotFound(msg)) => {
            // The message must reference the (device, seq) pair so a
            // support session has something to grep for.
            assert!(
                msg.contains(TEST_DEVICE) && msg.contains(&bogus_seq.to_string()),
                "NotFound message must include device + seq; got: {msg:?}"
            );
        }
        other => panic!("expected NotFound for missing seq, got: {other:?}"),
    }
}

#[tokio::test]
async fn undo_chain_edit_round_trip() {
    let (pool, _dir) = test_pool().await;
    append_op(
        &pool,
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::test_id("BLK_UC1"),
            block_type: "content".into(),
            parent_id: Some(BlockId::test_id("PAGE1")),
            position: Some(0),
            index: None,
            content: "original".into(),
            space_id: None,
        }),
        FIXED_TS,
    )
    .await;
    let edit = append_op(
        &pool,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: BlockId::test_id("BLK_UC1"),
            to_text: "modified".into(),
            prev_edit: None,
            prior_text: None,
        }),
        1_736_942_460_000,
    )
    .await;
    let rev1 = compute_reverse(&pool, TEST_DEVICE, edit.seq).await.unwrap();
    match &rev1 {
        OpPayload::EditBlock(p) => assert_eq!(p.to_text, "original"),
        other => panic!("Expected EditBlock, got {other:?}"),
    }
    let undo_op = append_op(&pool, rev1, 1_736_942_520_000).await;
    let rev2 = compute_reverse(&pool, TEST_DEVICE, undo_op.seq)
        .await
        .unwrap();
    match &rev2 {
        OpPayload::EditBlock(p) => assert_eq!(p.to_text, "modified"),
        other => panic!("Expected EditBlock, got {other:?}"),
    }
}

#[tokio::test]
async fn undo_chain_move_round_trip() {
    let (pool, _dir) = test_pool().await;
    append_op(
        &pool,
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::test_id("BLK_UC2"),
            block_type: "content".into(),
            parent_id: Some(BlockId::test_id("PAGE1")),
            position: Some(0),
            index: None,
            content: "moveable".into(),
            space_id: None,
        }),
        FIXED_TS,
    )
    .await;
    let move_op = append_op(
        &pool,
        OpPayload::MoveBlock(MoveBlockPayload {
            block_id: BlockId::test_id("BLK_UC2"),
            new_parent_id: Some(BlockId::test_id("PAGE2")),
            new_position: 5,
            new_index: None,
            prior: None,
        }),
        1_736_942_460_000,
    )
    .await;
    let rev1 = compute_reverse(&pool, TEST_DEVICE, move_op.seq)
        .await
        .unwrap();
    match &rev1 {
        OpPayload::MoveBlock(p) => {
            assert_eq!(p.new_parent_id, Some(BlockId::test_id("PAGE1")));
            assert_eq!(p.new_position, 0);
        }
        other => panic!("Expected MoveBlock, got {other:?}"),
    }
    let undo_op = append_op(&pool, rev1, 1_736_942_520_000).await;
    let rev2 = compute_reverse(&pool, TEST_DEVICE, undo_op.seq)
        .await
        .unwrap();
    match &rev2 {
        OpPayload::MoveBlock(p) => {
            assert_eq!(p.new_parent_id, Some(BlockId::test_id("PAGE2")));
            assert_eq!(p.new_position, 5);
        }
        other => panic!("Expected MoveBlock, got {other:?}"),
    }
}

#[tokio::test]
async fn undo_chain_create_delete_restore() {
    let (pool, _dir) = test_pool().await;
    let create = append_op(
        &pool,
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::test_id("BLK_UC3"),
            block_type: "content".into(),
            parent_id: None,
            position: Some(0),
            index: None,
            content: "ephemeral".into(),
            space_id: None,
        }),
        FIXED_TS,
    )
    .await;
    let rev1 = compute_reverse(&pool, TEST_DEVICE, create.seq)
        .await
        .unwrap();
    assert!(matches!(&rev1, OpPayload::DeleteBlock(p) if p.block_id == "BLK_UC3"));
    let delete_op = append_op(&pool, rev1, 1_736_942_460_000).await;
    let rev2 = compute_reverse(&pool, TEST_DEVICE, delete_op.seq)
        .await
        .unwrap();
    assert!(matches!(&rev2, OpPayload::RestoreBlock(p) if p.block_id == "BLK_UC3"));
    let restore_op = append_op(&pool, rev2, 1_736_942_520_000).await;
    let rev3 = compute_reverse(&pool, TEST_DEVICE, restore_op.seq)
        .await
        .unwrap();
    assert!(matches!(&rev3, OpPayload::DeleteBlock(p) if p.block_id == "BLK_UC3"));
}

#[tokio::test]
async fn reverse_set_property_value_num() {
    let (pool, _dir) = test_pool().await;
    let set1 = append_op(
        &pool,
        OpPayload::SetProperty(SetPropertyPayload {
            block_id: BlockId::test_id("BLK_PN"),
            key: "score".into(),
            value_text: None,
            value_num: Some(42.0),
            value_date: None,
            value_ref: None,
            value_bool: None,
            prior: None,
            value_list: None,
        }),
        FIXED_TS,
    )
    .await;
    assert!(matches!(
        compute_reverse(&pool, TEST_DEVICE, set1.seq).await.unwrap(),
        OpPayload::DeleteProperty(_)
    ));
    let set2 = append_op(
        &pool,
        OpPayload::SetProperty(SetPropertyPayload {
            block_id: BlockId::test_id("BLK_PN"),
            key: "score".into(),
            value_text: None,
            value_num: Some(99.0),
            value_date: None,
            value_ref: None,
            value_bool: None,
            prior: None,
            value_list: None,
        }),
        1_736_942_460_000,
    )
    .await;
    match compute_reverse(&pool, TEST_DEVICE, set2.seq).await.unwrap() {
        OpPayload::SetProperty(p) => assert_eq!(p.value_num, Some(42.0)),
        other => panic!("Expected SetProperty, got {other:?}"),
    }
}

#[tokio::test]
async fn reverse_set_property_value_date() {
    let (pool, _dir) = test_pool().await;
    let set1 = append_op(
        &pool,
        OpPayload::SetProperty(SetPropertyPayload {
            block_id: BlockId::test_id("BLK_PD"),
            key: "due-date".into(),
            value_text: None,
            value_num: None,
            value_date: Some("2025-06-15".into()),
            value_ref: None,
            value_bool: None,
            prior: None,
            value_list: None,
        }),
        FIXED_TS,
    )
    .await;
    assert!(matches!(
        compute_reverse(&pool, TEST_DEVICE, set1.seq).await.unwrap(),
        OpPayload::DeleteProperty(_)
    ));
    let set2 = append_op(
        &pool,
        OpPayload::SetProperty(SetPropertyPayload {
            block_id: BlockId::test_id("BLK_PD"),
            key: "due-date".into(),
            value_text: None,
            value_num: None,
            value_date: Some("2025-12-31".into()),
            value_ref: None,
            value_bool: None,
            prior: None,
            value_list: None,
        }),
        1_736_942_460_000,
    )
    .await;
    match compute_reverse(&pool, TEST_DEVICE, set2.seq).await.unwrap() {
        OpPayload::SetProperty(p) => assert_eq!(p.value_date, Some("2025-06-15".into())),
        other => panic!("Expected SetProperty, got {other:?}"),
    }
}

/// Regression: reversing a `set_property` whose prior op was a
/// boolean must restore the prior `value_bool`. Without this, the rebuilt
/// payload would have all-None typed values, failing
/// `validate_set_property` with a count == 0 error.
#[tokio::test]
async fn reverse_set_property_value_bool() {
    let (pool, _dir) = test_pool().await;
    let set1 = append_op(
        &pool,
        OpPayload::SetProperty(SetPropertyPayload {
            block_id: BlockId::test_id("BLK_PB"),
            key: "flag".into(),
            value_text: None,
            value_num: None,
            value_date: None,
            value_ref: None,
            value_bool: Some(true),
            prior: None,
            value_list: None,
        }),
        FIXED_TS,
    )
    .await;
    assert!(matches!(
        compute_reverse(&pool, TEST_DEVICE, set1.seq).await.unwrap(),
        OpPayload::DeleteProperty(_)
    ));
    let set2 = append_op(
        &pool,
        OpPayload::SetProperty(SetPropertyPayload {
            block_id: BlockId::test_id("BLK_PB"),
            key: "flag".into(),
            value_text: None,
            value_num: None,
            value_date: None,
            value_ref: None,
            value_bool: Some(false),
            prior: None,
            value_list: None,
        }),
        1_736_942_460_000,
    )
    .await;
    match compute_reverse(&pool, TEST_DEVICE, set2.seq).await.unwrap() {
        OpPayload::SetProperty(p) => {
            assert_eq!(p.value_bool, Some(true));
            assert!(p.value_text.is_none());
            assert!(p.value_num.is_none());
            assert!(p.value_date.is_none());
            assert!(p.value_ref.is_none());
        }
        other => panic!("Expected SetProperty, got {other:?}"),
    }
}

/// Regression: reversing a `delete_property` whose prior op was a
/// boolean must restore the prior `value_bool` so the redo path emits a
/// valid `SetProperty` payload (exactly-one-value).
#[tokio::test]
async fn reverse_delete_property_restores_value_bool() {
    let (pool, _dir) = test_pool().await;
    append_op(
        &pool,
        OpPayload::SetProperty(SetPropertyPayload {
            block_id: BlockId::test_id("BLK_PBD"),
            key: "flag".into(),
            value_text: None,
            value_num: None,
            value_date: None,
            value_ref: None,
            value_bool: Some(true),
            prior: None,
            value_list: None,
        }),
        FIXED_TS,
    )
    .await;
    let del = append_op(
        &pool,
        OpPayload::DeleteProperty(DeletePropertyPayload {
            block_id: BlockId::test_id("BLK_PBD"),
            key: "flag".into(),
            prior: None,
        }),
        1_736_942_460_000,
    )
    .await;
    match compute_reverse(&pool, TEST_DEVICE, del.seq).await.unwrap() {
        OpPayload::SetProperty(p) => assert_eq!(p.value_bool, Some(true)),
        other => panic!("Expected SetProperty, got {other:?}"),
    }
}

#[tokio::test]
async fn reverse_edit_same_timestamp_uses_seq_ordering() {
    let (pool, _dir) = test_pool().await;
    append_op(
        &pool,
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::test_id("BLK_SEQ"),
            block_type: "content".into(),
            parent_id: None,
            position: Some(0),
            index: None,
            content: "v0".into(),
            space_id: None,
        }),
        FIXED_TS,
    )
    .await;
    let same_ts: i64 = 1_736_942_460_000;
    append_op(
        &pool,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: BlockId::test_id("BLK_SEQ"),
            to_text: "v1".into(),
            prev_edit: None,
            prior_text: None,
        }),
        same_ts,
    )
    .await;
    let edit2 = append_op(
        &pool,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: BlockId::test_id("BLK_SEQ"),
            to_text: "v2".into(),
            prev_edit: None,
            prior_text: None,
        }),
        same_ts,
    )
    .await;
    match compute_reverse(&pool, TEST_DEVICE, edit2.seq)
        .await
        .unwrap()
    {
        OpPayload::EditBlock(p) => assert_eq!(p.to_text, "v1"),
        other => panic!("Expected EditBlock, got {other:?}"),
    }
}

#[tokio::test]
async fn reverse_edit_block_prev_edit_points_to_reversed_op_from_different_device() {
    let (pool, _dir) = test_pool().await;
    let dev_b = "device-B";
    append_op(
        &pool,
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::test_id("BLK_XD"),
            block_type: "content".into(),
            parent_id: None,
            position: Some(0),
            index: None,
            content: "original".into(),
            space_id: None,
        }),
        FIXED_TS,
    )
    .await;
    let edit_b = append_local_op_at(
        &pool,
        dev_b,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: BlockId::test_id("BLK_XD"),
            to_text: "edited by B".into(),
            prev_edit: Some((TEST_DEVICE.to_owned(), 1)),
            prior_text: None,
        }),
        1_736_942_460_000,
    )
    .await
    .unwrap();
    let reverse = compute_reverse(&pool, dev_b, edit_b.seq).await.unwrap();
    match reverse {
        OpPayload::EditBlock(ref p) => {
            assert_eq!(p.to_text, "original");
            let (dev, seq) = p.prev_edit.as_ref().unwrap();
            assert_eq!(dev, dev_b);
            assert_eq!(*seq, edit_b.seq);
        }
        _ => panic!("expected EditBlock"),
    }
}

#[tokio::test]
async fn reverse_delete_attachment_returns_add_attachment_with_metadata() {
    let (pool, _dir) = test_pool().await;
    append_op(
        &pool,
        OpPayload::AddAttachment(agaric_store::op::AddAttachmentPayload {
            attachment_id: BlockId::test_id("ATT_001"),
            block_id: BlockId::test_id("BLK_ATT"),
            mime_type: "image/png".into(),
            filename: "photo.png".into(),
            size_bytes: 2048,
            fs_path: "/data/photo.png".into(),
            content_hash: None,
        }),
        FIXED_TS,
    )
    .await;
    let del = append_op(
        &pool,
        OpPayload::DeleteAttachment(agaric_store::op::DeleteAttachmentPayload {
            attachment_id: BlockId::test_id("ATT_001"),
            fs_path: "attachments/att_001.bin".into(),
            filename: "att_001.bin".into(),
        }),
        1_736_942_460_000,
    )
    .await;
    match compute_reverse(&pool, TEST_DEVICE, del.seq).await.unwrap() {
        OpPayload::AddAttachment(p) => {
            assert_eq!(p.attachment_id, "ATT_001");
            assert_eq!(p.block_id, "BLK_ATT");
        }
        other => panic!("Expected AddAttachment, got {other:?}"),
    }
}

/// `add ("photo.png") → rename ("receipt-2024.png") → delete → undo`
/// must restore the POST-rename name.
///
/// `reverse_delete_attachment` rebuilds the reverse from the original
/// `add_attachment` payload, so before #4262 every field it restored was the
/// field the row was *born* with. `rename_attachment` is a first-class op with
/// its own forward apply and its own reverse, so the name on the add payload is
/// stale the moment a rename lands — and the undo resurrected the row under a
/// name the user had already changed away from.
///
/// This pins the SINGLE-OP kernel directly (the batch twin is pinned by
/// `compute_reverse_batch_matches_per_op_loop`): #4253's review found the
/// kernel's `fs_path` adoption was untested and "deleting that one line would
/// leave the suite green".
#[tokio::test]
async fn reverse_delete_attachment_restores_the_post_rename_filename_4262() {
    let (pool, _dir) = test_pool().await;
    append_op(
        &pool,
        OpPayload::AddAttachment(agaric_store::op::AddAttachmentPayload {
            attachment_id: BlockId::test_id("ATT_4262"),
            block_id: BlockId::test_id("BLK_4262"),
            mime_type: "image/png".into(),
            filename: "photo.png".into(),
            size_bytes: 2048,
            fs_path: "attachments/photo.png".into(),
            content_hash: None,
        }),
        FIXED_TS,
    )
    .await;
    // The rename the user actually performed. It does not feed the reverse
    // lookup (which finds the `add_attachment`); it is here because it is what
    // makes the live row's name diverge from the add payload's in production,
    // and the delete below carries the result.
    append_op(
        &pool,
        OpPayload::RenameAttachment(agaric_store::op::RenameAttachmentPayload {
            attachment_id: BlockId::test_id("ATT_4262"),
            old_filename: "photo.png".into(),
            new_filename: "receipt-2024.png".into(),
        }),
        FIXED_TS + 60_000,
    )
    .await;
    // What `delete_attachment_inner` writes: `filename` read from the LIVE row
    // inside the delete's own transaction, hence post-rename. `fs_path` is
    // deliberately UNCHANGED from the add's — a rename does not move the file
    // — so this fixture isolates the `filename` adoption from the #3706
    // `fs_path` one instead of letting either cover for the other.
    let del = append_op(
        &pool,
        OpPayload::DeleteAttachment(agaric_store::op::DeleteAttachmentPayload {
            attachment_id: BlockId::test_id("ATT_4262"),
            fs_path: "attachments/photo.png".into(),
            filename: "receipt-2024.png".into(),
        }),
        FIXED_TS + 120_000,
    )
    .await;
    match compute_reverse(&pool, TEST_DEVICE, del.seq).await.unwrap() {
        OpPayload::AddAttachment(p) => {
            assert_eq!(
                p.filename, "receipt-2024.png",
                "#4262: undoing the delete must bring the attachment back under the \
                 name it was deleted with, not the name it was created with"
            );
            // The untouched fields must stay untouched — an adoption that
            // overwrote more than it should would still satisfy the assert above.
            assert_eq!(p.fs_path, "attachments/photo.png");
            assert_eq!(p.mime_type, "image/png");
            assert_eq!(p.size_bytes, 2048);
            assert_eq!(p.block_id, "BLK_4262");
        }
        other => panic!("Expected AddAttachment, got {other:?}"),
    }
}

/// #4262, the other half: a LEGACY `delete_attachment` op — one written before
/// the payload had a `filename` field at all — must still fall back to the
/// original `add_attachment`'s name rather than restoring an empty one.
///
/// `filename` is `#[serde(default)]`, so such a record deserializes with
/// `filename == ""`. That empty string is the sentinel `adopt_delete_time_state`
/// reads as "nothing was recorded"; adopting it unconditionally would blank the
/// name of every attachment restored from a pre-#4262 op.
///
/// The delete row is INSERTed with the genuine pre-#4262 JSON rather than
/// built from a `DeleteAttachmentPayload { filename: String::new(), .. }`, so
/// this exercises the serde default itself and not just the guard behind it.
/// (`op_log` is append-only — migration 0036's trigger rejects `UPDATE` — so
/// the legacy shape has to be written at INSERT time.)
#[tokio::test]
async fn reverse_delete_attachment_legacy_payload_without_filename_falls_back_to_the_add_name_4262()
{
    let (pool, _dir) = test_pool().await;
    let add = append_op(
        &pool,
        OpPayload::AddAttachment(agaric_store::op::AddAttachmentPayload {
            attachment_id: BlockId::test_id("ATT_4262L"),
            block_id: BlockId::test_id("BLK_4262L"),
            mime_type: "image/png".into(),
            filename: "photo.png".into(),
            size_bytes: 2048,
            fs_path: "attachments/photo.png".into(),
            content_hash: None,
        }),
        FIXED_TS,
    )
    .await;

    // The pre-#4262 wire shape: `fs_path` present (delete-time capture added it), `filename`
    // absent entirely. This is the JSON sitting in every op log written
    // before this fix.
    let att_id = BlockId::test_id("ATT_4262L").as_str().to_owned();
    let legacy_seq = add.seq + 1;
    sqlx::query(
        "INSERT INTO op_log \
         (device_id, seq, parent_seqs, hash, op_type, payload, created_at, attachment_id) \
         VALUES (?, ?, NULL, ?, 'delete_attachment', ?, ?, ?)",
    )
    .bind(TEST_DEVICE)
    .bind(legacy_seq)
    .bind("hash-legacy-4262")
    .bind(format!(
        r#"{{"attachment_id":"{att_id}","fs_path":"attachments/photo.png"}}"#
    ))
    .bind(FIXED_TS + 60_000)
    .bind(&att_id)
    .execute(&pool)
    .await
    .unwrap();

    match compute_reverse(&pool, TEST_DEVICE, legacy_seq)
        .await
        .unwrap()
    {
        OpPayload::AddAttachment(p) => assert_eq!(
            p.filename, "photo.png",
            "#4262: a pre-field delete op records no delete-time name, so the \
             reverse must keep the original add_attachment's — restoring an \
             empty filename would be worse than the stale one this fixes"
        ),
        other => panic!("Expected AddAttachment, got {other:?}"),
    }
}

/// The OTHER legacy shape — a pre-`fs_path` `delete_attachment` op, written
/// before the payload had an `fs_path` field either. `fs_path` is
/// `#[serde(default)]`, so it deserializes to `""`, and that empty string is
/// the same "nothing was recorded" sentinel the `filename` sibling above
/// tests: the reverse must keep the original `add_attachment`'s path.
///
/// Adopting the empty string instead restores a row naming NO file, which the
/// #3706 byte-existence guard then refuses — and every fixture in this suite
/// carried a non-empty delete-time `fs_path`, so nothing distinguished
/// "empty is a sentinel" from "empty is a path".
#[tokio::test]
async fn reverse_delete_attachment_legacy_payload_without_fs_path_keeps_the_add_path_4655() {
    let (pool, _dir) = test_pool().await;
    let add = append_op(
        &pool,
        OpPayload::AddAttachment(agaric_store::op::AddAttachmentPayload {
            attachment_id: BlockId::test_id("ATT_4655L"),
            block_id: BlockId::test_id("BLK_4655L"),
            mime_type: "image/png".into(),
            filename: "photo.png".into(),
            size_bytes: 2048,
            fs_path: "attachments/photo.png".into(),
            content_hash: None,
        }),
        FIXED_TS,
    )
    .await;

    // The pre-`fs_path` wire shape: neither `fs_path` nor `filename` present.
    // `op_log` is append-only (migration 0036 rejects UPDATE), so the legacy
    // shape has to be written at INSERT time, same as the sibling above.
    let att_id = BlockId::test_id("ATT_4655L").as_str().to_owned();
    let legacy_seq = add.seq + 1;
    sqlx::query(
        "INSERT INTO op_log \
         (device_id, seq, parent_seqs, hash, op_type, payload, created_at, attachment_id) \
         VALUES (?, ?, NULL, ?, 'delete_attachment', ?, ?, ?)",
    )
    .bind(TEST_DEVICE)
    .bind(legacy_seq)
    .bind("hash-legacy-4655")
    .bind(format!(r#"{{"attachment_id":"{att_id}"}}"#))
    .bind(FIXED_TS + 60_000)
    .bind(&att_id)
    .execute(&pool)
    .await
    .unwrap();

    match compute_reverse(&pool, TEST_DEVICE, legacy_seq)
        .await
        .unwrap()
    {
        OpPayload::AddAttachment(p) => {
            assert_eq!(
                p.fs_path, "attachments/photo.png",
                "#4655: a pre-`fs_path` delete op records no delete-time path, so the \
                 reverse must keep the original add_attachment's — adopting the \
                 empty default restores a row that names no file at all"
            );
            assert_eq!(
                p.filename, "photo.png",
                "#4262: same for the name, which this shape also lacks"
            );
        }
        other => panic!("Expected AddAttachment, got {other:?}"),
    }
}

#[tokio::test]
async fn reverse_delete_attachment_no_add_op_returns_non_reversible() {
    let (pool, _dir) = test_pool().await;
    let del = append_op(
        &pool,
        OpPayload::DeleteAttachment(agaric_store::op::DeleteAttachmentPayload {
            attachment_id: BlockId::test_id("ATT_ORPHAN"),
            fs_path: "attachments/orphan.bin".into(),
            filename: "orphan.bin".into(),
        }),
        FIXED_TS,
    )
    .await;
    assert!(matches!(
        compute_reverse(&pool, TEST_DEVICE, del.seq).await,
        Err(AppError::NonReversible { .. })
    ));
}

#[tokio::test]
async fn reverse_delete_attachment_roundtrip() {
    let (pool, _dir) = test_pool().await;
    let add_rec = append_op(
        &pool,
        OpPayload::AddAttachment(agaric_store::op::AddAttachmentPayload {
            attachment_id: BlockId::test_id("ATT_RT"),
            block_id: BlockId::test_id("BLK_RT"),
            mime_type: "application/pdf".into(),
            filename: "doc.pdf".into(),
            size_bytes: 4096,
            fs_path: "/data/doc.pdf".into(),
            content_hash: None,
        }),
        FIXED_TS,
    )
    .await;
    let rev1 = compute_reverse(&pool, TEST_DEVICE, add_rec.seq)
        .await
        .unwrap();
    assert!(matches!(rev1, OpPayload::DeleteAttachment(ref p) if p.attachment_id == "ATT_RT"));
    let del_rec = append_op(&pool, rev1, 1_736_942_460_000).await;
    match compute_reverse(&pool, TEST_DEVICE, del_rec.seq)
        .await
        .unwrap()
    {
        OpPayload::AddAttachment(p) => assert_eq!(p.attachment_id, "ATT_RT"),
        other => panic!("Expected AddAttachment, got {other:?}"),
    }
}

#[tokio::test]
async fn reverse_set_reserved_property_todo_state() {
    let (pool, _dir) = test_pool().await;
    let rec = append_op(
        &pool,
        OpPayload::SetProperty(SetPropertyPayload {
            block_id: BlockId::test_id("BLK_TS1"),
            key: "todo_state".into(),
            value_text: Some("TODO".into()),
            value_num: None,
            value_date: None,
            value_ref: None,
            value_bool: None,
            prior: None,
            value_list: None,
        }),
        FIXED_TS,
    )
    .await;
    assert!(
        matches!(compute_reverse(&pool, TEST_DEVICE, rec.seq).await.unwrap(), OpPayload::DeleteProperty(ref p) if p.key == "todo_state")
    );
}

#[tokio::test]
async fn reverse_set_reserved_property_todo_state_with_prior() {
    let (pool, _dir) = test_pool().await;
    append_op(
        &pool,
        OpPayload::SetProperty(SetPropertyPayload {
            block_id: BlockId::test_id("BLK_TS2"),
            key: "todo_state".into(),
            value_text: Some("TODO".into()),
            value_num: None,
            value_date: None,
            value_ref: None,
            value_bool: None,
            prior: None,
            value_list: None,
        }),
        1_736_942_400_000,
    )
    .await;
    let rec = append_op(
        &pool,
        OpPayload::SetProperty(SetPropertyPayload {
            block_id: BlockId::test_id("BLK_TS2"),
            key: "todo_state".into(),
            value_text: Some("DONE".into()),
            value_num: None,
            value_date: None,
            value_ref: None,
            value_bool: None,
            prior: None,
            value_list: None,
        }),
        1_736_942_460_000,
    )
    .await;
    match compute_reverse(&pool, TEST_DEVICE, rec.seq).await.unwrap() {
        OpPayload::SetProperty(p) => assert_eq!(p.value_text, Some("TODO".into())),
        other => panic!("Expected SetProperty, got {other:?}"),
    }
}

#[tokio::test]
async fn reverse_delete_reserved_property_todo_state() {
    let (pool, _dir) = test_pool().await;
    append_op(
        &pool,
        OpPayload::SetProperty(SetPropertyPayload {
            block_id: BlockId::test_id("BLK_TS3"),
            key: "todo_state".into(),
            value_text: Some("DOING".into()),
            value_num: None,
            value_date: None,
            value_ref: None,
            value_bool: None,
            prior: None,
            value_list: None,
        }),
        1_736_942_400_000,
    )
    .await;
    let rec = append_op(
        &pool,
        OpPayload::DeleteProperty(DeletePropertyPayload {
            block_id: BlockId::test_id("BLK_TS3"),
            key: "todo_state".into(),
            prior: None,
        }),
        1_736_942_460_000,
    )
    .await;
    match compute_reverse(&pool, TEST_DEVICE, rec.seq).await.unwrap() {
        OpPayload::SetProperty(p) => assert_eq!(p.value_text, Some("DOING".into())),
        other => panic!("Expected SetProperty, got {other:?}"),
    }
}

#[tokio::test]
async fn reverse_set_reserved_property_priority_with_prior() {
    let (pool, _dir) = test_pool().await;
    append_op(
        &pool,
        OpPayload::SetProperty(SetPropertyPayload {
            block_id: BlockId::test_id("BLK_PR1"),
            key: "priority".into(),
            value_text: Some("A".into()),
            value_num: None,
            value_date: None,
            value_ref: None,
            value_bool: None,
            prior: None,
            value_list: None,
        }),
        1_736_942_400_000,
    )
    .await;
    let rec = append_op(
        &pool,
        OpPayload::SetProperty(SetPropertyPayload {
            block_id: BlockId::test_id("BLK_PR1"),
            key: "priority".into(),
            value_text: Some("C".into()),
            value_num: None,
            value_date: None,
            value_ref: None,
            value_bool: None,
            prior: None,
            value_list: None,
        }),
        1_736_942_460_000,
    )
    .await;
    match compute_reverse(&pool, TEST_DEVICE, rec.seq).await.unwrap() {
        OpPayload::SetProperty(p) => assert_eq!(p.value_text, Some("A".into())),
        other => panic!("Expected SetProperty, got {other:?}"),
    }
}

#[tokio::test]
async fn reverse_set_reserved_property_due_date_with_prior() {
    let (pool, _dir) = test_pool().await;
    append_op(
        &pool,
        OpPayload::SetProperty(SetPropertyPayload {
            block_id: BlockId::test_id("BLK_DD1"),
            key: "due_date".into(),
            value_text: Some("2025-06-15".into()),
            value_num: None,
            value_date: None,
            value_ref: None,
            value_bool: None,
            prior: None,
            value_list: None,
        }),
        1_736_942_400_000,
    )
    .await;
    let rec = append_op(
        &pool,
        OpPayload::SetProperty(SetPropertyPayload {
            block_id: BlockId::test_id("BLK_DD1"),
            key: "due_date".into(),
            value_text: Some("2025-12-31".into()),
            value_num: None,
            value_date: None,
            value_ref: None,
            value_bool: None,
            prior: None,
            value_list: None,
        }),
        1_736_942_460_000,
    )
    .await;
    match compute_reverse(&pool, TEST_DEVICE, rec.seq).await.unwrap() {
        OpPayload::SetProperty(p) => assert_eq!(p.value_text, Some("2025-06-15".into())),
        other => panic!("Expected SetProperty, got {other:?}"),
    }
}

#[tokio::test]
async fn reverse_set_reserved_property_scheduled_date_with_prior() {
    let (pool, _dir) = test_pool().await;
    append_op(
        &pool,
        OpPayload::SetProperty(SetPropertyPayload {
            block_id: BlockId::test_id("BLK_SD1"),
            key: "scheduled_date".into(),
            value_text: Some("2025-06-15".into()),
            value_num: None,
            value_date: None,
            value_ref: None,
            value_bool: None,
            prior: None,
            value_list: None,
        }),
        1_736_942_400_000,
    )
    .await;
    let rec = append_op(
        &pool,
        OpPayload::SetProperty(SetPropertyPayload {
            block_id: BlockId::test_id("BLK_SD1"),
            key: "scheduled_date".into(),
            value_text: Some("2025-12-31".into()),
            value_num: None,
            value_date: None,
            value_ref: None,
            value_bool: None,
            prior: None,
            value_list: None,
        }),
        1_736_942_460_000,
    )
    .await;
    match compute_reverse(&pool, TEST_DEVICE, rec.seq).await.unwrap() {
        OpPayload::SetProperty(p) => assert_eq!(p.value_text, Some("2025-06-15".into())),
        other => panic!("Expected SetProperty, got {other:?}"),
    }
}

/// Pin the batched `compute_reverse_batch` output byte-for-byte against
/// the legacy `for op in ops { compute_reverse(...) }` loop. The batch
/// path is a pure read-path optimisation — any divergence is a
/// correctness regression in the undo engine.
///
/// Seeds a 20-op mixed batch covering edit_block, move_block,
/// set_property, and add_attachment plus the support history each
/// reverse needs to find prior context. Then asserts:
///   * `compute_reverse_batch(&mut pool.acquire().await.unwrap(), &records).await == legacy`
///   * `legacy` is produced by the per-op `compute_reverse` loop.
#[tokio::test]
async fn compute_reverse_batch_matches_per_op_loop() {
    use agaric_engine::reverse::{compute_reverse_batch, get_op_records_batch};

    let (pool, _dir) = test_pool().await;

    // -- seed support history (5 distinct blocks + 5 attachments) ----
    //
    // Each block carries a create + an edit + a move so the
    // edit_block / move_block reverse lookups find prior context.
    // Each property block carries a `priority=low` seed so the
    // set_property reverse finds something to roll back to. Each
    // attachment block carries an `add_attachment` whose paired
    // `delete_attachment` we will later target.
    let blocks: Vec<&str> = vec!["B3_BLK1", "B3_BLK2", "B3_BLK3", "B3_BLK4", "B3_BLK5"];
    let mut ts = 0i64;
    let next_ts = |ts: &mut i64| -> i64 {
        *ts += 1;
        1_736_942_400_000 + *ts * 60_000
    };

    // Remember each block's `create_block` op so the edits below
    // can carry a REALISTIC `prev_edit` pointer. Production never emits
    // `prev_edit: None` for an `edit_block` — `find_prev_edit_in_tx`
    // stamps the pointer on every local edit — and `None` is precisely
    // the shape where the pointer-first and timestamp-scan kernels
    // trivially agree, so seeding it made this oracle blind.
    let mut create_refs: std::collections::HashMap<&str, (String, i64)> =
        std::collections::HashMap::new();

    // Every seeded prior is DISTINCT PER BLOCK — the create's
    // `position`, the `priority` value, the `todo_state` value. The batch
    // kernel reads each op-type's prefetched priors through a per-type cursor
    // it advances itself, so a cursor that stops advancing (or advances
    // wrongly) hands op #2 op #1's prior. With every block seeded at the same
    // `position: Some(1)` / `"low"` / one state, the priors were
    // INDISTINGUISHABLE and a stuck cursor produced the identical answer —
    // the whole fixture could not see it.
    let todo_states: [&str; 5] = ["TODO", "DOING", "DONE", "WAITING", "CANCELED"];
    for (i, bid) in blocks.iter().enumerate() {
        let seed_pos = i64::try_from(i + 1).expect("fixture index fits i64");
        let create_rec = append_op(
            &pool,
            OpPayload::CreateBlock(CreateBlockPayload {
                block_id: BlockId::test_id(bid),
                block_type: "content".into(),
                parent_id: Some(BlockId::test_id("B3_ROOT")),
                position: Some(seed_pos),
                index: None,
                content: format!("{bid} v0"),
                space_id: None,
            }),
            next_ts(&mut ts),
        )
        .await;
        create_refs.insert(bid, (create_rec.device_id.clone(), create_rec.seq));
        append_op(
            &pool,
            OpPayload::SetProperty(SetPropertyPayload {
                block_id: BlockId::test_id(bid),
                key: "priority".into(),
                value_text: Some(format!("p{i}")),
                value_num: None,
                value_date: None,
                value_ref: None,
                value_bool: None,
                prior: None,
                value_list: None,
            }),
            next_ts(&mut ts),
        )
        .await;
        // The prior the `delete_property` group below rolls back to.
        append_op(
            &pool,
            OpPayload::SetProperty(SetPropertyPayload {
                block_id: BlockId::test_id(bid),
                key: "todo_state".into(),
                value_text: Some(todo_states[i].into()),
                value_num: None,
                value_date: None,
                value_ref: None,
                value_bool: None,
                prior: None,
                value_list: None,
            }),
            next_ts(&mut ts),
        )
        .await;
    }

    // -- 20-op mixed batch -------------------------------------------
    //
    // Distribution (4 each):
    //   * 4 × edit_block  — change content
    //   * 4 × move_block  — reparent under "B3_NEW_PARENT"
    //   * 4 × set_property — bump priority to "high"
    //   * 4 × add_attachment — net-new attachment per block
    //   * 4 × delete_attachment — soft-delete each just-added attachment
    let mut op_refs: Vec<agaric_store::op::OpRef> = Vec::new();

    // The oracle must exercise BOTH arms of the shared decision.
    // Stamping a RESOLVING pointer on every edit covers the pointer arm but
    // leaves `fetch_prior_text_batch` — the batch module's hand-copied
    // TIMESTAMP-FALLBACK SQL — completely unexercised, i.e. it swaps the
    // original `prev_edit: None` blindness for its mirror image. B3_BLK1
    // therefore deliberately keeps `prev_edit: None` (the shape production
    // still emits for pre-#1526 ops and for the first local edit of a
    // peer-originated block), and gets a prior history that makes the
    // fallback scan decisive on BOTH axes the copy must mirror:
    //   * ORDER — two local candidates ("v0" create, "v0.5" edit), so a
    //     drifted `ORDER BY` picks the create instead of the newest edit;
    //   * PROVENANCE — a replicated audit row that is the timestamp-NEWEST
    //     candidate, so a copy missing `is_replicated = 0`
    //     picks never-applied foreign text.
    // The per-op kernel resolves through the shared primitive, so either
    // drift in the batch copy breaks parity here.
    append_op(
        &pool,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: BlockId::test_id("B3_BLK1"),
            to_text: "B3_BLK1 v0.5".into(),
            prev_edit: Some(create_refs["B3_BLK1"].clone()),
            prior_text: None,
        }),
        next_ts(&mut ts),
    )
    .await;
    append_replicated_op(
        &pool,
        "b3-audit-remote",
        1,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: BlockId::test_id("B3_BLK1"),
            to_text: "FOREIGN-never-applied".into(),
            prev_edit: None,
            prior_text: None,
        }),
        next_ts(&mut ts),
    )
    .await;

    for bid in &blocks[..4] {
        let rec = append_op(
            &pool,
            OpPayload::EditBlock(EditBlockPayload {
                block_id: BlockId::test_id(bid),
                to_text: format!("{bid} v1"),
                // B3_BLK1 exercises the fallback arm; the rest the pointer
                // arm. See the note above.
                prev_edit: if *bid == "B3_BLK1" {
                    None
                } else {
                    Some(create_refs[bid].clone())
                },
                prior_text: None,
            }),
            next_ts(&mut ts),
        )
        .await;
        op_refs.push(agaric_store::op::OpRef {
            device_id: rec.device_id,
            seq: rec.seq,
        });
    }
    for bid in &blocks[..4] {
        let rec = append_op(
            &pool,
            OpPayload::MoveBlock(MoveBlockPayload {
                block_id: BlockId::test_id(bid),
                new_parent_id: Some(BlockId::test_id("B3_NEW_PARENT")),
                new_position: 9,
                new_index: None,
                prior: None,
            }),
            next_ts(&mut ts),
        )
        .await;
        op_refs.push(agaric_store::op::OpRef {
            device_id: rec.device_id,
            seq: rec.seq,
        });
    }
    for bid in &blocks[..4] {
        let rec = append_op(
            &pool,
            OpPayload::SetProperty(SetPropertyPayload {
                block_id: BlockId::test_id(bid),
                key: "priority".into(),
                value_text: Some("high".into()),
                value_num: None,
                value_date: None,
                value_ref: None,
                value_bool: None,
                prior: None,
                value_list: None,
            }),
            next_ts(&mut ts),
        )
        .await;
        op_refs.push(agaric_store::op::OpRef {
            device_id: rec.device_id,
            seq: rec.seq,
        });
    }
    // `delete_property` — the fifth context-bearing op-type, and the
    // one this oracle never covered. Its whole batch path was unexercised:
    // deleting the `OpType::DeleteProperty` arm from the bucketing match, or
    // breaking its result cursor, left the entire suite green.
    //
    // TWO of them, on different blocks whose `todo_state` priors DIFFER, so
    // the cursor has to advance to answer both correctly.
    let del_prop_base = op_refs.len();
    for bid in &blocks[..2] {
        let rec = append_op(
            &pool,
            OpPayload::DeleteProperty(DeletePropertyPayload {
                block_id: BlockId::test_id(bid),
                key: "todo_state".into(),
                prior: None,
            }),
            next_ts(&mut ts),
        )
        .await;
        op_refs.push(agaric_store::op::OpRef {
            device_id: rec.device_id,
            seq: rec.seq,
        });
    }
    // 4 × add_attachment — record so we can target the matching delete.
    //
    // The reverse of an `add_attachment` is no longer a pure payload
    // transform — it mints a `delete_attachment` describing the LIVE
    // `attachments` row — so the batch kernel gained a prefetch
    // (`fetch_live_attachment_state_batch`) that the single-op kernel does not
    // share. Seeding a live row per attachment whose `fs_path` AND `filename`
    // both DIFFER from the add payload's is what makes this oracle able to see
    // that prefetch drift: with no rows seeded, both kernels take the
    // row-is-gone fallback and agree whether or not either reads the DB at all.
    //
    // `attachments.block_id` is a FK to `blocks` under `foreign_keys = ON`, so
    // the holder blocks — which until now existed only as op_log rows — have to
    // be real.
    for bid in &blocks[..4] {
        sqlx::query("INSERT INTO blocks (id, block_type, content) VALUES (?, 'content', 'holder')")
            .bind(BlockId::test_id(bid).as_str())
            .execute(&pool)
            .await
            .unwrap();
    }
    let add_att_base = op_refs.len();
    let mut att_ids: Vec<String> = Vec::new();
    for (i, bid) in blocks[..4].iter().enumerate() {
        let att_id = format!("B3_ATT_{i:02}");
        let rec = append_op(
            &pool,
            OpPayload::AddAttachment(agaric_store::op::AddAttachmentPayload {
                attachment_id: BlockId::test_id(&att_id),
                block_id: BlockId::test_id(bid),
                mime_type: "image/png".into(),
                filename: format!("{att_id}.png"),
                size_bytes: 1024,
                fs_path: format!("/tmp/{att_id}.png"),
                content_hash: None,
            }),
            next_ts(&mut ts),
        )
        .await;
        op_refs.push(agaric_store::op::OpRef {
            device_id: rec.device_id,
            seq: rec.seq,
        });
        // The live row, repointed onto a shared blob AND renamed —
        // both fields differ from the add payload above.
        sqlx::query(
            "INSERT INTO attachments (id, block_id, mime_type, filename, size_bytes, fs_path, created_at) \
             VALUES (?, ?, 'image/png', ?, 1024, ?, 0)",
        )
        .bind(BlockId::test_id(&att_id).as_str())
        .bind(BlockId::test_id(bid).as_str())
        .bind(format!("live_{att_id}.png"))
        .bind(format!("attachments/live_blob_{att_id}.png"))
        .execute(&pool)
        .await
        .unwrap();
        att_ids.push(att_id);
    }

    // A SECOND `add_attachment` naming an `attachment_id` already in
    // this batch — the "add, undone and redone, reverted again in one sweep"
    // shape. `fetch_live_attachment_state_batch` maps its fetched rows back to
    // ops BY ID, not by index, and that is what makes every occurrence resolve
    // rather than only the first; nothing exercised it, because the four adds
    // above carry four DISTINCT ids and the `delete_attachment` ops bucket
    // separately. So a regression to index-based mapping reddened nothing.
    //
    // Index-based mapping cannot survive this: the `IN (...)` returns four
    // rows for the five bound ids (SQLite yields one row per matching id, not
    // one per bind), so the fifth op would zip past the end and take the
    // row-is-gone fallback — the ADD PAYLOAD's values. The single-op kernel
    // queries by id and still returns the live row, so parity breaks here even
    // though both kernels share `build_reverse_add_attachment`.
    //
    // The payload therefore has to differ from the live row on BOTH fields, or
    // the fallback and the live answer coincide and the fixture proves nothing
    // — the same defect #4253's review caught for the delete's `fs_path`.
    let dup_att_id = att_ids[0].clone();
    let dup_add_idx = op_refs.len();
    let dup_rec = append_op(
        &pool,
        OpPayload::AddAttachment(agaric_store::op::AddAttachmentPayload {
            attachment_id: BlockId::test_id(&dup_att_id),
            block_id: BlockId::test_id(blocks[0]),
            mime_type: "image/png".into(),
            filename: format!("redone_{dup_att_id}.png"),
            size_bytes: 1024,
            fs_path: format!("/tmp/redone_{dup_att_id}.png"),
            content_hash: None,
        }),
        next_ts(&mut ts),
    )
    .await;
    op_refs.push(agaric_store::op::OpRef {
        device_id: dup_rec.device_id,
        seq: dup_rec.seq,
    });

    // #3706 review (batched-vs-single parity): the delete's `fs_path` deliberately DIFFERS
    // from the matching add's (`/tmp/blob_{att_id}.png` vs `/tmp/{att_id}.png`)
    // — simulating a repoint onto a shared blob between the add and the
    // delete, same as the three production repointers. An identical path on
    // both ops would make the twins agree whether or not either one adopts
    // the delete-time path, so the parity comparison below could not tell a
    // correct adoption from a same-payload no-op.
    //
    // The delete's `filename` VARIES from the add's for exactly the
    // same reason (`renamed_{att_id}.png` vs `{att_id}.png`) — simulating a
    // `rename_attachment` between the add and the delete. Seeding the two
    // ops with an identical name is the defect #4253's review caught for
    // `fs_path`: a same-value fixture cannot distinguish a correct adoption
    // from a no-op, so a twin that silently dropped the field would still
    // look green.
    //
    // The index of the first `delete_attachment` is captured from `op_refs`
    // itself rather than hand-counted from the groups ahead of it: the
    // absolute-answer assertion at the bottom indexes `batched` by it, and a
    // literal offset silently RETARGETS onto a different op-type the moment
    // anyone inserts an op earlier in the batch — surfacing as a bogus
    // "expected AddAttachment" panic that reads like an attachment-reverse
    // regression rather than a stale index.
    let delete_att_base = op_refs.len();
    for att_id in &att_ids {
        let rec = append_op(
            &pool,
            OpPayload::DeleteAttachment(agaric_store::op::DeleteAttachmentPayload {
                attachment_id: BlockId::test_id(att_id),
                fs_path: format!("/tmp/blob_{att_id}.png"),
                filename: format!("renamed_{att_id}.png"),
            }),
            next_ts(&mut ts),
        )
        .await;
        op_refs.push(agaric_store::op::OpRef {
            device_id: rec.device_id,
            seq: rec.seq,
        });
    }

    // -- #3280: two-device clock-skew block ---------------------------
    //
    // The 20 ops above all originate on a single device with monotonic
    // timestamps, so `seq` order and `created_at` order coincide and the
    // pointer-first kernel and the timestamp-scan kernel cannot be told
    // apart. Add the skew shape (mirrors
    // `reverse_edit_follows_prev_edit_not_timestamp_under_skew_1526`) so
    // the oracle can actually observe a divergence:
    //   * device-a creates "v0"                       @ T+0  (a, 1)
    //   * device-a edits "CORRECT-causal-prev"        @ T+5  (a, 2)
    //   * device-b edits "WRONG-intruder"             @ T+8  (b, 1)
    //   * device-b edits, prev_edit=(a,2)             @ T+10 (b, 2)
    // Undoing (b, 2) must restore "CORRECT-causal-prev" on BOTH paths;
    // the timestamp scan alone would return "WRONG-intruder".
    const B3_DEV_A: &str = "b3-device-a";
    const B3_DEV_B: &str = "b3-device-b";
    let skew_blk = BlockId::test_id("B3_SKEW");
    let skew_t = 1_736_942_400_000 + 100 * 60_000;

    append_local_op_at(
        &pool,
        B3_DEV_A,
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: skew_blk.clone(),
            block_type: "content".into(),
            parent_id: Some(BlockId::test_id("B3_ROOT")),
            position: Some(1),
            index: None,
            content: "v0".into(),
            space_id: None,
        }),
        skew_t,
    )
    .await
    .unwrap();
    let causal_prev = append_local_op_at(
        &pool,
        B3_DEV_A,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: skew_blk.clone(),
            to_text: "CORRECT-causal-prev".into(),
            prev_edit: Some((B3_DEV_A.to_string(), 1)),
            prior_text: None,
        }),
        skew_t + 5,
    )
    .await
    .unwrap();
    append_local_op_at(
        &pool,
        B3_DEV_B,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: skew_blk.clone(),
            to_text: "WRONG-intruder".into(),
            prev_edit: None,
            prior_text: None,
        }),
        skew_t + 8,
    )
    .await
    .unwrap();
    let skew_target = append_local_op_at(
        &pool,
        B3_DEV_B,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: skew_blk.clone(),
            to_text: "latest".into(),
            prev_edit: Some((B3_DEV_A.to_string(), causal_prev.seq)),
            prior_text: None,
        }),
        skew_t + 10,
    )
    .await
    .unwrap();
    op_refs.push(agaric_store::op::OpRef {
        device_id: skew_target.device_id.clone(),
        seq: skew_target.seq,
    });

    // -- #3644: peer-originated block -------------------------------------
    //
    // The block arrived via sync: its only op_log row is a REPLICATED audit
    // row, its content reached this device through Loro, and the user's
    // first local edit points at that audit row. Both kernels must RESOLVE
    // the pointer — the blind scan is barred from replicated rows
    // and would find nothing at all here, so this fixture is what pins the
    // deliberate ABSENCE of an `is_replicated` predicate on
    // `fetch_prev_edit_rows_batch` against the single-op
    // `resolve_prev_edit_target`. Adding the predicate back to either copy
    // alone breaks parity here.
    let peer_blk = BlockId::test_id("B3_PEER");
    let peer_audit = append_replicated_op(
        &pool,
        "b3-peer-remote",
        1,
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: peer_blk.clone(),
            block_type: "content".into(),
            parent_id: Some(BlockId::test_id("B3_ROOT")),
            position: Some(2),
            index: None,
            content: "PEER-ORIGIN".into(),
            space_id: None,
        }),
        skew_t + 20,
    )
    .await;
    let peer_target = append_op(
        &pool,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: peer_blk.clone(),
            to_text: "my local edit".into(),
            prev_edit: Some((peer_audit.device_id.clone(), peer_audit.seq)),
            prior_text: None,
        }),
        skew_t + 25,
    )
    .await;
    op_refs.push(agaric_store::op::OpRef {
        device_id: peer_target.device_id.clone(),
        seq: peer_target.seq,
    });

    assert_eq!(
        op_refs.len(),
        25,
        "test should batch exactly 25 ops (#4346 added the duplicate-id add, \
         #4656 the two delete_property ops)"
    );

    // -- legacy oracle: per-op loop ----------------------------------
    let mut legacy: Vec<OpPayload> = Vec::with_capacity(op_refs.len());
    for r in &op_refs {
        legacy.push(compute_reverse(&pool, &r.device_id, r.seq).await.unwrap());
    }

    // -- batched candidate ------------------------------------------
    let records = get_op_records_batch(&mut pool.acquire().await.unwrap(), &op_refs)
        .await
        .unwrap();
    // Per-op `Result`s — every op in this batch is reversible, so
    // unwrap each inner result into the byte-for-byte payload comparison.
    let batched: Vec<OpPayload> =
        compute_reverse_batch(&mut pool.acquire().await.unwrap(), &records)
            .await
            .unwrap()
            .into_iter()
            .map(|r| r.expect("all ops in this batch are reversible"))
            .collect();

    // -- assert byte-identical ---------------------------------------
    assert_eq!(
        batched.len(),
        legacy.len(),
        "batched output length must match legacy"
    );
    for (i, (b, l)) in batched.iter().zip(legacy.iter()).enumerate() {
        assert_eq!(
            b, l,
            "batched-vs-single parity violation at idx {i}: batched={b:?} vs legacy={l:?}"
        );
    }

    // Pin the ABSOLUTE answer for the FALLBACK-arm op (idx 0 is
    // B3_BLK1's pointerless edit) — a drift shared by both kernels would
    // otherwise still satisfy the parity comparison above.
    match batched.first().expect("fallback-arm reverse present") {
        OpPayload::EditBlock(p) => assert_eq!(
            p.to_text, "B3_BLK1 v0.5",
            "#3280/#2549: with no causal pointer the timestamp scan must return \
             the newest LOCAL prior edit — not the create (order drift) and not \
             the replicated audit row (provenance drift)"
        ),
        other => panic!("expected EditBlock for the fallback-arm op, got {other:?}"),
    }

    // Pin the ABSOLUTE answer for the skew op too, not just
    // batch/per-op agreement — a shared regression in both kernels would
    // otherwise still satisfy the parity comparison above.
    match &batched[batched.len() - 2] {
        OpPayload::EditBlock(p) => assert_eq!(
            p.to_text, "CORRECT-causal-prev",
            "#3280/#1526: the BATCH path must follow payload.prev_edit, not the \
             timestamp-nearest intruder"
        ),
        other => panic!("expected EditBlock for the skew op, got {other:?}"),
    }

    // Same, for the peer-originated block — the blind scan has
    // nothing to offer here, so this can only pass by resolving the pointer
    // into the replicated audit row.
    match batched.last().expect("peer-origin reverse present") {
        OpPayload::EditBlock(p) => assert_eq!(
            p.to_text, "PEER-ORIGIN",
            "#3644: both kernels must resolve a prev_edit that names a \
             replicated audit row"
        ),
        other => panic!("expected EditBlock for the peer-origin op, got {other:?}"),
    }

    // Pin the ABSOLUTE answer for the two `delete_property` reverses.
    // Each must resurrect ITS OWN block's `todo_state`, which is what makes a
    // per-type cursor that never advances visible here rather than only in the
    // parity comparison.
    for (i, state) in todo_states[..2].iter().enumerate() {
        let idx = del_prop_base + i;
        match &batched[idx] {
            OpPayload::SetProperty(p) => {
                assert_eq!(
                    p.key, "todo_state",
                    "reverse of delete_property at idx {idx}"
                );
                assert_eq!(
                    p.value_text,
                    Some((*state).to_string()),
                    "#4656: the reverse of delete_property #{i} must restore the \
                     value ITS OWN block held, not another op's prior"
                );
            }
            other => panic!(
                "expected SetProperty for the delete_property reverse at idx {idx}, got {other:?}"
            ),
        }
    }

    // Pin the ABSOLUTE answer for the attachment reverses too —
    // not just batch/per-op agreement. The `delete_attachment` reverses
    // occupy `delete_att_base .. delete_att_base + att_ids.len()`, an offset
    // DERIVED from `op_refs.len()` at the point that group was appended (see
    // there) rather than hand-counted from the preceding groups. A regression
    // shared by both kernels — e.g. gutting the body of the
    // `adopt_delete_time_fs_path` helper they both call, rather than just one
    // call site — would still satisfy the parity comparison above, since it
    // would move both `batched` and `legacy` the same wrong way.
    for (i, att_id) in att_ids.iter().enumerate() {
        let idx = delete_att_base + i;
        match &batched[idx] {
            OpPayload::AddAttachment(p) => {
                assert_eq!(
                    p.fs_path,
                    format!("/tmp/blob_{att_id}.png"),
                    "#3706 review: the restored row must name the path the row \
                     held at DELETE time, not the one it was created with"
                );
                // The BATCH twin specifically. `build_reverse_delete_attachment`
                // is a separate function from the single-op kernel, and #4253's
                // review found the kernel's own adoption untested — "deleting
                // that one line would leave the suite green". This pin is what
                // makes deleting the batch twin's adoption call red.
                assert_eq!(
                    p.filename,
                    format!("renamed_{att_id}.png"),
                    "#4262: the restored row must carry the name the row held at \
                     DELETE time (post-rename), not the one it was created with"
                );
            }
            other => panic!(
                "expected AddAttachment for the delete_attachment reverse at idx {idx}, got {other:?}"
            ),
        }
    }

    // The same absolute pin for the OTHER attachment twin — the
    // `add_attachment` reverses at `add_att_base ..`. Parity alone cannot see
    // a regression shared by both kernels (they call one
    // `build_reverse_add_attachment`), and parity alone could not see the bug
    // #4259 fixed either: before it, both kernels ignored the live row
    // IDENTICALLY and agreed perfectly on the wrong answer. Only an absolute
    // assertion that the minted delete names the LIVE row's values catches
    // that.
    for (i, att_id) in att_ids.iter().enumerate() {
        let idx = add_att_base + i;
        match &batched[idx] {
            OpPayload::DeleteAttachment(p) => {
                assert_eq!(
                    p.fs_path,
                    format!("attachments/live_blob_{att_id}.png"),
                    "#4259: the synthetic delete must name the path the LIVE row \
                     holds, not the add payload's creation-time /tmp/{att_id}.png \
                     — carrying the latter is what makes a redo of this undo stat \
                     a reclaimed path and refuse over bytes that are still there"
                );
                assert_eq!(
                    p.filename,
                    format!("live_{att_id}.png"),
                    "#4259/#4262: the live row is read for BOTH fields \
                     `delete_attachment_inner` captures for a real delete"
                );
            }
            other => panic!(
                "expected DeleteAttachment for the add_attachment reverse at idx {idx}, got {other:?}"
            ),
        }
    }

    // The SECOND occurrence of an `attachment_id` already present in
    // this batch. The absolute pin above only ever reaches the first
    // occurrence of each id, so the by-id remap in
    // `fetch_live_attachment_state_batch` is asserted here or nowhere: this
    // reverse must adopt the SAME live row as its twin, not the add payload's
    // `/tmp/redone_*` values that an index-based remap would fall back to.
    match &batched[dup_add_idx] {
        OpPayload::DeleteAttachment(p) => {
            assert_eq!(
                p.fs_path,
                format!("attachments/live_blob_{dup_att_id}.png"),
                "#4346: a duplicate attachment_id in one batch must resolve to the \
                 live row for EVERY occurrence, not just the first — the by-id \
                 remap is what makes that true"
            );
            assert_eq!(
                p.filename,
                format!("live_{dup_att_id}.png"),
                "#4346: both live fields, for the duplicate occurrence too"
            );
        }
        other => panic!(
            "expected DeleteAttachment for the duplicate-id add_attachment reverse at \
             idx {dup_add_idx}, got {other:?}"
        ),
    }
}

/// #343 (SQL/C4): the batched property-reverse path must honour the #181
/// `delete_property` semantics. For the sequence
/// `Set(K="A"); Delete(K); Set(K="a")`, the most-recent prior op before
/// the final Set is a `delete_property` — so reversing the final Set must
/// yield `DeleteProperty(K)` (the property was absent), NOT a resurrected
/// `SetProperty(K="A")`. Pin the batched output against the single-op
/// `compute_reverse` oracle for this case.
#[tokio::test]
async fn compute_reverse_batch_set_delete_set_yields_delete_property() {
    use agaric_engine::reverse::{compute_reverse_batch, get_op_records_batch};

    let (pool, _dir) = test_pool().await;

    let bid = BlockId::test_id("C4_BLK");
    let key = "status";

    // Set(K="A")
    append_op(
        &pool,
        OpPayload::SetProperty(SetPropertyPayload {
            block_id: bid.clone(),
            key: key.into(),
            value_text: Some("A".into()),
            value_num: None,
            value_date: None,
            value_ref: None,
            value_bool: None,
            prior: None,
            value_list: None,
        }),
        FIXED_TS + 60_000,
    )
    .await;
    // Delete(K)
    append_op(
        &pool,
        OpPayload::DeleteProperty(DeletePropertyPayload {
            block_id: bid.clone(),
            key: key.into(),
            prior: None,
        }),
        FIXED_TS + 120_000,
    )
    .await;
    // Set(K="a") — the op whose reverse we examine.
    let final_set = append_op(
        &pool,
        OpPayload::SetProperty(SetPropertyPayload {
            block_id: bid.clone(),
            key: key.into(),
            value_text: Some("a".into()),
            value_num: None,
            value_date: None,
            value_ref: None,
            value_bool: None,
            prior: None,
            value_list: None,
        }),
        FIXED_TS + 180_000,
    )
    .await;

    let op_refs = vec![agaric_store::op::OpRef {
        device_id: final_set.device_id.clone(),
        seq: final_set.seq,
    }];

    // Single-op oracle.
    let legacy = compute_reverse(&pool, &final_set.device_id, final_set.seq)
        .await
        .unwrap();
    assert!(
        matches!(legacy, OpPayload::DeleteProperty(ref p) if p.key == key && p.block_id == bid),
        "single-op oracle should reverse Set;Delete;Set to DeleteProperty, got {legacy:?}"
    );

    // Batched candidate must match the oracle byte-for-byte.
    let records = get_op_records_batch(&mut pool.acquire().await.unwrap(), &op_refs)
        .await
        .unwrap();
    // Per-op `Result`s — this single reversible op unwraps cleanly.
    let batched: Vec<OpPayload> =
        compute_reverse_batch(&mut pool.acquire().await.unwrap(), &records)
            .await
            .unwrap()
            .into_iter()
            .map(|r| r.expect("the final Set is reversible"))
            .collect();
    assert_eq!(batched.len(), 1, "exactly one reverse for one op");
    assert_eq!(
        batched[0], legacy,
        "#343 parity violation: batched reverse of final Set must equal single-op DeleteProperty"
    );
}

/// C5: a batch large enough to overflow SQLite's bind-parameter
/// limit must still compute its reverses. Before chunking, each per-op
/// `edit_block` subquery in `fetch_prior_text_batch` bound 5 params, so
/// any batch over `floor(999 / 5) = 199` ops blew past the conservative
/// limit (and over 32766/5 ≈ 6553 the real one). 501 edits exercise the
/// chunk boundary several times over and assert no error — i.e. each
/// executed UNION-ALL statement stays within SQLite's limits while
/// results remain aligned to input order.
///
/// Why 501 and not 400: the limit that actually bites is
/// `SQLITE_MAX_COMPOUND_SELECT` (500), not the bind cap, because each
/// helper emits one `UNION ALL SELECT` term per op. At 400 ops a chunk
/// size of 400 or more still yields one statement of
/// 400 terms and prepares fine; at 501 it fails with "too many terms in
/// compound SELECT". 501 is under `MAX_REVERT_OPS`, so it is legal input.
#[tokio::test]
async fn compute_reverse_batch_chunks_large_edit_batch() {
    use agaric_engine::reverse::{compute_reverse_batch, get_op_records_batch};

    let (pool, _dir) = test_pool().await;

    let bid = BlockId::test_id("C5_BLK");
    let mut ts = 0i64;
    let next_ts = |ts: &mut i64| -> i64 {
        *ts += 1;
        1_736_942_400_000 + *ts * 60_000
    };

    // Root create so every edit's prior-text lookup resolves.
    append_op(
        &pool,
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: bid.clone(),
            block_type: "content".into(),
            parent_id: None,
            position: Some(1),
            index: None,
            content: "v0".into(),
            space_id: None,
        }),
        next_ts(&mut ts),
    )
    .await;

    // 501 sequential edits on the SAME block — over the old ~199-op
    // (5-bind) single-statement ceiling, and over SQLITE_MAX_COMPOUND_SELECT.
    const N_EDITS: usize = 501;
    let mut op_refs: Vec<agaric_store::op::OpRef> = Vec::with_capacity(N_EDITS);
    for i in 0..N_EDITS {
        let rec = append_op(
            &pool,
            OpPayload::EditBlock(EditBlockPayload {
                block_id: bid.clone(),
                to_text: format!("v{}", i + 1),
                prev_edit: None,
                prior_text: None,
            }),
            next_ts(&mut ts),
        )
        .await;
        op_refs.push(agaric_store::op::OpRef {
            device_id: rec.device_id,
            seq: rec.seq,
        });
    }

    // The two batch helpers that fan out one bound subquery per op.
    // Either would have tripped "too many SQL variables" pre-chunking.
    let records = get_op_records_batch(&mut pool.acquire().await.unwrap(), &op_refs)
        .await
        .unwrap();
    assert_eq!(records.len(), N_EDITS, "all op records round-tripped");

    // Per-op `Result`s — every edit is reversible, so unwrap each.
    let batched: Vec<OpPayload> =
        compute_reverse_batch(&mut pool.acquire().await.unwrap(), &records)
            .await
            .expect("C5: batched reverse of 501 edits must not overflow SQLite's limits")
            .into_iter()
            .map(|r| r.expect("every edit in this batch is reversible"))
            .collect();
    assert_eq!(batched.len(), N_EDITS, "one reverse per input op, in order");

    // Output must stay aligned to input order across chunk boundaries:
    // the reverse of edit i restores the text edit (i-1) wrote ("v{i}"),
    // and the first edit reverts to the create_block content ("v0").
    for (i, rev) in batched.iter().enumerate() {
        let expected = if i == 0 {
            "v0".to_string()
        } else {
            format!("v{i}")
        };
        match rev {
            OpPayload::EditBlock(p) => assert_eq!(
                p.to_text, expected,
                "reverse #{i} should restore prior text '{expected}', got '{}'",
                p.to_text
            ),
            other => panic!("reverse #{i} should be EditBlock, got {other:?}"),
        }
    }
}

/// #382 (sub-fix B): the reverse-op prior-context lookup must tie-break
/// on the full canonical `(created_at, seq, device_id)` total order. The
/// op_log PK is `(device_id, seq)` and `seq` is a PER-DEVICE counter, so
/// two devices can legitimately share the same `(created_at, seq)` pair.
///
/// Seed (all at the SAME `created_at`): the op being reversed is
/// `dev9 @ (created_at=T, seq=7)`. Two prior `edit_block` candidates
/// also live at `created_at=T, seq=7`: `dev1` ("from dev1") and `dev5`
/// ("from dev5"). Under the OLD bound `(created_at = T AND seq < 7)`,
/// BOTH are excluded (their seq is not `< 7`) and `find_prior_text`
/// returns None — losing the prior context entirely. Under the canonical
/// bound `(created_at = T AND (seq < 7 OR (seq = 7 AND device_id < dev9)))`
/// with `ORDER BY … device_id DESC`, both are in range and the winner is
/// the largest device_id still `< dev9` — `dev5`.
#[tokio::test]
async fn find_prior_text_tie_breaks_on_device_id_at_equal_created_at_seq() {
    let (pool, _dir) = test_pool().await;
    let block_id_upper = BlockId::test_id("BLKTIE").into_string();
    let t: i64 = 1_736_942_400_000;

    // Helper: raw-insert an edit_block row at an explicit (device, seq).
    async fn insert_edit(
        pool: &SqlitePool,
        device: &str,
        seq: i64,
        block_id: &str,
        created_at: i64,
        to_text: &str,
    ) {
        sqlx::query(
            "INSERT INTO op_log \
             (device_id, seq, parent_seqs, hash, op_type, payload, created_at, block_id) \
             VALUES (?, ?, NULL, ?, 'edit_block', ?, ?, ?)",
        )
        .bind(device)
        .bind(seq)
        .bind(format!("hash-{device}-{seq}"))
        .bind(format!(
            r#"{{"block_id":"{block_id}","to_text":"{to_text}"}}"#
        ))
        .bind(created_at)
        .bind(block_id)
        .execute(pool)
        .await
        .unwrap();
    }

    // Two prior candidates, same created_at & seq, different device_id.
    insert_edit(&pool, "dev1", 7, &block_id_upper, t, "from dev1").await;
    insert_edit(&pool, "dev5", 7, &block_id_upper, t, "from dev5").await;
    // The op being reversed: dev9 @ (t, 7).
    insert_edit(
        &pool,
        "dev9",
        7,
        &block_id_upper,
        t,
        "from dev9 (being reversed)",
    )
    .await;

    let prior = find_prior_text(&pool, &block_id_upper, t, 7, "dev9")
        .await
        .unwrap();

    assert_eq!(
        prior,
        Some("from dev5".to_string()),
        "equal (created_at, seq) ties must break on device_id: the prior of dev9 \
         is the largest device_id still < dev9 (dev5), not None and not dev1"
    );
}

// ======================================================================
// Reverse prior-state reconstruction must skip replicated audit
// rows (`is_replicated = 1`) that were NEVER applied to local state.
//
// #2495 introduced audit-only replicated ops: rows landed in `op_log`
// for provenance but never materialized. The shared `compute_reverse` /
// `compute_reverse_batch` prior-state walk (`find_prior_*`) must ignore
// them — otherwise an explicit revert reconstructs "prior state" from a
// value this device never held, restoring foreign content/properties.
// ======================================================================

/// #2549 (single-op path): `compute_reverse` of a local `edit_block` must
/// reconstruct the prior text from the most recent LOCAL edit, skipping a
/// never-applied replicated audit row that sits between the two local edits.
#[tokio::test]
async fn compute_reverse_edit_skips_replicated_prior_text_2549() {
    let (pool, _dir) = test_pool().await;
    let blk = "BLK_2549_TEXT";

    append_op(
        &pool,
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::test_id(blk),
            block_type: "content".into(),
            parent_id: None,
            position: Some(1),
            index: None,
            content: "seed".into(),
            space_id: None,
        }),
        1_000,
    )
    .await;
    // Local edit A -> "local-1".
    append_op(
        &pool,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: BlockId::test_id(blk),
            to_text: "local-1".into(),
            prev_edit: None,
            prior_text: None,
        }),
        2_000,
    )
    .await;
    // Replicated audit row (foreign device) -> "foreign", NEVER applied.
    append_replicated_op(
        &pool,
        "remote-dev",
        1,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: BlockId::test_id(blk),
            to_text: "foreign".into(),
            prev_edit: None,
            prior_text: None,
        }),
        3_000,
    )
    .await;
    // Local edit B -> "local-2" (the op we reverse).
    let edit_b = append_op(
        &pool,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: BlockId::test_id(blk),
            to_text: "local-2".into(),
            prev_edit: None,
            prior_text: None,
        }),
        4_000,
    )
    .await;

    let reverse = compute_reverse(&pool, TEST_DEVICE, edit_b.seq)
        .await
        .unwrap();
    match reverse {
        OpPayload::EditBlock(p) => assert_eq!(
            p.to_text, "local-1",
            "reverse must restore the last LOCAL content, not the never-applied replicated 'foreign' row (#2549)"
        ),
        other => panic!("expected EditBlock reverse, got {other:?}"),
    }
}

/// #2549 (property sibling, single-op path): `compute_reverse` of a local
/// `set_property` must roll back to the prior LOCAL value, skipping a
/// never-applied replicated audit `set_property` on the same (block, key).
#[tokio::test]
async fn compute_reverse_set_property_skips_replicated_prior_2549() {
    let (pool, _dir) = test_pool().await;
    let blk = "BLK_2549_PROP";

    append_op(
        &pool,
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::test_id(blk),
            block_type: "content".into(),
            parent_id: None,
            position: Some(1),
            index: None,
            content: "seed".into(),
            space_id: None,
        }),
        1_000,
    )
    .await;
    // Local set priority -> "local-1".
    append_op(
        &pool,
        OpPayload::SetProperty(SetPropertyPayload {
            block_id: BlockId::test_id(blk),
            key: "priority".into(),
            value_text: Some("local-1".into()),
            value_num: None,
            value_date: None,
            value_ref: None,
            value_bool: None,
            prior: None,
            value_list: None,
        }),
        2_000,
    )
    .await;
    // Replicated audit set priority -> "foreign", NEVER applied.
    append_replicated_op(
        &pool,
        "remote-dev",
        1,
        OpPayload::SetProperty(SetPropertyPayload {
            block_id: BlockId::test_id(blk),
            key: "priority".into(),
            value_text: Some("foreign".into()),
            value_num: None,
            value_date: None,
            value_ref: None,
            value_bool: None,
            prior: None,
            value_list: None,
        }),
        3_000,
    )
    .await;
    // Local set priority -> "local-2" (the op we reverse).
    let set_b = append_op(
        &pool,
        OpPayload::SetProperty(SetPropertyPayload {
            block_id: BlockId::test_id(blk),
            key: "priority".into(),
            value_text: Some("local-2".into()),
            value_num: None,
            value_date: None,
            value_ref: None,
            value_bool: None,
            prior: None,
            value_list: None,
        }),
        4_000,
    )
    .await;

    let reverse = compute_reverse(&pool, TEST_DEVICE, set_b.seq)
        .await
        .unwrap();
    match reverse {
        OpPayload::SetProperty(p) => assert_eq!(
            p.value_text.as_deref(),
            Some("local-1"),
            "reverse must restore the prior LOCAL property value, not the never-applied replicated 'foreign' row (#2549)"
        ),
        other => panic!("expected SetProperty reverse, got {other:?}"),
    }
}

/// The `space` carve-out of the rule above: a peer's
/// `set_property(space)` is what placed the page in the space doc this device
/// received it through, so it IS a value this device held. The reverse of the
/// page's first local move must be the move back, on both kernels — where any
/// other key with only a replicated prior still reverses to `DeleteProperty`
/// (`compute_reverse_set_property_skips_replicated_prior_2549`).
#[tokio::test]
async fn compute_reverse_restores_the_replicated_prior_space_5262() {
    let (pool, _dir) = test_pool().await;
    let page = BlockId::test_id("BLK_5262_PAGE");
    let space = |id: &str| {
        OpPayload::SetProperty(SetPropertyPayload {
            block_id: page.clone(),
            key: "space".into(),
            value_text: None,
            value_num: None,
            value_date: None,
            value_ref: Some(BlockId::test_id(id)),
            value_bool: None,
            prior: None,
            value_list: None,
        })
    };

    // The birth as sync stored it: an audit row this device never applied.
    append_replicated_op(&pool, "remote-dev", 1, space("SPACE_A"), 1_000).await;
    // The first local move — the op we reverse.
    let moved = append_op(&pool, space("SPACE_B"), 2_000).await;

    let expected = space("SPACE_A");
    let single = compute_reverse(&pool, TEST_DEVICE, moved.seq)
        .await
        .unwrap();
    assert_eq!(
        single, expected,
        "the single-op kernel must restore the space the peer assigned, not strip the page's space"
    );

    let records = get_op_records_batch(
        &mut pool.acquire().await.unwrap(),
        &[OpRef {
            device_id: moved.device_id.clone(),
            seq: moved.seq,
        }],
    )
    .await
    .unwrap();
    let batched = compute_reverse_batch(&mut pool.acquire().await.unwrap(), &records)
        .await
        .unwrap()
        .pop()
        .expect("one reverse for one op")
        .expect("the move is reversible");
    assert_eq!(
        batched, expected,
        "the batch kernel must mirror the single-op kernel's `space` carve-out"
    );
}

/// `EditBlockPayload::prev_edit` may name a REPLICATED audit row, and
/// the reverse MUST follow it.
///
/// The pointer is authored locally and names one specific op — the value
/// this block held when the edit was written. When a peer's edit arrives
/// (audit row in `op_log`, content applied through Loro) and the user then
/// edits the block, that peer edit IS the correct undo target. Refusing it
/// would silently restore the older `local-1` instead — the exact #1526
/// superseded-ancestor failure the causal pointer exists to prevent.
///
/// Contrast `compute_reverse_edit_skips_replicated_prior_text_2549`, which
/// pins the opposite policy on the BLIND timestamp scan. The two are not in
/// tension: the scan guesses, the pointer is a record.
#[tokio::test]
async fn compute_reverse_edit_follows_replicated_prev_edit_target_3644() {
    let (pool, _dir) = test_pool().await;
    let blk = "BLK_3281_PTR";

    append_op(
        &pool,
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::test_id(blk),
            block_type: "content".into(),
            parent_id: None,
            position: Some(1),
            index: None,
            content: "seed".into(),
            space_id: None,
        }),
        1_000,
    )
    .await;
    append_op(
        &pool,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: BlockId::test_id(blk),
            to_text: "local-1".into(),
            prev_edit: Some((TEST_DEVICE.to_string(), 1)),
            prior_text: None,
        }),
        2_000,
    )
    .await;
    // Peer-authored audit row — ingested for provenance, NEVER applied here.
    let foreign = append_replicated_op(
        &pool,
        "remote-dev",
        9,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: BlockId::test_id(blk),
            to_text: "foreign".into(),
            prev_edit: None,
            prior_text: None,
        }),
        3_000,
    )
    .await;
    // The pointer `find_prev_edit_in_tx` stamps: the peer's edit was the
    // live value when this local edit was authored.
    let target = append_op(
        &pool,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: BlockId::test_id(blk),
            to_text: "local-2".into(),
            prev_edit: Some((foreign.device_id.clone(), foreign.seq)),
            prior_text: None,
        }),
        4_000,
    )
    .await;

    let reverse = compute_reverse(&pool, TEST_DEVICE, target.seq)
        .await
        .unwrap();
    match reverse {
        OpPayload::EditBlock(ref p) => assert_eq!(
            p.to_text, "foreign",
            "#3644: a prev_edit naming a replicated audit row must RESOLVE — \
             that row is the value the block held when the edit was authored. \
             Falling back to the timestamp scan would restore the superseded \
             'local-1' instead"
        ),
        other => panic!("expected EditBlock, got {other:?}"),
    }
}

/// #3280 (Mode B): an `edit_block` whose prior text NEITHER source can
/// reconstruct — no causal pointer (a legacy pre-#1526 op) on a block that
/// originated on a peer, so the locally-scoped timestamp scan finds nothing
/// either.
///
/// #3644 narrowed this: an edit that DOES carry a pointer into the peer's
/// audit row now reverses fine (see
/// `compute_reverse_edit_follows_replicated_prev_edit_target_3644`), so the
/// pointerless shape is what is left of Mode B — and it is still reachable
/// on any vault carrying ops written before the pointer existed.
///
/// The batch kernel used to answer `AppError::NotFound`, which
/// `is_skippable_non_reversible` does NOT match, so `compute_reverse_batch`
/// took its fatal arm and aborted the ENTIRE restore with no partial
/// progress — the exact #2020 failure mode the predicate exists to prevent —
/// even when the caller asked to skip non-reversible ops. It must be
/// `NonReversible` (skippable) instead, and the rest of the batch must
/// survive.
#[tokio::test]
async fn batch_reverse_edit_without_prior_is_skippable_not_fatal_3280() {
    use agaric_engine::reverse::{
        compute_reverse_batch, get_op_records_batch, is_skippable_non_reversible,
    };

    let (pool, _dir) = test_pool().await;
    let peer_blk = BlockId::test_id("BLK_3280_PEER");
    let local_blk = BlockId::test_id("BLK_3280_LOCAL");

    // Peer-originated block: its only op_log row is an audit row.
    let _peer_create = append_replicated_op(
        &pool,
        "remote-dev",
        1,
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: peer_blk.clone(),
            block_type: "content".into(),
            parent_id: None,
            position: Some(1),
            index: None,
            content: "peer text".into(),
            space_id: None,
        }),
        1_000,
    )
    .await;
    // First LOCAL edit of that block, written BEFORE #1526 introduced the
    // pointer — so there is no causal anchor, and the blind scan is
    // correctly barred from the peer's audit row.
    let peer_edit = append_op(
        &pool,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: peer_blk.clone(),
            to_text: "my edit".into(),
            prev_edit: None,
            prior_text: None,
        }),
        2_000,
    )
    .await;

    // An ordinary, fully reversible local edit sharing the batch, so we can
    // assert PARTIAL PROGRESS rather than an all-or-nothing abort.
    append_op(
        &pool,
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: local_blk.clone(),
            block_type: "content".into(),
            parent_id: None,
            position: Some(1),
            index: None,
            content: "v0".into(),
            space_id: None,
        }),
        3_000,
    )
    .await;
    let local_edit = append_op(
        &pool,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: local_blk.clone(),
            to_text: "v1".into(),
            prev_edit: Some((TEST_DEVICE.to_string(), 2)),
            prior_text: None,
        }),
        4_000,
    )
    .await;

    let op_refs = vec![
        OpRef {
            device_id: peer_edit.device_id.clone(),
            seq: peer_edit.seq,
        },
        OpRef {
            device_id: local_edit.device_id.clone(),
            seq: local_edit.seq,
        },
    ];
    let records = get_op_records_batch(&mut pool.acquire().await.unwrap(), &op_refs)
        .await
        .unwrap();
    let out = compute_reverse_batch(&mut pool.acquire().await.unwrap(), &records)
        .await
        .expect("#3280: an unreconstructable edit must NOT abort the whole batch");

    assert_eq!(out.len(), 2, "one result per input op");
    let err = out[0]
        .as_ref()
        .expect_err("the peer-originated edit has no local prior text");
    assert!(
        is_skippable_non_reversible(err),
        "#3280: it must be AppError::NonReversible so a restore with \
         skip_non_reversible = true can continue, got {err:?}"
    );
    match out[1].as_ref().expect("the local edit is reversible") {
        OpPayload::EditBlock(p) => assert_eq!(
            p.to_text, "v0",
            "#3280: the rest of the batch must still be computed (partial progress)"
        ),
        other => panic!("expected EditBlock, got {other:?}"),
    }
}

// ---------------------------------------------------------------------------
// The cross-device `(created_at, seq)` collision.
//
// `seq` is a PER-DEVICE counter, so two devices' first ops both carry
// `seq = 1`; append them at the same frozen `created_at` and the canonical
// `(created_at, seq, device_id)` total order has nothing left to sort on but
// `device_id`. No fixture anywhere seeded that shape before #3646, so every
// `, device_id DESC` in the four hand-copied UNION-ALL scans in
// `super::batch` — and in the four single-op scans they mirror — could be
// deleted with the whole suite staying green.
//
// Each test below drives BOTH kernels over the same fixture, so one mutation
// reddens whichever copy it was made to: the single-op scan
// (`agaric_store::op_log::latest_block_edit_before` / `find_prior_position` /
// `find_prior_property` / `attachment_ops::reverse_delete_attachment`) or the
// batch copy (`fetch_prior_text_batch` / `fetch_prior_position_batch` /
// `fetch_prior_property_batch` / `fetch_prior_attachment_batch`).
//
// # Why every test runs the fixture TWICE
//
// Strip `, device_id DESC` and the `LIMIT 1` winner is left to SQLite's row
// order — which is not one behaviour but several, because each of these
// scans gets a different plan. Measured while writing this: the text and
// position scans returned the LAST-written of the tied pair, the attachment
// scan (partial index `idx_op_log_attachment_id`) the FIRST. A fixture that
// fixes one write order therefore catches only some of the mutations — the
// first pass of this work seeded winner-first and left two of the four batch
// copies still undetectable.
//
// So [`TIE_ORDERS`] runs each fixture under both write orders on a fresh
// pool, and asserts the SAME winner both times. That is exactly the property
// at stake — the tie-break decides, not the row order — and it makes the
// assertion independent of which plan SQLite happens to pick, today or after
// an index change. (The property scan is the one case where no write order
// can redden the mutation; see that test's doc for why, and why the clause
// stays regardless.)
//

// `TIE_WINNER` / `TIE_LOSER` collide; `TIE_ANCHOR` authors the op being
// reversed. It is appended at the SAME `(created_at, seq)` as the pair and
// sorts ABOVE both, so the bound's `device_id < ?` component is what admits
// the two candidates at all — the `ORDER BY` then picks between them. One
// fixture, both halves of the tie-break.
const TIE_WINNER: &str = "tie-dev-b";
const TIE_LOSER: &str = "tie-dev-a";
const TIE_ANCHOR: &str = "tie-dev-z";
const TIE_ORDERS: [[&str; 2]; 2] = [[TIE_WINNER, TIE_LOSER], [TIE_LOSER, TIE_WINNER]];

/// Reverse `(TIE_ANCHOR, 1)` through both kernels and assert they agree,
/// returning the payload. Parity is asserted here so each tie-break test
/// below only has to state the ONE answer the canonical order requires.
async fn reverse_anchor_both_kernels(pool: &SqlitePool) -> OpPayload {
    let single = compute_reverse(pool, TIE_ANCHOR, 1)
        .await
        .expect("single-op kernel must reverse the anchor op");
    let refs = vec![agaric_store::op::OpRef {
        device_id: TIE_ANCHOR.to_string(),
        seq: 1,
    }];
    let records =
        agaric_engine::reverse::get_op_records_batch(&mut pool.acquire().await.unwrap(), &refs)
            .await
            .unwrap();
    let batched =
        agaric_engine::reverse::compute_reverse_batch(&mut pool.acquire().await.unwrap(), &records)
            .await
            .expect("batch kernel must not fail at batch level")
            .pop()
            .expect("one op in, one result out")
            .expect("batch kernel must reverse the anchor op");
    assert_eq!(
        single, batched,
        "the two kernels must resolve the cross-device collision identically"
    );
    batched
}

/// `fetch_prior_text_batch` and the single-op `StrictlyBefore`
/// scan must both break an equal-`(created_at, seq)` cross-device tie on
/// `device_id DESC`.
///
/// The anchor edit deliberately carries `prev_edit: None` — with a resolving
/// causal pointer `resolve_prior_text` never consults the timestamp scan at
/// all (and, since #3650, the batch kernel does not even issue it), so the
/// tie-break would be unreachable.
#[tokio::test]
async fn reverse_edit_tie_breaks_on_device_id_3646() {
    for write_order in TIE_ORDERS {
        let (pool, _dir) = test_pool().await;
        for dev in write_order {
            append_local_op_at(
                &pool,
                dev,
                OpPayload::EditBlock(EditBlockPayload {
                    block_id: BlockId::test_id("TIETXT"),
                    to_text: format!("from {dev}"),
                    prev_edit: None,
                    prior_text: None,
                }),
                FIXED_TS,
            )
            .await
            .unwrap();
        }
        append_local_op_at(
            &pool,
            TIE_ANCHOR,
            OpPayload::EditBlock(EditBlockPayload {
                block_id: BlockId::test_id("TIETXT"),
                to_text: "anchor".into(),
                prev_edit: None,
                prior_text: None,
            }),
            FIXED_TS,
        )
        .await
        .unwrap();

        match reverse_anchor_both_kernels(&pool).await {
            OpPayload::EditBlock(p) => assert_eq!(
                p.to_text,
                format!("from {TIE_WINNER}"),
                "#382: the prior-text scan must tie-break on device_id DESC \
                 (write order {write_order:?})"
            ),
            other => panic!("expected EditBlock, got {other:?}"),
        }
    }
}

/// Same collision, on the `move_block` prior-placement scan —
/// `fetch_prior_position_batch` and `block_ops::find_prior_position`.
#[tokio::test]
async fn reverse_move_tie_breaks_on_device_id_3646() {
    // Parent + slot are keyed off the device so the winner is identifiable
    // from the reverse payload alone.
    let slot = |dev: &str| if dev == TIE_WINNER { 7_i64 } else { 3 };
    let parent = |dev: &str| {
        if dev == TIE_WINNER { "TIEPB" } else { "TIEPA" }
    };
    for write_order in TIE_ORDERS {
        let (pool, _dir) = test_pool().await;
        for dev in write_order {
            append_local_op_at(
                &pool,
                dev,
                OpPayload::MoveBlock(MoveBlockPayload {
                    block_id: BlockId::test_id("TIEMOV"),
                    new_parent_id: Some(BlockId::test_id(parent(dev))),
                    new_position: slot(dev),
                    new_index: None,
                    prior: None,
                }),
                FIXED_TS,
            )
            .await
            .unwrap();
        }
        append_local_op_at(
            &pool,
            TIE_ANCHOR,
            OpPayload::MoveBlock(MoveBlockPayload {
                block_id: BlockId::test_id("TIEMOV"),
                new_parent_id: Some(BlockId::test_id("TIEPZ")),
                new_position: 9,
                new_index: None,
                prior: None,
            }),
            FIXED_TS,
        )
        .await
        .unwrap();

        match reverse_anchor_both_kernels(&pool).await {
            OpPayload::MoveBlock(p) => {
                assert_eq!(
                    p.new_parent_id.as_ref().map(|id| id.as_str().to_string()),
                    Some(BlockId::test_id(parent(TIE_WINNER)).as_str().to_string()),
                    "#382: the prior-placement scan must tie-break on device_id DESC \
                     (write order {write_order:?})"
                );
                assert_eq!(
                    p.new_position,
                    slot(TIE_WINNER),
                    "must restore the winner's slot (write order {write_order:?})"
                );
            }
            other => panic!("expected MoveBlock, got {other:?}"),
        }
    }
}

/// Same collision, on the property prior-value scan —
/// `fetch_prior_property_batch` and `property_ops::find_prior_property`.
///
/// Unlike its three siblings this test does NOT redden when `, device_id
/// DESC` is deleted from either copy, and that is a fact about the schema
/// rather than a hole in the fixture: both statements are served by
/// `idx_op_log_block_key_created`, whose key ends in `… created_at, seq,
/// device_id`, so the index supplies the tie-break the `ORDER BY` asked for
/// and the mutated statement returns the identical row (checked with
/// `EXPLAIN QUERY PLAN`). The assertion still pins the RESOLUTION — which is
/// what #3646 asked for — and would catch any change that made the two scans
/// disagree with each other or with the canonical order.
#[tokio::test]
async fn reverse_set_property_tie_breaks_on_device_id_3646() {
    for write_order in TIE_ORDERS {
        let (pool, _dir) = test_pool().await;
        for dev in write_order {
            append_local_op_at(
                &pool,
                dev,
                OpPayload::SetProperty(SetPropertyPayload {
                    block_id: BlockId::test_id("TIEPROP"),
                    key: "priority".into(),
                    value_text: Some(format!("from {dev}")),
                    value_num: None,
                    value_date: None,
                    value_ref: None,
                    value_bool: None,
                    prior: None,
                    value_list: None,
                }),
                FIXED_TS,
            )
            .await
            .unwrap();
        }
        append_local_op_at(
            &pool,
            TIE_ANCHOR,
            OpPayload::SetProperty(SetPropertyPayload {
                block_id: BlockId::test_id("TIEPROP"),
                key: "priority".into(),
                value_text: Some("anchor".into()),
                value_num: None,
                value_date: None,
                value_ref: None,
                value_bool: None,
                prior: None,
                value_list: None,
            }),
            FIXED_TS,
        )
        .await
        .unwrap();

        match reverse_anchor_both_kernels(&pool).await {
            OpPayload::SetProperty(p) => assert_eq!(
                p.value_text,
                Some(format!("from {TIE_WINNER}")),
                "#382: the prior-property scan must tie-break on device_id DESC \
                 (write order {write_order:?})"
            ),
            other => panic!("expected SetProperty, got {other:?}"),
        }
    }
}

/// Same collision, on the attachment prior-add scan —
/// `fetch_prior_attachment_batch` and
/// `attachment_ops::reverse_delete_attachment`.
///
/// Two `add_attachment` rows for one `attachment_id` is a shape production
/// does not mint; it is the minimal way to put two candidates in front of a
/// scan whose predicate is `attachment_id` + the strictly-before bound, which
/// is exactly what the tie-break exists to arbitrate.
/// # #4262: which prior add wins vs. what is restored from it
///
/// The delete-time adoption and the tie-break answer two DIFFERENT questions,
/// and this fixture is built so that mixing them up is visible:
///
/// * The tie-break decides **WHICH** `add_attachment` row the reverse is
///   reconstructed from. Adoption must not influence that — it runs on the
///   already-selected payload, and the selection SQL never reads the delete's
///   `filename`/`fs_path` at all.
/// * Adoption decides **WHAT** the reconstructed payload says about the two
///   fields a first-class op can change after creation.
///
/// So the two candidates are discriminated by `size_bytes`, a field NOTHING
/// adopts, and the delete carries a realistic post-rename `filename` that
/// differs from both candidates'. Both properties are then asserted at once:
/// `size_bytes` shows the tie-break still picks `TIE_WINNER`, and
/// `filename` shows #4262's adoption still applied on top of it. Either one
/// applied at the wrong point reddens this test.
///
/// (Discriminating on `filename` — as this test did before #4262 — silently
/// stops measuring the tie-break the moment a non-empty delete-time name is
/// adopted over BOTH candidates' names: it then fails identically whichever
/// candidate won. That is a defective oracle, not a defective tie-break.)
#[tokio::test]
async fn reverse_delete_attachment_tie_breaks_on_device_id_3646() {
    /// Per-device `size_bytes` marker — the tie-break discriminator, chosen
    /// because no reverse path rewrites it (`adopt_delete_time_state`'s "Not
    /// stale" note: only `fs_path` and `filename` have ops that can).
    fn size_marker(dev: &str) -> i64 {
        1024 + i64::from(dev.as_bytes()[dev.len() - 1])
    }
    // The name the row was renamed to before it was deleted — differs from
    // BOTH candidates' creation-time names, so an adoption that failed to run
    // is as visible as one that ran against the wrong candidate.
    const TIE_RENAMED: &str = "renamed-before-delete.png";

    for write_order in TIE_ORDERS {
        let (pool, _dir) = test_pool().await;
        for dev in write_order {
            append_local_op_at(
                &pool,
                dev,
                OpPayload::AddAttachment(AddAttachmentPayload {
                    attachment_id: BlockId::test_id("TIEATT"),
                    block_id: BlockId::test_id("TIEABLK"),
                    mime_type: "image/png".into(),
                    filename: format!("from-{dev}.png"),
                    size_bytes: size_marker(dev),
                    fs_path: format!("/tmp/from-{dev}.png"),
                    content_hash: None,
                }),
                FIXED_TS,
            )
            .await
            .unwrap();
        }
        append_local_op_at(
            &pool,
            TIE_ANCHOR,
            OpPayload::DeleteAttachment(DeleteAttachmentPayload {
                attachment_id: BlockId::test_id("TIEATT"),
                fs_path: "/tmp/anchor.png".into(),
                filename: TIE_RENAMED.into(),
            }),
            FIXED_TS,
        )
        .await
        .unwrap();

        match reverse_anchor_both_kernels(&pool).await {
            OpPayload::AddAttachment(p) => {
                assert_eq!(
                    p.size_bytes,
                    size_marker(TIE_WINNER),
                    "#382: the prior-add scan must tie-break on device_id DESC \
                     (write order {write_order:?}). Asserted on `size_bytes` \
                     because it is the identity of the SELECTED candidate — no \
                     reverse path rewrites it, so this cannot be masked by the \
                     #4262 delete-time adoption"
                );
                assert_eq!(
                    p.filename, TIE_RENAMED,
                    "#4262: the delete-time name must be adopted ON TOP of \
                     whichever candidate the tie-break selected — adoption \
                     decides WHAT is restored, never WHICH add it is restored \
                     from (write order {write_order:?})"
                );
                assert_eq!(
                    p.fs_path, "/tmp/anchor.png",
                    "#3706 review: same for the delete-time path"
                );
            }
            other => panic!("expected AddAttachment, got {other:?}"),
        }
    }
}

// ---------------------------------------------------------------------------
// The batch chunker's per-chunk output base, the error triage,
// the revert-target guard, and the two non-reversible predicates.
//
// Every batch prior-context helper processes its input in chunks of
// `MAX_SQL_PARAMS / <binds per op>` and maps each chunk's rows back with a
// bound `chunk_no * chunk_size + j` index. Until now only the `edit_block`
// helper had a fixture that spanned more than one chunk
// (`compute_reverse_batch_chunks_large_edit_batch`), so for the position,
// property and attachment helpers the `chunk_no * chunk_size` base was dead
// weight: collapse it to 0 and every one-chunk fixture still passed.
//
// The four tests below drive one group past its own chunk boundary and assert
// PER INDEX against a prior that is DISTINCT for every op, so a reverse built
// from a neighbour's prior — or from no prior at all — cannot pass.
//
// Each is sized at 501, not at its own chunk width, because the ceiling that
// makes a WRONG chunk size fail is `SQLITE_MAX_COMPOUND_SELECT` (500): every
// helper emits one `UNION ALL SELECT` term per op, so a chunk size wide enough
// to hold 501 ops in one statement fails to prepare with "too many terms in
// compound SELECT". 501 is under `MAX_REVERT_OPS`, so it is legal input.
// ---------------------------------------------------------------------------

/// `fetch_prior_position_batch` chunks at `MAX_SQL_PARAMS / 7` = 142 ops, so
/// 501 moves span four chunks. One block moved 501 times in a row: every op's
/// prior slot is its predecessor's, so the expected position is different at
/// every index.
#[tokio::test]
async fn compute_reverse_batch_move_group_stays_aligned_across_chunks_4656() {
    let (pool, _dir) = test_pool().await;
    let bid = BlockId::test_id("CHUNK_MV");
    let mut ts = 0i64;
    let next_ts = |ts: &mut i64| -> i64 {
        *ts += 1;
        FIXED_TS + *ts * 60_000
    };

    append_op(
        &pool,
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: bid.clone(),
            block_type: "content".into(),
            parent_id: None,
            position: Some(1),
            index: None,
            content: "v0".into(),
            space_id: None,
        }),
        next_ts(&mut ts),
    )
    .await;

    const N_MOVES: usize = 501;
    let mut op_refs: Vec<OpRef> = Vec::with_capacity(N_MOVES);
    for i in 0..N_MOVES {
        let pos = i64::try_from(i + 2).expect("fixture index fits i64");
        let rec = append_op(
            &pool,
            OpPayload::MoveBlock(MoveBlockPayload {
                block_id: bid.clone(),
                new_parent_id: None,
                new_position: pos,
                new_index: None,
                prior: None,
            }),
            next_ts(&mut ts),
        )
        .await;
        op_refs.push(OpRef {
            device_id: rec.device_id,
            seq: rec.seq,
        });
    }

    let records = get_op_records_batch(&mut pool.acquire().await.unwrap(), &op_refs)
        .await
        .unwrap();
    let batched: Vec<OpPayload> =
        compute_reverse_batch(&mut pool.acquire().await.unwrap(), &records)
            .await
            .expect("every move in this batch has a prior placement")
            .into_iter()
            .map(|r| r.expect("every move in this batch is reversible"))
            .collect();
    assert_eq!(batched.len(), N_MOVES, "one reverse per input op, in order");

    for (i, rev) in batched.iter().enumerate() {
        let expected = i64::try_from(i + 1).expect("fixture index fits i64");
        match rev {
            OpPayload::MoveBlock(p) => assert_eq!(
                p.new_position, expected,
                "#4656: reverse #{i} must restore the slot ITS OWN predecessor \
                 set — a chunk whose rows are written at the wrong output base \
                 answers with a first-chunk slot instead"
            ),
            other => panic!("reverse #{i} should be MoveBlock, got {other:?}"),
        }
    }
}

/// `fetch_prior_property_batch` chunks at `MAX_SQL_PARAMS / 8` = 124 ops, so
/// 501 `set_property` ops span five chunks. One block, one key, a distinct
/// value at every step: the reverse of step `i` must restore step `i - 1`'s
/// value.
#[tokio::test]
async fn compute_reverse_batch_property_group_stays_aligned_across_chunks_4656() {
    let (pool, _dir) = test_pool().await;
    let bid = BlockId::test_id("CHUNK_PROP");
    let mut ts = 0i64;
    let next_ts = |ts: &mut i64| -> i64 {
        *ts += 1;
        FIXED_TS + *ts * 60_000
    };
    let set_op = |value: String| {
        OpPayload::SetProperty(SetPropertyPayload {
            block_id: bid.clone(),
            key: "estimate".into(),
            value_text: Some(value),
            value_num: None,
            value_date: None,
            value_ref: None,
            value_bool: None,
            prior: None,
            value_list: None,
        })
    };

    // Seed value, so the FIRST batched op also has a prior to roll back to.
    append_op(&pool, set_op("v0".into()), next_ts(&mut ts)).await;

    const N_SETS: usize = 501;
    let mut op_refs: Vec<OpRef> = Vec::with_capacity(N_SETS);
    for i in 1..=N_SETS {
        let rec = append_op(&pool, set_op(format!("v{i}")), next_ts(&mut ts)).await;
        op_refs.push(OpRef {
            device_id: rec.device_id,
            seq: rec.seq,
        });
    }

    let records = get_op_records_batch(&mut pool.acquire().await.unwrap(), &op_refs)
        .await
        .unwrap();
    let batched: Vec<OpPayload> =
        compute_reverse_batch(&mut pool.acquire().await.unwrap(), &records)
            .await
            .expect("every set_property in this batch has a prior value")
            .into_iter()
            .map(|r| r.expect("every set_property in this batch is reversible"))
            .collect();
    assert_eq!(batched.len(), N_SETS, "one reverse per input op, in order");

    for (i, rev) in batched.iter().enumerate() {
        match rev {
            OpPayload::SetProperty(p) => assert_eq!(
                p.value_text,
                Some(format!("v{i}")),
                "#4656: reverse #{i} must restore the value ITS OWN predecessor \
                 wrote — rows written at a collapsed output base answer with a \
                 first-chunk value, and the tail is left with no prior at all \
                 (which reverses to DeleteProperty)"
            ),
            other => panic!("reverse #{i} should be SetProperty, got {other:?}"),
        }
    }
}

/// `fetch_prior_attachment_batch` chunks at `MAX_SQL_PARAMS / 7` = 142 ops, so
/// 501 `delete_attachment` ops span four chunks. Add/delete pairs on one id,
/// each add carrying a distinct `size_bytes` — the one reconstructed field
/// nothing adopts from the delete payload, so it identifies which prior
/// `add_attachment` the reverse was built from.
#[tokio::test]
async fn compute_reverse_batch_attachment_group_stays_aligned_across_chunks_4656() {
    let (pool, _dir) = test_pool().await;
    let att = BlockId::test_id("CHUNK_ATT");
    let holder = BlockId::test_id("CHUNK_ATT_BLK");
    let mut ts = 0i64;
    let next_ts = |ts: &mut i64| -> i64 {
        *ts += 1;
        FIXED_TS + *ts * 60_000
    };

    const N_DELETES: usize = 501;
    let mut op_refs: Vec<OpRef> = Vec::with_capacity(N_DELETES);
    for i in 0..N_DELETES {
        let size = i64::try_from(i + 1).expect("fixture index fits i64");
        append_op(
            &pool,
            OpPayload::AddAttachment(AddAttachmentPayload {
                attachment_id: att.clone(),
                block_id: holder.clone(),
                mime_type: "image/png".into(),
                filename: format!("a{i}.png"),
                size_bytes: size,
                fs_path: format!("/tmp/a{i}.png"),
                content_hash: None,
            }),
            next_ts(&mut ts),
        )
        .await;
        let rec = append_op(
            &pool,
            OpPayload::DeleteAttachment(DeleteAttachmentPayload {
                attachment_id: att.clone(),
                fs_path: format!("/tmp/a{i}.png"),
                filename: format!("a{i}.png"),
            }),
            next_ts(&mut ts),
        )
        .await;
        op_refs.push(OpRef {
            device_id: rec.device_id,
            seq: rec.seq,
        });
    }

    let records = get_op_records_batch(&mut pool.acquire().await.unwrap(), &op_refs)
        .await
        .unwrap();
    let batched: Vec<OpPayload> =
        compute_reverse_batch(&mut pool.acquire().await.unwrap(), &records)
            .await
            .expect("every delete_attachment in this batch has a paired add")
            .into_iter()
            .map(|r| r.expect("every delete_attachment in this batch is reversible"))
            .collect();
    assert_eq!(
        batched.len(),
        N_DELETES,
        "one reverse per input op, in order"
    );

    for (i, rev) in batched.iter().enumerate() {
        let expected = i64::try_from(i + 1).expect("fixture index fits i64");
        match rev {
            OpPayload::AddAttachment(p) => assert_eq!(
                p.size_bytes, expected,
                "#4656: reverse #{i} must be reconstructed from ITS OWN paired \
                 add_attachment — rows written at a collapsed output base name a \
                 first-chunk add, and the tail resolves to no add at all \
                 (NonReversible)"
            ),
            other => panic!("reverse #{i} should be AddAttachment, got {other:?}"),
        }
    }
}

/// Every edit here carries a `prev_edit`, so the CAUSAL pointer path resolves
/// every prior text — the reverse of the shape
/// `compute_reverse_batch_chunks_large_edit_batch` drives, which carries no
/// pointer and therefore never reaches this helper at all.
///
/// `fetch_prev_edit_rows_batch` chunks at `MAX_SQL_PARAMS / 3` = 333 ops, so
/// 501 edits span two chunks and clear the 500-term compound-SELECT bound this
/// file's sibling tests pin — that is where the constant comes from. Alignment
/// is NOT what this one can lose, though: unlike the five `fetch_prior_*`
/// helpers, it stores the GLOBAL `pos` in `wanted` before chunking, so it has
/// no per-chunk base to get wrong.
///
/// Every SECOND edit points back at the root `create_block` rather than at its
/// predecessor, so the pointer's answer and the timestamp scan's disagree at
/// those positions. Without that skew a lost pointer is invisible: the fallback
/// would hand back the same text the pointer would have.
#[tokio::test]
async fn compute_reverse_batch_prev_edit_group_resolves_its_own_prev_edit_pointer_4656() {
    let (pool, _dir) = test_pool().await;
    let bid = BlockId::test_id("CHUNK_PREV");
    let mut ts = 0i64;
    let next_ts = |ts: &mut i64| -> i64 {
        *ts += 1;
        FIXED_TS + *ts * 60_000
    };

    let root = append_op(
        &pool,
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: bid.clone(),
            block_type: "content".into(),
            parent_id: None,
            position: Some(1),
            index: None,
            content: "v0".into(),
            space_id: None,
        }),
        next_ts(&mut ts),
    )
    .await;

    const N_EDITS: usize = 501;
    let root_ref = (root.device_id, root.seq);
    let mut predecessor = root_ref.clone();
    let mut op_refs: Vec<OpRef> = Vec::with_capacity(N_EDITS);
    for i in 1..=N_EDITS {
        let target = if i % 2 == 0 {
            root_ref.clone()
        } else {
            predecessor.clone()
        };
        let rec = append_op(
            &pool,
            OpPayload::EditBlock(EditBlockPayload {
                block_id: bid.clone(),
                to_text: format!("v{i}"),
                prev_edit: Some(target),
                prior_text: None,
            }),
            next_ts(&mut ts),
        )
        .await;
        predecessor = (rec.device_id.clone(), rec.seq);
        op_refs.push(OpRef {
            device_id: rec.device_id,
            seq: rec.seq,
        });
    }

    let records = get_op_records_batch(&mut pool.acquire().await.unwrap(), &op_refs)
        .await
        .unwrap();
    let batched: Vec<OpPayload> =
        compute_reverse_batch(&mut pool.acquire().await.unwrap(), &records)
            .await
            .expect("every edit in this batch resolves its prev_edit pointer")
            .into_iter()
            .map(|r| r.expect("every edit in this batch is reversible"))
            .collect();
    assert_eq!(batched.len(), N_EDITS, "one reverse per input op, in order");

    for (k, rev) in batched.iter().enumerate() {
        // Edit `k + 1` points at the root on even steps, at its predecessor
        // ("v{k}", which is also what the timestamp scan would answer) on odd.
        let expected = if (k + 1) % 2 == 0 {
            "v0".to_string()
        } else {
            format!("v{k}")
        };
        match rev {
            OpPayload::EditBlock(p) => assert_eq!(
                p.to_text, expected,
                "#4656: reverse #{k} must restore the text the op ITS OWN \
                 prev_edit names — a pointer lost at a chunk boundary falls \
                 back to the timestamp scan and answers 'v{k}'"
            ),
            other => panic!("reverse #{k} should be EditBlock, got {other:?}"),
        }
    }
}

/// `compute_reverse_batch`'s error triage. A `delete_property` whose
/// key was never set yields `AppError::NotFound`, which
/// `is_skippable_non_reversible` does NOT match — so the WHOLE batch must
/// abort, exactly as the single-op kernel's `?` does. A match guard that
/// classifies every error as skippable turns that into an inner `Err` and an
/// outer `Ok`: silent partial progress on a fatal error, the mirror image of
/// the bug.
#[tokio::test]
async fn compute_reverse_batch_aborts_on_a_fatal_non_skippable_error_4656() {
    let (pool, _dir) = test_pool().await;
    let bid = BlockId::test_id("BLK_FATAL");

    let create = append_op(
        &pool,
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: bid.clone(),
            block_type: "content".into(),
            parent_id: None,
            position: Some(1),
            index: None,
            content: "v0".into(),
            space_id: None,
        }),
        1_000,
    )
    .await;
    // A perfectly reversible op sharing the batch, so a green run cannot be
    // explained by an empty or all-fatal batch.
    let edit = append_op(
        &pool,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: bid.clone(),
            to_text: "v1".into(),
            prev_edit: Some((create.device_id.clone(), create.seq)),
            prior_text: None,
        }),
        2_000,
    )
    .await;
    let orphan_delete = append_op(
        &pool,
        OpPayload::DeleteProperty(DeletePropertyPayload {
            block_id: bid.clone(),
            key: "never_set".into(),
            prior: None,
        }),
        3_000,
    )
    .await;

    let op_refs = vec![
        OpRef {
            device_id: edit.device_id.clone(),
            seq: edit.seq,
        },
        OpRef {
            device_id: orphan_delete.device_id.clone(),
            seq: orphan_delete.seq,
        },
    ];
    let records = get_op_records_batch(&mut pool.acquire().await.unwrap(), &op_refs)
        .await
        .unwrap();
    let err = compute_reverse_batch(&mut pool.acquire().await.unwrap(), &records)
        .await
        .expect_err("a delete_property with no prior set_property is FATAL, not skippable");
    assert!(
        matches!(err, AppError::NotFound(_)),
        "#4656: the missing prior must surface as the same NotFound the \
         single-op kernel raises, got {err:?}"
    );
}

/// The revert-target guard refuses a REPLICATED audit op and
/// accepts local ones.
///
/// Both calls pass TWO refs, deliberately: the guard builds an OR-of-pairs
/// predicate whose separator is emitted from the second ref onwards, so a
/// separator emitted in the wrong place (or never) is invalid SQL that only a
/// multi-ref call can reach. The accept case is what sees that — it must come
/// back `Ok`, not "some error".
#[tokio::test]
async fn reject_replicated_targets_refuses_a_replicated_revert_target_2549() {
    let (pool, _dir) = test_pool().await;

    let mut local_refs: Vec<OpRef> = Vec::new();
    for bid in ["BLK_RRT1", "BLK_RRT2"] {
        let rec = append_op(
            &pool,
            OpPayload::CreateBlock(CreateBlockPayload {
                block_id: BlockId::test_id(bid),
                block_type: "content".into(),
                parent_id: None,
                position: Some(1),
                index: None,
                content: "local".into(),
                space_id: None,
            }),
            FIXED_TS,
        )
        .await;
        local_refs.push(OpRef {
            device_id: rec.device_id,
            seq: rec.seq,
        });
    }
    reject_replicated_targets(&mut pool.acquire().await.unwrap(), &local_refs)
        .await
        .expect("two locally-authored targets must both be accepted");

    let audit = append_replicated_op(
        &pool,
        "rrt-remote",
        1,
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::test_id("BLK_RRT3"),
            block_type: "content".into(),
            parent_id: None,
            position: Some(1),
            index: None,
            content: "foreign".into(),
            space_id: None,
        }),
        FIXED_TS,
    )
    .await;
    let mixed = vec![
        local_refs[0].clone(),
        OpRef {
            device_id: audit.device_id.clone(),
            seq: audit.seq,
        },
    ];
    let err = reject_replicated_targets(&mut pool.acquire().await.unwrap(), &mixed)
        .await
        .expect_err("a replicated audit op has no local forward effect to undo");
    assert!(
        matches!(err, AppError::Validation { .. }),
        "#2549: a replicated revert target is a Validation rejection, got {err:?}"
    );
    assert!(
        err.to_string().contains("rrt-remote"),
        "#2549: the rejection must name the offending op, got {err}"
    );
}

/// A 1000-ref revert is under `MAX_REVERT_OPS`, so it is legal input, and a
/// chunk wide enough to hold one in a single statement is too deep for SQLite to
/// parse — every revert of a large page would die with a raw database error.
/// Why the guard chunks at 499 is [`reject_replicated_targets`]' own doc.
///
/// The local refs need not exist — the guard only looks for
/// `is_replicated = 1` rows — so the one replicated op is the whole fixture.
///
/// Chunking is only half the contract: every chunk must also still be
/// SEARCHED. `..._refuses_a_replicated_revert_target_2549` pins the rejection
/// on a batch that fits in one chunk, so without the offender below a loop that
/// stopped after the first chunk would pass both tests, and a revert of a large
/// page would silently apply the inverse of a never-applied audit op — the
/// #2549 corruption, on exactly the inputs chunking exists for.
///
/// One call covers both halves. A chunk too wide to parse raises the SQLite
/// limit error instead of the rejection, which `expect_err` would swallow and
/// the `contains` assertion catches.
#[tokio::test]
async fn reject_replicated_targets_chunks_a_max_size_revert_4656() {
    let (pool, _dir) = test_pool().await;
    let mut refs: Vec<OpRef> = (1..=1000)
        .map(|seq| OpRef {
            device_id: TEST_DEVICE.to_string(),
            seq,
        })
        .collect();

    // Index 1000 of 1001 refs — the THIRD chunk at a width of 499.
    let audit = append_replicated_op(
        &pool,
        "rrt-tail",
        1,
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::test_id("BLK_RRT_TAIL"),
            block_type: "content".into(),
            parent_id: None,
            position: Some(1),
            index: None,
            content: "foreign".into(),
            space_id: None,
        }),
        FIXED_TS,
    )
    .await;
    refs.push(OpRef {
        device_id: audit.device_id,
        seq: audit.seq,
    });
    let err = reject_replicated_targets(&mut pool.acquire().await.unwrap(), &refs)
        .await
        .expect_err("a replicated target past the first chunk must still be rejected");
    assert!(
        err.to_string().contains("rrt-tail"),
        "#4656: the rejection must name the offending op, got {err}"
    );
}

/// The two halves of the non-reversible contract are predicates the
/// restore path branches on, so each needs both answers pinned. Nothing
/// asserted the FALSE side of either: a body replaced by a constant left the
/// suite green.
#[test]
fn non_reversible_predicates_discriminate_op_type_and_error_kind_4656() {
    assert!(
        is_statically_non_reversible("purge_block"),
        "purge_block has no inverse at all"
    );
    assert!(
        is_statically_non_reversible("delete_attachment"),
        "a point-in-time restore must not resurrect attachment rows"
    );
    assert!(
        !is_statically_non_reversible("edit_block"),
        "an edit_block IS reversible — a restore that skips it loses content"
    );
    assert!(
        is_skippable_non_reversible(&AppError::NonReversible {
            op_type: "purge_block".into()
        }),
        "NonReversible is the one skippable error kind"
    );
    assert!(
        !is_skippable_non_reversible(&AppError::NotFound("op_log (dev, 1)".into())),
        "#4656: a NotFound is a FATAL batch-level failure — classifying it as \
         skippable makes a restore silently drop reversible ops"
    );
}
