//! Space-assignment subtree hydration.
//!
//! A page created before its `SetProperty(space)` (the create-then-assign
//! ordering surfaced by #2249) has no space at create time, so its subtree ops
//! legitimately fall back to `sql_only` (recorded as `SpaceUnresolved`) — the
//! blocks never enter any engine. #2326 hydrates the whole subtree into the
//! per-space engine the moment the space is assigned, so subsequent ops on
//! those blocks take the live engine path instead of the `EngineMissingTarget`
//! fallback.
//!
//! These tests drive the SAME `apply_op_tx` production path the LOCAL command /
//! REMOTE sync routes use, and assert on both the engine tree (via
//! `registry.for_space(...).engine_mut()`) and the process-global
//! `sql_only_fallback::count()` DELTA — the counter is monotonic and shared
//! across the binary, so every assertion is a before/after delta, never an
//! absolute. For why that delta read is sound under `cargo nextest run` and
//! NOT under concurrent plain `cargo test` — see `crate::loro::shared`'s
//! module docs (the canonical statement); this file does not restate
//! the mechanism.

use crate::loro::engine::PropertyValue;
use agaric_core::ulid::{AttachmentId, BlockId};
use agaric_store::op::{
    AddAttachmentPayload, AddPageAliasPayload, AddTagPayload, CreateBlockPayload,
    DeleteBlockPayload, EditBlockPayload, MoveBlockPayload, OpPayload, SPACE_PROPERTY_KEY,
    SetPropertyPayload,
};
use agaric_store::space::SpaceId;
use agaric_store::test_support::init_pool;
use sqlx::SqlitePool;
use tempfile::TempDir;

const SPACE_ID: &str = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
const PAGE_ID: &str = "01HZ00000000000000000000P5";
const CHILD_ID: &str = "01HZ00000000000000000000C7";
const GRAND_ID: &str = "01HZ00000000000000000000G8";
const TAG_ID: &str = "01HZ00000000000000000000T9";
const NESTED_PAGE_ID: &str = "01HZ00000000000000000000N6";
const DEVICE_ID: &str = "device-space-hydration";

/// Pool with a REGISTERED space block but NO page yet. The page + subtree are
/// created with no space (mirroring #2249), then `SetProperty(space)` assigns
/// the space and triggers hydration.
async fn fresh_pool_with_registered_space() -> (SqlitePool, TempDir) {
    let dir = TempDir::new().expect("tempdir");
    let db_path = dir.path().join("space_hydration.db");
    let pool = init_pool(&db_path).await.expect("init_pool");

    // The space block itself (block_type 'tag', content 'space'); it IS the
    // space, so its own `space_id` stays NULL.
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'tag', 'space', NULL, 0)",
    )
    .bind(SPACE_ID)
    .execute(&pool)
    .await
    .unwrap();
    // `blocks.space_id` REFERENCES spaces(id) since migration 0089, and
    // `project_set_property(space)` skips an unregistered target — so the space
    // must be registered for the assignment (and thus hydration) to land.
    sqlx::query("INSERT OR IGNORE INTO spaces (id) VALUES (?)")
        .bind(SPACE_ID)
        .execute(&pool)
        .await
        .unwrap();
    (pool, dir)
}

/// Append `payload` to the op log and drive it through the production
/// `apply_op_tx` (LOCAL path), committing.
async fn apply(pool: &SqlitePool, state: &crate::loro::shared::LoroState, payload: OpPayload) {
    let record = agaric_store::op_log::append_local_op(pool, DEVICE_ID, payload)
        .await
        .expect("append op");
    let mut tx = pool.begin().await.expect("begin");
    super::apply_op_tx(&mut tx, &record, None, state)
        .await
        .expect("apply_op_tx");
    tx.commit().await.expect("commit");
}

/// Drive a `SetProperty` payload straight through the apply handler under test,
/// bypassing the op-log validator (which rejects an all-None "clear" space op).
/// A clear reaches `apply_set_property_via_loro` in production via reverse/undo
/// and sync, so exercising the handler directly is the faithful path.
async fn apply_set_property_direct(
    pool: &SqlitePool,
    state: &crate::loro::shared::LoroState,
    payload: SetPropertyPayload,
) {
    let mut tx = pool.begin().await.expect("begin");
    super::apply_set_property_via_loro(&mut tx, state, DEVICE_ID, &payload, None)
        .await
        .expect("apply_set_property_via_loro");
    tx.commit().await.expect("commit");
}

fn create_op(block_id: &str, block_type: &str, parent: Option<&str>, content: &str) -> OpPayload {
    OpPayload::CreateBlock(CreateBlockPayload {
        block_id: BlockId::from_trusted(block_id),
        block_type: block_type.into(),
        parent_id: parent.map(BlockId::from_trusted),
        position: Some(0),
        index: None,
        content: content.into(),
    })
}

/// `SetProperty(space)` op: `value_ref = Some(space)` assigns; `None` clears.
fn set_space_op(block_id: &str, space: Option<&str>) -> OpPayload {
    OpPayload::SetProperty(SetPropertyPayload {
        block_id: BlockId::from_trusted(block_id),
        key: SPACE_PROPERTY_KEY.into(),
        value_text: None,
        value_num: None,
        value_date: None,
        value_ref: space.map(BlockId::from_trusted),
        value_bool: None,
        prior: None,
        value_list: None,
    })
}

/// Simulate the deferred `SetBlockPageId` materialize task (which the direct
/// `apply_op_tx` test harness does not run): stamp a content block's `page_id`
/// so the later `SetProperty(space)` fan-out (`WHERE id = ? OR page_id = ?`)
/// reaches it and `resolve_block_space` routes its subsequent ops to the space.
async fn stamp_page_id(pool: &SqlitePool, block_id: &str) {
    sqlx::query("UPDATE blocks SET page_id = ? WHERE id = ?")
        .bind(PAGE_ID)
        .bind(block_id)
        .execute(pool)
        .await
        .expect("stamp page_id");
}

/// Create page + child + grandchild with NO space, page_id stamped on the
/// content blocks. Leaves the subtree in the pre-assignment #2249 state.
async fn create_no_space_subtree(pool: &SqlitePool, state: &crate::loro::shared::LoroState) {
    apply(pool, state, create_op(PAGE_ID, "page", None, "page")).await;
    apply(
        pool,
        state,
        create_op(CHILD_ID, "content", Some(PAGE_ID), "child"),
    )
    .await;
    apply(
        pool,
        state,
        create_op(GRAND_ID, "content", Some(CHILD_ID), "grand"),
    )
    .await;
    stamp_page_id(pool, CHILD_ID).await;
    stamp_page_id(pool, GRAND_ID).await;
}

fn space() -> SpaceId {
    SpaceId::from_trusted(SPACE_ID)
}

// --------------------------------------------------------------------------
// 1. No-space creates legitimately fall back (SpaceUnresolved).
// --------------------------------------------------------------------------

#[tokio::test]
async fn no_space_creates_take_sql_only_fallback() {
    let (pool, _dir) = fresh_pool_with_registered_space().await;
    let state = crate::loro::shared::LoroState::new();

    let before = super::sql_only_fallback::count();
    apply(&pool, &state, create_op(PAGE_ID, "page", None, "page")).await;
    apply(
        &pool,
        &state,
        create_op(CHILD_ID, "content", Some(PAGE_ID), "child"),
    )
    .await;
    apply(
        &pool,
        &state,
        create_op(GRAND_ID, "content", Some(CHILD_ID), "grand"),
    )
    .await;
    apply(&pool, &state, create_op(TAG_ID, "tag", None, "tag")).await;
    apply(
        &pool,
        &state,
        create_op(NESTED_PAGE_ID, "page", Some(PAGE_ID), "nested"),
    )
    .await;
    // Each create resolves no space (the page has none yet), so each takes the
    // SQL-only path. The three under the page (a nested page among them) count
    // as SpaceUnresolved; the page and tag roots do not, since their
    // `SetProperty(space)` is still to come.
    assert_eq!(super::sql_only_fallback::count() - before, 3);

    // Nothing entered the space engine.
    assert!(
        state.registry.is_empty(),
        "no engine should exist before the space is assigned"
    );
}

/// App health warns that a change may not reach the other devices for each op
/// counted here. A property of a block no doc holds is one. The property that
/// makes a block a space is not: the space's doc gets it right after, and
/// creating a space would raise the warning.
#[tokio::test]
async fn a_property_no_doc_gets_is_counted_but_not_a_new_spaces_flag() {
    let (pool, _dir) = fresh_pool_with_registered_space().await;
    let state = crate::loro::shared::LoroState::new();
    create_no_space_subtree(&pool, &state).await;

    for (key, counted) in [("note", 1), ("is_space", 0)] {
        let before = super::sql_only_fallback::count();
        let set = OpPayload::SetProperty(SetPropertyPayload {
            block_id: BlockId::from_trusted(PAGE_ID),
            key: key.into(),
            value_text: Some("true".into()),
            value_num: None,
            value_date: None,
            value_ref: None,
            value_bool: None,
            prior: None,
            value_list: None,
        });
        apply(&pool, &state, set).await;
        assert_eq!(super::sql_only_fallback::count() - before, counted, "{key}");
    }
}

// --------------------------------------------------------------------------
// 2. SetProperty(space) hydrates the whole subtree into the space engine.
// --------------------------------------------------------------------------

