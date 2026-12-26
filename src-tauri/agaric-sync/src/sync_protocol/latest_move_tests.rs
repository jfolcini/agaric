//! [`super::loro_sync`]'s end of a pull that left a block in two space docs:
//! the copy moved last is kept.
//!
//! One pool serves both devices: it is B's, and A is a registry alone, whose
//! two docs each hold the page as two devices' moves left it.

use super::loro_sync::{
    ApplyOutcome, apply_remote, prepare_outgoing_for_pool, sweep_deferred_purges_if_last,
};
use agaric_engine::loro::engine::LoroEngine;
use agaric_engine::loro::registry::LoroEngineRegistry;
use agaric_store::space::SpaceId;
use agaric_store::test_support::init_pool;
use sqlx::SqlitePool;
use tempfile::TempDir;

const EARLIER: &str = "01HZ00000000000000000000S1";
const LATER: &str = "01HZ00000000000000000000S2";
/// The page both docs hold, with its block.
const PAGE: &str = "01HZ0000000000000000M0VEP0";
const KID: &str = "01HZ0000000000000000M0VEK1";
/// A page both docs held until its old doc's purge landed.
const SETTLED: &str = "01HZ0000000000000000M0VEQ2";

async fn pull(
    pool: &SqlitePool,
    b: &LoroEngineRegistry,
    a: &LoroEngineRegistry,
    space: &str,
) -> Vec<agaric_engine::loro::engine::KeptLocalText> {
    let space = SpaceId::from_trusted(space);
    let vv = b.loro_vv(&space);
    let msg = prepare_outgoing_for_pool(pool, a, &space, "device-A", vv.as_deref())
        .await
        .expect("prepare")
        .expect("a consistent space exports");
    match apply_remote(pool, b, "device-B", msg)
        .await
        .expect("B applies it")
    {
        ApplyOutcome::Imported { kept, .. } => kept,
        ApplyOutcome::SnapshotFallbackRequested { .. } => panic!("the doc imports"),
    }
}

async fn deferred(pool: &SqlitePool) -> Vec<String> {
    sqlx::query_scalar("SELECT block_id FROM sync_deferred_purges ORDER BY block_id")
        .fetch_all(pool)
        .await
        .expect("read sync_deferred_purges")
}

async fn row(pool: &SqlitePool, id: &str) -> (String, Option<String>) {
    sqlx::query_as("SELECT content, space_id FROM blocks WHERE id = ?")
        .bind(id)
        .fetch_one(pool)
        .await
        .expect("the block's row")
}

fn holders(registry: &LoroEngineRegistry, id: &str) -> Vec<String> {
    let mut spaces: Vec<String> = registry
        .spaces_containing(id)
        .into_iter()
        .map(|space| space.as_str().to_owned())
        .collect();
    spaces.sort_unstable();
    spaces
}

