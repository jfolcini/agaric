use super::*;
use crate::db::init_pool;
use sqlx::SqlitePool;
use tempfile::TempDir;

async fn test_pool() -> (SqlitePool, TempDir) {
    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("test.db");
    let pool = init_pool(&db_path).await.unwrap();
    (pool, dir)
}

/// [`persisted_engine_snapshot_count`] counts only `loro_doc_state`
/// rows that carry an actual snapshot blob. An absent table, an empty table,
/// and an empty-blob row all read as "nothing to reproject".
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn persisted_engine_snapshot_count_counts_only_real_snapshots_2504() {
    let (pool, _dir) = test_pool().await;

    // Empty (but migrated) table ⇒ 0.
    let mut conn = pool.acquire().await.unwrap();
    assert_eq!(
        persisted_engine_snapshot_count(&mut conn).await.unwrap(),
        0,
        "no engine snapshots ⇒ 0"
    );
    drop(conn);

    // A real snapshot row ⇒ counted; an empty-blob row ⇒ ignored.
    sqlx::query(
        "INSERT INTO loro_doc_state (space_id, snapshot, updated_at, op_count) \
             VALUES ('space-real', ?, 0, 1)",
    )
    .bind(vec![1_u8, 2, 3, 4])
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO loro_doc_state (space_id, snapshot, updated_at, op_count) \
             VALUES ('space-empty', X'', 0, 0)",
    )
    .execute(&pool)
    .await
    .unwrap();

    let mut conn = pool.acquire().await.unwrap();
    assert_eq!(
        persisted_engine_snapshot_count(&mut conn).await.unwrap(),
        1,
        "only the non-empty snapshot row counts as recoverable engine state"
    );

    // A vault from before the engine has no such table ⇒ 0, not an error.
    sqlx::query("DROP TABLE loro_doc_state")
        .execute(&mut *conn)
        .await
        .unwrap();
    assert_eq!(persisted_engine_snapshot_count(&mut conn).await.unwrap(), 0);
}

/// The reprojection restores content authored on another device, which only
/// the engine snapshot holds, and makes it visible to page reads and search.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recover_reprojects_remote_content_from_engine_2504() {
    // Canonical uppercase ULID-shaped ids so `BlockId::from_trusted`'s
    // `to_ascii_uppercase()` normalization round-trips them unchanged
    // (production ids are already uppercase Crockford base32).
    const REMOTE_PAGE: &str = "01HZ0000000000000000000P01";
    const REMOTE_B: &str = "01HZ0000000000000000000B01";
    const TAG_X: &str = "01HZ0000000000000000000T0X";

    let (pool, _dir) = test_pool().await;

    // Device A authors a "remote" page + a content child under it (+ a
    // property and a tag) into a real per-space Loro engine, and B persists
    // A's snapshot in `loro_doc_state`. The content child lives UNDER the
    // page so its `page_id` is derivable (a parentless block would resolve
    // to NULL and could not exercise the derived-cache rebuild).
    let snapshot = {
        let mut engine = agaric_engine::loro::engine::LoroEngine::with_peer_id("device-A").unwrap();
        engine
            .apply_create_block(REMOTE_PAGE, "page", "Remote Page", None, 0)
            .unwrap();
        engine
            .apply_create_block(REMOTE_B, "content", "authored on A", Some(REMOTE_PAGE), 0)
            .unwrap();
        engine
            .apply_set_property(REMOTE_B, "flavour", Some("vanilla"))
            .unwrap();
        // A tag edge needs the tag block to exist as a `blocks` row (FK), so
        // create it too; Pass A upserts every live block before Pass B.
        engine
            .apply_create_block(TAG_X, "tag", "important", None, 1)
            .unwrap();
        engine.apply_add_tag(REMOTE_B, TAG_X).unwrap();
        engine.export_snapshot().unwrap()
    };
    sqlx::query(
        "INSERT INTO loro_doc_state (space_id, snapshot, updated_at, op_count) \
             VALUES ('space-1', ?, 0, 3)",
    )
    .bind(snapshot)
    .execute(&pool)
    .await
    .unwrap();

    // The engine-first reprojection restores remote content.
    let fired = reproject_blocks_from_engine(&pool).await.unwrap();
    assert!(
        fired,
        "engine reprojection must fire when a snapshot is present"
    );

    let remote_content: String = sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
        .bind(REMOTE_B)
        .fetch_one(&pool)
        .await
        .expect("remote-authored block must be restored from the engine");
    assert_eq!(remote_content, "authored on A");

    let remote_prop: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM block_properties WHERE block_id = ? AND key = 'flavour'",
    )
    .bind(REMOTE_B)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(remote_prop, 1, "remote-authored property must be restored");

    let remote_tag: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM block_tags WHERE block_id = ? AND tag_id = ?")
            .bind(REMOTE_B)
            .bind(TAG_X)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(remote_tag, 1, "remote-authored tag edge must be restored");

    // The reprojected remote content must be VISIBLE, not just present:
    // the engine reproject rebuilds the visibility-critical derived caches
    // (page_id / FTS) inline, since the live inbound-sync materializer
    // fan-out is unreachable at init time. Without that, the restored block
    // would land with NULL page_id (invisible to page-scoped reads) and no
    // FTS row (unsearchable) — recovered-but-invisible.

    // page_id: the remote content child resolves to its remote page, so
    // every `WHERE page_id = ?` page-scoped read sees it.
    let remote_page_id: Option<String> =
        sqlx::query_scalar("SELECT page_id FROM blocks WHERE id = ?")
            .bind(REMOTE_B)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        remote_page_id.as_deref(),
        Some(REMOTE_PAGE),
        "reprojected remote block must have its page_id backfilled (page-scoped-visible)"
    );

    // FTS: the remote block is indexed in `fts_blocks`, so it is searchable.
    let fts_indexed: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM fts_blocks WHERE block_id = ?")
        .bind(REMOTE_B)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        fts_indexed, 1,
        "reprojected remote block must be indexed in fts_blocks (searchable)"
    );
    // And it is actually returned by a trigram search on its content.
    let fts_hit: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM fts_blocks WHERE block_id = ? AND stripped MATCH 'authored'",
    )
    .bind(REMOTE_B)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        fts_hit, 1,
        "reprojected remote block must match a full-text search on its content"
    );
}

/// After a disaster-recovery reprojection, a page's `page_aliases`
/// rows are exactly its aliases in the engine, while a page the engine
/// holds no alias map for keeps the rows the boot backfill has not reached.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recovery_projects_page_aliases_equal_to_the_engine_5387() {
    const PAGE: &str = "01HZ0000000000000000000P01";
    const LEGACY: &str = "01HZ0000000000000000000P02";
    let (pool, _dir) = test_pool().await;
    let mut engine = agaric_engine::loro::engine::LoroEngine::with_peer_id("device-A").unwrap();
    engine
        .apply_create_block(PAGE, "page", "Planning", None, 0)
        .unwrap();
    engine
        .apply_create_block(LEGACY, "page", "Old", None, 1)
        .unwrap();
    for alias in ["Plans", "roadmap", "gone"] {
        engine.apply_add_page_alias(PAGE, alias).unwrap();
    }
    engine.apply_remove_page_alias(PAGE, "gone").unwrap();
    sqlx::query(
        "INSERT INTO loro_doc_state (space_id, snapshot, updated_at, op_count) \
             VALUES ('space-1', ?, 0, 5)",
    )
    .bind(engine.export_snapshot().unwrap())
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO blocks (id, block_type, content, position, page_id) \
             VALUES (?1, 'page', 'Planning', 1, ?1), (?2, 'page', 'Old', 2, ?2)",
    )
    .bind(PAGE)
    .bind(LEGACY)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query("INSERT INTO page_aliases (page_id, alias) VALUES (?1, 'stale'), (?2, 'legacy')")
        .bind(PAGE)
        .bind(LEGACY)
        .execute(&pool)
        .await
        .unwrap();

    assert!(
        reproject_blocks_from_engine(&pool).await.unwrap(),
        "reprojection fired"
    );

    let rows: Vec<(String, String)> =
        sqlx::query_as("SELECT page_id, alias FROM page_aliases ORDER BY page_id, alias")
            .fetch_all(&pool)
            .await
            .unwrap();
    let mut held = engine.read_page_aliases(PAGE).unwrap().unwrap();
    held.sort();
    let mut expected: Vec<(String, String)> =
        held.into_iter().map(|a| (PAGE.to_owned(), a)).collect();
    expected.push((LEGACY.to_owned(), "legacy".to_owned()));
    assert_eq!(
        rows, expected,
        "the page's rows are the engine's aliases; the legacy row stays"
    );
}

