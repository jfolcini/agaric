//! What two devices show when one document holds every space (#7901): a page
//! that changes space takes its blocks and their property types along, pages
//! are ordered within their space, and a space deleted for good on one device
//! is gone on the other.

use super::bootstrap::{SPACE_PERSONAL_ULID, SPACE_WORK_ULID};
use super::everyday_history_tests::restart;
use super::two_device_move_tests::{Device, met, settle};
use agaric_core::ulid::BlockId;
use agaric_engine::loro::doc_key::DocKey;

impl Device {
    async fn define_as(&self, space: &str, key: &str, value_type: &str) {
        crate::commands::create_property_def_inner(
            &self.pool,
            self.id,
            &self.mat,
            space,
            key.to_owned(),
            value_type.to_owned(),
            None,
        )
        .await
        .unwrap();
        self.mat.flush_background().await.unwrap();
    }

    /// The spaces that define `key`.
    async fn spaces_defining(&self, key: &str) -> Vec<String> {
        sqlx::query_scalar("SELECT space_id FROM property_definitions WHERE key = ? ORDER BY 1")
            .bind(key)
            .fetch_all(&self.pool)
            .await
            .unwrap()
    }

    /// Where the document and SQL disagree, as *Run check* reports it.
    async fn disagreements(&self) -> Vec<String> {
        let today = chrono::NaiveDate::from_ymd_opt(2026, 11, 13).unwrap();
        crate::reconciliation_oracle::reconcile_all(&self.pool, self.mat.loro_state(), None, today)
            .await
            .unwrap()
            .into_iter()
            .map(|d| format!("{} {}", d.artefact, d.key))
            .collect()
    }

    /// The page titles of `space`, in the order they are listed.
    async fn titles_in(&self, space: &str) -> Vec<String> {
        sqlx::query_scalar(
            "SELECT content FROM blocks \
             WHERE space_id = ? AND parent_id IS NULL AND block_type = 'page' \
               AND deleted_at IS NULL \
             ORDER BY position, id",
        )
        .bind(space)
        .fetch_all(&self.pool)
        .await
        .unwrap()
    }
}

/// `estimate` is a number in the space the page goes to and undefined in its
/// own. The value on a block below the page takes
/// the type the new space gives it, on both devices.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_page_s_move_takes_its_blocks_and_retypes_their_values_7901() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    a.define_as(SPACE_WORK_ULID, "estimate", "number").await;
    let page = a.page("Plan", SPACE_PERSONAL_ULID).await;
    let block = a.block(&page, "task").await;
    let below = a.block(&block, "step").await;
    met(&a, &b).await;

    b.set(&below, "estimate", "5").await;
    a.move_page(&page, SPACE_WORK_ULID).await;
    settle(&a, &b).await;

    for device in [&a, &b] {
        for id in [&page, &block, &below] {
            let space: Option<String> =
                sqlx::query_scalar("SELECT space_id FROM blocks WHERE id = ?")
                    .bind(id.as_str())
                    .fetch_one(&device.pool)
                    .await
                    .unwrap();
            assert_eq!(space.as_deref(), Some(SPACE_WORK_ULID), "{}", device.id);
        }
        let values: Vec<(Option<String>, Option<f64>)> = sqlx::query_as(
            "SELECT value_text, value_num FROM block_properties \
             WHERE block_id = ? AND key = 'estimate'",
        )
        .bind(below.as_str())
        .fetch_all(&device.pool)
        .await
        .unwrap();
        assert_eq!(values, [(None, Some(5.0))], "{}", device.id);
    }
}

/// Pages made in turns in two spaces, on two devices, end in one order in each
/// space on both.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn each_space_lists_its_own_pages_in_one_order_on_both_devices_7901() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    a.page("P1", SPACE_PERSONAL_ULID).await;
    a.page("W1", SPACE_WORK_ULID).await;
    met(&a, &b).await;
    let moved = a.page("P2", SPACE_PERSONAL_ULID).await;
    b.page("W2", SPACE_WORK_ULID).await;
    a.page("W3", SPACE_WORK_ULID).await;
    a.move_page(&moved, SPACE_WORK_ULID).await;
    settle(&a, &b).await;

    for space in [SPACE_PERSONAL_ULID, SPACE_WORK_ULID] {
        assert_eq!(a.titles_in(space).await, b.titles_in(space).await);
    }
    assert_eq!(a.titles_in(SPACE_PERSONAL_ULID).await, ["P1"]);
    assert_eq!(a.titles_in(SPACE_WORK_ULID).await[0], "W1");
    assert_eq!(a.titles_in(SPACE_WORK_ULID).await.len(), 4);
}