async fn pool_with_both_spaces(dir: &TempDir) -> SqlitePool {
    let pool = init_pool(&dir.path().join("latest_move.db"))
        .await
        .expect("init_pool");
    for space in [EARLIER, LATER] {
        for sql in [
            "INSERT INTO blocks (id, block_type, content, page_id) VALUES (?1, 'page', 'space', ?1)",
            "INSERT INTO spaces (id) VALUES (?1)",
        ] {
            sqlx::query(sql)
                .bind(space)
                .execute(&pool)
                .await
                .expect("register the space");
        }
    }
    pool
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_end_of_a_pull_keeps_the_copy_moved_last_7586() {
    let dir = TempDir::new().expect("tempdir");
    let pool = pool_with_both_spaces(&dir).await;
    let a = LoroEngineRegistry::new();
    for (space, moved_at, title) in [(EARLIER, 10, "moved first"), (LATER, 20, "moved last")] {
        let mut guard = a
            .for_space(&SpaceId::from_trusted(space), "device-A")
            .expect("for_space");
        let engine = guard.engine_mut();
        for (id, block_type, content, parent) in [
            (PAGE, "page", title, None),
            (KID, "content", title, Some(PAGE)),
            (SETTLED, "page", "settled", None),
        ] {
            engine
                .apply_create_block_at(id, block_type, content, parent, usize::MAX)
                .expect("create");
        }
        engine.stamp_moved_at(PAGE, moved_at).expect("stamp");
    }
    let b = LoroEngineRegistry::new();

    pull(&pool, &b, &a, LATER).await;
    assert_eq!(
        deferred(&pool).await,
        Vec::<String>::new(),
        "one doc holds each block: nothing waits"
    );
    // The losing doc lands last, and the rows stay those of the copy kept.
    pull(&pool, &b, &a, EARLIER).await;
    assert_eq!(
        deferred(&pool).await,
        vec![KID, PAGE, SETTLED],
        "every block two docs hold waits for the end of the pull"
    );
    assert_eq!(
        row(&pool, KID).await,
        ("moved last".to_owned(), Some(LATER.to_owned())),
        "the user sees the copy the end of the pull keeps"
    );
    // The old doc of the third page lands before the pull ends.
    a.for_space(&SpaceId::from_trusted(EARLIER), "device-A")
        .expect("for_space")
        .engine_mut()
        .apply_purge_block(SETTLED)
        .expect("A's move took it out of its old doc");
    pull(&pool, &b, &a, EARLIER).await;

    let swept = sweep_deferred_purges_if_last(&pool, &b, "device-B", None)
        .await
        .expect("the sweep");

    let mut changed: Vec<&str> = swept
        .changed
        .iter()
        .map(agaric_core::ulid::BlockId::as_str)
        .collect();
    changed.sort_unstable();
    assert_eq!(
        changed,
        vec![KID, PAGE],
        "the rows of the blocks two docs held are written again, and no other"
    );
    assert_eq!(
        swept.purged,
        Vec::<agaric_core::ulid::BlockId>::new(),
        "an engine holds every block"
    );
    for id in [PAGE, KID] {
        assert_eq!(holders(&b, id), vec![LATER], "{id} left the other doc");
        assert_eq!(
            row(&pool, id).await,
            ("moved last".to_owned(), Some(LATER.to_owned())),
            "{id}'s row is the kept copy's"
        );
    }
    assert_eq!(holders(&b, SETTLED), vec![LATER]);
    assert_eq!(deferred(&pool).await, Vec::<String>::new(), "nothing waits");
}

/// A block B wrote under the page while A moved it, and one B dragged there.
const ADDED: &str = "01HZ0000000000000000M0VEA3";
const DRAGGED: &str = "01HZ0000000000000000M0VED4";

async fn parent(pool: &SqlitePool, id: &str) -> Option<String> {
    sqlx::query_scalar("SELECT parent_id FROM blocks WHERE id = ?")
        .bind(id)
        .fetch_one(pool)
        .await
        .expect("the block's row")
}

/// B's own write of `id` under [`PAGE`]: the op, and the row it left.
async fn placed_under_the_page(pool: &SqlitePool, id: &str, created: bool) {
    use agaric_core::ulid::BlockId;
    use agaric_store::op::{CreateBlockPayload, MoveBlockPayload, OpPayload};

    let (block_id, page) = (BlockId::from_trusted(id), Some(BlockId::from_trusted(PAGE)));
    let payload = if created {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id, space_id) \
             VALUES (?, 'content', 'added on B', ?, 2, ?, ?)",
        )
        .bind(id)
        .bind(PAGE)
        .bind(PAGE)
        .bind(EARLIER)
        .execute(pool)
        .await
        .expect("the new block's row");
        OpPayload::CreateBlock(CreateBlockPayload {
            block_id,
            block_type: "content".into(),
            parent_id: page,
            position: Some(2),
            index: None,
            content: "added on B".into(),
        })
    } else {
        sqlx::query("UPDATE blocks SET parent_id = ?, page_id = ? WHERE id = ?")
            .bind(PAGE)
            .bind(PAGE)
            .bind(id)
            .execute(pool)
            .await
            .expect("the dragged block's row");
        OpPayload::MoveBlock(MoveBlockPayload {
            block_id,
            new_parent_id: page,
            new_position: 1,
            new_index: Some(0),
            prior: None,
        })
    };
    agaric_store::op_log::append_local_op_at(pool, "device-B", payload, 1)
        .await
        .expect("B's op");
}

