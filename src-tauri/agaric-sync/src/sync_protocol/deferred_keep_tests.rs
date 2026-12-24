//! [`super::deferred_keep`]: what the sweep keeps of the local writes made on
//! a block while its purge waited.
//!
//! One pool serves both devices: it is B's, and A is an engine alone.

use std::collections::BTreeMap;

use super::loro_sync::{
    Swept, apply_remote, prepare_outgoing_for_pool, sweep_deferred_purges_if_last,
};
use agaric_engine::loro::registry::LoroEngineRegistry;
use agaric_store::space::SpaceId;
use agaric_store::test_support::init_pool;
use sqlx::SqlitePool;
use tempfile::TempDir;

const SPACE: &str = "01HZ00000000000000000000SP";
/// The page "Groceries", holding "milk", which holds "oat".
const PAGE: &str = "01HZ0000000000000000KEEPP0";
const KID: &str = "01HZ0000000000000000KEEPK1";
const GRAND: &str = "01HZ0000000000000000KEEPG2";
/// The empty page "Errands".
const OTHER: &str = "01HZ0000000000000000KEEPQ3";
/// The page "Later", holding "call", which holds "back".
const LIVE: &str = "01HZ0000000000000000KEEPV4";
const CALL: &str = "01HZ0000000000000000KEEPM5";
const BACK: &str = "01HZ0000000000000000KEEPM6";
/// Blocks B writes while the purge waits.
const NEW: &str = "01HZ0000000000000000KEEPN7";
const NEW_KID: &str = "01HZ0000000000000000KEEPN8";
const NEW_PAGE: &str = "01HZ0000000000000000KEEPN9";
const TAG: &str = "01HZ0000000000000000KEEPW9";

struct Devices {
    pool: SqlitePool,
    b: LoroEngineRegistry,
    space: SpaceId,
    _dir: TempDir,
}

/// B holds the three pages, A has purged `purged`, and B has imported that in
/// a pull that never ended: each purged block is in `sync_deferred_purges`,
/// still in SQL, and out of B's engine.
async fn b_awaits_the_purge_of(purged: &[&str]) -> Devices {
    b_writes_then_awaits_the_purge_of(purged, async |_| ()).await
}

/// As [`b_awaits_the_purge_of`], with `write` run on B before the purge
/// arrives.
async fn b_writes_then_awaits_the_purge_of(
    purged: &[&str],
    write: impl AsyncFnOnce(&Devices),
) -> Devices {
    let dir = TempDir::new().expect("tempdir");
    let pool = init_pool(&dir.path().join("deferred_keep.db"))
        .await
        .expect("init_pool");
    let space = SpaceId::from_trusted(SPACE);
    for sql in [
        "INSERT INTO blocks (id, block_type, content, page_id) VALUES (?1, 'page', 'space', ?1)",
        "INSERT INTO spaces (id) VALUES (?1)",
    ] {
        sqlx::query(sql)
            .bind(SPACE)
            .execute(&pool)
            .await
            .expect("register the space");
    }
    let a = LoroEngineRegistry::new();
    {
        let mut guard = a.for_space(&space, "device-A").expect("for_space");
        let engine = guard.engine_mut();
        for (id, block_type, content, parent) in [
            (PAGE, "page", "Groceries", None),
            (KID, "content", "milk", Some(PAGE)),
            (GRAND, "content", "oat", Some(KID)),
            (OTHER, "page", "Errands", None),
            (LIVE, "page", "Later", None),
            (CALL, "content", "call", Some(LIVE)),
            (BACK, "content", "back", Some(CALL)),
        ] {
            engine
                .apply_create_block_at(id, block_type, content, parent, usize::MAX)
                .expect("create");
        }
    }
    let b = LoroEngineRegistry::new();
    let dev = Devices {
        pool,
        b,
        space,
        _dir: dir,
    };
    dev.pull_from(&a).await;
    write(&dev).await;
    for id in purged {
        a.for_space(&dev.space, "device-A")
            .expect("for_space")
            .engine_mut()
            .apply_purge_block(id)
            .expect("A purges it");
    }
    dev.pull_from(&a).await;
    // The page ids a pull's cache rebuilds leave, which a local write reads.
    let mut conn = dev.pool.acquire().await.expect("acquire");
    for page in [PAGE, OTHER, LIVE] {
        agaric_store::block_descendants::rederive_page_and_space_ids(&mut conn, page)
            .await
            .expect("rederive page ids");
    }
    drop(conn);
    let waiting = dev.deferred().await;
    assert!(
        purged.iter().all(|id| waiting.iter().any(|w| w == id)),
        "precondition: every purged block waits for the sweep"
    );
    dev
}

