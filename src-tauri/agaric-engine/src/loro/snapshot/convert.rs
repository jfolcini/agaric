//! The first start of a build that keeps one document for the whole vault
//! (#7901).
//!
//! The documents of the spaces are joined ([`crate::loro::engine::join`]),
//! what the joined one shows is compared with what they showed, and it is
//! saved under its own key in one transaction. That row is the mark that the
//! vault is converted, so a kill before the commit starts over and one after
//! it has nothing left to do. The documents of the spaces stay in the database
//! under their old keys, each folded into its snapshot, and nothing reads them
//! again.

use sqlx::SqlitePool;

use super::{ImportedSpace, SavedDocs, import_saved, load_snapshot, write_snapshot_row};
use crate::loro::doc_key::DocKey;
use crate::loro::engine::{LoroEngine, ReplayBlobGate};
use crate::loro::registry::LoroEngineRegistry;
use agaric_core::error::AppError;

/// Join the saved documents of the spaces and save the result as the vault's.
/// Returns whether there was something to convert.
///
/// An error leaves the vault as it was.
pub async fn convert_saved_docs(
    pool: &SqlitePool,
    registry: &LoroEngineRegistry,
    device_id: &str,
) -> Result<bool, AppError> {
    if load_snapshot(pool, &DocKey::vault()).await?.is_some() {
        return Ok(false);
    }
    let started = std::time::Instant::now();
    let applied_through_seq = lowest_stamp(pool).await?;
    let Some(Joined {
        engine: mut joined,
        spaces,
        folded,
        unprojected,
    }) = join_saved_docs(pool, registry, device_id).await?
    else {
        return Ok(false);
    };
    refuse_differences(&joined, &spaces)?;
    let count = spaces.len();
    // The other documents are let go before the save takes its memory.
    let mut held = Vec::new();
    for (doc_key, engine) in spaces {
        let blobs = crate::loro::delta::load_inbound_blobs(pool, &doc_key).await?;
        if !blobs.is_empty() {
            held.push((doc_key, engine, blobs));
        }
    }
    let snapshot = joined.export_snapshot()?;
    let bytes = snapshot.len();
    // After the snapshot: boot projects what an import adds to the document.
    let (joining, inbound) = joined.capturing_delta(|joined| {
        for (doc_key, engine, blobs) in &mut held {
            join_inbound(joined, engine, doc_key.as_str(), blobs)?;
        }
        Ok::<_, AppError>(())
    })?;
    joining?;
    // The rows of a change that the document already held are written by a boot
    // that finds the whole document in the inbox: an import that adds nothing.
    let inbound = inbound.or_else(|| unprojected.then(|| snapshot.clone()));
    save(pool, snapshot, applied_through_seq, inbound, folded).await?;
    tracing::info!(
        spaces = count,
        bytes,
        elapsed_ms = started.elapsed().as_millis(),
        "loro: joined the documents of all spaces into one (#7901)",
    );
    Ok(true)
}

/// The documents of the spaces and what they make together.
struct Joined {
    engine: LoroEngine,
    spaces: Vec<(DocKey, LoroEngine)>,
    /// The documents that had more than their snapshot, whole.
    folded: Vec<(DocKey, Vec<u8>)>,
    /// A document was built with inbound changes no projection has written.
    unprojected: bool,
}

