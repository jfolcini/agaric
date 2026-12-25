//! A page purged for good on one device, while the other edited the text of
//! a block of it the purging device already had, or added a tag or an
//! attachment to one: the page is kept in the Trash as it was, with what was
//! written (#7586, #7901).

use super::bootstrap::SPACE_WORK_ULID;
use super::two_device_move_tests::{Device, met};
use agaric_core::ulid::BlockId;

impl Device {
    async fn tag(&self, name: &str) -> BlockId {
        let tag = crate::commands::create_block_inner_with_space(
            &self.pool,
            self.id,
            &self.mat,
            "tag".into(),
            name.to_owned(),
            None,
            None,
            &agaric_store::space::SpaceScope::Active(agaric_store::space::SpaceId::from_trusted(
                SPACE_WORK_ULID,
            )),
            None,
        )
        .await
        .unwrap();
        self.mat.flush_background().await.unwrap();
        tag.id
    }

    pub(super) async fn purge(&self, page: &BlockId) {
        crate::commands::delete_block_inner(&self.pool, self.id, &self.mat, page.clone())
            .await
            .unwrap();
        crate::commands::purge_block_inner(&self.pool, self.id, &self.mat, page.clone())
            .await
            .unwrap();
        self.mat.flush_background().await.unwrap();
    }

    /// `(tags, attachments)` of `block`, and whether its row is in the Trash;
    /// `None` when it has no row.
    async fn kept(&self, block: &BlockId) -> Option<(i64, i64, bool)> {
        sqlx::query_as(
            "SELECT (SELECT COUNT(*) FROM block_tags WHERE block_id = b.id), \
                    (SELECT COUNT(*) FROM attachments WHERE block_id = b.id), \
                    b.deleted_at IS NOT NULL \
             FROM blocks b WHERE b.id = ?",
        )
        .bind(block.as_str())
        .fetch_optional(&self.pool)
        .await
        .unwrap()
    }
}

/// B adds a tag (`with_tag`) or an attachment to a block A already had; A
/// purges the page; the two sync. Returns what each device holds of the
/// block, A first.
async fn added_to_a_block_of_a_purged_page(with_tag: bool) -> [Option<(i64, i64, bool)>; 2] {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let dir = tempfile::TempDir::new().unwrap();
    let page = a.page("Plan", SPACE_WORK_ULID).await;
    let block = a.block(&page, "as both had it").await;
    let tag = a.tag("urgent").await;
    // A block nobody touches after the two met, with a tag and a file both
    // devices know: it stays with its page.
    let untouched = a.block(&page, "left alone").await;
    crate::commands::add_tag_inner(&a.pool, a.id, &a.mat, untouched.clone(), tag.clone())
        .await
        .unwrap();
    crate::commands::attachments::add_attachment_with_bytes_inner(
        &a.pool,
        a.id,
        &a.mat,
        dir.path(),
        untouched.clone(),
        "known.png".to_owned(),
        "image/png".to_owned(),
        b"known".to_vec(),
    )
    .await
    .unwrap();
    a.mat.flush_background().await.unwrap();
    met(&a, &b).await;

    if with_tag {
        crate::commands::add_tag_inner(&b.pool, b.id, &b.mat, block.clone(), tag.clone())
            .await
            .unwrap();
    } else {
        crate::commands::attachments::add_attachment_with_bytes_inner(
            &b.pool,
            b.id,
            &b.mat,
            dir.path(),
            block.clone(),
            "added.png".to_owned(),
            "image/png".to_owned(),
            b"added".to_vec(),
        )
        .await
        .unwrap();
    }
    b.mat.flush_background().await.unwrap();
    a.purge(&page).await;
    b.pull(&a).await;
    a.pull(&b).await;
    b.pull(&a).await;

    for device in [&a, &b] {
        let stays = Some((1, 1, true));
        assert_eq!(device.kept(&untouched).await, stays, "{}", device.id);
    }
    [a.kept(&block).await, b.kept(&block).await]
}

