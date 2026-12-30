//! The undo and redo of a change to a block another device has put in the
//! Trash since: both devices keep showing the same block (#7851).

use super::bootstrap::{SPACE_PERSONAL_ULID, SPACE_WORK_ULID};
use super::two_device_move_tests::{Device, assert_same_notes, met, settle};
use agaric_core::ulid::BlockId;
use agaric_store::op::OpRef;

/// What a block shows: its text and space, tags, properties and files.
type Shown = (
    Option<(String, Option<String>)>,
    Vec<String>,
    Vec<(String, String)>,
    Vec<String>,
);

struct Notes {
    a: Device,
    b: Device,
    page: BlockId,
    block: BlockId,
    tag: BlockId,
    files: tempfile::TempDir,
}

impl Notes {
    async fn new() -> Self {
        let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
        let page = a.page("Plan", SPACE_WORK_ULID).await;
        let block = a.block(&page, "first").await;
        let tag = a.work_tag("red").await;
        met(&a, &b).await;
        Self {
            a,
            b,
            page,
            block,
            tag,
            files: tempfile::TempDir::new().unwrap(),
        }
    }

    async fn add_file(&self) {
        crate::commands::attachments::add_attachment_with_bytes_inner(
            &self.a.pool,
            self.a.id,
            &self.a.mat,
            self.files.path(),
            self.block.clone(),
            "photo.png".to_owned(),
            "image/png".to_owned(),
            b"photo".to_vec(),
        )
        .await
        .unwrap();
        self.a.mat.flush_background().await.unwrap();
    }

    async fn file(&self) -> agaric_core::ulid::AttachmentId {
        let id: String = sqlx::query_scalar("SELECT id FROM attachments")
            .fetch_one(&self.a.pool)
            .await
            .unwrap();
        agaric_core::ulid::AttachmentId::from_trusted(&id)
    }

    async fn shown_on(&self, dev: &Device) -> Shown {
        let files = sqlx::query_scalar("SELECT filename FROM attachments WHERE block_id = ?")
            .bind(self.block.as_str())
            .fetch_all(&dev.pool)
            .await
            .unwrap();
        (
            dev.row(&self.block).await,
            dev.tags(&self.block).await,
            dev.text_properties(&self.block).await,
            files,
        )
    }

    /// Both devices show `expected` for the block in the Trash, and still do
    /// once it is restored on either of them. Leaves it in the Trash.
    async fn both_show(&self, expected: &Shown, trashed_at: i64, when: &str) -> i64 {
        let (a, b) = (&self.a, &self.b);
        let mut at = trashed_at;
        settle(a, b).await;
        for (dev, name) in [(a, "A"), (b, "B")] {
            let shown = self.shown_on(dev).await;
            assert_eq!(&shown, expected, "{when}, in the Trash, on {name}");
        }
        for restored_on in [a, b] {
            restored_on.restore(&self.block, at).await;
            settle(a, b).await;
            for dev in [a, b] {
                assert_eq!(
                    &self.shown_on(dev).await,
                    expected,
                    "{when}, restored on {}, on {}",
                    restored_on.id,
                    dev.id
                );
            }
            assert_same_notes(a, b).await;
            at = b.delete(&self.block).await;
            settle(a, b).await;
        }
        at
    }

    /// A makes `change`, B trashes the block, and the two sync. A then undoes
    /// the change and redoes it.
    async fn change_undone_in_the_trash(&self, change: impl AsyncFn(&Self)) {
        let before = self.shown_on(&self.a).await;
        change(self).await;
        let after = self.shown_on(&self.a).await;
        assert_ne!(before, after, "the change shows");
        let changed = self.a.newest_op().await;
        settle(&self.a, &self.b).await;
        let at = self.b.delete(&self.block).await;
        settle(&self.a, &self.b).await;

        let undo = self.a.undo(changed).await;
        let at = self.both_show(&before, at, "undone").await;
        self.a.redo(undo).await;
        self.both_show(&after, at, "redone").await;
        self.a.mat.shutdown();
        self.b.mat.shutdown();
    }
}

