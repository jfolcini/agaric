//! The first start of a build that keeps one document for the whole vault
//! (#7901).
//!
//! The documents of the spaces are joined ([`crate::loro::engine::join`]),
//! what the joined one shows is compared with what they showed, and it is
//! saved under its own key in one transaction. That row is the mark that the
//! vault is converted, so a kill before the commit starts over and one after
//! it has nothing left to do. The documents of the spaces stay in the database
//! under their old keys, each folded into its snapshot. Nothing reads them
//! again, and the first later start that has opened the vault from its own
//! document deletes them (`delete_space_docs`): never the start that
//! converts, and no migration, which runs before a vault is converted.

use std::collections::{BTreeMap, HashSet};

use sqlx::SqlitePool;

use super::{ImportedSpace, SavedDocs, import_saved, load_snapshot, write_snapshot_row};
use crate::loro::doc_key::DocKey;
use crate::loro::engine::{LoroEngine, MergedCopies, ReplayBlobGate};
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
        copies,
        spaces,
        folded,
    }) = join_saved_docs(pool, registry, device_id).await?
    else {
        return Ok(false);
    };
    refuse_differences(&joined, &spaces)?;
    // What was written on one is on the block it is merged into now.
    let mut unprojected = !copies.is_empty();
    joined.carry_from_copies(copies)?;
    let (put_back, mut gone) = put_back_waiting(pool, &mut joined).await?;
    unprojected |= put_back;
    let count = spaces.len();
    // The other documents are let go before the save takes its memory.
    let mut held = Vec::new();
    for (doc_key, engine) in spaces {
        let blobs = crate::loro::delta::load_inbound_blobs(pool, &doc_key).await?;
        if !blobs.is_empty() {
            held.push((doc_key, engine, blobs));
        }
    }
    if !held.is_empty() {
        // Imported, for what this device wrote on something it takes.
        let mut with = joined.fork_staging()?;
        for (doc_key, engine, blobs) in &mut held {
            join_inbound(&mut with, engine, doc_key.as_str(), blobs)?;
        }
        let brought = with.export_update_since(&joined.version_vector())?;
        drop(with);
        let delta = joined.import_with_changed_purged_tagscope(&brought)?;
        gone.extend(
            delta
                .purged
                .into_iter()
                .map(agaric_core::ulid::BlockId::into_string),
        );
        unprojected = true;
    }
    let snapshot = joined.export_snapshot()?;
    let bytes = snapshot.len();
    // Boot writes the rows of a document that it finds whole in the inbox: an
    // import that adds nothing.
    let unprojected = unprojected.then(|| Unprojected {
        document: snapshot.clone(),
        gone,
    });
    let roots = joined.children_ordered_block_ids(None)?;
    save(
        pool,
        snapshot,
        applied_through_seq,
        &roots,
        unprojected,
        folded,
    )
    .await?;
    tracing::info!(
        spaces = count,
        bytes,
        elapsed_ms = started.elapsed().as_millis(),
        "loro: joined the documents of all spaces into one (#7901)",
    );
    Ok(true)
}

/// Delete the documents the spaces had, in a vault that has its own. Returns
/// how many there were.
///
/// A vault without its own document keeps them: they are all it has. They have
/// no `loro_doc_delta` rows, which the conversion folded into them.
pub async fn delete_space_docs(pool: &SqlitePool) -> Result<u64, AppError> {
    let vault = DocKey::vault();
    let vault = vault.as_str();
    let deleted = sqlx::query!(
        "DELETE FROM loro_doc_state WHERE space_id != ?1 \
         AND EXISTS (SELECT 1 FROM loro_doc_state WHERE space_id = ?1)",
        vault,
    )
    .execute(pool)
    .await?;
    Ok(deleted.rows_affected())
}

/// What the rows lack of a document, and the blocks they have too many.
struct Unprojected {
    document: Vec<u8>,
    gone: Vec<String>,
}

