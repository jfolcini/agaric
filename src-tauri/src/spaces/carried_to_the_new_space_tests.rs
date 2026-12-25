//! A moved the page to another space; what B, which had not heard, did on it
//! follows the page there (#7775).

use super::bootstrap::{SPACE_PERSONAL_ULID, SPACE_WORK_ULID};
use super::tests::deferred_purges;
use super::two_device_move_tests::{Device, assert_same_notes, met, settle};
use agaric_core::ulid::{ActiveBlockId, BlockId};

const WORK: &str = SPACE_WORK_ULID;
const PERSONAL: &str = SPACE_PERSONAL_ULID;
const BOTH: [&str; 2] = [PERSONAL, WORK];

fn active(block: &BlockId) -> ActiveBlockId {
    ActiveBlockId::from(block.to_string())
}

/// One block of [`Device::outline`]: `(id, parent, content, task state)`.
type Row = (String, Option<String>, String, Option<String>);

impl Device {
    pub(super) async fn drag(&self, block: &BlockId, under: &BlockId, index: i64) {
        crate::commands::move_block_inner(
            &self.pool,
            self.id,
            &self.mat,
            block.clone(),
            Some(under.clone()),
            index,
        )
        .await
        .unwrap();
        self.mat.flush_background().await.unwrap();
    }

    pub(super) async fn set(&self, block: &BlockId, key: &str, text: &str) {
        crate::commands::set_property_inner(
            &self.pool,
            self.id,
            &self.mat,
            active(block),
            key.to_owned(),
            Some(text.to_owned()),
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

    pub(super) async fn unset(&self, block: &BlockId, key: &str) {
        crate::commands::delete_property_inner(
            &self.pool,
            self.id,
            &self.mat,
            active(block),
            key.to_owned(),
        )
        .await
        .unwrap();
        self.mat.flush_background().await.unwrap();
    }

    pub(super) async fn task(&self, block: &BlockId, state: &str) {
        crate::commands::set_todo_state_inner(
            &self.pool,
            self.id,
            &self.mat,
            active(block),
            Some(state.to_owned()),
        )
        .await
        .unwrap();
        self.mat.flush_background().await.unwrap();
    }

    async fn define(&self, space: &str, key: &str) {
        crate::commands::create_property_def_inner(
            &self.pool,
            self.id,
            &self.mat,
            space,
            key.to_owned(),
            "text".to_owned(),
            None,
        )
        .await
        .unwrap();
        self.mat.flush_background().await.unwrap();
    }

    pub(super) async fn tag_block(&self, name: &str, space: &str) -> BlockId {
        let tag = crate::commands::create_block_inner_with_space(
            &self.pool,
            self.id,
            &self.mat,
            "tag".into(),
            name.to_owned(),
            None,
            None,
            &agaric_store::space::SpaceScope::Active(agaric_store::space::SpaceId::from_trusted(
                space,
            )),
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

    pub(super) async fn untag(&self, block: &BlockId, tag: &BlockId) {
        crate::commands::remove_tag_inner(
            &self.pool,
            self.id,
            &self.mat,
            block.clone(),
            tag.clone(),
        )
        .await
        .unwrap();
        self.mat.flush_background().await.unwrap();
    }

    pub(super) async fn trash(&self, block: &BlockId) {
        crate::commands::delete_block_inner(&self.pool, self.id, &self.mat, block.clone())
            .await
            .unwrap();
        self.mat.flush_background().await.unwrap();
    }

    /// The live blocks under `page` in reading order, two spaces a level:
    /// text, task state, then properties and tags.
    pub(super) async fn outline(&self, page: &BlockId) -> Vec<String> {
        let rows: Vec<Row> = sqlx::query_as(
            "SELECT id, parent_id, content, todo_state FROM blocks \
             WHERE page_id = ? AND deleted_at IS NULL ORDER BY position, id",
        )
        .bind(page.as_str())
        .fetch_all(&self.pool)
        .await
        .unwrap();
        let mut lines = Vec::new();
        let mut pending = vec![(0, page.to_string())];
        while let Some((depth, id)) = pending.pop() {
            if depth > 0 {
                let (_, _, text, state) = rows.iter().find(|r| r.0 == id).unwrap();
                let mut line = format!("{}{text}", "  ".repeat(depth - 1));
                line.extend(state.iter().map(|state| format!(" {state}")));
                for extra in self.properties_and_tags(&id).await {
                    line.push(' ');
                    line.push_str(&extra);
                }
                lines.push(line);
            }
            let under = rows.iter().filter(|r| r.1.as_deref() == Some(id.as_str()));
            let mut under: Vec<_> = under.map(|r| (depth + 1, r.0.clone())).collect();
            under.reverse();
            pending.extend(under);
        }
        lines
    }

    async fn properties_and_tags(&self, block: &str) -> Vec<String> {
        sqlx::query_scalar(
            "SELECT entry FROM ( \
                 SELECT 0 AS kind, key || '=' || value_text AS entry FROM block_properties \
                  WHERE block_id = ?1 AND value_text IS NOT NULL \
                 UNION ALL \
                 SELECT 1, '#' || t.content FROM block_tags bt JOIN blocks t ON t.id = bt.tag_id \
                  WHERE bt.block_id = ?1 \
             ) ORDER BY kind, entry",
        )
        .bind(block)
        .fetch_all(&self.pool)
        .await
        .unwrap()
    }

    async fn detach(&self, file: BlockId) {
        let dir = std::path::Path::new("unused");
        crate::commands::attachments::delete_attachment_inner(
            &self.pool, self.id, &self.mat, dir, file,
        )
        .await
        .unwrap();
        self.mat.flush_background().await.unwrap();
    }

    async fn rename_file(&self, file: BlockId, name: &str) {
        crate::commands::attachments::rename_attachment_inner(
            &self.pool,
            self.id,
            &self.mat,
            file,
            name.to_owned(),
        )
        .await
        .unwrap();
        self.mat.flush_background().await.unwrap();
    }

    /// Undo this device's last `op_type`. Returns the undo's own op.
    async fn undo_last(&self, op_type: &str) -> agaric_store::op::OpRef {
        let seq = sqlx::query_scalar(
            "SELECT MAX(seq) FROM op_log WHERE device_id = ? AND op_type = ? AND is_undo = 0",
        )
        .bind(self.id)
        .bind(op_type)
        .fetch_one(&self.pool)
        .await
        .unwrap();
        let device_id = self.id.to_owned();
        self.undo(agaric_store::op::OpRef { device_id, seq }).await
    }

    /// Delete `block` for good, from the Trash or from the page.
    async fn delete_for_good(&self, block: &BlockId) {
        if !self.trashed(block).await {
            self.trash(block).await;
        }
        crate::commands::purge_block_inner(&self.pool, self.id, &self.mat, block.clone())
            .await
            .unwrap();
        self.mat.flush_background().await.unwrap();
    }

    /// The titles of the pages in the Trash.
    pub(super) async fn trashed_pages(&self) -> Vec<String> {
        sqlx::query_scalar(
            "SELECT content FROM blocks \
             WHERE block_type = 'page' AND deleted_at IS NOT NULL ORDER BY id",
        )
        .fetch_all(&self.pool)
        .await
        .unwrap()
    }

    /// When each block in the Trash was put there, by its text.
    async fn trash_times(&self) -> std::collections::BTreeMap<String, i64> {
        sqlx::query_as("SELECT content, deleted_at FROM blocks WHERE deleted_at IS NOT NULL")
            .fetch_all(&self.pool)
            .await
            .unwrap()
            .into_iter()
            .collect()
    }

    /// When `block` went to the Trash, as the doc of `space` has it.
    fn trashed_in_doc(&self, block: &BlockId, space: &str) -> Option<String> {
        let space = agaric_store::space::SpaceId::from_trusted(space);
        self.mat
            .loro_state()
            .registry
            .with_engine(&space, self.id, |engine| {
                engine.read_deleted_at(block.as_str())
            })
            .unwrap()
            .unwrap()
    }

    /// The page `block` is on and whether it is in the Trash.
    async fn placed(&self, block: &BlockId) -> Option<(Option<String>, Option<String>, bool)> {
        sqlx::query_as("SELECT page_id, space_id, deleted_at IS NOT NULL FROM blocks WHERE id = ?")
            .bind(block.as_str())
            .fetch_optional(&self.pool)
            .await
            .unwrap()
    }
}

/// Two devices that both have a page "Plan" of `N` blocks "1", "2", … in Work.
async fn plan<const N: usize>() -> (Device, Device, BlockId, [BlockId; N]) {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let page = a.page("Plan", WORK).await;
    let mut blocks = Vec::new();
    for n in 1..=N {
        blocks.push(a.block(&page, &n.to_string()).await);
    }
    met(&a, &b, &BOTH).await;
    (a, b, page, blocks.try_into().unwrap())
}

/// After a few syncs both devices show `outline` on the page, in Personal,
/// with nothing in the Trash and nothing waiting.
async fn ends_as(a: &Device, b: &Device, page: &BlockId, outline: &[&str]) {
    settle(a, b, &BOTH).await;
    assert_shown(a, b, page, outline).await;
    for device in [a, b] {
        assert_eq!(device.trashed_pages().await, [""; 0], "{}", device.id);
    }
}

async fn assert_shown(a: &Device, b: &Device, page: &BlockId, outline: &[&str]) {
    for device in [a, b] {
        assert_eq!(device.outline(page).await, outline, "{}", device.id);
        assert_eq!(device.holders(page), [PERSONAL], "{}", device.id);
        assert_eq!(
            deferred_purges(&device.pool).await,
            [""; 0],
            "{}",
            device.id
        );
    }
    assert_same_notes(a, b, &BOTH).await;
}

// Properties, task states and tags.

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_property_and_a_task_state_follow_the_page_7775() {
    let (a, b, page, [one, two]) = plan().await;
    a.set(&two, "stage", "draft").await;
    met(&a, &b, &BOTH).await;

    b.set(&one, "kind", "from B").await;
    b.task(&one, "DOING").await;
    b.unset(&two, "stage").await;
    a.move_page(&page, PERSONAL).await;

    ends_as(&a, &b, &page, &["1 DOING kind=from B", "2"]).await;
}

/// Where both changed one key, the value of the device that did not move
/// the page stays, as for text; other keys merge.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_key_both_devices_changed_keeps_the_value_of_the_one_that_did_not_move_7775() {
    let (a, b, page, [one]) = plan().await;

    b.set(&one, "both", "from B").await;
    b.set(&one, "only-b", "from B").await;
    b.task(&one, "DOING").await;
    a.set(&one, "both", "from A before").await;
    a.move_page(&page, PERSONAL).await;
    a.set(&one, "both", "from A after").await;
    a.set(&one, "only-a", "from A").await;
    a.task(&one, "DONE").await;

    settle(&a, &b, &BOTH).await;
    for device in [&a, &b] {
        let shown = device.outline(&page).await;
        assert!(
            shown[0].starts_with("1 DOING both=from B")
                && shown[0].contains("only-a=from A")
                && shown[0].contains("only-b=from B"),
            "{}: {shown:?}",
            device.id
        );
    }
    assert_same_notes(&a, &b, &BOTH).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_tag_added_or_removed_follows_the_page_7775() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let page = a.page("Plan", WORK).await;
    let (one, two) = (a.block(&page, "1").await, a.block(&page, "2").await);
    let old = a.tag_block("old", WORK).await;
    let new = a.tag_block("new", WORK).await;
    let other = a.tag_block("other", WORK).await;
    a.add_tag(&one, &old).await;
    a.add_tag(&one, &other).await;
    met(&a, &b, &BOTH).await;

    b.untag(&one, &old).await;
    b.add_tag(&one, &new).await;
    b.add_tag(&two, &new).await;
    a.move_page(&page, PERSONAL).await;

    ends_as(&a, &b, &page, &["1 #new #other", "2 #new"]).await;
}

/// The two spaces define the key differently: its value is not carried.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_value_the_new_space_defines_otherwise_is_not_carried_7775() {
    let (a, b, page, [one]) = plan().await;
    a.define(WORK, "kind").await;
    a.define(WORK, "stage").await;
    a.define(PERSONAL, "stage").await;
    met(&a, &b, &BOTH).await;

    b.set(&one, "kind", "from B").await;
    b.set(&one, "stage", "from B").await;
    a.move_page(&page, PERSONAL).await;

    ends_as(&a, &b, &page, &["1 stage=from B"]).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_file_and_an_alias_follow_the_page_7775() {
    let (a, b, page, [one]) = plan().await;
    let dir = tempfile::TempDir::new().unwrap();
    b.attach(dir.path(), &one, "from B.png").await;
    b.set_aliases(&page, &["from B"]).await;
    a.move_page(&page, PERSONAL).await;
    settle(&a, &b, &BOTH).await;

    for device in [&a, &b] {
        assert_eq!(
            device.attachments(&one).await,
            ["from B.png"],
            "{}",
            device.id
        );
        assert_eq!(device.aliases(&page).await, ["from B"], "{}", device.id);
    }
    assert_same_notes(&a, &b, &BOTH).await;
}

// Order.

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_new_order_follows_the_page_7775() {
    let (a, b, page, [one, two, three]) = plan().await;

    b.drag(&three, &page, 0).await;
    b.drag(&one, &two, 0).await;
    a.move_page(&page, PERSONAL).await;

    ends_as(&a, &b, &page, &["3", "2", "  1"]).await;
}

/// A block only one device has stays beside the neighbour it had.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_new_order_keeps_what_each_device_added_beside_its_neighbour_7775() {
    let (a, b, page, [one, two, three]) = plan().await;

    b.drag(&three, &page, 0).await;
    let on_b = b.block(&page, "B's").await;
    b.drag(&on_b, &page, 2).await;
    a.move_page(&page, PERSONAL).await;
    let on_a = a.block(&page, "A's").await;
    a.drag(&on_a, &page, 2).await;
    assert_eq!(b.outline(&page).await, ["3", "1", "B's", "2"]);
    assert_eq!(a.outline(&page).await, ["1", "2", "A's", "3"]);

    ends_as(&a, &b, &page, &["3", "1", "B's", "2", "A's"]).await;
    let _ = (one, two);
}

// Deletes.

/// The Trash of the new space gets the block, also when the other device
/// had edited it, and everything under it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_deleted_offline_goes_to_the_trash_of_the_new_space_7775() {
    let (a, b, page, [one, two]) = plan().await;
    let under = a.block(&two, "2.1").await;
    met(&a, &b, &BOTH).await;

    b.trash(&two).await;
    a.move_page(&page, PERSONAL).await;
    a.edit(&two, "edited on A").await;
    let added = a.block(&two, "added on A").await;

    ends_as(&a, &b, &page, &["1"]).await;
    for device in [&a, &b] {
        for block in [&two, &under, &added] {
            assert_eq!(
                device.placed(block).await,
                Some((Some(page.to_string()), Some(PERSONAL.to_owned()), true)),
                "{}: {block}",
                device.id
            );
        }
        assert_eq!(
            device.row(&two).await.unwrap().0,
            "edited on A",
            "{}",
            device.id
        );
    }
    let _ = one;
}

/// B took a block out of the Trash; A moved the page with the block still
/// in it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_restored_offline_is_back_on_the_moved_page_7775() {
    let (a, b, page, [_, two]) = plan().await;
    a.trash(&two).await;
    met(&a, &b, &BOTH).await;