/// `None` for a vault without documents of the old form. Saves nothing.
async fn join_saved_docs(
    pool: &SqlitePool,
    registry: &LoroEngineRegistry,
    device_id: &str,
) -> Result<Option<Joined>, AppError> {
    let imported = import_saved(pool, registry, device_id, SavedDocs::Spaces).await?;
    let mut joined = Joined {
        engine: LoroEngine::with_peer_id_epoch(device_id, registry.peer_epoch())?,
        spaces: Vec::with_capacity(imported.len()),
        folded: Vec::new(),
        unprojected: false,
    };
    for ImportedSpace {
        doc_key,
        mut engine,
        needs_index,
        from_deltas,
        inbound,
    } in imported
    {
        if needs_index {
            engine.rebuild_index_after_import();
        }
        let doc = engine.doc_handle();
        if from_deltas {
            let whole = doc.export(loro::ExportMode::Snapshot).map_err(|e| {
                AppError::Snapshot(format!("the document of {doc_key} cannot be saved: {e}"))
            })?;
            joined.folded.push((doc_key.clone(), whole));
        }
        // Copies of a page within one document, from two devices that each moved
        // it there. Merged here, or the documents would not compare.
        engine.merge_twins()?;
        joined
            .engine
            .join_space(doc_key.as_str(), &doc, &loro::VersionVector::default())?;
        joined.unprojected |= !inbound.is_empty();
        joined.spaces.push((doc_key, engine));
    }
    // A space whose first sync broke off has a change and no document yet.
    let vault = DocKey::vault();
    let vault = vault.as_str();
    let waiting: Vec<String> = sqlx::query_scalar!(
        "SELECT DISTINCT space_id FROM loro_sync_inbox WHERE space_id != ? ORDER BY space_id",
        vault,
    )
    .fetch_all(pool)
    .await?;
    for space in waiting {
        let doc_key = DocKey::from_stored(&space);
        if joined.spaces.iter().all(|(known, _)| *known != doc_key) {
            let engine = SavedDocs::Spaces.engine(device_id, registry.peer_epoch())?;
            joined.spaces.push((doc_key, engine));
        }
    }
    if joined.spaces.is_empty() {
        return Ok(None);
    }
    joined.engine.finish_join()?;
    Ok(Some(joined))
}

/// The one document of a vault that is not converted yet, for reading only:
/// recovery rebuilds a lost `blocks` table before the conversion runs.
pub async fn joined_for_recovery(pool: &SqlitePool) -> Result<Option<LoroEngine>, AppError> {
    let joined = join_saved_docs(pool, &LoroEngineRegistry::new(), "recovery").await?;
    Ok(joined.map(|joined| joined.engine))
}

/// An error when `joined` shows anything else than the documents of `spaces`.
fn refuse_differences(
    joined: &LoroEngine,
    spaces: &[(DocKey, LoroEngine)],
) -> Result<(), AppError> {
    let mut differences = Vec::new();
    for (doc_key, engine) in spaces {
        differences.extend(joined.join_differences(doc_key.as_str(), engine)?);
    }
    if !differences.is_empty() {
        tracing::error!(
            ?differences,
            "loro: the joined document shows something else"
        );
        return Err(AppError::Snapshot(format!(
            "Agaric stopped before it changed how this vault is stored: {} of its entries \
             would have come out different ({}). Your notes are as they were. Go back to the version \
             you had before, and report this.",
            differences.len(),
            differences[0],
        )));
    }
    Ok(())
}

/// The op up to which every saved document holds this device's own: a replay
/// starts after it.
async fn lowest_stamp(pool: &SqlitePool) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar!(
        r#"SELECT COALESCE(MIN(applied_through_seq), 0) AS "lowest!: i64" FROM loro_doc_state"#
    )
    .fetch_one(pool)
    .await
}

/// Join what a sync had brought into `space` and no projection had written to
/// the rows yet.
fn join_inbound(
    joined: &mut LoroEngine,
    engine: &mut LoroEngine,
    space: &str,
    blobs: &[Vec<u8>],
) -> Result<(), AppError> {
    let doc = engine.doc_handle();
    let since = doc.oplog_vv();
    let blobs: Vec<&[u8]> = blobs.iter().map(Vec::as_slice).collect();
    for (gate, blob) in engine.gate_replay_blobs(&blobs).iter().zip(&blobs) {
        if matches!(gate, ReplayBlobGate::Accept { .. }) {
            engine.import(blob)?;
        } else {
            // Boot would not have imported it either. The peer sends it again.
            tracing::warn!(space, ?gate, "loro: an inbound change stays behind (#7901)");
        }
    }
    joined.join_space(space, &doc, &since)
}