#[tokio::test]
async fn set_property_space_hydrates_subtree() {
    let (pool, _dir) = fresh_pool_with_registered_space().await;
    let state = crate::loro::shared::LoroState::new();
    create_no_space_subtree(&pool, &state).await;

    let before = super::sql_only_fallback::count();
    apply(&pool, &state, set_space_op(PAGE_ID, Some(SPACE_ID))).await;
    // The space op is intercepted before the resolve gate and hydrates — it
    // records NO fallback of its own.
    assert_eq!(
        super::sql_only_fallback::count() - before,
        0,
        "SetProperty(space) hydration must not record a fallback"
    );

    let mut guard = state
        .registry
        .for_space(&space(), DEVICE_ID)
        .expect("for_space");
    let engine = guard.engine_mut();

    // Every subtree block is present with correct content + parent linkage.
    let page = engine.read_block(PAGE_ID).unwrap().expect("page in engine");
    assert_eq!(page.content, "page");
    assert_eq!(page.parent_id, None);
    let child = engine
        .read_block(CHILD_ID)
        .unwrap()
        .expect("child in engine");
    assert_eq!(child.content, "child");
    assert_eq!(child.parent_id.as_deref(), Some(PAGE_ID));
    let grand = engine
        .read_block(GRAND_ID)
        .unwrap()
        .expect("grand in engine");
    assert_eq!(grand.content, "grand");
    assert_eq!(grand.parent_id.as_deref(), Some(CHILD_ID));

    // children_ordered_block_ids matches the SQL sibling order.
    assert_eq!(
        engine.children_ordered_block_ids(Some(PAGE_ID)).unwrap(),
        vec![CHILD_ID.to_string()]
    );
    assert_eq!(
        engine.children_ordered_block_ids(Some(CHILD_ID)).unwrap(),
        vec![GRAND_ID.to_string()]
    );
}

/// A space's own block and its properties enter its own doc, which is how a
/// peer that receives the doc learns there is a space.
#[tokio::test]
async fn a_spaces_own_block_enters_its_own_doc_with_its_properties() {
    let (pool, _dir) = fresh_pool_with_registered_space().await;
    let state = crate::loro::shared::LoroState::new();
    sqlx::query(
        "INSERT INTO block_properties (block_id, key, value_text, value_bool) \
         VALUES (?1, 'is_space', 'true', NULL), (?1, 'pinned', NULL, 1), \
                (?1, 'shared', NULL, 0)",
    )
    .bind(SPACE_ID)
    .execute(&pool)
    .await
    .expect("properties");

    let mut tx = pool.begin().await.expect("begin");
    crate::apply::loro_apply::hydrate_space_block_into_own_engine(
        &mut tx,
        &state,
        DEVICE_ID,
        &space(),
    )
    .await
    .expect("hydrate");
    tx.commit().await.expect("commit");

    let mut guard = state.registry.for_space(&space(), DEVICE_ID).expect("s1");
    let engine = guard.engine_mut();
    let block = engine.read_block(SPACE_ID).expect("read").expect("in doc");
    assert_eq!(
        (block.block_type.as_str(), block.content.as_str()),
        ("tag", "space")
    );
    assert_eq!(
        ["is_space", "pinned", "shared"]
            .map(|key| engine.read_property_typed(SPACE_ID, key).expect("read")),
        [
            Some(PropertyValue::Str("true".to_owned())),
            Some(PropertyValue::Bool(true)),
            Some(PropertyValue::Bool(false)),
        ]
    );
}

// --------------------------------------------------------------------------
// 3. After hydration, subtree ops take the engine path — ZERO further
//    EngineMissingTarget fallbacks. This is the whole point of #2326.
// --------------------------------------------------------------------------

#[tokio::test]
async fn subtree_ops_take_engine_path_after_hydration() {
    let (pool, _dir) = fresh_pool_with_registered_space().await;
    let state = crate::loro::shared::LoroState::new();
    // A tag block for the AddTag op (block_tags.tag_id REFERENCES blocks(id)).
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position, space_id) \
             VALUES (?, 'tag', 'label', NULL, 0, ?)",
    )
    .bind(TAG_ID)
    .bind(SPACE_ID)
    .execute(&pool)
    .await
    .unwrap();

    create_no_space_subtree(&pool, &state).await;
    apply(&pool, &state, set_space_op(PAGE_ID, Some(SPACE_ID))).await;

    // From here every op resolves the (now-assigned) space AND finds its target
    // already in the engine tree, so none may fall back.
    let before = super::sql_only_fallback::count();

    apply(
        &pool,
        &state,
        OpPayload::EditBlock(EditBlockPayload {
            block_id: BlockId::from_trusted(CHILD_ID),
            to_text: "child edited".into(),
            prev_edit: None,
            prior_text: None,
        }),
    )
    .await;
    apply(
        &pool,
        &state,
        OpPayload::MoveBlock(MoveBlockPayload {
            block_id: BlockId::from_trusted(GRAND_ID),
            new_parent_id: Some(BlockId::from_trusted(PAGE_ID)),
            new_position: 1,
            new_index: Some(1),
            prior: None,
        }),
    )
    .await;
    apply(
        &pool,
        &state,
        OpPayload::AddTag(AddTagPayload {
            block_id: BlockId::from_trusted(CHILD_ID),
            tag_id: BlockId::from_trusted(TAG_ID),
        }),
    )
    .await;
    apply(
        &pool,
        &state,
        OpPayload::DeleteBlock(DeleteBlockPayload {
            block_id: BlockId::from_trusted(CHILD_ID),
        }),
    )
    .await;

    assert_eq!(
        super::sql_only_fallback::count() - before,
        0,
        "post-hydration subtree ops must take the engine path (zero EngineMissingTarget)"
    );
}

// --------------------------------------------------------------------------
// 4. Engine == SQL for the subtree: parent linkage, dense position,
//    properties, and tags all seeded.
// --------------------------------------------------------------------------

#[tokio::test]
async fn engine_matches_sql_for_subtree() {
    let (pool, _dir) = fresh_pool_with_registered_space().await;
    let state = crate::loro::shared::LoroState::new();
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position, space_id) \
             VALUES (?, 'tag', 'label', NULL, 0, ?)",
    )
    .bind(TAG_ID)
    .bind(SPACE_ID)
    .execute(&pool)
    .await
    .unwrap();

    create_no_space_subtree(&pool, &state).await;

    // Set a non-reserved property and a tag on the child DURING the no-space
    // window (both land in SQL via the sql_only fallback, never the engine).
    apply(
        &pool,
        &state,
        OpPayload::SetProperty(SetPropertyPayload {
            block_id: BlockId::from_trusted(CHILD_ID),
            key: "note".into(),
            value_text: Some("hi".into()),
            value_num: None,
            value_date: None,
            value_ref: None,
            value_bool: None,
            prior: None,
            value_list: None,
        }),
    )
    .await;
    apply(
        &pool,
        &state,
        OpPayload::AddTag(AddTagPayload {
            block_id: BlockId::from_trusted(CHILD_ID),
            tag_id: BlockId::from_trusted(TAG_ID),
        }),
    )
    .await;

    // Assign the space → hydrate (nodes + properties + tags).
    apply(&pool, &state, set_space_op(PAGE_ID, Some(SPACE_ID))).await;

    // SQL: dense 1-based positions + parent linkage.
    let child_row: (Option<String>, i64) =
        sqlx::query_as("SELECT parent_id, position FROM blocks WHERE id = ?")
            .bind(CHILD_ID)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(child_row.0.as_deref(), Some(PAGE_ID));
    assert_eq!(child_row.1, 1);
    let grand_row: (Option<String>, i64) =
        sqlx::query_as("SELECT parent_id, position FROM blocks WHERE id = ?")
            .bind(GRAND_ID)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(grand_row.0.as_deref(), Some(CHILD_ID));
    assert_eq!(grand_row.1, 1);

    // Engine: parent linkage matches SQL, and the property + tag were seeded.
    let mut guard = state
        .registry
        .for_space(&space(), DEVICE_ID)
        .expect("for_space");
    let engine = guard.engine_mut();
    assert_eq!(
        engine
            .read_block(CHILD_ID)
            .unwrap()
            .unwrap()
            .parent_id
            .as_deref(),
        Some(PAGE_ID)
    );
    assert_eq!(
        engine.read_property_typed(CHILD_ID, "note").unwrap(),
        Some(PropertyValue::Str("hi".into())),
        "hydration must seed the block's properties into the engine"
    );
    assert_eq!(
        engine.read_tags(CHILD_ID).unwrap(),
        vec![TAG_ID.to_string()],
        "hydration must seed the block's tags into the engine"
    );
}

// --------------------------------------------------------------------------
// 5. Idempotency: re-assigning the same space and a boot-replay re-applying
//    the original Creates neither duplicate nodes nor move the counter.
// --------------------------------------------------------------------------

#[tokio::test]
async fn re_hydration_and_boot_replay_are_idempotent() {
    let (pool, _dir) = fresh_pool_with_registered_space().await;
    let state = crate::loro::shared::LoroState::new();
    create_no_space_subtree(&pool, &state).await;
    apply(&pool, &state, set_space_op(PAGE_ID, Some(SPACE_ID))).await;

    let before = super::sql_only_fallback::count();

    // Re-apply the SAME space assignment: every node already present ⇒ all
    // skipped, nothing reprojected, no fallback.
    apply(&pool, &state, set_space_op(PAGE_ID, Some(SPACE_ID))).await;

    // Simulate a boot-replay re-applying the original CreateBlock ops: the
    // read_block-present skip (create path re-applies in place) prevents any
    // duplicate node.
    apply(&pool, &state, create_op(PAGE_ID, "page", None, "page")).await;
    apply(
        &pool,
        &state,
        create_op(CHILD_ID, "content", Some(PAGE_ID), "child"),
    )
    .await;
    apply(
        &pool,
        &state,
        create_op(GRAND_ID, "content", Some(CHILD_ID), "grand"),
    )
    .await;

    assert_eq!(
        super::sql_only_fallback::count() - before,
        0,
        "re-hydration + boot-replay of Creates must not fall back"
    );

    let mut guard = state
        .registry
        .for_space(&space(), DEVICE_ID)
        .expect("for_space");
    let engine = guard.engine_mut();
    // No duplicate nodes: each parent still has exactly its one child.
    assert_eq!(
        engine.children_ordered_block_ids(Some(PAGE_ID)).unwrap(),
        vec![CHILD_ID.to_string()]
    );
    assert_eq!(
        engine.children_ordered_block_ids(Some(CHILD_ID)).unwrap(),
        vec![GRAND_ID.to_string()]
    );
}

// --------------------------------------------------------------------------
// 6a. Guard: assigning an UNREGISTERED space projects a skip and does
//     NOT hydrate — no panic.
// --------------------------------------------------------------------------