    b.restore(&two, b.trash_times().await["2"]).await;
    a.move_page(&page, PERSONAL).await;

    ends_as(&a, &b, &page, &["1", "2"]).await;
}

/// The block under it had been deleted before it, and stays in the Trash.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_restore_leaves_what_was_deleted_at_another_time_in_the_trash_7775() {
    let (a, b, page, [_, two]) = plan().await;
    let gone = a.block(&two, "gone before").await;
    a.block(&two, "gone with it").await;
    a.trash(&gone).await;
    a.trash(&two).await;
    met(&a, &b, &BOTH).await;
    let trashed_at = a.trash_times().await["gone before"];

    b.restore(&two, b.trash_times().await["2"]).await;
    a.move_page(&page, PERSONAL).await;

    settle(&a, &b, &BOTH).await;
    assert_shown(&a, &b, &page, &["1", "2", "  gone with it"]).await;
    for device in [&a, &b] {
        let trash = device.trash_times().await;
        assert_eq!(trash.len(), 1, "{}", device.id);
        assert_eq!(trash["gone before"], trashed_at, "{}", device.id);
    }
}

/// What B adds under the restored block is live with it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_added_under_one_restored_offline_is_not_in_the_trash_7775() {
    let (a, b, page, [_, two]) = plan().await;
    a.trash(&two).await;
    met(&a, &b, &BOTH).await;

    let deleted_at = a.trash_times().await["2"];
    b.restore(&two, deleted_at).await;
    b.block(&two, "under 2").await;
    a.move_page(&page, PERSONAL).await;

    ends_as(&a, &b, &page, &["1", "2", "  under 2"]).await;
}

// A block dragged under one just written.

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_dragged_under_a_new_one_follows_the_page_7775() {
    let (a, b, page, [_, two]) = plan().await;

    let new = b.block(&page, "new").await;
    b.drag(&two, &new, 0).await;
    b.edit(&two, "2, edited").await;
    a.move_page(&page, PERSONAL).await;

    ends_as(&a, &b, &page, &["1", "new", "  2, edited"]).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_dragged_from_another_page_under_a_new_one_follows_the_page_7775() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let (page, other) = (a.page("Plan", WORK).await, a.page("Other", WORK).await);
    let one = a.block(&page, "1").await;
    let dragged = a.block(&other, "dragged").await;
    a.block(&dragged, "under it").await;
    met(&a, &b, &BOTH).await;

    let new = b.block(&page, "new").await;
    b.drag(&dragged, &new, 0).await;
    a.edit(&dragged, "dragged, edited on A").await;
    a.move_page(&page, PERSONAL).await;

    let outline = ["1", "new", "  dragged, edited on A", "    under it"];
    ends_as(&a, &b, &page, &outline).await;
    let _ = one;
}

/// The device that moved the page hears of the drag before the one that
/// dragged has heard of the move.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_dragged_block_is_not_lost_when_the_moving_device_pulls_first_7775() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let (page, other) = (a.page("Plan", WORK).await, a.page("Other", WORK).await);
    a.block(&page, "1").await;
    let dragged = a.block(&other, "dragged").await;
    met(&a, &b, &BOTH).await;

    let new = b.block(&page, "new").await;
    b.drag(&dragged, &new, 0).await;
    a.move_page(&page, PERSONAL).await;
    a.pull(&b, &BOTH).await;
    assert!(a.row(&dragged).await.is_some(), "A still has the block");
    a.edit(&dragged, "dragged, edited on A").await;

    let outline = ["1", "new", "  dragged, edited on A"];
    ends_as(&a, &b, &page, &outline).await;
}

/// Only B has the two blocks, and B wrote the one below first.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn new_blocks_under_each_other_wait_for_the_new_doc_together_7775() {
    let (a, b, page, [_]) = plan().await;
    let below = b.block(&page, "below").await;
    let above = b.block(&page, "above").await;
    b.drag(&below, &above, 0).await;
    a.move_page(&page, PERSONAL).await;
    b.pull(&a, &[WORK]).await;

    ends_as(&a, &b, &page, &["1", "above", "  below"]).await;
}

/// B drags a block about on its own page first, then under a block of the page
/// that is on its way.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_second_drag_under_a_block_on_its_way_is_kept_7775() {
    let (a, b, page, [one]) = plan().await;
    let other = a.page("Other", WORK).await;
    a.block(&other, "stays").await;
    let dragged = a.block(&other, "dragged").await;
    met(&a, &b, &BOTH).await;
    a.move_page(&page, PERSONAL).await;
    b.import(&a, WORK).await;

    b.drag(&dragged, &other, 0).await;
    b.drag(&dragged, &one, 0).await;

    ends_as(&a, &b, &page, &["1", "  dragged"]).await;
}

/// B drags a block of another page under one on its way, and then moves the
/// page that is on its way back to where the dragged block still is.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_drag_under_a_waiting_block_survives_a_move_of_its_page_7775() {
    let (a, b, page, [one]) = plan().await;
    let other = a.page("Other", WORK).await;
    let dragged = a.block(&other, "dragged").await;
    met(&a, &b, &BOTH).await;
    a.move_page(&page, PERSONAL).await;
    b.import(&a, WORK).await;

    b.drag(&dragged, &one, 0).await;
    b.move_page(&page, WORK).await;

    settle(&a, &b, &BOTH).await;
    for device in [&a, &b] {
        let shown = device.outline(&page).await;
        assert_eq!(shown, ["1", "  dragged"], "{}", device.id);
        assert_eq!(device.holders(&page), [WORK], "{}", device.id);
    }
    assert_same_notes(&a, &b, &BOTH).await;
}

/// B writes on a page on its way and moves it on. A sees that and writes over
/// it: the end of B's next pull does not put the old writes back.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_a_move_took_along_does_not_come_back_over_a_later_write_7775() {
    let (a, b, page, [one]) = plan().await;
    a.move_page(&page, PERSONAL).await;
    b.import(&a, WORK).await;
    b.edit(&one, "edited on B").await;
    b.set(&one, "kind", "from B").await;
    b.move_page(&page, WORK).await;

    a.pull(&b, &BOTH).await;
    a.edit(&one, "later on A").await;
    a.set(&one, "kind", "later on A").await;

    settle(&a, &b, &BOTH).await;
    for device in [&a, &b] {
        let shown = device.outline(&page).await;
        assert_eq!(shown, ["later on A kind=later on A"], "{}", device.id);
        assert_eq!(device.holders(&page), [WORK], "{}", device.id);
    }
    assert_same_notes(&a, &b, &BOTH).await;
}

/// B sets a property again on the copy a cut-off pull shows, and the page goes
/// back to the space B set it in first.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_property_set_again_between_two_docs_is_kept_7775() {
    let (a, b, page, [one]) = plan().await;
    a.move_page(&page, PERSONAL).await;
    a.move_page(&page, WORK).await;
    met(&a, &b, &BOTH).await;

    a.move_page(&page, PERSONAL).await;
    b.set(&one, "kind", "from B").await;
    b.import(&a, WORK).await;
    b.import(&a, PERSONAL).await;
    a.move_page(&page, WORK).await;
    b.set(&one, "kind", "later on B").await;

    settle(&a, &b, &BOTH).await;
    for device in [&a, &b] {
        let shown = device.outline(&page).await;
        assert_eq!(shown, ["1 kind=later on B"], "{}", device.id);
    }
}

