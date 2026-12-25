//! The steps of `two_device_move_proptest` that put things in the Trash, take
//! them out of it, empty it, and undo or redo several at once.

#![cfg(test)]

use proptest::prelude::*;

use super::two_device_move_tests::Device;
use agaric_core::error::{AppError, ValidationCode};
use agaric_core::ulid::BlockId;
use agaric_store::op::OpRef;

/// With nothing to take back out, or to redo, it puts a block in, or undoes.
/// `block` counts through what the device shows in the place named: its live
/// blocks, or its Trash with the pages in it.
#[derive(Debug, Clone)]
pub(super) enum TrashStep {
    Page {
        page: usize,
    },
    Several {
        blocks: Vec<usize>,
    },
    Restore {
        block: usize,
    },
    RestoreSeveral {
        blocks: Vec<usize>,
    },
    RestoreAll,
    Redo,
    /// What was done on the page in the device's last ops, in one go.
    UndoSeveral {
        page: usize,
        steps: i64,
    },
    /// The page as it was after one of the device's own ops, counted back.
    BackTo {
        page: usize,
        ops: i64,
    },
    Purge {
        block: usize,
    },
    Empty,
}

fn several() -> impl Strategy<Value = Vec<usize>> {
    prop::collection::vec(0..6_usize, 1..=3)
}

/// All but those that delete for good.
pub(super) fn a_trash_step() -> impl Strategy<Value = TrashStep> {
    let block = || 0..6_usize;
    prop_oneof![
        2 => (0..2_usize).prop_map(|page| TrashStep::Page { page }),
        1 => several().prop_map(|blocks| TrashStep::Several { blocks }),
        3 => block().prop_map(|block| TrashStep::Restore { block }),
        1 => several().prop_map(|blocks| TrashStep::RestoreSeveral { blocks }),
        1 => Just(TrashStep::RestoreAll),
        3 => Just(TrashStep::Redo),
        2 => (0..2_usize, 2..=4_i64)
            .prop_map(|(page, steps)| TrashStep::UndoSeveral { page, steps }),
        2 => (0..2_usize, 1..=5_i64).prop_map(|(page, ops)| TrashStep::BackTo { page, ops }),
    ]
}

pub(super) fn a_purge() -> impl Strategy<Value = TrashStep> {
    prop_oneof![
        2 => (0..6_usize).prop_map(|block| TrashStep::Purge { block }),
        1 => Just(TrashStep::Empty),
    ]
}

/// Those of `picks` that name one of `among`, each once.
fn picked(among: &[BlockId], picks: &[usize]) -> Vec<BlockId> {
    let mut found: Vec<BlockId> = Vec::new();
    for pick in picks {
        if let Some(block) = among.get(pick % among.len().max(1))
            && !found.contains(block)
        {
            found.push(block.clone());
        }
    }
    found
}

/// Refused is no failure: what it would change has changed since.
fn done_or_refused<T>(what: &str, result: Result<T, AppError>) {
    match result {
        Ok(_)
        | Err(
            AppError::Validation { .. }
            | AppError::InvalidOperation(_)
            | AppError::NotFound(_)
            | AppError::NonReversible { .. },
        ) => {}
        Err(e) => panic!("{what}: {e}"),
    }
}

/// A page kept in the Trash has the title of the page deleted for good, which
/// a device shows until its pull is complete.
fn back_or_title_taken<T>(result: Result<T, AppError>) {
    match result {
        Ok(_)
        | Err(AppError::Validation {
            code: Some(ValidationCode::DuplicatePageTitle),
            ..
        }) => {}
        Err(e) => panic!("restore: {e}"),
    }
}

async fn live_page(dev: &Device, page: &BlockId) -> bool {
    dev.row(page).await.is_some() && !dev.trashed(page).await
}

impl TrashStep {
    /// Whether it undoes or redoes, a drag it may be.
    pub(super) fn may_drag(&self) -> bool {
        matches!(
            self,
            Self::Redo | Self::UndoSeveral { .. } | Self::BackTo { .. }
        )
    }

