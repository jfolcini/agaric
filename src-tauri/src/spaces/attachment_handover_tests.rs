//! A purge that would delete an attachment a live block's text still names
//! gives that block the attachment instead, under the same id: the picture
//! joined into the line above, or copied into another block, outlives the
//! block it was pasted into.

use super::bootstrap::SPACE_WORK_ULID;
use super::two_device_move_tests::{Device, met};
use agaric_core::ulid::BlockId;
use tempfile::TempDir;

/// The bytes `Device::attach` gives a file of this name.
const PICTURE: &str = "cat.png";

/// The three commands that purge. The 90-day tick calls `ByIds`.
#[derive(Clone, Copy, Debug)]
enum Purge {
    Block,
    ByIds,
    EmptyTrash,
}

impl Device {
    /// Purge `block`, already in the Trash, through `path`.
    async fn purge_through(&self, path: Purge, block: &BlockId) {
        let (pool, id, mat) = (&self.pool, self.id, &self.mat);
        match path {
            Purge::Block => {
                crate::commands::purge_block_inner(pool, id, mat, block.clone())
                    .await
                    .unwrap();
            }
            Purge::ByIds => {
                crate::commands::purge_blocks_by_ids_inner(pool, id, mat, vec![block.clone()])
                    .await
                    .unwrap();
            }
            Purge::EmptyTrash => {
                crate::commands::purge_all_deleted_inner(pool, id, mat)
                    .await
                    .unwrap();
            }
        }
        self.mat.flush_background().await.unwrap();
    }

    /// `(block, created_at, fs_path)` of the attachment's row.
    async fn attachment(&self, attachment: &BlockId) -> Option<(String, i64, String)> {
        sqlx::query_as("SELECT block_id, created_at, fs_path FROM attachments WHERE id = ?")
            .bind(attachment.as_str())
            .fetch_optional(&self.pool)
            .await
            .unwrap()
    }

    /// The block whose row holds the attachment.
    async fn owner(&self, attachment: &BlockId) -> Option<String> {
        self.attachment(attachment).await.map(|(block, ..)| block)
    }

    /// The blocks this device's `add_attachment` ops put the attachment on,
    /// oldest first.
    async fn added_to(&self, attachment: &BlockId) -> Vec<String> {
        sqlx::query_scalar(
            "SELECT block_id FROM op_log \
             WHERE op_type = 'add_attachment' AND attachment_id = ? AND device_id = ? \
             ORDER BY seq",
        )
        .bind(attachment.as_str())
        .bind(self.id)
        .fetch_all(&self.pool)
        .await
        .unwrap()
    }
}

/// A block that shows `attachment` as a picture.
fn picture(attachment: &BlockId) -> String {
    format!("joined ![cat.png](attachment:{attachment})")
}

/// The picture's line was joined into the block above and its own block went
/// to the Trash. Each purge command leaves the picture with the block above,
/// in the rows, the doc and the op log, and its bytes outlive the cleanup;
/// the file no text names goes as before.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn each_purge_gives_the_picture_to_the_live_block_that_names_it() {
    for path in [Purge::Block, Purge::ByIds, Purge::EmptyTrash] {
        let a = Device::new("device-A").await;
        let dir = TempDir::new().unwrap();
        a.mat.set_app_data_dir(dir.path().to_path_buf());
        let page = a.page("Plan", SPACE_WORK_ULID).await;
        let above = a.block(&page, "above").await;
        let pasted = a.block(&page, "").await;
        let named = a.attach(dir.path(), &pasted, PICTURE).await;
        let unnamed = a.attach(dir.path(), &pasted, "unnamed.png").await;
        let (_, _, unnamed_path) = a.attachment(&unnamed).await.unwrap();
        a.edit(&above, &picture(&named)).await;
        a.trash(&pasted).await;
        // Old enough that the cleanup takes an unreferenced file.
        crate::materializer::age_past_reap_window(&dir.path().join("attachments"));

        a.purge_through(path, &pasted).await;

        assert_eq!(
            a.owner(&named).await.as_deref(),
            Some(above.as_str()),
            "{path:?}: the row"
        );
        assert_eq!(
            a.registry()
                .find_attachment_block(named.as_str())
                .map(|(_, block)| block)
                .as_deref(),
            Some(above.as_str()),
            "{path:?}: the doc"
        );
        assert_eq!(
            a.added_to(&named).await,
            vec![pasted.as_str().to_owned(), above.as_str().to_owned()],
            "{path:?}: one add_attachment op hands it over"
        );
        assert_eq!(a.owner(&unnamed).await, None, "{path:?}: the unnamed file");
        assert!(
            !dir.path().join(&unnamed_path).exists(),
            "{path:?}: the cleanup ran and took the unnamed file's bytes"
        );
        assert_eq!(
            crate::commands::attachments::read_attachment_inner(&a.pool, dir.path(), named)
                .await
                .unwrap(),
            PICTURE.as_bytes(),
            "{path:?}: the picture's bytes"
        );
        a.mat.shutdown();
    }
}