/// One block of several that went to the Trash with the one above them is
/// restored, which brings that one back and leaves the others: on the device
/// that did it, and wherever the page went meanwhile.
async fn a_restore_of_one_block_brings_back(waiting: bool) {
    let (a, b, page, [one, two]) = plan().await;
    let three = a.block(&page, "3").await;
    for under in [&two, &three] {
        a.drag(under, &one, 0).await;
    }
    a.trash(&one).await;
    met(&a, &b, &BOTH).await;
    let at = b.trash_times().await["1"];

    a.move_page(&page, PERSONAL).await;
    if waiting {
        b.import(&a, WORK).await;
    }
    b.restore(&two, at).await;

    ends_as(&a, &b, &page, &["1", "  2"]).await;
    let left = std::collections::BTreeMap::from([("3".to_owned(), at)]);
    assert_eq!(a.trash_times().await, left);
    assert_eq!(b.trash_times().await, left);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_restore_of_one_block_leaves_its_neighbour_in_the_trash_7775() {
    a_restore_of_one_block_brings_back(false).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_restore_of_one_block_on_a_waiting_page_leaves_its_neighbour_in_the_trash_7775() {
    a_restore_of_one_block_brings_back(true).await;
}

/// Both moved the page. Between two docs B sees what A added to its copy, and
/// drags one it added to its own under it: no doc has the two yet.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_drag_under_a_block_of_the_other_copy_is_kept_7775() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let third = a.space("Third").await;
    let spaces = [WORK, PERSONAL, third.as_str()];
    let page = a.page("Plan", WORK).await;
    a.block(&page, "1").await;
    met(&a, &b, &spaces).await;
    let added = a.block(&page, "added on A").await;
    a.move_page(&page, PERSONAL).await;
    b.move_page(&page, third.as_str()).await;
    let new = b.block(&page, "added on B").await;

    b.import(&a, PERSONAL).await;
    b.drag(&new, &added, 0).await;

    settle(&a, &b, &spaces).await;
    for device in [&a, &b] {
        let shown = device.outline(&page).await;
        assert_eq!(shown, ["1", "added on A", "  added on B"], "{}", device.id);
        assert_eq!(device.holders(&page), [third.as_str()], "{}", device.id);
    }
    assert_same_notes(&a, &b, &spaces).await;
}

// A page that moved more than once.

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_edit_follows_a_page_that_moved_twice_7775() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let third = a.space("Third").await;
    let spaces = [WORK, third.as_str(), PERSONAL];
    let page = a.page("Plan", WORK).await;
    let one = a.block(&page, "1").await;
    met(&a, &b, &spaces).await;

    b.edit(&one, "edited on B").await;
    b.set(&one, "kind", "from B").await;
    b.block(&page, "added on B").await;
    a.move_page(&page, third.as_str()).await;
    a.move_page(&page, PERSONAL).await;

    settle(&a, &b, &spaces).await;
    assert_shown(&a, &b, &page, &["edited on B kind=from B", "added on B"]).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_edit_follows_a_page_that_moved_away_and_back_7775() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let page = a.page("Plan", PERSONAL).await;
    let (one, two) = (a.block(&page, "1").await, a.block(&page, "2").await);
    a.block(&page, "3").await;
    met(&a, &b, &BOTH).await;

    b.edit(&one, "edited on B").await;
    b.set(&one, "kind", "from B").await;
    b.drag(&two, &page, 0).await;
    b.block(&page, "added on B").await;
    a.move_page(&page, WORK).await;
    a.move_page(&page, PERSONAL).await;

    let outline = ["2", "edited on B kind=from B", "3", "added on B"];
    ends_as(&a, &b, &page, &outline).await;
}

// A sync that was cut off.

/// B's pull ended after `first`'s doc alone; B then wrote on the page, and
/// the next pull is complete.
async fn written_after_a_cut_off_pull(first: &str) {
    let (a, b, page, [one, two, three]) = plan().await;
    a.set(&three, "both", "as both had it").await;
    met(&a, &b, &BOTH).await;
    a.move_page(&page, PERSONAL).await;
    a.edit(&three, "3, edited on A").await;
    b.import(&a, first).await;

    b.edit(&one, "edited on B").await;
    b.set(&one, "kind", "from B").await;
    b.task(&one, "DOING").await;
    b.trash(&two).await;
    let new = b.block(&page, "added on B").await;
    b.block(&new, "under it").await;
    b.drag(&three, &page, 0).await;
    b.set(&three, "both", "from B").await;

    let outline = [
        "3, edited on A both=from B",
        "edited on B DOING kind=from B",
        "added on B",
        "  under it",
    ];
    ends_as(&a, &b, &page, &outline).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_is_written_after_a_pull_cut_off_past_the_old_doc_is_kept_7775() {
    written_after_a_cut_off_pull(WORK).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_is_written_after_a_pull_cut_off_past_the_new_doc_is_kept_7775() {
    written_after_a_cut_off_pull(PERSONAL).await;
}

/// Everything else B can write on the page while it is on its way.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_is_added_and_taken_off_after_a_cut_off_pull_is_kept_7775() {
    let (a, b, page, [one, two]) = plan().await;
    let dir = tempfile::TempDir::new().unwrap();
    let elsewhere = a.page("Elsewhere", WORK).await;
    let (old, new) = (
        a.tag_block("old", WORK).await,
        a.tag_block("new", WORK).await,
    );
    a.add_tag(&one, &old).await;
    a.set(&one, "kind", "as both had it").await;
    a.set_aliases(&page, &["old name"]).await;
    let gone = a.attach(dir.path(), &one, "gone.png").await;
    let renamed = a.attach(dir.path(), &two, "old.png").await;
    a.trash(&two).await;
    met(&a, &b, &BOTH).await;
    a.move_page(&page, PERSONAL).await;
    b.import(&a, WORK).await;

    b.untag(&one, &old).await;
    b.add_tag(&one, &new).await;
    b.unset(&one, "kind").await;
    b.set_aliases(&page, &["new name"]).await;
    b.detach(gone).await;
    b.attach(dir.path(), &one, "added.png").await;
    let trashed_at = b.trash_times().await["2"];
    b.restore(&two, trashed_at).await;
    b.rename_file(renamed, "renamed.png").await;
    let waiting = deferred_purges(&b.pool).await;
    b.edit(&elsewhere, "Elsewhere, renamed").await;
    assert_eq!(
        deferred_purges(&b.pool).await,
        waiting,
        "what is on another page waits for nothing"
    );

    ends_as(&a, &b, &page, &["1 #new", "2"]).await;
    for device in [&a, &b] {
        assert_eq!(
            device.attachments(&one).await,
            ["added.png"],
            "{}",
            device.id
        );
        assert_eq!(
            device.attachments(&two).await,
            ["renamed.png"],
            "{}",
            device.id
        );
        assert_eq!(device.aliases(&page).await, ["new name"], "{}", device.id);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_restore_of_the_whole_trash_and_a_delete_of_several_blocks_after_a_cut_off_pull_are_kept_7775()
 {
    let (a, b, page, [one, two, three, _]) = plan().await;
    a.trash(&one).await;
    met(&a, &b, &BOTH).await;
    a.move_page(&page, PERSONAL).await;
    b.import(&a, WORK).await;

    crate::commands::restore_all_deleted_inner(&b.pool, b.id, &b.mat)
        .await
        .unwrap();
    crate::commands::delete_blocks_by_ids_inner(&b.pool, b.id, &b.mat, vec![two, three])
        .await
        .unwrap();
    b.mat.flush_background().await.unwrap();

    ends_as(&a, &b, &page, &["1", "4"]).await;
}

/// What B undoes on the page while it is on its way stays undone, and what it
/// does again is done.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_undo_after_a_cut_off_pull_is_kept_7775() {
    let (a, b, page, [one, two, three, four]) = plan().await;
    b.drag(&three, &page, 0).await;
    a.move_page(&page, PERSONAL).await;
    b.import(&a, WORK).await;

    b.edit(&one, "edited on B").await;
    b.undo_last("edit_block").await;
    b.trash(&two).await;
    b.undo_last("delete_block").await;
    b.drag(&three, &page, 3).await;
    b.undo_last("move_block").await;
    b.set(&four, "kind", "from B").await;
    let undo = b.undo_last("set_property").await;
    b.redo(undo).await;

    ends_as(&a, &b, &page, &["3", "1", "2", "4 kind=from B"]).await;
}

/// B wrote before the cut-off pull brought the page's new doc, and again
/// after it: the later text is the one kept.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_later_of_two_edits_around_a_cut_off_pull_is_kept_7775() {
    let (a, b, page, [one, _, _]) = plan().await;
    b.edit(&one, "B's first").await;
    b.set(&one, "kind", "B's first").await;
    b.drag(&one, &page, 2).await;
    b.set_aliases(&page, &["first name"]).await;
    a.move_page(&page, PERSONAL).await;
    b.import(&a, PERSONAL).await;
    b.edit(&one, "B's second").await;
    b.set(&one, "kind", "B's second").await;
    b.drag(&one, &page, 1).await;
    b.set_aliases(&page, &["First name"]).await;
    b.set_aliases(&page, &[]).await;

    ends_as(&a, &b, &page, &["2", "B's second kind=B's second", "3"]).await;
    assert_eq!(a.aliases(&page).await, [""; 0]);
}

/// Both devices gave the page's blocks a new order: B's is the one kept.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn of_two_new_orders_the_one_of_the_device_that_did_not_move_is_kept_7775() {
    let (a, b, page, [one, _, _]) = plan().await;
    b.drag(&one, &page, 1).await;
    // Later in the doc's own order than B's drag.
    for n in 0..5 {
        a.drag(&one, &page, 2 - n % 2).await;
    }
    a.move_page(&page, PERSONAL).await;

    ends_as(&a, &b, &page, &["2", "1", "3"]).await;
}

/// The page moved twice, and only the doc of its first move has come: the
/// move out of the first space had not seen B's blocks, the second one's doc
/// is still to land.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn blocks_left_behind_wait_for_a_page_that_moved_on_7775() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let third = a.space("Third").await;
    let spaces = [WORK, third.as_str(), PERSONAL];
    let page = a.page("Plan", WORK).await;
    let one = a.block(&page, "1").await;
    met(&a, &b, &spaces).await;
    let below = b.block(&page, "below").await;
    let above = b.block(&page, "above").await;
    b.drag(&below, &above, 0).await;
    a.move_page(&page, third.as_str()).await;
    a.move_page(&page, PERSONAL).await;
    b.pull(&a, &[WORK, third.as_str()]).await;
    // Each with what B did to it on record, for the pull that ends the wait.
    let waiting = deferred_purges(&b.pool).await;
    let all = [&page, &one, &below, &above].map(|block| block.as_str().to_owned());
    assert_eq!(waiting, all);

    settle(&a, &b, &spaces).await;
    assert_shown(&a, &b, &page, &["1", "above", "  below"]).await;
}

/// B wrote both blocks after the cut-off pull, the one below first, and the
/// next pull brings the old doc alone again.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn blocks_no_doc_has_seen_wait_with_the_page_7775() {
    let (a, b, page, [_]) = plan().await;
    a.move_page(&page, PERSONAL).await;
    b.import(&a, WORK).await;
    let below = b.block(&page, "below").await;
    let above = b.block(&page, "above").await;
    b.drag(&below, &above, 0).await;
    b.pull(&a, &[WORK]).await;

    ends_as(&a, &b, &page, &["1", "above", "  below"]).await;
}

/// The block A added under the one B deleted goes with it, in the doc too.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_carried_delete_takes_what_the_other_device_put_under_it_7775() {
    let (a, b, page, [one, _]) = plan().await;
    b.trash(&one).await;
    let added = a.block(&one, "A's").await;
    a.move_page(&page, PERSONAL).await;

    b.pull(&a, &BOTH).await;
    let at = b.trash_times().await["1"];
    assert_eq!(b.trashed_in_doc(&added, PERSONAL), Some(at.to_string()));

    settle(&a, &b, &BOTH).await;
    assert_shown(&a, &b, &page, &["2"]).await;
}