const TAGGED: Option<(i64, i64, bool)> = Some((1, 0, true));
const WITH_A_FILE: Option<(i64, i64, bool)> = Some((0, 1, true));

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_tagged_before_its_page_s_purge_arrived_is_kept_7586() {
    let held = added_to_a_block_of_a_purged_page(true).await;
    assert_eq!(held, [TAGGED, TAGGED]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_given_a_file_before_its_page_s_purge_arrived_is_kept_7586() {
    let held = added_to_a_block_of_a_purged_page(false).await;
    assert_eq!(held, [WITH_A_FILE, WITH_A_FILE]);
}

/// The block already had a tag, or a file, that the purging device knew: what
/// B added is in a map that was there before.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_second_tag_or_file_added_before_the_purge_arrived_keeps_the_block_7586() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let dir = tempfile::TempDir::new().unwrap();
    let page = a.page("Plan", SPACE_WORK_ULID).await;
    let tagged = a.block(&page, "has a tag").await;
    let filed = a.block(&page, "has a file").await;
    let (first, second) = (a.tag("first").await, a.tag("second").await);
    crate::commands::add_tag_inner(&a.pool, a.id, &a.mat, tagged.clone(), first)
        .await
        .unwrap();
    let attach = async |d: &Device, block: &BlockId, name: &str| {
        crate::commands::attachments::add_attachment_with_bytes_inner(
            &d.pool,
            d.id,
            &d.mat,
            dir.path(),
            block.clone(),
            name.to_owned(),
            "image/png".to_owned(),
            name.as_bytes().to_vec(),
        )
        .await
        .unwrap();
        d.mat.flush_background().await.unwrap();
    };
    attach(&a, &filed, "known.png").await;
    met(&a, &b).await;

    crate::commands::add_tag_inner(&b.pool, b.id, &b.mat, tagged.clone(), second)
        .await
        .unwrap();
    attach(&b, &filed, "added.png").await;
    a.purge(&page).await;
    b.pull(&a).await;
    a.pull(&b).await;
    b.pull(&a).await;

    for device in [&a, &b] {
        assert_eq!(
            device.kept(&tagged).await,
            Some((2, 0, true)),
            "{}",
            device.id
        );
        assert_eq!(
            device.kept(&filed).await,
            Some((0, 2, true)),
            "{}",
            device.id
        );
    }
}

/// Each device gave the block its first tag, or file, and neither had the
/// other's when A purged the page: what B wrote keeps the page, and what the
/// purging device gave the blocks stays with them.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_first_tag_or_file_both_devices_added_keeps_the_block_7838() {
    for purged_by_a in [true, false] {
        let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
        let dir = tempfile::TempDir::new().unwrap();
        let page = a.page("Plan", SPACE_WORK_ULID).await;
        let tagged = a.block(&page, "gets a tag").await;
        let filed = a.block(&page, "gets a file").await;
        let tags = [a.tag("red").await, a.tag("blue").await];
        met(&a, &b).await;

        for (device, tag) in [&a, &b].into_iter().zip(tags) {
            crate::commands::add_tag_inner(
                &device.pool,
                device.id,
                &device.mat,
                tagged.clone(),
                tag,
            )
            .await
            .unwrap();
            crate::commands::attachments::add_attachment_with_bytes_inner(
                &device.pool,
                device.id,
                &device.mat,
                dir.path(),
                filed.clone(),
                format!("{}.png", device.id),
                "image/png".to_owned(),
                device.id.as_bytes().to_vec(),
            )
            .await
            .unwrap();
            device.mat.flush_background().await.unwrap();
        }
        let (purging, other) = if purged_by_a { (&a, &b) } else { (&b, &a) };
        purging.purge(&page).await;
        other.pull(purging).await;
        purging.pull(other).await;
        other.pull(purging).await;

        for device in [&a, &b] {
            let ctx = format!("{}, purged by {}", device.id, purging.id);
            assert_eq!(device.kept(&tagged).await, Some((2, 0, true)), "{ctx}");
            assert_eq!(device.kept(&filed).await, Some((0, 2, true)), "{ctx}");
        }
        a.mat.shutdown();
        b.mat.shutdown();
    }
}

