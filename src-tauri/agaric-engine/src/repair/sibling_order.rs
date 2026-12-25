//! Siblings SQL orders apart from their space's Loro engine.
//!
//! A purge once left a gap in its siblings' `position`, while the engine
//! ranks them densely. An import writes the engine's rank only to the blocks
//! it changed, so over a gap that rank tied with or passed an untouched
//! sibling's, and this device showed the two in another order than every
//! other one. A purge now ranks its groups again
//! ([`crate::loro::projection::rank_purged_groups`]), in the stored order, so
//! a pair swapped before stays swapped until one of them moves.
//!
//! SQL only, with no op: the engine already holds the order every device
//! agrees on. The gaps close too, since the next import over one would swap
//! another pair.

use agaric_core::error::AppError;
use agaric_core::ulid::BlockId;

use crate::loro::engine::LoroEngine;
use crate::loro::shared::LoroState;

/// Give every block its engine's sibling rank, where SQL has it in the same
/// space and under the same parent: a block the two place apart (a page two
/// devices moved between spaces is in both docs) keeps the rank of its SQL
/// group. Returns how many it changed.
///
/// # Errors
///
/// Returns [`AppError`] if an engine cannot be read or a statement fails.
pub async fn rank_siblings_by_engine(
    conn: &mut sqlx::SqliteConnection,
    state: &LoroState,
    device_id: &str,
) -> Result<u64, AppError> {
    let mut ranked = 0;
    for doc_key in state.registry.doc_keys() {
        let ranks = serde_json::to_string(&state.registry.with_engine(
            &doc_key,
            device_id,
            |engine| engine_ranks(engine),
        )??)?;
        let space_id = doc_key.space().as_str();
        ranked += sqlx::query!(
            "UPDATE blocks SET position = v.rank \
             FROM (SELECT json_extract(value, '$[0]') AS id, \
                          json_extract(value, '$[1]') AS parent_id, \
                          json_extract(value, '$[2]') AS rank \
                   FROM json_each(?1)) AS v \
             WHERE blocks.id = v.id \
               AND blocks.space_id = ?2 \
               AND blocks.parent_id IS v.parent_id \
               AND blocks.position IS NOT v.rank",
            ranks,
            space_id,
        )
        .execute(&mut *conn)
        .await?
        .rows_affected();
    }
    Ok(ranked)
}

/// `(block, parent, rank)` of every block the engine holds, the
/// soft-deleted ones included, which keep their slot; a purged one is gone.
fn engine_ranks(engine: &LoroEngine) -> Result<Vec<(String, Option<String>, i64)>, AppError> {
    let ids = engine.live_blocks_preorder();
    let ids: Vec<&str> = ids.iter().map(BlockId::as_str).collect();
    Ok(engine
        .read_blocks_bulk(&ids)?
        .into_iter()
        .flatten()
        .map(|block| (block.block_id, block.parent_id, block.position))
        .collect())
}

#[cfg(test)]
mod tests {
    use crate::loro::doc_key::doc_of;
    use agaric_store::space::SpaceId;

    use super::super::test_support::*;
    use super::*;
    use crate::spaces::{SPACE_PERSONAL_ULID, SPACE_WORK_ULID};

    /// A page two devices moved between spaces is in both docs until the next
    /// pull settles it, and an integrity finding can have a block under another
    /// parent than its doc. Only the doc of the block's SQL space, and only
    /// where the parents agree, ranks it.
    #[tokio::test]
    async fn only_the_doc_of_a_blocks_own_group_ranks_it() {
        let (pool, _tmp) = pool_with_spaces().await;
        let state = LoroState::new();
        let (page, first, second, elsewhere) = (next_id(), next_id(), next_id(), next_id());
        for (id, parent, position) in [
            (&page, None, 1),
            (&first, Some(&page), 3),
            (&second, Some(&page), 2),
            (&elsewhere, Some(&first), 7),
        ] {
            insert(
                &pool,
                Row {
                    id,
                    block_type: if parent.is_none() { "page" } else { "content" },
                    content: "",
                    parent_id: parent.map(String::as_str),
                    page_id: Some(&page),
                    space_id: Some(SPACE_WORK_ULID),
                    position,
                },
            )
            .await;
        }
        for (space, children) in [
            (SPACE_WORK_ULID, [&elsewhere, &first, &second]),
            (SPACE_PERSONAL_ULID, [&second, &elsewhere, &first]),
        ] {
            state
                .registry
                .with_engine(&doc_of(&SpaceId::from_trusted(space)), DEV, |engine| {
                    engine.apply_create_block_at(&page, "page", "", None, 0)?;
                    for (slot, child) in children.into_iter().enumerate() {
                        engine.apply_create_block_at(child, "content", "", Some(&page), slot)?;
                    }
                    Ok::<_, AppError>(())
                })
                .unwrap()
                .unwrap();
        }

        let mut conn = pool.acquire().await.unwrap();
        let ranked = rank_siblings_by_engine(&mut conn, &state, DEV)
            .await
            .unwrap();
        drop(conn);

        let positions: Vec<(String, i64)> =
            sqlx::query_as("SELECT id, position FROM blocks WHERE page_id = ? ORDER BY id")
                .bind(&page)
                .fetch_all(&pool)
                .await
                .unwrap();
        assert_eq!(
            positions,
            vec![(page, 1), (first, 2), (second, 3), (elsewhere, 7)],
            "Work's ranks, and the block SQL has under another parent keeps its own"
        );
        assert_eq!(ranked, 2);
    }
}