/// B put a block under one that A had deleted: it is in the Trash with it, in
/// the doc too.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_carried_under_a_deleted_one_goes_to_the_trash_with_it_7775() {
    let (a, b, page, [one, two, _]) = plan().await;
    b.drag(&two, &one, 0).await;
    a.trash(&one).await;
    a.move_page(&page, PERSONAL).await;

    b.pull(&a, &BOTH).await;
    let at = b.trash_times().await["1"];
    assert_eq!(b.trash_times().await["2"], at);
    assert_eq!(b.trashed_in_doc(&two, PERSONAL), Some(at.to_string()));

    settle(&a, &b, &BOTH).await;
    assert_shown(&a, &b, &page, &["3"]).await;
}

/// B dragged a block off the moved page and then deleted the one it is under:
/// that pull alone puts both in the Trash.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_dragged_off_the_page_goes_to_the_trash_with_its_new_parent_7775() {
    let (a, b, page, [_, two]) = plan().await;
    let other = a.page("Other", WORK).await;
    let target = a.block(&other, "target").await;
    met(&a, &b, &BOTH).await;
    a.move_page(&page, PERSONAL).await;
    b.drag(&two, &target, 0).await;
    b.import(&a, WORK).await;
    b.import(&a, PERSONAL).await;
    b.trash(&target).await;

    b.pull(&a, &BOTH).await;
    let trash = b.trash_times().await;
    assert_eq!(trash.get("2"), trash.get("target"));
    assert_eq!(trash.len(), 2);

    settle(&a, &b, &BOTH).await;
    assert_shown(&a, &b, &page, &["1"]).await;
}

/// B put a block of one moved page on the other, and a tagged one of that page
/// under it: A moved the two pages to two spaces.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_carried_across_twice_keeps_its_tag_7775() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let third = a.space("Third").await;
    let spaces = [WORK, PERSONAL, third.as_str()];
    let tag = a.tag_block("tag", WORK).await;
    let page = a.page("Plan", WORK).await;
    let one = a.block(&page, "1").await;
    let two = a.block(&page, "2").await;
    let other = a.page("Other", WORK).await;
    let target = a.block(&other, "target").await;
    met(&a, &b, &spaces).await;
    a.move_page(&page, PERSONAL).await;
    a.move_page(&other, third.as_str()).await;
    b.add_tag(&two, &tag).await;
    b.drag(&target, &one, 0).await;
    b.drag(&two, &target, 0).await;

    settle(&a, &b, &spaces).await;
    assert_shown(&a, &b, &page, &["1", "  target", "    2 #tag"]).await;
}

/// The blocks under one that gets a tag inherit it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_carried_tag_reaches_the_blocks_under_it_7775() {
    let (a, b, page, [one]) = plan().await;
    let under = a.block(&one, "under").await;
    let tag = a.tag_block("tag", WORK).await;
    met(&a, &b, &BOTH).await;
    b.add_tag(&one, &tag).await;
    a.move_page(&page, PERSONAL).await;

    b.pull(&a, &BOTH).await;
    let inherited: Vec<String> =
        sqlx::query_scalar("SELECT tag_id FROM block_tag_inherited WHERE block_id = ?")
            .bind(under.as_str())
            .fetch_all(&b.pool)
            .await
            .unwrap();
    assert_eq!(inherited, [tag.as_str()]);
}

/// Only what B added keeps a block from a delete for good.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_tag_taken_off_does_not_keep_a_block_purged_for_good_7775() {
    let (a, b, page, [one]) = plan().await;
    let tag = a.tag_block("tag", WORK).await;
    a.add_tag(&one, &tag).await;
    a.set(&one, "kind", "as both had it").await;
    met(&a, &b, &BOTH).await;
    b.untag(&one, &tag).await;
    b.unset(&one, "kind").await;
    a.purge(&page).await;

    settle(&a, &b, &BOTH).await;
    for device in [&a, &b] {
        assert!(device.row(&one).await.is_none(), "{}", device.id);
        assert_eq!(device.trash_times().await.len(), 0, "{}", device.id);
    }
}

/// A completed pull that brought the old space's doc alone: the page waits
/// where it was, with nothing in the Trash, and the next pull carries it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_pull_of_the_old_doc_alone_puts_nothing_in_the_trash_7775() {
    let (a, b, page, [one, _]) = plan().await;
    b.edit(&one, "edited on B").await;
    b.block(&page, "added on B").await;
    a.move_page(&page, PERSONAL).await;

    b.pull(&a, &[WORK]).await;
    assert_eq!(b.trashed_pages().await, [""; 0]);
    let shown = ["edited on B", "2", "added on B"];
    assert_eq!(
        b.outline(&page).await,
        shown,
        "B while the page is on its way"
    );

    ends_as(&a, &b, &page, &shown).await;
}

// Once, and undoable.

/// What followed the page once does not follow it again when it moves on.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_was_carried_once_is_not_carried_again_7775() {
    let (a, b, page, [one, two]) = plan().await;
    let tag = a.tag_block("tag", WORK).await;
    met(&a, &b, &BOTH).await;
    b.set(&one, "kind", "from B").await;
    b.task(&one, "DOING").await;
    b.add_tag(&one, &tag).await;
    b.drag(&two, &page, 0).await;
    a.move_page(&page, PERSONAL).await;
    settle(&a, &b, &BOTH).await;
    assert_shown(&a, &b, &page, &["2", "1 DOING kind=from B #tag"]).await;

    a.set(&one, "kind", "from A, later").await;
    a.task(&one, "DONE").await;
    a.untag(&one, &tag).await;
    a.drag(&one, &page, 0).await;
    a.move_page(&page, WORK).await;
    a.move_page(&page, PERSONAL).await;
    settle(&a, &b, &BOTH).await;

    for device in [&a, &b] {
        let shown = device.outline(&page).await;
        assert!(
            shown[0].starts_with("1 DONE") && shown[0].contains("kind=from A, later"),
            "{}: {shown:?}",
            device.id
        );
        assert!(!shown[0].contains("#tag"), "{}: {shown:?}", device.id);
        assert_eq!(shown[1], "2", "{}", device.id);
    }
}

/// B undoes what it did before it heard of the move, after both synced.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_followed_the_page_can_still_be_undone_7775() {
    let (a, b, page, [one, two]) = plan().await;
    b.set(&one, "kind", "from B").await;
    b.trash(&two).await;
    a.move_page(&page, PERSONAL).await;
    settle(&a, &b, &BOTH).await;
    assert_shown(&a, &b, &page, &["1 kind=from B"]).await;

    b.undo_last("set_property").await;
    b.undo_last("delete_block").await;

    ends_as(&a, &b, &page, &["1", "2"]).await;
}

// A block deleted, then its parent, before one sync.

/// Each keeps its own time in the Trash on both devices, so the parent comes
/// back without the block on either.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_deleted_before_its_parent_keeps_its_own_trash_time_7775() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let page = a.page("Plan", WORK).await;
    let parent = a.block(&page, "parent").await;
    let child = a.block(&parent, "child").await;
    a.block(&child, "under it").await;
    a.block(&parent, "other").await;
    met(&a, &b, &BOTH).await;

    a.trash(&child).await;
    tokio::time::sleep(std::time::Duration::from_millis(2)).await;
    a.trash(&parent).await;
    settle(&a, &b, &BOTH).await;
    let times = a.trash_times().await;
    assert_ne!(times["child"], times["parent"]);
    assert_eq!(times["child"], times["under it"]);
    assert_eq!(b.trash_times().await, times);

    b.restore(&parent, times["parent"]).await;
    settle(&a, &b, &BOTH).await;
    for device in [&a, &b] {
        assert_eq!(
            device.outline(&page).await,
            ["parent", "  other"],
            "{}",
            device.id
        );
    }
}

/// B's move had seen the block A added, and B wrote on it after.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_text_written_after_the_move_is_not_replaced_by_an_older_one_7775() {
    let (a, b, page, []) = plan().await;
    let added = a.block(&page, "added on A").await;
    b.import(&a, WORK).await;
    b.move_page(&page, PERSONAL).await;
    b.edit(&added, "edited on B").await;

    ends_as(&a, &b, &page, &["edited on B"]).await;
}

/// The page comes back to the doc B wrote in, as a copy that does not have it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_was_removed_from_a_page_that_moved_away_and_back_stays_removed_7775() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let page = a.page("Plan", PERSONAL).await;
    let one = a.block(&page, "1").await;
    let tag = a.tag_block("tag", PERSONAL).await;
    a.set(&one, "stage", "draft").await;
    a.add_tag(&one, &tag).await;
    met(&a, &b, &BOTH).await;

    a.move_page(&page, WORK).await;
    a.move_page(&page, PERSONAL).await;
    b.unset(&one, "stage").await;
    b.untag(&one, &tag).await;

    ends_as(&a, &b, &page, &["1"]).await;
}

/// B moves the page back before it hears of A's tag on the first copy.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_tag_added_before_the_other_device_moved_the_page_and_back_is_kept_7775() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let page = a.page("Plan", PERSONAL).await;
    let one = a.block(&page, "1").await;
    let tag = a.tag_block("tag", PERSONAL).await;
    met(&a, &b, &BOTH).await;

    a.add_tag(&one, &tag).await;
    b.move_page(&page, WORK).await;
    b.import(&a, PERSONAL).await;
    b.move_page(&page, PERSONAL).await;

    ends_as(&a, &b, &page, &["1 #tag"]).await;
}

/// The cut-off pull brought the page without the block B had dragged onto it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_edit_on_a_dragged_block_after_a_cut_off_pull_is_kept_7775() {
    let (a, b, page, [one]) = plan().await;
    let other = a.page("Other", WORK).await;
    let dragged = a.block(&other, "dragged").await;
    met(&a, &b, &BOTH).await;

    a.move_page(&page, PERSONAL).await;
    b.drag(&dragged, &one, 0).await;
    b.import(&a, PERSONAL).await;
    b.edit(&dragged, "edited after").await;

    ends_as(&a, &b, &page, &["1", "  edited after"]).await;
}

/// Between the two pulls the page A moved is in the old space's doc without
/// the block B had dragged off it, and B moves the page back there.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_dragged_off_a_page_moved_back_after_a_cut_off_pull_stays_there_7775() {
    let (a, b, page, [one, _]) = plan().await;
    let other = a.page("Other", WORK).await;
    let target = a.block(&other, "target").await;
    met(&a, &b, &BOTH).await;

    a.move_page(&page, PERSONAL).await;
    b.drag(&one, &target, 0).await;
    b.import(&a, WORK).await;
    b.import(&a, PERSONAL).await;
    b.move_page(&page, WORK).await;

    settle(&a, &b, &BOTH).await;
    for device in [&a, &b] {
        assert_eq!(device.outline(&page).await, ["2"], "{}", device.id);
        assert_eq!(
            device.outline(&other).await,
            ["target", "  1"],
            "{}",
            device.id
        );
    }
    assert_same_notes(&a, &b, &BOTH).await;
}

/// B dragged a block off a page that A moved away and back, so the old doc
/// brings it twice; A has moved the page B dragged it to, not knowing of it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_dragged_off_a_page_moved_away_and_back_goes_on_with_its_page_7775() {
    let (a, b, page, [one, _]) = plan().await;
    let other = a.page("Other", WORK).await;
    met(&a, &b, &BOTH).await;

    b.drag(&one, &other, 0).await;
    a.move_page(&page, PERSONAL).await;
    a.move_page(&page, WORK).await;
    b.import(&a, WORK).await;
    a.move_page(&other, PERSONAL).await;

    settle(&a, &b, &BOTH).await;
    for device in [&a, &b] {
        assert_eq!(device.outline(&page).await, ["2"], "{}", device.id);
        assert_eq!(device.outline(&other).await, ["1"], "{}", device.id);
    }
    assert_same_notes(&a, &b, &BOTH).await;
}