/// A writes a page, tags one block and gives another a file, and imports
/// nothing before it purges the page; B had added a second tag and file.
/// Then A empties its Trash of the page the blocks were kept under: they are
/// gone on both devices, and nothing waits for a sweep.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_was_kept_is_purged_when_its_trash_page_is_7586() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let dir = tempfile::TempDir::new().unwrap();
    met(&a, &b).await;
    let page = a.page("Plan", SPACE_WORK_ULID).await;
    let tagged = a.block(&page, "has a tag").await;
    let filed = a.block(&page, "has a file").await;
    let (first, second) = (a.tag("first").await, a.tag("second").await);
    crate::commands::add_tag_inner(&a.pool, a.id, &a.mat, tagged.clone(), first.clone())
        .await
        .unwrap();
    let attach = async |d: &Device, block: &BlockId, name: &str| {
        crate::commands::attachments::add_attachment_with_bytes_inner(
            &d.pool,
            d.id,
            &d.mat,
            dir.path(),
            block.clone(),
            name.to_owned(),
            "image/png".to_owned(),
            name.as_bytes().to_vec(),
        )
        .await
        .unwrap();
        d.mat.flush_background().await.unwrap();
    };
    attach(&a, &filed, "known.png").await;
    b.pull(&a).await;

    crate::commands::add_tag_inner(&b.pool, b.id, &b.mat, tagged.clone(), second)
        .await
        .unwrap();
    attach(&b, &filed, "added.png").await;
    a.purge(&page).await;
    b.pull(&a).await;
    a.pull(&b).await;
    b.pull(&a).await;
    for device in [&a, &b] {
        assert_eq!(
            device.kept(&tagged).await,
            Some((2, 0, true)),
            "{}",
            device.id
        );
        assert_eq!(
            device.kept(&filed).await,
            Some((0, 2, true)),
            "{}",
            device.id
        );
    }

    let kept_under: String = sqlx::query_scalar("SELECT parent_id FROM blocks WHERE id = ?")
        .bind(tagged.as_str())
        .fetch_one(&a.pool)
        .await
        .unwrap();
    crate::commands::purge_block_inner(&a.pool, a.id, &a.mat, BlockId::from_trusted(&kept_under))
        .await
        .unwrap();
    a.mat.flush_background().await.unwrap();
    b.pull(&a).await;
    a.pull(&b).await;

    for device in [&a, &b] {
        assert_eq!(device.kept(&tagged).await, None, "{}", device.id);
        assert_eq!(device.kept(&filed).await, None, "{}", device.id);
    }
}

/// B only took a tag off a block of the page A purged: nothing was added,
/// and the purge takes the block.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_whose_tag_was_only_removed_is_purged_7586() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let page = a.page("Plan", SPACE_WORK_ULID).await;
    let block = a.block(&page, "has a tag").await;
    let tag = a.tag("first").await;
    crate::commands::add_tag_inner(&a.pool, a.id, &a.mat, block.clone(), tag.clone())
        .await
        .unwrap();
    met(&a, &b).await;

    crate::commands::remove_tag_inner(&b.pool, b.id, &b.mat, block.clone(), tag)
        .await
        .unwrap();
    b.mat.flush_background().await.unwrap();
    a.purge(&page).await;
    b.pull(&a).await;
    a.pull(&b).await;

    for device in [&a, &b] {
        assert_eq!(device.kept(&block).await, None, "{}", device.id);
        assert_eq!(device.kept(&page).await, None, "{}", device.id);
    }
}

/// A block whose whole content is the file, or the tag, B gave it: it has no
/// text to keep, and is kept for what was added.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_empty_block_given_a_tag_or_a_file_is_kept_7586() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let dir = tempfile::TempDir::new().unwrap();
    let page = a.page("Plan", SPACE_WORK_ULID).await;
    let (tagged, filed) = (a.block(&page, "").await, a.block(&page, "").await);
    let tag = a.tag("urgent").await;
    met(&a, &b).await;

    crate::commands::add_tag_inner(&b.pool, b.id, &b.mat, tagged.clone(), tag)
        .await
        .unwrap();
    crate::commands::attachments::add_attachment_with_bytes_inner(
        &b.pool,
        b.id,
        &b.mat,
        dir.path(),
        filed.clone(),
        "photo.png".to_owned(),
        "image/png".to_owned(),
        b"photo".to_vec(),
    )
    .await
    .unwrap();
    b.mat.flush_background().await.unwrap();
    a.purge(&page).await;
    b.pull(&a).await;
    a.pull(&b).await;

    for device in [&a, &b] {
        assert_eq!(device.kept(&tagged).await, TAGGED, "{}", device.id);
        assert_eq!(device.kept(&filed).await, WITH_A_FILE, "{}", device.id);
    }
}

impl Device {
    /// `block`'s text and whether its row is in the Trash; `None` when it
    /// has no row.
    async fn text_kept(&self, block: &BlockId) -> Option<(String, bool)> {
        sqlx::query_as("SELECT content, deleted_at IS NOT NULL FROM blocks WHERE id = ?")
            .bind(block.as_str())
            .fetch_optional(&self.pool)
            .await
            .unwrap()
    }
}

