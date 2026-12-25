//! The undo of an edit, and what another device wrote in the same text
//! meanwhile.

use super::bootstrap::SPACE_PERSONAL_ULID;
use super::two_device_move_tests::{Device, assert_same_notes, met, settle};
use agaric_core::ulid::BlockId;
use agaric_store::op::OpRef;

const SPACE: [&str; 1] = [SPACE_PERSONAL_ULID];

impl Device {
    /// Edit `block`. Returns the edit's op, which an undo names.
    async fn write(&self, block: &BlockId, text: &str) -> OpRef {
        self.edit(block, text).await;
        let seq = sqlx::query_scalar("SELECT MAX(seq) FROM op_log WHERE device_id = ?")
            .bind(self.id)
            .fetch_one(&self.pool)
            .await
            .unwrap();
        OpRef {
            device_id: self.id.into(),
            seq,
        }
    }

    async fn text(&self, block: &BlockId) -> String {
        self.row(block).await.unwrap().0
    }
}

/// B writes in a line, A's words arrive in it, and B undoes: only B's own
/// words go, and redo brings back only those.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_and_redo_of_an_edit_keep_what_another_device_wrote_in_the_line() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let page = a.page("Shopping", SPACE_PERSONAL_ULID).await;
    let line = a.block(&page, "milk").await;
    met(&a, &b, &SPACE).await;

    let bread = b.write(&line, "bread, milk").await;
    let two = b.write(&line, "two bread, milk").await;
    a.edit(&line, "milk and eggs").await;
    b.pull(&a, &SPACE).await;
    assert_eq!(b.text(&line).await, "two bread, milk and eggs");

    let two = b.undo(two).await;
    assert_eq!(b.text(&line).await, "bread, milk and eggs");
    let bread = b.undo(bread).await;
    assert_eq!(b.text(&line).await, "milk and eggs");

    b.redo(bread).await;
    assert_eq!(b.text(&line).await, "bread, milk and eggs");
    b.redo(two).await;
    assert_eq!(b.text(&line).await, "two bread, milk and eggs");

    settle(&a, &b, &SPACE).await;
    assert_same_notes(&a, &b, &SPACE).await;
}