/// B's drag and its new block are both seeded onto the page, which its rows
/// still rank as B had it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_new_block_and_one_dragged_to_the_top_keep_their_places_7775() {
    let (a, b, page, [_, _]) = plan().await;
    let other = a.page("Other", WORK).await;
    let dragged = a.block(&other, "dragged").await;
    met(&a, &b, &BOTH).await;

    b.block(&page, "added on B").await;
    b.drag(&dragged, &page, 0).await;
    a.move_page(&page, PERSONAL).await;

    ends_as(&a, &b, &page, &["dragged", "1", "2", "added on B"]).await;
}

/// Both docs hold the block A dragged off the page B had moved, and B moves
/// the page on before the pull is complete.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_dragged_off_a_page_the_other_device_moves_on_is_not_lost_7775() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let third = a.space("Third").await;
    let spaces = [WORK, third.as_str(), PERSONAL];
    let page = a.page("Plan", WORK).await;
    let one = a.block(&page, "1").await;
    let other = a.page("Other", WORK).await;
    let target = a.block(&other, "target").await;
    met(&a, &b, &spaces).await;

    a.drag(&one, &target, 0).await;
    b.move_page(&page, PERSONAL).await;
    b.edit(&one, "edited after the move").await;
    b.import(&a, WORK).await;
    assert_eq!(
        b.outline(&page).await,
        ["edited after the move"],
        "the copy moved last is the one shown"
    );
    b.move_page(&page, third.as_str()).await;

    settle(&a, &b, &spaces).await;
    for device in [&a, &b] {
        let shown = device.outline(&other).await;
        assert_eq!(
            shown,
            ["target", "  edited after the move"],
            "{}",
            device.id
        );
    }
    assert_same_notes(&a, &b, &spaces).await;
}

/// B wrote on the block in two docs the page left before B heard, and put it
/// under a block of another page in the second.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_was_written_in_an_earlier_doc_follows_a_block_dragged_in_a_later_one_7775() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let third = a.space("Third").await;
    let spaces = [WORK, third.as_str(), PERSONAL];
    let (page, other) = (a.page("Plan", WORK).await, a.page("Other", WORK).await);
    let one = a.block(&page, "1").await;
    let target = a.block(&other, "target").await;
    met(&a, &b, &spaces).await;

    a.move_page(&page, third.as_str()).await;
    a.move_page(&other, third.as_str()).await;
    b.set(&one, "kind", "from B").await;
    b.import(&a, third.as_str()).await;
    a.move_page(&other, PERSONAL).await;
    b.drag(&one, &target, 0).await;

    settle(&a, &b, &spaces).await;
    for device in [&a, &b] {
        let shown = device.outline(&other).await;
        assert_eq!(shown, ["target", "  1 kind=from B"], "{}", device.id);
    }
    assert_same_notes(&a, &b, &spaces).await;
}

/// A pulls first, and takes the block B had dragged off the page from the old
/// doc: B's drag was seen by then, but not by the move.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_drag_off_the_page_and_an_edit_there_outlive_the_mover_pulling_first_7775() {
    let (a, b, page, [one, _]) = plan().await;
    let other = a.page("Other", WORK).await;
    let target = a.block(&other, "target").await;
    met(&a, &b, &BOTH).await;

    b.drag(&one, &target, 0).await;
    b.edit(&one, "edited on B").await;
    a.move_page(&page, PERSONAL).await;
    a.pull(&b, &BOTH).await;

    settle(&a, &b, &BOTH).await;
    for device in [&a, &b] {
        let shown = device.outline(&other).await;
        assert_eq!(shown, ["target", "  edited on B"], "{}", device.id);
        assert_eq!(device.outline(&page).await, ["2"], "{}", device.id);
    }
    assert_same_notes(&a, &b, &BOTH).await;
}

/// Both moved the page; the older move is B's, and A, which pulls first, drops
/// B's copy.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_edit_before_the_older_of_two_moves_is_kept_7775() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let third = a.space("Third").await;
    let spaces = [WORK, third.as_str(), PERSONAL];
    let page = a.page("Plan", WORK).await;
    let one = a.block(&page, "1").await;
    met(&a, &b, &spaces).await;

    b.edit(&one, "edited on B").await;
    b.move_page(&page, third.as_str()).await;
    b.set(&one, "kind", "from B").await;
    a.move_page(&page, PERSONAL).await;
    a.pull(&b, &spaces).await;

    settle(&a, &b, &spaces).await;
    assert_shown(&a, &b, &page, &["edited on B kind=from B"]).await;
}

/// What B did after a first carry is later than what it carried.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_change_of_what_was_carried_before_is_kept_7775() {
    let (a, b, page, [one]) = plan().await;
    a.move_page(&page, PERSONAL).await;
    let added = b.block(&page, "added").await;
    b.task(&one, "TODO").await;
    b.pull(&a, &BOTH).await;
    a.pull(&b, &BOTH).await;

    a.move_page(&page, WORK).await;
    a.move_page(&page, PERSONAL).await;
    b.edit(&added, "edited").await;
    b.task(&one, "DONE").await;

    ends_as(&a, &b, &page, &["1 DONE", "edited"]).await;
}

/// B wrote on the page's new copy, which then left again, and after that on
/// the old one, which it still shows: the later write is the one kept.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_later_of_two_edits_on_two_copies_is_kept_7775() {
    let (a, b, page, [one, two, _]) = plan().await;
    a.move_page(&page, PERSONAL).await;
    b.import(&a, PERSONAL).await;
    b.edit(&one, "B's first").await;
    b.set(&one, "kind", "B's first").await;
    b.drag(&two, &page, 0).await;
    a.move_page(&page, WORK).await;
    b.import(&a, PERSONAL).await;
    b.edit(&one, "B's second").await;
    b.set(&one, "kind", "B's second").await;
    b.drag(&two, &page, 2).await;

    settle(&a, &b, &BOTH).await;
    for device in [&a, &b] {
        let shown = device.outline(&page).await;
        assert_eq!(
            shown,
            ["B's second kind=B's second", "3", "2"],
            "{}",
            device.id
        );
    }
    assert_same_notes(&a, &b, &BOTH).await;
}

/// A got what B wrote only after its page had left and come back, on a copy
/// it no longer had, and then moved the page again.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_came_to_a_copy_that_was_gone_is_kept_at_the_next_move_7775() {
    let (a, b, page, [one, two]) = plan().await;
    a.move_page(&page, PERSONAL).await;
    a.move_page(&page, WORK).await;
    b.edit(&one, "edited on B").await;
    b.set(&two, "kind", "from B").await;
    a.pull(&b, &BOTH).await;
    a.move_page(&page, PERSONAL).await;

    ends_as(&a, &b, &page, &["edited on B", "2 kind=from B"]).await;
}

/// The page comes back to the doc B wrote in and leaves it again: what B took
/// along the first time does not undo what was written since.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_was_carried_is_not_carried_from_the_same_copy_again_7775() {
    let (a, b, page, [one]) = plan().await;
    b.edit(&one, "edited on B").await;
    b.set(&one, "kind", "from B").await;
    a.move_page(&page, PERSONAL).await;
    settle(&a, &b, &BOTH).await;

    a.edit(&one, "later on A").await;
    a.set(&one, "kind", "later on A").await;
    a.move_page(&page, WORK).await;
    settle(&a, &b, &BOTH).await;
    a.move_page(&page, PERSONAL).await;

    ends_as(&a, &b, &page, &["later on A kind=later on A"]).await;
}

/// A dragged a block onto the page B moved, without what B had put under it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_is_under_a_block_dragged_onto_the_page_moved_here_goes_along_7775() {
    let (a, b, page, [one]) = plan().await;
    let other = a.page("Other", WORK).await;
    let dragged = a.block(&other, "dragged").await;
    met(&a, &b, &BOTH).await;

    a.drag(&dragged, &one, 0).await;
    a.move_page(&page, PERSONAL).await;
    a.move_page(&page, WORK).await;
    let under = b.block(&dragged, "B's").await;
    b.edit(&dragged, "edited on B").await;
    b.move_page(&page, PERSONAL).await;

    a.pull(&b, &[WORK, PERSONAL]).await;
    settle(&a, &b, &[WORK, PERSONAL]).await;
    for device in [&a, &b] {
        assert_eq!(device.holders(&under), [PERSONAL], "{}", device.id);
    }
    assert_shown(&a, &b, &page, &["1", "  edited on B", "    B's"]).await;
}

/// Both moved the page, and the third space's doc is one the losing device
/// never wrote in.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_drop_in_a_doc_this_device_never_wrote_in_carries_nothing_7775() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let third = a.space("Third").await;
    let spaces = [WORK, third.as_str(), PERSONAL];
    let page = a.page("Plan", WORK).await;
    a.block(&page, "1").await;
    met(&a, &b, &spaces).await;

    a.move_page(&page, third.as_str()).await;
    b.move_page(&page, PERSONAL).await;
    b.import(&a, third.as_str()).await;
    a.pull(&b, &spaces).await;

    settle(&a, &b, &spaces).await;
    assert_shown(&a, &b, &page, &["1"]).await;
}

/// B dragged a block to another page and then deleted the one it was under.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_dragged_off_one_deleted_after_is_not_in_the_trash_7775() {
    let (a, b, page, [one, two]) = plan().await;
    let under = a.block(&two, "under 2").await;
    let other = a.page("Other", WORK).await;
    let target = a.block(&other, "target").await;
    met(&a, &b, &BOTH).await;

    a.move_page(&page, PERSONAL).await;
    b.drag(&under, &target, 0).await;
    b.drag(&one, &target, 1).await;
    b.trash(&one).await;
    b.trash(&two).await;

    settle(&a, &b, &BOTH).await;
    for device in [&a, &b] {
        let shown = device.outline(&other).await;
        assert_eq!(shown, ["target", "  under 2"], "{}", device.id);
        let trashed = device.trash_times().await;
        let mut trashed: Vec<&str> = trashed.keys().map(String::as_str).collect();
        trashed.sort_unstable();
        assert_eq!(trashed, ["1", "2"], "{}", device.id);
    }
    assert_same_notes(&a, &b, &BOTH).await;
}

/// B reordered the page and then wrote at its end.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_added_after_a_reorder_keeps_its_place_7775() {
    let (a, b, page, [one, _]) = plan().await;

    b.drag(&one, &page, 1).await;
    b.block(&page, "new").await;
    a.move_page(&page, PERSONAL).await;

    ends_as(&a, &b, &page, &["2", "1", "new"]).await;
}

/// B tagged a block, heard of the page's moves in part, and took the tag off.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_tag_taken_off_after_a_cut_off_pull_stays_off_7775() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let page = a.page("Plan", PERSONAL).await;
    let one = a.block(&page, "1").await;
    let tag = a.tag_block("errand", PERSONAL).await;
    met(&a, &b, &BOTH).await;

    b.add_tag(&one, &tag).await;
    a.move_page(&page, WORK).await;
    a.move_page(&page, PERSONAL).await;
    b.import(&a, PERSONAL).await;
    b.untag(&one, &tag).await;

    settle(&a, &b, &BOTH).await;
    assert_shown(&a, &b, &page, &["1"]).await;
}