#[tokio::test]
async fn unregistered_space_skips_hydration() {
    // A valid ULID that is NOT registered in `spaces`.
    const UNREGISTERED: &str = "01ARZ3NDEKTSV4RRFFQ69G5FB0";

    let (pool, _dir) = fresh_pool_with_registered_space().await;
    let state = crate::loro::shared::LoroState::new();
    create_no_space_subtree(&pool, &state).await;

    let before = super::sql_only_fallback::count();
    apply(&pool, &state, set_space_op(PAGE_ID, Some(UNREGISTERED))).await;
    assert_eq!(super::sql_only_fallback::count() - before, 0);

    // Projection skipped the unregistered target, so `blocks.space_id` stays
    // NULL and hydration never runs — no engine was created.
    let page_space: Option<String> = sqlx::query_scalar("SELECT space_id FROM blocks WHERE id = ?")
        .bind(PAGE_ID)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(page_space, None, "unregistered space must not be stamped");
    assert!(
        state.registry.is_empty(),
        "no engine should be created for an unregistered space"
    );
}

// --------------------------------------------------------------------------
// 6b. Guard: clearing the space (value_ref = None → space_id NULL) does NOT
//     hydrate — no panic.
// --------------------------------------------------------------------------

#[tokio::test]
async fn clearing_space_skips_hydration() {
    let (pool, _dir) = fresh_pool_with_registered_space().await;
    let state = crate::loro::shared::LoroState::new();
    create_no_space_subtree(&pool, &state).await;
    // First assign so there is something to clear.
    apply(&pool, &state, set_space_op(PAGE_ID, Some(SPACE_ID))).await;

    let before = super::sql_only_fallback::count();
    // Clear: value_ref None ⇒ space_id NULL for the group ⇒ resolve None ⇒ no
    // hydration, no fallback, no panic.
    apply_set_property_direct(
        &pool,
        &state,
        SetPropertyPayload {
            block_id: BlockId::from_trusted(PAGE_ID),
            key: SPACE_PROPERTY_KEY.into(),
            value_text: None,
            value_num: None,
            value_date: None,
            value_ref: None,
            value_bool: None,
            prior: None,
            value_list: None,
        },
    )
    .await;
    assert_eq!(super::sql_only_fallback::count() - before, 0);

    let page_space: Option<String> = sqlx::query_scalar("SELECT space_id FROM blocks WHERE id = ?")
        .bind(PAGE_ID)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(page_space, None, "clearing must NULL the space_id");
}

// --------------------------------------------------------------------------
// 7. Reassigning a page from registered space S1 to S2 PRUNES its
//    subtree from S1's per-space LoroDoc. Before this fix the subtree stayed
//    durably a member of BOTH docs (both persisted as `loro_doc_state`
//    snapshots), so a peer importing S1's doc re-asserted S1 over the moved
//    blocks and resurrected their stale content/parent/position. The test
//    exports BOTH per-space docs after a reassignment, imports each into a
//    FRESH peer's per-space engine, and asserts the subtree lives ONLY in S2.
// --------------------------------------------------------------------------

const SPACE2_ID: &str = "01ARZ3NDEKTSV4RRFFQ69G5FC1";

fn space2() -> SpaceId {
    SpaceId::from_trusted(SPACE2_ID)
}

/// Register a SECOND space (its `tag`/`space` block + `spaces` registry row) in
/// an existing pool so a `SetProperty(space)` reassignment to it lands.
async fn register_second_space(pool: &SqlitePool) {
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position) \
             VALUES (?, 'tag', 'space', NULL, 0)",
    )
    .bind(SPACE2_ID)
    .execute(pool)
    .await
    .unwrap();
    sqlx::query("INSERT OR IGNORE INTO spaces (id) VALUES (?)")
        .bind(SPACE2_ID)
        .execute(pool)
        .await
        .unwrap();
}

#[tokio::test]
async fn reassignment_prunes_old_space_and_converges_only_in_new_2907() {
    let (pool, _dir) = fresh_pool_with_registered_space().await;
    register_second_space(&pool).await;
    let state = crate::loro::shared::LoroState::new();

    // Page + subtree, assigned to S1 first — this hydrates the whole subtree
    // into S1's per-space engine (the path).
    create_no_space_subtree(&pool, &state).await;
    apply(&pool, &state, set_space_op(PAGE_ID, Some(SPACE_ID))).await;

    // Sanity: S1's engine holds the whole subtree after the first assignment,
    // so there is genuinely dual-membership risk on the reassignment below.
    {
        let mut guard = state.registry.for_space(&space(), DEVICE_ID).expect("s1");
        let engine = guard.engine_mut();
        for id in [PAGE_ID, CHILD_ID, GRAND_ID] {
            assert!(
                engine.read_block(id).unwrap().is_some(),
                "precondition: block {id} must be in S1 before the reassignment"
            );
        }
    }

    // REASSIGN S1 -> S2 (the path). old_space=S1, new_space=S2 ⇒ prune S1.
    apply(&pool, &state, set_space_op(PAGE_ID, Some(SPACE2_ID))).await;

    // Live-engine effect + export the OLD (S1) doc snapshot: the whole subtree
    // must be pruned from S1's engine.
    let s1_bytes = {
        let mut guard = state.registry.for_space(&space(), DEVICE_ID).expect("s1");
        let engine = guard.engine_mut();
        for id in [PAGE_ID, CHILD_ID, GRAND_ID] {
            assert!(
                engine.read_block(id).unwrap().is_none(),
                "block {id} must be PRUNED from the OLD space's engine after reassignment"
            );
        }
        engine.export_snapshot().expect("export s1")
    };
    // Export the NEW (S2) doc snapshot: the subtree must be present there.
    let s2_bytes = {
        let mut guard = state.registry.for_space(&space2(), DEVICE_ID).expect("s2");
        let engine = guard.engine_mut();
        assert_eq!(
            engine
                .read_block(PAGE_ID)
                .unwrap()
                .expect("page in S2")
                .content,
            "page"
        );
        engine.export_snapshot().expect("export s2")
    };

    // FRESH PEER: import each per-space doc into its own fresh engine, exactly
    // as a peer receiving both per-space snapshots would.
    let mut peer_s1 =
        crate::loro::engine::LoroEngine::with_peer_id("fresh-peer-2907").expect("peer s1");
    peer_s1.import(&s1_bytes).expect("import s1");
    let mut peer_s2 =
        crate::loro::engine::LoroEngine::with_peer_id("fresh-peer-2907").expect("peer s2");
    peer_s2.import(&s2_bytes).expect("import s2");

    // Convergence: the subtree lives ONLY in S2 on the fresh peer — no S1
    // resurrection of membership or of content/parent/position.
    for id in [PAGE_ID, CHILD_ID, GRAND_ID] {
        assert!(
            peer_s1.read_block(id).unwrap().is_none(),
            "reassigned block {id} must NOT resurrect in S1's doc on a fresh peer"
        );
    }
    let page = peer_s2
        .read_block(PAGE_ID)
        .unwrap()
        .expect("page must be in S2 on the fresh peer");
    assert_eq!(page.content, "page");
    assert_eq!(page.parent_id, None);
    let child = peer_s2
        .read_block(CHILD_ID)
        .unwrap()
        .expect("child must be in S2 on the fresh peer");
    assert_eq!(child.content, "child");
    assert_eq!(child.parent_id.as_deref(), Some(PAGE_ID));
    let grand = peer_s2
        .read_block(GRAND_ID)
        .unwrap()
        .expect("grand must be in S2 on the fresh peer");
    assert_eq!(grand.content, "grand");
    assert_eq!(grand.parent_id.as_deref(), Some(CHILD_ID));
}

// --------------------------------------------------------------------------
// 7b. #7586: a reassignment stamps its time on the page in the new doc, later
//     than the move it follows whatever the clock reads. A first assignment
//     is no move and stamps none.
// --------------------------------------------------------------------------

#[tokio::test]
async fn a_reassignment_stamps_a_time_later_than_the_move_before_it_7586() {
    let (pool, _dir) = fresh_pool_with_registered_space().await;
    register_second_space(&pool).await;
    let state = crate::loro::shared::LoroState::new();
    create_no_space_subtree(&pool, &state).await;
    let moved_at = |space: &SpaceId, id: &str| {
        state
            .registry
            .with_engine(space, DEVICE_ID, |engine| engine.moved_at(id))
            .expect("engine")
    };

    apply(&pool, &state, set_space_op(PAGE_ID, Some(SPACE_ID))).await;
    assert_eq!(
        moved_at(&space(), PAGE_ID),
        None,
        "a first assignment is no move"
    );

    let before = agaric_store::db::now_ms();
    apply(&pool, &state, set_space_op(PAGE_ID, Some(SPACE2_ID))).await;
    let first = moved_at(&space2(), PAGE_ID).expect("the move stamped its time");
    assert!(
        (before..=agaric_store::db::now_ms()).contains(&first),
        "the first move's time is the clock's: {first}"
    );

    // A block under the page came with a move whose clock ran a day ahead
    // of this one.
    let ahead = first + 86_400_000;
    state
        .registry
        .with_engine(&space2(), DEVICE_ID, |engine| {
            engine.stamp_moved_at(GRAND_ID, ahead)
        })
        .expect("engine")
        .expect("stamp");
    apply(&pool, &state, set_space_op(PAGE_ID, Some(SPACE_ID))).await;
    for id in [PAGE_ID, GRAND_ID] {
        assert_eq!(
            moved_at(&space(), id),
            Some(ahead + 1),
            "{id}: one past the latest move of any block that travels"
        );
    }
}

// --------------------------------------------------------------------------
// 8. #2907 guard: a FIRST-time assignment (no prior space) and a SAME-space
//    no-op set must NOT prune — the subtree stays intact in S1. This pins the
//    "only genuine cross-space reassignments prune" gate.
// --------------------------------------------------------------------------