    /// Run it on `dev`, which had written `before` ops when the test began and
    /// shows `live` blocks and pages.
    pub(super) async fn run(&self, dev: &Device, before: i64, pages: &[BlockId], live: &[BlockId]) {
        let trashed = dev.trashed_ids().await;
        let (pool, id, mat) = (&dev.pool, dev.id, &dev.mat);
        match self {
            Self::Page { page } => {
                if live_page(dev, &pages[*page]).await {
                    dev.trash(&pages[*page]).await;
                }
            }
            Self::Several { blocks } => {
                let blocks = picked(live, blocks);
                if !blocks.is_empty() {
                    let gone =
                        crate::commands::delete_blocks_by_ids_inner(pool, id, mat, blocks).await;
                    gone.unwrap();
                }
            }
            Self::Restore { block } => {
                if trashed.is_empty() {
                    for block in picked(live, &[*block]) {
                        dev.trash(&block).await;
                    }
                }
                for block in picked(&trashed, &[*block]) {
                    let at = sqlx::query_scalar("SELECT deleted_at FROM blocks WHERE id = ?")
                        .bind(block.as_str())
                        .fetch_one(pool)
                        .await
                        .unwrap();
                    let back = crate::commands::restore_block_inner(pool, id, mat, block, at).await;
                    back_or_title_taken(back);
                }
            }
            Self::RestoreSeveral { blocks } => {
                let blocks = picked(&trashed, blocks);
                if !blocks.is_empty() {
                    let back =
                        crate::commands::restore_blocks_by_ids_inner(pool, id, mat, blocks).await;
                    back_or_title_taken(back);
                }
            }
            Self::RestoreAll => {
                back_or_title_taken(
                    crate::commands::restore_all_deleted_inner(pool, id, mat).await,
                );
            }
            Self::Redo => dev.try_redo(before).await,
            Self::UndoSeveral { page, steps } => {
                let since = sqlx::query_scalar(
                    "SELECT MIN(created_at) FROM (SELECT created_at FROM op_log \
                     WHERE device_id = ? AND seq > ? ORDER BY seq DESC LIMIT ?)",
                )
                .bind(id)
                .bind(before)
                .bind(steps)
                .fetch_one(pool)
                .await
                .unwrap();
                if let Some(since) = since {
                    let page = pages[*page].to_string();
                    let undone = crate::commands::undo_page_group_inner(
                        pool, id, mat, page, since, 3_600_000,
                    );
                    done_or_refused("undo of several", undone.await);
                }
            }
            Self::BackTo { page, ops } => dev.back_to(before, &pages[*page], *ops).await,
            Self::Purge { block } => {
                for block in picked(&trashed, &[*block]) {
                    crate::commands::purge_block_inner(pool, id, mat, block)
                        .await
                        .unwrap();
                }
            }
            Self::Empty => {
                crate::commands::purge_all_deleted_inner(pool, id, mat)
                    .await
                    .unwrap();
            }
        }
        mat.flush_background().await.unwrap();
    }
}

impl Device {
    /// What is in the Trash, oldest first.
    pub(super) async fn trashed_ids(&self) -> Vec<BlockId> {
        let ids: Vec<String> = sqlx::query_scalar(
            "SELECT id FROM blocks WHERE deleted_at IS NOT NULL ORDER BY deleted_at, id",
        )
        .fetch_all(&self.pool)
        .await
        .unwrap();
        ids.iter().map(|id| BlockId::from_trusted(id)).collect()
    }

    fn op(&self, seq: i64) -> OpRef {
        let device_id = self.id.to_owned();
        OpRef { device_id, seq }
    }

    /// The last op after `before` the user made or redid and has not undone.
    async fn not_undone(&self, before: i64) -> Vec<OpRef> {
        let seqs: Vec<i64> = sqlx::query_scalar(
            "SELECT o.seq FROM op_log o WHERE o.device_id = ?1 AND o.is_undo = 0 AND o.seq > ?2 \
             AND o.origin <> 'housekeeping' \
             AND NOT EXISTS (SELECT 1 FROM op_log u \
                 WHERE u.reverses_device_id = ?1 AND u.reverses_seq = o.seq) \
             ORDER BY o.seq DESC LIMIT 1",
        )
        .bind(self.id)
        .bind(before)
        .fetch_all(&self.pool)
        .await
        .unwrap();
        seqs.into_iter().map(|seq| self.op(seq)).collect()
    }

    /// Redo the last undo, unless the user has done something else since.
    async fn try_redo(&self, before: i64) {
        let undo: Option<i64> = sqlx::query_scalar(
            "SELECT MAX(u.seq) FROM op_log u WHERE u.device_id = ?1 AND u.is_undo = 1 \
             AND u.seq > ?2 \
             AND NOT EXISTS (SELECT 1 FROM op_log r \
                 WHERE r.reverses_device_id = ?1 AND r.reverses_seq = u.seq) \
             AND NOT EXISTS (SELECT 1 FROM op_log later WHERE later.device_id = ?1 \
                 AND later.seq > u.seq AND later.is_undo = 0 AND later.reverses_seq IS NULL)",
        )
        .bind(self.id)
        .bind(before)
        .fetch_one(&self.pool)
        .await
        .unwrap();
        let Some(seq) = undo else {
            return self.try_undo(before).await;
        };
        let undone_on = self.id.to_owned();
        let redone =
            crate::commands::redo_page_op_inner(&self.pool, self.id, &self.mat, undone_on, seq);
        done_or_refused("redo", redone.await);
    }

    /// Undo the last op after `before`, unless another device's write is in its way.
    pub(super) async fn try_undo(&self, before: i64) {
        let last = self.not_undone(before).await;
        let undone = crate::commands::undo_ops_inner(&self.pool, self.id, &self.mat, last).await;
        done_or_refused("undo", undone);
        self.mat.flush_background().await.unwrap();
    }

    /// Bring `page` back to how this device had it `ops` of its own ops ago.
    async fn back_to(&self, before: i64, page: &BlockId, ops: i64) {
        let target: Option<i64> = sqlx::query_scalar(
            "SELECT seq FROM op_log WHERE device_id = ? AND seq >= ? \
             ORDER BY seq DESC LIMIT 1 OFFSET ?",
        )
        .bind(self.id)
        .bind(before)
        .bind(ops)
        .fetch_optional(&self.pool)
        .await
        .unwrap();
        if let Some(seq) = target {
            let page = page.as_str().to_owned();
            let target = self.id.to_owned();
            let back = crate::commands::restore_page_to_op_inner(
                &self.pool, self.id, &self.mat, page, target, seq,
            );
            done_or_refused("back to an earlier time", back.await);
        }
    }
}
