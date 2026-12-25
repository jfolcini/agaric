//! The space Tauri commands: `list_spaces`, `create_page_in_space`,
//! `create_space`.
//!
//! A "space" is a page block marked with `is_space = "true"`. This
//! module hosts the space-related Tauri commands:
//!
//! * [`list_spaces`] — read-only — returns every live
//!   space block as a lightweight `{ id, name }` shape for the sidebar
//!   `SpaceSwitcher`. Ordering is alphabetical by name.
//! * [`create_page_in_space`] — atomic page-create-and-assign-to-space.
//!   Emits a `CreateBlock` op plus a `SetProperty(key = "space",
//!   value_ref = <space_id>)` op inside a single `BEGIN IMMEDIATE`
//!   transaction so a page never exists without a space property.
//! * [`resolve_page_title`] — read-only — what a create of one title comes
//!   to: the page that already holds it, or the title a new page takes.
//! * [`create_space`] — atomic create-new-space. Emits a `CreateBlock`
//!   (block_type = "page", content = name) op plus a
//!   `SetProperty(is_space = "true")` op (and an optional
//!   `SetProperty(accent_color = …)`) inside a single `BEGIN IMMEDIATE`
//!   transaction so a space block never appears in the op log without
//!   its `is_space` flag.

use serde::{Deserialize, Serialize};
use specta::Type;
use sqlx::SqlitePool;
use tauri::State;
use tracing::instrument;

use crate::commands::tag_defaults::commit_with_tag_defaults;
use crate::commands::{create_block_in_tx, set_property_in_tx};
use crate::db::{CommandTx, ReadPool, WriteCtx};
use crate::materializer::Materializer;
use agaric_core::error::{AppError, ValidationCode};
use agaric_core::ulid::BlockId;
use agaric_engine::apply::loro_apply::hydrate_space_block_into_own_engine;
use agaric_store::space::{SpaceId, SpaceScope};

use super::sanitize_internal_error;

/// A space row returned by [`list_spaces_inner`] — the pieces the
/// frontend needs to render the switcher (ULID + display name) plus
/// The visual-identity surface (`accent_color`).
///
/// `accent_color` carries the free-form palette token (e.g.
/// `accent-emerald`, `accent-blue`) stored under
/// `block_properties(key='accent_color', value_text=…)`. `None` means
/// the space has no explicit accent — the frontend falls back to the
/// brand default. Joined via LEFT JOIN so an unset accent never hides
/// the row.
#[derive(Serialize, Deserialize, Type, Clone, Debug)]
pub struct SpaceRow {
    pub id: String,
    pub name: String,
    /// Accent palette token, or `None` if unset.
    pub accent_color: Option<String>,
}

/// Return every space block (live, non-conflict) as a
/// `{ id, name, accent_color }` row, ordered alphabetically by name.
///
/// A space is identified by the presence of a `block_properties` row
/// with `key = 'is_space'` and `value_text = 'true'`. The `content`
/// column on the block row is the user-facing name.
///
/// The optional `accent_color` property is pulled in via a
/// LEFT JOIN on `block_properties` so spaces without an explicit
/// accent token still surface (with `accent_color = None`).
#[instrument(skip(pool), err(level = "info"))]
pub async fn list_spaces_inner(pool: &SqlitePool) -> Result<Vec<SpaceRow>, AppError> {
    let rows = sqlx::query_as!(
        SpaceRow,
        r#"SELECT
               b.id as "id!: String",
               COALESCE(b.content, '') as "name!: String",
               accent.value_text as "accent_color: String"
           FROM blocks b
           INNER JOIN block_properties p
               ON p.block_id = b.id
              AND p.key = 'is_space'
              AND p.value_text = 'true'
           LEFT JOIN block_properties accent
               ON accent.block_id = b.id
              AND accent.key = 'accent_color'
           WHERE b.deleted_at IS NULL
           ORDER BY COALESCE(b.content, '') ASC, b.id ASC"#,
    )
    .fetch_all(pool)
    .await?;
    Ok(rows)
}

/// Tauri command: list every space. Delegates to [`list_spaces_inner`].
#[tauri::command]
#[specta::specta]
pub async fn list_spaces(pool: State<'_, ReadPool>) -> Result<Vec<SpaceRow>, AppError> {
    list_spaces_inner(&pool.0)
        .await
        .map_err(sanitize_internal_error)
}

/// A space row returned by [`list_spaces_registry_inner`] — the MCP
/// `list_spaces` tool's wire shape. `is_default` marks the space the boot
/// backfill assigns orphaned pages to
/// ([`agaric_engine::spaces::default_space`]: Personal while it is live) —
/// the natural pick for an agent that has no out-of-band space
/// configuration.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct McpSpaceRow {
    pub id: String,
    pub name: String,
    pub is_default: bool,
}

/// Return every live space as `{ id, name, is_default }`, ordered
/// alphabetically by name (id as tiebreak).
///
/// Reads the first-class `spaces` registry table (the
/// canonical "is a space" definition since migration 0089) joined
/// against `blocks` for liveness (`deleted_at IS NULL`, the standard
/// live-space predicate per the 0089 migration notes) and the
/// user-facing name (`content`). Registry rows for soft-deleted space
/// blocks are retained by design; the JOIN filters them out here the
/// same way every other live-space query does.
#[instrument(skip(pool), err(level = "info"))]
pub async fn list_spaces_registry_inner(pool: &SqlitePool) -> Result<Vec<McpSpaceRow>, AppError> {
    let rows = sqlx::query!(
        r#"SELECT
               s.id as "id!: String",
               COALESCE(b.content, '') as "name!: String"
           FROM spaces s
           JOIN blocks b
             ON b.id = s.id
            AND b.deleted_at IS NULL
           ORDER BY COALESCE(b.content, '') ASC, s.id ASC"#,
    )
    .fetch_all(pool)
    .await?;
    let default = agaric_engine::spaces::default_space(&mut *pool.acquire().await?).await?;
    Ok(rows
        .into_iter()
        .map(|r| McpSpaceRow {
            is_default: default.as_ref() == Some(&r.id),
            id: r.id,
            name: r.name,
        })
        .collect())
}

// ---------------------------------------------------------------------------
// `create_page_in_space`
// ---------------------------------------------------------------------------

/// Reject a `space_id` that is not a live block carrying
/// `is_space = 'true'`. Runs inside the caller's tx so it is TOCTOU-safe
/// against a concurrent delete; every command that stamps a `space` ref
/// validates its target through this one check.
pub(crate) async fn require_live_space_in_tx(
    tx: &mut CommandTx,
    space_id: &str,
) -> Result<(), AppError> {
    let space_ok = sqlx::query_scalar!(
        r#"SELECT 1 as "ok: i32" FROM blocks b
           WHERE b.id = ?
             AND b.deleted_at IS NULL
             AND EXISTS (
                 SELECT 1 FROM block_properties p
                 WHERE p.block_id = b.id
                   AND p.key = 'is_space'
                   AND p.value_text = 'true'
             )"#,
        space_id,
    )
    .fetch_optional(&mut ***tx)
    .await?;
    if space_ok.is_none() {
        return Err(AppError::validation(format!(
            "space_id '{space_id}' does not refer to a live space block (is_space = 'true')"
        )));
    }
    Ok(())
}

/// Create a new page block and atomically assign it to `space_id`.
///
/// Both ops (`CreateBlock` and `SetProperty(space = <space_id>)`) are
/// appended inside a single `BEGIN IMMEDIATE` transaction so a page can
/// Never exist in the op log without a `space` property — the
/// invariant "nothing outside of spaces".
///
/// Rejects (with [`AppError::Validation`]) if `space_id` does not resolve
/// to a live block carrying `is_space = 'true'`. The check
/// happens inside the transaction so the validation is TOCTOU-safe
/// against a concurrent delete of the target space.
///
/// A live page in `space_id` already titled `content` under
/// [`name_key`](agaric_core::tag_norm::name_key) (trim, case, NFC) is
/// returned as-is (nothing created, no op appended): page titles are unique
/// per space. A `content` another page holds as an alias is
/// refused.
///
/// A `content` in `YYYY-MM-DD` form names a journal day, so the space's
/// journal template is copied under the new page in the same transaction,
/// as it is for a day Quick Capture or an agent creates.
///
/// Returns the new page's `BlockId`. The Tauri wrapper serialises that
/// via `BlockId`'s transparent `Serialize` impl — the frontend receives
/// a plain string.
///
/// # Errors
///
/// - [`AppError::Validation`] — `space_id` does not refer to a live space block.
/// - [`AppError::Validation`] coded [`ValidationCode::DuplicatePageTitle`] —
///   another page of the space holds `content` as an alias.
/// - [`AppError::NotFound`] — `parent_id` does not refer to a live block.
/// - Other [`AppError`] variants propagated from
///   [`create_block_in_tx`] / [`set_property_in_tx`].
#[instrument(skip(pool, materializer, content), err(level = "info"))]
pub async fn create_page_in_space_inner(
    pool: &SqlitePool,
    device_id: &str,
    materializer: &Materializer,
    parent_id: Option<String>,
    content: String,
    space_id: String,
) -> Result<BlockId, AppError> {
    create_page_in_space_inner_with_id(
        pool,
        device_id,
        materializer,
        parent_id,
        content,
        space_id,
        None,
    )
    .await
}