/// Of several blocks that name the file, the live one with the lowest id gets
/// it, so two devices choose alike. A block in the Trash does not count.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_lowest_live_block_that_names_it_gets_the_file() {
    let a = Device::new("device-A").await;
    let dir = TempDir::new().unwrap();
    let page = a.page("Plan", SPACE_WORK_ULID).await;
    let pasted = a.block(&page, "").await;
    let file = a.attach(dir.path(), &pasted, PICTURE).await;
    let link = format!("see [report.pdf](attachment:{file})");
    // Lowest of all, and in the Trash.
    let in_trash = a.block(&page, &link).await;
    let written_first = a.block(&page, &link).await;
    // Written last, with an id between the two: the id decides, not the order
    // the rows were written in.
    let lowest_live = ulid::Ulid::from_string(in_trash.as_str())
        .unwrap()
        .increment()
        .unwrap()
        .to_string();
    crate::commands::create_block_inner_with_space(
        &a.pool,
        a.id,
        &a.mat,
        "content".into(),
        link.clone(),
        Some(page.clone()),
        None,
        &agaric_store::space::SpaceScope::Active(agaric_store::space::SpaceId::from_trusted(
            SPACE_WORK_ULID,
        )),
        Some(BlockId::from_trusted(&lowest_live)),
    )
    .await
    .unwrap();
    a.mat.flush_background().await.unwrap();
    a.trash(&in_trash).await;
    a.trash(&pasted).await;
    let ranked = [in_trash.as_str(), &lowest_live, written_first.as_str()];
    assert!(
        ranked.is_sorted(),
        "precondition: the Trash's ranks before the block that gets it"
    );

    a.purge_through(Purge::ByIds, &pasted).await;

    assert_eq!(a.owner(&file).await, Some(lowest_live));
    a.mat.shutdown();
}

/// The hand-over is the app's doing, not the person's: Ctrl+Z on the page
/// passes over it, and so does a restore to a point before the purge, of the
/// page or of everything. The file stays with the text that shows it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_and_a_restore_to_before_the_purge_leave_the_file_where_it_is_shown() {
    for take_back in ["undo", "restore the page", "restore everything"] {
        let a = Device::new("device-A").await;
        let dir = TempDir::new().unwrap();
        let page = a.page("Plan", SPACE_WORK_ULID).await;
        let above = a.block(&page, "above").await;
        let pasted = a.block(&page, "").await;
        let file = a.attach(dir.path(), &pasted, PICTURE).await;
        a.edit(&above, &picture(&file)).await;
        a.trash(&pasted).await;
        let before_the_purge: i64 =
            sqlx::query_scalar("SELECT MAX(seq) FROM op_log WHERE device_id = ?")
                .bind(a.id)
                .fetch_one(&a.pool)
                .await
                .unwrap();
        a.purge_through(Purge::EmptyTrash, &pasted).await;
        assert_eq!(
            a.owner(&file).await.as_deref(),
            Some(above.as_str()),
            "precondition: handed over"
        );

        let (pool, id, mat) = (&a.pool, a.id, &a.mat);
        if take_back == "undo" {
            crate::commands::undo_page_group_inner(pool, id, mat, page.to_string(), 0, 0)
                .await
                .unwrap();
        } else {
            let scope = if take_back == "restore the page" {
                page.to_string()
            } else {
                "__all__".to_owned()
            };
            crate::commands::restore_page_to_op_inner(
                pool,
                id,
                mat,
                scope,
                id.to_owned(),
                before_the_purge,
            )
            .await
            .unwrap();
        }
        a.mat.flush_background().await.unwrap();

        assert_eq!(
            a.owner(&file).await.as_deref(),
            Some(above.as_str()),
            "{take_back}"
        );
        a.mat.shutdown();
    }
}

