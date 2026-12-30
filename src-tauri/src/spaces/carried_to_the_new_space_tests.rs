//! A moved the page to another space; what B, which had not heard, did on it
//! follows the page there (#7775).

use super::bootstrap::{SPACE_PERSONAL_ULID, SPACE_WORK_ULID};
use super::two_device_move_tests::{Device, assert_same_notes, met, settle};
use agaric_core::ulid::{ActiveBlockId, BlockId};
use agaric_engine::loro::doc_key::DocKey;

const WORK: &str = SPACE_WORK_ULID;
const PERSONAL: &str = SPACE_PERSONAL_ULID;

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
    pub(super) async fn trash_times(&self) -> std::collections::BTreeMap<String, i64> {
        sqlx::query_as("SELECT content, deleted_at FROM blocks WHERE deleted_at IS NOT NULL")
            .fetch_all(&self.pool)
            .await
            .unwrap()
            .into_iter()
            .collect()
    }

    /// When `block` went to the Trash, as the doc has it.
    fn trashed_in_doc(&self, block: &BlockId) -> Option<String> {
        self.mat
            .loro_state()
            .registry
            .with_engine(&DocKey::vault(), self.id, |engine| {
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
    met(&a, &b).await;
    (a, b, page, blocks.try_into().unwrap())
}

/// After a few syncs both devices show `outline` on the page, in Personal,
/// with nothing in the Trash.
async fn ends_as(a: &Device, b: &Device, page: &BlockId, outline: &[&str]) {
    settle(a, b).await;
    assert_shown(a, b, page, outline).await;
    for device in [a, b] {
        assert_eq!(device.trashed_pages().await, [""; 0], "{}", device.id);
    }
}

async fn assert_shown(a: &Device, b: &Device, page: &BlockId, outline: &[&str]) {
    for device in [a, b] {
        assert_eq!(device.outline(page).await, outline, "{}", device.id);
        assert_eq!(
            device.space_of(page).as_deref(),
            Some(PERSONAL),
            "{}",
            device.id
        );
    }
    assert_same_notes(a, b).await;
}

// Properties, task states and tags.

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_property_and_a_task_state_follow_the_page_7775() {
    let (a, b, page, [one, two]) = plan().await;
    a.set(&two, "stage", "draft").await;
    met(&a, &b).await;

    b.set(&one, "kind", "from B").await;
    b.task(&one, "DOING").await;
    b.unset(&two, "stage").await;
    a.move_page(&page, PERSONAL).await;

    ends_as(&a, &b, &page, &["1 DOING kind=from B", "2"]).await;
}

/// Where both changed one key, one of the two values stands on both devices, as
/// on a page nobody moved; other keys merge.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_key_both_devices_changed_holds_one_of_the_two_values_7775() {
    let (a, b, page, [one]) = plan().await;

    b.set(&one, "both", "from B").await;
    b.set(&one, "only-b", "from B").await;
    b.task(&one, "DOING").await;
    a.set(&one, "both", "from A before").await;
    a.move_page(&page, PERSONAL).await;
    a.set(&one, "both", "from A after").await;
    a.set(&one, "only-a", "from A").await;
    a.task(&one, "DONE").await;

    settle(&a, &b).await;
    for device in [&a, &b] {
        let shown = device.outline(&page).await;
        assert!(
            shown[0].starts_with("1 DONE both=from A after")
                && shown[0].contains("only-a=from A")
                && shown[0].contains("only-b=from B"),
            "{}: {shown:?}",
            device.id
        );
    }
    assert_same_notes(&a, &b).await;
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
    met(&a, &b).await;

    b.untag(&one, &old).await;
    b.add_tag(&one, &new).await;
    b.add_tag(&two, &new).await;
    a.move_page(&page, PERSONAL).await;

    ends_as(&a, &b, &page, &["1 #new #other", "2 #new"]).await;
}

/// A value the other device wrote under a key the new space does not define
/// comes along.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_value_the_new_space_does_not_define_is_kept_7775() {
    let (a, b, page, [one]) = plan().await;
    a.define(WORK, "kind").await;
    a.define(WORK, "stage").await;
    a.define(PERSONAL, "stage").await;
    met(&a, &b).await;

    b.set(&one, "kind", "from B").await;
    b.set(&one, "stage", "from B").await;
    a.move_page(&page, PERSONAL).await;

    ends_as(&a, &b, &page, &["1 kind=from B stage=from B"]).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_file_and_an_alias_follow_the_page_7775() {
    let (a, b, page, [one]) = plan().await;
    let dir = tempfile::TempDir::new().unwrap();
    b.attach(dir.path(), &one, "from B.png").await;
    b.set_aliases(&page, &["from B"]).await;
    a.move_page(&page, PERSONAL).await;
    settle(&a, &b).await;

    for device in [&a, &b] {
        assert_eq!(
            device.attachments(&one).await,
            ["from B.png"],
            "{}",
            device.id
        );
        assert_eq!(device.aliases(&page).await, ["from B"], "{}", device.id);
    }
    assert_same_notes(&a, &b).await;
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
    met(&a, &b).await;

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
    met(&a, &b).await;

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
    met(&a, &b).await;
    let trashed_at = a.trash_times().await["gone before"];

    b.restore(&two, b.trash_times().await["2"]).await;
    a.move_page(&page, PERSONAL).await;

    settle(&a, &b).await;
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
    met(&a, &b).await;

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
    met(&a, &b).await;

    let new = b.block(&page, "new").await;
    b.drag(&dragged, &new, 0).await;
    a.edit(&dragged, "dragged, edited on A").await;
    a.move_page(&page, PERSONAL).await;

    let outline = ["1", "new", "  dragged, edited on A", "    under it"];
    ends_as(&a, &b, &page, &outline).await;
    let _ = one;
}

/// What A wrote under a block B dragged onto the page comes with the pull that
/// brings the move.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_the_mover_wrote_under_a_dragged_block_follows_the_page() {
    let (a, b, page, [_one]) = plan().await;
    let other = a.page("Other", WORK).await;
    let dragged = a.block(&other, "dragged").await;
    let under = a.block(&dragged, "under it").await;
    met(&a, &b).await;

    let new = b.block(&page, "new").await;
    b.drag(&dragged, &new, 0).await;
    a.edit(&under, "under it, edited on A").await;
    a.block(&dragged, "added on A").await;
    a.move_page(&page, PERSONAL).await;

    let outline = [
        "1",
        "new",
        "  dragged",
        "    under it, edited on A",
        "    added on A",
    ];
    b.pull(&a).await;
    assert_eq!(b.outline(&page).await, outline);
    ends_as(&a, &b, &page, &outline).await;
}

