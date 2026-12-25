//! Local writes on a block whose purge waits for the sweep.
//!
//! An import that brings a purge takes the block out of its doc and leaves its
//! rows for the sweep that ends the pull (Pass D). A pull that never ends
//! leaves the page on screen, and a local command on it finds no engine node
//! and writes SQL alone.
//!
//! The sweep keeps what the purging device never saw, as
//! `agaric_engine::loro::engine::keep` does for text written before the
//! import:
//!
//! * A block created under a purged one, which no engine holds, goes to the
//!   Trash under a page with the purged page's title, in SQL and in its
//!   space's engine.
//! * A purged block edited since (`sync_deferred_purges.edited`) goes there
//!   too, with its id. An edited page is its own Trash page.
//! * A block an engine holds was moved under the purged one, and the move
//!   reached no engine: it goes back where its engine has it.
//!
//! A kept block with no text anywhere under it is purged with the page, as
//! `keep` leaves one. A purged block whose strays cannot be rescued stays,
//! with the rows above it, for the next sweep; the rest of the sweep goes on.

use std::collections::{BTreeMap, HashMap, HashSet};

use agaric_core::error::AppError;
use agaric_core::ulid::BlockId;
use agaric_engine::apply::loro_apply::{
    EngineWrite, SeedRank, hydrate_page_subtree_into_engine, place_page,
};
use agaric_engine::loro::doc_key::doc_of;
use agaric_engine::loro::engine::{BlockSnapshot, KeptLocalText};
use agaric_engine::loro::projection::project_block_full_to_sql;
use agaric_engine::loro::registry::LoroEngineRegistry;
use agaric_store::space::SpaceId;
use sqlx::{Acquire, SqliteConnection};

/// What [`rescue_strays`] did ahead of the purge.
#[derive(Default)]
pub(super) struct Rescued {
    /// The blocks whose rows it rewrote, for the caller's cache fan-out.
    pub changed: Vec<BlockId>,
    /// The Trash pages it made, each with the space whose engine
    /// [`seed_kept_page`] seeds it into once the purge has run.
    pub kept: Vec<(KeptLocalText, SpaceId)>,
    /// The deferred ids to leave for the next sweep: a stray that could not
    /// be rescued, and the rows above it.
    pub left: HashSet<String>,
    /// Kept blocks with no text under them: purged with the rest.
    pub textless: Vec<String>,
}

/// A deferred block's row, as far as finding what lies above it needs.
struct Deferred {
    parent_id: Option<String>,
    page_id: Option<String>,
    is_page: bool,
}

/// The top of what a rescue keeps or puts back: a row outside the purge set
/// whose parent is in it, or an edited block under no purged one.
struct Stray {
    id: String,
    parent_id: Option<String>,
}

/// Rescue every stray of `purging` and every block of `edited`, which
/// together are the deferred blocks no engine holds. Runs in the sweep's
/// transaction, before the purge of `purging`.
pub(super) async fn rescue_strays(
    tx: &mut SqliteConnection,
    registry: &LoroEngineRegistry,
    device_id: &str,
    purging: &[&str],
    edited: &[&str],
) -> Result<Rescued, AppError> {
    let mut rescued = Rescued::default();
    let purging_json = serde_json::to_string(purging)?;
    let edited_json = serde_json::to_string(edited)?;
    let strays = strays_of(tx, registry, purging, &purging_json, &edited_json).await?;
    if strays.is_empty() {
        return Ok(rescued);
    }
    let deferred = deferred_rows(tx, &purging_json, &edited_json).await?;

    // One Trash page per purged page, in a stable order.
    let mut by_origin: BTreeMap<&str, Vec<&Stray>> = BTreeMap::new();
    for stray in &strays {
        by_origin
            .entry(origin_of(&deferred, stray))
            .or_default()
            .push(stray);
    }
    for (origin, strays) in by_origin {
        // A savepoint of its own: a page that cannot be kept rolls back alone.
        let mut savepoint = tx.begin().await?;
        let mut under = Rescued::default();
        match rescue_under(
            &mut savepoint,
            (registry, device_id),
            origin,
            &strays,
            &purging_json,
            &mut under,
        )
        .await
        {
            Ok(()) => {
                savepoint.commit().await?;
                rescued.changed.append(&mut under.changed);
                rescued.kept.append(&mut under.kept);
                rescued.textless.append(&mut under.textless);
            }
            Err(err) => {
                savepoint.rollback().await?;
                tracing::warn!(
                    origin,
                    error = %err,
                    "a block written under a purged one could not be kept; the purge of \
                     the blocks above it waits for the next pull"
                );
                for stray in strays {
                    leave_rows_above(&deferred, stray, &mut rescued.left);
                }
            }
        }
    }
    Ok(rescued)
}