/// After the hand-over, deleting the file and undoing that puts it back on the
/// block that got it, not on the purged one.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undoing_a_delete_after_the_hand_over_puts_the_file_back_on_its_new_block() {
    let a = Device::new("device-A").await;
    let dir = TempDir::new().unwrap();
    let page = a.page("Plan", SPACE_WORK_ULID).await;
    let above = a.block(&page, "above").await;
    let pasted = a.block(&page, "").await;
    let file = a.attach(dir.path(), &pasted, PICTURE).await;
    a.edit(&above, &picture(&file)).await;
    a.trash(&pasted).await;
    a.purge_through(Purge::EmptyTrash, &pasted).await;

    crate::commands::attachments::delete_attachment_inner(
        &a.pool,
        a.id,
        &a.mat,
        dir.path(),
        file.clone(),
    )
    .await
    .unwrap();
    assert_eq!(a.owner(&file).await, None, "precondition: deleted");
    let seq: i64 =
        sqlx::query_scalar("SELECT MAX(seq) FROM op_log WHERE op_type = 'delete_attachment'")
            .fetch_one(&a.pool)
            .await
            .unwrap();
    let delete = agaric_store::op::OpRef {
        device_id: a.id.to_owned(),
        seq,
    };
    crate::commands::revert_ops_inner(&a.pool, a.id, &a.mat, vec![delete])
        .await
        .unwrap();

    assert_eq!(a.owner(&file).await.as_deref(), Some(above.as_str()));
    a.mat.shutdown();
}

/// A page with a block the picture was pasted into and a block above it, on
/// two devices that have met.
struct Pair {
    a: Device,
    b: Device,
    _dir: TempDir,
    above: BlockId,
    pasted: BlockId,
    file: BlockId,
}

async fn pair() -> Pair {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let dir = TempDir::new().unwrap();
    let page = a.page("Plan", SPACE_WORK_ULID).await;
    let above = a.block(&page, "above").await;
    let pasted = a.block(&page, "").await;
    let file = a.attach(dir.path(), &pasted, PICTURE).await;
    met(&a, &b).await;
    Pair {
        a,
        b,
        _dir: dir,
        above,
        pasted,
        file,
    }
}

impl Pair {
    /// `device` joins the picture's line into the block above.
    async fn join_on(&self, device: &Device) {
        device.edit(&self.above, &picture(&self.file)).await;
        device.trash(&self.pasted).await;
    }

    /// Both devices hold the file on the block above, at one time.
    async fn assert_both_hold_it_on_the_block_above(&self) {
        let on_a = self.a.attachment(&self.file).await.expect("A's row");
        let on_b = self.b.attachment(&self.file).await.expect("B's row");
        assert_eq!(
            (on_a.0.as_str(), on_b.0.as_str()),
            (self.above.as_str(), self.above.as_str())
        );
        assert_eq!(on_a.1, on_b.1, "one created_at");
    }

    fn shutdown(&self) {
        self.a.mat.shutdown();
        self.b.mat.shutdown();
    }
}

/// The purge and the new owner reach the other device in one session: its row
/// moves to the block above with the path it had, and is not deleted with the
/// purged block.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_synced_hand_over_moves_the_peers_row_to_the_new_block() {
    let fx = pair().await;
    let before = fx.b.attachment(&fx.file).await.expect("B's row");
    assert_eq!(before.0, fx.pasted.as_str(), "precondition");

    fx.join_on(&fx.a).await;
    fx.a.purge_through(Purge::EmptyTrash, &fx.pasted).await;
    fx.b.pull(&fx.a).await;
    fx.a.pull(&fx.b).await;

    fx.assert_both_hold_it_on_the_block_above().await;
    let after = fx.b.attachment(&fx.file).await.unwrap();
    assert_eq!(
        after.2, before.2,
        "B's row keeps the path B holds the bytes at"
    );
    fx.shutdown();
}

/// The other device purged the block before the join reached it, so its row
/// is gone when the new owner arrives: the row comes back on the block above.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_hand_over_that_arrives_after_the_purge_brings_the_row_back() {
    let fx = pair().await;
    fx.b.trash(&fx.pasted).await;
    fx.b.purge_through(Purge::Block, &fx.pasted).await;
    assert_eq!(
        fx.b.owner(&fx.file).await,
        None,
        "precondition: B's row went"
    );

    fx.join_on(&fx.a).await;
    fx.a.purge_through(Purge::Block, &fx.pasted).await;
    fx.b.pull(&fx.a).await;
    fx.a.pull(&fx.b).await;

    fx.assert_both_hold_it_on_the_block_above().await;
    fx.shutdown();
}

/// Both devices hold the join and each purges on its own, as the 90-day
/// emptying does: both choose the block above, and after a sync they agree.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn two_devices_that_both_purge_end_alike() {
    let fx = pair().await;
    fx.join_on(&fx.a).await;
    fx.b.pull(&fx.a).await;

    fx.a.purge_through(Purge::ByIds, &fx.pasted).await;
    crate::db::distinct_now_ms();
    fx.b.purge_through(Purge::ByIds, &fx.pasted).await;
    assert_eq!(
        fx.b.added_to(&fx.file).await,
        vec![fx.above.as_str().to_owned()],
        "B hands it over itself"
    );
    fx.b.pull(&fx.a).await;
    fx.a.pull(&fx.b).await;
    fx.b.pull(&fx.a).await;

    fx.assert_both_hold_it_on_the_block_above().await;
    fx.shutdown();
}