/// [`create_page_in_space_inner`] with an optional client-chosen id for the
/// page, as a tag takes one. `None` mints one. An id a block already
/// holds is refused by [`create_block_in_tx`]; a title the space already
/// holds answers with that page and leaves `client_id` unused.
///
/// A new page under `Tag/` is refused with
/// [`ValidationCode::ReservedTagPageTitle`]: its tag makes it
/// (`create_tag_page_inner`). One that exists is answered as any other.
#[instrument(skip(pool, materializer, content), err(level = "info"))]
pub async fn create_page_in_space_inner_with_id(
    pool: &SqlitePool,
    device_id: &str,
    materializer: &Materializer,
    parent_id: Option<String>,
    content: String,
    space_id: String,
    client_id: Option<BlockId>,
) -> Result<BlockId, AppError> {
    // Normalize ULID to uppercase per AGENTS.md invariant #8: raw String args
    // from MCP tools and scripted imports are not uppercase by construction.
    let space_id = space_id.to_ascii_uppercase();
    let mut tx = CommandTx::begin_immediate(pool, "create_page_in_space").await?;
    // Rollback-safe engine apply (rewind on tx abort).
    tx.arm_engine_rollback(materializer.loro_state());
    let page = Box::pin(create_user_page_in_space_in_tx(
        &mut tx,
        device_id,
        materializer,
        parent_id,
        content,
        &space_id,
        client_id,
    ))
    .await?;
    page.commit(tx, materializer, device_id).await
}

/// The refusal of a page title under `Tag/` that its tag did not write.
pub(crate) fn reserved_tag_page_title(title: &str) -> AppError {
    AppError::validation_coded(
        ValidationCode::ReservedTagPageTitle,
        format!(
            "the page '{title}' is under 'Tag/', where a page belongs to its tag; create or rename the tag instead"
        ),
    )
}

/// The page [`create_page_in_space_in_tx`] resolved to.
pub(crate) enum PageInSpace {
    /// The live page of the space already holding the title.
    Existing(BlockId),
    /// A page it created.
    Created(BlockId),
}

impl PageInSpace {
    /// Commit `tx`, dispatching the ops of a page it created.
    pub(crate) async fn commit(
        self,
        tx: CommandTx,
        materializer: &Materializer,
        device_id: &str,
    ) -> Result<BlockId, AppError> {
        match self {
            Self::Existing(page) => {
                tx.commit_without_dispatch().await?;
                Ok(page)
            }
            Self::Created(page) => {
                commit_with_tag_defaults(tx, materializer, device_id).await?;
                Ok(page)
            }
        }
    }
}

/// [`create_page_in_space_in_tx`] for a page its caller titles, not a tag's:
/// a new page under `Tag/` is refused with
/// [`ValidationCode::ReservedTagPageTitle`]. One that exists is
/// answered as any other.
pub(crate) async fn create_user_page_in_space_in_tx(
    tx: &mut CommandTx,
    device_id: &str,
    materializer: &Materializer,
    parent_id: Option<String>,
    content: String,
    space_id: &str,
    client_id: Option<BlockId>,
) -> Result<PageInSpace, AppError> {
    if agaric_core::tag_norm::tag_of_page_title(&content).is_some()
        && find_live_page_by_name(tx, space_id, &content, None)
            .await?
            .is_none()
    {
        return Err(reserved_tag_page_title(&content));
    }
    Box::pin(create_page_in_space_in_tx(
        tx,
        device_id,
        materializer,
        parent_id,
        content,
        space_id,
        client_id,
    ))
    .await
}

/// [`create_page_in_space_inner`] inside the caller's rollback-armed
/// transaction, for an uppercase `space_id`. It does not refuse a title under
/// `Tag/`: [`create_user_page_in_space_in_tx`] does, and the tag's page is
/// made here.
pub(crate) async fn create_page_in_space_in_tx(
    tx: &mut CommandTx,
    device_id: &str,
    materializer: &Materializer,
    parent_id: Option<String>,
    content: String,
    space_id: &str,
    client_id: Option<BlockId>,
) -> Result<PageInSpace, AppError> {
    // 1. Validate `space_id` upfront inside the tx.
    require_live_space_in_tx(tx, space_id).await?;

    if let Some(parent) = parent_id.as_deref() {
        require_parent_in_space_in_tx(tx, parent, space_id).await?;
    }

    // A title is unique among live pages of one space, and a caller
    // asking for an existing title (`[[name]]`) means that page: resolve to
    // it, create nothing, append nothing. Another page's alias is refused
    // instead: a caller that stamps the page it gets back (a template) would
    // stamp a page it never named.
    match find_live_page_by_name(tx, space_id, &content, None).await? {
        Some(PageNameHolder::Title(existing)) => {
            return Ok(PageInSpace::Existing(BlockId::from_trusted(&existing)));
        }
        Some(holder) => return Err(holder.refusal(&content)),
        None => {}
    }

    // A page titled as a date IS that day's journal page (the journal
    // looks a day up by its title), so it is born with the space's journal
    // template as a day the journal or Quick Capture creates is.
    let journal_day = crate::commands::validate_date_format(&content)
        .is_ok()
        .then(|| content.clone());

    // 2. Create the page block. `create_block_in_tx` generates the ULID,
    //    appends a `CreateBlock` op, and inserts the materialized row.
    let (block, page_op_record) = create_block_in_tx(
        &mut *tx,
        materializer.loro_state(),
        device_id,
        "page".to_string(),
        content,
        parent_id,
        // `None` means "append after last sibling" — matches the
        // existing `create_block` behaviour for top-level pages.
        None,
        client_id,
    )
    .await?;
    let new_page_id = block.id.clone();
    tx.enqueue_background(page_op_record);

    // 3. Stamp the `space` ref property. Ops are emitted in the order
    //    (create → set) so a sync peer materializes them in the same
    //    order and never observes a page without its space property in
    //    steady state. Not dispatched: a fresh block has nothing to
    //    re-scope (the `space` arm of `push_property_op_invalidations`).
    let (_block, space_op_record) = set_property_in_tx(
        &mut *tx,
        materializer.loro_state(),
        device_id,
        block.id.clone().into_string(),
        "space",
        None,
        None,
        None,
        Some(space_id.to_owned()),
        None,
    )
    .await?;
    tx.enqueue_without_dispatch(space_op_record);

    if let Some(date) = journal_day {
        // Boxed: inline, the template's future makes `create_block`'s too
        // large for the stack (`clippy::large_futures`).
        Box::pin(crate::commands::journal::apply_journal_template_in_tx(
            &mut *tx,
            materializer,
            device_id,
            new_page_id.as_str(),
            &date,
            space_id,
        ))
        .await?;
    }

    Ok(PageInSpace::Created(new_page_id))
}

/// Refuse a `parent_id` outside `space_id`: a frontend bug (a parent resolved
/// from another space's tree, the current `space_id` passed along) would land
/// a page whose `parent_id` walks across a space boundary, breaking the "page
/// sets are disjoint" invariant. Runs inside the tx so it is TOCTOU-safe
/// against a concurrent move. A block's space membership is `blocks.space_id`
/// (the sole source of truth); a `NULL` column or a missing row is refused
/// rather than defaulted.
async fn require_parent_in_space_in_tx(
    tx: &mut CommandTx,
    parent: &str,
    space_id: &str,
) -> Result<(), AppError> {
    let parent_space: Option<String> = sqlx::query_scalar!(
        r#"SELECT space_id as "space?: String"
               FROM blocks
               WHERE id = ?"#,
        parent,
    )
    .fetch_optional(&mut ***tx)
    .await?
    .flatten();
    match parent_space {
        Some(s) if s == space_id => Ok(()),
        Some(other) => Err(AppError::validation(format!(
            "parent_id '{parent}' belongs to space '{other}'; cannot create child in space '{space_id}'"
        ))),
        None => Err(AppError::validation(format!(
            "parent_id '{parent}' has no space membership; cannot create child in space '{space_id}'"
        ))),
    }
}

