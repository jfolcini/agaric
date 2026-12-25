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