async fn save(
    pool: &SqlitePool,
    snapshot: Vec<u8>,
    applied_through_seq: i64,
    inbound: Option<Vec<u8>>,
    folded: Vec<(DocKey, Vec<u8>)>,
) -> Result<(), AppError> {
    let key = DocKey::vault();
    // allow-raw-tx: engine persistence (`loro_doc_*`, `loro_sync_*`); no op_log write.
    let mut tx = agaric_store::db::begin_immediate_logged(pool, "loro_convert").await?;
    for (doc_key, whole) in folded {
        write_snapshot_row(&mut tx, &doc_key, whole, applied_through_seq, i64::MAX).await?;
    }
    write_snapshot_row(&mut tx, &key, snapshot, applied_through_seq, 0).await?;
    // Joined, or for the peer to send again.
    sqlx::query!("DELETE FROM loro_sync_inbox")
        .execute(&mut **tx)
        .await?;
    sqlx::query!("DELETE FROM loro_sync_quarantine")
        .execute(&mut **tx)
        .await?;
    let (space, now) = (key.as_str(), agaric_store::db::now_ms());
    if let Some(bytes) = inbound {
        sqlx::query!(
            "INSERT INTO loro_sync_inbox (space_id, bytes, created_at) VALUES (?, ?, ?)",
            space,
            bytes,
            now,
        )
        .execute(&mut **tx)
        .await?;
    }
    Ok(tx.commit().await?)
}

#[cfg(test)]
mod tests {
    use super::super::load_all_space_snapshots;
    use super::*;
    use crate::loro::delta::{insert_delta, set_boots_from_saved_rows};
    use crate::spaces::{SPACE_PERSONAL_ULID as HOME, SPACE_WORK_ULID as WORK};

    const DEVICE: &str = "device-1";
    const PAGE: &str = "01HZ0000000000000000000P01";
    const OTHER: &str = "01HZ0000000000000000000P02";
    const LATER: &str = "01HZ0000000000000000000B01";
    const VAULT: &str = "VAULT";

    /// What a vault keeps of its documents, by table and key.
    type Kept = Vec<(String, String, Vec<u8>, i64)>;

    async fn kept(pool: &SqlitePool, joined: bool) -> Kept {
        let sql = "SELECT 'state', space_id, snapshot, applied_through_seq FROM loro_doc_state \
                   UNION ALL SELECT 'delta', space_id, bytes, id FROM loro_doc_delta \
                   UNION ALL SELECT 'inbox', space_id, bytes, 0 FROM loro_sync_inbox \
                   ORDER BY 1, 2, 4";
        let mut kept: Kept = sqlx::query_as(sql).fetch_all(pool).await.unwrap();
        kept.retain(|(_, key, ..)| (key == VAULT) == joined);
        kept
    }

    fn doc(space: &str) -> DocKey {
        DocKey::from_stored(space)
    }

    /// A vault of the old form: `PAGE` in one space with a block written since
    /// the last save, `OTHER` in the second.
    async fn vault() -> (SqlitePool, tempfile::TempDir) {
        let (pool, dir) = agaric_store::test_support::test_pool().await;
        set_boots_from_saved_rows(&pool, true).await.unwrap();
        let mut home = LoroEngine::with_peer_id(DEVICE).unwrap().of_one_space();
        let mut work = LoroEngine::with_peer_id(DEVICE).unwrap().of_one_space();
        home.apply_create_block(PAGE, "page", "plans", None, 0)
            .unwrap();
        work.apply_create_block(OTHER, "page", "work", None, 0)
            .unwrap();
        let mut conn = pool.acquire().await.unwrap();
        for (space, engine, seq) in [(HOME, &home, 7), (WORK, &work, 9)] {
            let bytes = engine.export_snapshot().unwrap();
            write_snapshot_row(&mut conn, &doc(space), bytes, seq, 0)
                .await
                .unwrap();
        }
        let (_, delta) = home
            .capturing_delta(|e| e.apply_create_block(LATER, "content", "later", Some(PAGE), 0))
            .unwrap();
        insert_delta(&mut conn, &doc(HOME), &delta.unwrap())
            .await
            .unwrap();
        drop(conn);
        (pool, dir)
    }