/// A moves a page to another space. B, which has not heard, edits a block of
/// it, writes a new one under it and drags a third there. The end of B's
/// pull puts all three in the page's new space.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_this_device_did_to_a_page_that_moved_follows_it_7586() {
    let dir = TempDir::new().expect("tempdir");
    let pool = pool_with_both_spaces(&dir).await;
    let (from, to) = (SpaceId::from_trusted(EARLIER), SpaceId::from_trusted(LATER));
    let a = LoroEngineRegistry::new();
    {
        let mut guard = a.for_space(&from, "device-A").expect("for_space");
        let engine = guard.engine_mut();
        for (id, block_type, content, under) in [
            (PAGE, "page", "Plan", None),
            (KID, "content", "as both had it", Some(PAGE)),
            (SETTLED, "page", "Other", None),
            (DRAGGED, "content", "dragged on B", Some(SETTLED)),
        ] {
            engine
                .apply_create_block_at(id, block_type, content, under, usize::MAX)
                .expect("create");
        }
    }
    let b = LoroEngineRegistry::new();
    pull(&pool, &b, &a, EARLIER).await;

    {
        let mut guard = b.for_space(&from, "device-B").expect("for_space");
        let engine = guard.engine_mut();
        engine
            .apply_edit_via_diff_splice(KID, "edited on B")
            .expect("edit");
        engine
            .apply_create_block_at(ADDED, "content", "added on B", Some(PAGE), usize::MAX)
            .expect("create");
        engine
            .apply_move_block(DRAGGED, Some(PAGE), 0)
            .expect("drag");
    }
    placed_under_the_page(&pool, ADDED, true).await;
    placed_under_the_page(&pool, DRAGGED, false).await;
    {
        let mut guard = a.for_space(&to, "device-A").expect("for_space");
        let engine = guard.engine_mut();
        engine
            .apply_create_block_at(PAGE, "page", "Plan", None, usize::MAX)
            .expect("create");
        engine
            .apply_create_block_at(KID, "content", "as both had it", Some(PAGE), usize::MAX)
            .expect("create");
        engine.stamp_moved_at(PAGE, 10).expect("stamp");
    }
    {
        let mut guard = a.for_space(&from, "device-A").expect("for_space");
        let engine = guard.engine_mut();
        engine.mark_left_at(PAGE, 10, None).expect("mark");
        engine
            .apply_purge_block(PAGE)
            .expect("A's move took the page out of its old doc");
    }

    pull(&pool, &b, &a, LATER).await;
    pull(&pool, &b, &a, EARLIER).await;
    assert_eq!(
        row(&pool, KID).await.0,
        "as both had it",
        "precondition: the import wrote the mover's text"
    );
    let swept = sweep_deferred_purges_if_last(&pool, &b, "device-B", None)
        .await
        .expect("the sweep");

    for (id, text) in [
        (KID, "edited on B"),
        (ADDED, "added on B"),
        (DRAGGED, "dragged on B"),
    ] {
        assert_eq!(
            holders(&b, id),
            vec![LATER],
            "{id} is in the new space's doc"
        );
        assert_eq!(
            row(&pool, id).await,
            (text.to_owned(), Some(LATER.to_owned())),
            "{id}'s row"
        );
        assert_eq!(parent(&pool, id).await.as_deref(), Some(PAGE), "{id}");
    }
    let mut changed: Vec<&str> = swept
        .changed
        .iter()
        .map(agaric_core::ulid::BlockId::as_str)
        .collect();
    changed.sort_unstable();
    assert_eq!(changed, vec![ADDED, DRAGGED, KID], "the rows it rewrote");
    assert_eq!(
        swept.kept,
        Vec::new(),
        "nothing is left in the Trash to tell of"
    );
    assert!(swept.purged.is_empty(), "nor was anything made to purge");
    assert_eq!(deferred(&pool).await, Vec::<String>::new(), "nothing waits");
}