// Between two docs: B has the doc the page moved to and not yet the one it
// left, so a block B added is filed in the new space and is in the old doc.

/// B added a block under `1`, which A's move takes along, and one on the page.
/// Returns them after B pulled the new doc alone; `trashed`, in the Trash.
async fn added_and_between_docs(
    trashed: bool,
) -> (Device, Device, BlockId, [BlockId; 1], [BlockId; 2]) {
    let (a, b, page, [one]) = plan().await;
    let under = b.block(&one, "under").await;
    let beside = b.block(&page, "beside").await;
    if trashed {
        b.trash(&beside).await;
        b.trash(&under).await;
    }
    a.move_page(&page, PERSONAL).await;
    b.import(&a, PERSONAL).await;
    (a, b, page, [one], [under, beside])
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn blocks_deleted_together_between_two_docs_stay_deleted_7775() {
    let (a, b, page, _, added) = added_and_between_docs(false).await;
    crate::commands::delete_blocks_by_ids_inner(&b.pool, b.id, &b.mat, added.to_vec())
        .await
        .unwrap();
    b.mat.flush_background().await.unwrap();
    ends_as(&a, &b, &page, &["1"]).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_restored_between_two_docs_stays_restored_7775() {
    let (a, b, page, _, [under, beside]) = added_and_between_docs(true).await;
    for (block, text) in [(under, "under"), (beside, "beside")] {
        let at = b.trash_times().await[text];
        b.restore(&block, at).await;
    }
    ends_as(&a, &b, &page, &["1", "  under", "beside"]).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn blocks_restored_together_between_two_docs_stay_restored_7775() {
    let (a, b, page, _, added) = added_and_between_docs(true).await;
    crate::commands::restore_blocks_by_ids_inner(&b.pool, b.id, &b.mat, added.to_vec())
        .await
        .unwrap();
    b.mat.flush_background().await.unwrap();
    ends_as(&a, &b, &page, &["1", "  under", "beside"]).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_deleted_for_good_between_two_docs_stays_gone_7775() {
    let (a, b, page, _, [under, beside]) = added_and_between_docs(true).await;
    crate::commands::purge_block_inner(&b.pool, b.id, &b.mat, under.clone())
        .await
        .unwrap();
    crate::commands::purge_blocks_by_ids_inner(&b.pool, b.id, &b.mat, vec![beside.clone()])
        .await
        .unwrap();
    b.mat.flush_background().await.unwrap();
    ends_as(&a, &b, &page, &["1"]).await;
    for device in [&a, &b] {
        assert_eq!(device.row(&under).await, None, "{}", device.id);
        assert_eq!(device.row(&beside).await, None, "{}", device.id);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_drag_undone_between_two_docs_stays_undone_7775() {
    let (a, b, page, _) = plan::<1>().await;
    let one = b.block(&page, "one").await;
    let two = b.block(&page, "two").await;
    b.drag(&two, &one, 0).await;
    a.move_page(&page, PERSONAL).await;
    b.import(&a, PERSONAL).await;
    b.undo_last("move_block").await;
    ends_as(&a, &b, &page, &["1", "one", "two"]).await;
}

/// Move `page` as a build before the marks did: the move finds no copy to
/// mark in the old doc.
async fn move_unmarked(device: &Device, page: &BlockId) {
    let work = agaric_store::space::SpaceId::from_trusted(WORK);
    let registry = &device.mat.loro_state().registry;
    registry
        .with_engine(&work, device.id, |engine| {
            engine.apply_purge_block(page.as_str())
        })
        .unwrap()
        .unwrap();
    device.move_page(page, PERSONAL).await;
}

/// A move made before the update that marks the page it takes out of a doc,
/// first synced after it: the page another doc holds has moved all the same.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_dragged_onto_a_page_an_older_build_moved_goes_along_7775() {
    for first in BOTH {
        let (a, b, page, [one]) = plan().await;
        let other = a.page("Other", WORK).await;
        let dragged = a.block(&other, "dragged").await;
        met(&a, &b, &BOTH).await;

        b.edit(&one, "edited on B").await;
        b.drag(&dragged, &page, 1).await;
        move_unmarked(&a, &page).await;
        b.import(&a, first).await;

        ends_as(&a, &b, &page, &["edited on B", "dragged"]).await;
    }
}

/// The import puts an added block in the Trash before the sweep can tell that
/// the page moved.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_added_to_a_page_an_older_build_moved_is_in_the_trash_7775() {
    for first in BOTH {
        let (a, b, page, [_]) = plan().await;
        b.block(&page, "added on B").await;
        move_unmarked(&a, &page).await;
        b.import(&a, first).await;

        settle(&a, &b, &BOTH).await;
        for device in [&a, &b] {
            assert_eq!(device.outline(&page).await, ["1"], "{}", device.id);
            let trash: Vec<String> = device.trash_times().await.into_keys().collect();
            assert_eq!(trash, ["Plan", "added on B"], "{}", device.id);
        }
        assert_same_notes(&a, &b, &BOTH).await;
    }
}

/// No doc has the page: the purge was one for good, and takes what B dragged
/// there with it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_dragged_onto_a_page_purged_for_good_goes_with_it_7775() {
    let (a, b, page, [_]) = plan().await;
    let other = a.page("Other", WORK).await;
    let dragged = a.block(&other, "dragged").await;
    met(&a, &b, &BOTH).await;

    b.drag(&dragged, &page, 0).await;
    a.purge(&page).await;

    settle(&a, &b, &BOTH).await;
    for device in [&a, &b] {
        assert_eq!(device.outline(&other).await, [""; 0], "{}", device.id);
        assert!(device.trash_times().await.is_empty(), "{}", device.id);
    }
    assert_same_notes(&a, &b, &BOTH).await;
}

/// B dragged a block onto the page and deleted the page, or the block it is
/// under there, for good, while A moved the page. B will not bring the block,
/// and A must not wait for it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_its_own_device_purged_on_a_moved_page_is_gone_7775() {
    for whole_page in [true, false] {
        let (a, b, page, [one, _]) = plan().await;
        let other = a.page("Other", WORK).await;
        let dragged = a.block(&other, "dragged").await;
        met(&a, &b, &BOTH).await;

        let (under, purged) = if whole_page {
            (&page, &page)
        } else {
            (&one, &one)
        };
        b.drag(&dragged, under, 0).await;
        b.purge(purged).await;
        a.move_page(&page, PERSONAL).await;

        settle(&a, &b, &BOTH).await;
        for device in [&a, &b] {
            let ctx = format!("{}, the whole page: {whole_page}", device.id);
            assert_eq!(device.outline(&other).await, [""; 0], "{ctx}");
            assert!(device.row(&dragged).await.is_none(), "{ctx}");
            assert_eq!(deferred_purges(&device.pool).await, [""; 0], "{ctx}");
        }
        assert_same_notes(&a, &b, &BOTH).await;
    }
}

/// B has the page with the old copy of a block A dragged off it. What B wrote
/// on that copy, and put under it, stays when B moves the page on.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_page_moved_between_two_docs_leaves_the_block_dragged_off_it_whole_7775() {
    let (a, b, page, [_, two]) = plan().await;
    let other = a.page("Other", WORK).await;
    let kid = a.block(&two, "kid").await;
    met(&a, &b, &BOTH).await;

    a.drag(&two, &other, 0).await;
    b.move_page(&page, PERSONAL).await;
    a.pull(&b, &BOTH).await;
    b.edit(&two, "edited on B").await;
    b.block(&two, "added on B").await;
    b.block(&kid, "added under it").await;
    b.import(&a, WORK).await;
    b.move_page(&page, WORK).await;
    // Its trail ends where it is: no device waits for it elsewhere.
    let registry = &b.mat.loro_state().registry;
    let fates = registry.fates_of(&[two.as_str()].into_iter().collect());
    assert!(fates.is_empty(), "{fates:?}");

    settle(&a, &b, &BOTH).await;
    for device in [&a, &b] {
        assert_eq!(device.outline(&page).await, ["1"], "{}", device.id);
        let dragged = ["edited on B", "  kid", "    added under it", "  added on B"];
        assert_eq!(device.outline(&other).await, dragged, "{}", device.id);
    }
    assert_same_notes(&a, &b, &BOTH).await;
}

// The Trash.

/// A deleted the block for good, B had written on it. Between two docs of a
/// pull B deletes it: what B wrote is kept in the Trash all the same, on both
/// devices.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_deleted_while_its_purge_waits_is_kept_in_both_trashes_7775() {
    let (a, b, page, [one, _]) = plan().await;
    a.trash(&one).await;
    crate::commands::purge_block_inner(&a.pool, a.id, &a.mat, one.clone())
        .await
        .unwrap();
    b.edit(&one, "edited on B").await;
    b.import(&a, WORK).await;
    b.trash(&one).await;

    settle(&a, &b, &BOTH).await;
    for device in [&a, &b] {
        assert_eq!(
            deferred_purges(&device.pool).await,
            [""; 0],
            "{}",
            device.id
        );
        assert_eq!(device.outline(&page).await, ["2"], "{}", device.id);
        assert!(device.trash_times().await.contains_key("edited on B"));
    }
    assert_same_notes(&a, &b, &BOTH).await;
}

/// Both deleted the block, and the Trash of B has it under A's time. Emptied
/// there, it is gone on both.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_both_devices_deleted_goes_when_the_trash_is_emptied_7775() {
    let (a, b, page, [one, _]) = plan().await;
    b.trash(&one).await;
    a.trash(&one).await;
    b.pull(&a, &BOTH).await;

    let emptied = crate::commands::purge_all_deleted_inner(&b.pool, b.id, &b.mat).await;
    assert_eq!(emptied.unwrap().affected_count, 1);
    b.mat.flush_background().await.unwrap();

    settle(&a, &b, &BOTH).await;
    for device in [&a, &b] {
        assert_eq!(device.row(&one).await, None, "{}", device.id);
        assert_eq!(device.holders(&one), [""; 0], "{}", device.id);
        assert_eq!(device.outline(&page).await, ["2"], "{}", device.id);
    }
    assert_same_notes(&a, &b, &BOTH).await;
}

/// Deleted, restored from the Trash, and both undone one after the other: the
/// block is back.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_delete_is_undone_after_the_restore_of_it_was_7775() {
    let (a, b, page, [one, _]) = plan().await;
    let at = b.delete(&one).await;
    b.restore(&one, at).await;
    b.undo_last("restore_block").await;
    assert_eq!(b.outline(&page).await, ["2"]);

    b.undo_last("delete_block").await;
    assert_eq!(b.outline(&page).await, ["1", "2"]);
    settle(&a, &b, &BOTH).await;
    assert_eq!(a.outline(&page).await, ["1", "2"]);
    assert_same_notes(&a, &b, &BOTH).await;
}

/// B adds a block, A deletes it, and B undoes the add: the block keeps the time
/// it went to the Trash on both.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_undone_add_of_a_block_in_the_trash_keeps_its_trash_time_7775() {
    let (a, b, page, [_]) = plan().await;
    let new = b.block(&page, "added on B").await;
    settle(&a, &b, &BOTH).await;
    let at = a.delete(&new).await;
    settle(&a, &b, &BOTH).await;

    b.undo_last("create_block").await;
    settle(&a, &b, &BOTH).await;
    for device in [&a, &b] {
        let times = device.trash_times().await;
        assert_eq!(times.get("added on B"), Some(&at), "{}", device.id);
    }
    assert_same_notes(&a, &b, &BOTH).await;
}

