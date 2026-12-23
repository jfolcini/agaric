//! A page purged for good on one device, while the other added a tag or an
//! attachment to a block of it the purging device already had: the block is
//! kept in the Trash with what was added, as text written on a page awaiting
//! its purge is (#7586).

use super::bootstrap::SPACE_WORK_ULID;
use super::two_device_move_tests::{Device, met};
use agaric_core::ulid::BlockId;

const WORK: [&str; 1] = [SPACE_WORK_ULID];

/// When B adds to the block: before A's purge reaches it, or between the
/// import that brought the purge and the end of that pull.
#[derive(Clone, Copy)]
enum Added {
    BeforeThePurgeArrived,
    WhileThePurgeWaited,
}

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

    async fn purge(&self, page: &BlockId) {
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
async fn added_to_a_block_of_a_purged_page(
    with_tag: bool,
    when: Added,
) -> [Option<(i64, i64, bool)>; 2] {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let dir = tempfile::TempDir::new().unwrap();
    let page = a.page("Plan", SPACE_WORK_ULID).await;
    let block = a.block(&page, "as both had it").await;
    let tag = a.tag("urgent").await;
    met(&a, &b, &WORK).await;

    let add = async || {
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
    };
    match when {
        Added::BeforeThePurgeArrived => {
            add().await;
            a.purge(&page).await;
            b.import(&a, SPACE_WORK_ULID).await;
        }
        Added::WhileThePurgeWaited => {
            a.purge(&page).await;
            b.import(&a, SPACE_WORK_ULID).await;
            add().await;
        }
    }
    b.end_session().await;
    a.pull(&b, &WORK).await;
    b.pull(&a, &WORK).await;

    [a.kept(&block).await, b.kept(&block).await]
}

const TAGGED: Option<(i64, i64, bool)> = Some((1, 0, true));
const WITH_A_FILE: Option<(i64, i64, bool)> = Some((0, 1, true));

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_tagged_before_its_page_s_purge_arrived_is_kept_7586() {
    let held = added_to_a_block_of_a_purged_page(true, Added::BeforeThePurgeArrived).await;
    assert_eq!(held, [TAGGED, TAGGED]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_tagged_while_its_page_s_purge_waited_is_kept_7586() {
    let held = added_to_a_block_of_a_purged_page(true, Added::WhileThePurgeWaited).await;
    assert_eq!(held, [TAGGED, TAGGED]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_given_a_file_before_its_page_s_purge_arrived_is_kept_7586() {
    let held = added_to_a_block_of_a_purged_page(false, Added::BeforeThePurgeArrived).await;
    assert_eq!(held, [WITH_A_FILE, WITH_A_FILE]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_given_a_file_while_its_page_s_purge_waited_is_kept_7586() {
    let held = added_to_a_block_of_a_purged_page(false, Added::WhileThePurgeWaited).await;
    assert_eq!(held, [WITH_A_FILE, WITH_A_FILE]);
}