/// The device that moved the page hears of the drag before the one that
/// dragged has heard of the move.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_dragged_block_is_not_lost_when_the_moving_device_pulls_first_7775() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let (page, other) = (a.page("Plan", WORK).await, a.page("Other", WORK).await);
    a.block(&page, "1").await;
    let dragged = a.block(&other, "dragged").await;
    met(&a, &b).await;

    let new = b.block(&page, "new").await;
    b.drag(&dragged, &new, 0).await;
    a.move_page(&page, PERSONAL).await;
    a.pull(&b).await;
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
    b.pull(&a).await;

    ends_as(&a, &b, &page, &["1", "above", "  below"]).await;
}

/// B drags a block of another page under one of the page A moved, and then
/// moves that page back.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_drag_onto_a_moved_page_survives_its_move_back_7775() {
    let (a, b, page, [one]) = plan().await;
    let other = a.page("Other", WORK).await;
    let dragged = a.block(&other, "dragged").await;
    met(&a, &b).await;
    a.move_page(&page, PERSONAL).await;
    b.drag(&dragged, &one, 0).await;
    b.pull(&a).await;
    b.move_page(&page, WORK).await;

    settle(&a, &b).await;
    for device in [&a, &b] {
        let shown = device.outline(&page).await;
        assert_eq!(shown, ["1", "  dragged"], "{}", device.id);
        assert_eq!(
            device.space_of(&page).as_deref(),
            Some(WORK),
            "{}",
            device.id
        );
    }
    assert_same_notes(&a, &b).await;
}

/// B writes on a page on its way and moves it on. A sees that and writes over
/// it: the end of B's next pull does not put the old writes back.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_a_move_took_along_does_not_come_back_over_a_later_write_7775() {
    let (a, b, page, [one]) = plan().await;
    a.move_page(&page, PERSONAL).await;
    b.pull(&a).await;
    b.edit(&one, "edited on B").await;
    b.set(&one, "kind", "from B").await;
    b.move_page(&page, WORK).await;

    a.pull(&b).await;
    a.edit(&one, "later on A").await;
    a.set(&one, "kind", "later on A").await;

    settle(&a, &b).await;
    for device in [&a, &b] {
        let shown = device.outline(&page).await;
        assert_eq!(shown, ["later on A kind=later on A"], "{}", device.id);
        assert_eq!(
            device.space_of(&page).as_deref(),
            Some(WORK),
            "{}",
            device.id
        );
    }
    assert_same_notes(&a, &b).await;
}

/// B sets a property again after it heard of the move, and the page goes back
/// to the space B set it in first.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_property_set_again_after_the_move_arrived_is_kept_7775() {
    let (a, b, page, [one]) = plan().await;
    a.move_page(&page, PERSONAL).await;
    a.move_page(&page, WORK).await;
    met(&a, &b).await;

    a.move_page(&page, PERSONAL).await;
    b.set(&one, "kind", "from B").await;
    b.pull(&a).await;
    a.move_page(&page, WORK).await;
    b.set(&one, "kind", "later on B").await;

    settle(&a, &b).await;
    for device in [&a, &b] {
        let shown = device.outline(&page).await;
        assert_eq!(shown, ["1 kind=later on B"], "{}", device.id);
    }
}

/// One block of several that went to the Trash with the one above them is
/// restored, which takes that delete back: on the device that did it, and
/// wherever the page went meanwhile.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_restore_of_one_block_brings_back_what_went_with_it_7775() {
    let (a, b, page, [one, two]) = plan().await;
    let three = a.block(&page, "3").await;
    for under in [&two, &three] {
        a.drag(under, &one, 0).await;
    }
    a.trash(&one).await;
    met(&a, &b).await;
    let at = b.trash_times().await["1"];

    a.move_page(&page, PERSONAL).await;
    b.restore(&two, at).await;

    ends_as(&a, &b, &page, &["1", "  3", "  2"]).await;
    for device in [&a, &b] {
        assert_eq!(device.trash_times().await.len(), 0, "{}", device.id);
    }
}

/// A tagged a block and put one under it that B never saw. B deletes the block:
/// what A put there goes with it, and inherits nothing any more.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_another_device_s_delete_takes_along_inherits_no_tag_7901() {
    let (a, b, _page, [one]) = plan().await;
    let tag = a.tag_block("red", WORK).await;
    met(&a, &b).await;
    a.add_tag(&one, &tag).await;
    a.block(&one, "2").await;
    let inherited = async || -> i64 {
        a.mat.flush_background().await.unwrap();
        sqlx::query_scalar("SELECT COUNT(*) FROM block_tag_inherited")
            .fetch_one(&a.pool)
            .await
            .unwrap()
    };
    assert_eq!(inherited().await, 1, "2 inherits from 1");

    b.trash(&one).await;
    a.pull(&b).await;

    assert_eq!(a.trash_times().await.len(), 2);
    assert_eq!(inherited().await, 0);
}

/// A tags a block and C deletes it. B, which has the tag and not the delete,
/// puts a block under it last. Wherever that block arrives after the delete, or
/// the delete after it, it is in the Trash and inherits no tag.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_put_last_under_a_tagged_block_another_device_deleted_inherits_no_tag() {
    let (a, b, _page, [one]) = plan().await;
    let c = Device::new("device-C").await;
    let tag = a.tag_block("red", WORK).await;
    met(&a, &b).await;
    met(&a, &c).await;
    let inherited = async |device: &Device| -> i64 {
        device.mat.flush_background().await.unwrap();
        sqlx::query_scalar("SELECT COUNT(*) FROM block_tag_inherited")
            .fetch_one(&device.pool)
            .await
            .unwrap()
    };

    a.add_tag(&one, &tag).await;
    b.pull(&a).await;
    c.trash(&one).await;
    b.block(&one, "2").await;
    assert_eq!(inherited(&b).await, 1, "2 inherits from 1");

    // The block arrives after the delete, with the tag or after it.
    a.pull(&c).await;
    a.pull(&b).await;
    c.pull(&b).await;
    // The delete arrives after the block.
    b.pull(&c).await;
    for device in [&a, &b, &c] {
        assert_eq!(device.trash_times().await.len(), 2, "{}", device.id);
        assert_eq!(inherited(device).await, 0, "{}", device.id);
    }

    settle_all(&[&a, &b, &c]).await;
    for device in [&a, &b, &c] {
        assert_eq!(inherited(device).await, 0, "{}", device.id);
    }
    assert_same_notes(&a, &b).await;
    assert_same_notes(&a, &c).await;
}

