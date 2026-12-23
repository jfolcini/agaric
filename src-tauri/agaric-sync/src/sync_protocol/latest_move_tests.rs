//! [`super::loro_sync`]'s end of a pull that left a block in two space docs:
//! the copy moved last is kept.
//!
//! One pool serves both devices: it is B's, and A is a registry alone, whose
//! two docs each hold the page as two devices' moves left it.

use super::loro_sync::{apply_remote, prepare_outgoing_for_pool, sweep_deferred_purges_if_last};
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

async fn pull(pool: &SqlitePool, b: &LoroEngineRegistry, a: &LoroEngineRegistry, space: &str) {
    let space = SpaceId::from_trusted(space);
    let vv = b.loro_vv(&space);
    let msg = prepare_outgoing_for_pool(pool, a, &space, "device-A", vv.as_deref())
        .await
        .expect("prepare")
        .expect("a consistent space exports");
    apply_remote(pool, b, "device-B", msg)
        .await
        .expect("B applies it");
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

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_end_of_a_pull_keeps_the_copy_moved_last_7586() {
    let dir = TempDir::new().expect("tempdir");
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
    // The losing doc lands last, so its rows are the ones SQL holds.
    pull(&pool, &b, &a, EARLIER).await;
    assert_eq!(
        deferred(&pool).await,
        vec![KID, PAGE, SETTLED],
        "every block two docs hold waits for the end of the pull"
    );
    assert_eq!(
        row(&pool, KID).await,
        ("moved first".to_owned(), Some(EARLIER.to_owned())),
        "precondition: the last import wrote the row"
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