/// Disaster recovery projects each doc's definitions before its
/// blocks, so a definition SQL lost comes back and types the doc's values,
/// while a row the doc lacks stays for the boot backfill.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recovery_restores_definitions_from_the_engine_and_types_values_by_them_5841() {
    const SPACE: &str = "01HZ00000000000000000000S1";
    const BLOCK: &str = "01HZ0000000000000000000B01";
    let (pool, _dir) = test_pool().await;
    let mut engine = agaric_engine::loro::engine::LoroEngine::with_peer_id("device-A").unwrap();
    engine
        .apply_create_block(BLOCK, "content", "x", None, 0)
        .unwrap();
    engine
        .apply_set_property(BLOCK, "due2", Some("2026-11-03"))
        .unwrap();
    let date = agaric_store::op::PropertyDefState {
        value_type: "date".into(),
        options: None,
        multiple: false,
        description: None,
    };
    engine.apply_set_property_def("due2", Some(&date)).unwrap();
    sqlx::query(
        "INSERT INTO loro_doc_state (space_id, snapshot, updated_at, op_count) \
             VALUES (?, ?, 0, 3)",
    )
    .bind(SPACE)
    .bind(engine.export_snapshot().unwrap())
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO property_definitions (space_id, key, value_type, created_at) \
             VALUES (?, 'legacy', 'text', '2026-01-01T00:00:00.000Z')",
    )
    .bind(SPACE)
    .execute(&pool)
    .await
    .unwrap();

    assert!(
        reproject_blocks_from_engine(&pool).await.unwrap(),
        "reprojection fired"
    );

    let defs: Vec<(String, String)> = sqlx::query_as(
        "SELECT key, value_type FROM property_definitions WHERE space_id = ? ORDER BY key",
    )
    .bind(SPACE)
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        defs,
        vec![
            ("due2".to_owned(), "date".to_owned()),
            ("legacy".to_owned(), "text".to_owned())
        ],
        "the doc's definition is back and the row the doc lacks stays"
    );
    let value: (Option<String>, Option<String>) = sqlx::query_as(
        "SELECT value_text, value_date FROM block_properties WHERE block_id = ? AND key = 'due2'",
    )
    .bind(BLOCK)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        value,
        (None, Some("2026-11-03".to_owned())),
        "the value is typed by the restored definition"
    );
}

/// Disaster recovery keeps a string its key's type does not take,
/// as text, out of the type's column.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recovery_keeps_a_value_its_type_does_not_take_as_text_6206() {
    const SPACE: &str = "01HZ00000000000000000000S1";
    const BLOCK: &str = "01HZ0000000000000000000B01";
    let (pool, _dir) = test_pool().await;
    let mut engine = agaric_engine::loro::engine::LoroEngine::with_peer_id("device-A").unwrap();
    engine
        .apply_create_block(BLOCK, "content", "x", None, 0)
        .unwrap();
    engine
        .apply_set_property(BLOCK, "due2", Some("soon"))
        .unwrap();
    let date = agaric_store::op::PropertyDefState {
        value_type: "date".into(),
        options: None,
        multiple: false,
        description: None,
    };
    engine.apply_set_property_def("due2", Some(&date)).unwrap();
    insert_snapshot(&pool, SPACE, engine.export_snapshot().unwrap()).await;

    assert!(reproject_blocks_from_engine(&pool).await.unwrap());

    let value: Option<(Option<String>, Option<String>)> = sqlx::query_as(
        "SELECT value_text, value_date FROM block_properties WHERE block_id = ? AND key = 'due2'",
    )
    .bind(BLOCK)
    .fetch_optional(&pool)
    .await
    .unwrap();
    assert_eq!(
        value,
        Some((Some("soon".to_owned()), None)),
        "kept as text, not as a date"
    );
}

/// Disaster recovery keeps a ref into a space it projects later.
/// It projects the spaces in id order, so the holder's, first, finds no row
/// for the target, and the FK guard drops the ref.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recovery_keeps_a_ref_into_a_space_it_projects_later_6236() {
    const HOLDER_SPACE: &str = "01HZ00000000000000000000S1";
    const TARGET_SPACE: &str = "01HZ00000000000000000000S2";
    const HOLDER: &str = "01HZ0000000000000000000H01";
    const TARGET: &str = "01HZ0000000000000000000T01";
    let (pool, _dir) = test_pool().await;
    for space in [HOLDER_SPACE, TARGET_SPACE] {
        for sql in [
            "INSERT INTO blocks (id, block_type, content, page_id) VALUES (?1, 'page', 'S', ?1)",
            "INSERT INTO spaces (id) VALUES (?1)",
        ] {
            sqlx::query(sql).bind(space).execute(&pool).await.unwrap();
        }
    }
    let mut holder_doc = agaric_engine::loro::engine::LoroEngine::with_peer_id("device-A").unwrap();
    let ref_def = agaric_store::op::PropertyDefState {
        value_type: "ref".into(),
        options: None,
        multiple: false,
        description: None,
    };
    holder_doc
        .apply_set_property_def("link", Some(&ref_def))
        .unwrap();
    holder_doc
        .apply_create_block(HOLDER, "page", "Holder", None, 0)
        .unwrap();
    holder_doc
        .apply_set_property(HOLDER, "link", Some(TARGET))
        .unwrap();
    insert_snapshot(&pool, HOLDER_SPACE, holder_doc.export_snapshot().unwrap()).await;
    let mut target_doc = agaric_engine::loro::engine::LoroEngine::with_peer_id("device-A").unwrap();
    target_doc
        .apply_create_block(TARGET, "page", "Target", None, 0)
        .unwrap();
    insert_snapshot(&pool, TARGET_SPACE, target_doc.export_snapshot().unwrap()).await;

    assert!(
        reproject_blocks_from_engine(&pool).await.unwrap(),
        "both snapshots reproject"
    );

    let link: Option<(Option<String>, Option<String>)> = sqlx::query_as(
        "SELECT value_ref, value_text FROM block_properties WHERE block_id = ? AND key = 'link'",
    )
    .bind(HOLDER)
    .fetch_optional(&pool)
    .await
    .unwrap();
    assert_eq!(
        link,
        Some((Some(TARGET.to_owned()), None)),
        "the holder keeps its ref to the target"
    );
}