/// Both moved the page. Between two docs B sees what A added to its copy, and
/// drags one it added to its own under it: no doc has the two yet.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_drag_under_a_block_of_the_other_copy_is_kept_7775() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let third = a.space("Third").await;
    let page = a.page("Plan", WORK).await;
    a.block(&page, "1").await;
    met(&a, &b).await;
    let added = a.block(&page, "added on A").await;
    a.move_page(&page, PERSONAL).await;
    b.move_page(&page, third.as_str()).await;
    let new = b.block(&page, "added on B").await;

    b.pull(&a).await;
    b.drag(&new, &added, 0).await;

    settle(&a, &b).await;
    for device in [&a, &b] {
        let shown = device.outline(&page).await;
        assert_eq!(shown, ["1", "added on A", "  added on B"], "{}", device.id);
        assert_eq!(
            device.space_of(&page).as_deref(),
            Some(third.as_str()),
            "{}",
            device.id
        );
    }
    assert_same_notes(&a, &b).await;
}

// A page that moved more than once.

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_edit_follows_a_page_that_moved_twice_7775() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let third = a.space("Third").await;
    let page = a.page("Plan", WORK).await;
    let one = a.block(&page, "1").await;
    met(&a, &b).await;

    b.edit(&one, "edited on B").await;
    b.set(&one, "kind", "from B").await;
    b.block(&page, "added on B").await;
    a.move_page(&page, third.as_str()).await;
    a.move_page(&page, PERSONAL).await;

    settle(&a, &b).await;
    assert_shown(&a, &b, &page, &["edited on B kind=from B", "added on B"]).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_edit_follows_a_page_that_moved_away_and_back_7775() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let page = a.page("Plan", PERSONAL).await;
    let (one, two) = (a.block(&page, "1").await, a.block(&page, "2").await);
    a.block(&page, "3").await;
    met(&a, &b).await;

    b.edit(&one, "edited on B").await;
    b.set(&one, "kind", "from B").await;
    b.drag(&two, &page, 0).await;
    b.block(&page, "added on B").await;
    a.move_page(&page, WORK).await;
    a.move_page(&page, PERSONAL).await;

    let outline = ["2", "edited on B kind=from B", "3", "added on B"];
    ends_as(&a, &b, &page, &outline).await;
}

// What B writes on a page once it has heard that the page moved.

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_is_written_after_the_move_arrived_is_kept_7775() {
    let (a, b, page, [one, two, three]) = plan().await;
    a.set(&three, "both", "as both had it").await;
    met(&a, &b).await;
    a.move_page(&page, PERSONAL).await;
    a.edit(&three, "3, edited on A").await;
    b.pull(&a).await;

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

/// Everything else B can write on the page.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_is_added_and_taken_off_after_the_move_arrived_is_kept_7775() {
    let (a, b, page, [one, two]) = plan().await;
    let dir = tempfile::TempDir::new().unwrap();
    let (old, new) = (
        a.tag_block("old", WORK).await,
        a.tag_block("new", PERSONAL).await,
    );
    a.add_tag(&one, &old).await;
    a.set(&one, "kind", "as both had it").await;
    a.set_aliases(&page, &["old name"]).await;
    let gone = a.attach(dir.path(), &one, "gone.png").await;
    let renamed = a.attach(dir.path(), &two, "old.png").await;
    a.trash(&two).await;
    met(&a, &b).await;
    a.move_page(&page, PERSONAL).await;
    b.pull(&a).await;

    b.untag(&one, &old).await;
    b.add_tag(&one, &new).await;
    b.unset(&one, "kind").await;
    b.set_aliases(&page, &["new name"]).await;
    b.detach(gone).await;
    b.attach(dir.path(), &one, "added.png").await;
    let trashed_at = b.trash_times().await["2"];
    b.restore(&two, trashed_at).await;
    b.rename_file(renamed, "renamed.png").await;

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
async fn a_restore_of_the_whole_trash_and_a_delete_of_several_blocks_after_the_move_arrived_are_kept_7775()
 {
    let (a, b, page, [one, two, three, _]) = plan().await;
    a.trash(&one).await;
    met(&a, &b).await;
    a.move_page(&page, PERSONAL).await;
    b.pull(&a).await;

    crate::commands::restore_all_deleted_inner(&b.pool, b.id, &b.mat)
        .await
        .unwrap();
    crate::commands::delete_blocks_by_ids_inner(&b.pool, b.id, &b.mat, vec![two, three])
        .await
        .unwrap();
    b.mat.flush_background().await.unwrap();

    ends_as(&a, &b, &page, &["1", "4"]).await;
}

/// What B undoes on the moved page stays undone, and what it
/// does again is done.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_undo_after_the_move_arrived_is_kept_7775() {
    let (a, b, page, [one, two, three, four]) = plan().await;
    b.drag(&three, &page, 0).await;
    a.move_page(&page, PERSONAL).await;
    b.pull(&a).await;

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

/// B wrote before it heard of the move, and again after: the later text is the
/// one kept.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_later_of_two_edits_around_the_moves_arrival_is_kept_7775() {
    let (a, b, page, [one, _, _]) = plan().await;
    b.edit(&one, "B's first").await;
    b.set(&one, "kind", "B's first").await;
    b.drag(&one, &page, 2).await;
    b.set_aliases(&page, &["first name"]).await;
    a.move_page(&page, PERSONAL).await;
    b.pull(&a).await;
    b.edit(&one, "B's second").await;
    b.set(&one, "kind", "B's second").await;
    b.drag(&one, &page, 1).await;
    b.set_aliases(&page, &["First name"]).await;
    b.set_aliases(&page, &[]).await;

    ends_as(&a, &b, &page, &["2", "B's second kind=B's second", "3"]).await;
    assert_eq!(a.aliases(&page).await, [""; 0]);
}

/// Both devices gave the page's blocks a new order: one of the two is kept, as
/// on a page nobody moved.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn of_two_new_orders_one_is_kept_7775() {
    let (a, b, page, [one, _, _]) = plan().await;
    b.drag(&one, &page, 1).await;
    // Later in the doc's own order than B's drag.
    for n in 0..5 {
        a.drag(&one, &page, 2 - n % 2).await;
    }
    a.move_page(&page, PERSONAL).await;

    ends_as(&a, &b, &page, &["2", "3", "1"]).await;
}

/// The block A added under the one B deleted goes with it, in the doc too.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_carried_delete_takes_what_the_other_device_put_under_it_7775() {
    let (a, b, page, [one, _]) = plan().await;
    b.trash(&one).await;
    let added = a.block(&one, "A's").await;
    a.move_page(&page, PERSONAL).await;

    b.pull(&a).await;
    let at = b.trash_times().await["1"];
    assert_eq!(b.trashed_in_doc(&added), Some(at.to_string()));

    settle(&a, &b).await;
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

    b.pull(&a).await;
    let at = b.trash_times().await["1"];
    assert_eq!(b.trash_times().await["2"], at);
    assert_eq!(b.trashed_in_doc(&two), Some(at.to_string()));

    settle(&a, &b).await;
    assert_shown(&a, &b, &page, &["3"]).await;
}

