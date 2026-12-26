//! A page moved between spaces on two devices that have not met since.
//!
//! Each device runs the real commands against its own vault, and a pull is
//! what a completed sync session does: every space's doc is imported, then the
//! session's end settles which doc holds each block.

use sqlx::SqlitePool;
use tempfile::TempDir;

use super::bootstrap::{SPACE_PERSONAL_ULID, SPACE_WORK_ULID};
use super::tests::shared_rows;
use crate::materializer::Materializer;
use agaric_core::ulid::BlockId;
use agaric_store::space::SpaceId;

pub(super) struct Device {
    pub(super) pool: SqlitePool,
    pub(super) mat: Materializer,
    pub(super) id: &'static str,
    _dir: TempDir,
}

impl Device {
    pub(super) async fn new(id: &'static str) -> Self {
        let dir = TempDir::new().unwrap();
        let pool = crate::db::init_pool(&dir.path().join("test.db"))
            .await
            .unwrap();
        let mat = Materializer::new(pool.clone());
        super::bootstrap::bootstrap_spaces(&pool, id, &mat)
            .await
            .unwrap();
        Self {
            pool,
            mat,
            id,
            _dir: dir,
        }
    }

    /// A device over a copy of the vault saved at `db`, its documents not yet loaded.
    pub(super) async fn on_a_copy_of(id: &'static str, db: &std::path::Path) -> Self {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("test.db");
        std::fs::copy(db, &path).unwrap();
        let pool = crate::db::init_pool(&path).await.unwrap();
        let mat = Materializer::new(pool.clone());
        Self {
            pool,
            mat,
            id,
            _dir: dir,
        }
    }

    fn registry(&self) -> &agaric_engine::loro::registry::LoroEngineRegistry {
        &self.mat.loro_state().registry
    }

    pub(super) async fn space(&self, name: &str) -> BlockId {
        let space = crate::commands::create_space_inner(
            &self.pool,
            self.id,
            &self.mat,
            name.to_owned(),
            None,
        )
        .await
        .unwrap();
        self.mat.flush_background().await.unwrap();
        space
    }

    pub(super) async fn page(&self, title: &str, space: &str) -> BlockId {
        let page = crate::commands::create_page_in_space_inner(
            &self.pool,
            self.id,
            &self.mat,
            None,
            title.to_owned(),
            space.to_owned(),
        )
        .await
        .unwrap();
        self.mat.flush_background().await.unwrap();
        page
    }

    pub(super) async fn block(&self, parent: &BlockId, content: &str) -> BlockId {
        let block = crate::commands::create_block_inner(
            &self.pool,
            self.id,
            &self.mat,
            "content".into(),
            content.to_owned(),
            Some(parent.clone()),
            None,
        )
        .await
        .unwrap();
        self.mat.flush_background().await.unwrap();
        block.id
    }

    pub(super) async fn edit(&self, block: &BlockId, content: &str) {
        crate::commands::edit_block_inner(
            &self.pool,
            self.id,
            &self.mat,
            block.clone(),
            content.to_owned(),
        )
        .await
        .unwrap();
        self.mat.flush_background().await.unwrap();
    }

    pub(super) async fn move_page(&self, page: &BlockId, space: &str) {
        // A move's time is a clock reading: two moves in one test are never
        // in the same millisecond.
        crate::db::distinct_now_ms();
        crate::commands::move_blocks_to_space_inner(
            &self.pool,
            self.id,
            &self.mat,
            vec![page.clone()],
            space.to_owned(),
            &[],
        )
        .await
        .unwrap();
        self.mat.flush_background().await.unwrap();
    }

    /// Import `space`'s doc from `from`, with the fan-out a session runs.
    pub(super) async fn import(&self, from: &Device, space: &str) {
        self.import_past(from, space, None).await;
    }

    /// [`Device::import`] of what this device lacks alone, as a session asks for.
    pub(super) async fn import_news(&self, from: &Device, space: &str) {
        let has = self.registry().loro_vv(&SpaceId::from_trusted(space));
        self.import_past(from, space, has.as_deref()).await;
    }