/// B edits a block A already had and A purges the page, neither having seen
/// the other; then they sync, the purging device pulling first or second.
/// Returns what each device holds of the block, A first.
async fn edited_before_the_purge_arrived(purger_pulls_first: bool) -> [Option<(String, bool)>; 2] {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let page = a.page("Plan", SPACE_WORK_ULID).await;
    let block = a.block(&page, "as both had it").await;
    let untouched = a.block(&page, "left alone").await;
    met(&a, &b).await;

    b.edit(&block, "rewritten offline").await;
    a.purge(&page).await;
    if purger_pulls_first {
        a.pull(&b).await;
    }
    b.pull(&a).await;
    a.pull(&b).await;
    b.pull(&a).await;

    for device in [&a, &b] {
        let stays = Some(("left alone".to_owned(), true));
        assert_eq!(device.text_kept(&untouched).await, stays, "{}", device.id);
    }
    [a.text_kept(&block).await, b.text_kept(&block).await]
}

fn rewritten() -> Option<(String, bool)> {
    Some(("rewritten offline".to_owned(), true))
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_edited_before_its_page_s_purge_arrived_is_kept() {
    assert_eq!(
        edited_before_the_purge_arrived(false).await,
        [rewritten(), rewritten()]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_edit_that_reaches_the_purging_device_after_its_purge_keeps_the_block() {
    assert_eq!(
        edited_before_the_purge_arrived(true).await,
        [rewritten(), rewritten()]
    );
}

/// A had B's edit when it purged the page: the purge is of the text as B
/// wrote it, and takes the block.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_edit_the_purging_device_had_received_goes_with_the_page() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let page = a.page("Plan", SPACE_WORK_ULID).await;
    let block = a.block(&page, "as both had it").await;
    met(&a, &b).await;

    b.edit(&block, "rewritten, and synced").await;
    a.pull(&b).await;
    a.purge(&page).await;
    b.pull(&a).await;
    a.pull(&b).await;

    for device in [&a, &b] {
        assert_eq!(device.text_kept(&block).await, None, "{}", device.id);
        assert_eq!(device.text_kept(&page).await, None, "{}", device.id);
    }
}

/// B renamed the page A purged: the page is kept as itself, with its block.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_page_renamed_before_its_purge_arrived_is_kept_as_itself() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let page = a.page("Plan", SPACE_WORK_ULID).await;
    let block = a.block(&page, "as both had it").await;
    met(&a, &b).await;

    b.edit(&page, "Plan B").await;
    a.purge(&page).await;
    b.pull(&a).await;
    a.pull(&b).await;

    for device in [&a, &b] {
        assert_eq!(
            device.text_kept(&page).await,
            Some(("Plan B".to_owned(), true)),
            "{}",
            device.id
        );
        let stays = Some(("as both had it".to_owned(), true));
        assert_eq!(device.text_kept(&block).await, stays, "{}", device.id);
    }
}

/// A block dragged off a page before the page was deleted for good is on its new
/// page on a device that hears of both at once, and on the next one.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_dragged_off_a_page_before_its_purge_is_on_its_new_page_7901() {
    let a = Device::new("device-A").await;
    let (b, c) = (Device::new("device-B").await, Device::new("device-C").await);
    let page = a.page("Plan", SPACE_WORK_ULID).await;
    let other = a.page("Other", SPACE_WORK_ULID).await;
    let block = a.block(&page, "dragged off").await;
    let below = a.block(&block, "with it").await;
    met(&a, &b).await;
    met(&a, &c).await;

    a.drag(&block, &other, 0).await;
    a.purge(&page).await;
    b.pull(&a).await;
    c.pull(&b).await;

    for device in [&a, &b, &c] {
        assert_eq!(device.outline(&other).await, ["dragged off", "  with it"]);
        let pages: Vec<String> =
            sqlx::query_scalar("SELECT page_id FROM blocks WHERE id IN (?, ?)")
                .bind(block.as_str())
                .bind(below.as_str())
                .fetch_all(&device.pool)
                .await
                .unwrap();
        assert_eq!(pages, [other.as_str(); 2], "{}", device.id);
    }
}

/// A pull of everything, by each of `devices` from each of the others, until
/// all of it has been everywhere.
async fn all_met(devices: [&Device; 3]) {
    for _ in 0..2 {
        for to in devices {
            for from in devices {
                if to.id != from.id {
                    to.pull_news(from).await.unwrap();
                }
            }
        }
    }
}

/// The text of `block` and whether it is in the Trash, on each device.
async fn text_and_trash(devices: [&Device; 3], block: &BlockId) -> [Option<(String, bool)>; 3] {
    let row = async |device: &Device| {
        sqlx::query_as("SELECT content, deleted_at IS NOT NULL FROM blocks WHERE id = ?")
            .bind(block.as_str())
            .fetch_optional(&device.pool)
            .await
            .unwrap()
    };
    let [a, b, c] = devices;
    [row(a).await, row(b).await, row(c).await]
}

