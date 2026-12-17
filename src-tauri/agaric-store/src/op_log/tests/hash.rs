//! Hash-chain integrity tests.
//!
//! Split out of the former `op_log/mod.rs` `#[cfg(test)] mod tests` block (#1659).

use super::*;

// ── Hash integrity ────────────────────────────────────────────────────

/// Read a record from the DB with `get_op_by_seq` and recompute the blake3
/// hash from the stored columns — it must match the stored hash.
#[tokio::test]
async fn hash_verification_from_db_read() {
    let (pool, _dir) = test_pool().await;

    // Insert two ops to exercise both null and non-null parent_seqs
    for payload in [
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id: BlockId::test_id("BLK-H1"),
            block_type: "content".into(),
            parent_id: None,
            position: None,
            index: None,
            content: "first".into(),
        }),
        OpPayload::EditBlock(EditBlockPayload {
            block_id: BlockId::test_id("BLK-H1"),
            to_text: "second".into(),
            prev_edit: None,
            prior_text: None,
        }),
    ] {
        append_local_op(&pool, "dev-hash", payload).await.unwrap();
    }

    for seq in 1..=2 {
        let rec = get_op_by_seq(&ReadPool(pool.clone()), "dev-hash", seq)
            .await
            .unwrap();
        let recomputed = agaric_core::hash::compute_op_hash(
            &rec.device_id,
            rec.seq,
            rec.parent_seqs.as_deref(),
            &rec.op_type,
            &rec.payload,
        );
        assert_eq!(rec.hash, recomputed, "hash mismatch for seq {seq}");
    }
}