#[tokio::test]
async fn first_assignment_and_same_space_set_do_not_prune_2907() {
    let (pool, _dir) = fresh_pool_with_registered_space().await;
    let state = crate::loro::shared::LoroState::new();
    create_no_space_subtree(&pool, &state).await;

    // FIRST assignment: old_space = None ⇒ prune nothing, hydrate S1.
    apply(&pool, &state, set_space_op(PAGE_ID, Some(SPACE_ID))).await;
    {
        let mut guard = state.registry.for_space(&space(), DEVICE_ID).expect("s1");
        let engine = guard.engine_mut();
        for id in [PAGE_ID, CHILD_ID, GRAND_ID] {
            assert!(
                engine.read_block(id).unwrap().is_some(),
                "first assignment must NOT prune block {id} from S1"
            );
        }
    }

    // SAME-space re-assign: old_space == new_space ⇒ prune nothing, subtree
    // stays intact in S1.
    //
    // Presence alone is NOT a sufficient guard here: a weaker gate that pruned
    // whenever `old_space.is_some()` (ignoring `old == new`) would delete the
    // subtree from S1's doc and then re-seed it via the idempotent hydrate —
    // leaving every block present again, so a bare `is_some()` assertion would
    // still pass. We therefore also pin the OLD doc's op-log FRONTIER across the
    // same-space set: a genuine no-op advances it by nothing, whereas a
    // spurious prune+re-hydrate appends a subtree delete + fresh creates and
    // moves the frontier. This makes the `old != new` gate non-tautological.
    let frontier_before = {
        let mut guard = state.registry.for_space(&space(), DEVICE_ID).expect("s1");
        guard.engine_mut().checkpoint_frontiers()
    };
    apply(&pool, &state, set_space_op(PAGE_ID, Some(SPACE_ID))).await;
    {
        let mut guard = state.registry.for_space(&space(), DEVICE_ID).expect("s1");
        let engine = guard.engine_mut();
        for id in [PAGE_ID, CHILD_ID, GRAND_ID] {
            assert!(
                engine.read_block(id).unwrap().is_some(),
                "same-space re-assign must NOT prune block {id} from S1"
            );
        }
        assert_eq!(
            engine.checkpoint_frontiers(),
            frontier_before,
            "same-space re-assign must be a pure no-op on S1's doc — the op-log \
             frontier must not advance (no spurious prune + re-hydrate churn)"
        );
    }
}

// --------------------------------------------------------------------------
// 9. #5239: a nested page is a space boundary for both the hydration and
//    the reassignment prune. The UI never nests a page, but older data and
//    direct IPC do.
// --------------------------------------------------------------------------

const NEST_Q: &str = "01HZ0000000000000000NEST5Q";
const NEST_P: &str = "01HZ0000000000000000NEST5P";
const NEST_K: &str = "01HZ0000000000000000NEST5K";
const NEST_C: &str = "01HZ0000000000000000NEST5C";
const NEST_KC: &str = "01HZ000000000000000NEST5KC";

/// Stamp the `page_id` the deferred materialize task would and the sibling
/// `position` the fixture needs (`create_op` writes every block at 0).
async fn stamp(pool: &SqlitePool, block_id: &str, page_id: &str, position: i64) {
    sqlx::query("UPDATE blocks SET page_id = ?, position = ? WHERE id = ?")
        .bind(page_id)
        .bind(position)
        .bind(block_id)
        .execute(pool)
        .await
        .expect("stamp page_id + position");
}

/// `(parent_id, position, space_id)` of a block's SQL row.
async fn sql_row(
    pool: &SqlitePool,
    block_id: &str,
) -> (Option<String>, Option<i64>, Option<String>) {
    sqlx::query_as("SELECT parent_id, position, space_id FROM blocks WHERE id = ?")
        .bind(block_id)
        .fetch_one(pool)
        .await
        .expect("sql row")
}

async fn inherited_rows(pool: &SqlitePool, block_id: &str) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM block_tag_inherited WHERE block_id = ? AND tag_id = ?")
        .bind(block_id)
        .bind(TAG_ID)
        .fetch_one(pool)
        .await
        .expect("count block_tag_inherited")
}

/// A page keeps its own space: the projection leaves a nested page
/// unstamped (`page_id = ?` misses a block whose `page_id` is itself), so
/// seeding it into its parent's doc would put it in a doc its SQL space never
/// joined, and a peer importing that doc projects it into that space.
#[tokio::test]
async fn first_assignment_hydration_stops_before_a_nested_page_5239() {
    let (pool, _dir) = fresh_pool_with_registered_space().await;
    let state = crate::loro::shared::LoroState::new();
    apply(&pool, &state, create_op(NEST_P, "page", None, "p")).await;
    apply(
        &pool,
        &state,
        create_op(NEST_C, "content", Some(NEST_P), "c"),
    )
    .await;
    apply(&pool, &state, create_op(NEST_K, "page", Some(NEST_P), "k")).await;
    apply(
        &pool,
        &state,
        create_op(NEST_KC, "content", Some(NEST_K), "kc"),
    )
    .await;
    stamp(&pool, NEST_C, NEST_P, 1).await;
    stamp(&pool, NEST_KC, NEST_K, 1).await;

    apply(&pool, &state, set_space_op(NEST_P, Some(SPACE_ID))).await;

    let mut guard = state.registry.for_space(&space(), DEVICE_ID).expect("s1");
    let engine = guard.engine_mut();
    assert!(engine.contains_block(NEST_P), "the page is seeded");
    assert!(engine.contains_block(NEST_C), "its content child is seeded");
    assert!(
        !engine.contains_block(NEST_K),
        "a nested page joins a doc only through its own space op"
    );
    assert!(!engine.contains_block(NEST_KC), "nor does its subtree");
    assert_eq!(
        sql_row(&pool, NEST_K).await.2,
        None,
        "SQL agrees: the nested page was not stamped into the space"
    );
}

/// Moving P (nested under Q, holding nested page K first and content C
/// second) from S1 to S2: K stays in S1's doc, re-rooted since its parent
/// left, and SQL follows as for any reparent — `parent_id` NULL, `position`
/// at its root rank, the tags it inherited down P's chain gone. P being
/// nested makes the root forest a group the prune changed without purging
/// from it, which is what the SQL position assertion pins.
#[tokio::test]
async fn reassignment_re_roots_a_nested_page_in_the_old_doc_5239() {
    let (pool, _dir) = fresh_pool_with_registered_space().await;
    register_second_space(&pool).await;
    let state = crate::loro::shared::LoroState::new();
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position, space_id) \
             VALUES (?, 'tag', 'label', NULL, 0, ?)",
    )
    .bind(TAG_ID)
    .bind(SPACE_ID)
    .execute(&pool)
    .await
    .unwrap();
    apply(&pool, &state, create_op(NEST_Q, "page", None, "q")).await;
    apply(&pool, &state, create_op(NEST_P, "page", Some(NEST_Q), "p")).await;
    apply(&pool, &state, create_op(NEST_K, "page", Some(NEST_P), "k")).await;
    apply(
        &pool,
        &state,
        create_op(NEST_C, "content", Some(NEST_P), "c"),
    )
    .await;
    apply(
        &pool,
        &state,
        create_op(NEST_KC, "content", Some(NEST_K), "kc"),
    )
    .await;
    stamp(&pool, NEST_K, NEST_K, 1).await;
    stamp(&pool, NEST_C, NEST_P, 2).await;
    stamp(&pool, NEST_KC, NEST_K, 1).await;
    // Each page joins S1 through its own space op; K lands under P.
    for id in [NEST_Q, NEST_P, NEST_K] {
        apply(&pool, &state, set_space_op(id, Some(SPACE_ID))).await;
    }
    apply(
        &pool,
        &state,
        OpPayload::AddTag(AddTagPayload {
            block_id: BlockId::from_trusted(NEST_P),
            tag_id: BlockId::from_trusted(TAG_ID),
        }),
    )
    .await;
    {
        let mut guard = state.registry.for_space(&space(), DEVICE_ID).expect("s1");
        let k = guard
            .engine_mut()
            .read_block(NEST_K)
            .unwrap()
            .expect("K in S1");
        assert_eq!(
            k.parent_id.as_deref(),
            Some(NEST_P),
            "precondition: K hangs under P"
        );
        assert_eq!(
            k.position, 1,
            "K keeps first place under P: its seed ranks C by C's stamp, not by \
             the SQL rank P's seed renumbered C to"
        );
    }
    assert_eq!(
        inherited_rows(&pool, NEST_KC).await,
        1,
        "precondition: KC inherits P's tag"
    );

    apply(&pool, &state, set_space_op(NEST_P, Some(SPACE2_ID))).await;

    let s1_bytes = {
        let mut guard = state.registry.for_space(&space(), DEVICE_ID).expect("s1");
        let engine = guard.engine_mut();
        for id in [NEST_P, NEST_C] {
            assert!(!engine.contains_block(id), "{id} left S1's doc");
        }
        let k = engine
            .read_block(NEST_K)
            .unwrap()
            .expect("K stays in S1's doc");
        assert_eq!(k.parent_id, None, "K is re-rooted in S1's doc");
        assert_eq!(k.position, 2, "K ranks behind Q among S1's roots");
        assert_eq!(
            engine.read_parent(NEST_KC).unwrap().as_deref(),
            Some(NEST_K),
            "K's subtree travels with it"
        );
        engine.export_snapshot().expect("export s1")
    };
    {
        let mut guard = state.registry.for_space(&space2(), DEVICE_ID).expect("s2");
        let engine = guard.engine_mut();
        for id in [NEST_P, NEST_C] {
            assert!(engine.contains_block(id), "{id} joined S2's doc");
        }
        for id in [NEST_K, NEST_KC] {
            assert!(!engine.contains_block(id), "{id} never enters S2's doc");
        }
    }
    // SQL says the same as S1's doc: a root page of S1 at the doc's rank.
    assert_eq!(
        sql_row(&pool, NEST_K).await,
        (None, Some(2), Some(SPACE_ID.to_string())),
        "K: parent NULL, position reprojected from the root forest, space S1"
    );
    assert_eq!(sql_row(&pool, NEST_KC).await.2.as_deref(), Some(SPACE_ID));
    assert_eq!(sql_row(&pool, NEST_P).await.2.as_deref(), Some(SPACE2_ID));
    assert_eq!(sql_row(&pool, NEST_C).await.2.as_deref(), Some(SPACE2_ID));
    assert_eq!(
        inherited_rows(&pool, NEST_KC).await,
        0,
        "KC no longer inherits a tag from the parent chain K left"
    );

    // A fresh peer importing S1's doc projects exactly that: K a root, P gone.
    let mut peer = crate::loro::engine::LoroEngine::with_peer_id("fresh-peer-5239").expect("peer");
    peer.import(&s1_bytes).expect("import s1");
    assert!(
        peer.read_block(NEST_P).unwrap().is_none(),
        "P must not resurrect in S1 on a peer"
    );
    let k = peer
        .read_block(NEST_K)
        .unwrap()
        .expect("K in S1 on the peer");
    assert_eq!(k.parent_id, None, "the peer sees K as a root of S1");
}