/// A deletes a space for good while B defines a property in it. That
/// definition and the one both had go with the space on both devices, and both
/// go on syncing. A restart brings neither back.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_property_defined_in_a_space_another_device_purged_is_gone_7901() {
    let (mut a, mut b) = (Device::new("device-A").await, Device::new("device-B").await);
    let space = a.space("Garden").await;
    a.define_as(space.as_str(), "bed", "text").await;
    met(&a, &b).await;

    b.define_as(space.as_str(), "sown", "date").await;
    a.purge(&space).await;
    assert_eq!(a.spaces_defining("bed").await, Vec::<String>::new());
    settle(&a, &b).await;
    for device in [&a, &b] {
        assert_eq!(device.spaces_defining("bed").await, Vec::<String>::new());
    }
    restart(&mut a, true).await;
    restart(&mut b, true).await;
    settle(&a, &b).await;

    for device in [&a, &b] {
        assert_eq!(device.row(&space).await, None, "{}", device.id);
        for key in ["bed", "sown"] {
            let spaces = device.spaces_defining(key).await;
            assert_eq!(spaces, Vec::<String>::new(), "{key} on {}", device.id);
        }
        assert_eq!(device.disagreements().await, Vec::<String>::new());
    }
    let page = b.page("After", SPACE_WORK_ULID).await;
    settle(&a, &b).await;
    assert!(
        a.row(&page).await.is_some(),
        "the next change still arrives"
    );
}

/// B renames a space while A deletes it for good: the space is kept in the
/// Trash with its property definitions on both devices, whichever syncs first.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_space_kept_from_a_purge_keeps_its_definitions_7901() {
    for purger_pulls_first in [true, false] {
        let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
        let space = a.space("Garden").await;
        a.define_as(space.as_str(), "bed", "text").await;
        met(&a, &b).await;

        b.edit(&space, "Orchard").await;
        a.purge(&space).await;
        if purger_pulls_first {
            a.pull(&b).await;
        }
        b.pull(&a).await;
        settle(&a, &b).await;

        for device in [&a, &b] {
            let title = device.row(&space).await;
            assert!(title.is_some(), "{} keeps the space", device.id);
            assert_eq!(
                device.spaces_defining("bed").await,
                [space.as_str()],
                "{}, purger first: {purger_pulls_first}",
                device.id
            );
            assert_eq!(device.disagreements().await, Vec::<String>::new());
        }
    }
}

impl Device {
    /// The name and colour the switcher lists `space` under, `None` when it
    /// does not list it.
    async fn listed(&self, space: &BlockId) -> Option<(String, Option<String>)> {
        let spaces = crate::commands::list_spaces_inner(&self.pool)
            .await
            .unwrap();
        let listed = spaces.into_iter().find(|row| row.id == space.as_str());
        listed.map(|row| (row.name, row.accent_color))
    }

    async fn delete_space(&self, space: &BlockId, for_good: bool) {
        if for_good {
            self.purge(space).await;
        } else {
            self.trash(space).await;
        }
    }
}

/// A space named Garden with a colour and a property of its own, on two
/// devices that have met.
async fn a_garden_on_two_devices() -> (Device, Device, BlockId) {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let space = crate::commands::create_space_inner(
        &a.pool,
        a.id,
        &a.mat,
        "Garden".to_owned(),
        Some("accent-emerald".to_owned()),
    )
    .await
    .unwrap();
    a.mat.flush_background().await.unwrap();
    a.define_as(space.as_str(), "bed", "text").await;
    met(&a, &b).await;
    (a, b, space)
}

/// Each device lists `space` as the garden it was, with its property and the
/// one page `title` in it.
async fn assert_the_garden_is_back(devices: &[&Device], space: &BlockId, title: &str, case: &str) {
    for device in devices {
        let on = format!("{} ({case})", device.id);
        let garden = ("Garden".to_owned(), Some("accent-emerald".to_owned()));
        assert_eq!(device.listed(space).await, Some(garden), "{on}");
        let defining = device.spaces_defining("bed").await;
        assert_eq!(defining, [space.as_str()], "{on}");
        assert_eq!(device.titles_in(space.as_str()).await, [title], "{on}");
        assert_eq!(device.disagreements().await, Vec::<String>::new(), "{on}");
    }
}