impl Device {
    /// The op this device appended last.
    async fn newest_op(&self) -> OpRef {
        let seq = sqlx::query_scalar(
            "SELECT MAX(seq) FROM op_log WHERE device_id = ? AND is_replicated = 0",
        )
        .bind(self.id)
        .fetch_one(&self.pool)
        .await
        .unwrap();
        OpRef {
            device_id: self.id.to_owned(),
            seq,
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_added_tag_undone_in_the_trash_is_gone_on_both_devices_7851() {
    let n = Notes::new().await;
    n.change_undone_in_the_trash(async |n| n.a.add_tag(&n.block, &n.tag).await)
        .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_removed_tag_undone_in_the_trash_is_back_on_both_devices_7851() {
    let n = Notes::new().await;
    n.a.add_tag(&n.block, &n.tag).await;
    n.change_undone_in_the_trash(async |n| {
        crate::commands::remove_tag_inner(
            &n.a.pool,
            n.a.id,
            &n.a.mat,
            n.block.clone(),
            n.tag.clone(),
        )
        .await
        .unwrap();
        n.a.mat.flush_background().await.unwrap();
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_first_property_undone_in_the_trash_is_gone_on_both_devices_7851() {
    let n = Notes::new().await;
    n.change_undone_in_the_trash(async |n| n.a.set_text(&n.block, "kind", "book").await)
        .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_changed_property_undone_in_the_trash_is_back_on_both_devices_7851() {
    let n = Notes::new().await;
    n.a.set_text(&n.block, "kind", "book").await;
    n.change_undone_in_the_trash(async |n| n.a.set_text(&n.block, "kind", "film").await)
        .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_deleted_property_undone_in_the_trash_is_back_on_both_devices_7851() {
    let n = Notes::new().await;
    n.a.set_text(&n.block, "kind", "book").await;
    n.change_undone_in_the_trash(async |n| n.a.delete_property(&n.block, "kind").await)
        .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_added_file_undone_in_the_trash_is_gone_on_both_devices_7851() {
    let n = Notes::new().await;
    n.change_undone_in_the_trash(async |n| n.add_file().await)
        .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_renamed_file_undone_in_the_trash_has_its_name_back_on_both_devices_7851() {
    let n = Notes::new().await;
    n.add_file().await;
    n.change_undone_in_the_trash(async |n| {
        crate::commands::attachments::rename_attachment_inner(
            &n.a.pool,
            n.a.id,
            &n.a.mat,
            n.file().await,
            "holiday.png".to_owned(),
        )
        .await
        .unwrap();
        n.a.mat.flush_background().await.unwrap();
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_removed_file_undone_in_the_trash_is_back_on_both_devices_7851() {
    let n = Notes::new().await;
    n.add_file().await;
    n.change_undone_in_the_trash(async |n| {
        crate::commands::attachments::delete_attachment_inner(
            &n.a.pool,
            n.a.id,
            &n.a.mat,
            n.files.path(),
            n.file().await,
        )
        .await
        .unwrap();
        n.a.mat.flush_background().await.unwrap();
    })
    .await;
}

/// The batch undo and the point-in-time restore take back several changes at
/// once, through the same writes.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_page_restored_to_a_point_before_a_trashed_block_s_changes_7851() {
    let n = Notes::new().await;
    let point = n.a.newest_op().await;
    let before = n.shown_on(&n.a).await;
    n.a.add_tag(&n.block, &n.tag).await;
    n.a.set_text(&n.block, "kind", "book").await;
    settle(&n.a, &n.b).await;
    let at = n.b.delete(&n.block).await;
    settle(&n.a, &n.b).await;

    let restored = crate::commands::restore_page_to_op_inner(
        &n.a.pool,
        n.a.id,
        &n.a.mat,
        n.page.to_string(),
        point.device_id,
        point.seq,
    )
    .await
    .unwrap();
    n.a.mat.flush_background().await.unwrap();
    assert_eq!(restored.ops_reverted, 2);
    n.both_show(&before, at, "restored to the point").await;
    n.a.mat.shutdown();
    n.b.mat.shutdown();
}

/// Its text and its place are refused, not undone on this device alone.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_edit_or_a_move_is_not_undone_in_the_trash_7851() {
    let n = Notes::new().await;
    let other = n.a.block(&n.page, "other").await;
    n.a.edit(&n.block, "edited").await;
    let edit = n.a.newest_op().await;
    n.a.move_under(&n.block, &other).await;
    let moved = n.a.newest_op().await;
    let after = n.shown_on(&n.a).await;
    settle(&n.a, &n.b).await;
    let at = n.b.delete(&n.block).await;
    settle(&n.a, &n.b).await;

    for op in [edit, moved] {
        let refused = crate::commands::undo_op_inner(&n.a.pool, n.a.id, &n.a.mat, op)
            .await
            .unwrap_err();
        assert!(
            matches!(refused, agaric_core::error::AppError::NonReversible { .. }),
            "{refused:?}"
        );
    }
    n.both_show(&after, at, "refused").await;
    n.a.mat.shutdown();
    n.b.mat.shutdown();
}

/// A page moved to another space, trashed there, and moved back by an undo.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_page_s_move_undone_in_the_trash_moves_it_back_on_both_devices_7851() {
    let n = Notes::new().await;
    n.a.move_page(&n.page, SPACE_PERSONAL_ULID).await;
    let moved = n.a.newest_op().await;
    settle(&n.a, &n.b).await;
    let at = n.b.delete(&n.page).await;
    settle(&n.a, &n.b).await;

    n.a.undo(moved).await;
    settle(&n.a, &n.b).await;
    for dev in [&n.a, &n.b] {
        for block in [&n.page, &n.block] {
            assert_eq!(
                dev.space_of(block).as_deref(),
                Some(SPACE_WORK_ULID),
                "{}",
                dev.id
            );
            assert_eq!(
                dev.row(block).await.unwrap().1.as_deref(),
                Some(SPACE_WORK_ULID),
                "{}",
                dev.id
            );
        }
    }
    n.b.restore(&n.page, at).await;
    settle(&n.a, &n.b).await;
    assert_same_notes(&n.a, &n.b).await;
    n.a.mat.shutdown();
    n.b.mat.shutdown();
}

/// A page below the one that moves back stays in the space it is in, and in
/// the Trash.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_page_s_move_undone_in_the_trash_leaves_the_page_below_it_there_7901() {
    let n = Notes::new().await;
    n.a.move_page(&n.page, SPACE_PERSONAL_ULID).await;
    let moved = n.a.newest_op().await;
    let below = n.a.page("Part", SPACE_PERSONAL_ULID).await;
    n.a.drag(&below, &n.page, 0).await;
    settle(&n.a, &n.b).await;
    n.b.delete(&n.page).await;
    settle(&n.a, &n.b).await;

    n.a.undo(moved).await;
    settle(&n.a, &n.b).await;

    for dev in [&n.a, &n.b] {
        assert!(dev.trash_times().await.contains_key("Part"), "{}", dev.id);
    }
    assert_same_notes(&n.a, &n.b).await;
    n.a.mat.shutdown();
    n.b.mat.shutdown();
}

/// A space block has no space of its own: its doc is the space's.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_space_s_rename_undone_reaches_the_other_device_7851() {
    let n = Notes::new().await;
    let work = BlockId::from_trusted(SPACE_WORK_ULID);
    n.a.edit(&work, "Office").await;
    settle(&n.a, &n.b).await;
    assert_eq!(n.b.row(&work).await.unwrap().0, "Office");
    n.a.undo(n.a.newest_op().await).await;
    settle(&n.a, &n.b).await;
    assert_eq!(n.b.row(&work).await.unwrap().0, "Work");
    assert_same_notes(&n.a, &n.b).await;
    n.a.mat.shutdown();
    n.b.mat.shutdown();
}

/// The same for a space itself: put in the Trash and taken out by an undo.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_space_s_delete_undone_reaches_the_other_device_7851() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let third = a.space("Third").await;
    met(&a, &b).await;
    a.delete(&third).await;
    let deleted = a.newest_op().await;
    settle(&a, &b).await;
    assert!(b.trashed(&third).await);
    let undo = a.undo(deleted).await;
    settle(&a, &b).await;
    assert!(!b.trashed(&third).await, "undone");
    a.redo(undo).await;
    settle(&a, &b).await;
    assert!(b.trashed(&third).await, "redone");
    assert_same_notes(&a, &b).await;
    a.mat.shutdown();
    b.mat.shutdown();
}

/// A create, a delete and a restore undone when the other device has trashed
/// the block since: the later delete stands, as nothing undoes it.
async fn undone_in_the_trash_leaves_it_there(which: &str) {
    let n = Notes::new().await;
    let create = n.a.create_of(&n.block).await;
    let child = n.a.block(&n.block, "under it").await;
    let at = n.a.delete(&n.block).await;
    let delete = n.a.newest_op().await;
    n.a.restore(&n.block, at).await;
    let restore = n.a.newest_op().await;
    settle(&n.a, &n.b).await;
    let shown = n.shown_on(&n.a).await;
    let at = n.b.delete(&n.block).await;
    settle(&n.a, &n.b).await;

    n.a.undo(match which {
        "create" => create,
        "delete" => delete,
        _ => restore,
    })
    .await;
    settle(&n.a, &n.b).await;
    for dev in [&n.a, &n.b] {
        assert!(dev.trashed(&n.block).await, "{which}, on {}", dev.id);
        assert!(dev.trashed(&child).await, "{which}, child, on {}", dev.id);
    }
    n.both_show(&shown, at, which).await;
    n.a.mat.shutdown();
    n.b.mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_create_undone_in_the_trash_leaves_the_block_there_7851() {
    undone_in_the_trash_leaves_it_there("create").await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_delete_undone_in_the_trash_leaves_the_block_there_7851() {
    undone_in_the_trash_leaves_it_there("delete").await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_restore_undone_in_the_trash_leaves_the_block_there_7851() {
    undone_in_the_trash_leaves_it_there("restore").await;
}