impl Devices {
    /// B imports what A holds that it lacks, in a pull that does not end.
    async fn pull_from(&self, a: &LoroEngineRegistry) {
        let vv = self.b.loro_vv(&self.space);
        let msg = prepare_outgoing_for_pool(&self.pool, a, &self.space, "device-A", vv.as_deref())
            .await
            .expect("prepare")
            .expect("a consistent space exports");
        apply_remote(&self.pool, &self.b, "device-B", msg)
            .await
            .expect("B applies it");
    }

    /// The pull ends: B sweeps.
    async fn sweep(&self) -> Swept {
        sweep_deferred_purges_if_last(&self.pool, &self.b, "device-B", None)
            .await
            .expect("the sweep")
    }

    /// The ids waiting for a sweep, sorted.
    async fn deferred(&self) -> Vec<String> {
        sqlx::query_scalar("SELECT block_id FROM sync_deferred_purges ORDER BY block_id")
            .fetch_all(&self.pool)
            .await
            .expect("read sync_deferred_purges")
    }

    /// B's row of the tag "urgent" on `id`.
    async fn tag(&self, id: &str) {
        for sql in [
            "INSERT INTO blocks (id, block_type, content, space_id) \
             SELECT ?2, 'tag', 'urgent', space_id FROM blocks WHERE id = ?1",
            "INSERT INTO block_tags (block_id, tag_id) VALUES (?1, ?2)",
        ] {
            sqlx::query(sql)
                .bind(id)
                .bind(TAG)
                .execute(&self.pool)
                .await
                .expect("tag");
        }
    }

    /// A local create that reached SQL alone: `id`, last under `parent`.
    async fn create(&self, id: &str, block_type: &str, content: &str, parent: &str) {
        sqlx::query(
            "INSERT INTO blocks (id, block_type, content, parent_id, page_id, position, space_id) \
             SELECT ?1, ?2, ?3, p.id, CASE ?2 WHEN 'page' THEN ?1 ELSE p.page_id END, \
                    (SELECT COALESCE(MAX(position), 0) + 1 FROM blocks WHERE parent_id = p.id), \
                    p.space_id \
             FROM blocks p WHERE p.id = ?4",
        )
        .bind(id)
        .bind(block_type)
        .bind(content)
        .bind(parent)
        .execute(&self.pool)
        .await
        .expect("create");
    }

    /// A local move that reached SQL alone: `id`, with what it holds, to last
    /// under `parent`.
    async fn move_under(&self, id: &str, parent: &str) {
        let mut conn = self.pool.acquire().await.expect("acquire");
        sqlx::query(
            "UPDATE blocks SET parent_id = ?2, \
                 position = (SELECT COALESCE(MAX(position), 0) + 1 FROM blocks WHERE parent_id = ?2) \
             WHERE id = ?1",
        )
        .bind(id)
        .bind(parent)
        .execute(&mut *conn)
        .await
        .expect("move");
        agaric_store::block_descendants::rederive_page_and_space_ids(&mut conn, id)
            .await
            .expect("rederive page ids");
    }

    /// A local edit of a block whose purge waits, as
    /// `apply_edit_block_via_loro` leaves it: the text in SQL, and the mark.
    async fn edit(&self, id: &str, text: &str) {
        for sql in [
            "UPDATE blocks SET content = ?2 WHERE id = ?1",
            "UPDATE sync_deferred_purges SET edited = 1 WHERE block_id = ?1 AND ?2 IS NOT NULL",
        ] {
            let done = sqlx::query(sql)
                .bind(id)
                .bind(text)
                .execute(&self.pool)
                .await
                .expect("edit");
            assert_eq!(done.rows_affected(), 1, "{sql}");
        }
    }

