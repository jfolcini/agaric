//! A page moved between spaces on two devices that have not met since.
//!
//! Each device runs the real commands against its own vault, and a pull is
//! what a completed sync session does.

use agaric_engine::loro::doc_key::DocKey;
use sqlx::SqlitePool;
use tempfile::TempDir;

use super::bootstrap::{SPACE_PERSONAL_ULID, SPACE_WORK_ULID};
use super::tests::shared_rows;
use crate::materializer::Materializer;
use agaric_core::error::AppError;
use agaric_core::ulid::BlockId;
use agaric_store::space::SpaceId;
use agaric_sync::apply_host::ApplyHost;
use agaric_sync::sync_protocol::types::SpaceVersionVector;
use std::sync::Arc;

pub(super) struct Device {
    pub(super) pool: SqlitePool,
    pub(super) mat: Materializer,
    pub(super) id: &'static str,
    /// `mat` as the sync daemon holds it. A start replaces both.
    pub(super) host: Arc<dyn ApplyHost>,
    _dir: TempDir,
}

/// What an import changed and purged, whose rebuilds have not run.
pub(super) struct Arrived(Vec<BlockId>, Vec<BlockId>);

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
            host: Arc::new(mat.clone()),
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
            host: Arc::new(mat.clone()),
            mat,
            id,
            _dir: dir,
        }
    }

    pub(super) fn registry(&self) -> &agaric_engine::loro::registry::LoroEngineRegistry {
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

    /// [`Device::edit`] as the editor sends it: with the text it started from.
    pub(super) async fn type_in(&self, block: &BlockId, shown: &str, content: &str) {
        crate::commands::edit_block_inner_with_base(
            &self.pool,
            self.id,
            &self.mat,
            block.clone(),
            content.to_owned(),
            Some(shown.to_owned()),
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

    /// Every row, view and doc of this device agrees, as *App health* checks.
    /// Not the file counts: no file is sent here, and no cleanup runs.
    async fn assert_no_divergences(&self) {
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

    /// A completed sync session: this device imports `from`'s document, with
    /// the fan-out a session runs. The integrity check then finds nothing here.
    pub(super) async fn pull(&self, from: &Device) {
        self.pull_past(from, None).await.unwrap();
    }

    /// [`Device::pull`] of what this device lacks alone, as a session asks for.
    pub(super) async fn pull_news(&self, from: &Device) -> Result<(), AppError> {
        let has = self.registry().loro_vv(&DocKey::vault());
        self.pull_past(from, has.as_deref()).await
    }

    /// [`Device::pull_news`] up to the import's commit, where a command can run
    /// before the rebuilds. They run once [`Device::owe_rebuilds`] has what
    /// this returns and they are flushed.
    pub(super) async fn pull_and_go_on(&self, from: &Device) -> Arrived {
        let has = self.registry().loro_vv(&DocKey::vault());
        let arrived = self.import(from, has.as_deref()).await.unwrap();
        self.receive_op_log(from).await;
        arrived
    }

    async fn pull_past(&self, from: &Device, has: Option<&[u8]>) -> Result<(), AppError> {
        let arrived = self.import(from, has).await?;
        self.owe_rebuilds(&arrived).await;
        // A write that follows finds the page of each block it brought.
        self.mat.flush_inbound_rebuilds().await.unwrap();
        self.receive_op_log(from).await;
        self.assert_no_divergences().await;
        Ok(())
    }

    async fn import(&self, from: &Device, has: Option<&[u8]>) -> Result<Arrived, AppError> {
        use agaric_sync::sync_protocol::loro_sync::{ApplyOutcome, apply_remote, prepare_outgoing};
        agaric_sync::recovery::owed_rows::write_as_a_session_starts(
            &self.pool, &self.host, self.id,
        )
        .await;
        let msg = prepare_outgoing(&from.pool, from.registry(), &DocKey::vault(), from.id, has)
            .await
            .unwrap();
        let outcome = apply_remote(&self.pool, self.registry(), self.id, msg).await?;
        let ApplyOutcome::Imported {
            changed_blocks,
            purged_blocks,
            ..
        } = outcome
        else {
            panic!("the doc imports, got {outcome:?}");
        };
        Ok(Arrived(changed_blocks, purged_blocks))
    }

    pub(super) async fn owe_rebuilds(&self, Arrived(changed, purged): &Arrived) {
        self.mat
            .enqueue_inbound_sync_rebuilds(changed, purged)
            .await
            .unwrap();
    }

    /// What a pull tells the device it pulls from: what this one held.
    pub(super) async fn tell(&self, from: &Device, held: Option<Vec<u8>>) {
        use agaric_store::peer_refs;
        let held: Vec<_> = held
            .map(|vv| SpaceVersionVector {
                space_id: DocKey::vault(),
                vv,
            })
            .into_iter()
            .collect();
        let held = agaric_sync::sync_protocol::types::encode_persisted_loro_vvs(&held);
        peer_refs::upsert_peer_ref(&from.pool, self.id)
            .await
            .unwrap();
        let mut tx = from.pool.begin().await.unwrap();
        peer_refs::update_loro_vv_bytes_in_tx(&mut tx, self.id, &held)
            .await
            .unwrap();
        tx.commit().await.unwrap();
    }

    /// The space the doc has `block` in.
    pub(super) fn space_of(&self, block: &BlockId) -> Option<String> {
        self.registry()
            .with_engine(&DocKey::vault(), self.id, |e| e.space_of(block.as_str()))
            .unwrap()
    }

    /// `block`'s row: its text and the space it is filed in.
    pub(super) async fn row(&self, block: &BlockId) -> Option<(String, Option<String>)> {
        sqlx::query_as("SELECT content, space_id FROM blocks WHERE id = ?")
            .bind(block.as_str())
            .fetch_optional(&self.pool)
            .await
            .unwrap()
    }

    /// Each live block of the doc, by id.
    pub(super) fn engine_view(&self) -> Vec<String> {
        let mut guard = self.registry().for_doc(&DocKey::vault(), self.id).unwrap();
        let engine = guard.engine_mut();
        let mut live = engine.live_block_ids().unwrap();
        live.sort_unstable();
        live.iter()
            .map(|id| format!("{:?}", engine.read_block(id).unwrap()))
            .collect()
    }
}

/// Two devices that have met once.
pub(super) async fn met(a: &Device, b: &Device) {
    b.pull(a).await;
    a.pull(b).await;
}

/// Both devices pull from each other until a pull changes nothing more: what
/// a few sync sessions leave.
pub(super) async fn settle(a: &Device, b: &Device) {
    for _ in 0..3 {
        met(a, b).await;
    }
}

pub(super) async fn assert_same_notes(a: &Device, b: &Device) {
    assert_eq!(
        shared_rows(&b.pool).await,
        shared_rows(&a.pool).await,
        "B's rows equal A's"
    );
    assert_eq!(b.engine_view(), a.engine_view(), "B's doc equals A's");
}

/// A block another device moved off a deleted page is kept, on the page it is
/// on now, by each way to delete that page for good, also before the rebuilds
/// of the sync that brought the move.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_page_is_deleted_for_good_right_after_a_sync_moved_a_block_off_it_8251() {
    use crate::commands::{purge_all_deleted_inner, purge_block_inner, purge_blocks_by_ids_inner};
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let kept = a.page("Kept", SPACE_WORK_ULID).await;
    for way in ["one page", "a selection", "all of the Trash"] {
        let page = a.page(way, SPACE_WORK_ULID).await;
        let block = a.block(&page, "moved").await;
        let below = a.block(&block, "below it").await;
        met(&a, &b).await;
        a.trash(&page).await;
        b.drag(&block, &kept, 0).await;

        let arrived = a.pull_and_go_on(&b).await;
        let (pool, mat) = (&a.pool, &a.mat);
        let purged = match way {
            "one page" => purge_block_inner(pool, a.id, mat, page.clone())
                .await
                .map(|purged| purged.purged_count),
            "a selection" => purge_blocks_by_ids_inner(pool, a.id, mat, vec![page.clone()])
                .await
                .map(|purged| purged.affected_count),
            _ => purge_all_deleted_inner(pool, a.id, mat)
                .await
                .map(|purged| purged.affected_count),
        };

        assert_eq!(purged.map_err(|e| e.to_string()), Ok(1), "{way}");
        for id in [&block, &below] {
            let on: Option<String> = sqlx::query_scalar("SELECT page_id FROM blocks WHERE id = ?")
                .bind(id.as_str())
                .fetch_one(pool)
                .await
                .unwrap();
            assert_eq!(on.as_deref(), Some(kept.as_str()), "{way}");
        }
        a.owe_rebuilds(&arrived).await;
        mat.flush_inbound_rebuilds().await.unwrap();
        a.assert_no_divergences().await;
    }
    settle(&a, &b).await;
    assert_same_notes(&a, &b).await;
    a.mat.shutdown();
    b.mat.shutdown();
}

/// The blocks beside a page that moves to another space close up.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_blocks_beside_a_page_that_moves_away_close_up_7901() {
    let a = Device::new("device-A").await;
    let page = a.page("Plan", SPACE_WORK_ULID).await;
    let block = a.block(&page, "after").await;
    let below = a.page("Part", SPACE_WORK_ULID).await;
    a.drag(&below, &page, 0).await;
    let position = async || {
        let sql = "SELECT position FROM blocks WHERE id = ?";
        let position = sqlx::query_scalar::<_, i64>(sql).bind(block.as_str());
        position.fetch_one(&a.pool).await.unwrap()
    };
    assert_eq!(position().await, 2);

    a.move_page(&below, SPACE_PERSONAL_ULID).await;

    assert_eq!(position().await, 1);
    a.mat.shutdown();
}

/// What one device wrote under a block counts for the page another device
/// moved that block to, though the move is the older of the two.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_page_is_last_edited_when_a_block_a_sync_brought_to_it_was() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let from = a.page("From", SPACE_WORK_ULID).await;
    let to = a.page("To", SPACE_WORK_ULID).await;
    let block = a.block(&from, "first").await;
    met(&a, &b).await;

    a.move_under(&block, &to).await;
    b.block(&block, "written under it").await;
    // The pull ends in the integrity check.
    b.pull(&a).await;
}