/// Disaster recovery rebuilds a list and the definition that holds
/// it from the engine's saved snapshot: the definition's `multiple`, and
/// the list's items in the order written, numbers as numbers.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recovery_restores_a_list_and_its_definition_from_the_engine_6741() {
    use agaric_engine::loro::engine::PropertyValue;
    use agaric_store::op::{PropertyList, PropertyListItem};
    const SPACE: &str = "01HZ00000000000000000000S1";
    const BLOCK: &str = "01HZ0000000000000000000B01";
    let (pool, _dir) = test_pool().await;
    let mut engine = agaric_engine::loro::engine::LoroEngine::with_peer_id("device-A").unwrap();
    engine
        .apply_create_block(BLOCK, "content", "x", None, 0)
        .unwrap();
    let authors = PropertyList(vec![
        PropertyListItem::Text("Smith, John".into()),
        PropertyListItem::Text("Doe".into()),
    ]);
    let scores = PropertyList(vec![PropertyListItem::Num(2.5), PropertyListItem::Num(4.0)]);
    for (key, value_type, list) in [("authors", "text", &authors), ("scores", "number", &scores)] {
        engine
            .apply_set_property_typed(BLOCK, key, &PropertyValue::List(list.clone()))
            .unwrap();
        let def = agaric_store::op::PropertyDefState {
            value_type: value_type.into(),
            options: None,
            multiple: true,
            description: None,
        };
        engine.apply_set_property_def(key, Some(&def)).unwrap();
    }
    insert_snapshot(&pool, SPACE, engine.export_snapshot().unwrap()).await;

    assert!(
        reproject_blocks_from_engine(&pool).await.unwrap(),
        "reprojection fired"
    );

    let defs: Vec<(String, String, bool)> = sqlx::query_as(
        "SELECT key, value_type, multiple FROM property_definitions \
             WHERE space_id = ? ORDER BY key",
    )
    .bind(SPACE)
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        defs,
        vec![
            ("authors".to_owned(), "text".to_owned(), true),
            ("scores".to_owned(), "number".to_owned(), true),
        ],
        "both definitions are back, holding a list"
    );
    let lists: Vec<(String, PropertyList)> = sqlx::query_as(
        "SELECT key, value_list FROM block_properties WHERE block_id = ? ORDER BY key",
    )
    .bind(BLOCK)
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        lists,
        vec![
            ("authors".to_owned(), authors),
            ("scores".to_owned(), scores)
        ],
        "each list is back, item for item"
    );
}

/// Disaster recovery keeps the item of a ref list whose target is
/// in a space it projects later, as it keeps a single ref, and
/// leaves out the one whose target no doc holds.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recovery_keeps_a_ref_list_item_into_a_space_it_projects_later_6741() {
    use agaric_engine::loro::engine::PropertyValue;
    use agaric_store::op::{PropertyList, PropertyListItem};
    const HOLDER_SPACE: &str = "01HZ00000000000000000000S1";
    const TARGET_SPACE: &str = "01HZ00000000000000000000S2";
    const HOLDER: &str = "01HZ0000000000000000000H01";
    const NEAR: &str = "01HZ0000000000000000000N01";
    const TARGET: &str = "01HZ0000000000000000000T01";
    const GONE: &str = "01HZ0000000000000000000G01";
    let (pool, _dir) = test_pool().await;
    for space in [HOLDER_SPACE, TARGET_SPACE] {
        for sql in [
            "INSERT INTO blocks (id, block_type, content, page_id) VALUES (?1, 'page', 'S', ?1)",
            "INSERT INTO spaces (id) VALUES (?1)",
        ] {
            sqlx::query(sql).bind(space).execute(&pool).await.unwrap();
        }
    }
    let mut holder_doc = agaric_engine::loro::engine::LoroEngine::with_peer_id("device-A").unwrap();
    let ref_list_def = agaric_store::op::PropertyDefState {
        value_type: "ref".into(),
        options: None,
        multiple: true,
        description: None,
    };
    holder_doc
        .apply_set_property_def("links", Some(&ref_list_def))
        .unwrap();
    for (id, title) in [(HOLDER, "Holder"), (NEAR, "Near")] {
        holder_doc
            .apply_create_block(id, "page", title, None, 0)
            .unwrap();
    }
    let links = PropertyList(
        [TARGET, GONE, NEAR]
            .map(|id| PropertyListItem::Text(id.to_owned()))
            .to_vec(),
    );
    holder_doc
        .apply_set_property_typed(HOLDER, "links", &PropertyValue::List(links))
        .unwrap();
    insert_snapshot(&pool, HOLDER_SPACE, holder_doc.export_snapshot().unwrap()).await;
    let mut target_doc = agaric_engine::loro::engine::LoroEngine::with_peer_id("device-A").unwrap();
    target_doc
        .apply_create_block(TARGET, "page", "Target", None, 0)
        .unwrap();
    insert_snapshot(&pool, TARGET_SPACE, target_doc.export_snapshot().unwrap()).await;

    assert!(
        reproject_blocks_from_engine(&pool).await.unwrap(),
        "both snapshots reproject"
    );

    let held: Option<String> = sqlx::query_scalar(
        "SELECT value_list FROM block_properties WHERE block_id = ? AND key = 'links'",
    )
    .bind(HOLDER)
    .fetch_optional(&pool)
    .await
    .unwrap();
    assert_eq!(
        held,
        Some(format!(r#"["{TARGET}","{NEAR}"]"#)),
        "the item in the later space is kept, in order; the dangling one is not"
    );
}

/// Disaster recovery keeps a tag into a space it projects later,
/// and the holder's child inherits it. It projects the spaces in id order,
/// so the holder's, first, finds no row for the tag, and the FK guard drops
/// the edge.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recovery_keeps_a_tag_into_a_space_it_projects_later_6236() {
    const HOLDER_SPACE: &str = "01HZ00000000000000000000S1";
    const TAG_SPACE: &str = "01HZ00000000000000000000S2";
    const HOLDER: &str = "01HZ0000000000000000000H01";
    const CHILD: &str = "01HZ0000000000000000000C01";
    const TAG: &str = "01HZ0000000000000000000T01";
    let (pool, _dir) = test_pool().await;
    for space in [HOLDER_SPACE, TAG_SPACE] {
        for sql in [
            "INSERT INTO blocks (id, block_type, content, page_id) VALUES (?1, 'page', 'S', ?1)",
            "INSERT INTO spaces (id) VALUES (?1)",
        ] {
            sqlx::query(sql).bind(space).execute(&pool).await.unwrap();
        }
    }
    let mut holder_doc = agaric_engine::loro::engine::LoroEngine::with_peer_id("device-A").unwrap();
    holder_doc
        .apply_create_block(HOLDER, "page", "Holder", None, 0)
        .unwrap();
    holder_doc
        .apply_create_block(CHILD, "content", "detail", Some(HOLDER), 0)
        .unwrap();
    holder_doc.apply_add_tag(HOLDER, TAG).unwrap();
    insert_snapshot(&pool, HOLDER_SPACE, holder_doc.export_snapshot().unwrap()).await;
    let mut tag_doc = agaric_engine::loro::engine::LoroEngine::with_peer_id("device-A").unwrap();
    tag_doc
        .apply_create_block(TAG, "tag", "urgent", None, 0)
        .unwrap();
    insert_snapshot(&pool, TAG_SPACE, tag_doc.export_snapshot().unwrap()).await;

    assert!(
        reproject_blocks_from_engine(&pool).await.unwrap(),
        "both snapshots reproject"
    );

    let tags: Vec<String> = sqlx::query_scalar("SELECT tag_id FROM block_tags WHERE block_id = ?")
        .bind(HOLDER)
        .fetch_all(&pool)
        .await
        .unwrap();
    assert_eq!(tags, vec![TAG.to_owned()], "the holder keeps its tag");
    let inherited: Vec<(String, String)> =
        sqlx::query_as("SELECT tag_id, inherited_from FROM block_tag_inherited WHERE block_id = ?")
            .bind(CHILD)
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(
        inherited,
        vec![(TAG.to_owned(), HOLDER.to_owned())],
        "the holder's child inherits the tag"
    );
    assert!(
        !engine_reproject_pending(&pool).await.unwrap(),
        "a rebuild whose tag maps all read is complete, so no retry is armed"
    );
}

