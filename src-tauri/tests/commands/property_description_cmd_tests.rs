//! A property definition's description: the user's note on what the key is
//! for, set by `set_property_def_description` and kept by every other
//! definition write.

use super::prelude::*;
use agaric_core::error::ValidationCode;
use agaric_engine::loro::doc_key::doc_of;
use agaric_store::op::PropertyDefState;

/// [`TEST_SPACE_ID`] as a registered space with a doc of its own.
async fn space(pool: &SqlitePool) {
    ensure_test_space(pool).await;
    mark_block_as_space(pool, TEST_SPACE_ID).await;
}

async fn declare(pool: &SqlitePool, mat: &Materializer, key: &str, def: PropertyDefState) {
    create_property_def_state_inner(pool, DEV, mat, TEST_SPACE_ID, key.into(), def)
        .await
        .unwrap();
}

fn text_def(description: Option<&str>) -> PropertyDefState {
    PropertyDefState {
        value_type: "text".into(),
        options: None,
        multiple: false,
        description: description.map(str::to_owned),
    }
}

async fn describe(
    pool: &SqlitePool,
    mat: &Materializer,
    key: &str,
    description: Option<&str>,
) -> Result<WithOps<PropertyDefinition>, AppError> {
    capture_op_refs(set_property_def_description_inner(
        pool,
        DEV,
        mat,
        TEST_SPACE_ID,
        key.into(),
        description.map(str::to_owned),
    ))
    .await
}

/// The description `list_property_defs` answers for `key`.
async fn listed(pool: &SqlitePool, key: &str) -> Option<String> {
    list_property_defs_inner(pool, TEST_SPACE_ID, None, None)
        .await
        .unwrap()
        .items
        .into_iter()
        .find(|def| def.key == key)
        .expect("the key is declared")
        .description
}

/// The description [`TEST_SPACE_ID`]'s doc holds for `key`.
fn in_doc(mat: &Materializer, key: &str) -> Option<String> {
    mat.loro_state()
        .registry
        .for_doc(&doc_of(&SpaceId::from_trusted(TEST_SPACE_ID)), DEV)
        .unwrap()
        .engine_mut()
        .read_property_def(TEST_SPACE_ID, key)
        .unwrap()
        .expect("the doc declares the key")
        .description
}

async fn op_count(pool: &SqlitePool) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM op_log")
        .fetch_one(pool)
        .await
        .unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_description_is_one_op_trimmed_in_sql_and_the_doc_and_undo_restores_it() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    space(&pool).await;
    declare(&pool, &mat, "effort", text_def(None)).await;
    let before = op_count(&pool).await;

    let set = describe(&pool, &mat, "effort", Some("  Hours it takes\n"))
        .await
        .unwrap();
    assert_eq!(set.inner.description.as_deref(), Some("Hours it takes"));
    assert_eq!(set.op_refs.len(), 1, "one set_property_def");
    assert_eq!(op_count(&pool).await, before + 1);
    assert_eq!(
        listed(&pool, "effort").await.as_deref(),
        Some("Hours it takes")
    );
    assert_eq!(in_doc(&mat, "effort").as_deref(), Some("Hours it takes"));

    let again = describe(&pool, &mat, "effort", Some("Hours it takes"))
        .await
        .unwrap();
    assert!(
        again.op_refs.is_empty(),
        "the description it has appends nothing"
    );
    assert_eq!(op_count(&pool).await, before + 1);

    let undone = undo_ops_inner(&pool, DEV, &mat, set.op_refs).await.unwrap();
    assert_eq!(listed(&pool, "effort").await, None, "undo takes it off");
    assert_eq!(in_doc(&mat, "effort"), None);
    let undo = &undone[0].new_op_ref;
    redo_page_op_inner(&pool, DEV, &mat, undo.device_id.clone(), undo.seq)
        .await
        .unwrap();
    assert_eq!(
        listed(&pool, "effort").await.as_deref(),
        Some("Hours it takes")
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_blank_description_clears_it() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    space(&pool).await;
    declare(&pool, &mat, "effort", text_def(Some("Hours"))).await;

    let cleared = describe(&pool, &mat, "effort", Some("  ")).await.unwrap();
    assert_eq!(cleared.inner.description, None);
    assert_eq!(listed(&pool, "effort").await, None);
    assert_eq!(in_doc(&mat, "effort"), None);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_built_in_or_undeclared_key_takes_no_description() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    space(&pool).await;
    let before = op_count(&pool).await;

    let builtin = describe(&pool, &mat, "due_date", Some("When it is due")).await;
    assert_eq!(
        builtin.err().and_then(|e| e.validation_code()),
        Some(ValidationCode::BuiltinPropertyLocked)
    );
    let undeclared = describe(&pool, &mat, "nowhere", Some("x")).await;
    assert!(
        matches!(undeclared, Err(AppError::NotFound(_))),
        "{undeclared:?}"
    );
    assert_eq!(op_count(&pool).await, before);
}

/// Every other definition write keeps the description: a create carries it, an
/// options edit, a rename and a type change keep it, and a merge keeps the
/// target's.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn every_definition_write_keeps_the_description() {
    let (pool, _dir) = test_pool().await;
    let mat = Materializer::new(pool.clone());
    space(&pool).await;
    let stage = PropertyDefState {
        value_type: "select".into(),
        options: Some(r#"["draft"]"#.into()),
        multiple: false,
        description: Some(" Where the piece is ".into()),
    };
    declare(&pool, &mat, "stage", stage).await;
    assert_eq!(
        listed(&pool, "stage").await.as_deref(),
        Some("Where the piece is")
    );

    update_property_def_options_inner(
        &pool,
        DEV,
        &mat,
        TEST_SPACE_ID,
        "stage".into(),
        r#"["draft","done"]"#.into(),
    )
    .await
    .unwrap();
    assert_eq!(
        listed(&pool, "stage").await.as_deref(),
        Some("Where the piece is")
    );

    rename_property_key_inner(
        &pool,
        DEV,
        &mat,
        TEST_SPACE_ID,
        "stage".into(),
        "phase".into(),
    )
    .await
    .unwrap();
    assert_eq!(
        listed(&pool, "phase").await.as_deref(),
        Some("Where the piece is")
    );
    assert_eq!(in_doc(&mat, "phase").as_deref(), Some("Where the piece is"));

    let target = PropertyTypeTarget {
        key: "phase".into(),
        value_type: "text".into(),
        options: None,
        multiple: None,
        separator: None,
    };
    let counts = preview_property_type_change_inner(&pool, TEST_SPACE_ID, target.clone())
        .await
        .unwrap();
    change_property_type_inner(&pool, DEV, &mat, TEST_SPACE_ID, target, counts)
        .await
        .unwrap();
    assert_eq!(
        listed(&pool, "phase").await.as_deref(),
        Some("Where the piece is")
    );

    declare(&pool, &mat, "step", text_def(Some("The step"))).await;
    let counts = preview_property_merge_inner(&pool, TEST_SPACE_ID, "phase".into(), "step".into())
        .await
        .unwrap();
    let merged = merge_property_key_inner(
        &pool,
        DEV,
        &mat,
        TEST_SPACE_ID,
        "phase".into(),
        "step".into(),
        counts,
    )
    .await
    .unwrap();
    assert_eq!(merged.description.as_deref(), Some("The step"));
    assert_eq!(in_doc(&mat, "step").as_deref(), Some("The step"));
}