async fn delete(device: &Device, block: &BlockId, for_good: bool) {
    if for_good {
        crate::commands::purge_block_inner(&device.pool, device.id, &device.mat, block.clone())
            .await
            .unwrap();
    } else {
        crate::commands::delete_block_inner(&device.pool, device.id, &device.mat, block.clone())
            .await
            .unwrap();
    }
    device.mat.flush_background().await.unwrap();
}

/// C had B's deletion of the page before B deleted it for good. Everyday
/// history 51012 with three devices.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_a_third_device_typed_on_a_page_before_it_was_purged_is_kept_7901() {
    let (a, b, c) = (
        Device::new("device-A").await,
        Device::new("device-B").await,
        Device::new("device-C").await,
    );
    let page = a.page("Plan", SPACE_WORK_ULID).await;
    let block = a.block(&page, "as all had it").await;
    all_met([&a, &b, &c]).await;

    delete(&b, &page, false).await;
    c.edit(&block, "typed on C").await;
    c.pull_news(&b).await.unwrap();
    delete(&b, &page, true).await;
    all_met([&a, &b, &c]).await;

    let kept = Some(("typed on C".to_owned(), true));
    let held = text_and_trash([&a, &b, &c], &block).await;
    assert_eq!(held, [kept.clone(), kept.clone(), kept]);
}

/// A takes B's deletion from C, and the purge that followed it later. Everyday
/// history 942006 with three devices.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_purge_after_a_deletion_that_came_by_a_third_device_keeps_the_text_7901() {
    let (a, b, c) = (
        Device::new("device-A").await,
        Device::new("device-B").await,
        Device::new("device-C").await,
    );
    let page = a.page("Plan", SPACE_WORK_ULID).await;
    let block = a.block(&page, "as all had it").await;
    all_met([&a, &b, &c]).await;

    a.edit(&block, "typed on A").await;
    delete(&b, &block, false).await;
    c.pull_news(&b).await.unwrap();
    delete(&b, &block, true).await;
    a.pull_news(&c).await.unwrap();
    all_met([&a, &b, &c]).await;

    let kept = Some(("typed on A".to_owned(), true));
    let held = text_and_trash([&a, &b, &c], &block).await;
    assert_eq!(held, [kept.clone(), kept.clone(), kept]);
}

/// A and B each typed in a block C deletes for good, and A dragged it to
/// another page: it is in the Trash there, with what both typed.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_purged_block_two_devices_typed_in_has_what_both_typed_7901() {
    let (a, b, c) = (
        Device::new("device-A").await,
        Device::new("device-B").await,
        Device::new("device-C").await,
    );
    let page = a.page("Plan", SPACE_WORK_ULID).await;
    let block = a.block(&page, "milk").await;
    let other = a.page("Elsewhere", SPACE_WORK_ULID).await;
    all_met([&a, &b, &c]).await;

    a.edit(&block, "oat milk").await;
    a.drag(&block, &other, 0).await;
    b.edit(&block, "milk, two").await;
    c.purge(&block).await;
    b.pull_news(&c).await.unwrap();
    all_met([&a, &b, &c]).await;

    let kept = Some(("oat milk, two".to_owned(), true));
    let held = text_and_trash([&a, &b, &c], &block).await;
    assert_eq!(held, [kept.clone(), kept.clone(), kept]);
    for device in [&a, &b, &c] {
        let under: String = sqlx::query_scalar("SELECT parent_id FROM blocks WHERE id = ?")
            .bind(block.as_str())
            .fetch_one(&device.pool)
            .await
            .unwrap();
        assert_eq!(under, other.as_str(), "{}", device.id);
    }
}

/// A typed in a block and put it in the Trash, B typed in it, and C deletes it
/// for good. It is in the Trash with what both typed.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_trashed_before_its_purge_arrived_is_kept_with_what_both_typed() {
    let (a, b, c) = (
        Device::new("device-A").await,
        Device::new("device-B").await,
        Device::new("device-C").await,
    );
    let page = a.page("Plan", SPACE_WORK_ULID).await;
    let block = a.block(&page, "milk").await;
    met(&a, &b).await;
    met(&a, &c).await;

    a.edit(&block, "oat milk").await;
    a.delete(&block).await;
    b.edit(&block, "milk, two").await;
    c.purge(&block).await;
    b.pull_news(&c).await.unwrap();
    all_met([&a, &b, &c]).await;

    let kept = Some(("oat milk, two".to_owned(), true));
    let held = text_and_trash([&a, &b, &c], &block).await;
    assert_eq!(held, [kept.clone(), kept.clone(), kept]);
}