    async fn convert(pool: &SqlitePool) -> Result<bool, AppError> {
        convert_saved_docs(pool, &LoroEngineRegistry::new(), DEVICE).await
    }

    async fn converted(pool: &SqlitePool) -> LoroEngine {
        let bytes = load_snapshot(pool, &doc(VAULT)).await.unwrap().unwrap();
        let mut engine = LoroEngine::with_peer_id(DEVICE).unwrap();
        engine.import(&bytes).unwrap();
        engine
    }

    fn shown(engine: &LoroEngine) -> Vec<(String, String)> {
        let mut shown: Vec<_> = engine
            .live_block_ids()
            .unwrap()
            .into_iter()
            .map(|id| {
                let text = engine.read_block(&id).unwrap().unwrap().content;
                (id, text)
            })
            .collect();
        shown.sort();
        shown
    }

    fn everything() -> Vec<(String, String)> {
        [(LATER, "later"), (PAGE, "plans"), (OTHER, "work")]
            .map(|(id, text)| (id.to_owned(), text.to_owned()))
            .to_vec()
    }

    #[tokio::test]
    async fn the_first_start_joins_the_saved_documents_and_keeps_them() {
        let (pool, _dir) = vault().await;

        assert!(convert(&pool).await.unwrap());

        assert_eq!(shown(&converted(&pool).await), everything());
        let old = kept(&pool, false).await;
        assert!(
            old.iter().all(|(table, ..)| table == "state"),
            "one row each"
        );
        let mut held = Vec::new();
        for (_, _, bytes, _) in &old {
            let mut engine = LoroEngine::with_peer_id(DEVICE).unwrap().of_one_space();
            engine.import(bytes).unwrap();
            held.extend(shown(&engine));
        }
        held.sort();
        assert_eq!(held, everything(), "the old documents hold what they held");
        let joined = kept(&pool, true).await;
        assert_eq!(joined.len(), 1, "one document, nothing beside it");
        assert_eq!(joined[0].3, 7, "a replay starts where the older one ends");

        assert!(!convert(&pool).await.unwrap(), "the second start");
        assert_eq!(kept(&pool, true).await, joined);
    }

    #[tokio::test]
    async fn a_new_vault_has_nothing_to_convert() {
        let (pool, _dir) = agaric_store::test_support::test_pool().await;
        assert!(!convert(&pool).await.unwrap());
        assert!(
            load_all_space_snapshots(&pool, SavedDocs::Vault)
                .await
                .unwrap()
                .is_empty()
        );
    }

    /// The commit fails, as on a full disk or in a kill.
    #[tokio::test]
    async fn a_conversion_broken_off_leaves_the_vault_and_starts_over() {
        let (pool, _dir) = vault().await;
        let before = kept(&pool, false).await;
        sqlx::query(
            "CREATE TRIGGER broken AFTER INSERT ON loro_doc_state \
             BEGIN SELECT RAISE(ABORT, 'broken off'); END",
        )
        .execute(&pool)
        .await
        .unwrap();
        assert!(convert(&pool).await.is_err());
        assert_eq!(kept(&pool, false).await, before);
        assert_eq!(kept(&pool, true).await, Vec::new());

        sqlx::query("DROP TRIGGER broken")
            .execute(&pool)
            .await
            .unwrap();
        assert!(convert(&pool).await.unwrap());
        assert_eq!(shown(&converted(&pool).await), everything());
    }