/// Page Q, tagged, holding page P, which holds block C: all in S1.
async fn q_holding_p_holding_c(pool: &SqlitePool, state: &crate::loro::shared::LoroState) {
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, parent_id, position, space_id) \
             VALUES (?, 'tag', 'label', NULL, 0, ?)",
    )
    .bind(TAG_ID)
    .bind(SPACE_ID)
    .execute(pool)
    .await
    .unwrap();
    apply(pool, state, create_op(NEST_Q, "page", None, "q")).await;
    apply(pool, state, create_op(NEST_P, "page", Some(NEST_Q), "p")).await;
    apply(pool, state, create_op(NEST_C, "content", Some(NEST_P), "c")).await;
    stamp(pool, NEST_C, NEST_P, 1).await;
    for id in [NEST_Q, NEST_P] {
        apply(pool, state, set_space_op(id, Some(SPACE_ID))).await;
    }
    apply(
        pool,
        state,
        OpPayload::AddTag(AddTagPayload {
            block_id: BlockId::from_trusted(NEST_Q),
            tag_id: BlockId::from_trusted(TAG_ID),
        }),
    )
    .await;
}

/// A page that moves from under a page that stays enters its new space at
/// the root, in SQL as in the doc, and stops inheriting from the page it
/// left.
#[tokio::test]
async fn a_nested_page_that_moves_alone_becomes_a_root_of_its_new_space_7586() {
    let (pool, _dir) = fresh_pool_with_registered_space().await;
    register_second_space(&pool).await;
    let state = crate::loro::shared::LoroState::new();
    q_holding_p_holding_c(&pool, &state).await;
    assert_eq!(
        inherited_rows(&pool, NEST_C).await,
        1,
        "precondition: C inherits Q's tag through P"
    );

    apply(&pool, &state, set_space_op(NEST_P, Some(SPACE2_ID))).await;

    assert_eq!(
        sql_row(&pool, NEST_P).await,
        (None, Some(1), Some(SPACE2_ID.to_string())),
        "P: a root of S2"
    );
    let parent_in_s2 = state
        .registry
        .with_engine(&space2(), DEVICE_ID, |engine| engine.read_parent(NEST_P))
        .expect("s2")
        .expect("read");
    assert_eq!(parent_in_s2, None, "and a root of S2's doc");
    for id in [NEST_P, NEST_C] {
        assert_eq!(
            inherited_rows(&pool, id).await,
            0,
            "{id} left the page whose tag it inherited"
        );
    }
}

/// Moved back by hand, the page stays a root. The undo of its move re-nests
/// it under the page its latest placement op names.
#[tokio::test]
async fn the_undo_of_a_nested_page_s_move_finds_its_recorded_parent_7586() {
    let (pool, _dir) = fresh_pool_with_registered_space().await;
    register_second_space(&pool).await;
    let state = crate::loro::shared::LoroState::new();
    q_holding_p_holding_c(&pool, &state).await;
    apply(&pool, &state, set_space_op(NEST_P, Some(SPACE2_ID))).await;
    apply(&pool, &state, set_space_op(NEST_P, Some(SPACE_ID))).await;
    assert_eq!(sql_row(&pool, NEST_P).await.0, None, "back in S1, a root");

    let mut conn = pool.acquire().await.expect("conn");
    crate::apply::loro_apply::renest_pages_detached_by_space_move(
        &mut conn,
        &state,
        DEVICE_ID,
        &BlockId::from_trusted(NEST_P),
        &space(),
    )
    .await
    .expect("re-nest");
    drop(conn);

    assert_eq!(sql_row(&pool, NEST_P).await.0.as_deref(), Some(NEST_Q));
    let parent_in_s1 = state
        .registry
        .with_engine(&space(), DEVICE_ID, |engine| engine.read_parent(NEST_P))
        .expect("s1")
        .expect("read");
    assert_eq!(parent_in_s1.as_deref(), Some(NEST_Q), "in S1's doc too");
}

/// The page its placement names is not in the doc: SQL must not hang the page
/// under a parent the doc does not show.
#[tokio::test]
async fn the_undo_of_a_nested_page_s_move_leaves_it_a_root_without_its_parent() {
    let (pool, _dir) = fresh_pool_with_registered_space().await;
    register_second_space(&pool).await;
    let state = crate::loro::shared::LoroState::new();
    q_holding_p_holding_c(&pool, &state).await;
    apply(&pool, &state, set_space_op(NEST_P, Some(SPACE2_ID))).await;
    apply(&pool, &state, set_space_op(NEST_P, Some(SPACE_ID))).await;
    state
        .registry
        .for_space(&space(), DEVICE_ID)
        .expect("s1")
        .engine_mut()
        .apply_purge_block(NEST_Q)
        .expect("the doc loses Q");

    let mut conn = pool.acquire().await.expect("conn");
    crate::apply::loro_apply::renest_pages_detached_by_space_move(
        &mut conn,
        &state,
        DEVICE_ID,
        &BlockId::from_trusted(NEST_P),
        &space(),
    )
    .await
    .expect("re-nest");
    drop(conn);

    assert_eq!(sql_row(&pool, NEST_P).await.0, None);
}

const TRASH_PAGE: &str = "01HZ0000000000000000KEPT5T";
const KEPT: &str = "01HZ0000000000000000KEPT5B";

/// S1's page with its child, as another device's move to S2 left them here:
/// the page purged from S1's doc and seeded into S2's, its rows in S2.
async fn page_another_device_moved(pool: &SqlitePool, state: &crate::loro::shared::LoroState) {
    state
        .registry
        .for_space(&space(), DEVICE_ID)
        .expect("s1")
        .engine_mut()
        .apply_purge_block(PAGE_ID)
        .expect("purge");
    let mut guard = state.registry.for_space(&space2(), DEVICE_ID).expect("s2");
    let engine = guard.engine_mut();
    engine
        .apply_create_block_at(PAGE_ID, "page", "page", None, usize::MAX)
        .expect("page");
    engine
        .apply_create_block_at(CHILD_ID, "content", "child", Some(PAGE_ID), usize::MAX)
        .expect("child");
    sqlx::query("UPDATE blocks SET space_id = ? WHERE id IN (?, ?)")
        .bind(SPACE2_ID)
        .bind(PAGE_ID)
        .bind(CHILD_ID)
        .execute(pool)
        .await
        .expect("the import's rows");
}

async fn page_with_child_in_s1() -> (SqlitePool, TempDir, crate::loro::shared::LoroState) {
    let (pool, dir) = fresh_pool_with_registered_space().await;
    register_second_space(&pool).await;
    let state = crate::loro::shared::LoroState::new();
    apply(&pool, &state, create_op(PAGE_ID, "page", None, "page")).await;
    apply(&pool, &state, set_space_op(PAGE_ID, Some(SPACE_ID))).await;
    apply(
        &pool,
        &state,
        create_op(CHILD_ID, "content", Some(PAGE_ID), "child"),
    )
    .await;
    (pool, dir, state)
}

fn holders(state: &crate::loro::shared::LoroState, id: &str) -> Vec<SpaceId> {
    state.registry.spaces_containing(id)
}

async fn carry_kept(
    pool: &SqlitePool,
    state: &crate::loro::shared::LoroState,
) -> crate::apply::loro_apply::KeptBlock {
    let mut conn = pool.acquire().await.expect("conn");
    crate::apply::loro_apply::carry_kept_block_to_its_page(
        &mut conn,
        (&state.registry, &state.revert),
        DEVICE_ID,
        &BlockId::from_trusted(KEPT),
        &space(),
    )
    .await
    .expect("carry")
}

/// The user trashed the page: its block sits under a deleted page, where the
/// op log put it, and is no text a purge left behind.
#[tokio::test]
async fn a_block_on_a_page_the_user_trashed_is_not_kept_text_7586() {
    let (pool, _dir, state) = page_with_child_in_s1().await;
    apply(
        &pool,
        &state,
        create_op(KEPT, "content", Some(PAGE_ID), "written here"),
    )
    .await;
    state
        .registry
        .for_space(&space(), DEVICE_ID)
        .expect("s1")
        .engine_mut()
        .apply_delete_block(PAGE_ID, "5")
        .expect("trash the page");

    assert_eq!(
        carry_kept(&pool, &state).await,
        crate::apply::loro_apply::KeptBlock::NotKept
    );
}

