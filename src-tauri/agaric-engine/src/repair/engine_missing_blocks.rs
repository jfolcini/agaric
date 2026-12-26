//! Repair 5 — live blocks the engine does not hold.
//!
//! Older builds' boot replayed the last session onto engines that already
//! held it, and that replay could leave a block's engine node under a parent
//! SQL had moved it out of. Purging that parent then took the node with it,
//! while SQL kept the block live: it reaches no peer, and an engine-first
//! recovery loses it.
//!
//! The op log already holds every op of such a block, and no new op can
//! reach the engine: a `CreateBlock` collides with the row and a `MoveBlock`
//! finds no node to move. So the repair is engine hydration from the block's
//! rows, the shape a space block is seeded with
//! ([`crate::apply::loro_apply::hydrate_space_block_into_own_engine`]): no
//! op, and no SQL write beyond the dense positions the seed reprojects.
//!
//! #6525 added a second population: a block created here under a peer's page
//! while this device's engine lacked that page (a sync import the process did
//! not live to save) was applied to SQL only, and nothing replays it.
//!
//! Only blocks this device created are hydrated. A peer's block the engine
//! lacks arrives through sync; seeded from SQL it would be a second node,
//! under this device's peer id, beside the peer's own.

use crate::loro::doc_key::doc_of;
use std::collections::{BTreeSet, HashSet};

use agaric_core::error::AppError;
use agaric_core::ulid::BlockId;
use agaric_store::space::SpaceId;

use crate::apply::loro_apply::{SeedRank, hydrate_page_subtree_into_engine};
use crate::loro::doc_key::DocKey;
use crate::loro::shared::LoroState;

/// A live block the engine does not hold.
struct Missing {
    space_id: String,
    block_id: String,
    page_id: String,
}

/// Hydrate every live block of a space this device created that the engine
/// does not hold, under the parent SQL shows. Does nothing without an engine.
/// Returns how many blocks it hydrated.
///
/// A block whose parent the engine lacks stays out: its parent is a peer's
/// block still to arrive, and without it the node would sit at the doc's root.
pub async fn hydrate_engine_missing_blocks(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    state: &LoroState,
    device_id: &str,
) -> Result<usize, AppError> {
    let missing = missing_live_blocks(tx, state, device_id).await?;
    let missing = with_a_local_create_op(tx, missing).await?;
    let only: HashSet<String> = missing.iter().map(|m| m.block_id.clone()).collect();
    let pages: BTreeSet<(&str, &str)> = missing
        .iter()
        .map(|m| (m.space_id.as_str(), m.page_id.as_str()))
        .collect();
    for (space_id, page_id) in pages {
        let engines = (&state.registry, &state.revert);
        let (page, space) = (
            BlockId::from_trusted(page_id),
            SpaceId::from_trusted(space_id),
        );
        hydrate_page_subtree_into_engine(
            tx,
            engines,
            device_id,
            &page,
            &doc_of(&space),
            SeedRank::Sql { only: &only },
            None,
        )
        .await?;
        if only.contains(page_id) {
            let mut guard =
                state
                    .registry
                    .for_doc_recording(&doc_of(&space), device_id, &state.revert)?;
            let engine = guard.engine_mut();
            if engine.contains_block(page_id) {
                // When it was put there is not known: any move is later.
                engine.place_in_space(page_id, space_id, 0)?;
            }
        }
    }

    let hydrated = missing
        .iter()
        .filter(|m| state.registry.holds_block(&m.block_id))
        .count();
    if hydrated < missing.len() {
        tracing::warn!(
            left = missing.len() - hydrated,
            "engine hydration left blocks whose parent the engine lacks (#6525)"
        );
    }
    Ok(hydrated)
}

async fn missing_live_blocks(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    state: &LoroState,
    device_id: &str,
) -> Result<Vec<Missing>, AppError> {
    let rows = sqlx::query!(
        r#"SELECT b.id AS "id!: String",
                  COALESCE(b.page_id, b.id) AS "page_id!: String",
                  COALESCE(b.space_id, p.space_id) AS "space_id!: String"
           FROM blocks b
           LEFT JOIN blocks p ON p.id = b.page_id AND p.deleted_at IS NULL
           WHERE b.deleted_at IS NULL
             AND COALESCE(b.space_id, p.space_id) IS NOT NULL"#,
    )
    .fetch_all(&mut **tx)
    .await?;
    let doc_key = DocKey::vault();
    if !state.registry.doc_keys().contains(&doc_key) {
        return Ok(Vec::new());
    }
    let mut guard = state.registry.for_doc(&doc_key, device_id)?;
    let engine = guard.engine_mut();
    Ok(rows
        .into_iter()
        .filter(|row| !engine.contains_block(&row.id))
        .map(|row| Missing {
            space_id: row.space_id,
            block_id: row.id,
            page_id: row.page_id,
        })
        .collect())
}

/// The blocks of `missing` with a `create_block` op this device authored.
async fn with_a_local_create_op(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    mut missing: Vec<Missing>,
) -> Result<Vec<Missing>, AppError> {
    if missing.is_empty() {
        return Ok(missing);
    }
    let ids = serde_json::to_string(&missing.iter().map(|m| &m.block_id).collect::<Vec<_>>())?;
    let local: HashSet<String> = sqlx::query_scalar!(
        r#"SELECT block_id AS "block_id!: String" FROM op_log
           WHERE op_type = 'create_block' AND is_replicated = 0
             AND block_id IN (SELECT value FROM json_each(?))"#,
        ids,
    )
    .fetch_all(&mut **tx)
    .await?
    .into_iter()
    .collect();
    missing.retain(|m| local.contains(&m.block_id));
    Ok(missing)
}
