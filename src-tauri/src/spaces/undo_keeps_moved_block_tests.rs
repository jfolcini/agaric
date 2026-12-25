//! The undo of a create, and the blocks another device put under the created
//! block meanwhile (#7586).

use super::bootstrap::SPACE_PERSONAL_ULID;
use super::two_device_move_tests::{Device, assert_same_notes, met, settle};
use agaric_core::ulid::BlockId;
use agaric_store::op::OpRef;
use agaric_store::space::SpaceId;

const SPACE: [&str; 1] = [SPACE_PERSONAL_ULID];

impl Device {
    /// Drag `block` under `parent`, after the blocks it holds.
    pub(super) async fn move_under(&self, block: &BlockId, parent: &BlockId) {
        crate::commands::move_block_inner(
            &self.pool,
            self.id,
            &self.mat,
            block.clone(),
            Some(parent.clone()),
            i64::MAX,
        )
        .await
        .unwrap();
        self.mat.flush_background().await.unwrap();
    }

    /// This device's create of `block`.
    pub(super) async fn create_of(&self, block: &BlockId) -> OpRef {
        self.op_on(block, "create_block").await
    }

    /// This device's one op of `op_type` on `block`.
    async fn op_on(&self, block: &BlockId, op_type: &str) -> OpRef {
        let seq: i64 = sqlx::query_scalar(
            "SELECT seq FROM op_log WHERE block_id = ? AND op_type = ? \
             AND device_id = ? AND is_replicated = 0",
        )
        .bind(block.as_str())
        .bind(op_type)
        .bind(self.id)
        .fetch_one(&self.pool)
        .await
        .unwrap();
        OpRef {
            device_id: self.id.to_owned(),
            seq,
        }
    }

    /// Undo `op`, as Ctrl+Z does. Returns the undo's op, which a redo names.
    pub(super) async fn undo(&self, op: OpRef) -> OpRef {
        let undone = crate::commands::undo_op_inner(&self.pool, self.id, &self.mat, op)
            .await
            .unwrap();
        self.mat.flush_background().await.unwrap();
        undone.new_op_ref
    }

    /// Redo the undo `undo`. Returns the redo's op, which the next undo names.
    pub(super) async fn redo(&self, undo: OpRef) -> OpRef {
        let redone = crate::commands::redo_page_op_inner(
            &self.pool,
            self.id,
            &self.mat,
            undo.device_id,
            undo.seq,
        )
        .await
        .unwrap();
        self.mat.flush_background().await.unwrap();
        redone.new_op_ref
    }

    /// The live blocks under `parent`, in order, as the rows have them, after
    /// checking that the space's doc has the same.
    async fn children(&self, parent: &BlockId) -> Vec<String> {
        let rows: Vec<String> = sqlx::query_scalar(
            "SELECT id FROM blocks WHERE parent_id = ? AND deleted_at IS NULL \
             ORDER BY position, id",
        )
        .bind(parent.as_str())
        .fetch_all(&self.pool)
        .await
        .unwrap();
        let doc: Vec<String> = self
            .mat
            .loro_state()
            .registry
            .with_engine(&SpaceId::from_trusted(SPACE_PERSONAL_ULID), self.id, |e| {
                let live = e.live_block_ids().unwrap();
                let mut under = e.children_ordered_block_ids(Some(parent.as_str())).unwrap();
                under.retain(|id| live.contains(id));
                under
            })
            .unwrap();
        assert_eq!(
            doc, rows,
            "{}: the doc and the rows under {parent}",
            self.id
        );
        rows
    }

    /// Delete `block` by hand. Returns the time the Trash has it under.
    pub(super) async fn delete(&self, block: &BlockId) -> i64 {
        let deleted =
            crate::commands::delete_block_inner(&self.pool, self.id, &self.mat, block.clone())
                .await
                .unwrap();
        self.mat.flush_background().await.unwrap();
        deleted.deleted_at
    }

    pub(super) async fn restore(&self, block: &BlockId, deleted_at: i64) {
        crate::commands::restore_block_inner(
            &self.pool,
            self.id,
            &self.mat,
            block.clone(),
            deleted_at,
        )
        .await
        .unwrap();
        self.mat.flush_background().await.unwrap();
    }