/// Disaster recovery takes attachment rows from the engine, the
/// merge truth: a peer's attachment, and one a peer renamed.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recovery_restores_attachment_rows_from_the_engine_5608() {
    use agaric_engine::loro::engine::{AttachmentFields, LoroEngine};
    const BLOCK: &str = "01HZ0000000000000000000B01";
    const PEERS: &str = "01HZ0000000000000000000A01";
    const MINE: &str = "01HZ0000000000000000000A02";
    let fields = |id: &str, filename: &str| AttachmentFields {
        filename: filename.to_owned(),
        mime_type: "image/png".to_owned(),
        fs_path: format!("attachments/{id}"),
        size_bytes: 4,
        created_at: 1_000,
        content_hash: None,
    };
    let (pool, _dir) = test_pool().await;
    let mut engine = LoroEngine::with_peer_id("device-A").unwrap();
    engine
        .apply_create_block(BLOCK, "content", "img", None, 0)
        .unwrap();
    engine
        .apply_add_attachment(BLOCK, PEERS, &fields(PEERS, "peer.png"))
        .unwrap();
    engine
        .apply_add_attachment(BLOCK, MINE, &fields(MINE, "mine.png"))
        .unwrap();
    engine
        .apply_rename_attachment(BLOCK, MINE, "renamed-by-peer.png")
        .unwrap();
    insert_snapshot(&pool, "space-1", engine.export_snapshot().unwrap()).await;
    assert!(
        reproject_blocks_from_engine(&pool).await.unwrap(),
        "reprojection fired"
    );

    let rows: Vec<(String, String)> =
        sqlx::query_as("SELECT id, filename FROM attachments ORDER BY id")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(
        rows,
        vec![
            (PEERS.to_owned(), "peer.png".to_owned()),
            (MINE.to_owned(), "renamed-by-peer.png".to_owned()),
        ],
        "the rows are the engine's"
    );
}

/// With no persisted engine snapshot the reprojection does nothing and
/// returns `false`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn reproject_blocks_from_engine_no_snapshots_is_noop_2504() {
    let (pool, _dir) = test_pool().await;
    // An empty snapshot column holds nothing to reproject either.
    insert_snapshot(&pool, "SPACE-EMPTY", Vec::new()).await;
    let fired = reproject_blocks_from_engine(&pool).await.unwrap();
    assert!(
        !fired,
        "no engine snapshots ⇒ engine reprojection does nothing"
    );
}

/// On a vault that boots from its saved rows, a space whose `loro_doc_delta`
/// rows leave changes pending sends this pass, as it sends boot, to the
/// snapshots alone: it rebuilds SQL from them and clears the marker, so that
/// boot replays the op log past them. With nothing saved it rebuilds nothing,
/// and leaves the marker alone.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_engine_reprojection_of_pending_rows_sends_the_boot_through_the_replay_6521() {
    let (pool, _dir) = test_pool().await;
    agaric_engine::loro::delta::set_boots_from_saved_rows(&pool, true)
        .await
        .unwrap();
    assert!(!reproject_blocks_from_engine(&pool).await.unwrap());
    assert!(
        agaric_engine::loro::delta::boots_from_saved_rows(&pool)
            .await
            .unwrap(),
        "nothing was rebuilt from a snapshot, so boot may still build from saved rows"
    );

    let mut engine = agaric_engine::loro::engine::LoroEngine::with_peer_id("dev-6521").unwrap();
    engine
        .apply_create_block("PAGE6521", "page", "a page", None, 0)
        .unwrap();
    insert_snapshot(&pool, "SPACE6521", engine.export_snapshot().unwrap()).await;
    // A write no row holds, then one whose row depends on it.
    engine
        .apply_create_block("UNSAVED6521", "page", "in no row", None, 1)
        .unwrap();
    insert_delta_of(&pool, "SPACE6521", &mut engine, |engine| {
        engine
            .apply_create_block("PENDING6521", "page", "in a row", None, 2)
            .unwrap();
    })
    .await;

    assert!(reproject_blocks_from_engine(&pool).await.unwrap());
    assert_eq!(block_ids(&pool).await, ["PAGE6521"]);
    assert!(
        !agaric_engine::loro::delta::boots_from_saved_rows(&pool)
            .await
            .unwrap(),
        "SQL was rebuilt from the snapshots alone, so boot must replay the op log past them"
    );
}

// Uppercase ids so `BlockId::from_trusted`'s `to_ascii_uppercase()` round-trips
// them unchanged (same convention as the tests above).
async fn insert_snapshot(pool: &SqlitePool, space_id: &str, bytes: Vec<u8>) {
    sqlx::query(
        "INSERT INTO loro_doc_state (space_id, snapshot, updated_at, op_count) \
             VALUES (?, ?, 0, 1)",
    )
    .bind(space_id)
    .bind(bytes)
    .execute(pool)
    .await
    .unwrap();
}

async fn marker_count(pool: &SqlitePool) -> i64 {
    sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM app_settings WHERE key = ?")
        .bind(ENGINE_REPROJECT_PENDING_KEY)
        .fetch_one(pool)
        .await
        .unwrap()
}

/// A single un-projectable block must NOT `?`-abort the shared boot
/// transaction and roll back the spaces/blocks that projected cleanly.
///
/// Space-1 holds a valid page + a valid content child PLUS one block whose
/// `block_type` the local schema's `block_type_valid` CHECK rejects — a
/// faithful "un-projectable remote block" (an unrecognised type authored by a
/// peer). Space-2 is fully valid. After reprojection the good page/child AND
/// the whole other space must be committed, the bad block skipped, and the
/// retry marker armed (so a next boot re-attempts) — the pre-fix behaviour
/// rolled the entire boot back and then silently never retried.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn engine_reproject_tolerates_bad_block_commits_good_content_and_arms_retry_2920() {
    const PAGE: &str = "PAGE-2920";
    const GOOD_CHILD: &str = "GOODCHILD-2920";
    const BAD_BLOCK: &str = "BADBLOCK-2920";
    const OTHER_SPACE_BLK: &str = "OTHERBLK-2920";

    let (pool, _dir) = test_pool().await;

    let snap1 = {
        let mut engine = agaric_engine::loro::engine::LoroEngine::with_peer_id("device-A").unwrap();
        engine
            .apply_create_block(PAGE, "page", "Good Page", None, 0)
            .unwrap();
        engine
            .apply_create_block(GOOD_CHILD, "content", "good content", Some(PAGE), 0)
            .unwrap();
        // Unrecognised `block_type` ⇒ the STRICT `blocks.block_type_valid`
        // CHECK (migration 0085/0089) aborts THIS block's Pass A INSERT.
        engine
            .apply_create_block(BAD_BLOCK, "garbage", "unprojectable", None, 1)
            .unwrap();
        engine.export_snapshot().unwrap()
    };
    let snap2 = {
        let mut engine = agaric_engine::loro::engine::LoroEngine::with_peer_id("device-A").unwrap();
        engine
            .apply_create_block(OTHER_SPACE_BLK, "content", "other space content", None, 0)
            .unwrap();
        engine.export_snapshot().unwrap()
    };
    insert_snapshot(&pool, "space-1", snap1).await;
    insert_snapshot(&pool, "space-2", snap2).await;

    let fired = reproject_blocks_from_engine(&pool).await.unwrap();
    assert!(fired, "reprojection fires when valid snapshots are present");

    // Good content in space-1 committed despite the sibling bad block.
    let page: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE id = ?")
        .bind(PAGE)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        page, 1,
        "the valid page must commit even though a sibling block failed"
    );
    let child: String = sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
        .bind(GOOD_CHILD)
        .fetch_one(&pool)
        .await
        .expect("the valid content child must be projected");
    assert_eq!(child, "good content");

    // The bad block is skipped — not committed — and did not abort the tx.
    let bad: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE id = ?")
        .bind(BAD_BLOCK)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(bad, 0, "the un-projectable block is skipped, not committed");

    // A fully-valid OTHER space still commits (one bad block in space-1 must
    // not roll back the whole shared transaction).
    let other: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE id = ?")
        .bind(OTHER_SPACE_BLK)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(other, 1, "a fully-valid OTHER space must still commit");

    // Partial failure ⇒ retry marker armed so a subsequent boot re-attempts.
    assert_eq!(
        marker_count(&pool).await,
        1,
        "a partial reprojection must ARM the engine-reproject retry marker"
    );
    assert!(
        engine_reproject_pending(&pool).await.unwrap(),
        "the boot gate must report a pending retry after a partial reprojection"
    );
}