    async fn import_past(&self, from: &Device, space: &str, has: Option<&[u8]>) {
        use agaric_sync::sync_protocol::loro_sync::{
            ApplyOutcome, apply_remote, prepare_outgoing_for_pool,
        };
        let msg = prepare_outgoing_for_pool(
            &from.pool,
            from.registry(),
            &SpaceId::from_trusted(space),
            from.id,
            has,
        )
        .await
        .unwrap()
        .expect("#1257 freshness gate must not refuse a consistent engine");
        let outcome = apply_remote(&self.pool, self.registry(), self.id, msg)
            .await
            .unwrap();
        let ApplyOutcome::Imported { changed_blocks, .. } = outcome else {
            panic!("the doc imports, got {outcome:?}");
        };
        self.mat
            .enqueue_inbound_sync_rebuilds(&changed_blocks, &[])
            .await
            .unwrap();
        // A write that follows finds the page of each block it brought.
        self.mat.flush_inbound_rebuilds().await.unwrap();
    }

    /// What ends a completed pull session.
    pub(super) async fn end_session(&self) {
        let swept = agaric_sync::sync_protocol::loro_sync::sweep_deferred_purges_if_last(
            &self.pool,
            self.registry(),
            self.id,
            None,
        )
        .await
        .unwrap();
        self.mat
            .enqueue_inbound_sync_rebuilds(&swept.changed, &swept.purged)
            .await
            .unwrap();
        self.mat.flush_inbound_rebuilds().await.unwrap();
    }

    /// Store `from`'s op log as audit rows, as a session does beside the doc.
    async fn receive_op_log(&self, from: &Device) {
        use agaric_sync::sync_protocol::{
            collect_ops_for_peer, get_local_heads, insert_replicated_op,
        };
        let heads = get_local_heads(&self.pool).await.unwrap();
        for op in collect_ops_for_peer(&from.pool, &heads).await.unwrap() {
            insert_replicated_op(&self.pool, &op).await.unwrap();
        }
    }

    /// A completed pull of `spaces` from `from`, in the order given.
    pub(super) async fn pull(&self, from: &Device, spaces: &[&str]) {
        for space in spaces {
            self.import(from, space).await;
        }
        self.receive_op_log(from).await;
        self.end_session().await;
    }

    /// Write `block`'s move time in `space`'s doc; `None` leaves it without
    /// one, as a build that stamps no time does.
    pub(super) fn set_moved_at(&self, space: &str, block: &BlockId, at: Option<i64>) {
        self.registry()
            .with_engine(&SpaceId::from_trusted(space), self.id, |e| match at {
                Some(at) => e.stamp_moved_at(block.as_str(), at).unwrap(),
                None => e.clear_moved_at(block.as_str()),
            })
            .unwrap();
    }

    /// Every row, view and doc of this device agrees, as *App health* checks.
    /// Not the file counts: no file is sent here, and no cleanup runs.
    pub(super) async fn assert_no_divergences(&self) {
        let mut report = crate::commands::reconciliation::settled_reconciliation_report(
            &self.pool,
            &self.mat,
            None,
            chrono::Local::now().date_naive(),
        )
        .await
        .unwrap();
        report
            .artefacts
            .retain(|found| found.artefact != "attachment_blobs.refcount");
        assert!(
            report.artefacts.is_empty(),
            "{}: the integrity check after the sync: {:#?} {:#?}",
            self.id,
            report.artefacts,
            report.samples
        );
    }

    /// The blocks the integrity check reports as held more than once.
    pub(super) async fn reported_copies(&self) -> Vec<String> {
        let today = chrono::NaiveDate::from_ymd_opt(2026, 1, 15).unwrap();
        let report = crate::commands::reconciliation::compute_reconciliation_report_inner(
            &self.pool,
            self.mat.loro_state(),
            None,
            today,
        )
        .await
        .unwrap();
        let mut keys: Vec<String> = report
            .artefacts
            .into_iter()
            .filter(|a| a.artefact == "engine.blocks.copies")
            .flat_map(|a| a.sample_keys)
            .collect();
        keys.sort_unstable();
        keys
    }