/// B dragged a block off the moved page and then deleted the one it is under:
/// that pull alone puts both in the Trash.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_dragged_off_the_page_goes_to_the_trash_with_its_new_parent_7775() {
    let (a, b, page, [_, two]) = plan().await;
    let other = a.page("Other", WORK).await;
    let target = a.block(&other, "target").await;
    met(&a, &b).await;
    a.move_page(&page, PERSONAL).await;
    b.drag(&two, &target, 0).await;
    b.pull(&a).await;
    b.trash(&target).await;

    b.pull(&a).await;
    let trash = b.trash_times().await;
    assert_eq!(trash.get("2"), trash.get("target"));
    assert_eq!(trash.len(), 2);

    settle(&a, &b).await;
    assert_shown(&a, &b, &page, &["1"]).await;
}

/// B put a block of one moved page on the other, and a tagged one of that page
/// under it: A moved the two pages to two spaces.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_carried_across_twice_keeps_its_tag_7775() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let third = a.space("Third").await;
    let tag = a.tag_block("tag", WORK).await;
    let page = a.page("Plan", WORK).await;
    let one = a.block(&page, "1").await;
    let two = a.block(&page, "2").await;
    let other = a.page("Other", WORK).await;
    let target = a.block(&other, "target").await;
    met(&a, &b).await;
    a.move_page(&page, PERSONAL).await;
    a.move_page(&other, third.as_str()).await;
    b.add_tag(&two, &tag).await;
    b.drag(&target, &one, 0).await;
    b.drag(&two, &target, 0).await;

    settle(&a, &b).await;
    assert_shown(&a, &b, &page, &["1", "  target", "    2 #tag"]).await;
}

/// The blocks under one that gets a tag inherit it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_carried_tag_reaches_the_blocks_under_it_7775() {
    let (a, b, page, [one]) = plan().await;
    let under = a.block(&one, "under").await;
    let tag = a.tag_block("tag", WORK).await;
    met(&a, &b).await;
    b.add_tag(&one, &tag).await;
    a.move_page(&page, PERSONAL).await;

    b.pull(&a).await;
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
    met(&a, &b).await;
    b.untag(&one, &tag).await;
    b.unset(&one, "kind").await;
    a.purge(&page).await;

    settle(&a, &b).await;
    for device in [&a, &b] {
        assert!(device.row(&one).await.is_none(), "{}", device.id);
        assert_eq!(device.trash_times().await.len(), 0, "{}", device.id);
    }
}

// Once, and undoable.

/// What followed the page once does not follow it again when it moves on.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_was_carried_once_is_not_carried_again_7775() {
    let (a, b, page, [one, two]) = plan().await;
    let tag = a.tag_block("tag", WORK).await;
    met(&a, &b).await;
    b.set(&one, "kind", "from B").await;
    b.task(&one, "DOING").await;
    b.add_tag(&one, &tag).await;
    b.drag(&two, &page, 0).await;
    a.move_page(&page, PERSONAL).await;
    settle(&a, &b).await;
    assert_shown(&a, &b, &page, &["2", "1 DOING kind=from B #tag"]).await;

    a.set(&one, "kind", "from A, later").await;
    a.task(&one, "DONE").await;
    a.untag(&one, &tag).await;
    a.drag(&one, &page, 0).await;
    a.move_page(&page, WORK).await;
    a.move_page(&page, PERSONAL).await;
    settle(&a, &b).await;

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
    settle(&a, &b).await;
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
    met(&a, &b).await;

    a.trash(&child).await;
    tokio::time::sleep(std::time::Duration::from_millis(2)).await;
    a.trash(&parent).await;
    settle(&a, &b).await;
    let times = a.trash_times().await;
    assert_ne!(times["child"], times["parent"]);
    assert_eq!(times["child"], times["under it"]);
    assert_eq!(b.trash_times().await, times);

    b.restore(&parent, times["parent"]).await;
    settle(&a, &b).await;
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
    b.pull(&a).await;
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
    met(&a, &b).await;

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
    met(&a, &b).await;

    a.add_tag(&one, &tag).await;
    b.move_page(&page, WORK).await;
    b.pull(&a).await;
    b.move_page(&page, PERSONAL).await;

    ends_as(&a, &b, &page, &["1 #tag"]).await;
}

/// B heard of the move after it had dragged a block onto the page.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_edit_on_a_dragged_block_after_the_move_arrived_is_kept_7775() {
    let (a, b, page, [one]) = plan().await;
    let other = a.page("Other", WORK).await;
    let dragged = a.block(&other, "dragged").await;
    met(&a, &b).await;

    a.move_page(&page, PERSONAL).await;
    b.drag(&dragged, &one, 0).await;
    b.pull(&a).await;
    b.edit(&dragged, "edited after").await;

    ends_as(&a, &b, &page, &["1", "  edited after"]).await;
}

/// B dragged a block off a page, heard that A had moved the page, and moves it
/// back.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_dragged_off_a_page_moved_back_after_the_move_arrived_stays_there_7775() {
    let (a, b, page, [one, _]) = plan().await;
    let other = a.page("Other", WORK).await;
    let target = a.block(&other, "target").await;
    met(&a, &b).await;

    a.move_page(&page, PERSONAL).await;
    b.drag(&one, &target, 0).await;
    b.pull(&a).await;
    b.move_page(&page, WORK).await;

    settle(&a, &b).await;
    for device in [&a, &b] {
        assert_eq!(device.outline(&page).await, ["2"], "{}", device.id);
        assert_eq!(
            device.outline(&other).await,
            ["target", "  1"],
            "{}",
            device.id
        );
    }
    assert_same_notes(&a, &b).await;
}

/// B dragged a block off a page that A moved away and back, and
/// A has moved the page B dragged it to, not knowing of it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_dragged_off_a_page_moved_away_and_back_goes_on_with_its_page_7775() {
    let (a, b, page, [one, _]) = plan().await;
    let other = a.page("Other", WORK).await;
    met(&a, &b).await;

    b.drag(&one, &other, 0).await;
    a.move_page(&page, PERSONAL).await;
    a.move_page(&page, WORK).await;
    b.pull(&a).await;
    a.move_page(&other, PERSONAL).await;

    settle(&a, &b).await;
    for device in [&a, &b] {
        assert_eq!(device.outline(&page).await, ["2"], "{}", device.id);
        assert_eq!(device.outline(&other).await, ["1"], "{}", device.id);
    }
    assert_same_notes(&a, &b).await;
}