/// Each space's string values are typed by that space's own
/// definitions. `due` is declared `date` in space-1 only, so the same
/// stored string lands in `value_date` there and `value_text` in space-2.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn engine_reproject_types_values_by_their_spaces_definitions_5841() {
    const DATED: &str = "DATEDBLK-5841";
    const UNDECLARED: &str = "UNDECLBLK-5841";
    let (pool, _dir) = test_pool().await;
    sqlx::query(
        "INSERT INTO property_definitions (space_id, key, value_type, created_at) \
             VALUES ('space-1', 'due', 'date', 'T')",
    )
    .execute(&pool)
    .await
    .unwrap();
    for (space, block) in [("space-1", DATED), ("space-2", UNDECLARED)] {
        let mut engine = agaric_engine::loro::engine::LoroEngine::with_peer_id("device-A").unwrap();
        engine
            .apply_create_block(block, "content", "task", None, 0)
            .unwrap();
        engine
            .apply_set_property(block, "due", Some("2026-01-01"))
            .unwrap();
        insert_snapshot(&pool, space, engine.export_snapshot().unwrap()).await;
    }

    assert!(reproject_blocks_from_engine(&pool).await.unwrap());

    let due: Vec<(String, Option<String>, Option<String>)> = sqlx::query_as(
        "SELECT block_id, value_date, value_text FROM block_properties \
             WHERE key = 'due' ORDER BY block_id",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        due,
        vec![
            (DATED.to_owned(), Some("2026-01-01".to_owned()), None),
            (UNDECLARED.to_owned(), None, Some("2026-01-01".to_owned())),
        ],
        "space-1 declares `due` a date, space-2 does not"
    );
}

/// A fully-clean reprojection CLEARS the retry marker (so the
/// all-clean path does not retry forever). Pre-arm the marker to simulate a
/// prior partial boot, then reproject a fully-valid snapshot.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn engine_reproject_clean_clears_retry_marker_2920() {
    const BLK: &str = "CLEANBLK-2920";
    let (pool, _dir) = test_pool().await;

    // Simulate a prior partial boot that armed the retry marker.
    set_engine_reproject_pending(&pool, true).await.unwrap();
    assert!(engine_reproject_pending(&pool).await.unwrap());

    let snap = {
        let mut engine = agaric_engine::loro::engine::LoroEngine::with_peer_id("device-A").unwrap();
        engine
            .apply_create_block(BLK, "content", "all good", None, 0)
            .unwrap();
        engine.export_snapshot().unwrap()
    };
    insert_snapshot(&pool, "space-1", snap).await;

    let fired = reproject_blocks_from_engine(&pool).await.unwrap();
    assert!(fired);
    let blk: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE id = ?")
        .bind(BLK)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(blk, 1, "the valid block projects");

    assert_eq!(
        marker_count(&pool).await,
        0,
        "a fully-clean reprojection must CLEAR the retry marker"
    );
    assert!(!engine_reproject_pending(&pool).await.unwrap());
}

/// The existing corrupt-PER-SPACE tolerance still holds AND now arms
/// the retry marker. Space-1 is valid, space-2's snapshot bytes are
/// undecodable — the valid space still commits and the skipped space arms the
/// retry.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn engine_reproject_tolerates_corrupt_space_and_arms_retry_2920() {
    const GOOD: &str = "GOODSPACE-2920";
    let (pool, _dir) = test_pool().await;

    let snap = {
        let mut engine = agaric_engine::loro::engine::LoroEngine::with_peer_id("device-A").unwrap();
        engine
            .apply_create_block(GOOD, "content", "survives", None, 0)
            .unwrap();
        engine.export_snapshot().unwrap()
    };
    insert_snapshot(&pool, "space-1", snap).await;
    // Undecodable snapshot bytes for space-2.
    insert_snapshot(&pool, "space-2", vec![0xDE, 0xAD, 0xBE, 0xEF]).await;

    let fired = reproject_blocks_from_engine(&pool).await.unwrap();
    assert!(
        fired,
        "the valid space still reprojects despite the corrupt sibling snapshot"
    );
    let good: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE id = ?")
        .bind(GOOD)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        good, 1,
        "the valid space's content commits despite a corrupt-per-space snapshot"
    );
    assert_eq!(
        marker_count(&pool).await,
        1,
        "a skipped corrupt space must ARM the retry marker"
    );
}

/// When EVERY snapshot fails to decode the reprojection returns
/// `Ok(false)` but STILL arms the retry marker
/// — the pre-fix silent-permanent-loss trap re-attempted nothing.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn engine_reproject_all_snapshots_corrupt_returns_false_and_arms_retry_2920() {
    let (pool, _dir) = test_pool().await;
    insert_snapshot(&pool, "space-1", vec![0x00, 0x01, 0x02]).await;

    let fired = reproject_blocks_from_engine(&pool).await.unwrap();
    assert!(!fired, "all snapshots undecodable ⇒ Ok(false)");
    assert_eq!(
        marker_count(&pool).await,
        1,
        "an all-decode-failure must still arm the retry marker (no silent permanent loss)"
    );
}

// ==================================================================
// A recovered `blocks` must be schema-identical to a healthy one
// ==================================================================

/// The `blocks` table DDL plus every `blocks` index DDL, straight out of
/// `sqlite_master`. The auto-index behind the TEXT PRIMARY KEY has
/// `sql IS NULL` and is excluded.
async fn blocks_schema_objects(pool: &SqlitePool) -> (String, Vec<String>) {
    let table: String = sqlx::query_scalar(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'blocks'",
    )
    .fetch_one(pool)
    .await
    .unwrap();
    let indexes: Vec<String> = sqlx::query_scalar(
        "SELECT sql FROM sqlite_master \
             WHERE type = 'index' AND tbl_name = 'blocks' AND sql IS NOT NULL \
             ORDER BY name",
    )
    .fetch_all(pool)
    .await
    .unwrap();
    (table, indexes)
}