    /// How many live nodes of `space`'s doc carry `block`.
    pub(super) fn nodes(&self, space: &str, block: &BlockId) -> usize {
        self.registry()
            .with_engine(&SpaceId::from_trusted(space), self.id, |e| {
                e.live_blocks_preorder()
                    .iter()
                    .filter(|b| *b == block)
                    .count()
            })
            .unwrap()
    }

    /// The spaces whose doc holds `block`, sorted.
    pub(super) fn holders(&self, block: &BlockId) -> Vec<String> {
        let mut spaces: Vec<String> = self
            .registry()
            .spaces_containing(block.as_str())
            .into_iter()
            .map(|s| s.as_str().to_owned())
            .collect();
        spaces.sort_unstable();
        spaces
    }

    /// `block`'s row: its text and the space it is filed in.
    pub(super) async fn row(&self, block: &BlockId) -> Option<(String, Option<String>)> {
        sqlx::query_as("SELECT content, space_id FROM blocks WHERE id = ?")
            .bind(block.as_str())
            .fetch_optional(&self.pool)
            .await
            .unwrap()
    }

    /// Each live block of `space`'s doc, by id.
    pub(super) fn engine_view(&self, space: &str) -> Vec<String> {
        let mut guard = self
            .registry()
            .for_space(&SpaceId::from_trusted(space), self.id)
            .unwrap();
        let engine = guard.engine_mut();
        let mut live = engine.live_block_ids().unwrap();
        live.sort_unstable();
        live.iter()
            .map(|id| format!("{:?}", engine.read_block(id).unwrap()))
            .collect()
    }
}

/// Two devices that have met once: A's `spaces` are on B.
pub(super) async fn met(a: &Device, b: &Device, spaces: &[&str]) {
    b.pull(a, spaces).await;
    a.pull(b, spaces).await;
}

/// Both devices pull from each other until a pull changes nothing more: what
/// a few sync sessions leave. The integrity check then finds nothing on either.
pub(super) async fn settle(a: &Device, b: &Device, spaces: &[&str]) {
    for _ in 0..3 {
        b.pull(a, spaces).await;
        a.pull(b, spaces).await;
    }
    a.assert_no_divergences().await;
    b.assert_no_divergences().await;
}

pub(super) async fn assert_same_notes(a: &Device, b: &Device, spaces: &[&str]) {
    assert_eq!(
        shared_rows(&b.pool).await,
        shared_rows(&a.pool).await,
        "B's rows equal A's"
    );
    for space in spaces {
        assert_eq!(
            b.engine_view(space),
            a.engine_view(space),
            "B's doc of {space} equals A's"
        );
    }
}

const BOTH: [&str; 2] = [SPACE_PERSONAL_ULID, SPACE_WORK_ULID];

/// What one device wrote under a block counts for the page another device
/// moved that block to, though the move is the older of the two.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_page_is_last_edited_when_a_block_a_sync_brought_to_it_was() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let from = a.page("From", SPACE_WORK_ULID).await;
    let to = a.page("To", SPACE_WORK_ULID).await;
    let block = a.block(&from, "first").await;
    met(&a, &b, &BOTH).await;

    a.move_under(&block, &to).await;
    let written = b.block(&block, "written under it").await;
    b.pull(&a, &BOTH).await;

    let written_at: i64 = sqlx::query_scalar("SELECT created_at FROM op_log WHERE block_id = ?")
        .bind(written.as_str())
        .fetch_one(&b.pool)
        .await
        .unwrap();
    let last_edited: i64 =
        sqlx::query_scalar("SELECT last_edited_ms FROM pages_cache WHERE page_id = ?")
            .bind(to.as_str())
            .fetch_one(&b.pool)
            .await
            .unwrap();
    assert_eq!(last_edited, written_at);
}

/// A block added under one the other device deleted goes to the Trash with it,
/// and leaves the search index.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_the_other_devices_delete_takes_is_not_in_the_search_index() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let page = a.page("Plan", SPACE_WORK_ULID).await;
    let block = a.block(&page, "first").await;
    met(&a, &b, &BOTH).await;

    b.trash(&block).await;
    a.block(&block, "added under it").await;
    a.pull(&b, &BOTH).await;

    a.assert_no_divergences().await;
}

