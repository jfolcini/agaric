//! Blocks moved to another space, and cut and pasted while another device
//! edits them (#7964).

use super::bootstrap::{SPACE_PERSONAL_ULID, SPACE_WORK_ULID};
use super::two_device_move_tests::{Device, assert_same_notes, met, settle};
use agaric_core::ulid::BlockId;

/// The live blocks of a page, as [`Device::lines`] writes them.
type Lines = Vec<String>;

impl Device {
    async fn cut(&self, blocks: &[&BlockId]) {
        crate::commands::delete_blocks_by_ids_inner(
            &self.pool,
            self.id,
            &self.mat,
            blocks.iter().map(|&id| id.clone()).collect(),
        )
        .await
        .unwrap();
        self.mat.flush_background().await.unwrap();
    }

    /// Paste what [`Device::cut`] took, below `anchor`.
    async fn paste(&self, anchor: &BlockId, cut: &[&BlockId]) -> Vec<BlockId> {
        let pasted = crate::commands::paste_blocks_inner(
            &self.pool,
            self.id,
            &self.mat,
            anchor.clone(),
            crate::commands::PasteInput::Blocks {
                text: "- a copy\n".into(),
                cut: cut.iter().map(|&id| id.clone()).collect(),
            },
            None,
        )
        .await
        .unwrap();
        self.mat.flush_background().await.unwrap();
        pasted.blocks.into_iter().map(|b| b.id).collect()
    }

    /// The live blocks under `parent`, two spaces a level.
    async fn lines(&self, parent: &BlockId) -> Lines {
        sqlx::query_scalar(
            "WITH RECURSIVE t(id, depth, position) AS (
                 SELECT id, 0, position FROM blocks WHERE parent_id = ?1 AND deleted_at IS NULL
                 UNION ALL
                 SELECT b.id, t.depth + 1, b.position FROM blocks b JOIN t ON b.parent_id = t.id
                  WHERE b.deleted_at IS NULL AND t.depth < 100
                 ORDER BY 2 DESC, 3)
             SELECT substr('        ', 1, 2 * t.depth) || b.content
               FROM t CROSS JOIN blocks b ON b.id = t.id",
        )
        .bind(parent.as_str())
        .fetch_all(&self.pool)
        .await
        .unwrap()
    }
}

/// A block moved under a page of another space is in that space, with what is
/// under it, on every device.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_moves_under_a_page_of_another_space() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let home = a.page("Home", SPACE_PERSONAL_ULID).await;
    let block = a.block(&home, "a note").await;
    let under = a.block(&block, "under it").await;
    let other = a.page("Other", SPACE_WORK_ULID).await;
    met(&a, &b).await;

    a.drag(&block, &other, 0).await;
    b.pull(&a).await;

    for device in [&a, &b] {
        assert_eq!(device.lines(&other).await, ["a note", "  under it"]);
        for id in [&block, &under] {
            assert_eq!(device.space_of(id).as_deref(), Some(SPACE_WORK_ULID));
            let (_, space) = device.row(id).await.unwrap();
            assert_eq!(space.as_deref(), Some(SPACE_WORK_ULID));
        }
    }
    assert_same_notes(&a, &b).await;
}

/// A cuts a block and pastes it on a page of another space. B, which has not
/// heard, edits it, writes under it and adds a block beside it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_another_device_wrote_on_a_cut_and_pasted_block_is_kept_7964() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let from = a.page("From", SPACE_PERSONAL_ULID).await;
    let block = a.block(&from, "a note").await;
    let kid = a.block(&block, "kid").await;
    let to = a.page("To", SPACE_WORK_ULID).await;
    let anchor = a.block(&to, "anchor").await;
    met(&a, &b).await;

    a.cut(&[&block]).await;
    assert_eq!(
        a.paste(&anchor, &[&block]).await,
        [block.clone(), kid.clone()]
    );
    b.edit(&block, "a note, longer").await;
    b.edit(&kid, "kid, longer").await;
    b.block(&block, "written under it").await;
    b.block(&from, "beside it").await;
    settle(&a, &b).await;

    for device in [&a, &b] {
        assert_eq!(
            device.lines(&to).await,
            [
                "anchor",
                "a note, longer",
                "  kid, longer",
                "  written under it"
            ]
        );
        assert_eq!(device.lines(&from).await, ["beside it"]);
    }
    assert_same_notes(&a, &b).await;
}

/// B hears of the cut, edits nothing more, and hears of the paste: the block B
/// wrote under it before the cut arrived comes back with it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_cut_that_arrives_before_its_paste_loses_nothing_7964() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let page = a.page("Page", SPACE_WORK_ULID).await;
    let block = a.block(&page, "a note").await;
    let anchor = a.block(&page, "anchor").await;
    met(&a, &b).await;

    b.block(&block, "written under it").await;
    a.cut(&[&block]).await;
    met(&a, &b).await;
    a.paste(&anchor, &[&block]).await;
    settle(&a, &b).await;

    for device in [&a, &b] {
        assert_eq!(
            device.lines(&page).await,
            ["anchor", "a note", "  written under it"]
        );
    }
    assert_same_notes(&a, &b).await;
}