/// B's drag and its new block are both seeded onto the page, which its rows
/// still rank as B had it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_new_block_and_one_dragged_to_the_top_keep_their_places_7775() {
    let (a, b, page, [_, _]) = plan().await;
    let other = a.page("Other", WORK).await;
    let dragged = a.block(&other, "dragged").await;
    met(&a, &b).await;

    b.block(&page, "added on B").await;
    b.drag(&dragged, &page, 0).await;
    a.move_page(&page, PERSONAL).await;

    ends_as(&a, &b, &page, &["dragged", "1", "2", "added on B"]).await;
}

/// A dragged a block off the page, and B, which moved the page twice, edited it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_dragged_off_a_page_the_other_device_moves_on_is_not_lost_7775() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let third = a.space("Third").await;
    let page = a.page("Plan", WORK).await;
    let one = a.block(&page, "1").await;
    let other = a.page("Other", WORK).await;
    let target = a.block(&other, "target").await;
    met(&a, &b).await;

    a.drag(&one, &target, 0).await;
    b.move_page(&page, PERSONAL).await;
    b.edit(&one, "edited after the move").await;
    b.pull(&a).await;
    assert_eq!(b.outline(&page).await, [""; 0]);
    b.move_page(&page, third.as_str()).await;

    settle(&a, &b).await;
    for device in [&a, &b] {
        let shown = device.outline(&other).await;
        assert_eq!(
            shown,
            ["target", "  edited after the move"],
            "{}",
            device.id
        );
    }
    assert_same_notes(&a, &b).await;
}

/// B wrote on the block in two docs the page left before B heard, and put it
/// under a block of another page in the second.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_was_written_in_an_earlier_doc_follows_a_block_dragged_in_a_later_one_7775() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let third = a.space("Third").await;
    let (page, other) = (a.page("Plan", WORK).await, a.page("Other", WORK).await);
    let one = a.block(&page, "1").await;
    let target = a.block(&other, "target").await;
    met(&a, &b).await;

    a.move_page(&page, third.as_str()).await;
    a.move_page(&other, third.as_str()).await;
    b.set(&one, "kind", "from B").await;
    b.pull(&a).await;
    a.move_page(&other, PERSONAL).await;
    b.drag(&one, &target, 0).await;

    settle(&a, &b).await;
    for device in [&a, &b] {
        let shown = device.outline(&other).await;
        assert_eq!(shown, ["target", "  1 kind=from B"], "{}", device.id);
    }
    assert_same_notes(&a, &b).await;
}

/// A pulls first, and takes the block B had dragged off the page from the old
/// doc: B's drag was seen by then, but not by the move.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_drag_off_the_page_and_an_edit_there_outlive_the_mover_pulling_first_7775() {
    let (a, b, page, [one, _]) = plan().await;
    let other = a.page("Other", WORK).await;
    let target = a.block(&other, "target").await;
    met(&a, &b).await;

    b.drag(&one, &target, 0).await;
    b.edit(&one, "edited on B").await;
    a.move_page(&page, PERSONAL).await;
    a.pull(&b).await;

    settle(&a, &b).await;
    for device in [&a, &b] {
        let shown = device.outline(&other).await;
        assert_eq!(shown, ["target", "  edited on B"], "{}", device.id);
        assert_eq!(device.outline(&page).await, ["2"], "{}", device.id);
    }
    assert_same_notes(&a, &b).await;
}

/// Both moved the page; the older move is B's, and A, which pulls first, drops
/// B's copy.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_edit_before_the_older_of_two_moves_is_kept_7775() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let third = a.space("Third").await;
    let page = a.page("Plan", WORK).await;
    let one = a.block(&page, "1").await;
    met(&a, &b).await;

    b.edit(&one, "edited on B").await;
    b.move_page(&page, third.as_str()).await;
    b.set(&one, "kind", "from B").await;
    a.move_page(&page, PERSONAL).await;
    a.pull(&b).await;

    settle(&a, &b).await;
    assert_shown(&a, &b, &page, &["edited on B kind=from B"]).await;
}

/// What B did after a first carry is later than what it carried.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_change_of_what_was_carried_before_is_kept_7775() {
    let (a, b, page, [one]) = plan().await;
    a.move_page(&page, PERSONAL).await;
    let added = b.block(&page, "added").await;
    b.task(&one, "TODO").await;
    b.pull(&a).await;
    a.pull(&b).await;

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
    b.pull(&a).await;
    b.edit(&one, "B's first").await;
    b.set(&one, "kind", "B's first").await;
    b.drag(&two, &page, 0).await;
    a.move_page(&page, WORK).await;
    b.pull(&a).await;
    b.edit(&one, "B's second").await;
    b.set(&one, "kind", "B's second").await;
    b.drag(&two, &page, 2).await;

    settle(&a, &b).await;
    for device in [&a, &b] {
        let shown = device.outline(&page).await;
        assert_eq!(
            shown,
            ["B's second kind=B's second", "3", "2"],
            "{}",
            device.id
        );
    }
    assert_same_notes(&a, &b).await;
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
    a.pull(&b).await;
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
    settle(&a, &b).await;

    a.edit(&one, "later on A").await;
    a.set(&one, "kind", "later on A").await;
    a.move_page(&page, WORK).await;
    settle(&a, &b).await;
    a.move_page(&page, PERSONAL).await;

    ends_as(&a, &b, &page, &["later on A kind=later on A"]).await;
}

/// A dragged a block onto the page B moved, without what B had put under it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_is_under_a_block_dragged_onto_the_page_moved_here_goes_along_7775() {
    let (a, b, page, [one]) = plan().await;
    let other = a.page("Other", WORK).await;
    let dragged = a.block(&other, "dragged").await;
    met(&a, &b).await;

    a.drag(&dragged, &one, 0).await;
    a.move_page(&page, PERSONAL).await;
    a.move_page(&page, WORK).await;
    let under = b.block(&dragged, "B's").await;
    b.edit(&dragged, "edited on B").await;
    b.move_page(&page, PERSONAL).await;

    a.pull(&b).await;
    settle(&a, &b).await;
    for device in [&a, &b] {
        assert_eq!(
            device.space_of(&under).as_deref(),
            Some(PERSONAL),
            "{}",
            device.id
        );
    }
    assert_shown(&a, &b, &page, &["1", "  edited on B", "    B's"]).await;
}