    /// B's rows as an outline: each block's text, the tail of its id (`new`
    /// for one the sweep minted) and whether it is in the Trash, indented
    /// under its parent. Roots by text, children by position. `!page` marks a
    /// row whose `page_id` is not the nearest page at or above it.
    async fn rows(&self) -> Vec<String> {
        #[derive(sqlx::FromRow)]
        struct Row {
            id: String,
            block_type: String,
            content: String,
            parent_id: Option<String>,
            page_id: Option<String>,
            trashed: bool,
        }
        let rows: Vec<Row> = sqlx::query_as(
            "SELECT id, block_type, content, parent_id, page_id, deleted_at IS NOT NULL AS trashed \
             FROM blocks WHERE id NOT IN (SELECT id FROM spaces) \
             ORDER BY parent_id IS NOT NULL, CASE WHEN parent_id IS NULL THEN content END, \
                      position, id",
        )
        .fetch_all(&self.pool)
        .await
        .expect("read blocks");
        let mut under: BTreeMap<Option<&str>, Vec<usize>> = BTreeMap::new();
        for (at, row) in rows.iter().enumerate() {
            under.entry(row.parent_id.as_deref()).or_default().push(at);
        }
        let mut lines = Vec::new();
        // (row, depth, the page above it)
        let mut pending: Vec<(usize, usize, Option<&str>)> = under
            .get(&None)
            .into_iter()
            .flatten()
            .rev()
            .map(|at| (*at, 0, None))
            .collect();
        while let Some((at, depth, page_above)) = pending.pop() {
            let row = &rows[at];
            let page = if row.block_type == "page" {
                Some(row.id.as_str())
            } else {
                page_above
            };
            let wrong_page = if row.page_id.as_deref() == page {
                ""
            } else {
                " !page"
            };
            lines.push(line(depth, &row.content, &row.id, row.trashed) + wrong_page);
            let kids = under
                .get(&Some(row.id.as_str()))
                .into_iter()
                .flatten()
                .rev();
            pending.extend(kids.map(|kid| (*kid, depth + 1, page)));
        }
        assert_eq!(lines.len(), rows.len(), "every row hangs from a root");
        lines
    }

    /// [`Self::rows`] as B's engine holds the blocks. A block under a trashed
    /// one is in the Trash.
    fn engine(&self) -> Vec<String> {
        self.b
            .with_engine(&self.space, "device-B", |engine| {
                let text = |id: &str| engine.read_block_content(id).expect("read").expect("held");
                let mut roots = engine.children_ordered_block_ids(None).expect("roots");
                roots.sort_by_key(|id| text(id));
                let mut lines = Vec::new();
                let mut pending: Vec<(String, usize, bool)> =
                    roots.into_iter().rev().map(|id| (id, 0, false)).collect();
                while let Some((id, depth, under_trashed)) = pending.pop() {
                    let trashed =
                        under_trashed || engine.read_deleted_at(&id).expect("read").is_some();
                    lines.push(line(depth, &text(&id), &id, trashed));
                    let kids = engine.children_ordered_block_ids(Some(&id)).expect("kids");
                    pending.extend(kids.into_iter().rev().map(|kid| (kid, depth + 1, trashed)));
                }
                lines
            })
            .expect("with_engine")
    }

    /// B's rows and B's engine both hold exactly `outline`, and nothing waits.
    async fn assert_holds(&self, outline: &[&str]) {
        assert_eq!(self.rows().await, outline, "B's rows");
        assert_eq!(self.engine(), outline, "B's engine");
        let unsaved = agaric_engine::loro::delta::saved_engine_divergences(&self.pool, &self.b)
            .await
            .expect("read the saved rows");
        assert_eq!(unsaved, [""; 0], "a restart rebuilds B's engine as it is");
        assert_eq!(self.deferred().await, Vec::<String>::new(), "nothing waits");
    }
}

fn line(depth: usize, content: &str, id: &str, trashed: bool) -> String {
    let tail = id.strip_prefix("01HZ0000000000000000").unwrap_or("new");
    let trashed = if trashed { ", trashed" } else { "" };
    format!("{}{content} [{tail}]{trashed}", "  ".repeat(depth))
}

/// The ids of `ids`, sorted, as [`line`] names them.
fn tails(ids: &[agaric_core::ulid::BlockId]) -> Vec<&str> {
    let mut tails: Vec<&str> = ids
        .iter()
        .map(|id| {
            id.as_str()
                .strip_prefix("01HZ0000000000000000")
                .unwrap_or("new")
        })
        .collect();
    tails.sort_unstable();
    tails
}