/// A block written here under a page another device moved waits under a
/// Trash page in the old doc; the carry puts it under the page in the new
/// one and removes the Trash page it emptied.
#[tokio::test]
async fn a_block_kept_from_a_purge_is_carried_to_the_doc_its_page_moved_to_7586() {
    use crate::apply::loro_apply::KeptBlock;

    let (pool, _dir, state) = page_with_child_in_s1().await;
    apply(
        &pool,
        &state,
        create_op(KEPT, "content", Some(PAGE_ID), "written here"),
    )
    .await;
    assert_eq!(
        carry_kept(&pool, &state).await,
        KeptBlock::NotKept,
        "a block under no Trash page stays where it is"
    );
    // What the import of the mover's purge left: the block under a deleted
    // page in the old doc, its rows deleted with that page.
    {
        let mut guard = state.registry.for_space(&space(), DEVICE_ID).expect("s1");
        let engine = guard.engine_mut();
        engine
            .apply_create_block_at(TRASH_PAGE, "page", "page", None, usize::MAX)
            .expect("trash page");
        engine
            .apply_move_block(KEPT, Some(TRASH_PAGE), 0)
            .expect("keep");
    }
    assert_eq!(
        carry_kept(&pool, &state).await,
        KeptBlock::NotKept,
        "a peer moved it to a live page: that is no purge's doing"
    );
    state
        .registry
        .for_space(&space(), DEVICE_ID)
        .expect("s1")
        .engine_mut()
        .apply_delete_block(TRASH_PAGE, "5")
        .expect("delete");
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, page_id, space_id, deleted_at) \
         VALUES (?1, 'page', 'page', ?1, ?2, 5)",
    )
    .bind(TRASH_PAGE)
    .bind(SPACE_ID)
    .execute(&pool)
    .await
    .expect("trash page row");
    sqlx::query("UPDATE blocks SET parent_id = ?, page_id = ?, deleted_at = 5 WHERE id = ?")
        .bind(TRASH_PAGE)
        .bind(TRASH_PAGE)
        .bind(KEPT)
        .execute(&pool)
        .await
        .expect("kept row");
    assert_eq!(
        carry_kept(&pool, &state).await,
        KeptBlock::Stays(TRASH_PAGE.to_owned()),
        "no other doc holds its page: the purge was for good"
    );
    page_another_device_moved(&pool, &state).await;
    assert_eq!(
        carry_kept(&pool, &state).await,
        KeptBlock::Carried(Some(TRASH_PAGE.to_owned())),
        "carried, and the Trash page it emptied is named"
    );

    assert_eq!(holders(&state, KEPT), vec![space2()]);
    assert_eq!(holders(&state, TRASH_PAGE), Vec::<SpaceId>::new());
    assert_eq!(
        sql_row(&pool, KEPT).await,
        (
            Some(PAGE_ID.to_owned()),
            Some(2),
            Some(SPACE2_ID.to_owned())
        ),
        "under its page, after the child, in the new space"
    );
    let live: (Option<i64>, i64) = sqlx::query_as(
        "SELECT (SELECT deleted_at FROM blocks WHERE id = ?), \
                (SELECT COUNT(*) FROM blocks WHERE id = ?)",
    )
    .bind(KEPT)
    .bind(TRASH_PAGE)
    .fetch_one(&pool)
    .await
    .expect("rows");
    assert_eq!(
        live,
        (None, 0),
        "live again, and the Trash page's row is gone"
    );
}

async fn carry_dragged(pool: &SqlitePool, state: &crate::loro::shared::LoroState) -> bool {
    let mut conn = pool.acquire().await.expect("conn");
    crate::apply::loro_apply::seed_block_under(
        &mut conn,
        (&state.registry, &state.revert),
        DEVICE_ID,
        &BlockId::from_trusted(KEPT),
        PAGE_ID,
    )
    .await
    .expect("carry")
}

/// A block this device dragged under a page another device moved is in no
/// doc once the purge lands; it is seeded under the page where the page is.
#[tokio::test]
async fn a_block_dragged_under_a_page_that_moved_is_seeded_where_the_page_is_7586() {
    let (pool, _dir, state) = page_with_child_in_s1().await;
    apply(&pool, &state, create_op(NEST_Q, "page", None, "q")).await;
    apply(&pool, &state, set_space_op(NEST_Q, Some(SPACE_ID))).await;
    apply(
        &pool,
        &state,
        create_op(KEPT, "content", Some(NEST_Q), "dragged here"),
    )
    .await;
    apply(
        &pool,
        &state,
        OpPayload::MoveBlock(MoveBlockPayload {
            block_id: BlockId::from_trusted(KEPT),
            new_parent_id: Some(BlockId::from_trusted(PAGE_ID)),
            new_position: 1,
            new_index: Some(0),
            prior: None,
        }),
    )
    .await;
    state
        .registry
        .for_space(&space(), DEVICE_ID)
        .expect("s1")
        .engine_mut()
        .apply_purge_block(PAGE_ID)
        .expect("the mover's purge took the page and the block under it");
    assert!(
        !carry_dragged(&pool, &state).await,
        "no doc holds the page: it was purged for good, and the block with it"
    );
    assert_eq!(holders(&state, KEPT), Vec::<SpaceId>::new());

    page_another_device_moved(&pool, &state).await;
    assert!(
        carry_dragged(&pool, &state).await,
        "the page is in S2's doc"
    );

    assert_eq!(holders(&state, KEPT), vec![space2()]);
    let row = sql_row(&pool, KEPT).await;
    assert_eq!(
        (row.0.as_deref(), row.2.as_deref()),
        (Some(PAGE_ID), Some(SPACE2_ID)),
        "under the page, in its space"
    );
    let parent = state
        .registry
        .with_engine(&space2(), DEVICE_ID, |engine| engine.read_parent(KEPT))
        .expect("s2")
        .expect("read");
    assert_eq!(parent.as_deref(), Some(PAGE_ID));
}

// --------------------------------------------------------------------------
// 10. A page's aliases are doc state like its properties and tags, so
//     the hydration that seeds a page into a space's doc seeds them too: an
//     alias written while the page had no space, and the aliases of a page
//     reassigned to another space, whose old doc is pruned with the page. A
//     doc without them tells a peer the page has none, and the page's next
//     alias edit would replace the peer's rows with that one alias.
// --------------------------------------------------------------------------

fn add_alias_op(page_id: &str, alias: &str) -> OpPayload {
    OpPayload::AddPageAlias(AddPageAliasPayload {
        page_id: BlockId::from_trusted(page_id),
        alias: alias.into(),
    })
}

/// The aliases `space`'s doc holds for `PAGE_ID`; `None` when it has no alias
/// map for it.
fn doc_aliases(state: &crate::loro::shared::LoroState, space: &SpaceId) -> Option<Vec<String>> {
    let mut guard = state
        .registry
        .for_space(space, DEVICE_ID)
        .expect("for_space");
    guard
        .engine_mut()
        .read_page_aliases(PAGE_ID)
        .expect("read_page_aliases")
}

#[tokio::test]
async fn hydration_seeds_the_pages_aliases_into_each_space_it_enters_5387() {
    let (pool, _dir) = fresh_pool_with_registered_space().await;
    register_second_space(&pool).await;
    let state = crate::loro::shared::LoroState::new();
    create_no_space_subtree(&pool, &state).await;

    // The page has no space yet, so this alias is projected to SQL alone.
    apply(&pool, &state, add_alias_op(PAGE_ID, "plans")).await;
    apply(&pool, &state, set_space_op(PAGE_ID, Some(SPACE_ID))).await;
    assert_eq!(
        doc_aliases(&state, &space()),
        Some(vec!["plans".to_owned()]),
        "the first assignment seeds the alias written before it"
    );

    // An alias written through S1's doc, then the page moves to S2.
    apply(&pool, &state, add_alias_op(PAGE_ID, "Roadmap")).await;
    apply(&pool, &state, set_space_op(PAGE_ID, Some(SPACE2_ID))).await;
    assert_eq!(
        doc_aliases(&state, &space()),
        None,
        "S1's doc is pruned of the page, aliases included"
    );
    assert_eq!(
        doc_aliases(&state, &space2()),
        Some(vec!["plans".to_owned(), "Roadmap".to_owned()]),
        "S2's doc is seeded with every alias the page holds"
    );

    let remove = OpPayload::RemovePageAlias(agaric_store::op::RemovePageAliasPayload {
        page_id: BlockId::from_trusted(PAGE_ID),
        alias: "plans".into(),
    });
    apply(&pool, &state, remove).await;
    assert_eq!(
        doc_aliases(&state, &space2()),
        Some(vec!["Roadmap".to_owned()]),
        "a removed alias leaves the doc, or the next peer brings it back"
    );
}

// --------------------------------------------------------------------------
// 11. The repair of a block an engine lost seeds it by the rank SQL
//     shows. Hydration at space assignment stamps each block with the rank SQL
//     gave it then, and a later move leaves that stamp stale.
// --------------------------------------------------------------------------

const RANKED: [&str; 5] = [
    "01HZ00000000000000005670R1",
    "01HZ00000000000000005670R2",
    "01HZ00000000000000005670R3",
    "01HZ00000000000000005670R4",
    "01HZ00000000000000005670R5",
];

/// `parent`'s children as SQL shows them: by `(position, id)`.
async fn sql_children(pool: &SqlitePool, parent: &str) -> Vec<String> {
    sqlx::query_scalar("SELECT id FROM blocks WHERE parent_id = ? ORDER BY position, id")
        .bind(parent)
        .fetch_all(pool)
        .await
        .expect("sql children")
}

/// Five children are hydrated at assignment, so each carries its seed-time
/// rank as a legacy sort key; a move then puts R5 first and leaves every key
/// stale. The engine loses R3, and the repair must put it back after R2, where
/// SQL shows it. Ranked by the stale keys it lands ahead of R2, and the
/// position pass writes that to SQL.
#[tokio::test]
async fn a_lost_block_returns_to_its_sql_place_among_reordered_siblings_5670() {
    use crate::repair::engine_missing_blocks::hydrate_engine_missing_blocks;

    let (pool, _dir) = fresh_pool_with_registered_space().await;
    let state = crate::loro::shared::LoroState::new();
    apply(&pool, &state, create_op(PAGE_ID, "page", None, "page")).await;
    for (rank, id) in (1_i64..).zip(RANKED) {
        apply(&pool, &state, create_op(id, "content", Some(PAGE_ID), id)).await;
        stamp(&pool, id, PAGE_ID, rank).await;
    }
    apply(&pool, &state, set_space_op(PAGE_ID, Some(SPACE_ID))).await;
    apply(
        &pool,
        &state,
        OpPayload::MoveBlock(MoveBlockPayload {
            block_id: BlockId::from_trusted(RANKED[4]),
            new_parent_id: Some(BlockId::from_trusted(PAGE_ID)),
            new_position: 1,
            new_index: Some(0),
            prior: None,
        }),
    )
    .await;
    let shown = sql_children(&pool, PAGE_ID).await;
    assert_eq!(
        shown,
        [RANKED[4], RANKED[0], RANKED[1], RANKED[2], RANKED[3]],
        "precondition: the move put R5 first"
    );
    {
        let mut guard = state.registry.for_space(&space(), DEVICE_ID).expect("s1");
        guard
            .engine_mut()
            .apply_purge_block(RANKED[2])
            .expect("the engine loses R3");
    }

    let mut tx = pool.begin().await.expect("begin");
    let missing = hydrate_engine_missing_blocks(&mut tx, &state, DEVICE_ID)
        .await
        .expect("repair");
    tx.commit().await.expect("commit");

    assert_eq!(missing, 1, "R3 was the one missing block");
    assert_eq!(
        sql_children(&pool, PAGE_ID).await,
        shown,
        "SQL shows the order it showed before the repair"
    );
    let mut guard = state.registry.for_space(&space(), DEVICE_ID).expect("s1");
    assert_eq!(
        guard
            .engine_mut()
            .children_ordered_block_ids(Some(PAGE_ID))
            .expect("children"),
        shown,
        "the engine holds that order"
    );
}