/// Both moved the page, and the third space's doc is one the losing device
/// never wrote in.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_drop_in_a_doc_this_device_never_wrote_in_carries_nothing_7775() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let third = a.space("Third").await;
    let page = a.page("Plan", WORK).await;
    a.block(&page, "1").await;
    met(&a, &b).await;

    a.move_page(&page, third.as_str()).await;
    b.move_page(&page, PERSONAL).await;
    b.pull(&a).await;
    a.pull(&b).await;

    settle(&a, &b).await;
    assert_shown(&a, &b, &page, &["1"]).await;
}

/// B dragged a block to another page and then deleted the one it was under.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_dragged_off_one_deleted_after_is_not_in_the_trash_7775() {
    let (a, b, page, [one, two]) = plan().await;
    let under = a.block(&two, "under 2").await;
    let other = a.page("Other", WORK).await;
    let target = a.block(&other, "target").await;
    met(&a, &b).await;

    a.move_page(&page, PERSONAL).await;
    b.drag(&under, &target, 0).await;
    b.drag(&one, &target, 1).await;
    b.trash(&one).await;
    b.trash(&two).await;

    settle(&a, &b).await;
    for device in [&a, &b] {
        let shown = device.outline(&other).await;
        assert_eq!(shown, ["target", "  under 2"], "{}", device.id);
        let trashed = device.trash_times().await;
        let mut trashed: Vec<&str> = trashed.keys().map(String::as_str).collect();
        trashed.sort_unstable();
        assert_eq!(trashed, ["1", "2"], "{}", device.id);
    }
    assert_same_notes(&a, &b).await;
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

/// B tagged a block, heard of the page's moves, and took the tag off.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_tag_taken_off_after_the_move_arrived_stays_off_7775() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let page = a.page("Plan", PERSONAL).await;
    let one = a.block(&page, "1").await;
    let tag = a.tag_block("errand", PERSONAL).await;
    met(&a, &b).await;

    b.add_tag(&one, &tag).await;
    a.move_page(&page, WORK).await;
    a.move_page(&page, PERSONAL).await;
    b.pull(&a).await;
    b.untag(&one, &tag).await;

    settle(&a, &b).await;
    assert_shown(&a, &b, &page, &["1"]).await;
}

/// B added a block under `1`, which A's move takes along, and one on the page.
/// Returns them after B heard of the move; `trashed`, in the Trash.
async fn added_and_moved(trashed: bool) -> (Device, Device, BlockId, [BlockId; 1], [BlockId; 2]) {
    let (a, b, page, [one]) = plan().await;
    let under = b.block(&one, "under").await;
    let beside = b.block(&page, "beside").await;
    if trashed {
        b.trash(&beside).await;
        b.trash(&under).await;
    }
    a.move_page(&page, PERSONAL).await;
    b.pull(&a).await;
    (a, b, page, [one], [under, beside])
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn blocks_deleted_together_after_the_move_arrived_stay_deleted_7775() {
    let (a, b, page, _, added) = added_and_moved(false).await;
    crate::commands::delete_blocks_by_ids_inner(&b.pool, b.id, &b.mat, added.to_vec())
        .await
        .unwrap();
    b.mat.flush_background().await.unwrap();
    ends_as(&a, &b, &page, &["1"]).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_restored_after_the_move_arrived_stays_restored_7775() {
    let (a, b, page, _, [under, beside]) = added_and_moved(true).await;
    for (block, text) in [(under, "under"), (beside, "beside")] {
        let at = b.trash_times().await[text];
        b.restore(&block, at).await;
    }
    ends_as(&a, &b, &page, &["1", "  under", "beside"]).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn blocks_restored_together_after_the_move_arrived_stay_restored_7775() {
    let (a, b, page, _, added) = added_and_moved(true).await;
    crate::commands::restore_blocks_by_ids_inner(&b.pool, b.id, &b.mat, added.to_vec())
        .await
        .unwrap();
    b.mat.flush_background().await.unwrap();
    ends_as(&a, &b, &page, &["1", "  under", "beside"]).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_deleted_for_good_after_the_move_arrived_stays_gone_7775() {
    let (a, b, page, _, [under, beside]) = added_and_moved(true).await;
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
async fn a_drag_undone_after_the_move_arrived_stays_undone_7775() {
    let (a, b, page, _) = plan::<1>().await;
    let one = b.block(&page, "one").await;
    let two = b.block(&page, "two").await;
    b.drag(&two, &one, 0).await;
    a.move_page(&page, PERSONAL).await;
    b.pull(&a).await;
    b.undo_last("move_block").await;
    ends_as(&a, &b, &page, &["1", "one", "two"]).await;
}

/// B dragged a block onto the page A deleted for good: both are in the Trash.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_dragged_onto_a_page_purged_for_good_stays_in_the_trash_7901() {
    let (a, b, page, [_]) = plan().await;
    let other = a.page("Other", WORK).await;
    let dragged = a.block(&other, "dragged").await;
    met(&a, &b).await;

    b.drag(&dragged, &page, 0).await;
    a.purge(&page).await;

    settle(&a, &b).await;
    for device in [&a, &b] {
        assert_eq!(device.outline(&other).await, [""; 0], "{}", device.id);
        let trash: Vec<String> = device.trash_times().await.into_keys().collect();
        assert_eq!(trash, ["1", "Plan", "dragged"], "{}", device.id);
    }
    assert_same_notes(&a, &b).await;
}

/// B dragged a block onto the page and deleted the page, or the block it is
/// under there, for good, while A moved the page. The move is a write B had not
/// seen on the page, and none on the block.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_its_own_device_purged_on_a_moved_page_goes_with_what_was_purged_7775() {
    for whole_page in [true, false] {
        let (a, b, page, [one, _]) = plan().await;
        let other = a.page("Other", WORK).await;
        let dragged = a.block(&other, "dragged").await;
        met(&a, &b).await;

        let (under, purged) = if whole_page {
            (&page, &page)
        } else {
            (&one, &one)
        };
        b.drag(&dragged, under, 0).await;
        b.purge(purged).await;
        a.move_page(&page, PERSONAL).await;

        settle(&a, &b).await;
        for device in [&a, &b] {
            let ctx = format!("{}, the whole page: {whole_page}", device.id);
            assert_eq!(device.outline(&other).await, [""; 0], "{ctx}");
            let trash: Vec<String> = device.trash_times().await.into_keys().collect();
            let kept: &[&str] = if whole_page {
                &["1", "2", "Plan", "dragged"]
            } else {
                &[]
            };
            assert_eq!(trash, kept, "{ctx}");
        }
        assert_same_notes(&a, &b).await;
    }
}

/// B moved the page while A dragged a block off it. What B wrote
/// on that copy, and put under it, stays when B moves the page on.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_page_moved_after_the_move_arrived_leaves_the_block_dragged_off_it_whole_7775() {
    let (a, b, page, [_, two]) = plan().await;
    let other = a.page("Other", WORK).await;
    let kid = a.block(&two, "kid").await;
    met(&a, &b).await;

    a.drag(&two, &other, 0).await;
    b.move_page(&page, PERSONAL).await;
    a.pull(&b).await;
    b.edit(&two, "edited on B").await;
    b.block(&two, "added on B").await;
    b.block(&kid, "added under it").await;
    b.pull(&a).await;
    b.move_page(&page, WORK).await;

    settle(&a, &b).await;
    for device in [&a, &b] {
        assert_eq!(device.outline(&page).await, ["1"], "{}", device.id);
        let dragged = ["edited on B", "  kid", "    added under it", "  added on B"];
        assert_eq!(device.outline(&other).await, dragged, "{}", device.id);
    }
    assert_same_notes(&a, &b).await;
}

// The Trash.

/// Both deleted the block, and the Trash of B has it under A's time. Emptied
/// there, it is gone on both.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_both_devices_deleted_goes_when_the_trash_is_emptied_7775() {
    let (a, b, page, [one, _]) = plan().await;
    b.trash(&one).await;
    a.trash(&one).await;
    b.pull(&a).await;

    let emptied = crate::commands::purge_all_deleted_inner(&b.pool, b.id, &b.mat).await;
    assert_eq!(emptied.unwrap().affected_count, 1);
    b.mat.flush_background().await.unwrap();

    settle(&a, &b).await;
    for device in [&a, &b] {
        assert_eq!(device.row(&one).await, None, "{}", device.id);
        assert_eq!(device.space_of(&one), None, "{}", device.id);
        assert_eq!(device.outline(&page).await, ["2"], "{}", device.id);
    }
    assert_same_notes(&a, &b).await;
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
    settle(&a, &b).await;
    assert_eq!(a.outline(&page).await, ["1", "2"]);
    assert_same_notes(&a, &b).await;
}

/// B adds a block, A deletes it, and B undoes the add: the block keeps the time
/// it went to the Trash on both.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_undone_add_of_a_block_in_the_trash_keeps_its_trash_time_7775() {
    let (a, b, page, [_]) = plan().await;
    let new = b.block(&page, "added on B").await;
    settle(&a, &b).await;
    let at = a.delete(&new).await;
    settle(&a, &b).await;

    b.undo_last("create_block").await;
    settle(&a, &b).await;
    for device in [&a, &b] {
        let times = device.trash_times().await;
        assert_eq!(times.get("added on B"), Some(&at), "{}", device.id);
    }
    assert_same_notes(&a, &b).await;
}