fn titles(swept: &Swept) -> Vec<&str> {
    swept.kept.iter().map(|page| page.title.as_str()).collect()
}

const UNTOUCHED_ERRANDS: &str = "Errands [KEEPQ3]";
const UNTOUCHED_LATER: [&str; 3] = ["Later [KEEPV4]", "  call [KEEPM5]", "    back [KEEPM6]"];

/// A block written under a page while its purge waited is text the purging
/// device never saw. The sweep purges the page and keeps the block, with what
/// it holds, in the Trash under a page with the old title.
#[tokio::test]
async fn a_block_created_under_a_page_awaiting_its_purge_is_kept_in_the_trash() {
    let dev = b_awaits_the_purge_of(&[PAGE]).await;
    dev.create(NEW, "content", "eggs, written here", PAGE).await;
    dev.create(NEW_KID, "content", "brown ones", NEW).await;

    let swept = dev.sweep().await;

    assert_eq!(tails(&swept.purged), ["KEEPG2", "KEEPK1", "KEEPP0"]);
    assert_eq!(titles(&swept), ["Groceries"]);
    assert_eq!(tails(&swept.changed), ["KEEPN7", "KEEPN8", "new"]);
    dev.assert_holds(&[
        UNTOUCHED_ERRANDS,
        "Groceries [new], trashed",
        "  eggs, written here [KEEPN7], trashed",
        "    brown ones [KEEPN8], trashed",
        UNTOUCHED_LATER[0],
        UNTOUCHED_LATER[1],
        UNTOUCHED_LATER[2],
    ])
    .await;
}

/// A page written under the purged one is kept as a page, with its blocks.
#[tokio::test]
async fn a_page_created_under_a_page_awaiting_its_purge_is_kept_with_its_blocks() {
    let dev = b_awaits_the_purge_of(&[PAGE, LIVE]).await;
    dev.create(NEW_PAGE, "page", "Recipes", PAGE).await;
    dev.create(NEW, "content", "flour", NEW_PAGE).await;

    let swept = dev.sweep().await;

    assert_eq!(titles(&swept), ["Groceries"]);
    dev.assert_holds(&[
        UNTOUCHED_ERRANDS,
        "Groceries [new], trashed",
        "  Recipes [KEEPN9], trashed",
        "    flour [KEEPN7], trashed",
    ])
    .await;
}

/// A block with no text anywhere under it holds nothing to keep: it is purged
/// with the page.
#[tokio::test]
async fn a_block_created_with_no_text_is_purged_with_the_page() {
    let dev = b_awaits_the_purge_of(&[PAGE, LIVE]).await;
    dev.create(NEW, "content", "", PAGE).await;
    dev.create(NEW_KID, "content", "  \n", NEW).await;

    let swept = dev.sweep().await;

    assert_eq!(
        tails(&swept.purged),
        [
            "KEEPG2", "KEEPK1", "KEEPM5", "KEEPM6", "KEEPN7", "KEEPN8", "KEEPP0", "KEEPV4"
        ]
    );
    assert_eq!(titles(&swept), Vec::<&str>::new());
    dev.assert_holds(&[UNTOUCHED_ERRANDS]).await;
}

/// A block an engine holds was moved under the purged page, and the move
/// reached no engine. It goes back where its engine has it, with the blocks it
/// holds, and none of it to the Trash.
#[tokio::test]
async fn a_block_moved_under_a_page_awaiting_its_purge_goes_back_where_its_engine_has_it() {
    let dev = b_awaits_the_purge_of(&[PAGE]).await;
    dev.move_under(CALL, KID).await;
    assert_eq!(
        dev.rows().await[1..5],
        [
            "Groceries [KEEPP0]",
            "  milk [KEEPK1]",
            "    oat [KEEPG2]",
            "    call [KEEPM5]"
        ],
        "precondition: the move shows in SQL"
    );

    let swept = dev.sweep().await;

    assert_eq!(tails(&swept.purged), ["KEEPG2", "KEEPK1", "KEEPP0"]);
    assert_eq!(titles(&swept), Vec::<&str>::new());
    assert_eq!(tails(&swept.changed), ["KEEPM5"]);
    dev.assert_holds(&[
        UNTOUCHED_ERRANDS,
        UNTOUCHED_LATER[0],
        UNTOUCHED_LATER[1],
        UNTOUCHED_LATER[2],
    ])
    .await;
}