/// Compare DDL modulo formatting: `ALTER TABLE ... RENAME` rewrites the
/// stored text (identifiers become quoted), and the migration carries inline
/// `--` comments the Rust constant does not. Strip line comments, quotes and
/// all whitespace; what is left is the schema itself.
fn normalize_ddl(sql: &str) -> String {
    sql.lines()
        .map(|line| line.split_once("--").map_or(line, |(code, _)| code))
        .collect::<String>()
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '"')
        .collect()
}

/// #3269 (acceptance + the anti-drift guard for [`HEAD_BLOCKS_TABLE_DDL`]):
/// when `blocks` goes missing on an at-head vault (external corruption, a
/// `.recover` pass, a tool-issued DROP) `sqlx::migrate!` is a no-op, so
/// whatever recovery creates is the live table forever. It must therefore be
/// schema-identical to the table a healthy vault carries — STRICT, both
/// named CHECK constraints, the parent/page self-FKs, the `spaces` FK, and all ten
/// indexes.
///
/// The expectation is READ FROM the migrated database rather than restated
/// here, so a future migration that changes `blocks` fails this test instead
/// of silently desynchronising the Rust copy.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recovered_blocks_schema_matches_migrated_head_3269() {
    let (pool, _dir) = test_pool().await;
    let (expected_table, expected_indexes) = blocks_schema_objects(&pool).await;
    assert_eq!(
        expected_indexes.len(),
        HEAD_BLOCKS_INDEXES.len(),
        "fixture precondition: the migrated head carries the index set this \
             recovery re-issues (a mismatch means a migration changed the set)"
    );

    insert_snapshot(&pool, "SPACE3269", vec![0x01]).await;
    // External damage: the table simply disappears on an at-head vault.
    sqlx::query("DROP TABLE blocks")
        .execute(&pool)
        .await
        .unwrap();

    let recovered = ensure_blocks_table_exists(&pool).await.unwrap();
    assert!(recovered, "recovery must fire when `blocks` is missing");

    let (actual_table, actual_indexes) = blocks_schema_objects(&pool).await;
    assert_eq!(
        normalize_ddl(&actual_table),
        normalize_ddl(&expected_table),
        "#3269: the recovered `blocks` must carry the head shape (STRICT, FKs, \
             CHECK constraints), not a bare scaffold.\nrecovered: {actual_table}\nmigrated:  {expected_table}"
    );
    assert_eq!(
        actual_indexes
            .iter()
            .map(|s| normalize_ddl(s))
            .collect::<Vec<_>>(),
        expected_indexes
            .iter()
            .map(|s| normalize_ddl(s))
            .collect::<Vec<_>>(),
        "#3269: the recovered `blocks` must carry the full head index set — \
             without it every paginated read full-scans the table forever"
    );
}

/// #3269 (the mid-range era a strict `== head` predicate leaves UNFIXED):
/// the LIKELY real-world path is a vault damaged while running an OLDER app
/// and then upgraded — its `_sqlx_migrations` is stamped somewhere in
/// 0090..head, not exactly at head. Nothing in 0090..head does DDL on
/// `blocks` (0089 is the last migration that touches the table), so
/// `sqlx::migrate!` will never rebuild it and the scaffold created here is
/// just as permanent as it is at head — same constraint-free, zero-index,
/// full-scan-forever outcome, in the more common scenario.
///
/// Stamps a mid-range version (100), drops `blocks`, and demands the head
/// shape plus the full index set.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recovered_blocks_gets_head_shape_below_head_3269() {
    let (pool, _dir) = test_pool().await;
    let (expected_table, expected_indexes) = blocks_schema_objects(&pool).await;

    // Rewind the stamp to migration 100: past 0089 (the last migration that
    // touches `blocks`) but below this binary's embedded head.
    sqlx::query("DELETE FROM _sqlx_migrations WHERE version > 100")
        .execute(&pool)
        .await
        .unwrap();
    let stamped: i64 = sqlx::query_scalar("SELECT IFNULL(MAX(version), 0) FROM _sqlx_migrations")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(stamped, 100, "fixture precondition: a mid-range era vault");
    insert_snapshot(&pool, "SPACE3269", vec![0x01]).await;

    sqlx::query("DROP TABLE blocks")
        .execute(&pool)
        .await
        .unwrap();
    assert!(ensure_blocks_table_exists(&pool).await.unwrap());

    let (actual_table, actual_indexes) = blocks_schema_objects(&pool).await;
    assert_eq!(
        normalize_ddl(&actual_table),
        normalize_ddl(&expected_table),
        "#3269: a vault stamped between 0089 and head must ALSO get the head \
             shape — no pending migration rebuilds `blocks`, so this table is \
             permanent.\nrecovered: {actual_table}\nmigrated:  {expected_table}"
    );
    assert_eq!(
        actual_indexes
            .iter()
            .map(|s| normalize_ddl(s))
            .collect::<Vec<_>>(),
        expected_indexes
            .iter()
            .map(|s| normalize_ddl(s))
            .collect::<Vec<_>>(),
        "#3269: …and the full head index set, for the same reason"
    );
}

/// The primary rows of a vault, one sorted list per table.
async fn primary_rows(pool: &SqlitePool) -> std::collections::BTreeMap<&'static str, Vec<String>> {
    let mut rows = std::collections::BTreeMap::new();
    for (table, sql) in [
        (
            "blocks",
            "SELECT id || '|' || block_type || '|' || IFNULL(content, '') || '|' || \
             IFNULL(parent_id, '') || '|' || (deleted_at IS NOT NULL) || '|' || \
             IFNULL(todo_state, '') || '|' || IFNULL(space_id, '') FROM blocks ORDER BY 1",
        ),
        ("spaces", "SELECT id FROM spaces ORDER BY 1"),
        (
            "block_properties",
            "SELECT block_id || '|' || key || '|' || IFNULL(value_text, '') \
             FROM block_properties ORDER BY 1",
        ),
        (
            "block_tags",
            "SELECT block_id || '|' || tag_id FROM block_tags ORDER BY 1",
        ),
    ] {
        let listed: Vec<String> = sqlx::query_scalar(sql).fetch_all(pool).await.unwrap();
        rows.insert(table, listed);
    }
    rows
}

/// A vault written through the commands comes back whole from a lost `blocks`
/// table, every block in its own space: the reprojection projects each space's
/// own block first, whose `is_space` row registers the space, because it
/// stamps a block's `space_id` only into a registered space.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_lost_blocks_table_comes_back_with_its_spaces_7457() {
    a_vault_written_through_the_commands_comes_back(true).await;
}

/// The same from a vault no snapshot pass has saved yet: its engines are the
/// `loro_doc_delta` rows its writes left.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_lost_blocks_table_comes_back_with_its_spaces_before_any_snapshot() {
    a_vault_written_through_the_commands_comes_back(false).await;
}

