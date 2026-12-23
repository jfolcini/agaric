//! What travels with a page that moves between spaces.

use super::bootstrap::{SPACE_PERSONAL_ULID, SPACE_WORK_ULID};
use super::two_device_move_tests::{Device, assert_same_notes};
use agaric_core::ulid::BlockId;

const BOTH: [&str; 2] = [SPACE_PERSONAL_ULID, SPACE_WORK_ULID];

impl Device {
    async fn set_aliases(&self, page: &BlockId, aliases: &[&str]) {
        crate::commands::set_page_aliases_inner(
            &self.pool,
            self.id,
            &self.mat,
            page.as_str(),
            aliases.iter().map(|a| (*a).to_owned()).collect(),
        )
        .await
        .unwrap();
        self.mat.flush_background().await.unwrap();
    }

    async fn aliases(&self, page: &BlockId) -> Vec<String> {
        sqlx::query_scalar("SELECT alias FROM page_aliases WHERE page_id = ? ORDER BY alias")
            .bind(page.as_str())
            .fetch_all(&self.pool)
            .await
            .unwrap()
    }

    async fn parent(&self, block: &BlockId) -> Option<String> {
        sqlx::query_scalar("SELECT parent_id FROM blocks WHERE id = ?")
            .bind(block.as_str())
            .fetch_one(&self.pool)
            .await
            .unwrap()
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_alias_removed_while_its_page_was_away_stays_removed_7586() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let page = a.page("Moved", SPACE_WORK_ULID).await;
    a.set_aliases(&page, &["dropped", "kept"]).await;
    a.move_page(&page, SPACE_PERSONAL_ULID).await;
    a.set_aliases(&page, &["kept"]).await;
    a.move_page(&page, SPACE_WORK_ULID).await;

    b.pull(&a, &BOTH).await;

    assert_eq!(a.aliases(&page).await, ["kept"]);
    assert_eq!(
        b.aliases(&page).await,
        ["kept"],
        "what the other device reads"
    );
    assert_same_notes(&a, &b, &BOTH).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_page_that_comes_back_does_not_take_an_alias_it_gave_up_7586() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let page = a.page("Moved", SPACE_WORK_ULID).await;
    let other = a.page("Stayed", SPACE_WORK_ULID).await;
    a.set_aliases(&page, &["own", "shared"]).await;
    a.move_page(&page, SPACE_PERSONAL_ULID).await;
    a.set_aliases(&page, &["own"]).await;
    a.set_aliases(&other, &["shared"]).await;
    a.move_page(&page, SPACE_WORK_ULID).await;

    b.pull(&a, &BOTH).await;

    for device in [&a, &b] {
        assert_eq!(device.aliases(&other).await, ["shared"], "{}", device.id);
        assert_eq!(device.aliases(&page).await, ["own"], "{}", device.id);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_page_moved_from_under_another_page_is_placed_the_same_on_both_devices_7586() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let outer = a.page("Outer", SPACE_WORK_ULID).await;
    let inner = crate::commands::create_page_in_space_inner(
        &a.pool,
        a.id,
        &a.mat,
        Some(outer.to_string()),
        "Inner".to_owned(),
        SPACE_WORK_ULID.to_owned(),
    )
    .await
    .unwrap();
    a.mat.flush_background().await.unwrap();
    a.block(&inner, "text").await;
    b.pull(&a, &BOTH).await;

    a.move_page(&inner, SPACE_PERSONAL_ULID).await;
    b.pull(&a, &BOTH).await;

    assert_eq!(
        a.parent(&inner).await,
        None,
        "A: no parent in another space"
    );
    assert_eq!(
        b.parent(&inner).await,
        None,
        "B: no parent in another space"
    );
    assert_same_notes(&a, &b, &BOTH).await;
}

impl Device {
    async fn attach(&self, dir: &std::path::Path, block: &BlockId, name: &str) -> BlockId {
        let row = crate::commands::attachments::add_attachment_with_bytes_inner(
            &self.pool,
            self.id,
            &self.mat,
            dir,
            block.clone(),
            name.to_owned(),
            "image/png".to_owned(),
            name.as_bytes().to_vec(),
        )
        .await
        .unwrap();
        self.mat.flush_background().await.unwrap();
        row.id
    }

    async fn attachments(&self, block: &BlockId) -> Vec<String> {
        sqlx::query_scalar("SELECT filename FROM attachments WHERE block_id = ? ORDER BY filename")
            .bind(block.as_str())
            .fetch_all(&self.pool)
            .await
            .unwrap()
    }
}

/// The block's one attachment was deleted while its page was away, and it
/// got another after the page came back. The other device reads the new one
/// alone.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_that_came_back_with_no_file_gets_only_the_new_one_7586() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let dir = tempfile::TempDir::new().unwrap();
    let page = a.page("Moved", SPACE_WORK_ULID).await;
    let block = a.block(&page, "holds files").await;
    let dropped = a.attach(dir.path(), &block, "dropped.png").await;
    a.move_page(&page, SPACE_PERSONAL_ULID).await;
    crate::commands::attachments::delete_attachment_inner(
        &a.pool,
        a.id,
        &a.mat,
        dir.path(),
        dropped,
    )
    .await
    .unwrap();
    a.mat.flush_background().await.unwrap();
    a.move_page(&page, SPACE_WORK_ULID).await;
    a.attach(dir.path(), &block, "kept.png").await;

    b.pull(&a, &BOTH).await;

    assert_eq!(a.attachments(&block).await, ["kept.png"]);
    assert_eq!(
        b.attachments(&block).await,
        ["kept.png"],
        "what the other device reads"
    );
}

/// B's edit followed the page to its new space once. When the page moves
/// again, the doc it first left still holds that text on a deleted node: it
/// is not written over what A has written since.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn text_carried_once_is_not_carried_again_at_the_next_move_7586() {
    use super::two_device_move_tests::{met, settle};
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let page = a.page("Plan", SPACE_WORK_ULID).await;
    let block = a.block(&page, "as both had it").await;
    met(&a, &b, &BOTH).await;