/// A block that inherits a tag inherits none once the other device's delete puts
/// it in the Trash with the block that has the tag.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_the_other_devices_delete_takes_inherits_no_tag() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let tag = a.tag_block("errand", SPACE_WORK_ULID).await;
    let page = a.page("Plan", SPACE_WORK_ULID).await;
    let block = a.block(&page, "first").await;
    a.block(&block, "under it").await;
    a.add_tag(&block, &tag).await;
    met(&a, &b, &BOTH).await;

    b.trash(&block).await;
    a.pull(&b, &BOTH).await;

    a.assert_no_divergences().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_page_moved_to_the_same_space_on_both_devices_is_one_copy_7586() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let page = a.page("Plan", SPACE_PERSONAL_ULID).await;
    let child = a.block(&page, "first").await;
    met(&a, &b, &BOTH).await;

    a.move_page(&page, SPACE_WORK_ULID).await;
    b.move_page(&page, SPACE_WORK_ULID).await;
    settle(&a, &b, &BOTH).await;

    for dev in [&a, &b] {
        for block in [&page, &child] {
            assert_eq!(
                dev.nodes(SPACE_WORK_ULID, block),
                1,
                "{}: one copy of {block} in the space both moved the page to",
                dev.id
            );
        }
    }
    assert_same_notes(&a, &b, &BOTH).await;

    // The one copy is the same node on both: an edit on either reaches the other.
    a.edit(&child, "edited on A").await;
    settle(&a, &b, &BOTH).await;
    assert_eq!(
        b.row(&child).await,
        Some(("edited on A".to_owned(), Some(SPACE_WORK_ULID.to_owned()))),
        "B shows A's edit of the merged block"
    );
    a.mat.shutdown();
    b.mat.shutdown();
}

/// The same page moved to two different spaces ends in the space of the later
/// move on both devices, whichever device made it.
async fn moved_to_two_spaces(later_on_a: bool) {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let third = a.space("Third").await;
    let spaces = [SPACE_PERSONAL_ULID, SPACE_WORK_ULID, third.as_str()];
    let page = a.page("Plan", SPACE_PERSONAL_ULID).await;
    let child = a.block(&page, "first").await;
    met(&a, &b, &spaces).await;

    let (first, later) = if later_on_a { (&b, &a) } else { (&a, &b) };
    let (lost, won) = if later_on_a {
        (third.as_str(), SPACE_WORK_ULID)
    } else {
        (SPACE_WORK_ULID, third.as_str())
    };
    first.move_page(&page, lost).await;
    later.move_page(&page, won).await;
    settle(&a, &b, &spaces).await;

    for dev in [&a, &b] {
        for block in [&page, &child] {
            assert_eq!(
                dev.holders(block),
                vec![won.to_owned()],
                "{}: {block} is in the doc of the later move alone",
                dev.id
            );
            assert_eq!(
                dev.row(block).await.and_then(|(_, space)| space).as_deref(),
                Some(won),
                "{}: {block}'s row is filed in the space of the later move",
                dev.id
            );
        }
    }
    assert_same_notes(&a, &b, &spaces).await;
    a.mat.shutdown();
    b.mat.shutdown();
}