/// B wrote on the page before the new space's doc reached it, which shows A's
/// copy without that. What B undoes then stays undone once the old doc lands.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_undo_of_what_the_other_copy_never_had_is_kept_7775() {
    let (a, b, page, [one, two, three, _]) = plan().await;
    b.edit(&one, "edited on B").await;
    b.set(&one, "kind", "from B").await;
    b.drag(&three, &page, 0).await;
    b.trash(&two).await;
    a.move_page(&page, PERSONAL).await;
    b.import(&a, PERSONAL).await;
    assert_eq!(b.outline(&page).await, ["1", "2", "3", "4"]);

    for op_type in ["delete_block", "move_block", "set_property", "edit_block"] {
        b.undo_last(op_type).await;
    }

    ends_as(&a, &b, &page, &["1", "2", "3", "4"]).await;
}

/// B wrote on the page between the two docs of a pull; A pulled that and wrote
/// over it. B's next pull keeps what A wrote.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_write_made_over_one_between_two_docs_is_kept_7775() {
    let (a, b, page, [one, two]) = plan().await;
    b.edit(&one, "edited on B").await;
    a.move_page(&page, PERSONAL).await;
    b.import(&a, PERSONAL).await;
    for block in [&one, &two] {
        b.edit(block, "edited again on B").await;
    }
    a.pull(&b, &BOTH).await;
    assert_eq!(
        a.outline(&page).await,
        ["edited again on B", "edited again on B"]
    );
    for block in [&one, &two] {
        a.edit(block, "then on A").await;
    }

    ends_as(&a, &b, &page, &["then on A", "then on A"]).await;
}

/// B dragged a block off the page A moves away, and undoes that once it has the
/// old space's doc: the block goes back under the page, and with it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_undone_drag_off_a_page_no_doc_has_yet_stays_undone_7775() {
    let (a, b, page, [one]) = plan().await;
    let other = b.page("Other", WORK).await;
    b.drag(&one, &other, 0).await;
    a.move_page(&page, PERSONAL).await;
    b.import(&a, WORK).await;

    b.undo_last("move_block").await;
    assert_eq!(b.outline(&page).await, ["1"]);

    ends_as(&a, &b, &page, &["1"]).await;
}

/// B restored a block A's copy of the page has in the Trash, and A pulled that
/// before B has the old space's doc: the block is back on both.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_restore_the_other_device_pulls_first_is_kept_7775() {
    let (a, b, page, [one, _]) = plan().await;
    let at = b.delete(&one).await;
    a.pull(&b, &BOTH).await;
    a.move_page(&page, PERSONAL).await;
    b.restore(&one, at).await;
    b.import(&a, PERSONAL).await;
    a.pull(&b, &BOTH).await;

    ends_as(&a, &b, &page, &["1", "2"]).await;
}

/// Both devices moved the page, and B has both copies when it deletes a block
/// for good: neither brings it back.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_deleted_for_good_on_two_copies_is_gone_from_both_7775() {
    let (a, b, page, [one, _]) = plan().await;
    let third = a.space("Third").await;
    let spaces = [PERSONAL, WORK, third.as_str()];
    settle(&a, &b, &spaces).await;
    b.trash(&one).await;
    b.move_page(&page, third.as_str()).await;
    a.move_page(&page, PERSONAL).await;
    b.import(&a, PERSONAL).await;
    b.delete_for_good(&one).await;

    settle(&a, &b, &spaces).await;
    for device in [&a, &b] {
        assert_eq!(device.outline(&page).await, ["2"], "{}", device.id);
        assert_eq!(device.row(&one).await, None, "{}", device.id);
        assert_eq!(device.holders(&one), [""; 0], "{}", device.id);
    }
    assert_same_notes(&a, &b, &spaces).await;
}

/// B wrote on the page's new copy between two docs, and A in the same line
/// before it moved the page on: B's text is not lost with that copy.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_text_both_wrote_on_a_copy_between_two_docs_is_kept_7775() {
    let (a, b, page, [one]) = plan().await;
    a.move_page(&page, PERSONAL).await;
    b.import(&a, PERSONAL).await;
    b.edit(&one, "1 edited on B").await;
    a.edit(&one, "from A: 1").await;
    a.move_page(&page, WORK).await;

    settle(&a, &b, &BOTH).await;
    for device in [&a, &b] {
        let shown = device.outline(&page).await;
        assert_eq!(shown, ["from A: 1 edited on B"], "{}", device.id);
    }
    assert_same_notes(&a, &b, &BOTH).await;
}

/// B added a block to a page A had moved away and back, and once A had it too,
/// deleted it for good: it goes from A.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_carried_block_deleted_for_good_goes_from_both_7775() {
    let (a, b, page, [one]) = plan().await;
    a.move_page(&page, PERSONAL).await;
    a.move_page(&page, WORK).await;
    let new = b.block(&one, "added on B").await;
    settle(&a, &b, &BOTH).await;
    b.delete_for_good(&new).await;

    settle(&a, &b, &BOTH).await;
    for device in [&a, &b] {
        let row = device.row(&new).await;
        assert_eq!(row, None, "{}", device.id);
        assert_eq!(device.outline(&page).await, ["1"], "{}", device.id);
    }
    assert_same_notes(&a, &b, &BOTH).await;
}

/// B deleted the page and undoes that when it shows A's copy, which was never
/// deleted: the page is back, with all that went to the Trash with it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_delete_undone_on_a_copy_without_it_is_undone_7775() {
    for old_doc_is_in in [true, false] {
        let (a, b, page, [one, _]) = plan().await;
        b.block(&one, "under").await;
        settle(&a, &b, &BOTH).await;
        b.trash(&page).await;
        a.move_page(&page, PERSONAL).await;
        if old_doc_is_in {
            a.move_page(&page, WORK).await;
            b.import(&a, WORK).await;
        } else {
            b.import(&a, PERSONAL).await;
        }
        b.undo_last("delete_block").await;
        if old_doc_is_in {
            a.move_page(&page, PERSONAL).await;
        }

        settle(&a, &b, &BOTH).await;
        assert_shown(&a, &b, &page, &["1", "  under", "2"]).await;
    }
}

/// B took a tag off and dragged the block to another page; A moved the page
/// twice, and the first move cleared the block's tags in the old doc.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_tag_taken_off_a_block_dragged_off_a_page_moved_twice_stays_off_7775() {
    let (a, b, page, [one]) = plan().await;
    let third = a.space("Third").await;
    let spaces = [WORK, PERSONAL, third.as_str()];
    let tag = a.tag_block("tag", WORK).await;
    let other = a.page("Other", WORK).await;
    a.add_tag(&one, &tag).await;
    settle(&a, &b, &spaces).await;

    b.untag(&one, &tag).await;
    b.drag(&one, &other, 0).await;
    a.move_page(&page, PERSONAL).await;
    a.move_page(&page, third.as_str()).await;

    settle(&a, &b, &spaces).await;
    for device in [&a, &b] {
        assert_eq!(device.outline(&other).await, ["1"], "{}", device.id);
    }
    assert_same_notes(&a, &b, &spaces).await;
}

/// B restored a block and the one above it, deleted one after the other, from a
/// page that A moved. The block is the older of the two, so its id sorts first.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_restored_with_the_one_above_it_is_kept_7775() {
    let (a, b, page, [one, two]) = plan().await;
    b.drag(&one, &two, 0).await;
    let one_at = b.delete(&one).await;
    let two_at = b.delete(&two).await;
    settle(&a, &b, &BOTH).await;
    a.move_page(&page, PERSONAL).await;
    b.restore(&two, two_at).await;
    b.restore(&one, one_at).await;

    settle(&a, &b, &BOTH).await;
    assert_shown(&a, &b, &page, &["2", "  1"]).await;
}

/// B dragged a block under one of the page A moved, and deleted that one for
/// good: it took the dragged block with it, on A too, whose copy of the other
/// went on with the page.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_dragged_under_one_deleted_for_good_goes_with_it_7775() {
    let (a, b, page, [one]) = plan().await;
    let other = a.page("Other", WORK).await;
    let dragged = a.block(&other, "dragged").await;
    met(&a, &b, &BOTH).await;

    a.move_page(&page, PERSONAL).await;
    b.drag(&dragged, &one, 0).await;
    b.trash(&one).await;
    b.delete_for_good(&one).await;

    settle(&a, &b, &BOTH).await;
    for device in [&a, &b] {
        assert_eq!(device.row(&dragged).await, None, "{}", device.id);
        assert_eq!(
            deferred_purges(&device.pool).await,
            [""; 0],
            "{}",
            device.id
        );
    }
    assert_same_notes(&a, &b, &BOTH).await;
}

/// Between two docs of a pull B drags a block onto a page that A moved or
/// deleted for good, then does the same with the page it was on. It goes with
/// the page B put it on, to the Trash if that one is gone.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_dragged_onto_a_waiting_page_outlives_the_page_it_was_on_7775() {
    for (a_moves, b_moves) in [(true, true), (true, false), (false, true), (false, false)] {
        let (a, b, page, [one, _]) = plan().await;
        let other = a.page("Other", WORK).await;
        a.block(&other, "there").await;
        met(&a, &b, &BOTH).await;

        if a_moves {
            a.move_page(&other, PERSONAL).await;
        } else {
            a.trash(&other).await;
            a.delete_for_good(&other).await;
        }
        b.import(&a, WORK).await;
        b.drag(&one, &other, 0).await;
        if b_moves {
            b.move_page(&page, PERSONAL).await;
        } else {
            b.trash(&page).await;
            b.delete_for_good(&page).await;
        }

        settle(&a, &b, &BOTH).await;
        for device in [&a, &b] {
            let case = format!("{} {a_moves} {b_moves}", device.id);
            let left: &[&str] = if b_moves { &["2"] } else { &[] };
            assert_eq!(device.outline(&page).await, left, "{case}");
            if a_moves {
                assert_eq!(device.outline(&other).await, ["1", "there"], "{case}");
            } else {
                let trash = device.trash_times().await;
                assert!(trash.contains_key("1"), "{case}: {trash:?}");
            }
        }
        assert_same_notes(&a, &b, &BOTH).await;
    }
}

/// Between two docs of a pull B drags a block onto a page A moved, then puts
/// the page it was on in the Trash. The block stays with the page B put it on.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_dragged_onto_a_waiting_page_is_not_trashed_with_its_old_one_7775() {
    let (a, b, page, [one, _]) = plan().await;
    let other = a.page("Other", WORK).await;
    a.block(&other, "there").await;
    met(&a, &b, &BOTH).await;

    a.move_page(&other, PERSONAL).await;
    b.import(&a, WORK).await;
    b.edit(&one, "1 edited").await;
    b.drag(&one, &other, 0).await;
    b.trash(&page).await;

    settle(&a, &b, &BOTH).await;
    for device in [&a, &b] {
        assert_eq!(
            device.outline(&other).await,
            ["1 edited", "there"],
            "{}",
            device.id
        );
        let trash = device.trash_times().await;
        assert!(trash.contains_key("2"), "{}: {trash:?}", device.id);
    }
    assert_same_notes(&a, &b, &BOTH).await;
}

/// B dragged a block onto a page A moved meanwhile, and between two docs of
/// the pull deletes it for good: no doc has it then to delete it from.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_dragged_block_deleted_for_good_before_its_page_lands_goes_from_both_7775() {
    let (a, b, page, [one, _]) = plan().await;
    let other = a.page("Other", WORK).await;
    a.block(&other, "there").await;
    met(&a, &b, &BOTH).await;

    a.move_page(&other, PERSONAL).await;
    b.drag(&one, &other, 0).await;
    b.trash(&one).await;
    b.import(&a, WORK).await;
    b.delete_for_good(&one).await;

    settle(&a, &b, &BOTH).await;
    for device in [&a, &b] {
        assert!(device.row(&one).await.is_none(), "{}", device.id);
        assert_eq!(device.outline(&page).await, ["2"], "{}", device.id);
        assert_eq!(device.outline(&other).await, ["there"], "{}", device.id);
    }
    assert_same_notes(&a, &b, &BOTH).await;
}