    b.edit(&block, "edited on B").await;
    a.move_page(&page, SPACE_PERSONAL_ULID).await;
    settle(&a, &b, &BOTH).await;
    let carried = Some((
        "edited on B".to_owned(),
        Some(SPACE_PERSONAL_ULID.to_owned()),
    ));
    assert_eq!(a.row(&block).await, carried);

    a.edit(&block, "edited on A, later").await;
    a.move_page(&page, SPACE_WORK_ULID).await;
    settle(&a, &b, &BOTH).await;

    for device in [&a, &b] {
        assert_eq!(
            device.row(&block).await,
            Some((
                "edited on A, later".to_owned(),
                Some(SPACE_WORK_ULID.to_owned())
            )),
            "{}",
            device.id
        );
    }
    assert_same_notes(&a, &b, &BOTH).await;
}

/// A purged the page for good while B, which had not heard, edited a block
/// A already had. The purge takes the block: only blocks the purging device
/// never received are kept.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_purge_for_good_takes_a_block_the_other_device_edited_7586() {
    use super::two_device_move_tests::met;
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let page = a.page("Plan", SPACE_WORK_ULID).await;
    let block = a.block(&page, "as both had it").await;
    met(&a, &b, &BOTH).await;

    b.edit(&block, "edited on B").await;
    crate::commands::delete_block_inner(&a.pool, a.id, &a.mat, page.clone())
        .await
        .unwrap();
    crate::commands::purge_block_inner(&a.pool, a.id, &a.mat, page.clone())
        .await
        .unwrap();
    a.mat.flush_background().await.unwrap();
    b.pull(&a, &BOTH).await;

    assert_eq!(b.row(&block).await, None, "purged with its page");
    let in_the_trash: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM blocks WHERE deleted_at IS NOT NULL")
            .fetch_one(&b.pool)
            .await
            .unwrap();
    assert_eq!(in_the_trash, 0, "and nothing kept for it");
}

