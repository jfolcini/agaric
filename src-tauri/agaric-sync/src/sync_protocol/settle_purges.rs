//! Carrying out what was deleted for good, once every paired device has it.

use sqlx::SqlitePool;

use agaric_core::error::AppError;
use agaric_engine::loro::registry::LoroEngineRegistry;
use agaric_engine::loro::revert::{RevertLog, RevertScope};
use agaric_store::peer_refs;

/// [`LoroEngine::settle_purges`] on every document, with what each paired
/// device last said it holds. One that never said anything holds them all up.
///
/// [`LoroEngine::settle_purges`]: agaric_engine::loro::engine::LoroEngine::settle_purges
pub async fn settle_purges(
    pool: &SqlitePool,
    registry: &LoroEngineRegistry,
) -> Result<(), AppError> {
    let mut devices = Vec::new();
    for peer in peer_refs::list_peer_refs(pool).await? {
        let Some(holds) = peer_refs::get_loro_vv_bytes(pool, &peer.peer_id).await? else {
            return Ok(());
        };
        devices.push(super::types::decode_persisted_loro_vvs(
            &holds,
            &peer.peer_id,
        ));
    }
    // allow-raw-tx: the daily job saves what it took out of the documents, no op
    let tx = agaric_store::db::begin_immediate_logged(pool, "settle_purges").await?;
    // Dropped still armed on an error, which rewinds the engines.
    let log = RevertLog::new();
    let writes = RevertScope::arm_log(&log);
    for doc in registry.doc_keys() {
        let holds: Option<Vec<Vec<u8>>> = devices
            .iter()
            .map(|docs| docs.iter().find(|held| held.space_id == doc))
            .map(|held| held.map(|held| held.vv.clone()))
            .collect();
        if let Some(holds) = holds {
            // The registry holds these documents, so this names no device.
            registry
                .for_doc_recording(&doc, "", &log)?
                .engine_mut()
                .settle_purges(&holds)?;
        }
    }
    agaric_engine::loro::delta::commit_with_deltas(tx, registry, writes.detach()).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sync_protocol::types::{SpaceVersionVector, encode_persisted_loro_vvs};
    use agaric_engine::loro::doc_key::DocKey;
    use agaric_engine::loro::engine::LoroEngine;

    const PAGE: &str = "01HZ0000000000000000000P01";

    /// The page stays in the document until the last paired device has the
    /// purge, and what goes then is saved.
    #[tokio::test]
    async fn a_purge_is_carried_out_once_every_paired_device_has_it_7901() {
        let (pool, _dir) = agaric_store::test_support::test_pool().await;
        let (registry, vault) = (LoroEngineRegistry::new(), DocKey::vault());
        let [before, after] = [false, true].map(|purge| {
            let mut guard = registry.for_doc(&vault, "dev-a").unwrap();
            let engine = guard.engine_mut();
            if purge {
                engine.apply_purge_block(PAGE).unwrap();
            } else {
                engine
                    .apply_create_block(PAGE, "page", "plans", None, 0)
                    .unwrap();
            }
            engine.version_vector()
        });
        let holds = async |peer: &str, vv: &[u8]| {
            let nothing = LoroEngine::new().version_vector();
            let said = [
                (DocKey::from_stored("OTHER"), nothing),
                (vault.clone(), vv.to_vec()),
            ]
            .map(|(space_id, vv)| SpaceVersionVector { space_id, vv });
            let mut tx = pool.begin().await.unwrap();
            peer_refs::update_loro_vv_bytes_in_tx(&mut tx, peer, &encode_persisted_loro_vvs(&said))
                .await
                .unwrap();
            tx.commit().await.unwrap();
        };
        // The marks that are left, and the rows saved.
        let settle = async || {
            settle_purges(&pool, &registry).await.unwrap();
            let mut guard = registry.for_doc(&vault, "dev-a").unwrap();
            let marks = guard.engine_mut().doc_handle().get_map("purged").len();
            drop(guard);
            let saved: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM loro_doc_delta")
                .fetch_one(&pool)
                .await
                .unwrap();
            (marks, saved)
        };

        for peer in ["dev-b", "dev-c"] {
            peer_refs::upsert_peer_ref(&pool, peer).await.unwrap();
        }
        holds("dev-b", &after).await;
        assert_eq!(settle().await, (1, 0), "dev-c never said what it holds");
        holds("dev-c", &before).await;
        assert_eq!(settle().await, (1, 0), "dev-c has not got the purge");
        holds("dev-c", &after).await;
        assert_eq!(settle().await, (0, 1));
    }
}