/// How a live page holds a name in its space, with the page's id.
pub(crate) enum PageNameHolder {
    Title(String),
    Alias(String),
}

impl PageNameHolder {
    pub(crate) fn into_id(self) -> String {
        match self {
            Self::Title(id) | Self::Alias(id) => id,
        }
    }

    /// The refusal of a page titled `title` while this page holds the name.
    pub(crate) fn refusal(&self, title: &str) -> AppError {
        let message = match self {
            Self::Title(_) => format!("a page titled '{title}' already exists in this space"),
            Self::Alias(_) => format!("a page in this space has the alias '{title}'"),
        };
        AppError::validation_coded(ValidationCode::DuplicatePageTitle, message)
    }
}

/// Every name the live pages of one space hold, titles and aliases, each with
/// its [`name_key`](agaric_core::tag_norm::name_key). A saved view
/// holds none, and has no aliases to leave out. SQLite cannot
/// apply the fold, so they are all read and folded here, each list as one
/// `json_group_array` row because sqlx hands rows over one at a time
/// (`page_name_check_cost_at_10k_pages` measures the check).
pub(crate) struct SpacePageNames {
    titles: Vec<PageName>,
    aliases: Vec<PageName>,
}

struct PageName {
    page_id: String,
    name: String,
    key: String,
}

impl SpacePageNames {
    pub(crate) async fn read(
        conn: &mut sqlx::SqliteConnection,
        space_id: &str,
    ) -> Result<Self, AppError> {
        let titles = sqlx::query_scalar!(
            r#"SELECT json_group_array(json_array(id, content)) AS "titles!: String"
               FROM blocks
               WHERE block_type = 'page'
                 AND deleted_at IS NULL
                 AND content IS NOT NULL
                 AND space_id = ?1
                 AND id NOT IN (SELECT block_id FROM block_properties WHERE key = 'saved_view')"#,
            space_id,
        )
        .fetch_one(&mut *conn)
        .await?;
        let aliases = sqlx::query_scalar!(
            r#"SELECT json_group_array(json_array(a.page_id, a.alias)) AS "aliases!: String"
               FROM page_aliases a
               JOIN blocks b ON b.id = a.page_id
               WHERE b.block_type = 'page'
                 AND b.deleted_at IS NULL
                 AND b.space_id = ?1"#,
            space_id,
        )
        .fetch_one(&mut *conn)
        .await?;
        let folded = |pairs: &str| -> Result<Vec<PageName>, AppError> {
            let pairs: Vec<(String, String)> = serde_json::from_str(pairs)?;
            Ok(pairs
                .into_iter()
                .map(|(page_id, name)| PageName {
                    key: agaric_core::tag_norm::name_key(&name),
                    page_id,
                    name,
                })
                .collect())
        };
        Ok(Self {
            titles: folded(&titles)?,
            aliases: folded(&aliases)?,
        })
    }

    /// The page other than `exclude_id` that holds `name`, as its title before
    /// as an alias, the smallest id first. A rename excludes the page it
    /// renames, so it may respell its own title.
    pub(crate) fn holder(&self, name: &str, exclude_id: Option<&str>) -> Option<PageNameHolder> {
        let key = agaric_core::tag_norm::name_key(name);
        held_by(&self.titles, &key, exclude_id)
            .map(|held| PageNameHolder::Title(held.page_id.clone()))
            .or_else(|| {
                held_by(&self.aliases, &key, exclude_id)
                    .map(|held| PageNameHolder::Alias(held.page_id.clone()))
            })
    }

    /// The first of `Untitled`, `Untitled 2`, `Untitled 3`, … that no page
    /// holds as its title: a blank create would otherwise reopen the Untitled
    /// page the user left un-renamed.
    fn free_untitled_title(&self) -> String {
        let taken: std::collections::HashSet<&str> =
            self.titles.iter().map(|held| held.key.as_str()).collect();
        let mut suffix = 1_u32;
        loop {
            let candidate = if suffix == 1 {
                UNTITLED_TITLE.to_owned()
            } else {
                format!("{UNTITLED_TITLE} {suffix}")
            };
            if !taken.contains(agaric_core::tag_norm::name_key(&candidate).as_str()) {
                return candidate;
            }
            suffix += 1;
        }
    }

    /// The aliases `page_id` holds, as written.
    pub(crate) fn aliases_of(&self, page_id: &str) -> Vec<String> {
        self.aliases
            .iter()
            .filter(|held| held.page_id == page_id)
            .map(|held| held.name.clone())
            .collect()
    }

    /// Every title several live pages share under `name_key`, as `(page_id,
    /// title)` in id order, so the holder comes first.
    pub(crate) fn title_ties(&self) -> Vec<Vec<(String, String)>> {
        let mut by_key: std::collections::BTreeMap<&str, Vec<(String, String)>> =
            std::collections::BTreeMap::new();
        for held in &self.titles {
            by_key
                .entry(held.key.as_str())
                .or_default()
                .push((held.page_id.clone(), held.name.clone()));
        }
        by_key
            .into_values()
            .filter(|pages| pages.len() > 1)
            .map(|mut pages| {
                pages.sort_unstable();
                pages
            })
            .collect()
    }
}

/// The entry of `names` other than `exclude_id` whose key is `key`; of
/// several, the one with the smallest page id.
fn held_by<'a>(names: &'a [PageName], key: &str, exclude_id: Option<&str>) -> Option<&'a PageName> {
    names
        .iter()
        .filter(|held| held.key == key && Some(held.page_id.as_str()) != exclude_id)
        .min_by(|a, b| a.page_id.cmp(&b.page_id))
}

/// The title a page created with a blank name takes, suffixed while taken.
const UNTITLED_TITLE: &str = "Untitled";

/// What [`resolve_page_title_inner`] answers.
#[derive(Serialize, Type, Clone, Debug, PartialEq, Eq)]
pub struct ResolvedPageTitle {
    /// The holder's title as written, else the name a new page takes.
    pub title: String,
    /// The live page already titled so, which `create_page_in_space` opens
    /// instead of creating one.
    pub page_id: Option<String>,
}

/// What creating a page titled `title` in `space_id` comes to, so a caller
/// need not list every page of the space to find out: the live page
/// that already holds `title` as its title, under the rule
/// [`create_page_in_space_inner`] resolves a title by, or the trimmed title a
/// new page takes. A blank `title` takes the first free `Untitled N`.
///
/// Titles only, as the create resolves: a name another page holds as an alias
/// answers no page, and the create refuses it.
#[instrument(skip(pool, title), err(level = "info"))]
pub async fn resolve_page_title_inner(
    pool: &SqlitePool,
    space_id: &str,
    title: &str,
) -> Result<ResolvedPageTitle, AppError> {
    let mut conn = pool.acquire().await?;
    let names = SpacePageNames::read(&mut conn, space_id).await?;
    let title = title.trim();
    if title.is_empty() {
        return Ok(ResolvedPageTitle {
            title: names.free_untitled_title(),
            page_id: None,
        });
    }
    let key = agaric_core::tag_norm::name_key(title);
    Ok(match held_by(&names.titles, &key, None) {
        Some(held) => ResolvedPageTitle {
            title: held.name.clone(),
            page_id: Some(held.page_id.clone()),
        },
        None => ResolvedPageTitle {
            title: title.to_owned(),
            page_id: None,
        },
    })
}

/// Tauri command wrapper around [`resolve_page_title_inner`].
#[tauri::command]
#[specta::specta]
pub async fn resolve_page_title(
    pool: State<'_, ReadPool>,
    title: String,
    scope: SpaceScope,
) -> Result<ResolvedPageTitle, AppError> {
    resolve_page_title_inner(&pool.0, scope.space_id().as_str(), &title)
        .await
        .map_err(sanitize_internal_error)
}

/// The live page of `space_id` other than `exclude_id` that holds `name`
/// ([`SpacePageNames::holder`]).
pub(crate) async fn find_live_page_by_name(
    conn: &mut sqlx::SqliteConnection,
    space_id: &str,
    name: &str,
    exclude_id: Option<&str>,
) -> Result<Option<PageNameHolder>, AppError> {
    Ok(SpacePageNames::read(conn, space_id)
        .await?
        .holder(name, exclude_id))
}