/// A deletes a space, to the Trash or for good, while B puts a page in it:
/// one made there, or one moved there. The space is back on both devices,
/// listed with its name, colour and property, and the page is in it, whichever
/// device syncs first. It stays so over a restart and the daily job that
/// carries purges out.
async fn the_space_comes_back(for_good: bool, moved_in: bool, deleter_pulls_first: bool) {
    let case =
        format!("for good: {for_good}, moved in: {moved_in}, deleter first: {deleter_pulls_first}");
    let (mut a, mut b, space) = a_garden_on_two_devices().await;
    let elsewhere = b.page("Seeds", SPACE_WORK_ULID).await;
    met(&a, &b).await;

    let (page, title) = if moved_in {
        b.move_page(&elsewhere, space.as_str()).await;
        (elsewhere, "Seeds")
    } else {
        (b.page("Beds", space.as_str()).await, "Beds")
    };
    a.delete_space(&space, for_good).await;
    if deleter_pulls_first {
        a.pull(&b).await;
    }
    b.pull(&a).await;
    settle(&a, &b).await;

    assert_the_garden_is_back(&[&a, &b], &space, title, &case).await;
    assert_eq!(a.space_of(&page).as_deref(), Some(space.as_str()));
    let held = b.registry().loro_vv(&DocKey::vault());
    b.tell(&a, held).await;
    restart(&mut a, true).await;
    restart(&mut b, true).await;
    settle(&a, &b).await;
    assert_the_garden_is_back(&[&a, &b], &space, title, &case).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_trashed_space_comes_back_with_a_page_made_there_writer_pulls_first_7901() {
    the_space_comes_back(false, false, false).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_trashed_space_comes_back_with_a_page_made_there_deleter_pulls_first_7901() {
    the_space_comes_back(false, false, true).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_trashed_space_comes_back_with_a_page_moved_there_writer_pulls_first_7901() {
    the_space_comes_back(false, true, false).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_trashed_space_comes_back_with_a_page_moved_there_deleter_pulls_first_7901() {
    the_space_comes_back(false, true, true).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_purged_space_comes_back_with_a_page_made_there_writer_pulls_first_7901() {
    the_space_comes_back(true, false, false).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_purged_space_comes_back_with_a_page_made_there_deleter_pulls_first_7901() {
    the_space_comes_back(true, false, true).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_purged_space_comes_back_with_a_page_moved_there_writer_pulls_first_7901() {
    the_space_comes_back(true, true, false).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_purged_space_comes_back_with_a_page_moved_there_deleter_pulls_first_7901() {
    the_space_comes_back(true, true, true).await;
}

/// Nobody wrote in the space A deleted: it stays deleted on both devices, in
/// the Trash or gone.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_space_deleted_while_nobody_put_a_page_in_it_stays_deleted_7901() {
    for for_good in [false, true] {
        let (a, b, space) = a_garden_on_two_devices().await;
        let page = b.page("Seeds", SPACE_WORK_ULID).await;
        b.edit(&page, "Seeds, sown").await;

        a.delete_space(&space, for_good).await;
        settle(&a, &b).await;

        for device in [&a, &b] {
            let on = format!("{}, for good: {for_good}", device.id);
            assert_eq!(device.listed(&space).await, None, "{on}");
            assert_eq!(device.row(&space).await.is_some(), !for_good, "{on}");
            assert_eq!(device.disagreements().await, Vec::<String>::new(), "{on}");
        }
    }
}

/// B was left in the space that A deleted. The next day its journal makes
/// today's page there by itself, before the sync: the space stays deleted.
/// Once B writes on that page, it is a page put in the space. After a delete
/// for good the app has placed the day elsewhere by then.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_day_the_journal_made_brings_the_space_back_once_it_is_written_on_7901() {
    for for_good in [false, true] {
        let (a, b, space) = a_garden_on_two_devices().await;
        let today = crate::commands::today_journal_inner(&b.pool, b.id, &b.mat, space.as_str())
            .await
            .unwrap();
        let line = b.block(&today.id, "").await;

        a.delete_space(&space, for_good).await;
        settle(&a, &b).await;

        for device in [&a, &b] {
            let on = format!("{}, for good: {for_good}", device.id);
            assert_eq!(device.listed(&space).await, None, "{on}");
        }
        if for_good {
            continue;
        }

        b.edit(&line, "sow beans").await;
        settle(&a, &b).await;

        assert_the_garden_is_back(&[&a, &b], &space, &today.content.unwrap(), "written on").await;
    }
}
