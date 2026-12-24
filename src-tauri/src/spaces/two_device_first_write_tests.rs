//! Two devices that each give one block its first property, or its first tag,
//! before they meet: the block ends with both.

use super::bootstrap::{SPACE_PERSONAL_ULID, SPACE_WORK_ULID};
use super::two_device_move_tests::{Device, assert_same_notes, met, settle};
use agaric_core::ulid::{ActiveBlockId, BlockId};
use agaric_store::space::{SpaceId, SpaceScope};

const BOTH: [&str; 2] = [SPACE_PERSONAL_ULID, SPACE_WORK_ULID];

impl Device {
    pub(super) async fn work_tag(&self, name: &str) -> BlockId {
        let tag = crate::commands::create_block_inner_with_space(
            &self.pool,
            self.id,
            &self.mat,
            "tag".into(),
            name.to_owned(),
            None,
            None,
            &SpaceScope::Active(SpaceId::from_trusted(SPACE_WORK_ULID)),
            None,
        )
        .await
        .unwrap();
        self.mat.flush_background().await.unwrap();
        tag.id
    }

    pub(super) async fn add_tag(&self, block: &BlockId, tag: &BlockId) {
        crate::commands::add_tag_inner(&self.pool, self.id, &self.mat, block.clone(), tag.clone())
            .await
            .unwrap();
        self.mat.flush_background().await.unwrap();
    }

    pub(super) async fn set_text(&self, block: &BlockId, key: &str, value: &str) {
        crate::commands::set_property_inner(
            &self.pool,
            self.id,
            &self.mat,
            ActiveBlockId::from(block.to_string()),
            key.to_owned(),
            Some(value.to_owned()),
            None,
            None,
            None,
            None,
            None,
        )
        .await
        .unwrap();
        self.mat.flush_background().await.unwrap();
    }

    pub(super) async fn delete_property(&self, block: &BlockId, key: &str) {
        crate::commands::delete_property_inner(
            &self.pool,
            self.id,
            &self.mat,
            ActiveBlockId::from(block.to_string()),
            key.to_owned(),
        )
        .await
        .unwrap();
        self.mat.flush_background().await.unwrap();
    }

    /// `block`'s text properties, by key.
    pub(super) async fn text_properties(&self, block: &BlockId) -> Vec<(String, String)> {
        let mut rows: Vec<(String, String)> =
            crate::commands::get_properties_inner(&self.pool, block.clone())
                .await
                .unwrap()
                .into_iter()
                .filter_map(|row| Some((row.key, row.value_text?)))
                .collect();
        rows.sort_unstable();
        rows
    }

    pub(super) async fn tags(&self, block: &BlockId) -> Vec<String> {
        let mut tags = crate::commands::list_tags_for_block_inner(&self.pool, block.clone())
            .await
            .unwrap();
        tags.sort_unstable();
        tags
    }
}

fn pairs(expected: &[(&str, &str)]) -> Vec<(String, String)> {
    expected
        .iter()
        .map(|(key, value)| ((*key).to_owned(), (*value).to_owned()))
        .collect()
}

fn sorted_ids(ids: [&BlockId; 2]) -> Vec<String> {
    let mut ids = ids.map(ToString::to_string).to_vec();
    ids.sort_unstable();
    ids
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn first_properties_set_on_two_devices_are_both_kept_7838() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let page = a.page("Plan", SPACE_WORK_ULID).await;
    let block = a.block(&page, "first").await;
    met(&a, &b, &BOTH).await;

    a.set_text(&block, "kind", "book").await;
    b.set_text(&block, "stage", "draft").await;
    settle(&a, &b, &BOTH).await;

    for dev in [&a, &b] {
        assert_eq!(
            dev.text_properties(&block).await,
            pairs(&[("kind", "book"), ("stage", "draft")]),
            "{}: the property each device set",
            dev.id
        );
    }
    assert_same_notes(&a, &b, &BOTH).await;
    a.mat.shutdown();
    b.mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn first_tags_added_on_two_devices_are_both_kept_7838() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let page = a.page("Plan", SPACE_WORK_ULID).await;
    let block = a.block(&page, "first").await;
    let (red, blue) = (a.work_tag("red").await, a.work_tag("blue").await);
    met(&a, &b, &BOTH).await;

    a.add_tag(&block, &red).await;
    b.add_tag(&block, &blue).await;
    settle(&a, &b, &BOTH).await;

    for dev in [&a, &b] {
        assert_eq!(
            dev.tags(&block).await,
            sorted_ids([&red, &blue]),
            "{}: the tag each device added",
            dev.id
        );
    }
    assert_same_notes(&a, &b, &BOTH).await;
    a.mat.shutdown();
    b.mat.shutdown();
}

/// Each device's move seeds the page's blocks into the new space's doc by
/// itself, so the block's maps there are first written on both.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn first_writes_after_both_devices_moved_the_page_are_all_kept_7838() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let page = a.page("Plan", SPACE_PERSONAL_ULID).await;
    let block = a.block(&page, "first").await;
    let (red, blue) = (a.work_tag("red").await, a.work_tag("blue").await);
    met(&a, &b, &BOTH).await;

    a.move_page(&page, SPACE_WORK_ULID).await;
    b.move_page(&page, SPACE_WORK_ULID).await;
    a.set_text(&block, "kind", "book").await;
    b.set_text(&block, "stage", "draft").await;
    a.add_tag(&block, &red).await;
    b.add_tag(&block, &blue).await;
    settle(&a, &b, &BOTH).await;

    for dev in [&a, &b] {
        assert_eq!(
            dev.text_properties(&block).await,
            pairs(&[("kind", "book"), ("stage", "draft")]),
            "{}: the property each device set",
            dev.id
        );
        assert_eq!(
            dev.tags(&block).await,
            sorted_ids([&red, &blue]),
            "{}: the tag each device added",
            dev.id
        );
    }
    assert_same_notes(&a, &b, &BOTH).await;
    a.mat.shutdown();
    b.mat.shutdown();
}

/// A move takes the page out of the old space's doc, whose maps come back
/// with the page: not with what was deleted in the meantime.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_property_deleted_while_the_page_was_away_stays_deleted_7838() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let page = a.page("Plan", SPACE_PERSONAL_ULID).await;
    let block = a.block(&page, "first").await;
    a.set_text(&block, "kind", "book").await;
    a.set_text(&block, "stage", "draft").await;
    met(&a, &b, &BOTH).await;

    a.move_page(&page, SPACE_WORK_ULID).await;
    a.delete_property(&block, "kind").await;
    a.move_page(&page, SPACE_PERSONAL_ULID).await;
    settle(&a, &b, &BOTH).await;

    for dev in [&a, &b] {
        assert_eq!(
            dev.text_properties(&block).await,
            pairs(&[("stage", "draft")]),
            "{}: the property deleted in the other space",
            dev.id
        );
    }
    assert_same_notes(&a, &b, &BOTH).await;
    a.mat.shutdown();
    b.mat.shutdown();
}