/// A put the page in another space. B, which still has the older copy in its
/// old space, ran `wrote` on that, and its pull ended: its pool and docs.
async fn b_wrote_on_the_copy_that_loses(
    dir: &TempDir,
    wrote: impl AsyncFnOnce(&SqlitePool, &mut LoroEngine),
) -> (SqlitePool, LoroEngineRegistry) {
    let pool = pool_with_both_spaces(dir).await;
    let (from, to) = (SpaceId::from_trusted(EARLIER), SpaceId::from_trusted(LATER));
    let a = LoroEngineRegistry::new();
    let copy_to = |space: &SpaceId| {
        let mut guard = a.for_space(space, "device-A").expect("for_space");
        let engine = guard.engine_mut();
        for (id, block_type, content, under) in [
            (PAGE, "page", "Plan", None),
            (KID, "content", "as both had it", Some(PAGE)),
        ] {
            engine
                .apply_create_block_at(id, block_type, content, under, usize::MAX)
                .expect("create");
        }
    };
    copy_to(&from);
    let b = LoroEngineRegistry::new();
    pull(&pool, &b, &a, EARLIER).await;
    wrote(
        &pool,
        b.for_space(&from, "device-B")
            .expect("for_space")
            .engine_mut(),
    )
    .await;
    copy_to(&to);
    let saw = a.loro_vv(&from).expect("the old doc's version");
    {
        let mut guard = a.for_space(&to, "device-A").expect("for_space");
        let engine = guard.engine_mut();
        engine.stamp_moved_at(PAGE, 10).expect("stamp");
        engine
            .note_what_the_move_saw(PAGE, [(EARLIER.to_owned(), saw)].into())
            .expect("note");
    }

    pull(&pool, &b, &a, LATER).await;
    sweep_deferred_purges_if_last(&pool, &b, "device-B", None)
        .await
        .expect("the sweep");
    for id in [PAGE, KID] {
        assert_eq!(holders(&b, id), vec![LATER], "{id} left the other doc");
    }
    (pool, b)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_text_written_on_the_copy_that_loses_goes_on_the_one_kept() {
    let texts = [(PAGE, "Plan of B"), (KID, "edited on B")];
    let dir = TempDir::new().expect("tempdir");
    let (pool, _) = b_wrote_on_the_copy_that_loses(&dir, async |_, engine| {
        for (id, text) in texts {
            engine.apply_edit_via_diff_splice(id, text).expect("edit");
        }
    })
    .await;

    for (id, text) in texts {
        assert_eq!(
            row(&pool, id).await,
            (text.to_owned(), Some(LATER.to_owned())),
            "{id}'s row"
        );
    }
}

/// The kept copy never had the block, so it goes there whole.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_only_the_copy_that_loses_has_goes_under_the_one_kept() {
    let dir = TempDir::new().expect("tempdir");
    let (pool, b) = b_wrote_on_the_copy_that_loses(&dir, async |pool, engine| {
        engine
            .apply_create_block_at(ADDED, "content", "added on B", Some(PAGE), usize::MAX)
            .expect("create");
        placed_under_the_page(pool, ADDED, true).await;
    })
    .await;

    assert_eq!(holders(&b, ADDED), vec![LATER]);
    let held = b
        .for_space(&SpaceId::from_trusted(LATER), "device-B")
        .expect("for_space")
        .engine_mut()
        .read_block(ADDED)
        .expect("read")
        .expect("the new space's doc holds it");
    assert_eq!(held.content, "added on B");
    assert_eq!(held.parent_id.as_deref(), Some(PAGE));
    let live: (String, Option<String>, Option<String>) = sqlx::query_as(
        "SELECT content, parent_id, space_id FROM blocks WHERE id = ? AND deleted_at IS NULL",
    )
    .bind(ADDED)
    .fetch_one(&pool)
    .await
    .expect("its live row");
    assert_eq!(
        live,
        (
            "added on B".to_owned(),
            Some(PAGE.to_owned()),
            Some(LATER.to_owned())
        )
    );
}