/// A block dragged out of the page after its move came with that move all
/// the same: it stays in the doc the page ends in, under the page it was
/// dragged to.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_dragged_out_of_a_moved_page_stays_in_the_doc_its_page_ends_in_7586() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let third = a.space("Third").await;
    let spaces = [SPACE_PERSONAL_ULID, SPACE_WORK_ULID, third.as_str()];
    let page = a.page("Plan", SPACE_PERSONAL_ULID).await;
    let child = a.block(&page, "first").await;
    // The later move goes to the space with the higher id, so the rule for
    // copies without a time would keep the other one.
    let other = a.page("Other", third.as_str()).await;
    met(&a, &b, &spaces).await;

    b.move_page(&page, SPACE_WORK_ULID).await;
    a.move_page(&page, third.as_str()).await;
    crate::commands::move_block_inner(&a.pool, a.id, &a.mat, child.clone(), Some(other.clone()), 0)
        .await
        .unwrap();
    a.mat.flush_background().await.unwrap();
    settle(&a, &b, &spaces).await;

    for dev in [&a, &b] {
        for block in [&page, &child] {
            assert_eq!(
                dev.holders(block),
                vec![third.to_string()],
                "{}: {block} is in the doc of the later move alone",
                dev.id
            );
        }
        assert_eq!(
            dev.row(&child).await,
            Some(("first".to_owned(), Some(third.to_string()))),
            "{}: the dragged block's row",
            dev.id
        );
    }
    assert_same_notes(&a, &b, &spaces).await;
    a.mat.shutdown();
    b.mat.shutdown();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_page_moved_to_two_spaces_ends_in_the_later_one_when_a_moved_last_7586() {
    moved_to_two_spaces(true).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_page_moved_to_two_spaces_ends_in_the_later_one_when_b_moved_last_7586() {
    moved_to_two_spaces(false).await;
}

/// A copy's time is one a device's clock read, and clocks disagree. The move
/// a device makes after it has seen another still wins: here A's clock ran an
/// hour ahead when it moved the page, B moved it on, and A's pull ended with
/// the new space's doc and without the old one's.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_move_made_after_another_wins_whatever_the_clocks_read_7586() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let third = a.space("Third").await;
    let spaces = [SPACE_PERSONAL_ULID, SPACE_WORK_ULID, third.as_str()];
    let page = a.page("Plan", SPACE_PERSONAL_ULID).await;
    let child = a.block(&page, "first").await;
    a.move_page(&page, SPACE_WORK_ULID).await;
    let ahead = crate::db::now_ms() + 3_600_000;
    a.set_moved_at(SPACE_WORK_ULID, &page, Some(ahead));
    met(&a, &b, &spaces).await;

    b.move_page(&page, third.as_str()).await;
    a.pull(&b, &[third.as_str()]).await;

    assert_eq!(
        a.holders(&page),
        vec![third.to_string()],
        "A keeps the copy of the move made after its own, and drops its own"
    );
    settle(&a, &b, &spaces).await;
    for dev in [&a, &b] {
        for block in [&page, &child] {
            assert_eq!(
                dev.holders(block),
                vec![third.to_string()],
                "{}: {block} is in the space of the last move alone",
                dev.id
            );
        }
    }
    assert_same_notes(&a, &b, &spaces).await;
    a.mat.shutdown();
    b.mat.shutdown();
}

/// Neither copy carries a time, as after two moves by builds that stamp none:
/// the lowest space id wins on both devices, though the other move was later.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn copies_without_a_move_time_end_in_the_lowest_space_7586() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let third = a.space("Third").await;
    let spaces = [SPACE_PERSONAL_ULID, SPACE_WORK_ULID, third.as_str()];
    let page = a.page("Plan", SPACE_PERSONAL_ULID).await;
    let child = a.block(&page, "first").await;
    met(&a, &b, &spaces).await;
    assert!(
        SPACE_WORK_ULID < third.as_str(),
        "Work is the lower of the two space ids"
    );

    a.move_page(&page, SPACE_WORK_ULID).await;
    a.set_moved_at(SPACE_WORK_ULID, &page, None);
    b.move_page(&page, third.as_str()).await;
    b.set_moved_at(third.as_str(), &page, None);
    settle(&a, &b, &spaces).await;

    for dev in [&a, &b] {
        for block in [&page, &child] {
            assert_eq!(
                dev.holders(block),
                vec![SPACE_WORK_ULID.to_owned()],
                "{}: {block} is in the lowest space alone",
                dev.id
            );
        }
    }
    assert_same_notes(&a, &b, &spaces).await;
    a.mat.shutdown();
    b.mat.shutdown();
}