    /// Store `from`'s op log as audit rows, as a session does beside the doc.
    pub(super) async fn receive_op_log(&self, from: &Device) {
        let ops = agaric_store::op_log::get_ops_since(
            &agaric_store::db::ReadPool(from.pool.clone()),
            from.id,
            0,
        )
        .await
        .unwrap();
        for op in &ops {
            agaric_engine::dag::ingest_replicated_record(&self.pool, op, "user")
                .await
                .unwrap();
        }
    }

    pub(super) async fn trashed(&self, block: &BlockId) -> bool {
        sqlx::query_scalar("SELECT deleted_at IS NOT NULL FROM blocks WHERE id = ?")
            .bind(block.as_str())
            .fetch_one(&self.pool)
            .await
            .unwrap()
    }

    /// What the integrity check finds between the rows, the views built from
    /// them and the docs.
    pub(super) async fn divergences(&self) -> Vec<String> {
        let today = chrono::NaiveDate::from_ymd_opt(2026, 1, 15).unwrap();
        crate::commands::reconciliation::compute_reconciliation_report_inner(
            &self.pool,
            self.mat.loro_state(),
            None,
            today,
        )
        .await
        .unwrap()
        .artefacts
        .into_iter()
        .map(|a| a.artefact)
        .collect()
    }
}

/// A few sync sessions between the two: the docs, and each other's op log.
async fn sync(a: &Device, b: &Device) {
    settle(a, b, &SPACE).await;
    a.receive_op_log(b).await;
    b.receive_op_log(a).await;
}

fn ids(blocks: &[&BlockId]) -> Vec<String> {
    blocks.iter().map(ToString::to_string).collect()
}

/// A made a block, B moved one of its own under it and wrote another there,
/// and the two synced. A's undo of the create takes A's block, with what A put
/// under it, and leaves B's two where A's block was.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_of_a_create_leaves_what_another_device_put_under_the_block_7586() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let page = a.page("Plan", SPACE_PERSONAL_ULID).await;
    let first = a.block(&page, "first").await;
    met(&a, &b, &SPACE).await;
    let moved = b.block(&page, "B's block").await;
    let new = a.block(&page, "A's new block").await;
    let own = a.block(&new, "A's own, under the new block").await;
    sync(&a, &b).await;
    let written = b.block(&new, "written under it on B").await;
    b.move_under(&moved, &new).await;
    sync(&a, &b).await;
    assert_eq!(a.children(&new).await, ids(&[&own, &written, &moved]));
    let last = a.block(&page, "last").await;

    let undo = a.undo(a.create_of(&new).await).await;
    sync(&a, &b).await;

    for dev in [&a, &b] {
        assert_eq!(
            dev.children(&page).await,
            ids(&[&first, &written, &moved, &last]),
            "{}: B's blocks are where A's block was, in their order",
            dev.id
        );
        assert!(dev.trashed(&new).await, "{}: A's block is undone", dev.id);
        assert!(dev.trashed(&own).await, "{}: with what A put in it", dev.id);
        assert_eq!(dev.divergences().await, Vec::<String>::new(), "{}", dev.id);
    }
    assert_same_notes(&a, &b, &SPACE).await;

    a.redo(undo).await;
    sync(&a, &b).await;

    for dev in [&a, &b] {
        assert_eq!(
            dev.children(&page).await,
            ids(&[&first, &written, &moved, &new, &last]),
            "{}: the redo brings A's block back, after B's",
            dev.id
        );
        assert_eq!(dev.children(&new).await, ids(&[&own]), "{}", dev.id);
        assert_eq!(dev.divergences().await, Vec::<String>::new(), "{}", dev.id);
    }
    assert_same_notes(&a, &b, &SPACE).await;
    a.mat.shutdown();
    b.mat.shutdown();
}

/// A create undone and redone is still the create: its next undo, made after
/// another device moved a block under the block, leaves that block too.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_of_a_redone_create_leaves_what_another_device_put_under_the_block_7586() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let page = a.page("Plan", SPACE_PERSONAL_ULID).await;
    met(&a, &b, &SPACE).await;
    let moved = b.block(&page, "B's block").await;
    let new = a.block(&page, "A's new block").await;
    let undo = a.undo(a.create_of(&new).await).await;
    let redo = a.redo(undo).await;
    sync(&a, &b).await;
    b.move_under(&moved, &new).await;
    sync(&a, &b).await;

    a.undo(redo).await;
    sync(&a, &b).await;

    for dev in [&a, &b] {
        assert_eq!(dev.children(&page).await, ids(&[&moved]), "{}", dev.id);
        assert!(dev.trashed(&new).await, "{}: A's block is undone", dev.id);
        assert_eq!(dev.divergences().await, Vec::<String>::new(), "{}", dev.id);
    }
    assert_same_notes(&a, &b, &SPACE).await;
    a.mat.shutdown();
    b.mat.shutdown();
}