/// The rows [`rescue_strays`] rescues from: outside the purge set with a
/// parent in it, or edited. An edited block under another kept one is left
/// out: it goes with that one.
async fn strays_of(
    tx: &mut SqliteConnection,
    registry: &LoroEngineRegistry,
    purging: &[&str],
    purging_json: &str,
    edited_json: &str,
) -> Result<Vec<Stray>, AppError> {
    let mut strays = sqlx::query_as!(
        Stray,
        r#"SELECT id AS "id!", parent_id FROM blocks
           WHERE id NOT IN (SELECT value FROM json_each(?1))
             AND (parent_id IN (SELECT value FROM json_each(?1))
                  OR id IN (SELECT value FROM json_each(?2)))
           ORDER BY id"#,
        purging_json,
        edited_json,
    )
    .fetch_all(&mut *tx)
    .await?;
    let purging: HashSet<&str> = purging.iter().copied().collect();
    strays.retain(|stray| match stray.parent_id.as_deref() {
        None => true,
        Some(parent) => purging.contains(parent) || !registry.docs_containing(parent).is_empty(),
    });
    Ok(strays)
}

/// Every deferred block's row, purged or edited, by id.
async fn deferred_rows(
    tx: &mut SqliteConnection,
    purging_json: &str,
    edited_json: &str,
) -> Result<HashMap<String, Deferred>, AppError> {
    let rows = sqlx::query!(
        r#"SELECT id AS "id!", parent_id, page_id, block_type = 'page' AS "is_page!: bool"
           FROM blocks WHERE id IN (SELECT value FROM json_each(?1))
                          OR id IN (SELECT value FROM json_each(?2))"#,
        purging_json,
        edited_json,
    )
    .fetch_all(&mut *tx)
    .await?;
    Ok(rows
        .into_iter()
        .map(|row| {
            let deferred = Deferred {
                parent_id: row.parent_id,
                page_id: row.page_id,
                is_page: row.is_page,
            };
            (row.id, deferred)
        })
        .collect())
}

/// The deferred block `stray` is kept for: the nearest page above it among
/// the deferred blocks, or the top of that chain when no page lies between.
/// An edited block under no deferred one is its own.
fn origin_of<'a>(deferred: &'a HashMap<String, Deferred>, stray: &'a Stray) -> &'a str {
    let among = |id: Option<&str>| Some(deferred.get_key_value(id?)?.0.as_str());
    let mut top = stray.id.as_str();
    let mut above = among(stray.parent_id.as_deref());
    // depth<100: the bound every walk over `blocks` has.
    for _ in 0..100 {
        let Some(parent) = above else { break };
        top = parent;
        if deferred[parent].is_page {
            break;
        }
        above = among(deferred[parent].parent_id.as_deref());
    }
    top
}

/// `stray` stays where it is, so every deferred row a surviving row
/// references has to stay too: its parents and their pages upward.
fn leave_rows_above(
    deferred: &HashMap<String, Deferred>,
    stray: &Stray,
    left: &mut HashSet<String>,
) {
    let mut pending = vec![stray.id.clone()];
    pending.extend(stray.parent_id.clone());
    while let Some(id) = pending.pop() {
        let Some(row) = deferred.get(&id) else {
            continue;
        };
        if left.insert(id) {
            pending.extend(row.parent_id.iter().chain(&row.page_id).cloned());
        }
    }
}