/// The page a block was moved to counts what was written on that block, though
/// the page it was on is deleted for good in the same import.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_page_is_last_edited_when_a_block_kept_from_a_purge_was_7901() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let gone = a.page("Gone", SPACE_WORK_ULID).await;
    let kept = a.page("Kept", SPACE_WORK_ULID).await;
    let block = a.block(&gone, "first").await;
    met(&a, &b).await;

    a.move_under(&block, &kept).await;
    a.purge(&gone).await;
    b.block(&block, "written under it").await;
    // The pull ends in the integrity check.
    b.pull(&a).await;
}

/// A block added under one the other device deleted goes to the Trash with it,
/// and leaves the search index.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_the_other_devices_delete_takes_is_not_in_the_search_index() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let page = a.page("Plan", SPACE_WORK_ULID).await;
    let block = a.block(&page, "first").await;
    met(&a, &b).await;

    b.trash(&block).await;
    a.block(&block, "added under it").await;
    // The pull ends in the integrity check.
    a.pull(&b).await;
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
    met(&a, &b).await;

    b.trash(&block).await;
    // The pull ends in the integrity check.
    a.pull(&b).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_page_moved_to_the_same_space_on_both_devices_is_there_7586() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let page = a.page("Plan", SPACE_PERSONAL_ULID).await;
    let child = a.block(&page, "first").await;
    met(&a, &b).await;

    a.move_page(&page, SPACE_WORK_ULID).await;
    b.move_page(&page, SPACE_WORK_ULID).await;
    settle(&a, &b).await;

    for dev in [&a, &b] {
        for block in [&page, &child] {
            assert_eq!(
                dev.space_of(block).as_deref(),
                Some(SPACE_WORK_ULID),
                "{}: {block} is in the space both moved the page to",
                dev.id
            );
        }
    }
    assert_same_notes(&a, &b).await;

    a.edit(&child, "edited on A").await;
    settle(&a, &b).await;
    assert_eq!(
        b.row(&child).await,
        Some(("edited on A".to_owned(), Some(SPACE_WORK_ULID.to_owned()))),
        "B shows A's edit"
    );
    a.mat.shutdown();
    b.mat.shutdown();
}