/// #1693 — End-to-end tamper detection on a *stored* op record.
///
/// `verify_op_record` is intentionally NOT wired into production (the
/// single-user/local-first threat model at `hash.rs` leaves it unwired on
/// purpose). The gap this closes is test coverage: every existing
/// `verify_op_record` test hand-builds an `OpRecord`, so none proves that
/// a real appended-then-read-back row is (a) accepted while pristine and
/// (b) rejected once a hash-covered column is mutated.
///
/// The op hash covers exactly `device_id`, `seq`, `parent_seqs`, `op_type`,
/// and `payload` (see `compute_op_hash` in `hash.rs`). `created_at`, the
/// `hash` column itself, and the Rust-only `block_id` sidecar are NOT part
/// of the preimage. This test pins both halves: mutating a covered field
/// trips the verifier; mutating an uncovered field does not.
#[tokio::test]
async fn verify_op_record_detects_tamper_on_stored_op() {
    let (pool, _dir) = test_pool().await;

    // (1) Produce a real op record and read it back from storage.
    append_local_op_at(
        &pool,
        "dev-tamper",
        make_create_payload("BLK-TMP"),
        FIXED_TS,
    )
    .await
    .unwrap();
    let pristine = get_op_by_seq(&ReadPool(pool.clone()), "dev-tamper", 1)
        .await
        .unwrap();

    // (2) The pristine stored record must verify.
    assert!(
        agaric_core::hash::verify_op_record(&pristine).is_ok(),
        "pristine stored op must pass verification"
    );

    // (3) Mutating any hash-covered field must be DETECTED.
    // payload (covered)
    {
        let mut tampered = pristine.clone();
        tampered.payload = r#"{"block_id":"BLK-TMP","tampered":true}"#.to_string();
        let err = agaric_core::hash::verify_op_record(&tampered)
            .expect_err("tampered payload must fail verification");
        assert!(
            err.contains("hash mismatch"),
            "expected hash-mismatch error, got: {err}"
        );
    }
    // device_id (covered)
    {
        let mut tampered = pristine.clone();
        tampered.device_id = "dev-evil".to_string();
        assert!(
            agaric_core::hash::verify_op_record(&tampered).is_err(),
            "tampered device_id must fail verification"
        );
    }
    // seq (covered)
    {
        let mut tampered = pristine.clone();
        tampered.seq = 999;
        assert!(
            agaric_core::hash::verify_op_record(&tampered).is_err(),
            "tampered seq must fail verification"
        );
    }
    // op_type (covered)
    {
        let mut tampered = pristine.clone();
        tampered.op_type = "edit_block".to_string();
        assert!(
            agaric_core::hash::verify_op_record(&tampered).is_err(),
            "tampered op_type must fail verification"
        );
    }
    // parent_seqs (covered) — needs a NON-GENESIS op. Seq 1's `parent_seqs`
    // is NULL and `compute_op_hash` canonicalises NULL and `""` to the same
    // preimage, so over a genesis record an accessor that returned nothing at
    // all would still verify.
    {
        append_local_op_at(
            &pool,
            "dev-tamper",
            make_create_payload("BLK-TMP2"),
            FIXED_TS,
        )
        .await
        .unwrap();
        let chained = get_op_by_seq(&ReadPool(pool.clone()), "dev-tamper", 2)
            .await
            .unwrap();
        assert!(
            chained.parent_seqs.is_some(),
            "seq 2 must carry a parent chain, or this arm proves nothing"
        );
        assert!(
            agaric_core::hash::verify_op_record(&chained).is_ok(),
            "pristine chained op must pass verification"
        );

        let mut tampered = chained.clone();
        tampered.parent_seqs = Some(r#"[["dev-evil",1]]"#.to_string());
        assert!(
            agaric_core::hash::verify_op_record(&tampered).is_err(),
            "tampered parent_seqs must fail verification"
        );
    }

    // (4) Mutating a field OUTSIDE the hash preimage must NOT trip it —
    // this pins exactly what the hash protects.
    // created_at (not covered)
    {
        let mut untouched = pristine.clone();
        untouched.created_at = pristine.created_at + 86_400_000;
        assert!(
            agaric_core::hash::verify_op_record(&untouched).is_ok(),
            "mutating created_at (outside the hash preimage) must NOT trip verification"
        );
    }
    // block_id sidecar (not covered — Rust-only cached field)
    {
        let mut untouched = pristine.clone();
        untouched.block_id = Some("DIFFERENT".to_string());
        assert!(
            agaric_core::hash::verify_op_record(&untouched).is_ok(),
            "mutating the block_id sidecar (outside the hash preimage) must NOT trip verification"
        );
    }
}

/// #5918: a `delete_property` with no `prior` is stored as exactly the bytes a
/// delete was stored as before the field existed, so it hashes as one did, and
/// those stored bytes still decode.
#[tokio::test]
async fn delete_property_without_prior_keeps_its_pre_5918_bytes_and_hash() {
    const PRE_5918_PAYLOAD: &str = r#"{"block_id":"01ARZ3NDEKTSV4RRFFQ69G5FAV","key":"effort"}"#;
    let (pool, _dir) = test_pool().await;
    let payload: DeletePropertyPayload = serde_json::from_str(PRE_5918_PAYLOAD).unwrap();
    assert_eq!(
        payload.prior, None,
        "a pre-#5918 delete decodes with no prior"
    );

    let record = append_local_op_at(
        &pool,
        "dev-5918",
        OpPayload::DeleteProperty(payload),
        FIXED_TS,
    )
    .await
    .unwrap();

    assert_eq!(
        record.payload, PRE_5918_PAYLOAD,
        "stored bytes are unchanged"
    );
    assert_eq!(
        record.hash,
        compute_op_hash("dev-5918", 1, None, "delete_property", PRE_5918_PAYLOAD),
        "the hash is the one the pre-#5918 bytes give"
    );
}

/// #6014: a `set_property` with no `prior` is stored as exactly the bytes a set
/// was stored as before the field existed, so it hashes as one did, and those
/// stored bytes still decode.
#[tokio::test]
async fn set_property_without_prior_keeps_its_pre_6014_bytes_and_hash() {
    const PRE_6014_PAYLOAD: &str = r#"{"block_id":"01ARZ3NDEKTSV4RRFFQ69G5FAV","key":"effort","value_bool":null,"value_date":null,"value_num":null,"value_ref":null,"value_text":"2h"}"#;
    let (pool, _dir) = test_pool().await;
    let payload: SetPropertyPayload = serde_json::from_str(PRE_6014_PAYLOAD).unwrap();
    assert_eq!(payload.prior, None, "a pre-#6014 set decodes with no prior");

    let record = append_local_op_at(&pool, "dev-6014", OpPayload::SetProperty(payload), FIXED_TS)
        .await
        .unwrap();

    assert_eq!(
        record.payload, PRE_6014_PAYLOAD,
        "stored bytes are unchanged"
    );
    assert_eq!(
        record.hash,
        compute_op_hash("dev-6014", 1, None, "set_property", PRE_6014_PAYLOAD),
        "the hash is the one the pre-#6014 bytes give"
    );
}

/// #6046: a `move_block` with no `prior` and an `edit_block` with no
/// `prior_text` are stored as exactly the bytes they were stored as before the
/// fields existed, so they hash as they did, and those stored bytes still
/// decode.
#[tokio::test]
async fn move_and_edit_without_priors_keep_their_pre_6046_bytes_and_hashes() {
    const PRE_6046_MOVE: &str = r#"{"block_id":"01ARZ3NDEKTSV4RRFFQ69G5FAV","new_index":2,"new_parent_id":"01ARZ3NDEKTSV4RRFFQ69G5FAW","new_position":3}"#;
    const PRE_6046_EDIT: &str =
        r#"{"block_id":"01ARZ3NDEKTSV4RRFFQ69G5FAV","prev_edit":["dev-other",4],"to_text":"v2"}"#;
    let (pool, _dir) = test_pool().await;
    let mv: MoveBlockPayload = serde_json::from_str(PRE_6046_MOVE).unwrap();
    assert_eq!(mv.prior, None, "a pre-#6046 move decodes with no prior");
    let edit: EditBlockPayload = serde_json::from_str(PRE_6046_EDIT).unwrap();
    assert_eq!(
        edit.prior_text, None,
        "a pre-#6046 edit decodes with no prior text"
    );

    // One device per op, so each is its device's first and chains to nothing.
    for (device, payload, op_type, bytes) in [
        (
            "dev-6046-a",
            OpPayload::MoveBlock(mv),
            "move_block",
            PRE_6046_MOVE,
        ),
        (
            "dev-6046-b",
            OpPayload::EditBlock(edit),
            "edit_block",
            PRE_6046_EDIT,
        ),
    ] {
        let record = append_local_op_at(&pool, device, payload, FIXED_TS)
            .await
            .unwrap();
        assert_eq!(
            record.payload, bytes,
            "{op_type}: stored bytes are unchanged"
        );
        assert_eq!(
            record.hash,
            compute_op_hash(device, 1, None, op_type, bytes),
            "{op_type}: the hash is the one the pre-#6046 bytes give"
        );
    }
}

/// #6741: a property op with no list, and a definition op with no `multiple`,
/// are stored as exactly the bytes they were stored as before those fields
/// existed, so they hash as they did, and those stored bytes still decode.
/// `SET` has the shape of the release vault's `space` op (`tests/fixtures/release-vault/`).
#[tokio::test]
async fn property_ops_without_a_list_keep_their_pre_6741_bytes_and_hashes() {
    const SET: &str = r#"{"block_id":"01M7CXWP2BDM4GND8RMJPC5SNK","key":"space","prior":{"value_bool":null,"value_date":null,"value_num":null,"value_ref":null,"value_text":null},"value_bool":null,"value_date":null,"value_num":null,"value_ref":"00000000000000000AGAR1CWRK","value_text":null}"#;
    const DELETE: &str = r#"{"block_id":"01ARZ3NDEKTSV4RRFFQ69G5FAV","key":"effort","prior":{"value_bool":null,"value_date":null,"value_num":null,"value_ref":null,"value_text":"2h"}}"#;
    const DEF: &str = r#"{"def":{"options":"[\"a\",\"b\"]","value_type":"select"},"key":"stage","prior":{"options":null,"value_type":"text"},"space_id":"00000000000000000AGAR1CPER"}"#;
    const REWRITE: &str = r#"{"defs":[{"def":{"options":null,"value_type":"number"},"key":"pages","prior":{"options":null,"value_type":"text"}}],"reason":"change_type","space_id":"00000000000000000AGAR1CPER","values":[{"block_id":"01ARZ3NDEKTSV4RRFFQ69G5FAV","key":"pages","prior":{"value_bool":null,"value_date":null,"value_num":null,"value_ref":null,"value_text":"387"},"value":{"value_bool":null,"value_date":null,"value_num":387.0,"value_ref":null,"value_text":null}}]}"#;
    let (pool, _dir) = test_pool().await;

    // One device per op, so each is its device's first and chains to nothing.
    for (device, payload, op_type, bytes) in [
        (
            "dev-6741-a",
            OpPayload::SetProperty(serde_json::from_str(SET).unwrap()),
            "set_property",
            SET,
        ),
        (
            "dev-6741-b",
            OpPayload::DeleteProperty(serde_json::from_str(DELETE).unwrap()),
            "delete_property",
            DELETE,
        ),
        (
            "dev-6741-c",
            OpPayload::SetPropertyDef(serde_json::from_str(DEF).unwrap()),
            "set_property_def",
            DEF,
        ),
        (
            "dev-6741-d",
            OpPayload::RewriteProperties(serde_json::from_str(REWRITE).unwrap()),
            "rewrite_properties",
            REWRITE,
        ),
    ] {
        let record = append_local_op_at(&pool, device, payload, FIXED_TS)
            .await
            .unwrap();
        assert_eq!(
            record.payload, bytes,
            "{op_type}: stored bytes are unchanged"
        );
        assert_eq!(
            record.hash,
            compute_op_hash(device, 1, None, op_type, bytes),
            "{op_type}: the hash is the one the pre-#6741 bytes give"
        );
    }
}

/// #6741: a list and a `multiple` definition are stored, and decode to what
/// was written.
#[tokio::test]
async fn a_list_and_a_multiple_definition_round_trip_through_the_log_6741() {
    use crate::op::{PropertyDefState, PropertyList, PropertyListItem, SetPropertyDefPayload};
    let (pool, _dir) = test_pool().await;
    let list = PropertyList(vec![
        PropertyListItem::Text("Smith, John".into()),
        PropertyListItem::Num(2.5),
    ]);
    let set = SetPropertyPayload {
        block_id: BlockId::from_trusted("01ARZ3NDEKTSV4RRFFQ69G5FAV"),
        key: "authors".into(),
        value_text: None,
        value_num: None,
        value_date: None,
        value_ref: None,
        value_bool: None,
        value_list: Some(list),
        prior: None,
    };
    let def = SetPropertyDefPayload {
        space_id: BlockId::from_trusted("00000000000000000AGAR1CPER"),
        key: "authors".into(),
        def: Some(PropertyDefState {
            value_type: "text".into(),
            options: None,
            multiple: true,
            description: None,
        }),
        prior: None,
    };

    let set_record = append_local_op_at(
        &pool,
        "dev-6741-e",
        OpPayload::SetProperty(set.clone()),
        FIXED_TS,
    )
    .await
    .unwrap();
    let def_record = append_local_op_at(
        &pool,
        "dev-6741-f",
        OpPayload::SetPropertyDef(def.clone()),
        FIXED_TS,
    )
    .await
    .unwrap();

    assert_eq!(
        set_record.payload,
        r#"{"block_id":"01ARZ3NDEKTSV4RRFFQ69G5FAV","key":"authors","value_bool":null,"value_date":null,"value_list":["Smith, John",2.5],"value_num":null,"value_ref":null,"value_text":null}"#,
        "the list is stored as a JSON array of strings and numbers"
    );
    assert_eq!(
        serde_json::from_str::<SetPropertyPayload>(&set_record.payload).unwrap(),
        set,
        "and decodes to the list written"
    );
    assert_eq!(
        def_record.payload,
        r#"{"def":{"multiple":true,"options":null,"value_type":"text"},"key":"authors","prior":null,"space_id":"00000000000000000AGAR1CPER"}"#,
        "`multiple` is stored when set"
    );
    assert_eq!(
        serde_json::from_str::<SetPropertyDefPayload>(&def_record.payload).unwrap(),
        def,
        "and decodes to the definition written"
    );
}

/// #7343: a `purge_block` with no `space_id` is stored as exactly the bytes it
/// was stored as before the field existed, so it hashes as it did, and those
/// stored bytes still decode. `HASH` is the hash the build before the field
/// stored for this op.
#[tokio::test]
async fn purge_without_a_space_keeps_its_pre_7343_bytes_and_hash() {
    const PRE_7343_PURGE: &str = r#"{"block_id":"01ARZ3NDEKTSV4RRFFQ69G5FAV"}"#;
    const HASH: &str = "967806a7c8c352d2f89e6ab3203a4965c8125c1eb9e0015ffdf2398ba5e920c7";
    let (pool, _dir) = test_pool().await;
    let purge: PurgeBlockPayload = serde_json::from_str(PRE_7343_PURGE).unwrap();

    let record = append_local_op_at(&pool, "dev-7343", OpPayload::PurgeBlock(purge), FIXED_TS)
        .await
        .unwrap();

    assert_eq!(record.payload, PRE_7343_PURGE, "stored bytes are unchanged");
    assert_eq!(record.hash, HASH, "the hash is the one stored before #7343");
}