/// Rescue `strays`, the rows kept for `origin`.
async fn rescue_under(
    tx: &mut SqliteConnection,
    (registry, device_id): (&LoroEngineRegistry, &str),
    origin: &str,
    strays: &[&Stray],
    purging_json: &str,
    rescued: &mut Rescued,
) -> Result<(), AppError> {
    let mut roots = Vec::new();
    for stray in strays {
        if put_back_if_held(tx, registry, device_id, &stray.id).await? {
            rescued.changed.push(BlockId::from_trusted(&stray.id));
            continue;
        }
        // What stays under a created block: its subtree, short of the rows the
        // purge takes and of the blocks an engine holds, which were moved in
        // after the create and go back.
        let subtree = sqlx::query!(
            r#"WITH RECURSIVE below(id, parent_id, content, depth) AS (
                   SELECT id, parent_id, content, 0 FROM blocks WHERE id = ?1
                   UNION ALL
                   SELECT b.id, b.parent_id, b.content, below.depth + 1 FROM blocks b
                     JOIN below ON b.parent_id = below.id
                    WHERE below.depth < 100
                      AND b.id NOT IN (SELECT value FROM json_each(?2))
               )
               SELECT id AS "id!", parent_id, content,
                      EXISTS (SELECT 1 FROM block_tags WHERE block_id = below.id)
                          OR EXISTS (SELECT 1 FROM attachments WHERE block_id = below.id)
                          AS "tagged_or_filed!: bool"
                 FROM below ORDER BY depth, id"#,
            stray.id,
            purging_json,
        )
        .fetch_all(&mut *tx)
        .await?;
        let mut gone: HashSet<&str> = HashSet::new();
        let mut staying = Vec::new();
        let mut has_text = false;
        for row in &subtree {
            let under_gone = row.parent_id.as_deref().is_some_and(|p| gone.contains(p));
            if under_gone {
                gone.insert(&row.id);
            } else if row.id != stray.id
                && put_back_if_held(tx, registry, device_id, &row.id).await?
            {
                gone.insert(&row.id);
                rescued.changed.push(BlockId::from_trusted(&row.id));
            } else {
                // A tag or a file is as much to keep as a line of text.
                has_text |= row.tagged_or_filed
                    || first_line(row.content.as_deref().unwrap_or_default()).is_some();
                staying.push(row.id.clone());
            }
        }
        if has_text {
            roots.push(stray.id.as_str());
        } else {
            rescued.textless.append(&mut staying);
        }
    }
    if roots.is_empty() {
        return Ok(());
    }
    let (page, space_id) = keep_in_trash(tx, registry, origin, &roots).await?;
    rescued.changed.extend(
        agaric_engine::loro::projection::project_delete_block_to_sql(
            &mut *tx,
            page.page_id.as_str(),
            agaric_store::db::now_ms(),
        )
        .await?
        .iter()
        .map(|id| BlockId::from_trusted(id)),
    );
    agaric_store::tag_inheritance::remove_subtree_inherited(&mut *tx, page.page_id.as_str())
        .await?;
    rescued.kept.push((page, space_id));
    Ok(())
}

/// Put `id` back where its engine has it, when an engine holds it: its
/// parent, its rank among the siblings there, its page, and the tombstone of
/// a block it now sits under. `false` when no engine holds it.
async fn put_back_if_held(
    tx: &mut SqliteConnection,
    registry: &LoroEngineRegistry,
    device_id: &str,
    id: &str,
) -> Result<bool, AppError> {
    use agaric_engine::loro::projection::{
        reproject_block_deleted_at_from_engine, reproject_dense_positions,
    };

    let Some(doc_key) = registry.docs_containing(id).into_iter().next() else {
        return Ok(false);
    };
    let (snapshot, deleted_at, siblings) =
        registry.with_engine(&doc_key, device_id, |engine| {
            let snapshot = engine.read_block(id)?;
            let parent_id = snapshot.as_ref().and_then(|s| s.parent_id.as_deref());
            let siblings = engine.children_ordered_block_ids(parent_id)?;
            Ok::<_, AppError>((snapshot, engine.read_deleted_at(id)?, siblings))
        })??;
    let block_id = BlockId::from_trusted(id);
    project_block_full_to_sql(&mut *tx, doc_key.space(), &block_id, snapshot.as_ref()).await?;
    reproject_dense_positions(&mut *tx, &siblings).await?;
    agaric_store::block_descendants::rederive_page_and_space_ids(&mut *tx, id).await?;
    reproject_block_deleted_at_from_engine(&mut *tx, &block_id, deleted_at.as_deref()).await?;
    agaric_store::tag_inheritance::recompute_subtree_inheritance(&mut *tx, id).await?;
    Ok(true)
}