/// Tauri command wrapper around [`create_page_in_space_inner`].
///
/// Returns a plain `String` (the new page's ULID) rather than `BlockId`
/// to keep the specta-generated bindings the simple shape the frontend
/// expects. Background cache tasks (tag-inheritance, block-tag-refs,
/// FTS indexing) are dispatched inside `_inner` via `CommandTx` — the
/// wrapper only needs to thread `materializer` through.
#[tauri::command]
#[specta::specta]
pub async fn create_page_in_space(
    ctx: State<'_, WriteCtx>,
    parent_id: Option<String>,
    content: String,
    space_id: SpaceId,
) -> Result<String, AppError> {
    // b2: required-target-space commands take the `SpaceId` newtype at
    // the wire boundary. The lenient `Deserialize` only uppercases, so reject a
    // malformed id here rather than letting a never-matching filter reach the
    // TOCTOU space-existence check with an opaque error.
    space_id.validate_shape()?;
    let id = create_page_in_space_inner(
        ctx.pool(),
        ctx.device_id(),
        ctx.materializer(),
        parent_id,
        content,
        space_id.into_string(),
    )
    .await
    .map_err(sanitize_internal_error)?;

    Ok(id.into_string())
}

// ---------------------------------------------------------------------------
// `create_space`
// ---------------------------------------------------------------------------

/// Create a new space (a top-level `block_type = 'page'` block flagged
/// with `is_space = 'true'`).
///
/// Mirrors the atomicity contract of [`create_page_in_space_inner`]:
/// every op emitted by this call lands inside one `BEGIN IMMEDIATE`
/// transaction, so a partial failure rolls everything back and the op
/// log never contains a half-created space (a page block without its
/// `is_space` flag).
///
/// The new block is created with `parent_id = None` and `position = None`
/// (append-after-last-sibling) — every space is top-level by definition.
///
/// The space starts with the built-in property definitions and the editable
/// [`DEFAULT_PROPERTY_DEFS`](crate::commands::DEFAULT_PROPERTY_DEFS), not a
/// copy of another space's.
///
/// If `accent_color` is `Some(...)`, an additional
/// `SetProperty(key = "accent_color")` op is appended in the same
/// Transaction. The accent color is consumed by (visual
/// identity); this command stores it as plain `value_text` so the
/// frontend palette tokens stay free-form.
///
/// Returns the new space block's ULID.
///
/// # Errors
///
/// Propagates [`AppError`] variants from
/// [`create_block_in_tx`] / [`set_property_in_tx`] (e.g. validation
/// failures on the block-type or property-key path).
#[instrument(skip(pool, materializer, name, accent_color), err(level = "info"))]
pub async fn create_space_inner(
    pool: &SqlitePool,
    device_id: &str,
    materializer: &Materializer,
    name: String,
    accent_color: Option<String>,
) -> Result<BlockId, AppError> {
    // CommandTx couples commit + post-commit dispatch. See
    // `create_page_in_space_inner` for the rationale — enqueuing
    // during the transaction removes the need for a post-commit re-fetch.
    let mut tx = CommandTx::begin_immediate(pool, "create_space").await?;
    // Rollback-safe engine apply (rewind on tx abort).
    tx.arm_engine_rollback(materializer.loro_state());

    // 1. Create the page block. The space's display name lives in
    //    `blocks.content`, exactly like the seeded Personal / Work
    //    spaces — see `crate::spaces::bootstrap`.
    let (block, create_op) = create_block_in_tx(
        &mut tx,
        materializer.loro_state(),
        device_id,
        "page".to_string(),
        name,
        // Spaces are top-level — `parent_id = None`, `position = None`
        // (append after last sibling).
        None,
        None,
        // Server-generated id.
        None,
    )
    .await?;
    let new_space_id = block.id.clone();
    tx.enqueue_background(create_op);

    // 2. Stamp the `is_space = 'true'` text property. This is the flag
    //    that `list_spaces_inner` filters on.
    let (_block, is_space_op) = set_property_in_tx(
        &mut tx,
        materializer.loro_state(),
        device_id,
        block.id.clone().into_string(),
        "is_space",
        Some("true".to_string()),
        None,
        None,
        None,
        None,
    )
    .await?;
    tx.enqueue_background(is_space_op);

    // The block now registers a space; seed it into that space's own
    // doc so it reaches peers (and so the accent below takes the doc path).
    hydrate_space_block_into_own_engine(
        &mut tx,
        materializer.loro_state(),
        device_id,
        &SpaceId::from_trusted(new_space_id.as_str()),
    )
    .await?;

    // 3. Optional accent color (consumer). Stored as
    //    `value_text` so the palette token (`accent-violet`,
    //    `accent-blue`, …) survives serialisation as-is.
    if let Some(color) = accent_color {
        let (_block, accent_op) = set_property_in_tx(
            &mut tx,
            materializer.loro_state(),
            device_id,
            block.id.clone().into_string(),
            "accent_color",
            Some(color),
            None,
            None,
            None,
            None,
        )
        .await?;
        tx.enqueue_background(accent_op);
    }

    crate::commands::seed_default_property_defs_in_tx(
        &mut tx,
        materializer.loro_state(),
        device_id,
        new_space_id.as_str(),
    )
    .await?;

    tx.commit_and_dispatch(materializer).await?;
    Ok(new_space_id)
}