    #[tokio::test]
    async fn a_document_with_a_part_nobody_knows_stops_the_conversion() {
        let (pool, _dir) = vault().await;
        let mut odd = LoroEngine::with_peer_id("device-2").unwrap().of_one_space();
        let (_, delta) = odd
            .capturing_delta(|e| {
                e.doc_handle().get_map("notes").insert("k", 1).unwrap();
                e.doc_handle().commit();
            })
            .unwrap();
        let mut conn = pool.acquire().await.unwrap();
        insert_delta(&mut conn, &doc(WORK), &delta.unwrap())
            .await
            .unwrap();
        drop(conn);
        let before = kept(&pool, false).await;

        let err = convert(&pool).await.unwrap_err().to_string();

        assert!(err.contains("notes"), "{err}");
        assert_eq!(kept(&pool, false).await, before);
        assert_eq!(kept(&pool, true).await, Vec::new());
    }

    /// A kill between a sync's import and its rows leaves the change in the
    /// inbox: boot has to find it there again, as a change to the one document.
    #[tokio::test]
    async fn a_change_no_projection_has_written_is_boot_s_to_project() {
        const FAR: &str = "01HZ0000000000000000000B02";
        let (pool, _dir) = vault().await;
        let bytes = load_snapshot(&pool, &doc(HOME)).await.unwrap().unwrap();
        let mut peer = LoroEngine::with_peer_id("device-2").unwrap().of_one_space();
        peer.import(&bytes).unwrap();
        let (_, change) = peer
            .capturing_delta(|e| e.apply_create_block(FAR, "content", "far", Some(PAGE), 0))
            .unwrap();
        sqlx::query("INSERT INTO loro_sync_inbox (space_id, bytes, created_at) VALUES (?, ?, 0)")
            .bind(HOME)
            .bind(change.unwrap())
            .execute(&pool)
            .await
            .unwrap();

        assert!(convert(&pool).await.unwrap());

        let joined = kept(&pool, true).await;
        assert_eq!(
            joined.iter().map(|row| row.0.as_str()).collect::<Vec<_>>(),
            ["inbox", "state"]
        );
        let old = kept(&pool, false).await;
        assert!(
            old.iter().all(|(table, ..)| table == "state"),
            "joined once"
        );
        let mut engine = converted(&pool).await;
        assert_eq!(shown(&engine), everything(), "the rows do not hold it yet");
        let changed = engine.import_with_changed_blocks(&joined[0].2).unwrap();
        let changed: Vec<_> = changed.iter().map(ToString::to_string).collect();
        assert_eq!(
            changed,
            [LATER, FAR],
            "the block, and the one that made way"
        );
    }

    /// The user wrote below such a change before the kill, so the document is
    /// built with it, and its rows are still to be written.
    #[tokio::test]
    async fn a_change_the_user_wrote_below_is_boot_s_to_project_7901() {
        const FAR: &str = "01HZ0000000000000000000B02";
        const BELOW: &str = "01HZ0000000000000000000B03";
        let (pool, _dir) = vault().await;
        let bytes = load_snapshot(&pool, &doc(HOME)).await.unwrap().unwrap();
        let [mut own, mut peer] = [DEVICE, "device-2"].map(|device| {
            let mut engine = LoroEngine::with_peer_id_epoch(device, 1)
                .unwrap()
                .of_one_space();
            engine.import(&bytes).unwrap();
            engine
        });
        let (_, change) = peer
            .capturing_delta(|e| e.apply_create_block(FAR, "content", "far", Some(PAGE), 0))
            .unwrap();
        let change = change.unwrap();
        own.import(&change).unwrap();
        let (_, delta) = own
            .capturing_delta(|e| e.apply_create_block(BELOW, "content", "below", Some(FAR), 0))
            .unwrap();
        let mut conn = pool.acquire().await.unwrap();
        insert_delta(&mut conn, &doc(HOME), &delta.unwrap())
            .await
            .unwrap();
        drop(conn);
        sqlx::query("INSERT INTO loro_sync_inbox (space_id, bytes, created_at) VALUES (?, ?, 0)")
            .bind(HOME)
            .bind(change)
            .execute(&pool)
            .await
            .unwrap();

        assert!(convert(&pool).await.unwrap());

        assert_eq!(shown(&converted(&pool).await).len(), 5);
        let tables: Vec<_> = kept(&pool, true).await.into_iter().map(|r| r.0).collect();
        assert_eq!(tables, ["inbox", "state"], "boot writes its rows");
    }

