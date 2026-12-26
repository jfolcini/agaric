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

/// On one device an undo or redo gives the text it always gave, in whatever
/// order the edits of a line are taken back: the one its op recorded.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn on_one_device_an_undo_puts_back_the_text_its_edit_found() {
    let (first, second) = ("one two", "one two three");
    let a = Device::new("device-A").await;
    let page = a.page("Shopping", SPACE_PERSONAL_ULID).await;
    let edited = async || {
        let line = a.block(&page, "one").await;
        let ab = a.write(&line, first).await;
        let bc = a.write(&line, second).await;
        (line, ab, bc)
    };

    // The first of two edits, while the second one shows; then its redo.
    let (line, ab, bc) = edited().await;
    let undone = a.undo(ab).await;
    assert_eq!(a.text(&line).await, "one");
    a.redo(undone).await;
    assert_eq!(a.text(&line).await, first);
    a.undo(bc).await;
    assert_eq!(a.text(&line).await, first);

    // The same after an undo and redo of the second.
    let (line, ab, bc) = edited().await;
    let undone = a.undo(bc).await;
    a.redo(undone).await;
    assert_eq!(a.text(&line).await, second);
    a.undo(ab).await;
    assert_eq!(a.text(&line).await, "one");

    // Both in one step.
    let (line, ab, bc) = edited().await;
    crate::commands::undo_ops_inner(&a.pool, a.id, &a.mat, vec![bc, ab])
        .await
        .unwrap();
    assert_eq!(a.text(&line).await, "one");

    // A redo after a later edit.
    let line = a.block(&page, "one").await;
    let ab = a.write(&line, first).await;
    let undone = a.undo(ab).await;
    a.write(&line, "zero one").await;
    a.redo(undone).await;
    assert_eq!(a.text(&line).await, first);

    // Two later edits taken back in the order they were made.
    let (line, ab, bc) = edited().await;
    let cd = a.write(&line, "one two three four").await;
    a.undo(bc).await;
    a.undo(cd).await;
    assert_eq!(a.text(&line).await, second);
    a.undo(ab).await;
    assert_eq!(a.text(&line).await, "one");

    // The first of three undone and redone, then the last undone.
    let line = a.block(&page, "buy").await;
    let red = a.write(&line, "buy red wine").await;
    a.write(&line, "buy wine").await;
    let none = a.write(&line, "buy ").await;
    let undone = a.undo(red).await;
    a.redo(undone).await;
    assert_eq!(a.text(&line).await, "buy red wine");
    a.undo(none).await;
    assert_eq!(a.text(&line).await, "buy wine");
}

/// Random edits, undos and redos of one line on one device: none is replayed,
/// so each gives the text its op recorded.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn on_one_device_no_undo_or_redo_is_replayed() {
    let a = Device::new("device-A").await;
    let page = a.page("Shopping", SPACE_PERSONAL_ULID).await;
    for seed in 0..40_u64 {
        let line = a.block(&page, "a line").await;
        let (mut edits, mut undos) = (Vec::new(), Vec::new());
        let mut roll = seed;
        for step in 0..20 {
            roll = roll
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            let pick = usize::try_from(roll >> 40).unwrap();
            match pick % 5 {
                0 | 1 if !edits.is_empty() => {
                    let edit = edits.swap_remove(pick / 5 % edits.len());
                    undos.push(a.undo(edit).await);
                }
                2 if !undos.is_empty() => {
                    let undo = undos.swap_remove(pick / 5 % undos.len());
                    edits.push(a.redo(undo).await);
                }
                _ => {
                    let mut text = a.text(&line).await;
                    let at = pick / 5 % (text.len() + 1);
                    if pick % 2 == 0 {
                        text.truncate(at);
                    }
                    text.insert_str(at, &format!("{step} "));
                    edits.push(a.write(&line, &text).await);
                }
            }
        }
    }
    let replayed: Vec<String> = sqlx::query_scalar(
        "SELECT payload FROM op_log WHERE json_extract(payload, '$.prior_text') IS NOT NULL",
    )
    .fetch_all(&a.pool)
    .await
    .unwrap();
    assert!(replayed.is_empty(), "{replayed:#?}");
}