/// The documents of the spaces and what they make together.
struct Joined {
    engine: LoroEngine,
    copies: MergedCopies,
    spaces: Vec<(DocKey, LoroEngine)>,
    /// The documents that had more than their snapshot, whole.
    folded: Vec<(DocKey, Vec<u8>)>,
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
        copies: MergedCopies::default(),
        spaces: Vec::with_capacity(imported.len()),
        folded: Vec::new(),
    };
    for ImportedSpace {
        doc_key,
        mut engine,
        needs_index,
        from_deltas,
        ..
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
        joined
            .engine
            .join_space(doc_key.as_str(), &doc, &loro::VersionVector::default())?;
        // Copies of a page within one document, from two devices that each moved
        // it there. Merged here too, or the documents would not compare, but not
        // before the join: what was written on them goes over there.
        engine.merge_twins()?;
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
    joined.copies = joined.engine.finish_join()?;
    Ok(Some(joined))
}

/// The one document of a vault that is not converted yet, for reading only:
/// recovery rebuilds a lost `blocks` table before the conversion runs.
pub async fn joined_for_recovery(pool: &SqlitePool) -> Result<Option<LoroEngine>, AppError> {
    let joined = join_saved_docs(pool, &LoroEngineRegistry::new(), "recovery").await?;
    Ok(joined.map(|joined| joined.engine))
}

/// Where migration 0145 left the blocks that waited for the end of a sync: of
/// each, whether it is to be kept, and whether something this device wrote on
/// it was still to go to the document that has it now.
const WAITING_KEY: &str = "conversion.waiting_blocks";

/// Put the blocks that waited for the end of a sync back in the document, as
/// their rows have them ([`LoroEngine::put_back`]). Returns whether there were
/// any, and those that are gone.
async fn put_back_waiting(
    pool: &SqlitePool,
    joined: &mut LoroEngine,
) -> Result<(bool, Vec<String>), AppError> {
    let waiting = sqlx::query_scalar!("SELECT value FROM app_settings WHERE key = ?", WAITING_KEY)
        .fetch_optional(pool)
        .await?;
    let Some(waiting) = waiting else {
        return Ok((false, Vec::new()));
    };
    let waiting: BTreeMap<String, (i64, i64)> = serde_json::from_str(&waiting)?;
    let of = |which: fn(&(i64, i64)) -> i64| {
        let those = waiting.iter().filter(move |(_, is)| which(is) != 0);
        those.map(|(id, _)| id.as_str())
    };
    let written = of(|(_, written)| *written).collect::<HashSet<_>>();
    joined.carry_from_waiting(&written)?;
    let edited = of(|(edited, _)| *edited).collect();
    let written = &written | &edited;
    let ids: Vec<&str> = waiting.keys().map(String::as_str).collect();
    let mut conn = pool.acquire().await?;
    let (rows, ranks) = crate::apply::loro_apply::read_rows_to_put_back(&mut conn, &ids).await?;
    Ok((true, joined.put_back(&rows, &edited, &written, &ranks)?))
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
             would have come out different ({}). Your notes are as they were. Report this. To go \
             back to the version you had before, first put the copy of the vault from before \
             the update in its place.",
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
        // Boot would not have imported it either. The peer sends it again.
        if !matches!(gate, ReplayBlobGate::Accept { .. }) {
            tracing::warn!(space, ?gate, "loro: an inbound change stays behind (#7901)");
        } else if let Err(error) = engine.import(blob) {
            tracing::warn!(space, %error, "loro: an inbound change does not read (#7901)");
        }
    }
    joined.join_space(space, &doc, &since)
}