async fn a_vault_written_through_the_commands_comes_back(snapshots: bool) {
    use crate::commands::tests::common::{DEV, settle};
    use crate::materializer::Materializer;

    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("vault.db");
    let pool = init_pool(&db_path).await.unwrap();
    let mat = Materializer::new(pool.clone());
    crate::spaces::bootstrap::bootstrap_spaces(&pool, DEV, &mat)
        .await
        .unwrap();
    // A seeded space keeps a name and a colour that are not its defaults.
    let work = agaric_core::ulid::BlockId::from_trusted(crate::spaces::SPACE_WORK_ULID);
    crate::commands::edit_block_inner(&pool, DEV, &mat, work.clone(), "Job".into())
        .await
        .unwrap();
    let work = crate::ulid::verify_active(&pool, &work).await.unwrap();
    crate::commands::set_property_inner(
        &pool,
        DEV,
        &mat,
        work,
        "accent_color".into(),
        Some("accent-violet".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    let own = crate::commands::create_space_inner(&pool, DEV, &mat, "Own".into(), None)
        .await
        .unwrap();
    for space in [
        crate::spaces::SPACE_PERSONAL_ULID,
        crate::spaces::SPACE_WORK_ULID,
        own.as_str(),
    ] {
        let page = crate::commands::create_page_in_space_inner(
            &pool,
            DEV,
            &mat,
            None,
            format!("page in {space}"),
            space.into(),
        )
        .await
        .unwrap();
        let child = crate::commands::create_block_inner(
            &pool,
            DEV,
            &mat,
            "content".into(),
            "child".into(),
            Some(page.clone()),
            None,
        )
        .await
        .unwrap()
        .id;
        let active = crate::ulid::verify_active(&pool, &child).await.unwrap();
        crate::commands::set_todo_state_inner(&pool, DEV, &mat, active, Some("TODO".into()))
            .await
            .unwrap();
        let tag = crate::commands::create_block_inner_with_space(
            &pool,
            DEV,
            &mat,
            "tag".into(),
            format!("tag-in-{space}"),
            None,
            None,
            &agaric_store::space::SpaceScope::Active(agaric_store::space::SpaceId::from_trusted(
                space,
            )),
            None,
        )
        .await
        .unwrap()
        .id;
        crate::commands::add_tag_inner(&pool, DEV, &mat, child, tag)
            .await
            .unwrap();
        let deleted = crate::commands::create_block_inner(
            &pool,
            DEV,
            &mat,
            "content".into(),
            "deleted".into(),
            Some(page),
            None,
        )
        .await
        .unwrap()
        .id;
        crate::commands::delete_block_inner(&pool, DEV, &mat, deleted)
            .await
            .unwrap();
    }
    settle(&mat).await;
    if snapshots {
        agaric_engine::loro::snapshot::save_all_engines(&pool, &mat.loro_state().registry).await;
    } else {
        // As boot recovery leaves a vault whose every op is applied.
        agaric_engine::loro::delta::set_boots_from_saved_rows(&pool, true)
            .await
            .unwrap();
    }
    let before = primary_rows(&pool).await;
    assert_eq!(
        before["spaces"].len(),
        3,
        "precondition: Personal, Work and the user's space are registered"
    );

    // With foreign keys on, as a rebuild migration's own DROP runs: the
    // cascade empties `spaces` and every dependent table.
    sqlx::query("DROP TABLE blocks")
        .execute(&pool)
        .await
        .unwrap();
    mat.shutdown();
    pool.close().await;

    let pool = init_pool(&db_path).await.unwrap();
    let after = primary_rows(&pool).await;
    for (table, rows) in &before {
        assert_eq!(
            &after[table], rows,
            "`{table}` must come back as it was before the table was lost"
        );
    }
}

/// A lost `blocks` table is refused when nothing this build holds can rebuild
/// it: a vault with no engine snapshot, or one older than migration 0089.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_lost_blocks_table_nothing_can_rebuild_is_refused_7457() {
    let (pool, _dir) = test_pool().await;
    sqlx::query("DROP TABLE blocks")
        .execute(&pool)
        .await
        .unwrap();
    let no_snapshot = ensure_blocks_table_exists(&pool).await.unwrap_err();
    assert!(
        no_snapshot.to_string().contains("1.0.10"),
        "no snapshot: {no_snapshot}"
    );

    insert_snapshot(&pool, "SPACE7457", vec![0x01]).await;
    sqlx::query("DELETE FROM _sqlx_migrations WHERE version > 88")
        .execute(&pool)
        .await
        .unwrap();
    let before_0089 = ensure_blocks_table_exists(&pool).await.unwrap_err();
    assert!(
        before_0089.to_string().contains("1.0.10"),
        "before 0089: {before_0089}"
    );

    sqlx::query("INSERT INTO _sqlx_migrations (version, description, success, checksum, execution_time) VALUES (89, 'spaces registry', 1, x'00', 0)")
        .execute(&pool)
        .await
        .unwrap();
    // A vault older than `loro_doc_delta` (migration 0132) has no rows to count.
    sqlx::query("DROP TABLE loro_doc_delta")
        .execute(&pool)
        .await
        .unwrap();
    agaric_engine::loro::delta::set_boots_from_saved_rows(&pool, true)
        .await
        .unwrap();
    assert!(
        ensure_blocks_table_exists(&pool).await.unwrap(),
        "with a snapshot, from 0089 on, the table comes back"
    );
}

/// Save `write`'s engine update as one of `space`'s `loro_doc_delta` rows.
async fn insert_delta_of(
    pool: &SqlitePool,
    space: &str,
    engine: &mut agaric_engine::loro::engine::LoroEngine,
    write: impl FnOnce(&mut agaric_engine::loro::engine::LoroEngine),
) {
    let ((), delta) = engine.capturing_delta(write).unwrap();
    agaric_engine::loro::delta::insert_delta(
        &mut pool.acquire().await.unwrap(),
        &agaric_store::space::SpaceId::from_trusted(space),
        &delta.expect("the write added to the engine"),
    )
    .await
    .unwrap();
}

async fn block_ids(pool: &SqlitePool) -> Vec<String> {
    sqlx::query_scalar("SELECT id FROM blocks ORDER BY id")
        .fetch_all(pool)
        .await
        .unwrap()
}

/// A vault that boots from its saved rows comes back from a lost `blocks`
/// table with what only a `loro_doc_delta` row holds: here a peer's page that a
/// sync import saved after the last snapshot pass, which no op-log replay
/// brings back. The marker and the rows stay, so the boot that follows builds
/// the same engines.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_lost_blocks_table_comes_back_with_what_its_delta_rows_hold() {
    use agaric_engine::loro::engine::LoroEngine;

    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("vault.db");
    let pool = init_pool(&db_path).await.unwrap();
    let mut mine = LoroEngine::with_peer_id("dev-mine").unwrap();
    mine.apply_create_block("PAGESNAP", "page", "in the snapshot", None, 0)
        .unwrap();
    let snapshot = mine.export_snapshot().unwrap();
    insert_snapshot(&pool, "SPACESNAP", snapshot.clone()).await;
    let mut peer = LoroEngine::with_peer_id("dev-peer").unwrap();
    peer.import(&snapshot).unwrap();
    insert_delta_of(&pool, "SPACESNAP", &mut peer, |peer| {
        peer.apply_create_block("PAGEPEER", "page", "a peer's page", None, 1)
            .unwrap();
    })
    .await;
    agaric_engine::loro::delta::set_boots_from_saved_rows(&pool, true)
        .await
        .unwrap();
    sqlx::query("DROP TABLE blocks")
        .execute(&pool)
        .await
        .unwrap();
    pool.close().await;

    let pool = init_pool(&db_path).await.unwrap();
    assert_eq!(block_ids(&pool).await, ["PAGEPEER", "PAGESNAP"]);
    assert!(
        agaric_engine::loro::delta::boots_from_saved_rows(&pool)
            .await
            .unwrap(),
        "SQL was rebuilt from the rows boot builds its engines from, so it need replay nothing"
    );
    let registry = agaric_engine::loro::registry::LoroEngineRegistry::new();
    agaric_engine::loro::snapshot::rehydrate_registry(&pool, &registry, "dev-mine")
        .await
        .unwrap();
    assert_eq!(
        registry.spaces_containing("PAGEPEER"),
        [agaric_store::space::SpaceId::from_trusted("SPACESNAP")],
        "the boot after the recovery still has the peer's page"
    );
}