/// The repair of one lost block of a page is no licence for its neighbours: a
/// sibling a sync import deferred stays out of the doc, and siblings SQL ranks
/// apart from the doc end in the doc's order.
#[tokio::test]
async fn a_repair_seeds_only_the_lost_block_and_ranks_its_siblings_as_the_doc_does() {
    use crate::repair::engine_missing_blocks::hydrate_engine_missing_blocks;

    let (pool, _dir) = fresh_pool_with_registered_space().await;
    let state = crate::loro::shared::LoroState::new();
    apply(&pool, &state, create_op(PAGE_ID, "page", None, "page")).await;
    for (rank, id) in (1_i64..).zip(RANKED) {
        apply(&pool, &state, create_op(id, "content", Some(PAGE_ID), id)).await;
        stamp(&pool, id, PAGE_ID, rank).await;
    }
    apply(&pool, &state, set_space_op(PAGE_ID, Some(SPACE_ID))).await;
    for lost in [RANKED[3], RANKED[4]] {
        state
            .registry
            .for_space(&space(), DEVICE_ID)
            .expect("s1")
            .engine_mut()
            .apply_purge_block(lost)
            .expect("the engine loses it");
    }
    sqlx::query("INSERT INTO sync_deferred_purges (block_id) VALUES (?)")
        .bind(RANKED[4])
        .execute(&pool)
        .await
        .expect("an import defers R5");
    sqlx::query("UPDATE blocks SET position = 3 - position WHERE id IN (?, ?)")
        .bind(RANKED[0])
        .bind(RANKED[1])
        .execute(&pool)
        .await
        .expect("SQL swaps R1 and R2");

    let mut tx = pool.begin().await.expect("begin");
    let missing = hydrate_engine_missing_blocks(&mut tx, &state, DEVICE_ID)
        .await
        .expect("repair");
    tx.commit().await.expect("commit");

    assert_eq!(missing, 1, "R4");
    let in_doc = state
        .registry
        .for_space(&space(), DEVICE_ID)
        .expect("s1")
        .engine_mut()
        .children_ordered_block_ids(Some(PAGE_ID))
        .expect("children");
    assert_eq!(in_doc, RANKED[..4], "R4 is back and R5 is not");
    assert_eq!(
        sql_children(&pool, PAGE_ID).await[..4],
        RANKED[..4],
        "SQL shows the doc's order"
    );
}

/// A page and its child that a sync import took out of the doc: both wait in
/// `sync_deferred_purges`, in SQL and in no engine.
async fn page_awaiting_its_purge() -> (SqlitePool, TempDir, crate::loro::shared::LoroState) {
    let (pool, dir) = fresh_pool_with_registered_space().await;
    let state = crate::loro::shared::LoroState::new();
    apply(&pool, &state, create_op(PAGE_ID, "page", None, "page")).await;
    apply(
        &pool,
        &state,
        create_op(CHILD_ID, "content", Some(PAGE_ID), "child"),
    )
    .await;
    apply(&pool, &state, set_space_op(PAGE_ID, Some(SPACE_ID))).await;
    state
        .registry
        .for_space(&space(), DEVICE_ID)
        .expect("s1")
        .engine_mut()
        .apply_purge_block(PAGE_ID)
        .expect("an import takes the page out of the doc");
    for id in [PAGE_ID, CHILD_ID] {
        sqlx::query("INSERT INTO sync_deferred_purges (block_id) VALUES (?)")
            .bind(id)
            .execute(&pool)
            .await
            .expect("Pass D defers it");
    }
    (pool, dir, state)
}

/// The deferred blocks the sweep is to keep as edited.
async fn edited_awaiting_purge(pool: &SqlitePool) -> Vec<String> {
    sqlx::query_scalar(
        "SELECT block_id FROM sync_deferred_purges WHERE edited = 1 ORDER BY block_id",
    )
    .fetch_all(pool)
    .await
    .expect("read the deferred purges")
}

fn edit_op(block_id: &str, to_text: &str) -> OpPayload {
    OpPayload::EditBlock(EditBlockPayload {
        block_id: BlockId::from_trusted(block_id),
        to_text: to_text.into(),
        prev_edit: None,
        prior_text: None,
    })
}

/// A `SetProperty` of a text `value`, or of a date for the two date keys.
fn set_property_op(block_id: &str, key: &str, value: &str) -> OpPayload {
    let is_date = matches!(key, "due_date" | "scheduled_date");
    OpPayload::SetProperty(SetPropertyPayload {
        block_id: BlockId::from_trusted(block_id),
        key: key.into(),
        value_text: (!is_date).then(|| value.into()),
        value_num: None,
        value_date: is_date.then(|| value.into()),
        value_ref: None,
        value_bool: None,
        prior: None,
        value_list: None,
    })
}

fn tag_op(block_id: &str) -> OpPayload {
    OpPayload::AddTag(AddTagPayload {
        block_id: BlockId::from_trusted(block_id),
        tag_id: BlockId::from_trusted(TAG_ID),
    })
}

fn attachment_op(block_id: &str) -> OpPayload {
    OpPayload::AddAttachment(AddAttachmentPayload {
        attachment_id: AttachmentId::from_trusted("01HZ00000000000000000000F1"),
        block_id: BlockId::from_trusted(block_id),
        mime_type: "image/png".into(),
        filename: "added.png".into(),
        size_bytes: 5,
        fs_path: "attachments/added.png".into(),
        content_hash: None,
    })
}

/// A local edit of a block whose purge waits for the sweep finds no engine
/// node and reaches SQL alone. Each kind that does marks the block, so the
/// sweep keeps it: its text, a property, its task state, a date. So do a tag
/// and an attachment.
#[tokio::test]
async fn a_local_edit_of_a_block_awaiting_its_purge_marks_it_for_the_sweep() {
    for (block, op) in [
        (CHILD_ID, edit_op(CHILD_ID, "child, edited here")),
        (PAGE_ID, edit_op(PAGE_ID, "page, renamed here")),
        (CHILD_ID, set_property_op(CHILD_ID, "note", "hi")),
        (CHILD_ID, set_property_op(CHILD_ID, "todo_state", "TODO")),
        (
            CHILD_ID,
            set_property_op(CHILD_ID, "due_date", "2026-05-01"),
        ),
        (
            CHILD_ID,
            set_property_op(CHILD_ID, "scheduled_date", "2026-05-01"),
        ),
        (CHILD_ID, set_property_op(CHILD_ID, "priority", "A")),
        (CHILD_ID, tag_op(CHILD_ID)),
        (CHILD_ID, attachment_op(CHILD_ID)),
    ] {
        let (pool, _dir, state) = page_awaiting_its_purge().await;
        if matches!(op, OpPayload::AddTag(_)) {
            apply(&pool, &state, create_op(TAG_ID, "tag", None, "urgent")).await;
        }
        assert_eq!(edited_awaiting_purge(&pool).await, Vec::<String>::new());

        apply(&pool, &state, op.clone()).await;

        assert_eq!(edited_awaiting_purge(&pool).await, [block], "{op:?}");
    }
}

/// The mark is the edit's: an edit that rolls back leaves none.
#[tokio::test]
async fn an_edit_that_rolls_back_leaves_the_block_unmarked() {
    let (pool, _dir, state) = page_awaiting_its_purge().await;
    let record =
        agaric_store::op_log::append_local_op(&pool, DEVICE_ID, edit_op(CHILD_ID, "edited"))
            .await
            .expect("append op");

    let mut tx = pool.begin().await.expect("begin");
    super::apply_op_tx(&mut tx, &record, None, &state)
        .await
        .expect("apply_op_tx");
    let marked_in_tx: i64 = sqlx::query_scalar("SELECT SUM(edited) FROM sync_deferred_purges")
        .fetch_one(&mut *tx)
        .await
        .expect("read inside the transaction");
    tx.rollback().await.expect("rollback");

    assert_eq!(marked_in_tx, 1, "the mark is written with the edit");
    assert_eq!(edited_awaiting_purge(&pool).await, Vec::<String>::new());
}

/// A replayed edit first ran before the purge arrived, when the purging
/// device may have seen it: it marks nothing.
#[tokio::test]
async fn a_replayed_edit_of_a_block_awaiting_its_purge_does_not_mark_it() {
    for op in [
        edit_op(CHILD_ID, "edited before the purge"),
        set_property_op(CHILD_ID, "note", "hi"),
        tag_op(CHILD_ID),
        attachment_op(CHILD_ID),
    ] {
        let (pool, _dir, state) = page_awaiting_its_purge().await;
        if matches!(op, OpPayload::AddTag(_)) {
            apply(&pool, &state, create_op(TAG_ID, "tag", None, "urgent")).await;
        }
        let record = agaric_store::op_log::append_local_op(&pool, DEVICE_ID, op)
            .await
            .expect("append op");

        let mut tx = pool.begin().await.expect("begin");
        crate::apply::kernel::apply_op_tx_with_mode(
            &mut tx,
            &record,
            None,
            &state,
            crate::apply::kernel::ApplyMode::ReplayRouted,
        )
        .await
        .expect("replay the op");
        tx.commit().await.expect("commit");

        assert_eq!(edited_awaiting_purge(&pool).await, Vec::<String>::new());
    }
}