/// What this device put under its new block goes with it: a block it made
/// there, edited since, and one it dragged there. A block the other device
/// dragged there is left, also one of this device's own and one that went
/// under a block this device made there; what lies under such a block stays
/// under it, and one the other device deleted stays in the Trash.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_of_a_create_takes_what_this_device_put_under_the_block_7586() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let page = a.page("Plan", SPACE_PERSONAL_ULID).await;
    let dragged_by_a = a.block(&page, "A's, dragged by A").await;
    let dragged_by_b = a.block(&page, "A's, dragged by B").await;
    met(&a, &b, &SPACE).await;
    let theirs = b.block(&page, "B's").await;
    let under_theirs = b.block(&theirs, "B's, under B's").await;
    sync(&a, &b).await;
    let new = a.block(&page, "A's new block").await;
    let own = a.block(&new, "A's own, under the new block").await;
    a.edit(&own, "A's own, edited").await;
    a.move_under(&dragged_by_a, &new).await;
    sync(&a, &b).await;
    b.move_under(&theirs, &own).await;
    b.move_under(&dragged_by_b, &new).await;
    let binned = b.block(&new, "B's, deleted on B").await;
    b.delete(&binned).await;
    sync(&a, &b).await;

    a.undo(a.create_of(&new).await).await;
    sync(&a, &b).await;

    for dev in [&a, &b] {
        assert_eq!(
            dev.children(&page).await,
            ids(&[&theirs, &dragged_by_b]),
            "{}: what B put there is left, in reading order",
            dev.id
        );
        assert_eq!(
            dev.children(&theirs).await,
            ids(&[&under_theirs]),
            "{}",
            dev.id
        );
        for gone in [&new, &own, &dragged_by_a, &binned] {
            assert!(
                dev.trashed(gone).await,
                "{}: {gone} is in the Trash",
                dev.id
            );
        }
        assert_eq!(dev.divergences().await, Vec::<String>::new(), "{}", dev.id);
    }
    assert_same_notes(&a, &b, &SPACE).await;
    a.mat.shutdown();
    b.mat.shutdown();
}

/// Only the undo of a create leaves blocks behind. A block restored from the
/// Trash held the other device's block before, so undoing the restore takes
/// both back.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_of_a_restore_takes_the_whole_block_back_7586() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let page = a.page("Plan", SPACE_PERSONAL_ULID).await;
    let block = a.block(&page, "A's block").await;
    met(&a, &b, &SPACE).await;
    let moved = b.block(&page, "B's block").await;
    b.move_under(&moved, &block).await;
    sync(&a, &b).await;
    let deleted_at = a.delete(&block).await;
    a.restore(&block, deleted_at).await;

    a.undo(a.op_on(&block, "restore_block").await).await;
    sync(&a, &b).await;

    for dev in [&a, &b] {
        assert_eq!(
            dev.children(&page).await,
            Vec::<String>::new(),
            "{}",
            dev.id
        );
        assert!(dev.trashed(&block).await, "{}", dev.id);
        assert!(dev.trashed(&moved).await, "{}", dev.id);
    }
    assert_same_notes(&a, &b, &SPACE).await;
    a.mat.shutdown();
    b.mat.shutdown();
}

/// A page has no place among siblings that a block could take, so the undo of
/// its create takes what the other device wrote on it to the Trash with it,
/// from where restoring the page brings it back.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_of_a_page_s_create_takes_its_blocks_to_the_trash_7586() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let page = a.page("Plan", SPACE_PERSONAL_ULID).await;
    met(&a, &b, &SPACE).await;
    let written = b.block(&page, "written on B").await;
    sync(&a, &b).await;

    a.undo(a.create_of(&page).await).await;
    sync(&a, &b).await;

    for dev in [&a, &b] {
        assert!(dev.trashed(&page).await, "{}", dev.id);
        assert!(dev.trashed(&written).await, "{}", dev.id);
        let parent: Option<String> =
            sqlx::query_scalar("SELECT parent_id FROM blocks WHERE id = ?")
                .bind(written.as_str())
                .fetch_one(&dev.pool)
                .await
                .unwrap();
        assert_eq!(
            parent.as_deref(),
            Some(page.as_str()),
            "{}: still on its page",
            dev.id
        );
    }
    assert_same_notes(&a, &b, &SPACE).await;
    a.mat.shutdown();
    b.mat.shutdown();
}