/// `repair_misfiled_tag_spaces` moves a tag as a page is moved, so two
/// devices that each ran it before they met end with one copy of the tag.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_tag_both_devices_refiled_is_one_copy_7586() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let tag = crate::commands::create_block_inner_with_space(
        &a.pool,
        a.id,
        &a.mat,
        "tag".into(),
        "meet".into(),
        None,
        None,
        &agaric_store::space::SpaceScope::Active(SpaceId::from_trusted(SPACE_WORK_ULID)),
        None,
    )
    .await
    .unwrap()
    .id;
    let page = a.page("Standups", SPACE_WORK_ULID).await;
    a.block(&page, &format!("standup #[{tag}] with the team"))
        .await;
    // Misfiled: in Personal, and used from Work alone.
    a.move_page(&tag, SPACE_PERSONAL_ULID).await;
    met(&a, &b, &BOTH).await;
    assert_eq!(
        b.holders(&tag),
        vec![SPACE_PERSONAL_ULID.to_owned()],
        "the tag starts in Personal on both devices"
    );

    for dev in [&a, &b] {
        sqlx::query("DELETE FROM app_settings WHERE key = 'repair.tag_space_misfiled.v1'")
            .execute(&dev.pool)
            .await
            .unwrap();
        super::bootstrap::bootstrap_spaces(&dev.pool, dev.id, &dev.mat)
            .await
            .unwrap();
        dev.mat.flush_background().await.unwrap();
        assert_eq!(
            dev.holders(&tag),
            vec![SPACE_WORK_ULID.to_owned()],
            "{}: the repair refiled the tag in Work",
            dev.id
        );
    }
    settle(&a, &b, &BOTH).await;

    for dev in [&a, &b] {
        assert_eq!(
            dev.nodes(SPACE_WORK_ULID, &tag),
            1,
            "{}: one copy of the tag in Work",
            dev.id
        );
    }
    assert_same_notes(&a, &b, &BOTH).await;
    a.mat.shutdown();
    b.mat.shutdown();
}

/// A vault an older build left with a page in two docs: the integrity check
/// names each block of it. While a pull that has yet to end holds them, it
/// does not: that pull's end settles them.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_integrity_check_reports_a_page_in_two_docs_7586() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let third = a.space("Third").await;
    let spaces = [SPACE_PERSONAL_ULID, SPACE_WORK_ULID, third.as_str()];
    let page = a.page("Plan", SPACE_PERSONAL_ULID).await;
    let child = a.block(&page, "first").await;
    met(&a, &b, &spaces).await;
    a.move_page(&page, SPACE_WORK_ULID).await;
    b.move_page(&page, third.as_str()).await;

    for space in spaces {
        b.import(&a, space).await;
    }
    assert_eq!(
        b.holders(&page),
        vec![SPACE_WORK_ULID.to_owned(), third.to_string()],
        "B's pull has not ended: both docs hold the page"
    );
    assert_eq!(
        b.reported_copies().await,
        Vec::<String>::new(),
        "blocks a pull is about to settle are not reported"
    );

    // What the same imports left before a pull's end settled anything.
    sqlx::query("DELETE FROM sync_deferred_purges")
        .execute(&b.pool)
        .await
        .unwrap();
    let mut both = vec![page.to_string(), child.to_string()];
    both.sort_unstable();
    assert_eq!(
        b.reported_copies().await,
        both,
        "the page and its block are reported as held by two docs"
    );
    a.mat.shutdown();
    b.mat.shutdown();
}

/// A vault an older build left with two nodes of one block in one doc: the
/// integrity check names the block.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_integrity_check_reports_a_block_twice_in_one_doc_7586() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let page = a.page("Plan", SPACE_PERSONAL_ULID).await;
    let child = a.block(&page, "first").await;
    met(&a, &b, &BOTH).await;
    a.move_page(&page, SPACE_WORK_ULID).await;
    b.move_page(&page, SPACE_WORK_ULID).await;
    assert_eq!(
        b.reported_copies().await,
        Vec::<String>::new(),
        "one node of each block before A's doc lands"
    );

    // The plain import an older build ran: it merges no node.
    let work = SpaceId::from_trusted(SPACE_WORK_ULID);
    let (_, bytes) = a
        .registry()
        .snapshot_all_engines()
        .into_iter()
        .find(|(space, _)| *space == work)
        .unwrap();
    b.registry()
        .with_engine(&work, b.id, |e| e.import(&bytes.unwrap()))
        .unwrap()
        .unwrap();

    let mut both = vec![page.to_string(), child.to_string()];
    both.sort_unstable();
    assert_eq!(
        b.reported_copies().await,
        both,
        "the page and its block are reported as held twice"
    );
    a.mat.shutdown();
    b.mat.shutdown();
}