/// A block a sync import took out of its doc waits in
/// `sync_deferred_purges` for the pull's sweep. Boot replays the sync inbox
/// before the repair runs, so the repair can meet one, and must not seed it
/// back into the doc it left.
#[tokio::test]
async fn the_repair_leaves_a_block_a_sync_import_deferred_5712() {
    use crate::repair::engine_missing_blocks::hydrate_engine_missing_blocks;

    let (pool, _dir, state) = page_awaiting_its_purge().await;

    let mut tx = pool.begin().await.expect("begin");
    let missing = hydrate_engine_missing_blocks(&mut tx, &state, DEVICE_ID)
        .await
        .expect("repair");
    tx.commit().await.expect("commit");

    assert_eq!(missing, 0, "a deferred block is not a missing one");
    assert!(
        !state
            .registry
            .for_space(&space(), DEVICE_ID)
            .expect("s1")
            .engine_mut()
            .contains_block(PAGE_ID),
        "the page stays out of the doc it left"
    );
}

// --------------------------------------------------------------------------
// 12. A block's attachments are doc state too, so each space a page
//     enters gets its blocks' attachment rows. Moving back into a space the
//     page left resurfaces the block's old map there; an attachment deleted
//     while the page was away must come back deleted, not live.
// --------------------------------------------------------------------------

fn add_attachment_op(attachment_id: &str) -> OpPayload {
    OpPayload::AddAttachment(agaric_store::op::AddAttachmentPayload {
        attachment_id: BlockId::from_trusted(attachment_id),
        block_id: BlockId::from_trusted(CHILD_ID),
        mime_type: "image/png".into(),
        filename: format!("{attachment_id}.png"),
        size_bytes: 4,
        fs_path: format!("attachments/{attachment_id}"),
        content_hash: None,
    })
}

/// `(attachment_id, deleted)` of every entry `space`'s doc holds for
/// `CHILD_ID`; `None` when it has no map for it.
fn doc_attachments(
    state: &crate::loro::shared::LoroState,
    space: &SpaceId,
) -> Option<Vec<(String, bool)>> {
    let mut guard = state
        .registry
        .for_space(space, DEVICE_ID)
        .expect("for_space");
    guard
        .engine_mut()
        .read_attachments(CHILD_ID)
        .expect("read_attachments")
        .map(|entries| {
            entries
                .into_iter()
                .map(|e| (e.attachment_id, e.deleted_at.is_some()))
                .collect()
        })
}

#[tokio::test]
async fn a_page_moved_away_and_back_brings_no_deleted_attachment_back_5608() {
    const KEEP: &str = "01HZ0000000000000000005608";
    const GONE: &str = "01HZ0000000000000000005609";
    let (pool, _dir) = fresh_pool_with_registered_space().await;
    register_second_space(&pool).await;
    let state = crate::loro::shared::LoroState::new();
    create_no_space_subtree(&pool, &state).await;
    apply(&pool, &state, set_space_op(PAGE_ID, Some(SPACE_ID))).await;
    apply(&pool, &state, add_attachment_op(KEEP)).await;
    apply(&pool, &state, add_attachment_op(GONE)).await;

    apply(&pool, &state, set_space_op(PAGE_ID, Some(SPACE2_ID))).await;
    assert_eq!(
        doc_attachments(&state, &space2()),
        Some(vec![(KEEP.to_owned(), false), (GONE.to_owned(), false)]),
        "S2's doc is seeded with the block's attachments"
    );
    let delete = OpPayload::DeleteAttachment(agaric_store::op::DeleteAttachmentPayload {
        attachment_id: BlockId::from_trusted(GONE),
        fs_path: format!("attachments/{GONE}"),
        filename: format!("{GONE}.png"),
    });
    apply(&pool, &state, delete).await;

    apply(&pool, &state, set_space_op(PAGE_ID, Some(SPACE_ID))).await;
    assert_eq!(
        doc_attachments(&state, &space()),
        Some(vec![(KEEP.to_owned(), false), (GONE.to_owned(), true)]),
        "back in S1, the attachment deleted in S2 is a tombstone, not live"
    );
}

/// Neither op names its block, so each finds its doc through the attachment.
#[tokio::test]
async fn a_renamed_and_a_deleted_attachment_reach_the_doc() {
    const RENAMED: &str = "01HZ0000000000000000005608";
    const GONE: &str = "01HZ0000000000000000005609";
    let (pool, _dir) = fresh_pool_with_registered_space().await;
    let state = crate::loro::shared::LoroState::new();
    create_no_space_subtree(&pool, &state).await;
    apply(&pool, &state, set_space_op(PAGE_ID, Some(SPACE_ID))).await;
    apply(&pool, &state, add_attachment_op(RENAMED)).await;
    apply(&pool, &state, add_attachment_op(GONE)).await;

    let rename = OpPayload::RenameAttachment(agaric_store::op::RenameAttachmentPayload {
        attachment_id: BlockId::from_trusted(RENAMED),
        old_filename: format!("{RENAMED}.png"),
        new_filename: "plan.png".into(),
    });
    apply(&pool, &state, rename).await;
    let delete = OpPayload::DeleteAttachment(agaric_store::op::DeleteAttachmentPayload {
        attachment_id: BlockId::from_trusted(GONE),
        fs_path: format!("attachments/{GONE}"),
        filename: format!("{GONE}.png"),
    });
    apply(&pool, &state, delete).await;

    let entries: Vec<(String, bool)> = state
        .registry
        .with_engine(&space(), DEVICE_ID, |engine| {
            engine.read_attachments(CHILD_ID)
        })
        .expect("s1")
        .expect("read")
        .expect("the block has attachments")
        .into_iter()
        .map(|entry| (entry.fields.filename, entry.deleted_at.is_some()))
        .collect();
    assert_eq!(
        entries,
        [
            ("plan.png".to_owned(), false),
            (format!("{GONE}.png"), true)
        ]
    );
}

// --------------------------------------------------------------------------
// A page entering a space reprojects only the root ranks it moved.
// --------------------------------------------------------------------------

fn root_page_id(i: i64) -> String {
    format!("01HZ000000000000000000R{i:03}")
}

/// Create root page `i` with the legacy `position` its SQL row is born with,
/// then assign it to the space: the two ops `create_page_in_space` appends.
async fn add_root_page(
    pool: &SqlitePool,
    state: &crate::loro::shared::LoroState,
    i: i64,
    position: i64,
) {
    let id = root_page_id(i);
    let create = OpPayload::CreateBlock(CreateBlockPayload {
        block_id: BlockId::from_trusted(&id),
        block_type: "page".into(),
        parent_id: None,
        position: Some(position),
        index: None,
        content: format!("page {i}"),
    });
    apply(pool, state, create).await;
    apply(pool, state, set_space_op(&id, Some(SPACE_ID))).await;
}

/// The space's root blocks with their SQL rank, in SQL sibling order.
async fn root_ranks(pool: &SqlitePool) -> Vec<(String, i64)> {
    sqlx::query_as(
        "SELECT id, position FROM blocks WHERE space_id = ? AND parent_id IS NULL \
         ORDER BY position, id",
    )
    .bind(SPACE_ID)
    .fetch_all(pool)
    .await
    .expect("root ranks")
}

fn ranked(pages: &[i64]) -> Vec<(String, i64)> {
    pages
        .iter()
        .zip(1..)
        .map(|(page, rank)| (root_page_id(*page), rank))
        .collect()
}

#[tokio::test]
async fn a_page_appended_to_a_space_sends_one_root_rank_6527() {
    let (pool, _dir) = fresh_pool_with_registered_space().await;
    let state = crate::loro::shared::LoroState::new();
    for i in 1..=5 {
        add_root_page(&pool, &state, i, i).await;
    }

    crate::loro::projection::reproject_call_spy::reset();
    add_root_page(&pool, &state, 6, 6).await;

    assert_eq!(
        crate::loro::projection::reproject_call_spy::ids(),
        1,
        "an append sends the new page's rank alone, not its five siblings'"
    );
    assert_eq!(root_ranks(&pool).await, ranked(&[1, 2, 3, 4, 5, 6]));
}

#[tokio::test]
async fn a_page_appended_to_a_space_reads_the_root_before_it_and_itself_6527() {
    let (pool, _dir) = fresh_pool_with_registered_space().await;
    let state = crate::loro::shared::LoroState::new();
    for i in 1..=5 {
        add_root_page(&pool, &state, i, i).await;
    }

    crate::loro::engine::sibling_read_spy::reset();
    add_root_page(&pool, &state, 6, 6).await;

    assert_eq!(
        crate::loro::engine::sibling_read_spy::count(),
        2,
        "the engine reads the last root and the new page, not all six"
    );
}

#[tokio::test]
async fn a_page_entering_a_space_lands_after_its_roots_whatever_its_stamp_6527() {
    let (pool, _dir) = fresh_pool_with_registered_space().await;
    let state = crate::loro::shared::LoroState::new();
    add_root_page(&pool, &state, 1, 10).await;
    add_root_page(&pool, &state, 2, 20).await;
    add_root_page(&pool, &state, 3, 30).await;

    crate::loro::projection::reproject_call_spy::reset();
    // A stamp that sorts between pages 1 and 2: a rank it held elsewhere.
    add_root_page(&pool, &state, 4, 15).await;

    assert_eq!(crate::loro::projection::reproject_call_spy::ids(), 1);
    assert_eq!(root_ranks(&pool).await, ranked(&[1, 2, 3, 4]));
}

#[tokio::test]
async fn an_append_after_a_gap_writes_the_whole_group_6527() {
    let (pool, _dir) = fresh_pool_with_registered_space().await;
    let state = crate::loro::shared::LoroState::new();
    for i in 2..=4 {
        add_root_page(&pool, &state, i, i).await;
    }
    // The gap a purge left before purges ranked the siblings they leave.
    sqlx::query(
        "UPDATE blocks SET position = position + 1 WHERE space_id = ? AND parent_id IS NULL",
    )
    .bind(SPACE_ID)
    .execute(&pool)
    .await
    .expect("open a gap");
    let gapped: Vec<(String, i64)> = [2, 3, 4].map(|i| (root_page_id(i), i)).into();
    assert_eq!(root_ranks(&pool).await, gapped);

    crate::loro::projection::reproject_call_spy::reset();
    add_root_page(&pool, &state, 5, 5).await;

    assert_eq!(
        crate::loro::projection::reproject_call_spy::ids(),
        4,
        "the sibling before the new page is off its rank, so every rank is sent"
    );
    assert_eq!(root_ranks(&pool).await, ranked(&[2, 3, 4, 5]));
}