/// The page the moved block came from went to the Trash meanwhile: a peer
/// deleted it, and the import found no row under it to take along. Put back,
/// the block joins that page in the Trash, as one deletion.
#[tokio::test]
async fn a_moved_block_goes_back_under_a_page_trashed_since_and_into_the_trash_with_it() {
    let dev = b_awaits_the_purge_of(&[PAGE]).await;
    dev.move_under(CALL, PAGE).await;
    dev.b
        .seed(&dev.space, "device-B", |engine| {
            engine.apply_delete_block(LIVE, "1700000000000")
        })
        .expect("the engine trashes the page");
    sqlx::query("UPDATE blocks SET deleted_at = 1700000000000 WHERE id = ?")
        .bind(LIVE)
        .execute(&dev.pool)
        .await
        .expect("and so does SQL");

    dev.sweep().await;

    dev.assert_holds(&[
        UNTOUCHED_ERRANDS,
        "Later [KEEPV4], trashed",
        "  call [KEEPM5], trashed",
        "    back [KEEPM6], trashed",
    ])
    .await;
    let deleted: Vec<i64> =
        sqlx::query_scalar("SELECT DISTINCT deleted_at FROM blocks WHERE id IN (?, ?, ?)")
            .bind(LIVE)
            .bind(CALL)
            .bind(BACK)
            .fetch_all(&dev.pool)
            .await
            .expect("read deleted_at");
    assert_eq!(
        deleted,
        [1_700_000_000_000],
        "one deletion, restored as one"
    );
}

/// A block moved under one written there goes back too; the written one is
/// kept without it.
#[tokio::test]
async fn a_block_moved_under_a_created_one_goes_back_and_the_created_one_is_kept() {
    let dev = b_awaits_the_purge_of(&[PAGE]).await;
    dev.create(NEW, "content", "eggs", PAGE).await;
    dev.move_under(CALL, NEW).await;

    let swept = dev.sweep().await;

    assert_eq!(tails(&swept.changed), ["KEEPM5", "KEEPN7", "new"]);
    dev.assert_holds(&[
        UNTOUCHED_ERRANDS,
        "Groceries [new], trashed",
        "  eggs [KEEPN7], trashed",
        UNTOUCHED_LATER[0],
        UNTOUCHED_LATER[1],
        UNTOUCHED_LATER[2],
    ])
    .await;
}

/// A page whose blocks cannot be kept stays, with the row that waits for it,
/// and the sweep purges the rest. The next sweep that can keep them does.
#[tokio::test]
async fn a_page_whose_blocks_cannot_be_kept_waits_and_the_rest_is_purged() {
    let dev = b_awaits_the_purge_of(&[PAGE, OTHER]).await;
    dev.create(NEW, "content", "eggs", PAGE).await;
    dev.create(NEW_KID, "content", "stamps", OTHER).await;
    // No engine to keep "stamps" in: its page has lost its space.
    sqlx::query("UPDATE blocks SET space_id = NULL WHERE id IN (?, ?)")
        .bind(OTHER)
        .bind(NEW_KID)
        .execute(&dev.pool)
        .await
        .expect("unset the space");

    let swept = dev.sweep().await;

    assert_eq!(tails(&swept.purged), ["KEEPG2", "KEEPK1", "KEEPP0"]);
    assert_eq!(titles(&swept), ["Groceries"]);
    assert_eq!(
        dev.rows().await,
        [
            "Errands [KEEPQ3]",
            "  stamps [KEEPN8]",
            "Groceries [new], trashed",
            "  eggs [KEEPN7], trashed",
            UNTOUCHED_LATER[0],
            UNTOUCHED_LATER[1],
            UNTOUCHED_LATER[2],
        ]
    );
    assert_eq!(dev.deferred().await, [OTHER]);

    sqlx::query("UPDATE blocks SET space_id = ? WHERE id IN (?, ?)")
        .bind(SPACE)
        .bind(OTHER)
        .bind(NEW_KID)
        .execute(&dev.pool)
        .await
        .expect("the space is back");
    let swept = dev.sweep().await;

    assert_eq!(tails(&swept.purged), ["KEEPQ3"]);
    assert_eq!(titles(&swept), ["Errands"]);
    dev.assert_holds(&[
        "Errands [new], trashed",
        "  stamps [KEEPN8], trashed",
        "Groceries [new], trashed",
        "  eggs [KEEPN7], trashed",
        UNTOUCHED_LATER[0],
        UNTOUCHED_LATER[1],
        UNTOUCHED_LATER[2],
    ])
    .await;
}