/// A space no snapshot pass has saved is its `loro_doc_delta` rows alone. A
/// vault that boots from its saved rows rebuilds a lost `blocks` table from
/// them; one that does not is refused, since its boot would delete the rows.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_lost_blocks_table_comes_back_from_delta_rows_alone() {
    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("vault.db");
    let pool = init_pool(&db_path).await.unwrap();
    let mut engine = agaric_engine::loro::engine::LoroEngine::with_peer_id("dev-mine").unwrap();
    insert_delta_of(&pool, "SPACEROWS", &mut engine, |engine| {
        engine
            .apply_create_block("PAGEROWS", "page", "in a row", None, 0)
            .unwrap();
    })
    .await;
    sqlx::query("DROP TABLE blocks")
        .execute(&pool)
        .await
        .unwrap();
    let no_marker = ensure_blocks_table_exists(&pool).await.unwrap_err();
    assert!(
        no_marker.to_string().contains("1.0.10"),
        "rows boot does not read: {no_marker}"
    );

    agaric_engine::loro::delta::set_boots_from_saved_rows(&pool, true)
        .await
        .unwrap();
    pool.close().await;
    let reopened = init_pool(&db_path).await;
    let pool = reopened.expect("rows boot reads rebuild the table");
    assert_eq!(block_ids(&pool).await, ["PAGEROWS"]);
}

/// A sync import reaches the engine before its projection commits. A kill
/// there leaves the blob in `loro_sync_inbox`, and a local write made on top
/// of the import leaves a `loro_doc_delta` row that depends on it. After a
/// `blocks` table lost in that state is rebuilt, the boot that follows brings
/// back what the rebuild could not read: the peer's block and the local one
/// both have their text.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_lost_blocks_table_with_rows_written_on_an_inbox_blob_loses_no_text() {
    use crate::commands::tests::common::{DEV, settle};
    use crate::materializer::Materializer;
    use agaric_engine::loro::delta::set_boots_from_saved_rows;

    const FROM_PEER: &str = "01HZ00000000000000007581PR";

    let dir = TempDir::new().unwrap();
    let db_path = dir.path().join("vault.db");
    let pool = init_pool(&db_path).await.unwrap();
    let mat = Materializer::new(pool.clone());
    crate::spaces::bootstrap::bootstrap_spaces(&pool, DEV, &mat)
        .await
        .unwrap();
    let page = crate::commands::create_page_in_space_inner(
        &pool,
        DEV,
        &mat,
        None,
        "a page".into(),
        crate::spaces::SPACE_PERSONAL_ULID.into(),
    )
    .await
    .unwrap();
    settle(&mat).await;
    let registry = &mat.loro_state().registry;
    agaric_engine::loro::snapshot::save_all_engines(&pool, registry).await;
    // As boot recovery leaves a vault whose every op is applied.
    set_boots_from_saved_rows(&pool, true).await.unwrap();

    let personal = agaric_store::space::SpaceId::from_trusted(crate::spaces::SPACE_PERSONAL_ULID);
    let (snapshot, before_the_peer) = registry
        .with_engine(&personal, DEV, |engine| {
            (engine.export_snapshot().unwrap(), engine.version_vector())
        })
        .unwrap();
    let mut peer = agaric_engine::loro::engine::LoroEngine::with_peer_id("dev-peer").unwrap();
    peer.import(&snapshot).unwrap();
    peer.apply_create_block(
        FROM_PEER,
        "content",
        "a peer's text",
        Some(page.as_str()),
        0,
    )
    .unwrap();
    let blob = peer.export_update_since(&before_the_peer).unwrap();
    // The import's write-ahead row, then the import, and a kill before its
    // projection commits.
    sqlx::query("INSERT INTO loro_sync_inbox (space_id, bytes, created_at) VALUES (?, ?, 0)")
        .bind(personal.as_str())
        .bind(&blob)
        .execute(&pool)
        .await
        .unwrap();
    registry
        .with_engine(&personal, DEV, |engine| engine.import(&blob))
        .unwrap()
        .unwrap();
    let local = crate::commands::create_block_inner(
        &pool,
        DEV,
        &mat,
        "content".into(),
        "written after the import".into(),
        Some(page.clone()),
        None,
    )
    .await
    .unwrap()
    .id;
    mat.settle_background().await.unwrap();

    sqlx::query("DROP TABLE blocks")
        .execute(&pool)
        .await
        .unwrap();
    mat.shutdown();
    pool.close().await;

    let pool = init_pool(&db_path).await.unwrap();
    let mat = Materializer::new(pool.clone());
    let registry = &mat.loro_state().registry;
    agaric_engine::loro::snapshot::rehydrate_registry(&pool, registry, DEV)
        .await
        .unwrap();
    agaric_sync::recovery::reset_recovery_guard();
    let report = agaric_sync::recovery::recover_at_boot(&pool, DEV, &mat, registry)
        .await
        .unwrap();
    assert_eq!(report.replay_errors, Vec::<String>::new());
    settle(&mat).await;

    let mut children: Vec<(String, String)> =
        sqlx::query_as("SELECT id, content FROM blocks WHERE parent_id = ? AND deleted_at IS NULL")
            .bind(page.as_str())
            .fetch_all(&pool)
            .await
            .unwrap();
    children.sort();
    let mut expected = vec![
        (FROM_PEER.to_owned(), "a peer's text".to_owned()),
        (
            local.as_str().to_owned(),
            "written after the import".to_owned(),
        ),
    ];
    expected.sort();
    assert_eq!(
        children, expected,
        "the peer's block and the local one, each with its text"
    );
    mat.shutdown();
}

/// A Personal doc saved before Personal's block joined it still comes back
/// with the space: the reprojection gives it the block from its genesis.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_seeded_doc_saved_without_its_block_comes_back_with_it_7457() {
    const PAGE: &str = "01HZ0000000000000000007457";
    let (pool, _dir) = test_pool().await;
    let mut engine = agaric_engine::loro::engine::LoroEngine::with_peer_id("dev-7457").unwrap();
    engine
        .apply_create_block(PAGE, "page", "a page", None, 0)
        .unwrap();
    sqlx::query("DELETE FROM loro_doc_state")
        .execute(&pool)
        .await
        .unwrap();
    insert_snapshot(
        &pool,
        crate::spaces::SPACE_PERSONAL_ULID,
        engine.export_snapshot().unwrap(),
    )
    .await;
    sqlx::query("DROP TABLE blocks")
        .execute(&pool)
        .await
        .unwrap();

    assert!(ensure_blocks_table_exists(&pool).await.unwrap());
    assert!(reproject_blocks_from_engine(&pool).await.unwrap());

    let personal: Option<String> = sqlx::query_scalar("SELECT content FROM blocks WHERE id = ?")
        .bind(crate::spaces::SPACE_PERSONAL_ULID)
        .fetch_optional(&pool)
        .await
        .unwrap();
    assert_eq!(personal.as_deref(), Some("Personal"));
    let space: Option<String> = sqlx::query_scalar("SELECT space_id FROM blocks WHERE id = ?")
        .bind(PAGE)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(space.as_deref(), Some(crate::spaces::SPACE_PERSONAL_ULID));
}