/// Both devices moved the page, B last, with a block of its own under one that
/// A deleted, and B deleted the page. A's copy lands on B and is dropped; the
/// Trash times under it are those of B's copy on both.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_only_the_kept_copy_has_keeps_its_trash_time_7775() {
    let (a, b, page, [one, _]) = plan().await;
    let third = a.space("Third").await;
    let all = [PERSONAL, WORK, third.as_str()];
    met(&a, &b, &all).await;

    a.move_page(&page, PERSONAL).await;
    a.trash(&one).await;
    b.block(&one, "by B").await;
    b.move_page(&page, third.as_str()).await;
    b.trash(&page).await;

    settle(&a, &b, &all).await;
    assert_same_notes(&a, &b, &all).await;
}

// Between two docs of a pull B writes on the new copy, and A, which has that
// write already, does something else to the same thing. B's is not written
// over it when its pull completes.

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_the_purge_had_seen_is_not_kept_in_the_trash_7775() {
    for whole_page in [true, false] {
        let (a, b, page, [one, _]) = plan().await;
        met(&a, &b, &BOTH).await;
        a.move_page(&page, PERSONAL).await;
        b.import(&a, PERSONAL).await;
        b.edit(&one, "1 by B").await;
        a.pull(&b, &BOTH).await;
        a.delete_for_good(if whole_page { &page } else { &one })
            .await;

        settle(&a, &b, &BOTH).await;
        for device in [&a, &b] {
            let trash = device.trash_times().await;
            assert!(trash.is_empty(), "{} {whole_page}: {trash:?}", device.id);
        }
        assert_same_notes(&a, &b, &BOTH).await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_file_renamed_on_the_new_copy_can_be_deleted_or_renamed_7775() {
    for deleted in [true, false] {
        let (a, b, page, [one, _]) = plan().await;
        let dir = tempfile::TempDir::new().unwrap();
        let file = a.attach(dir.path(), &one, "old.png").await;
        met(&a, &b, &BOTH).await;
        a.move_page(&page, PERSONAL).await;
        b.import(&a, PERSONAL).await;
        b.rename_file(file.clone(), "from B.png").await;
        a.pull(&b, &BOTH).await;
        let left: &[&str] = if deleted {
            a.detach(file).await;
            &[]
        } else {
            a.rename_file(file, "from A.png").await;
            &["from A.png"]
        };

        settle(&a, &b, &BOTH).await;
        for device in [&a, &b] {
            assert_eq!(device.attachments(&one).await, left, "{}", device.id);
        }
        assert_same_notes(&a, &b, &BOTH).await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_alias_removed_on_the_new_copy_can_be_added_again_7775() {
    let (a, b, page, _) = plan::<2>().await;
    a.set_aliases(&page, &["Old Name"]).await;
    met(&a, &b, &BOTH).await;
    a.move_page(&page, PERSONAL).await;
    b.import(&a, PERSONAL).await;
    b.set_aliases(&page, &[]).await;
    a.pull(&b, &BOTH).await;
    a.set_aliases(&page, &["Old Name"]).await;

    settle(&a, &b, &BOTH).await;
    for device in [&a, &b] {
        assert_eq!(device.aliases(&page).await, ["Old Name"], "{}", device.id);
    }
    assert_same_notes(&a, &b, &BOTH).await;
}

/// B had written the same on the old copy, which still is in its doc. The
/// write that A's second move had not seen is the one on the new copy.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_value_set_again_on_the_new_copy_goes_on_with_the_page_7775() {
    // Which copy a map of the docs gives first is chance.
    for _ in 0..4 {
        let (a, b, page, [one, _]) = plan().await;
        let third = a.space("Third").await;
        let all = [PERSONAL, WORK, third.as_str()];
        met(&a, &b, &all).await;
        b.task(&one, "DONE").await;
        met(&a, &b, &all).await;
        a.move_page(&page, PERSONAL).await;
        a.task(&one, "TODO").await;
        b.import(&a, PERSONAL).await;
        b.task(&one, "DONE").await;
        a.move_page(&page, third.as_str()).await;

        settle(&a, &b, &all).await;
        for device in [&a, &b] {
            assert_eq!(
                device.outline(&page).await,
                ["1 DONE", "2"],
                "{}",
                device.id
            );
        }
        assert_same_notes(&a, &b, &all).await;
    }
}

/// Between two docs of a pull B drags a block and the one that was under it
/// onto a page A moved, each by itself.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_dragged_to_a_waiting_page_before_the_one_above_it_is_kept_7775() {
    for child_first in [true, false] {
        for edited in [true, false] {
            let (a, b, page, [one, _]) = plan().await;
            let child = a.block(&one, "child").await;
            let other = a.page("Other", WORK).await;
            met(&a, &b, &BOTH).await;

            a.move_page(&other, PERSONAL).await;
            b.import(&a, WORK).await;
            let order = if child_first {
                [&child, &one]
            } else {
                [&one, &child]
            };
            for block in order {
                b.drag(block, &other, 0).await;
            }
            if edited {
                b.edit(&child, "child edited").await;
            }
            let shown = b.outline(&other).await;
            assert_eq!(shown.len(), 2, "{shown:?}");

            settle(&a, &b, &BOTH).await;
            for device in [&a, &b] {
                let case = format!("{} {child_first} {edited}", device.id);
                assert_eq!(device.outline(&other).await, shown, "{case}");
                assert_eq!(device.outline(&page).await, ["2"], "{case}");
            }
            assert_same_notes(&a, &b, &BOTH).await;
        }
    }
}

/// B's new block, which only the old copy has, is among those its drag names;
/// A has the drag, and drags the block itself.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_place_on_the_new_copy_is_not_taken_again_over_a_later_one_7775() {
    let (a, b, page, [one, two]) = plan().await;
    let added = b.block(&page, "by B").await;
    b.drag(&added, &page, 0).await;
    a.move_page(&page, PERSONAL).await;
    b.import(&a, PERSONAL).await;
    b.drag(&one, &page, 2).await;
    a.pull(&b, &BOTH).await;
    a.drag(&one, &two, 0).await;

    settle(&a, &b, &BOTH).await;
    for device in [&a, &b] {
        let shown = device.outline(&page).await;
        assert_eq!(shown, ["by B", "2", "  1"], "{}", device.id);
    }
    assert_same_notes(&a, &b, &BOTH).await;
}

/// Both devices move the page to other spaces, and B, which has A's copy by
/// then, moves it on to the space A had chosen. A block B deletes there for
/// good goes from A too: the page A sent there has arrived.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_deleted_for_good_on_a_page_moved_where_it_was_goes_from_both_7775() {
    let (a, b, page, [one, _]) = plan().await;
    let third = a.space("Third").await;
    let all = [PERSONAL, WORK, third.as_str()];
    met(&a, &b, &all).await;
    b.move_page(&page, third.as_str()).await;
    a.move_page(&page, PERSONAL).await;
    b.import(&a, PERSONAL).await;
    b.move_page(&page, PERSONAL).await;
    b.delete_for_good(&one).await;

    settle(&a, &b, &all).await;
    for device in [&a, &b] {
        assert!(device.row(&one).await.is_none(), "{}", device.id);
        assert_eq!(device.outline(&page).await, ["2"], "{}", device.id);
        assert!(deferred_purges(&device.pool).await.is_empty());
    }
    assert_same_notes(&a, &b, &all).await;
}

/// B put a block, with a new one under it, in the Trash, then the page. In
/// the new space too the new one is there with the block it is under, not with
/// the page.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_new_block_stays_in_the_trash_with_the_one_above_it_7775() {
    let (a, b, page, [one, _]) = plan().await;
    b.block(&one, "by B").await;
    a.move_page(&page, PERSONAL).await;
    b.trash(&one).await;
    b.trash(&page).await;
    let times = b.trash_times().await;
    assert_ne!(times["by B"], times["Plan"]);

    b.pull(&a, &[WORK, PERSONAL]).await;
    settle(&a, &b, &BOTH).await;
    for device in [&a, &b] {
        assert_eq!(device.trash_times().await, times, "{}", device.id);
    }
    assert_same_notes(&a, &b, &BOTH).await;
}

/// B drags a block to a page in the old space, and what was under it back to
/// the page A moved.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_child_kept_on_the_page_does_not_go_with_the_block_it_was_under_7775() {
    for between_docs in [false, true] {
        for child_first in [true, false] {
            let (a, b, page, [one, two]) = plan().await;
            let child = a.block(&one, "child").await;
            let under = a.block(&child, "under it").await;
            let other = a.page("Other", WORK).await;
            met(&a, &b, &BOTH).await;

            a.move_page(&page, PERSONAL).await;
            if between_docs {
                b.import(&a, WORK).await;
            }
            if child_first {
                b.drag(&child, &two, 0).await;
                b.drag(&one, &other, 0).await;
            } else {
                b.drag(&one, &other, 0).await;
                b.drag(&child, &two, 0).await;
            }
            b.trash(&one).await;
            b.edit(&under, "under it, edited").await;
            let shown = ["2", "  child", "    under it, edited"];
            assert_eq!(b.outline(&page).await, shown);

            b.pull(&a, &BOTH).await;
            settle(&a, &b, &BOTH).await;
            for device in [&a, &b] {
                let case = format!("{} {between_docs} {child_first}", device.id);
                assert_eq!(device.outline(&page).await, shown, "{case}");
                assert_eq!(device.outline(&other).await, [""; 0], "{case}");
            }
            assert_same_notes(&a, &b, &BOTH).await;
        }
    }
}

/// B turns a block and the one under it round on the page A moved.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_and_the_one_under_it_turned_round_stay_so_7775() {
    let (a, b, page, [one, _]) = plan().await;
    let child = a.block(&one, "child").await;
    let grand = a.block(&child, "grand").await;
    met(&a, &b, &BOTH).await;

    a.move_page(&page, PERSONAL).await;
    b.drag(&grand, &one, 0).await;
    b.drag(&child, &grand, 0).await;

    settle(&a, &b, &BOTH).await;
    for device in [&a, &b] {
        let shown = device.outline(&page).await;
        assert_eq!(shown, ["1", "  grand", "    child", "2"], "{}", device.id);
    }
    assert_same_notes(&a, &b, &BOTH).await;
}

/// Between two docs of a pull B drags a block to the page that waits and puts
/// the page it was on in the Trash; A has all of that before B has A's page.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_dragged_onto_a_waiting_page_is_not_trashed_when_a_pulls_first_7775() {
    let (a, b, page, [one, _]) = plan().await;
    let child = a.block(&one, "child").await;
    let mine = a.block(&one, "mine").await;
    let other = a.page("Other", WORK).await;
    met(&a, &b, &BOTH).await;
    a.move_page(&other, PERSONAL).await;
    b.import(&a, WORK).await;
    b.drag(&one, &other, 0).await;
    b.edit(&child, "child edited").await;
    b.trash(&mine).await;
    b.trash(&page).await;

    a.pull(&b, &BOTH).await;
    let shown = ["1", "  child edited"];
    settle(&a, &b, &BOTH).await;
    for device in [&a, &b] {
        assert_eq!(device.outline(&other).await, shown, "{}", device.id);
    }
    assert_same_notes(&a, &b, &BOTH).await;
}
