//! What a device writes on its journal day after another one merged that day
//! into its own, and before it has heard so.

use super::bootstrap::SPACE_PERSONAL_ULID;
use super::two_device_move_tests::{Device, assert_same_notes, met};
use agaric_core::ulid::BlockId;

const SPACE: [&str; 1] = [SPACE_PERSONAL_ULID];

impl Device {
    /// Write `text` on the day, which is made with its first block.
    async fn note_today(&self, text: &str) -> BlockId {
        let today = chrono::NaiveDate::from_ymd_opt(2027, 3, 1).unwrap();
        let day = crate::commands::journal_for_date_inner(
            &self.pool,
            self.id,
            &self.mat,
            today,
            SPACE_PERSONAL_ULID,
        )
        .await
        .unwrap();
        self.block(&day.id, text).await
    }

    /// A completed sync session from `from`, and what the app runs after it.
    async fn sync_from(&self, from: &Device) {
        self.pull(from, &SPACE).await;
        self.receive_op_log(from).await;
        crate::repair::repair_after_sync(&self.pool, &self.pool, self.id, &self.mat).await;
        self.mat.flush_background().await.unwrap();
    }

    async fn page_of(&self, block: &BlockId) -> Option<String> {
        sqlx::query_scalar("SELECT page_id FROM blocks WHERE id = ? AND deleted_at IS NULL")
            .bind(block.as_str())
            .fetch_optional(&self.pool)
            .await
            .unwrap()
    }
}

/// A merged B's day into its own while B, not having heard, wrote on it once
/// more. That note is on the day both have, and is found by search.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_note_written_on_a_day_merged_away_meanwhile_is_on_the_day_that_is_left() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    met(&a, &b, &SPACE).await;
    let first = a.note_today("A's note").await;
    let day = a.page_of(&first).await;
    let second = b.note_today("B's note").await;
    a.sync_from(&b).await;
    let since = b.note_today("written since").await;
    assert_ne!(
        b.page_of(&since).await,
        day,
        "B still writes on its own day"
    );

    a.sync_from(&b).await;
    b.sync_from(&a).await;
    a.sync_from(&b).await;

    for dev in [&a, &b] {
        for note in [&first, &second, &since] {
            assert_eq!(dev.page_of(note).await, day, "{}: {note}", dev.id);
        }
        assert_eq!(dev.divergences().await, Vec::<String>::new(), "{}", dev.id);
    }
    assert_same_notes(&a, &b, &SPACE).await;
    a.mat.shutdown();
    b.mat.shutdown();
}

/// The same, but B then deleted its day: what it wrote there stays deleted.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_day_merged_away_and_deleted_by_hand_stays_deleted() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    met(&a, &b, &SPACE).await;
    a.note_today("A's note").await;
    b.note_today("B's note").await;
    a.sync_from(&b).await;
    let since = b.note_today("written since").await;
    let day = BlockId::from_trusted(&b.page_of(&since).await.unwrap());
    b.delete(&day).await;

    a.sync_from(&b).await;
    b.sync_from(&a).await;
    a.sync_from(&b).await;

    for dev in [&a, &b] {
        assert!(dev.trashed(&since).await, "{}", dev.id);
        assert!(dev.trashed(&day).await, "{}", dev.id);
        assert_eq!(dev.divergences().await, Vec::<String>::new(), "{}", dev.id);
    }
    assert_same_notes(&a, &b, &SPACE).await;
    a.mat.shutdown();
    b.mat.shutdown();
}