/// A's delete was restored on B, who deleted the block again. A restores it and
/// reverts its own delete and restore in one go: the block is there as before
/// both.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_delete_and_a_restore_are_reverted_together_after_another_delete_7775() {
    let (a, b, page, [one, _]) = plan().await;
    let at = a.delete(&one).await;
    settle(&a, &b).await;
    b.restore(&one, at).await;
    let again = b.delete(&one).await;
    settle(&a, &b).await;
    a.restore(&one, again).await;

    let own: Vec<(String, i64)> = sqlx::query_as(
        "SELECT device_id, seq FROM op_log WHERE block_id = ? AND device_id = ? \
         AND op_type IN ('delete_block', 'restore_block')",
    )
    .bind(one.as_str())
    .bind(a.id)
    .fetch_all(&a.pool)
    .await
    .unwrap();
    assert_eq!(own.len(), 2);
    let own = own
        .into_iter()
        .map(|(device_id, seq)| agaric_store::op::OpRef { device_id, seq })
        .collect();
    crate::commands::revert_ops_inner(&a.pool, a.id, &a.mat, own)
        .await
        .unwrap();

    settle(&a, &b).await;
    for device in [&a, &b] {
        assert_eq!(device.outline(&page).await, ["1", "2"], "{}", device.id);
    }
    assert_same_notes(&a, &b).await;
}

// Several moves of one page, and a third device.

async fn settle_all(devices: &[&Device; 3]) {
    for _ in 0..4 {
        for by in devices {
            for from in devices.iter().filter(|from| from.id != by.id) {
                by.pull(from).await;
            }
        }
    }
}

/// Both devices moved the page to one space, and B took a tag, an alias and a
/// file off it there and moved it back.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_was_removed_between_two_moves_is_gone_7775() {
    let (a, b, page, [one]) = plan().await;
    let dir = tempfile::TempDir::new().unwrap();
    let file = b.attach(dir.path(), &one, "gone.png").await;
    b.set_aliases(&page, &["gone"]).await;
    b.set(&one, "kind", "gone").await;
    met(&a, &b).await;

    a.move_page(&page, PERSONAL).await;
    b.move_page(&page, PERSONAL).await;
    b.set_aliases(&page, &[]).await;
    b.detach(file).await;
    b.unset(&one, "kind").await;
    b.move_page(&page, WORK).await;

    settle(&a, &b).await;
    for device in [&a, &b] {
        let id = device.id;
        assert_eq!(device.outline(&page).await, ["1"], "{id}");
        assert_eq!(device.attachments(&one).await, [""; 0], "{id}");
        assert_eq!(device.aliases(&page).await, [""; 0], "{id}");
    }
    assert_same_notes(&a, &b).await;
}

/// B edited a block of a page, moved the page, edited the block again and
/// moved the page back. A moved the page too, last, and had written more.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_later_text_of_a_page_moved_away_and_back_is_kept_7775() {
    let (a, b, page, [one, two]) = plan().await;
    for text in ["2", "2 more", "2"] {
        a.edit(&two, text).await;
    }

    b.edit(&one, "first").await;
    b.move_page(&page, PERSONAL).await;
    b.edit(&one, "then").await;
    b.move_page(&page, WORK).await;
    a.move_page(&page, PERSONAL).await;

    ends_as(&a, &b, &page, &["then", "2"]).await;
}

/// B moved the page to a third space and only then heard of the task state A
/// had set. A's own moves put the page elsewhere and back.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_task_state_outlives_moves_through_three_spaces_7775() {
    let (a, b, page, [one]) = plan().await;
    let third = a.space("Third").await;
    met(&a, &b).await;

    a.task(&one, "TODO").await;
    b.move_page(&page, third.as_str()).await;
    b.pull(&a).await;
    a.move_page(&page, PERSONAL).await;
    a.move_page(&page, WORK).await;
    b.move_page(&page, PERSONAL).await;

    settle(&a, &b).await;
    for device in [&a, &b] {
        assert_eq!(device.outline(&page).await, ["1 TODO"], "{}", device.id);
    }
    assert_same_notes(&a, &b).await;
}