/// One block was purged alone and edited here since: it is kept, under a page
/// its own text titles, and the page it was on is untouched.
#[tokio::test]
async fn a_single_block_edited_while_its_purge_waited_is_kept_in_the_trash() {
    let dev = b_awaits_the_purge_of(&[GRAND]).await;
    dev.edit(GRAND, "oat milk, barista\nthe blue carton").await;

    let swept = dev.sweep().await;

    assert_eq!(tails(&swept.purged), Vec::<&str>::new());
    assert_eq!(titles(&swept), ["oat milk, barista"]);
    assert_eq!(tails(&swept.changed), ["KEEPG2", "new"]);
    dev.assert_holds(&[
        UNTOUCHED_ERRANDS,
        "Groceries [KEEPP0]",
        "  milk [KEEPK1]",
        UNTOUCHED_LATER[0],
        UNTOUCHED_LATER[1],
        UNTOUCHED_LATER[2],
        "oat milk, barista [new], trashed",
        "  oat milk, barista\nthe blue carton [KEEPG2], trashed",
    ])
    .await;
}

/// Of a purged page's blocks the sweep keeps exactly the edited one: the page
/// and the block under the edited one are purged.
#[tokio::test]
async fn a_block_edited_on_a_page_awaiting_its_purge_is_kept_and_the_rest_is_purged() {
    let dev = b_awaits_the_purge_of(&[PAGE, LIVE]).await;
    dev.edit(KID, "milk, two bottles").await;

    let swept = dev.sweep().await;

    assert_eq!(
        tails(&swept.purged),
        ["KEEPG2", "KEEPM5", "KEEPM6", "KEEPP0", "KEEPV4"]
    );
    assert_eq!(titles(&swept), ["Groceries"]);
    dev.assert_holds(&[
        UNTOUCHED_ERRANDS,
        "Groceries [new], trashed",
        "  milk, two bottles [KEEPK1], trashed",
    ])
    .await;
}

/// A renamed page is kept as itself, in the Trash, whether or not it holds
/// anything; its blocks that were not edited are purged.
#[tokio::test]
async fn a_page_renamed_while_its_purge_waited_is_kept_as_itself() {
    let dev = b_awaits_the_purge_of(&[PAGE, OTHER, LIVE]).await;
    dev.edit(PAGE, "Shopping").await;
    dev.edit(OTHER, "Errands, Friday").await;

    let swept = dev.sweep().await;

    assert_eq!(
        tails(&swept.purged),
        ["KEEPG2", "KEEPK1", "KEEPM5", "KEEPM6", "KEEPV4"]
    );
    assert_eq!(titles(&swept), ["Shopping", "Errands, Friday"]);
    dev.assert_holds(&[
        "Errands, Friday [KEEPQ3], trashed",
        "Shopping [KEEPP0], trashed",
    ])
    .await;
}

/// Every block of the page was edited: the page is kept whole, as it is.
#[tokio::test]
async fn a_page_whose_every_block_was_edited_is_kept_whole() {
    let dev = b_awaits_the_purge_of(&[PAGE, LIVE]).await;
    dev.edit(PAGE, "Shopping").await;
    dev.edit(KID, "milk, two bottles").await;
    dev.edit(GRAND, "oat, one").await;

    let swept = dev.sweep().await;

    assert_eq!(tails(&swept.purged), ["KEEPM5", "KEEPM6", "KEEPV4"]);
    assert_eq!(titles(&swept), ["Shopping"]);
    dev.assert_holds(&[
        UNTOUCHED_ERRANDS,
        "Shopping [KEEPP0], trashed",
        "  milk, two bottles [KEEPK1], trashed",
        "    oat, one [KEEPG2], trashed",
    ])
    .await;
}