async fn save(
    pool: &SqlitePool,
    snapshot: Vec<u8>,
    applied_through_seq: i64,
    roots: &[String],
    unprojected: Option<Unprojected>,
    folded: Vec<(DocKey, Vec<u8>)>,
) -> Result<(), AppError> {
    let key = DocKey::vault();
    // allow-raw-tx: engine persistence (`loro_doc_*`, `loro_sync_*`); no op_log write.
    let mut tx = agaric_store::db::begin_immediate_logged(pool, "loro_convert").await?;
    for (doc_key, whole) in folded {
        write_snapshot_row(&mut tx, &doc_key, whole, applied_through_seq, i64::MAX).await?;
    }
    write_snapshot_row(&mut tx, &key, snapshot, applied_through_seq, 0).await?;
    // Each space ranked its own.
    crate::loro::projection::reproject_dense_positions(&mut tx, roots).await?;
    // Joined, or for the peer to send again.
    sqlx::query!("DELETE FROM loro_sync_inbox")
        .execute(&mut **tx)
        .await?;
    sqlx::query!("DELETE FROM loro_sync_quarantine")
        .execute(&mut **tx)
        .await?;
    let (space, now) = (key.as_str(), agaric_store::db::now_ms());
    sqlx::query!("DELETE FROM app_settings WHERE key = ?", WAITING_KEY)
        .execute(&mut **tx)
        .await?;
    if let Some(Unprojected { document, gone }) = unprojected {
        let gone = serde_json::to_string(&gone)?;
        sqlx::query!(
            "INSERT INTO loro_sync_inbox (space_id, bytes, purged_ids, created_at) \
             VALUES (?, ?, ?, ?)",
            space,
            document,
            gone,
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
        home.write_and_leave_format_1();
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

    async fn set_the_inbox_aside(pool: &SqlitePool) {
        sqlx::query(
            "INSERT INTO loro_sync_quarantine \
                 (inbox_id, space_id, bytes, declared_end_vv, last_reason, unresolved_boots, \
                  first_seen_at_ms, quarantined_at_ms) \
             SELECT id, space_id, bytes, '[]', 'test', 3, 0, 0 FROM loro_sync_inbox",
        )
        .execute(pool)
        .await
        .unwrap();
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
    async fn the_documents_of_the_spaces_go_once_the_vault_has_its_own_7967() {
        let (pool, _dir) = vault().await;
        let before = kept(&pool, false).await;
        assert_eq!(before.len(), 3, "two documents, one with a row since");
        assert_eq!(delete_space_docs(&pool).await.unwrap(), 0);
        assert_eq!(kept(&pool, false).await, before, "they are all it has");

        assert!(convert(&pool).await.unwrap());
        let joined = kept(&pool, true).await;
        assert_eq!(delete_space_docs(&pool).await.unwrap(), 2);

        assert_eq!(kept(&pool, false).await, Vec::new());
        assert_eq!(kept(&pool, true).await, joined, "its own, as it was");
        assert_eq!(shown(&converted(&pool).await), everything());
        assert_eq!(delete_space_docs(&pool).await.unwrap(), 0, "once");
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
        let mut all = everything();
        all.insert(1, (FAR.to_owned(), "far".to_owned()));
        assert_eq!(shown(&engine), all);
        // What adds nothing has boot write the rows of all of the document.
        let changed = engine.import_with_changed_blocks(&joined[0].2).unwrap();
        assert!(changed.is_empty(), "{changed:?}");
        assert_eq!(purged_at_boot(&pool).await, Vec::<String>::new());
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
        set_the_inbox_aside(&pool).await;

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

    /// Neither one that waits nor one that boot had set aside.
    #[tokio::test]
    async fn a_change_that_does_not_read_stops_no_start_7901() {
        let (pool, _dir) = vault().await;
        sqlx::query(
            "INSERT INTO loro_sync_inbox (space_id, bytes, created_at) VALUES (?, x'00', 0)",
        )
        .bind(HOME)
        .execute(&pool)
        .await
        .unwrap();
        set_the_inbox_aside(&pool).await;

        assert!(convert(&pool).await.unwrap());

        assert_eq!(shown(&converted(&pool).await), everything());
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

    const NEW: &str = "01HZ0000000000000000000B04";

    fn old(device: &str) -> LoroEngine {
        LoroEngine::with_peer_id(device).unwrap().of_one_space()
    }

    /// The page and the block below it, in Personal on this device and on the
    /// other one, whose document it is.
    fn synced() -> (LoroEngine, LoroEngine) {
        let (mut own, mut peer) = (old(DEVICE), old("device-2"));
        own.apply_create_block(PAGE, "page", "plans", None, 0)
            .unwrap();
        own.apply_create_block(LATER, "content", "later", Some(PAGE), 0)
            .unwrap();
        own.apply_set_property(LATER, "stage", Some("first"))
            .unwrap();
        peer.import(&own.export_snapshot().unwrap()).unwrap();
        (own, peer)
    }

    fn note(engine: &LoroEngine, block: &str, key: &str, value: impl Into<loro::LoroValue>) {
        let doc = engine.doc_handle();
        let tree = doc.get_tree("blocks_tree");
        let page = |node: &loro::TreeID| {
            let id = tree.get_meta(*node).unwrap().get("block_id");
            let id = id.and_then(|id| id.into_value().ok());
            id == Some(block.into()) && tree.is_node_deleted(node) == Ok(false)
        };
        let node = tree.nodes().into_iter().find(page).unwrap();
        tree.get_meta(node).unwrap().insert(key, value).unwrap();
        doc.commit();
    }

    /// `home`'s device moves the page to Work, as format 10 did. Returns the
    /// document of Work.
    fn moved(home: &mut LoroEngine) -> LoroEngine {
        let mut work = old("device-2");
        work.apply_create_block(PAGE, "page", "plans", None, 0)
            .unwrap();
        work.apply_create_block(LATER, "content", "later", Some(PAGE), 0)
            .unwrap();
        work.apply_set_property(LATER, "stage", Some("first"))
            .unwrap();
        let saw = loro::LoroValue::from(home.version_vector());
        let saw = std::collections::HashMap::from([(HOME.to_owned(), saw)]);
        note(&work, PAGE, "moved_at", 9);
        note(&work, LATER, "moved_at", 9);
        note(&work, PAGE, "move_saw", saw);
        note(home, PAGE, "left_at", 9);
        home.remove_block(PAGE);
        work
    }

    /// A vault of this device with these documents and rows, whose last sync
    /// broke off while `waiting` waited for the end of it.
    async fn cut_off(
        docs: &[(&str, &LoroEngine)],
        rows: &[(&str, &str, &str, Option<&str>)],
        waiting: &str,
    ) -> (SqlitePool, tempfile::TempDir) {
        let (pool, dir) = agaric_store::test_support::test_pool().await;
        set_boots_from_saved_rows(&pool, true).await.unwrap();
        let mut conn = pool.acquire().await.unwrap();
        for (space, engine) in docs {
            let bytes = engine.export_snapshot().unwrap();
            write_snapshot_row(&mut conn, &doc(space), bytes, 1, 0)
                .await
                .unwrap();
        }
        for (n, (id, kind, text, parent)) in rows.iter().enumerate() {
            sqlx::query(
                "INSERT INTO blocks (id, block_type, content, parent_id, position) \
                 VALUES (?, ?, ?, ?, ?)",
            )
            .bind(id)
            .bind(kind)
            .bind(text)
            .bind(parent)
            .bind(i64::try_from(n).unwrap() + 1)
            .execute(&mut *conn)
            .await
            .unwrap();
        }
        sqlx::query("INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, 0)")
            .bind(WAITING_KEY)
            .bind(waiting)
            .execute(&mut *conn)
            .await
            .unwrap();
        drop(conn);
        (pool, dir)
    }

    async fn purged_at_boot(pool: &SqlitePool) -> Vec<String> {
        let ids: Option<String> = sqlx::query_scalar("SELECT purged_ids FROM loro_sync_inbox")
            .fetch_one(pool)
            .await
            .unwrap();
        serde_json::from_str(&ids.unwrap()).unwrap()
    }

    /// 1.0 leaves nothing on a page it moves, but a page deleted for good was in
    /// the Trash.
    #[tokio::test]
    async fn a_page_an_old_version_moved_is_put_back_7901() {
        let (mut own, mut peer) = synced();
        let mut work = old("device-2");
        work.apply_create_block(PAGE, "page", "plans", None, 0)
            .unwrap();
        work.apply_create_block(LATER, "content", "later", Some(PAGE), 0)
            .unwrap();
        peer.remove_block(PAGE);
        own.import(&peer.export_snapshot().unwrap()).unwrap();
        let rows = [
            (PAGE, "page", "plans", None),
            (LATER, "content", "later", Some(PAGE)),
        ];
        let waiting = format!(r#"{{"{PAGE}":[0,0],"{LATER}":[0,0]}}"#);
        let (pool, _dir) = cut_off(&[(HOME, &own)], &rows, &waiting).await;

        assert!(convert(&pool).await.unwrap());

        let all = texts(&[(PAGE, "plans"), (LATER, "later")]);
        let mut engine = converted(&pool).await;
        assert_eq!(shown(&engine), all);
        assert_eq!(met(&mut engine, &peer, &work), all, "in its new space");
    }

    /// Both moved the page there with 1.0, which leaves two copies in the
    /// document. What was written on either since is on the one that is kept.
    #[tokio::test]
    async fn text_on_either_copy_an_old_version_left_stays_7901() {
        for writer in [0, 1] {
            let mut copies = ["device-1", "device-2"].map(|name| {
                let mut work = old(name);
                work.apply_create_block(PAGE, "page", "plans", None, 0)
                    .unwrap();
                work.apply_create_block(LATER, "content", "later", Some(PAGE), 0)
                    .unwrap();
                work
            });
            copies[writer]
                .apply_edit_via_diff_splice(LATER, "later, more")
                .unwrap();
            let [mut own, peer] = copies;
            own.import(&peer.export_snapshot().unwrap()).unwrap();
            let rows = [
                (PAGE, "page", "plans", None),
                (LATER, "content", "later, more", Some(PAGE)),
            ];
            let (pool, _dir) = cut_off(&[(WORK, &own)], &rows, "{}").await;

            assert!(convert(&pool).await.unwrap());

            let all = texts(&[(PAGE, "plans"), (LATER, "later, more")]);
            assert_eq!(shown(&converted(&pool).await), all, "by {writer}");
        }
    }

    /// Each document had its own first page. Their rows have the one order of
    /// the joined document, which later writes rank by.
    #[tokio::test]
    async fn the_pages_of_all_spaces_are_ranked_in_one_order_7901() {
        const LAST: &str = "01HZ0000000000000000000P03";
        let (mut home, mut work) = (old(DEVICE), old(DEVICE));
        for (id, at) in [(PAGE, 0), (LAST, 1)] {
            home.apply_create_block_at(id, "page", id, None, at)
                .unwrap();
        }
        work.apply_create_block_at(OTHER, "page", OTHER, None, 0)
            .unwrap();
        let rows = [PAGE, LAST, OTHER].map(|id| (id, "page", id, None));
        let (pool, _dir) = cut_off(&[(HOME, &home), (WORK, &work)], &rows, "{}").await;
        sqlx::query("UPDATE blocks SET position = 1")
            .execute(&pool)
            .await
            .unwrap();
        let registry = LoroEngineRegistry::new();

        assert!(convert_saved_docs(&pool, &registry, DEVICE).await.unwrap());

        let ranked: Vec<(String, i64)> =
            sqlx::query_as("SELECT id, position FROM blocks ORDER BY position")
                .fetch_all(&pool)
                .await
                .unwrap();
        let order = converted(&pool)
            .await
            .children_ordered_block_ids(None)
            .unwrap();
        assert_eq!(ranked, order.into_iter().zip(1..).collect::<Vec<_>>());
    }

    /// The other device's documents, joined, and what both devices show once
    /// they have met.
    fn met(own: &mut LoroEngine, home: &LoroEngine, work: &LoroEngine) -> Vec<(String, String)> {
        let mut peer = LoroEngine::with_peer_id("device-2").unwrap();
        for (space, engine) in [(HOME, home), (WORK, work)] {
            let since = loro::VersionVector::default();
            peer.join_space(space, &engine.doc_handle(), &since)
                .unwrap();
        }
        peer.finish_join().unwrap();
        for _ in 0..2 {
            let bytes = peer.export_snapshot().unwrap();
            own.import_with_changed_blocks(&bytes).unwrap();
            let bytes = own.export_snapshot().unwrap();
            peer.import_with_changed_blocks(&bytes).unwrap();
        }
        assert_eq!(shown(own), shown(&peer));
        assert_eq!(own.space_of(PAGE).as_deref(), Some(WORK));
        shown(own)
    }

    fn texts(blocks: &[(&str, &str)]) -> Vec<(String, String)> {
        let mut texts: Vec<_> = blocks
            .iter()
            .map(|(id, text)| ((*id).to_owned(), (*text).to_owned()))
            .collect();
        texts.sort();
        texts
    }

    /// The page left its document, and the sync broke off before the one it
    /// went to. The user wrote on it before that and after it.
    #[tokio::test]
    async fn a_page_between_two_documents_is_there_with_all_that_was_written_7901() {
        let (mut own, mut peer) = synced();
        let work = moved(&mut peer);
        own.apply_edit_via_diff_splice(LATER, "later, before")
            .unwrap();
        own.import(&peer.export_snapshot().unwrap()).unwrap();
        assert!(!own.contains_block(PAGE), "it is in no document");
        let rows = [
            (PAGE, "page", "plans", None),
            (LATER, "content", "later, before and after", Some(PAGE)),
            (NEW, "content", "new", Some(LATER)),
        ];
        let waiting = format!(r#"{{"{PAGE}":[0,0],"{LATER}":[1,1],"{NEW}":[1,1]}}"#);
        let (pool, _dir) = cut_off(&[(HOME, &own)], &rows, &waiting).await;
        sqlx::query(
            "INSERT INTO block_properties (block_id, key, value_text) VALUES (?, 'k', 'v')",
        )
        .bind(LATER)
        .execute(&pool)
        .await
        .unwrap();

        assert!(convert(&pool).await.unwrap());

        let mut engine = converted(&pool).await;
        let all = texts(&[
            (PAGE, "plans"),
            (LATER, "later, before and after"),
            (NEW, "new"),
        ]);
        assert_eq!(shown(&engine), all);
        assert_eq!(engine.space_of(NEW).as_deref(), Some(HOME));
        assert_eq!(purged_at_boot(&pool).await, Vec::<String>::new());
        let keys: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM app_settings WHERE key = ?")
            .bind(WAITING_KEY)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(keys, 0, "nothing waits any more");

        assert_eq!(met(&mut engine, &peer, &work), all);
        assert_eq!(engine.read_parent(NEW).unwrap().as_deref(), Some(LATER));
        let k = engine.read_property_typed(LATER, "k").unwrap();
        assert_eq!(k.and_then(|v| v.as_legacy_string()).as_deref(), Some("v"));
    }

    /// The same on a device that never wrote in a document, where the other one
    /// had typed on the page before it moved it: what the user wrote after the
    /// sync broke off goes next to that, not in its place.
    #[tokio::test]
    async fn text_typed_before_the_move_stays_on_a_page_put_back_7901() {
        for (row, written, there) in [
            ("later", 0, "later, theirs"),
            ("later", 1, "later, theirs"),
            ("later, mine", 1, "later, theirs mine"),
        ] {
            let (mut peer, _) = synced();
            let mut own = old("device-3");
            own.import(&peer.export_snapshot().unwrap()).unwrap();
            peer.apply_edit_via_diff_splice(LATER, "later, theirs")
                .unwrap();
            moved(&mut peer);
            own.import(&peer.export_snapshot().unwrap()).unwrap();
            let rows = [
                (PAGE, "page", "plans", None),
                (LATER, "content", row, Some(PAGE)),
            ];
            let waiting = format!(r#"{{"{PAGE}":[0,0],"{LATER}":[{written},{written}]}}"#);
            let (pool, _dir) = cut_off(&[(HOME, &own)], &rows, &waiting).await;
            let registry = LoroEngineRegistry::new();

            assert!(
                convert_saved_docs(&pool, &registry, "device-3")
                    .await
                    .unwrap()
            );

            let all = texts(&[(PAGE, "plans"), (LATER, there)]);
            assert_eq!(shown(&converted(&pool).await), all);
        }
    }

    /// On a device that wrote in the document it is known what the text was, so
    /// what one of them took out stays out.
    #[tokio::test]
    async fn text_taken_out_of_a_page_put_back_stays_out_7901() {
        for (row, written, theirs, there) in [
            ("lat", 1, "later", "lat"),
            ("later", 1, "lat", "lat"),
            ("later", 0, "lat", "lat"),
            ("later, mine", 1, "later, theirs", "later, theirs mine"),
        ] {
            let (mut own, mut peer) = synced();
            peer.apply_edit_via_diff_splice(LATER, theirs).unwrap();
            moved(&mut peer);
            own.import(&peer.export_snapshot().unwrap()).unwrap();
            let rows = [
                (PAGE, "page", "plans", None),
                (LATER, "content", row, Some(PAGE)),
            ];
            let waiting = format!(r#"{{"{PAGE}":[0,0],"{LATER}":[{written},{written}]}}"#);
            let (pool, _dir) = cut_off(&[(HOME, &own)], &rows, &waiting).await;

            assert!(convert(&pool).await.unwrap());

            let all = texts(&[(PAGE, "plans"), (LATER, there)]);
            assert_eq!(shown(&converted(&pool).await), all, "{row} and {theirs}");
        }
    }

    /// The page went to another space, back and away again: the last copy is
    /// put back, and the text was typed on the first.
    #[tokio::test]
    async fn text_typed_before_a_page_came_and_went_stays_7901() {
        let (mut own, mut peer) = synced();
        own.apply_edit_via_diff_splice(LATER, "later, mine")
            .unwrap();
        moved(&mut peer);
        peer.apply_create_block(PAGE, "page", "plans", None, 0)
            .unwrap();
        peer.apply_create_block(LATER, "content", "later", Some(PAGE), 0)
            .unwrap();
        moved(&mut peer);
        own.import(&peer.export_snapshot().unwrap()).unwrap();
        let rows = [
            (PAGE, "page", "plans", None),
            (LATER, "content", "later, mine", Some(PAGE)),
        ];
        let waiting = format!(r#"{{"{PAGE}":[0,0],"{LATER}":[1,1]}}"#);
        let (pool, _dir) = cut_off(&[(HOME, &own)], &rows, &waiting).await;

        assert!(convert(&pool).await.unwrap());

        let all = texts(&[(PAGE, "plans"), (LATER, "later, mine")]);
        assert_eq!(shown(&converted(&pool).await), all);
    }

    /// A page below another moved away on its own, and is back where it was.
    #[tokio::test]
    async fn a_page_put_back_is_below_the_page_it_was_below_7901() {
        let (mut own, _) = synced();
        own.apply_create_block(OTHER, "page", "below", Some(PAGE), 1)
            .unwrap();
        note(&own, OTHER, "left_at", 9);
        own.remove_block(OTHER);
        let rows = [
            (PAGE, "page", "plans", None),
            (LATER, "content", "later", Some(PAGE)),
            (OTHER, "page", "below", Some(PAGE)),
        ];
        let waiting = format!(r#"{{"{OTHER}":[0,0]}}"#);
        let (pool, _dir) = cut_off(&[(HOME, &own)], &rows, &waiting).await;

        assert!(convert(&pool).await.unwrap());

        let engine = converted(&pool).await;
        assert_eq!(engine.read_parent(OTHER).unwrap().as_deref(), Some(PAGE));
    }

    /// The document that came has the block in another place, and its row is
    /// from before. Only a block this device put somewhere goes by the row.
    #[tokio::test]
    async fn a_block_that_waited_is_where_it_was_last_put_7901() {
        for (written, below) in [(0, NEW), (1, PAGE)] {
            let (mut own, mut peer) = synced();
            let mut work = moved(&mut peer);
            work.apply_create_block(NEW, "content", "new", Some(PAGE), 0)
                .unwrap();
            work.apply_move_block(LATER, Some(NEW), 0).unwrap();
            work.apply_edit_via_diff_splice(LATER, "late").unwrap();
            own.import(&peer.export_snapshot().unwrap()).unwrap();
            let rows = [
                (PAGE, "page", "plans", None),
                (LATER, "content", "later", Some(PAGE)),
            ];
            let waiting = format!(r#"{{"{PAGE}":[0,0],"{LATER}":[{written},0]}}"#);
            let docs = [(HOME, &own), (WORK, &work)];
            let (pool, _dir) = cut_off(&docs, &rows, &waiting).await;

            assert!(convert(&pool).await.unwrap());

            let engine = converted(&pool).await;
            assert_eq!(engine.read_parent(LATER).unwrap().as_deref(), Some(below));
            let later = engine.read_block(LATER).unwrap().unwrap();
            assert_eq!(later.content, "late", "what came is newer than the row");
        }
    }

    /// Both documents came, and the sync broke off before it carried over what
    /// the user had written.
    #[tokio::test]
    async fn what_a_broken_off_sync_had_not_carried_over_is_7901() {
        let (mut own, mut peer) = synced();
        let mut work = moved(&mut peer);
        work.apply_edit_via_diff_splice(LATER, "much later")
            .unwrap();
        own.apply_edit_via_diff_splice(LATER, "later, mine")
            .unwrap();
        own.apply_set_property(LATER, "stage", Some("mine"))
            .unwrap();
        own.import(&peer.export_snapshot().unwrap()).unwrap();
        let rows = [
            (PAGE, "page", "plans", None),
            (LATER, "content", "much later", Some(PAGE)),
        ];
        let waiting = format!(r#"{{"{PAGE}":[0,0],"{LATER}":[0,1]}}"#);
        let docs = [(HOME, &own), (WORK, &work)];
        let (pool, _dir) = cut_off(&docs, &rows, &waiting).await;

        assert!(convert(&pool).await.unwrap());

        let mut engine = converted(&pool).await;
        let all = texts(&[(PAGE, "plans"), (LATER, "much later, mine")]);
        assert_eq!(shown(&engine), all);
        assert_eq!(met(&mut engine, &peer, &work), all);
        let stage = engine.read_property_typed(LATER, "stage").unwrap();
        let stage = stage.and_then(|v| v.as_legacy_string());
        assert_eq!(stage.as_deref(), Some("mine"));
    }

    /// A page the other device deleted for good, in the same state: gone, or in
    /// the Trash when this one had written on it.
    #[tokio::test]
    async fn a_page_deleted_for_good_before_the_sync_broke_off_is_gone_7901() {
        for edited in [false, true] {
            let (mut own, mut peer) = synced();
            peer.apply_delete_block(PAGE, "7").unwrap();
            peer.remove_block(PAGE);
            own.import(&peer.export_snapshot().unwrap()).unwrap();
            let rows = [
                (PAGE, "page", "plans", None),
                (LATER, "content", "later, mine", Some(PAGE)),
            ];
            let waiting = format!(r#"{{"{PAGE}":[0,0],"{LATER}":[{},0]}}"#, i64::from(edited));
            let (pool, _dir) = cut_off(&[(HOME, &own)], &rows, &waiting).await;

            assert!(convert(&pool).await.unwrap());

            let engine = converted(&pool).await;
            let mut gone = purged_at_boot(&pool).await;
            gone.sort();
            if edited {
                assert_eq!(shown(&engine), Vec::new(), "it is in the Trash");
                let later = engine.read_block(LATER).unwrap().unwrap();
                assert_eq!(later.content, "later, mine");
                assert_eq!(engine.read_deleted_at(LATER).unwrap(), Some("7".into()));
                assert_eq!(gone, Vec::<String>::new());
            } else {
                assert!(!engine.contains_block(PAGE));
                assert_eq!(gone, [LATER, PAGE]);
            }
        }
    }
}