/// The same page moved to two different spaces ends in the space of the later
/// move on both devices, whichever device made it.
async fn moved_to_two_spaces(later_on_a: bool) {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let third = a.space("Third").await;
    let page = a.page("Plan", SPACE_PERSONAL_ULID).await;
    let child = a.block(&page, "first").await;
    met(&a, &b).await;

    let (first, later) = if later_on_a { (&b, &a) } else { (&a, &b) };
    let (lost, won) = if later_on_a {
        (third.as_str(), SPACE_WORK_ULID)
    } else {
        (SPACE_WORK_ULID, third.as_str())
    };
    first.move_page(&page, lost).await;
    later.move_page(&page, won).await;
    settle(&a, &b).await;

    for dev in [&a, &b] {
        for block in [&page, &child] {
            assert_eq!(
                dev.space_of(block),
                Some(won.to_owned()),
                "{}: {block} is in the space of the later move",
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
    assert_same_notes(&a, &b).await;
    a.mat.shutdown();
    b.mat.shutdown();
}

/// A block dragged out of the page after its move stays under the page it was
/// dragged to, whichever move of its old page wins.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_dragged_out_of_a_moved_page_stays_where_it_was_dragged_7586() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let third = a.space("Third").await;
    let page = a.page("Plan", SPACE_PERSONAL_ULID).await;
    let child = a.block(&page, "first").await;
    let other = a.page("Other", third.as_str()).await;
    met(&a, &b).await;

    b.move_page(&page, SPACE_WORK_ULID).await;
    a.move_page(&page, third.as_str()).await;
    crate::commands::move_block_inner(&a.pool, a.id, &a.mat, child.clone(), Some(other.clone()), 0)
        .await
        .unwrap();
    a.mat.flush_background().await.unwrap();
    settle(&a, &b).await;

    for dev in [&a, &b] {
        for block in [&page, &child] {
            assert_eq!(
                dev.space_of(block),
                Some(third.to_string()),
                "{}: {block} is in the space of the later move",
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
    assert_same_notes(&a, &b).await;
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

/// A move's time is one a device's clock read, and clocks disagree. The move
/// a device makes after it has seen another still wins: here A's clock ran an
/// hour ahead when it moved the page, and B moved it on.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_move_made_after_another_wins_whatever_the_clocks_read_7586() {
    let (a, b) = (Device::new("device-A").await, Device::new("device-B").await);
    let third = a.space("Third").await;
    let page = a.page("Plan", SPACE_PERSONAL_ULID).await;
    let child = a.block(&page, "first").await;
    a.move_page(&page, SPACE_WORK_ULID).await;
    let ahead = crate::db::now_ms() + 3_600_000;
    a.registry()
        .with_engine(&DocKey::vault(), a.id, |e| {
            e.place_in_space(page.as_str(), SPACE_WORK_ULID, ahead)
        })
        .unwrap()
        .unwrap();
    met(&a, &b).await;

    b.move_page(&page, third.as_str()).await;
    settle(&a, &b).await;
    for dev in [&a, &b] {
        for block in [&page, &child] {
            assert_eq!(
                dev.space_of(block),
                Some(third.to_string()),
                "{}: {block} is in the space of the last move",
                dev.id
            );
        }
    }
    assert_same_notes(&a, &b).await;
    a.mat.shutdown();
    b.mat.shutdown();
}

/// `repair_misfiled_tag_spaces` moves a tag as a page is moved, so two
/// devices that each ran it before they met end with the tag in one space.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_tag_both_devices_refiled_is_in_that_space_7586() {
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
    met(&a, &b).await;
    assert_eq!(
        b.space_of(&tag),
        Some(SPACE_PERSONAL_ULID.to_owned()),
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
            dev.space_of(&tag),
            Some(SPACE_WORK_ULID.to_owned()),
            "{}: the repair refiled the tag in Work",
            dev.id
        );
    }
    settle(&a, &b).await;

    for dev in [&a, &b] {
        assert_eq!(
            dev.space_of(&tag).as_deref(),
            Some(SPACE_WORK_ULID),
            "{}: the tag is in Work",
            dev.id
        );
    }
    assert_same_notes(&a, &b).await;
    a.mat.shutdown();
    b.mat.shutdown();
}