/// An edited block whose parent is purged moves up to the kept page above it,
/// and a block written on that page stays on it.
#[tokio::test]
async fn an_edited_block_under_a_purged_one_moves_up_to_the_kept_page() {
    let dev = b_awaits_the_purge_of(&[PAGE, LIVE]).await;
    dev.edit(PAGE, "Shopping").await;
    dev.edit(GRAND, "oat, one").await;
    dev.create(NEW, "content", "eggs", PAGE).await;

    let swept = dev.sweep().await;

    assert_eq!(
        tails(&swept.purged),
        ["KEEPK1", "KEEPM5", "KEEPM6", "KEEPV4"]
    );
    assert_eq!(titles(&swept), ["Shopping"]);
    assert_eq!(dev.deferred().await, Vec::<String>::new());
    let mut rows = dev.rows().await;
    rows[2..].sort_unstable();
    assert_eq!(
        rows,
        [
            UNTOUCHED_ERRANDS,
            "Shopping [KEEPP0], trashed",
            "  eggs [KEEPN7], trashed",
            "  oat, one [KEEPG2], trashed",
        ]
    );
    let mut engine = dev.engine();
    engine[2..].sort_unstable();
    assert_eq!(engine, rows, "B's engine holds what its rows show");
}

/// An edit that left no text leaves nothing to keep.
#[tokio::test]
async fn a_block_edited_down_to_nothing_is_purged() {
    let dev = b_awaits_the_purge_of(&[PAGE, LIVE]).await;
    dev.edit(KID, " ").await;

    let swept = dev.sweep().await;

    assert_eq!(
        tails(&swept.purged),
        ["KEEPG2", "KEEPK1", "KEEPM5", "KEEPM6", "KEEPP0", "KEEPV4"]
    );
    assert_eq!(titles(&swept), Vec::<&str>::new());
    dev.assert_holds(&[UNTOUCHED_ERRANDS]).await;
}

/// A block left with no text is kept for the tag it was given: a tag is as
/// much to keep as a line.
#[tokio::test]
async fn a_block_with_no_text_is_kept_for_its_tag() {
    let dev = b_awaits_the_purge_of(&[PAGE, LIVE]).await;
    dev.edit(KID, " ").await;
    dev.tag(KID).await;

    let swept = dev.sweep().await;

    assert_eq!(
        tails(&swept.purged),
        ["KEEPG2", "KEEPM5", "KEEPM6", "KEEPP0", "KEEPV4"]
    );
    assert_eq!(titles(&swept), ["Groceries"]);
}

/// B tagged the block before the purge reached it, and A purged the page
/// without having seen the tag: the import marks the block, so the sweep keeps
/// it.
#[tokio::test]
async fn a_block_tagged_before_its_purge_arrived_is_kept() {
    let dev = b_writes_then_awaits_the_purge_of(&[PAGE], async |dev| {
        dev.tag(KID).await;
        dev.b
            .for_space(&dev.space, "device-B")
            .expect("for_space")
            .engine_mut()
            .apply_add_tag(KID, TAG)
            .expect("tag it in the doc");
    })
    .await;

    let swept = dev.sweep().await;

    assert_eq!(tails(&swept.purged), ["KEEPG2", "KEEPP0"]);
    assert_eq!(titles(&swept), ["Groceries"]);
}

/// B rewrote the block before the purge reached it, and A purged the page
/// without having seen the text: the import marks the block, so the sweep
/// keeps it.
#[tokio::test]
async fn a_block_edited_before_its_purge_arrived_is_kept() {
    let dev = b_writes_then_awaits_the_purge_of(&[PAGE], async |dev| {
        sqlx::query("UPDATE blocks SET content = 'milk, two bottles' WHERE id = ?")
            .bind(KID)
            .execute(&dev.pool)
            .await
            .expect("edit the row");
        dev.b
            .for_space(&dev.space, "device-B")
            .expect("for_space")
            .engine_mut()
            .apply_edit_content(KID, 0, 4, "milk, two bottles")
            .expect("edit it in the doc");
    })
    .await;

    let swept = dev.sweep().await;

    assert_eq!(tails(&swept.purged), ["KEEPG2", "KEEPP0"]);
    assert_eq!(titles(&swept), ["Groceries"]);
}