/// The Ctrl+Z after such an undo, with nothing left on the undo stack, goes by
/// the page's op log: it takes back what A did before, not the move the undo
/// made of B's block.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_next_ctrl_z_passes_over_the_moves_the_undo_made_7586() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let page = a.page("Plan", SPACE_PERSONAL_ULID).await;
    let first = a.block(&page, "first").await;
    met(&a, &b, &SPACE).await;
    let moved = b.block(&page, "B's block").await;
    let new = a.block(&page, "A's new block").await;
    sync(&a, &b).await;
    b.move_under(&moved, &new).await;
    sync(&a, &b).await;
    a.undo(a.create_of(&new).await).await;

    let undone =
        crate::commands::undo_page_group_inner(&a.pool, a.id, &a.mat, page.to_string(), 0, 0)
            .await
            .unwrap();
    a.mat.flush_background().await.unwrap();
    sync(&a, &b).await;

    let taken_back: Vec<_> = undone.iter().map(|u| u.block_id.clone()).collect();
    assert_eq!(taken_back, [Some(first.to_string())]);
    for dev in [&a, &b] {
        assert_eq!(dev.children(&page).await, ids(&[&moved]), "{}", dev.id);
        assert!(dev.trashed(&first).await, "{}", dev.id);
        assert_eq!(dev.divergences().await, Vec::<String>::new(), "{}", dev.id);
    }
    assert_same_notes(&a, &b, &SPACE).await;
    a.mat.shutdown();
    b.mat.shutdown();
}

/// B's block, moved out by one undo to under A's outer block, is still not
/// A's: the undo of the outer block's create moves it out again.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_one_undo_moved_out_is_moved_out_by_the_next_7586() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let page = a.page("Plan", SPACE_PERSONAL_ULID).await;
    let outer = a.block(&page, "A's outer block").await;
    met(&a, &b, &SPACE).await;
    let moved = b.block(&page, "B's block").await;
    let new = a.block(&outer, "A's new block").await;
    sync(&a, &b).await;
    b.move_under(&moved, &new).await;
    sync(&a, &b).await;
    a.undo(a.create_of(&new).await).await;
    sync(&a, &b).await;
    assert_eq!(a.children(&outer).await, ids(&[&moved]));

    a.undo(a.create_of(&outer).await).await;
    sync(&a, &b).await;

    for dev in [&a, &b] {
        assert_eq!(dev.children(&page).await, ids(&[&moved]), "{}", dev.id);
        assert!(dev.trashed(&outer).await, "{}", dev.id);
        assert_eq!(dev.divergences().await, Vec::<String>::new(), "{}", dev.id);
    }
    assert_same_notes(&a, &b, &SPACE).await;
    a.mat.shutdown();
    b.mat.shutdown();
}

/// The undo of a new page, or tag, takes back its space and then its create.
/// It stays undone after a sync, on both devices, and the redo brings it back.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_new_page_undone_with_its_space_stays_undone() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    met(&a, &b, &SPACE).await;
    let page = a.page("Plan", SPACE_PERSONAL_ULID).await;
    let ops = vec![
        a.op_on(&page, "set_property").await,
        a.create_of(&page).await,
    ];

    let undone = crate::commands::undo_ops_inner(&a.pool, a.id, &a.mat, ops)
        .await
        .unwrap();
    a.mat.flush_background().await.unwrap();
    b.page("B's page", SPACE_PERSONAL_ULID).await;
    a.pull(&b, &SPACE).await;
    assert!(a.trashed(&page).await, "a pull leaves the page undone");
    sync(&a, &b).await;

    for dev in [&a, &b] {
        assert!(dev.trashed(&page).await, "{}: the page is undone", dev.id);
        assert_eq!(dev.divergences().await, Vec::<String>::new(), "{}", dev.id);
    }
    assert_same_notes(&a, &b, &SPACE).await;

    for undo in undone.into_iter().rev() {
        a.redo(undo.new_op_ref).await;
    }
    sync(&a, &b).await;

    for dev in [&a, &b] {
        assert!(!dev.trashed(&page).await, "{}: and redone", dev.id);
        assert_eq!(dev.divergences().await, Vec::<String>::new(), "{}", dev.id);
    }
    assert_same_notes(&a, &b, &SPACE).await;
    a.mat.shutdown();
    b.mat.shutdown();
}