/// Move `roots`, rows no engine holds, under a new page titled as `origin`
/// is; an edited page among them is that page, where it is. Returns the page
/// and the space of `origin`, whose engine takes the page once the purge has
/// run.
async fn keep_in_trash(
    tx: &mut SqliteConnection,
    registry: &LoroEngineRegistry,
    origin: &str,
    roots: &[&str],
) -> Result<(KeptLocalText, SpaceId), AppError> {
    let space_id =
        agaric_store::space::resolve_block_space(&mut *tx, &BlockId::from_trusted(origin))
            .await?
            .filter(|space_id| registry.doc_keys().contains(&doc_of(space_id)))
            .ok_or_else(|| {
                AppError::validation(format!("no engine holds the space of purged {origin}"))
            })?;
    let origin_row = kept_row(tx, origin).await?;
    let mut root_rows = Vec::with_capacity(roots.len());
    for root in roots {
        root_rows.push(kept_row(tx, root).await?);
    }
    // A root has text under it, which a title can do without.
    let title = std::iter::once(&origin_row)
        .chain(&root_rows)
        .find_map(|row| first_line(&row.content))
        .unwrap_or_default();

    let page_id = if origin_row.block_type == "page" && roots.contains(&origin) {
        BlockId::from_trusted(origin)
    } else {
        let page_id = BlockId::new();
        let position = sqlx::query_scalar!(
            r#"SELECT COALESCE(MAX(position), 0) + 1 AS "next!: i64" FROM blocks
               WHERE parent_id IS NULL"#
        )
        .fetch_one(&mut *tx)
        .await?;
        let page = BlockSnapshot {
            block_id: page_id.as_str().to_owned(),
            block_type: "page".to_owned(),
            content: title.clone(),
            parent_id: None,
            position,
        };
        project_block_full_to_sql(&mut *tx, &space_id, &page_id, Some(&page)).await?;
        page_id
    };
    let page = page_id.as_str();
    let moved = roots
        .iter()
        .zip(root_rows)
        .filter(|(root, _)| **root != page);
    for (position, (root, row)) in (1_i64..).zip(moved) {
        let under_page = BlockSnapshot {
            block_id: (*root).to_owned(),
            block_type: row.block_type,
            content: row.content,
            parent_id: Some(page.to_owned()),
            position,
        };
        let root = BlockId::from_trusted(root);
        project_block_full_to_sql(&mut *tx, &space_id, &root, Some(&under_page)).await?;
    }
    agaric_store::block_descendants::rederive_page_and_space_ids(&mut *tx, page).await?;
    Ok((KeptLocalText { page_id, title }, space_id))
}

/// What [`keep_in_trash`] reads of a row it titles the page from or moves.
struct KeptRow {
    block_type: String,
    content: String,
}

async fn kept_row(tx: &mut SqliteConnection, id: &str) -> Result<KeptRow, AppError> {
    Ok(sqlx::query_as!(
        KeptRow,
        r#"SELECT block_type, COALESCE(content, '') AS "content!" FROM blocks WHERE id = ?"#,
        id,
    )
    .fetch_one(&mut *tx)
    .await?)
}

/// The first line of `text` that is not blank.
fn first_line(text: &str) -> Option<String> {
    text.lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(str::to_owned)
}

/// Seed a kept page, and each page under it, with their blocks into its
/// space's engine. Runs after the purge, so it seeds no row the purge took.
/// The caller armed `engines`' log and saves what this adds.
pub(super) async fn seed_kept_page(
    tx: &mut SqliteConnection,
    engines: EngineWrite<'_>,
    device_id: &str,
    page: &KeptLocalText,
    space_id: &SpaceId,
) -> Result<(), AppError> {
    let page_id = page.page_id.as_str();
    // A walk over one page stops before a page nested in it.
    let pages = sqlx::query_scalar!(
        r#"WITH RECURSIVE below(id, block_type, depth) AS (
               SELECT id, block_type, 0 FROM blocks WHERE id = ?
               UNION ALL
               SELECT b.id, b.block_type, below.depth + 1 FROM blocks b
                 JOIN below ON b.parent_id = below.id
                WHERE below.depth < 100
           )
           SELECT id AS "id!" FROM below WHERE block_type = 'page' ORDER BY depth, id"#,
        page_id,
    )
    .fetch_all(&mut *tx)
    .await?;
    for page in pages {
        let page = BlockId::from_trusted(&page);
        hydrate_page_subtree_into_engine(
            &mut *tx,
            engines,
            device_id,
            &page,
            &doc_of(space_id),
            SeedRank::Stamp,
            None,
        )
        .await?;
        place_page(engines, device_id, &page, space_id, 0)?;
    }
    Ok(())
}