/// Each device dragged a block of one page under a block of the other, and B
/// moved the page. Both drags would put the two under each other, so one does
/// not count.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn two_blocks_dragged_under_each_other_beside_a_move_are_kept_7775() {
    let (a, b, page, [one]) = plan().await;
    let other = a.page("Other", WORK).await;
    let two = a.block(&other, "2").await;
    let under = a.block(&one, "under 1").await;
    met(&a, &b).await;

    a.drag(&two, &under, 0).await;
    b.edit(&two, "2 by B").await;
    b.drag(&one, &two, 0).await;
    b.move_page(&page, PERSONAL).await;

    settle(&a, &b).await;
    for device in [&a, &b] {
        let shown = ["1", "  under 1", "    2 by B"];
        assert_eq!(device.outline(&page).await, shown, "{}", device.id);
    }
    assert_same_notes(&a, &b).await;
}

/// Both devices moved the page to one space, B changed a block of it and A
/// changed that again: what A made of it stays, whichever moved first.
async fn what_a_made_of_it_stays(what: &str) {
    let mut wrong = Vec::new();
    for a_first in [true, false] {
        let (a, b, page, [one, two]) = plan().await;
        let tag = a.tag_block("Tag", PERSONAL).await;
        met(&a, &b).await;
        let movers = if a_first { [&a, &b] } else { [&b, &a] };
        for device in movers {
            device.move_page(&page, PERSONAL).await;
        }
        match what {
            "task" => b.task(&one, "TODO").await,
            "text" => b.edit(&one, "from B").await,
            "tag" => b.add_tag(&one, &tag).await,
            "place" => b.drag(&one, &two, 0).await,
            "trash" => b.trash(&one).await,
            "restore" => {
                b.trash(&one).await;
                b.restore(&one, b.trash_times().await["1"]).await;
            }
            _ => b.set(&one, "kind", "from B").await,
        }
        a.pull(&b).await;
        match what {
            "task" => a.task(&one, "DONE").await,
            "text" => a.edit(&one, "from A").await,
            "tag" => a.untag(&one, &tag).await,
            "place" => a.drag(&one, &page, 1).await,
            "trash" => {
                a.restore(&one, a.trash_times().await["1"]).await;
            }
            "restore" => a.trash(&one).await,
            _ => a.unset(&one, "kind").await,
        }
        let shown = a.outline(&page).await;
        settle(&a, &b).await;
        for device in [&a, &b] {
            let now = device.outline(&page).await;
            if now != shown {
                wrong.push(format!(
                    "{what} {a_first} {}: {now:?}, not {shown:?}",
                    device.id
                ));
            }
        }
    }
    assert_eq!(wrong, [""; 0]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_a_made_of_a_state_b_wrote_after_both_moved_stays_7775() {
    what_a_made_of_it_stays("task").await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_a_made_of_a_text_b_wrote_after_both_moved_stays_7775() {
    what_a_made_of_it_stays("text").await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_a_made_of_a_tag_b_wrote_after_both_moved_stays_7775() {
    what_a_made_of_it_stays("tag").await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_a_made_of_a_place_b_wrote_after_both_moved_stays_7775() {
    what_a_made_of_it_stays("place").await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_a_made_of_a_trashing_b_wrote_after_both_moved_stays_7775() {
    what_a_made_of_it_stays("trash").await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_a_made_of_a_restore_b_wrote_after_both_moved_stays_7775() {
    what_a_made_of_it_stays("restore").await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_a_made_of_a_property_b_wrote_after_both_moved_stays_7775() {
    what_a_made_of_it_stays("unset").await;
}

/// A and B both moved the page to one space and A moved it back, where C took a
/// value off. B hears of that after its own, older move.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_a_third_device_removed_after_two_devices_moved_stays_removed_7775() {
    let (a, b, page, [one]) = plan().await;
    let c = Device::new("device-C").await;
    a.set(&one, "kind", "as synced").await;
    met(&a, &b).await;
    met(&a, &c).await;
    b.pull(&c).await;

    b.move_page(&page, PERSONAL).await;
    a.move_page(&page, PERSONAL).await;
    a.move_page(&page, WORK).await;
    c.pull(&a).await;
    c.unset(&one, "kind").await;
    b.pull(&c).await;

    for _ in 0..3 {
        for (device, other) in [(&a, &b), (&c, &a), (&b, &c)] {
            device.pull(other).await;
        }
    }
    for device in [&a, &b, &c] {
        assert_eq!(device.outline(&page).await, ["1"], "{}", device.id);
    }
}

/// A moved a page while B and C each typed a letter in one block of it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn two_letters_typed_on_a_page_a_third_device_moved_do_not_double_the_text_7775() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let c = Device::new("device-C").await;
    let devices = [&a, &b, &c];
    let page = a.page("Plan", PERSONAL).await;
    let one = a.block(&page, "a long line of text").await;
    settle_all(&devices).await;

    a.move_page(&page, WORK).await;
    b.edit(&one, "a long line of textB").await;
    c.edit(&one, "a long line of textC").await;

    settle_all(&devices).await;
    let shown = a.outline(&page).await;
    for device in devices {
        assert_eq!(device.outline(&page).await, shown, "{}", device.id);
    }
    let [text] = shown.as_slice() else {
        panic!("one block, got {shown:?}");
    };
    assert_eq!(text.matches("a long line of text").count(), 1, "{text}");
    for letter in ['B', 'C'] {
        assert!(text.matches(letter).count() <= 1, "{letter} twice: {text}");
    }
}

/// B put a block of a page A moved under one of another page, and C that page
/// inside the block: a ring, of which one drag is given up. No text goes.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_ring_of_drags_by_three_devices_takes_no_page_away_7775() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let c = Device::new("device-C").await;
    let devices = [&a, &b, &c];
    let zero = a.page("Zero", PERSONAL).await;
    let one = a.page("One", PERSONAL).await;
    let in_zero = a.block(&zero, "in zero").await;
    let in_one = a.block(&one, "in one").await;
    settle_all(&devices).await;

    a.move_page(&one, WORK).await;
    b.edit(&in_zero, "edited").await;
    b.drag(&in_one, &in_zero, 0).await;
    c.drag(&zero, &in_one, 0).await;
    b.pull(&a).await;
    a.pull(&b).await;

    settle_all(&devices).await;
    for device in devices {
        for (block, text) in [(&zero, "Zero"), (&in_zero, "edited"), (&in_one, "in one")] {
            let shown: Option<String> = sqlx::query_scalar(
                "SELECT content FROM blocks WHERE id = ? AND deleted_at IS NULL",
            )
            .bind(block.as_str())
            .fetch_optional(&device.pool)
            .await
            .unwrap();
            assert_eq!(shown.as_deref(), Some(text), "{}", device.id);
        }
    }
}