/// The kept copy's doc has the page's block live, and its row goes to the
/// Trash with the page: the doc follows the row.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_delete_of_the_copy_that_loses_takes_the_kept_one_with_what_is_under_it() {
    let dir = TempDir::new().expect("tempdir");
    let (pool, b) = b_wrote_on_the_copy_that_loses(&dir, async |_, engine| {
        engine.apply_delete_block(PAGE, "50").expect("delete");
    })
    .await;

    let trashed: Vec<(String, Option<i64>)> =
        sqlx::query_as("SELECT id, deleted_at FROM blocks WHERE id IN (?, ?) ORDER BY id")
            .bind(PAGE)
            .bind(KID)
            .fetch_all(&pool)
            .await
            .expect("the rows");
    let mut expected = vec![(PAGE.to_owned(), Some(50)), (KID.to_owned(), Some(50))];
    expected.sort_unstable();
    assert_eq!(trashed, expected);
    let mut guard = b
        .for_space(&SpaceId::from_trusted(LATER), "device-B")
        .expect("for_space");
    for id in [PAGE, KID] {
        let deleted_at = guard.engine_mut().read_deleted_at(id).expect("read");
        assert_eq!(deleted_at.as_deref(), Some("50"), "{id}");
    }
}

/// A purged the page for good while B wrote a block under it. The block
/// stays in the Trash, and the import that put it there names its page.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_block_written_under_a_page_purged_for_good_stays_in_the_trash_7586() {
    let dir = TempDir::new().expect("tempdir");
    let pool = pool_with_both_spaces(&dir).await;
    let from = SpaceId::from_trusted(EARLIER);
    let a = LoroEngineRegistry::new();
    a.for_space(&from, "device-A")
        .expect("for_space")
        .engine_mut()
        .apply_create_block_at(PAGE, "page", "Plan", None, usize::MAX)
        .expect("create");
    let b = LoroEngineRegistry::new();
    pull(&pool, &b, &a, EARLIER).await;
    b.for_space(&from, "device-B")
        .expect("for_space")
        .engine_mut()
        .apply_create_block_at(ADDED, "content", "added on B", Some(PAGE), usize::MAX)
        .expect("create");
    placed_under_the_page(&pool, ADDED, true).await;
    a.for_space(&from, "device-A")
        .expect("for_space")
        .engine_mut()
        .apply_purge_block(PAGE)
        .expect("purge");

    let kept = pull(&pool, &b, &a, EARLIER).await;
    let swept = sweep_deferred_purges_if_last(&pool, &b, "device-B", None)
        .await
        .expect("the sweep");

    let titles: Vec<&str> = kept.iter().map(|page| page.title.as_str()).collect();
    assert_eq!(titles, vec!["Plan"], "the page its block is under");
    assert_eq!(swept.kept, Vec::new(), "told of once");
    assert_eq!(holders(&b, ADDED), vec![EARLIER], "where it was kept");
    assert_eq!(
        parent(&pool, ADDED).await.as_deref(),
        Some(kept[0].page_id.as_str())
    );
    assert_eq!(deferred(&pool).await, Vec::<String>::new(), "nothing waits");
}