/// A moved the page and edited a block of it; B, which had not heard, edited
/// the same block and added one. Both are in the new space afterwards, and
/// of the two texts B's is the one kept.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_the_other_device_wrote_on_a_moved_page_arrives_in_its_new_space_7586() {
    use super::two_device_move_tests::settle;
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let page = a.page("Plan", SPACE_WORK_ULID).await;
    let block = a.block(&page, "as both had it").await;
    b.pull(&a, &BOTH).await;

    a.move_page(&page, SPACE_PERSONAL_ULID).await;
    a.edit(&block, "edited on A, after its move").await;
    b.edit(&block, "edited on B").await;
    let added = b.block(&page, "added on B").await;
    settle(&a, &b, &BOTH).await;

    for device in [&a, &b] {
        assert_eq!(
            device.row(&block).await,
            Some((
                "edited on B".to_owned(),
                Some(SPACE_PERSONAL_ULID.to_owned())
            )),
            "{}: the edit",
            device.id
        );
        assert_eq!(
            device.row(&added).await,
            Some((
                "added on B".to_owned(),
                Some(SPACE_PERSONAL_ULID.to_owned())
            )),
            "{}: the new block",
            device.id
        );
        assert_eq!(device.parent(&added).await.as_deref(), Some(page.as_str()));
        assert_eq!(
            device.holders(&added),
            [SPACE_PERSONAL_ULID],
            "{}",
            device.id
        );
    }
    assert_same_notes(&a, &b, &BOTH).await;
}

/// Both devices moved the page to the same space and one of them then wrote
/// on it. The sync keeps one node per block; the text is kept whichever
/// device's node that is.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn text_written_after_a_move_both_devices_made_is_kept_7586() {
    use super::two_device_move_tests::{met, settle};
    for writer_is_a in [true, false] {
        let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
        let page = a.page("Plan", SPACE_PERSONAL_ULID).await;
        let block = a.block(&page, "as both had it").await;
        let untouched = a.block(&page, "left alone").await;
        met(&a, &b, &BOTH).await;

        a.move_page(&page, SPACE_WORK_ULID).await;
        b.move_page(&page, SPACE_WORK_ULID).await;
        let writer = if writer_is_a { &a } else { &b };
        writer.edit(&block, "written after the move").await;
        settle(&a, &b, &BOTH).await;

        for device in [&a, &b] {
            assert_eq!(
                device.row(&block).await,
                Some((
                    "written after the move".to_owned(),
                    Some(SPACE_WORK_ULID.to_owned())
                )),
                "{}, written on {}",
                device.id,
                writer.id
            );
            assert_eq!(
                device.row(&untouched).await,
                Some(("left alone".to_owned(), Some(SPACE_WORK_ULID.to_owned()))),
                "{}",
                device.id
            );
        }
        assert_same_notes(&a, &b, &BOTH).await;
    }
}

/// Both devices moved the page, to two spaces, and the one whose move lost
/// then wrote a block on its copy. The block goes with the copy that is kept.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_written_on_the_copy_that_lost_goes_with_the_kept_copy_7586() {
    use super::two_device_move_tests::{met, settle};
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let third = a.space("Third").await;
    let spaces = [SPACE_PERSONAL_ULID, SPACE_WORK_ULID, third.as_str()];
    let page = a.page("Plan", SPACE_PERSONAL_ULID).await;
    met(&a, &b, &spaces).await;

    b.move_page(&page, third.as_str()).await;
    let written = b.block(&page, "written on the copy that lost").await;
    a.move_page(&page, SPACE_WORK_ULID).await;
    settle(&a, &b, &spaces).await;

    for device in [&a, &b] {
        assert_eq!(
            device.row(&written).await,
            Some((
                "written on the copy that lost".to_owned(),
                Some(SPACE_WORK_ULID.to_owned())
            )),
            "{}",
            device.id
        );
        assert_eq!(
            device.parent(&written).await.as_deref(),
            Some(page.as_str())
        );
        assert_eq!(device.holders(&written), [SPACE_WORK_ULID], "{}", device.id);
    }
    assert_same_notes(&a, &b, &spaces).await;
}