/// Tauri command wrapper around [`create_space_inner`].
///
/// Returns a plain `String` (the new space's ULID). Background cache
/// rebuilds (FTS, tag-inheritance, agenda projection) are dispatched
/// inside `_inner` via `CommandTx`; the wrapper only threads
/// `materializer` through.
#[tauri::command]
#[specta::specta]
pub async fn create_space(
    ctx: State<'_, WriteCtx>,
    name: String,
    accent_color: Option<String>,
) -> Result<String, AppError> {
    let id = create_space_inner(
        ctx.pool(),
        ctx.device_id(),
        ctx.materializer(),
        name,
        accent_color,
    )
    .await
    .map_err(sanitize_internal_error)?;

    Ok(id.into_string())
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use sqlx::SqlitePool;
    use tempfile::TempDir;

    use super::*;
    use crate::db::init_pool;
    use crate::spaces::bootstrap_spaces_for_test as bootstrap_spaces;
    use crate::spaces::{SPACE_PERSONAL_ULID, SPACE_WORK_ULID};

    const DEV: &str = "test-device";

    async fn test_pool() -> (SqlitePool, TempDir) {
        let dir = TempDir::new().unwrap();
        let db_path: PathBuf = dir.path().join("test.db");
        let pool = init_pool(&db_path).await.unwrap();
        (pool, dir)
    }

    /// Insert a live page block that is NOT a space (no `is_space`
    /// property). Used to verify the filter on the command query.
    async fn insert_plain_page(pool: &SqlitePool, id: &str, content: &str) {
        sqlx::query!(
            "INSERT INTO blocks (id, block_type, content, parent_id, position, page_id) \
             VALUES (?, 'page', ?, NULL, 1, ?)",
            id,
            content,
            id,
        )
        .execute(pool)
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn list_spaces_returns_both_seeded() {
        let (pool, _dir) = test_pool().await;
        bootstrap_spaces(&pool, DEV).await.unwrap();

        let spaces = list_spaces_inner(&pool).await.unwrap();
        assert_eq!(
            spaces.len(),
            2,
            "bootstrap seeds exactly two spaces; list_spaces must return both"
        );

        let ids: Vec<&str> = spaces.iter().map(|s| s.id.as_str()).collect();
        assert!(
            ids.contains(&SPACE_PERSONAL_ULID),
            "Personal space must appear in list_spaces"
        );
        assert!(
            ids.contains(&SPACE_WORK_ULID),
            "Work space must appear in list_spaces"
        );
    }

    #[tokio::test]
    async fn list_spaces_excludes_pages_without_is_space() {
        let (pool, _dir) = test_pool().await;
        bootstrap_spaces(&pool, DEV).await.unwrap();

        // A regular (non-space) page must not surface from list_spaces —
        // the `INNER JOIN block_properties ON key = 'is_space'` excludes it.
        insert_plain_page(&pool, "01JABCD0000000000000000001", "Just a page").await;

        let spaces = list_spaces_inner(&pool).await.unwrap();
        assert_eq!(
            spaces.len(),
            2,
            "non-space pages must not appear in list_spaces"
        );
        assert!(
            spaces.iter().all(|s| s.id != "01JABCD0000000000000000001"),
            "non-space page ID must not appear in results"
        );
    }

    #[tokio::test]
    async fn list_spaces_orders_alphabetically() {
        let (pool, _dir) = test_pool().await;
        bootstrap_spaces(&pool, DEV).await.unwrap();

        let spaces = list_spaces_inner(&pool).await.unwrap();
        assert_eq!(spaces.len(), 2);
        assert_eq!(
            spaces[0].name, "Personal",
            "Personal sorts before Work alphabetically"
        );
        assert_eq!(spaces[1].name, "Work");
    }

    #[tokio::test]
    async fn list_spaces_on_empty_db_returns_empty_vec() {
        let (pool, _dir) = test_pool().await;
        // No bootstrap — no spaces.
        let spaces = list_spaces_inner(&pool).await.unwrap();
        assert_eq!(spaces.len(), 0, "empty DB yields no spaces");
    }

    // ── #633: list_spaces_registry_inner (MCP discovery surface) ─────

    /// #633 happy path: the registry-backed inner returns the seeded
    /// spaces with `is_default` marking exactly the Personal space.
    #[tokio::test]
    async fn list_spaces_registry_returns_seeded_with_default_flag() {
        let (pool, _dir) = test_pool().await;
        bootstrap_spaces(&pool, DEV).await.unwrap();

        let rows = list_spaces_registry_inner(&pool).await.unwrap();
        assert_eq!(rows.len(), 2, "bootstrap seeds exactly two spaces");
        assert_eq!(rows[0].name, "Personal", "alphabetical by name");
        assert_eq!(rows[0].id, SPACE_PERSONAL_ULID);
        assert!(rows[0].is_default, "Personal is the default space");
        assert_eq!(rows[1].name, "Work");
        assert_eq!(rows[1].id, SPACE_WORK_ULID);
        assert!(!rows[1].is_default, "Work is not the default space");
    }

    /// The registry inner agrees with the property-backed
    /// `list_spaces_inner` on the live-space id set (the registry rows
    /// are trigger-derived from the same `is_space` property writes).
    #[tokio::test]
    async fn list_spaces_registry_agrees_with_property_backed_inner() {
        let (pool, _dir) = test_pool().await;
        bootstrap_spaces(&pool, DEV).await.unwrap();

        let via_registry: Vec<String> = list_spaces_registry_inner(&pool)
            .await
            .unwrap()
            .into_iter()
            .map(|r| r.id)
            .collect();
        let via_property: Vec<String> = list_spaces_inner(&pool)
            .await
            .unwrap()
            .into_iter()
            .map(|r| r.id)
            .collect();
        assert_eq!(
            via_registry, via_property,
            "registry-backed and property-backed live-space sets must agree",
        );
    }

    /// #633 error/edge path: a soft-deleted space keeps its registry
    /// row (0089 semantics) but is excluded by the liveness JOIN; an
    /// empty DB yields an empty list rather than an error.
    #[tokio::test]
    async fn list_spaces_registry_excludes_soft_deleted_and_handles_empty() {
        let (pool, _dir) = test_pool().await;
        let empty = list_spaces_registry_inner(&pool).await.unwrap();
        assert!(empty.is_empty(), "empty DB yields no spaces");

        bootstrap_spaces(&pool, DEV).await.unwrap();
        sqlx::query("UPDATE blocks SET deleted_at = 1 WHERE id = ?")
            .bind(SPACE_WORK_ULID)
            .execute(&pool)
            .await
            .unwrap();
        // The registry row survives the soft delete by design…
        let registry_rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM spaces")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(
            registry_rows, 2,
            "registry rows mirror the flag, not liveness"
        );
        // …but the live-space query must filter it out.
        let rows = list_spaces_registry_inner(&pool).await.unwrap();
        assert_eq!(rows.len(), 1, "soft-deleted space excluded");
        assert_eq!(rows[0].id, SPACE_PERSONAL_ULID);
    }

    #[tokio::test]
    async fn list_spaces_row_fields_match_seed_data() {
        let (pool, _dir) = test_pool().await;
        bootstrap_spaces(&pool, DEV).await.unwrap();

        let spaces = list_spaces_inner(&pool).await.unwrap();
        let personal = spaces
            .iter()
            .find(|s| s.id == SPACE_PERSONAL_ULID)
            .expect("Personal present");
        assert_eq!(personal.name, "Personal");
        let work = spaces
            .iter()
            .find(|s| s.id == SPACE_WORK_ULID)
            .expect("Work present");
        assert_eq!(work.name, "Work");
    }

    // ---------------------------------------------------------------------
    // `create_page_in_space_inner` tests
    // ---------------------------------------------------------------------
    //
    // Covers the happy path, op-log atomicity, and every validation
    // branch (nonexistent target, missing `is_space` flag,
    // soft-deleted target, nested-parent path). Each test uses a
    // fresh `test_pool()` + `bootstrap_spaces()` so the seeded
    // Personal / Work spaces are available as valid targets.

    /// Count every row in `op_log`. Used to assert append-only
    /// atomicity: a validation failure must leave the log unchanged.
    async fn count_op_log(pool: &SqlitePool) -> i64 {
        sqlx::query_scalar!(r#"SELECT COUNT(*) as "n!: i64" FROM op_log"#)
            .fetch_one(pool)
            .await
            .unwrap()
    }

    /// Count `op_log` rows whose extracted `block_id` column matches
    /// `id`. `block_id` is populated on insert for every op type (see
    /// `op_log::extract_block_id`), so both `CreateBlock` and
    /// `SetProperty` rows are captured.
    async fn count_ops_for_block(pool: &SqlitePool, id: &str) -> i64 {
        sqlx::query_scalar!(
            r#"SELECT COUNT(*) as "n!: i64" FROM op_log WHERE block_id = ?"#,
            id
        )
        .fetch_one(pool)
        .await
        .unwrap()
    }

    /// Return `(block_type, content, parent_id)` for the block with
    /// `id`, or `None` if no such row exists.
    async fn get_block_fields(
        pool: &SqlitePool,
        id: &str,
    ) -> Option<(String, Option<String>, Option<String>)> {
        sqlx::query!(
            r#"SELECT block_type as "block_type!: String", content, parent_id
               FROM blocks WHERE id = ?"#,
            id
        )
        .fetch_optional(pool)
        .await
        .unwrap()
        .map(|r| (r.block_type, r.content, r.parent_id))
    }

    /// Return the space `block_id` belongs to (`blocks.space_id` is the sole
    /// source of truth), or `None` if it carries no space.
    async fn get_space_property_ref(pool: &SqlitePool, block_id: &str) -> Option<String> {
        sqlx::query_scalar!(r#"SELECT space_id FROM blocks WHERE id = ?"#, block_id)
            .fetch_optional(pool)
            .await
            .unwrap()
            .flatten()
    }

    #[tokio::test]
    async fn create_page_in_space_happy_path() {
        let (pool, _dir) = test_pool().await;
        let materializer = Materializer::new(pool.clone());
        bootstrap_spaces(&pool, DEV).await.unwrap();

        let new_id = create_page_in_space_inner(
            &pool,
            DEV,
            &materializer,
            None,
            "My page".into(),
            SPACE_PERSONAL_ULID.to_owned(),
        )
        .await
        .expect("happy-path create must succeed");
        let id = new_id.as_str();

        let fields = get_block_fields(&pool, id)
            .await
            .expect("new page must materialize a blocks row");
        let (block_type, content, parent_id) = fields;
        assert_eq!(block_type, "page", "new block must be block_type = 'page'");
        assert_eq!(
            content.as_deref(),
            Some("My page"),
            "content must match the caller-supplied value"
        );
        assert!(
            parent_id.is_none(),
            "top-level page has no parent_id; got {parent_id:?}"
        );

        let space_ref = get_space_property_ref(&pool, id).await;
        assert_eq!(
            space_ref.as_deref(),
            Some(SPACE_PERSONAL_ULID),
            "space property must point to the requested space"
        );
    }

    #[tokio::test]
    async fn create_page_in_space_emits_two_ops_atomically() {
        let (pool, _dir) = test_pool().await;
        let materializer = Materializer::new(pool.clone());
        bootstrap_spaces(&pool, DEV).await.unwrap();

        let before = count_op_log(&pool).await;

        let new_id = create_page_in_space_inner(
            &pool,
            DEV,
            &materializer,
            None,
            "Atomic ops page".into(),
            SPACE_PERSONAL_ULID.to_owned(),
        )
        .await
        .expect("create must succeed");
        let id = new_id.as_str();

        let after = count_op_log(&pool).await;
        assert_eq!(
            after - before,
            2,
            "exactly two ops must be appended (create_block + set_property(space))"
        );

        let per_block = count_ops_for_block(&pool, id).await;
        assert_eq!(
            per_block, 2,
            "both appended ops must reference the new page id (got {per_block})"
        );
    }

    /// A live page already titled `content` in the target space is
    /// the answer: same id back, no new row, no new op.
    #[tokio::test]
    async fn create_page_in_space_resolves_to_existing_title_in_same_space() {
        let (pool, _dir) = test_pool().await;
        let materializer = Materializer::new(pool.clone());
        bootstrap_spaces(&pool, DEV).await.unwrap();

        let first = create_page_in_space_inner(
            &pool,
            DEV,
            &materializer,
            None,
            "Home".into(),
            SPACE_PERSONAL_ULID.to_owned(),
        )
        .await
        .unwrap();
        let ops_before = count_op_log(&pool).await;
        let pages_before = count_live_pages_titled(&pool, "Home").await;

        let second = create_page_in_space_inner(
            &pool,
            DEV,
            &materializer,
            None,
            "Home".into(),
            SPACE_PERSONAL_ULID.to_owned(),
        )
        .await
        .unwrap();

        assert_eq!(
            second, first,
            "same title in the same space resolves to the existing page"
        );
        assert_eq!(
            count_op_log(&pool).await,
            ops_before,
            "resolving appends no op"
        );
        assert_eq!(count_live_pages_titled(&pool, "Home").await, pages_before);
        assert_eq!(pages_before, 1);
    }

    /// Uniqueness is per space: the same title in another space is a
    /// legitimate second page.
    #[tokio::test]
    async fn create_page_in_space_same_title_in_other_space_creates() {
        let (pool, _dir) = test_pool().await;
        let materializer = Materializer::new(pool.clone());
        bootstrap_spaces(&pool, DEV).await.unwrap();

        let personal = create_page_in_space_inner(
            &pool,
            DEV,
            &materializer,
            None,
            "Home".into(),
            SPACE_PERSONAL_ULID.to_owned(),
        )
        .await
        .unwrap();
        let work = create_page_in_space_inner(
            &pool,
            DEV,
            &materializer,
            None,
            "Home".into(),
            SPACE_WORK_ULID.to_owned(),
        )
        .await
        .unwrap();

        assert_ne!(work, personal, "a cross-space title pair is two pages");
        assert_eq!(count_live_pages_titled(&pool, "Home").await, 2);
        assert_eq!(
            get_space_property_ref(&pool, work.as_str())
                .await
                .as_deref(),
            Some(SPACE_WORK_ULID)
        );
    }

    /// Only LIVE pages hold a title: after the page is soft-deleted the
    /// title is free again and a create makes a fresh page.
    #[tokio::test]
    async fn create_page_in_space_reuses_title_of_deleted_page() {
        let (pool, _dir) = test_pool().await;
        let materializer = Materializer::new(pool.clone());
        bootstrap_spaces(&pool, DEV).await.unwrap();

        let first = create_page_in_space_inner(
            &pool,
            DEV,
            &materializer,
            None,
            "Home".into(),
            SPACE_PERSONAL_ULID.to_owned(),
        )
        .await
        .unwrap();
        crate::commands::delete_block_inner(&pool, DEV, &materializer, first.clone())
            .await
            .unwrap();

        let second = create_page_in_space_inner(
            &pool,
            DEV,
            &materializer,
            None,
            "Home".into(),
            SPACE_PERSONAL_ULID.to_owned(),
        )
        .await
        .unwrap();

        assert_ne!(second, first, "a deleted page does not hold its title");
        assert_eq!(count_live_pages_titled(&pool, "Home").await, 1);
    }

    /// Live `page` rows titled exactly `title`, across every space.
    async fn count_live_pages_titled(pool: &SqlitePool, title: &str) -> i64 {
        sqlx::query_scalar::<_, i64>(
            "SELECT COUNT(*) FROM blocks \
             WHERE block_type = 'page' AND deleted_at IS NULL AND content = ?",
        )
        .bind(title)
        .fetch_one(pool)
        .await
        .unwrap()
    }

    #[tokio::test]
    async fn create_page_in_space_rejects_nonexistent_space() {
        let (pool, _dir) = test_pool().await;
        let materializer = Materializer::new(pool.clone());
        bootstrap_spaces(&pool, DEV).await.unwrap();

        let before = count_op_log(&pool).await;

        let bogus = "01JXXXX0000000000000000000".to_owned();
        let result =
            create_page_in_space_inner(&pool, DEV, &materializer, None, "Rejected".into(), bogus)
                .await;

        assert!(
            matches!(result, Err(AppError::Validation { .. })),
            "nonexistent space_id must yield AppError::Validation, got {result:?}"
        );
        assert_eq!(
            count_op_log(&pool).await,
            before,
            "atomicity: a validation failure must not append any ops"
        );
    }

    #[tokio::test]
    async fn create_page_in_space_rejects_target_without_is_space() {
        let (pool, _dir) = test_pool().await;
        let materializer = Materializer::new(pool.clone());
        bootstrap_spaces(&pool, DEV).await.unwrap();

        // A live page block that is NOT a space (no `is_space` property).
        let plain_id = "01JPLAIN0000000000000000AB";
        insert_plain_page(&pool, plain_id, "Just a page").await;

        let before = count_op_log(&pool).await;

        let result = create_page_in_space_inner(
            &pool,
            DEV,
            &materializer,
            None,
            "Nope".into(),
            plain_id.to_owned(),
        )
        .await;

        assert!(
            matches!(result, Err(AppError::Validation { .. })),
            "plain page (no is_space) must be rejected with Validation, got {result:?}"
        );
        assert_eq!(
            count_op_log(&pool).await,
            before,
            "atomicity: validation failure must not append any ops"
        );
    }

    #[tokio::test]
    async fn create_page_in_space_rejects_deleted_space_target() {
        let (pool, _dir) = test_pool().await;
        let materializer = Materializer::new(pool.clone());
        bootstrap_spaces(&pool, DEV).await.unwrap();

        // Soft-delete the Work space via direct SQL (bypassing the
        // command layer) to simulate the state we need to guard against.
        sqlx::query!(
            "UPDATE blocks SET deleted_at = 1735689600000 WHERE id = ?",
            SPACE_WORK_ULID
        )
        .execute(&pool)
        .await
        .unwrap();

        let before = count_op_log(&pool).await;

        let result = create_page_in_space_inner(
            &pool,
            DEV,
            &materializer,
            None,
            "Should not land".into(),
            SPACE_WORK_ULID.to_owned(),
        )
        .await;

        assert!(
            matches!(result, Err(AppError::Validation { .. })),
            "soft-deleted space target must be rejected with Validation, got {result:?}"
        );
        assert_eq!(
            count_op_log(&pool).await,
            before,
            "atomicity: validation failure must not append any ops"
        );
    }

    #[tokio::test]
    async fn create_page_in_space_with_parent_id_creates_nested_page() {
        let (pool, _dir) = test_pool().await;
        let materializer = Materializer::new(pool.clone());
        bootstrap_spaces(&pool, DEV).await.unwrap();

        // Seed a parent page inside Personal so the child inherits the
        // same space via its own `space` property.
        let parent_id = create_page_in_space_inner(
            &pool,
            DEV,
            &materializer,
            None,
            "Parent".into(),
            SPACE_PERSONAL_ULID.to_owned(),
        )
        .await
        .expect("parent create must succeed");
        let parent = parent_id.as_str().to_owned();

        let child_id = create_page_in_space_inner(
            &pool,
            DEV,
            &materializer,
            Some(parent.clone()),
            "Child".into(),
            SPACE_PERSONAL_ULID.to_owned(),
        )
        .await
        .expect("child create must succeed");
        let child = child_id.as_str();

        let (_btype, _content, got_parent) = get_block_fields(&pool, child)
            .await
            .expect("child block row must exist");
        assert_eq!(
            got_parent.as_deref(),
            Some(parent.as_str()),
            "child must carry parent_id = parent"
        );

        let child_space = get_space_property_ref(&pool, child).await;
        assert_eq!(
            child_space.as_deref(),
            Some(SPACE_PERSONAL_ULID),
            "child must carry the same space property as its parent"
        );
    }

    /// A parent resolved from one space (Personal) must NOT
    /// be accepted when the caller submits a different `space_id`
    /// (Work). Otherwise the new page belongs to Work but its
    /// `parent_id` walks back into Personal, violating the
    /// "page sets are disjoint" invariant.
    #[tokio::test]
    async fn create_page_in_space_rejects_cross_space_parent() {
        let (pool, _dir) = test_pool().await;
        let materializer = Materializer::new(pool.clone());
        bootstrap_spaces(&pool, DEV).await.unwrap();

        // Parent lives in Personal.
        let parent_in_personal = create_page_in_space_inner(
            &pool,
            DEV,
            &materializer,
            None,
            "Parent in Personal".into(),
            SPACE_PERSONAL_ULID.to_owned(),
        )
        .await
        .expect("parent create in Personal must succeed");
        let parent = parent_in_personal.as_str().to_owned();

        let before_ops = count_op_log(&pool).await;
        let before_blocks = sqlx::query_scalar!(r#"SELECT COUNT(*) as "n!: i64" FROM blocks"#)
            .fetch_one(&pool)
            .await
            .unwrap();

        // Attempt to create a child whose declared `space_id` is Work
        // even though the parent lives in Personal.
        let result = create_page_in_space_inner(
            &pool,
            DEV,
            &materializer,
            Some(parent.clone()),
            "Cross-space child".into(),
            SPACE_WORK_ULID.to_owned(),
        )
        .await;

        assert!(
            matches!(result, Err(AppError::Validation { .. })),
            "cross-space parent must be rejected with Validation, got {result:?}"
        );
        assert_eq!(
            count_op_log(&pool).await,
            before_ops,
            "atomicity: validation failure must not append any ops"
        );
        let after_blocks = sqlx::query_scalar!(r#"SELECT COUNT(*) as "n!: i64" FROM blocks"#)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(
            after_blocks, before_blocks,
            "atomicity: no new block row must be materialised on rejection"
        );
    }

    /// When a parent block exists but carries no `space`
    /// property (e.g. some legacy / hand-inserted block), the helper
    /// must refuse rather than invent a default or silently produce a
    /// cross-space orphan.
    #[tokio::test]
    async fn create_page_in_space_rejects_parent_without_space_property() {
        let (pool, _dir) = test_pool().await;
        let materializer = Materializer::new(pool.clone());
        bootstrap_spaces(&pool, DEV).await.unwrap();

        // A live page block that has NO `space` property at all.
        let plain_id = "01JPLAIN0000000000000000CD";
        insert_plain_page(&pool, plain_id, "Plain page").await;

        let before_ops = count_op_log(&pool).await;
        let before_blocks = sqlx::query_scalar!(r#"SELECT COUNT(*) as "n!: i64" FROM blocks"#)
            .fetch_one(&pool)
            .await
            .unwrap();

        let result = create_page_in_space_inner(
            &pool,
            DEV,
            &materializer,
            Some(plain_id.to_owned()),
            "Child of unspaced parent".into(),
            SPACE_PERSONAL_ULID.to_owned(),
        )
        .await;

        assert!(
            matches!(result, Err(AppError::Validation { .. })),
            "parent without `space` property must be rejected with Validation, got {result:?}"
        );
        assert_eq!(
            count_op_log(&pool).await,
            before_ops,
            "atomicity: validation failure must not append any ops"
        );
        let after_blocks = sqlx::query_scalar!(r#"SELECT COUNT(*) as "n!: i64" FROM blocks"#)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(
            after_blocks, before_blocks,
            "atomicity: no new block row must be materialised on rejection"
        );
    }

    /// Invariant #8: ULIDs must be normalised to uppercase
    /// at every entry point. A caller (MCP agent, importer, etc.) that
    /// passes a lowercase `space_id` must succeed, and the resulting
    /// `space` ref-property must be stored in canonical uppercase so
    /// hash-determinism / FK semantics line up with every other command.
    #[tokio::test]
    async fn create_page_in_space_normalizes_lowercase_space_id() {
        let (pool, _dir) = test_pool().await;
        let materializer = Materializer::new(pool.clone());
        bootstrap_spaces(&pool, DEV).await.unwrap();

        let space_id_lower = SPACE_PERSONAL_ULID.to_ascii_lowercase();
        let new_id = create_page_in_space_inner(
            &pool,
            DEV,
            &materializer,
            None,
            "Lowercase space_id".into(),
            space_id_lower,
        )
        .await
        .expect("lowercase space_id must be accepted (uppercase-normalised internally)");
        let id = new_id.as_str();

        // The stored `space` ref-property must be the canonical uppercase
        // ULID, not whatever case the caller happened to pass in.
        let space_ref = get_space_property_ref(&pool, id).await;
        assert_eq!(
            space_ref.as_deref(),
            Some(SPACE_PERSONAL_ULID),
            "space ref-property must be stored as the canonical uppercase ULID"
        );
    }
}

// ---------------------------------------------------------------------------
// `create_space_inner` tests
// ---------------------------------------------------------------------------
//
// Covers the happy path with + without an accent color and the
// op-log atomicity guarantee that comes from the single
// `BEGIN IMMEDIATE` transaction. Each test uses a fresh `test_pool()`
// + `bootstrap_spaces()` so the seeded Personal / Work spaces are in
// place — `list_spaces_inner` results assertions rely on that baseline.

#[cfg(test)]
mod space_command_tests {
    use std::path::PathBuf;

    use sqlx::SqlitePool;
    use tempfile::TempDir;

    use super::*;
    use crate::db::init_pool;
    use crate::spaces::bootstrap_spaces_for_test as bootstrap_spaces;

    const DEV: &str = "test-device-p6";

    async fn test_pool() -> (SqlitePool, TempDir) {
        let dir = TempDir::new().unwrap();
        let db_path: PathBuf = dir.path().join("test.db");
        let pool = init_pool(&db_path).await.unwrap();
        (pool, dir)
    }

    /// Read the `value_text` of a named property on `block_id`, or
    /// `None` if the property does not exist.
    async fn get_text_prop(pool: &SqlitePool, block_id: &str, key: &str) -> Option<String> {
        sqlx::query_scalar!(
            r#"SELECT value_text FROM block_properties
               WHERE block_id = ? AND key = ?"#,
            block_id,
            key,
        )
        .fetch_optional(pool)
        .await
        .unwrap()
        .flatten()
    }

    /// Return `(block_type, content)` for the block with `id`, or
    /// `None` if no such row exists.
    async fn get_block_basics(pool: &SqlitePool, id: &str) -> Option<(String, Option<String>)> {
        sqlx::query!(
            r#"SELECT block_type as "block_type!: String", content
               FROM blocks WHERE id = ?"#,
            id
        )
        .fetch_optional(pool)
        .await
        .unwrap()
        .map(|r| (r.block_type, r.content))
    }

    /// `create_space` must leave the new block registered in the
    /// `spaces` table (the `is_space` property write fires the 0089
    /// `spaces_register_is_space` trigger in the same tx), so the new
    /// space is immediately a valid `blocks.space_id` FK target.
    #[tokio::test]
    async fn create_space_registers_registry_row_708() {
        let (pool, _dir) = test_pool().await;
        let materializer = Materializer::new(pool.clone());
        bootstrap_spaces(&pool, DEV).await.unwrap();

        let new_id = create_space_inner(&pool, DEV, &materializer, "Reg".into(), None)
            .await
            .unwrap()
            .into_string();
        materializer.shutdown();

        let registered: i64 = sqlx::query_scalar!(
            r#"SELECT COUNT(*) as "n!: i64" FROM spaces WHERE id = ?"#,
            new_id
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(
            registered, 1,
            "create_space must register the new space in `spaces` within the same tx (#708)"
        );

        // And it is immediately usable as a membership target.
        sqlx::query!(
            "UPDATE blocks SET space_id = ? WHERE id = ?",
            new_id,
            new_id
        )
        .execute(&pool)
        .await
        .expect("freshly created space must satisfy the blocks.space_id FK (#708)");
    }

    /// A new page or tag is two ops, its create and its space. The caller's
    /// cap on what one undo reverts has to count both.
    #[tokio::test]
    async fn a_new_page_and_a_new_tag_each_count_as_the_two_ops_they_write() {
        use crate::commands::blocks::crud::create_tag_in_space_in_tx;
        use crate::spaces::SPACE_PERSONAL_ULID as SPACE;
        let (pool, _dir) = test_pool().await;
        let mat = Materializer::new(pool.clone());
        bootstrap_spaces(&pool, DEV).await.unwrap();
        let mut tx = CommandTx::begin_immediate(&pool, "test").await.unwrap();
        tx.arm_engine_rollback(mat.loro_state());

        create_page_in_space_in_tx(&mut tx, DEV, &mat, None, "Page".into(), SPACE, None)
            .await
            .unwrap();
        assert_eq!(tx.pending_len(), 2, "a page");
        create_tag_in_space_in_tx(&mut tx, DEV, &mat, "tag".into(), None, None, SPACE, None)
            .await
            .unwrap();
        assert_eq!(tx.pending_len(), 4, "a tag after it");

        tx.rollback().await.unwrap();
        mat.shutdown();
    }

    #[tokio::test]
    async fn create_space_with_accent_color_writes_all_three_properties() {
        let (pool, _dir) = test_pool().await;
        let materializer = Materializer::new(pool.clone());
        bootstrap_spaces(&pool, DEV).await.unwrap();

        let new_id = create_space_inner(
            &pool,
            DEV,
            &materializer,
            "Foo".into(),
            Some("accent-violet".into()),
        )
        .await
        .expect("create_space must succeed with accent color");
        let id = new_id.as_str();

        // 1. Block row materialised: page block carrying the user-supplied name.
        let (btype, content) = get_block_basics(&pool, id)
            .await
            .expect("blocks row must exist for the new space");
        assert_eq!(btype, "page", "spaces are stored as page-typed blocks");
        assert_eq!(
            content.as_deref(),
            Some("Foo"),
            "blocks.content must equal the caller-supplied name"
        );

        // 2. `is_space = 'true'` flag (the marker `list_spaces_inner` filters on).
        assert_eq!(
            get_text_prop(&pool, id, "is_space").await.as_deref(),
            Some("true"),
            "is_space property must be written as text 'true'"
        );

        // 3. Accent color preserved verbatim.
        assert_eq!(
            get_text_prop(&pool, id, "accent_color").await.as_deref(),
            Some("accent-violet"),
            "accent_color must be the exact token passed by the caller"
        );

        // 4. The new space appears in list_spaces (alphabetical, so Foo
        //    sorts before Personal / Work — but order doesn't matter
        //    here, only membership).
        let spaces = list_spaces_inner(&pool).await.unwrap();
        assert!(
            spaces.iter().any(|s| s.id == id && s.name == "Foo"),
            "new space must surface in list_spaces, got {spaces:?}"
        );
        // bootstrap seeds 2 + we just added 1 = 3.
        assert_eq!(
            spaces.len(),
            3,
            "list_spaces must return Personal + Work + Foo"
        );
    }

    #[tokio::test]
    async fn create_space_without_accent_color_skips_accent_property() {
        let (pool, _dir) = test_pool().await;
        let materializer = Materializer::new(pool.clone());
        bootstrap_spaces(&pool, DEV).await.unwrap();

        let new_id = create_space_inner(&pool, DEV, &materializer, "Bar".into(), None)
            .await
            .expect("create_space must succeed without accent color");
        let id = new_id.as_str();

        // is_space still set; accent_color must NOT exist on the row.
        assert_eq!(
            get_text_prop(&pool, id, "is_space").await.as_deref(),
            Some("true"),
            "is_space must always be set"
        );
        assert!(
            get_text_prop(&pool, id, "accent_color").await.is_none(),
            "no accent_color property must be emitted when the caller passes None"
        );

        // Op log rows reflect "no third op": exactly two ops scoped to
        // the new block id (CreateBlock + SetProperty(is_space)), beside the
        // space's one SetPropertyDef per default.
        let ops = sqlx::query_scalar!(
            r#"SELECT COUNT(*) as "n!: i64" FROM op_log WHERE block_id = ?"#,
            id
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(
            ops,
            2 + i64::try_from(crate::commands::DEFAULT_PROPERTY_DEFS.len()).unwrap(),
            "exactly two ops (CreateBlock + SetProperty(is_space)) and the defaults' \
             definitions when accent_color is None"
        );
    }

    /// Backend defense-in-depth: `delete_block_inner` MUST
    /// refuse to delete a space block while it still carries child
    /// pages. The frontend `SpaceManageDialog` already disables the
    /// delete button until empty, but a concurrent device creating a
    /// page in the same space between the frontend probe and the IPC
    /// would otherwise leak orphan pages with dangling `space` refs.
    /// The check runs inside the `BEGIN IMMEDIATE` tx so no
    /// concurrent CreateBlock-with-space-property can sneak in.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn delete_block_refuses_to_delete_non_empty_space() {
        use crate::commands::blocks::delete_block_inner;
        use crate::materializer::Materializer;
        use agaric_core::error::AppError;

        let (pool, _dir) = test_pool().await;
        let materializer = Materializer::new(pool.clone());
        bootstrap_spaces(&pool, DEV).await.unwrap();
        let mat = Materializer::new(pool.clone());

        // Create a fresh user-created space.
        let space_id = create_space_inner(&pool, DEV, &materializer, "Project".into(), None)
            .await
            .expect("create_space must succeed");
        let space_id_str = space_id.to_string();
        // Create a page inside it via the same atomic helper used by the
        // production callsites (CreateBlock + SetProperty(space) in one tx).
        let _page_id = create_page_in_space_inner(
            &pool,
            DEV,
            &materializer,
            None,
            "Inside Project".into(),
            space_id_str.clone(),
        )
        .await
        .expect("create_page_in_space must succeed");

        // Try to delete the non-empty space — must fail.
        let result = delete_block_inner(&pool, DEV, &mat, space_id_str.clone().into()).await;
        assert!(
            matches!(result, Err(AppError::InvalidOperation(ref msg))
                if msg.contains("cannot delete space")
                    && msg.contains("contains")
                    && msg.contains("page")),
            "delete on non-empty space must return InvalidOperation; got {result:?}"
        );

        // The space block must still be alive (deleted_at IS NULL).
        let still_alive = sqlx::query_scalar!(
            r#"SELECT COUNT(*) AS "n!: i64" FROM blocks
               WHERE id = ? AND deleted_at IS NULL"#,
            space_id_str
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(
            still_alive, 1,
            "the space block must NOT be soft-deleted by the rejected delete"
        );
    }

    /// Counterpart to the guard test: an empty space is
    /// freely deletable. This proves the guard is precisely targeted
    /// (not a blanket ban on `is_space=true` blocks) and that the
    /// "delete-only-if-empty" workflow still completes for the
    /// genuinely-empty case.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn delete_block_allows_deletion_of_empty_space() {
        use crate::commands::blocks::delete_block_inner;
        use crate::materializer::Materializer;

        let (pool, _dir) = test_pool().await;
        let materializer = Materializer::new(pool.clone());
        bootstrap_spaces(&pool, DEV).await.unwrap();
        let mat = Materializer::new(pool.clone());

        // Create an empty user-created space and immediately delete it.
        let space_id = create_space_inner(&pool, DEV, &materializer, "Empty".into(), None)
            .await
            .expect("create_space must succeed");
        let space_id_str = space_id.to_string();
        delete_block_inner(&pool, DEV, &mat, space_id_str.clone().into())
            .await
            .expect("delete on an empty space must succeed");

        // The space block is now soft-deleted.
        let alive = sqlx::query_scalar!(
            r#"SELECT COUNT(*) AS "n!: i64" FROM blocks
               WHERE id = ? AND deleted_at IS NULL"#,
            space_id_str
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(alive, 0, "empty space must be soft-deleted");
    }

    #[tokio::test]
    async fn create_space_emits_three_ops_atomically_when_accent_supplied() {
        let (pool, _dir) = test_pool().await;
        let materializer = Materializer::new(pool.clone());
        bootstrap_spaces(&pool, DEV).await.unwrap();

        let before = sqlx::query_scalar!(r#"SELECT COUNT(*) as "n!: i64" FROM op_log"#)
            .fetch_one(&pool)
            .await
            .unwrap();

        let new_id = create_space_inner(
            &pool,
            DEV,
            &materializer,
            "Tri".into(),
            Some("accent-blue".into()),
        )
        .await
        .expect("create_space must succeed");
        let id = new_id.as_str();

        let after = sqlx::query_scalar!(r#"SELECT COUNT(*) as "n!: i64" FROM op_log"#)
            .fetch_one(&pool)
            .await
            .unwrap();
        // One SetPropertyDef per default rides in the same transaction.
        let defaults = i64::try_from(crate::commands::DEFAULT_PROPERTY_DEFS.len()).unwrap();
        assert_eq!(
            after - before,
            3 + defaults,
            "exactly three ops (CreateBlock + 2× SetProperty) and the defaults' definitions \
             must be appended"
        );

        let per_block = sqlx::query_scalar!(
            r#"SELECT COUNT(*) as "n!: i64" FROM op_log WHERE block_id = ?"#,
            id
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(
            per_block,
            3 + defaults,
            "every op must reference the new space id (got {per_block})"
        );
    }
}