    /// The first sync of a space broke off: there is no document of it yet.
    #[tokio::test]
    async fn a_change_of_a_space_without_a_document_is_joined() {
        const CLUB: &str = "01HZ0000000000000000000S03";
        const FAR: &str = "01HZ0000000000000000000P03";
        let (pool, _dir) = vault().await;
        let mut peer = LoroEngine::with_peer_id("device-2").unwrap().of_one_space();
        peer.apply_create_block(FAR, "page", "far", None, 0)
            .unwrap();
        sqlx::query("INSERT INTO loro_sync_inbox (space_id, bytes, created_at) VALUES (?, ?, 0)")
            .bind(CLUB)
            .bind(peer.export_snapshot().unwrap())
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO loro_sync_quarantine \
                 (inbox_id, space_id, bytes, declared_end_vv, last_reason, unresolved_boots, \
                  first_seen_at_ms, quarantined_at_ms) \
             SELECT id, space_id, bytes, '[]', 'test', 3, 0, 0 FROM loro_sync_inbox",
        )
        .execute(&pool)
        .await
        .unwrap();

        assert!(convert(&pool).await.unwrap());

        let joined = kept(&pool, true).await;
        let mut engine = converted(&pool).await;
        engine.import(&joined[0].2).unwrap();
        assert_eq!(engine.space_of(FAR).as_deref(), Some(CLUB));
        assert_eq!(shown(&engine).len(), 4);
        let left: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM loro_sync_quarantine")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(left, 0, "nothing of the old form is left waiting");
    }

    /// Two devices each moved the page here before they met, on a version that
    /// left both copies in the document.
    #[tokio::test]
    async fn a_document_with_two_copies_of_a_page_is_joined() {
        let (pool, _dir) = vault().await;
        let mut both = LoroEngine::with_peer_id("device-2").unwrap().of_one_space();
        for (id, kind, parent) in [(OTHER, "page", None), (LATER, "content", Some(OTHER))] {
            both.apply_create_block(id, kind, "copy", parent, 0)
                .unwrap();
        }
        let bytes = load_snapshot(&pool, &doc(WORK)).await.unwrap().unwrap();
        both.import(&bytes).unwrap();
        let mut conn = pool.acquire().await.unwrap();
        write_snapshot_row(&mut conn, &doc(WORK), both.export_snapshot().unwrap(), 9, 0)
            .await
            .unwrap();
        drop(conn);

        assert!(convert(&pool).await.unwrap());

        let ids: Vec<_> = shown(&converted(&pool).await)
            .into_iter()
            .map(|(id, _)| id)
            .collect();
        assert_eq!(ids, [LATER, PAGE, OTHER], "each once");
    }

    /// The document says itself that its page is in another space.
    #[tokio::test]
    async fn a_vault_that_would_show_something_else_is_not_converted() {
        let (pool, _dir) = vault().await;
        let mut odd = LoroEngine::with_peer_id(DEVICE).unwrap().of_one_space();
        let bytes = load_snapshot(&pool, &doc(WORK)).await.unwrap().unwrap();
        odd.import(&bytes).unwrap();
        odd.place_in_space(OTHER, HOME, 5).unwrap();
        let mut conn = pool.acquire().await.unwrap();
        write_snapshot_row(&mut conn, &doc(WORK), odd.export_snapshot().unwrap(), 9, 0)
            .await
            .unwrap();
        drop(conn);
        let before = kept(&pool, false).await;

        let err = convert(&pool).await.unwrap_err().to_string();

        assert!(err.contains(&format!("{OTHER}: its space")), "{err}");
        assert_eq!(kept(&pool, false).await, before);
        assert_eq!(kept(&pool, true).await, Vec::new());
    }

    /// The oldest document this build opens, 0.5.0's: siblings in order of a
    /// number, the tags of a block in a list, its properties in a map of their
    /// own (#7838), a time of deletion in words, a mark on every deleted block,
    /// and no version of a format.
    #[tokio::test]
    async fn a_document_of_the_oldest_format_is_joined() {
        const TAG: &str = "01HZ0000000000000000000T01";
        const TIME: &str = "2026-05-25T09:30:00Z";
        let mut old = LoroEngine::with_peer_id(DEVICE).unwrap().of_one_space();
        for (id, kind, parent, position) in [
            (PAGE, "page", None, 0),
            (OTHER, "content", Some(PAGE), 0),
            (LATER, "content", Some(PAGE), 1),
            (TAG, "tag", None, 1),
        ] {
            old.apply_create_block(id, kind, id, parent, position)
                .unwrap();
        }
        old.force_legacy_scheme_for_test(&[(OTHER, 9), (LATER, 3)]);
        old.seed_legacy_tag_list(OTHER, &[TAG, TAG]).unwrap();
        let doc = old.doc_handle();
        let properties = doc
            .get_map("block_properties")
            .insert_container(OTHER, loro::LoroMap::new())
            .unwrap();
        properties.insert("mood", "good").unwrap();
        doc.commit();
        for id in [OTHER, LATER] {
            old.apply_delete_block(id, TIME).unwrap();
        }
        let (pool, _dir) = agaric_store::test_support::test_pool().await;
        set_boots_from_saved_rows(&pool, true).await.unwrap();
        let mut conn = pool.acquire().await.unwrap();
        let bytes = old.export_snapshot_as_format(2).unwrap();
        write_snapshot_row(&mut conn, &self::doc(HOME), bytes, 1, 0)
            .await
            .unwrap();
        drop(conn);

        assert!(convert(&pool).await.unwrap());

        let mut joined = converted(&pool).await;
        let children = joined.children_ordered_block_ids(Some(PAGE)).unwrap();
        assert_eq!(children, [LATER, OTHER], "by the number");
        assert_eq!(joined.read_tags(OTHER).unwrap(), [TAG]);
        assert_eq!(
            joined.read_property_typed(OTHER, "mood").unwrap(),
            Some(crate::loro::engine::PropertyValue::Str("good".to_owned()))
        );
        for id in [OTHER, LATER] {
            let at = joined.read_deleted_at(id).unwrap();
            assert_eq!(at.as_deref(), Some(TIME));
        }
        joined
            .apply_set_property(OTHER, "mood", Some("better"))
            .unwrap();
        joined.apply_remove_tag(OTHER, TAG).unwrap();
        assert_eq!(joined.read_tags(OTHER).unwrap(), [""; 0]);
    }

    /// A vault that has not started a build whose rows alone are enough.
    #[tokio::test]
    async fn an_older_vault_is_joined_from_its_snapshots_and_replays() {
        let (pool, _dir) = vault().await;
        set_boots_from_saved_rows(&pool, false).await.unwrap();

        assert!(convert(&pool).await.unwrap());

        let shown = shown(&converted(&pool).await);
        assert_eq!(shown.len(), 2, "without the unmarked row: {shown:?}");
        let set = crate::loro::delta::boots_from_saved_rows(&pool).await;
        assert!(!set.unwrap(), "boot replays the ops past the snapshots");
    }
}
