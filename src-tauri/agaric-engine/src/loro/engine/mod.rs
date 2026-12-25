//! `LoroEngine`: the wrapper around a `loro::LoroDoc` that the
//! materializer applies ops to.
//!
//! ## Op surface
//!
//! - `apply_create_block`
//! - `apply_edit_content`
//! - `apply_set_property`
//! - `apply_delete_block` (soft-delete via `deleted_at`)
//! - `apply_move_block` (reparent + position update)
//! - `apply_add_tag` / `apply_remove_tag`
//! - `apply_add_page_alias` / `apply_remove_page_alias`
//! - `apply_add_attachment` / `apply_delete_attachment` /
//!   `apply_rename_attachment`
//! - `apply_set_property_def`
//! - `apply_restore_block` (undelete)
//! - `apply_purge_block` (hard-delete)
//! - `apply_delete_property`
//!
//! Attachments carry only their metadata here; the bytes stay on disk
//! and travel in the sync file phase. `block_links` is not here — it is
//! a derived cache re-parsed from `blocks.content`, no engine support
//! needed.
//!
//! Read-back surface: `read_block`, `read_property`, `read_parent`,
//! `read_position`, `read_deleted`, `read_tags`,
//! `count_alive_blocks`, `list_children_walk`.
//!
//! Sync surface: `export_snapshot` / `import` for round-tripping Loro
//! docs over the wire and for test fixtures.
//!
//! ## Conventions
//!
//! - Every fallible call maps into [`agaric_core::error::AppError`];
//!   input rejection (block not found, range out of bounds,
//!   container-shape mismatch) is [`AppError::Validation`], as in `merge/`.
//! - Each `apply_*` commits per op: there is no `_no_commit` batch variant.
//! - There is no whole-content `apply_edit_block`: callers compose
//!   `apply_edit_content` from a `(start, len, replacement)` tuple.

use std::collections::HashMap;

use loro::{
    Container, ExportMode, LoroDoc, LoroError, LoroList, LoroMap, LoroText, LoroTree,
    LoroTreeError, LoroValue, PeerID, TreeID, TreeParentId, VersionVector,
};

use agaric_core::error::AppError;
use agaric_store::op::{PropertyList, PropertyListItem};

/// Map an external `device_id` string (production uses a canonical
/// UUID-v4) into a `loro::PeerID` (`u64`).
///
/// # Stability contract — DO NOT CHANGE WITHOUT A COORDINATED MIGRATION
///
/// The output of this function is load-bearing across **every device,
/// every Rust toolchain version, and every process restart**.  Loro
/// credits operations in its op-log to a `PeerID`; if the hash of a
/// given `device_id` ever changes, that device's already-stored op
/// history would be re-credited to a different peer on its next run,
/// breaking the CRDT's causal-ordering invariants and causing sync
/// chaos with peers that still see the old `PeerID`.
///
/// To preserve that contract:
/// - `xxh3_64` is the chosen algorithm.  It is deterministic (seed
///   defaults to 0), versioned, and follows the official xxHash
///   specification — independent of any future Rust toolchain bump,
///   unlike `std::hash::DefaultHasher`, whose algorithm the stdlib may
///   change across versions.
/// - The `peer_id_from_device_id_is_stable_against_known_values`
///   test below pins the bytes-in / u64-out mapping for a fixed input.
///   Any change that breaks that test is a wire-format change and needs
///   a data-migration plan.
///
/// # Collision math
///
/// Birthday-bound for `n` independent draws over a 2^64 space:
/// collision probability ≈ `n² / 2^65`.  For `n = 10_000` devices
/// that's ≈ 2.7e-12; for `n = 1_000_000` devices ≈ 2.7e-8 — well
/// below "ever happens in practice" thresholds.  Loro's documented
/// requirement is "Never reuse the same PeerID across concurrent
/// writers"; the birthday bound is the quantitative case that we won't.
pub fn peer_id_from_device_id(device_id: &str) -> PeerID {
    xxhash_rust::xxh3::xxh3_64(device_id.as_bytes())
}

/// Map `(device_id, peer_id_epoch)` into a `loro::PeerID`.
///
/// ## Why an epoch exists
///
/// A snapshot RESET wiped `loro_doc_state` and reloaded the per-space
/// engines EMPTY. The RESET is gone from the app, but a vault that went
/// through one keeps its bumped epoch. A
/// fresh doc restarts Loro op counters at 0 — if it kept the same
/// deterministic `PeerID`, every post-reset op would mint `(peer,
/// counter)` ids that *collide* with this device's pre-reset ops still
/// held by peers. The fork is catastrophic in both directions:
/// outbound, the new ops never reach peers (their version vector
/// already covers those ids, and a snapshot that carries them is
/// refused); inbound, importing the peer's history
/// into the forked doc corrupts loro-internal's causal state (panic in
/// `loro-internal-1.12.0/src/container/richtext/richtext_state.rs`
/// `insert_elem_at_entity_index` under debug assertions; silent state
/// corruption in release). The RESET therefore bumps a persisted
/// `app_settings` epoch (`crate::loro::peer_epoch`) in the same
/// transaction that wipes the CRDT sidecar, and every engine built
/// after the reset derives its `PeerID` from this salted mapping —
/// a brand-new peer identity whose counters can safely restart at 0.
///
/// ## Stability contract — same rules as [`peer_id_from_device_id`]
///
/// - `epoch == 0` (the lifetime value for any vault that never went
///   through a snapshot RESET) MUST return exactly
///   `peer_id_from_device_id(device_id)` — existing vaults keep their
///   wire-visible `PeerID` with no migration.
/// - For `epoch > 0` the salted byte layout below
///   (`device_id ‖ 0x00 ‖ "loro-peer-epoch" ‖ 0x00 ‖ epoch_le_u64`)
///   is a pinned wire-format contract: a device that re-derives its
///   post-reset `PeerID` on every boot must land on the same value
///   forever. The `peer_id_for_epoch_is_stable_against_known_values`
///   test pins the mapping; changing it requires the same coordinated
///   migration as changing `peer_id_from_device_id`.
///
/// The NUL separators make the encoding injective for any `device_id`
/// (production device ids are UUID strings and never contain NUL), so
/// distinct `(device_id, epoch)` pairs hash distinct byte strings; the
/// collision math in [`peer_id_from_device_id`] applies unchanged.
pub fn peer_id_for_epoch(device_id: &str, epoch: u64) -> PeerID {
    if epoch == 0 {
        return peer_id_from_device_id(device_id);
    }
    let mut buf = Vec::with_capacity(device_id.len() + 25);
    buf.extend_from_slice(device_id.as_bytes());
    buf.push(0);
    buf.extend_from_slice(b"loro-peer-epoch");
    buf.push(0);
    buf.extend_from_slice(&epoch.to_le_bytes());
    xxhash_rust::xxh3::xxh3_64(&buf)
}

/// **Legacy** top-level LoroMap key holding the per-block sub-maps of
/// the v1 flat-map engine model (`loro_doc.getMap("blocks")`
/// -> `LoroMap<block_id, BlockData>`, where `BlockData` carried the
/// `parent_id`/`position` scalars directly).
///
/// Retained **only** as the v1-detection sentinel for
/// [`LoroEngine::reject_legacy_v1_snapshot`]: a v2 doc never carries a
/// non-empty `blocks` map, so a non-empty one means a stray v1 snapshot, which
/// is now rejected loudly rather than migrated. No read/write path touches this
/// root — the block hierarchy is the tree at [`BLOCKS_TREE_ROOT`].
const LEGACY_BLOCKS_ROOT: &str = "blocks";

/// Top-level [`LoroTree`] key holding the block hierarchy.
///
/// Each block is a tree node (`TreeID`); the node's **meta map**
/// (`tree.get_meta(node)`) carries the scalar fields ([`FIELD_BLOCK_ID`],
/// [`FIELD_BLOCK_TYPE`], [`FIELD_CONTENT`] as a `LoroText`, [`FIELD_POSITION`],
/// [`FIELD_DELETED_AT`]). Parent = the tree parent (convergent, cycle-safe
/// move-CRDT); sibling order is the tree's native **fractional index** —
/// the SQL `position` column is a *derived* dense 1-based rank reprojected from
/// [`Self::children_ordered_block_ids`], not an independent sort key. The `i64`
/// [`FIELD_POSITION`] meta is written only on the legacy op-replay path (to
/// reproduce the position-scheme `ORDER BY position ASC, id ASC` while converting an
/// old op to a fractional slot) and as the migration's read-once input; it is
/// not the live sibling-order source. Soft-delete sets/clears
/// [`FIELD_DELETED_AT`] (the node survives in the tree for restore + the SQL
/// descendant-cascade derivation); purge calls `tree.delete` (hard remove).
const BLOCKS_TREE_ROOT: &str = "blocks_tree";

/// Top-level LoroMap key holding per-block properties.  Each value is
/// a `LoroMap<key, value>` with LWW semantics — overwriting a key on
/// two peers concurrently resolves via Loro's per-key LWW. The map is a
/// mergeable child (`ensure_mergeable_map`), so two devices that each give a
/// block its first property write into one map (#7838). Docs written before
/// that hold a regular container in the slot, read and written in place.
const BLOCK_PROPERTIES_ROOT: &str = "block_properties";

/// Top-level LoroMap key holding per-block tag associations.
///
/// ## Current shape: name-keyed LoroMap
///
/// Each value is a `LoroMap` keyed by the tag's **normalized name**
/// ([`agaric_core::tag_norm::normalize_tag_name`] over the tag block's
/// `content` at apply time), whose entry value is the `tag_id` ULID
/// string (what SQL `block_tags.tag_id` needs). When the tag block is
/// not present in this doc (cross-space
/// tag, purged tag block, out-of-order replay) or its normalized name
/// is empty, the key degrades to the raw `tag_id` — keys can't collide
/// across the two namespaces because normalized names carry no ASCII
/// uppercase while ULIDs minted by `agaric_core::ulid` are uppercase
/// Crockford base32 (worst case on a freak collision: two same-key
/// tags coalesce, which is what name-keyed identity means anyway).
/// A tag in the Trash whose name key a new tag of that name takes on the
/// same block is kept under its raw `tag_id` too (`apply_add_tag`).
///
/// **Why a map**: a `LoroList<String>` deduped with a local
/// check-then-push is NOT convergent — two peers concurrently adding the
/// same tag each pass the local check and the list CRDT keeps both
/// inserts after merge, so removing one occurrence leaves the other to
/// resurrect the tag in SQL via
/// `reproject_block_tags_from_engine`. A map keyed by tag identity
/// makes duplicates unrepresentable: concurrent same-key inserts
/// resolve to ONE entry by Loro's per-key LWW (lamport, then peer-id
/// tiebreak — `MapValue::cmp` in loro-internal 1.12
/// `delta/map_delta.rs`, applied in `state/map_state.rs`), and keying
/// by *name* additionally converges concurrent adds of two same-named
/// tag blocks by construction. Map state iterates in BTreeMap
/// key order, so `read_tags` is deterministic.
///
/// ## Legacy shape: LoroList (read + remove only)
///
/// Older docs hold a `LoroList<String>` of tag_ids in the slot,
/// possibly already containing duplicate elements. The list is kept in
/// place (no structural migration — overwriting the slot with a map
/// container is itself a lossy concurrent operation) with in-place
/// semantics that tolerate duplicates: `read_tags` dedupes,
/// `apply_remove_tag` deletes ALL occurrences, and `apply_add_tag` keeps
/// the check-then-push (a concurrent duplicate is still representable
/// there but harmless — reads flatten it and removal sweeps it).
///
/// The map is a mergeable child, as under [`BLOCK_PROPERTIES_ROOT`]. A
/// regular container an older build made (either shape) still races a map
/// first made elsewhere before the two devices met: one of the two wins
/// whole.
const BLOCK_TAGS_ROOT: &str = "block_tags";

/// Top-level LoroMap key holding each page's aliases: per page a
/// mergeable `LoroMap` keyed by [`page_alias_key`], valued by the alias as
/// written. See [`aliases`](self::aliases).
const PAGE_ALIASES_ROOT: &str = "page_aliases";

/// Top-level LoroMap key holding the space's property definitions:
/// per declared key one plain map value `{value_type, options}`. See
/// [`property_defs`](self::property_defs).
const PROPERTY_DEFINITIONS_ROOT: &str = "property_definitions";

/// Top-level LoroMap key holding attachment metadata: per block a
/// mergeable `LoroMap` keyed by attachment id, whose entries are mergeable
/// field maps. See [`attachments`](self::attachments).
const BLOCK_ATTACHMENTS_ROOT: &str = "block_attachments";

// Field keys inside a tree node's meta map.  Kept as &'static str constants
// so the round-trip read path uses the same key strings the writer used.
const FIELD_BLOCK_ID: &str = "block_id";
const FIELD_BLOCK_TYPE: &str = "block_type";
const FIELD_CONTENT: &str = "content";
/// Legacy sibling-order sort key. Retired as the *ordering source* in
/// favour of Loro's native fractional index, but still written by the legacy
/// position-based apply path so historical op-log replay can convert a sparse
/// `position` into a sibling slot. New-scheme blocks carry no `position` meta;
/// their order is the tree's fractional index and their SQL `position` column
/// is the dense 1-based rank derived from [`LoroTree::children`].
const FIELD_POSITION: &str = "position";
const FIELD_DELETED_AT: &str = "deleted_at";
/// When a space move put the block in this doc, in ms: see
/// [`LoroEngine::stamp_moved_at`]. Optional, and a build that does not know
/// the key reads the node without it.
const FIELD_MOVED_AT: &str = "moved_at";
/// On a node purged because its page moved to another space: the
/// [`FIELD_MOVED_AT`] it has there. See [`LoroEngine::mark_left_at`].
const FIELD_LEFT_AT: &str = "left_at";
/// On the block a space move took along, where it went: what the moving device
/// had of each doc the block was in. See [`LoroEngine::note_what_the_move_saw`].
const FIELD_MOVE_SAW: &str = "move_saw";
/// On a block that a space move's own [`FIELD_MOVE_SAW`] does not tell of: how
/// much of each doc its copy is from. See [`LoroEngine::note_what_the_copy_saw`].
const FIELD_COPY_SAW: &str = "copy_saw";
/// On a block a space move took along while no doc held it: what this device had
/// written on it, as JSON. See [`LoroEngine::note_writes_in_the_seed`].
const FIELD_SEED_WROTE: &str = "seed_wrote";
/// On a node merged into another one of its block and then deleted. See
/// [`LoroEngine::merge_twin_nodes`].
const FIELD_MERGED: &str = "merged";
/// The commit message of what a device writes that is no edit of its user, and
/// so has not to follow the block on: to merge two copies of a block, or to
/// purge one.
const NO_EDIT: &str = "no edit";

/// Top-level LoroMap root holding engine-wide scalar metadata (not per-block).
const ENGINE_META_ROOT: &str = "engine_meta";
/// Key under [`ENGINE_META_ROOT`] recording the sibling-order scheme version a
/// doc was last written/migrated to. Absent (== 0) ⇒ a position-scheme snapshot whose
/// sibling order lives only in the `position` meta and must be migrated to the
/// fractional index on import. `1` ⇒ fractional-index order is authoritative.
const FIELD_SIBLING_ORDER_V: &str = "sibling_order_v";
/// Current sibling-order scheme version. Bump only with a new migration.
const SIBLING_ORDER_VERSION: i64 = 1;

/// Engine on-disk format version. `1` = the legacy flat-map block model
/// (unsupported); `2` = the [`LoroTree`] block hierarchy;
/// `3` = adds the `page_aliases` root; `4` = adds the
/// `block_attachments` root; `5` = the doc is unchanged, but its sync
/// bytes travel raw after a header frame instead of inside the JSON;
/// `6` = adds the per-space `property_definitions` root; `7` = a
/// property slot may hold a list value and a definition may be `multiple`;
/// `8` = a property definition may be `datetime`; `9` = a
/// property definition may carry a `description`; `10` = the doc is
/// unchanged, but a space move stamps `FIELD_MOVED_AT` and the copy moved
/// last is the one kept (#7586): the move of a build that stamps nothing
/// would lose to an older copy that carries a stamp, and the page be purged
/// everywhere. A block's property and tag maps are mergeable from `10` on
/// too (#7838): an older build's purge hides one without emptying it, so
/// what it held would come back with the block.
/// Each bump makes the sync handshake turn away a peer that would carry state
/// it cannot project, or bytes it cannot read. [`LoroEngine::import`]
/// rejects a stray v1 snapshot loudly via
/// `LoroEngine::reject_legacy_v1_snapshot` instead of migrating it.
///
/// This version is *stamped* into `ENGINE_META_ROOT` under
/// `FIELD_FORMAT_VERSION` on export and *checked* on import, so a
/// well-formed-but-newer-than-supported Loro blob is rejected up front rather
/// than trusted and left to fail downstream on the projection path. See
/// `LoroEngine::stamp_format_version` / `LoroEngine::reject_unknown_format_version`.
///
/// A bump ships with a migration in the same commit: an older build skips a
/// snapshot it cannot read and its next save overwrites it, so the migration
/// makes such a build refuse the vault at the migration check instead of
/// opening it. `10` added none: the release before it ends at migration 0139
/// and three later ones were already in.
pub const ENGINE_FORMAT_VERSION: u32 = 10;
/// Key under [`ENGINE_META_ROOT`] recording the engine format version a doc was
/// written under. Stored as a Loro `I64`. Absent ⇒ an unstamped export;
/// such docs are *accepted* — see
/// [`LoroEngine::reject_unknown_format_version`] for the backward-compat reasoning.
const FIELD_FORMAT_VERSION: &str = "format_version";

/// Read-back projection of a block's state from the Loro doc.
///
/// The full Block shape (`todo_state`, `priority`, etc.) lives in
/// derived columns and is composed at the materializer boundary, not
/// the engine boundary.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BlockSnapshot {
    pub block_id: String,
    pub block_type: String,
    pub content: String,
    pub parent_id: Option<String>,
    /// Dense 1-based rank among the parent's children in fractional-index order,
    /// projected into the SQL `position` column — not the legacy
    /// `FIELD_POSITION` meta value.
    pub position: i64,
}

/// A property value as the engine stores it natively.
///
/// `Num`/`Bool` are persisted as native `LoroValue::Double`/`Bool` so the
/// engine is type-lossless; `Str` covers text/date/ref/select (all
/// `LoroValue::String` in Loro — disambiguated at the SQL projection by
/// `property_definitions.value_type`; this is the encoding chosen for the
/// Open kept reversible and migration-free). `Null` is an
/// explicit clear, distinct from a key being absent. `List` is one plain
/// `LoroValue::List` in the slot, never a container, so two devices that write
/// one list concurrently keep the later write whole.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PropertyValue {
    Str(String),
    Num(f64),
    Bool(bool),
    List(PropertyList),
    Null,
}

impl From<&agaric_store::op::SetPropertyPayload> for PropertyValue {
    /// The value a `SetProperty` payload sets, mapped as its
    /// `PropertyValueFields` are.
    ///
    /// Single source of truth for the payload→engine value mapping shared by
    /// `merge::engine_apply` and the materializer `apply_set_property_via_loro`
    /// handler. Callers that need to observe a multi-value-field op
    /// (e.g. `engine_apply`'s divergence warn) inspect the payload
    /// themselves; this mapping just applies the precedence coercion.
    fn from(p: &agaric_store::op::SetPropertyPayload) -> Self {
        Self::from(&p.value())
    }
}

impl From<&agaric_store::op::PropertyValueFields> for PropertyValue {
    /// Coerce typed value fields into the engine's native [`PropertyValue`] by
    /// precedence (text→num→date→ref→bool→list); no field set ⇒ an explicit
    /// [`PropertyValue::Null`] clear. text/date/ref all map to
    /// [`PropertyValue::Str`] (disambiguated at the SQL projection by
    /// `property_definitions.value_type`).
    fn from(v: &agaric_store::op::PropertyValueFields) -> Self {
        if let Some(text) = &v.value_text {
            PropertyValue::Str(text.clone())
        } else if let Some(num) = v.value_num {
            PropertyValue::Num(num)
        } else if let Some(date) = &v.value_date {
            PropertyValue::Str(date.clone())
        } else if let Some(r) = &v.value_ref {
            PropertyValue::Str(r.as_str().to_owned())
        } else if let Some(b) = v.value_bool {
            PropertyValue::Bool(b)
        } else if let Some(list) = &v.value_list {
            PropertyValue::List(list.clone())
        } else {
            PropertyValue::Null
        }
    }
}

impl From<&PropertyListItem> for PropertyValue {
    /// A list's item as a single value of its kind.
    fn from(item: &PropertyListItem) -> Self {
        match item {
            PropertyListItem::Text(s) => PropertyValue::Str(s.clone()),
            PropertyListItem::Num(n) => PropertyValue::Num(*n),
        }
    }
}

impl PropertyValue {
    /// Native `LoroValue` to persist in the engine.
    fn to_loro(&self) -> LoroValue {
        match self {
            PropertyValue::Str(s) => LoroValue::from(s.as_str()),
            PropertyValue::Num(n) => LoroValue::Double(*n),
            PropertyValue::Bool(b) => LoroValue::Bool(*b),
            PropertyValue::List(list) => LoroValue::from(
                list.0
                    .iter()
                    .map(|item| match item {
                        PropertyListItem::Text(s) => LoroValue::from(s.as_str()),
                        PropertyListItem::Num(n) => LoroValue::Double(*n),
                    })
                    .collect::<Vec<_>>(),
            ),
            PropertyValue::Null => LoroValue::Null,
        }
    }

    /// Recover a `PropertyValue` from a stored `LoroValue`. Accepts a list of
    /// strings and numbers, and every
    /// scalar the engine may hold — including legacy `String`-encoded
    /// numbers/bools written before §2.1 (they stay `Str` and are recovered
    /// by `value_type` at projection, so this is fully back-compatible and
    /// needs no snapshot migration).
    fn from_loro(v: LoroValue) -> Result<PropertyValue, AppError> {
        match v {
            LoroValue::Null => Ok(PropertyValue::Null),
            LoroValue::String(s) => Ok(PropertyValue::Str((*s).clone())),
            LoroValue::Double(n) => Ok(PropertyValue::Num(n)),
            // `PropertyValue` has no integer variant — i64 payloads are stored
            // as `Num(f64)`. This is exact for every integer in the f64-safe
            // range `[-(2^53), 2^53]`, which covers the date-ms / priority ints
            // actually written today. Larger magnitudes (a future nanosecond
            // timestamp, 64-bit id, or large counter) silently lose precision
            // in the cast, so guard with a loud warning to make the truncation
            // observable rather than corrupting data invisibly. Reworking this
            // into a lossless `PropertyValue::Int(i64)` variant (the eventual
            // fix) touches every match arm, the SQL projection, and the wire
            // types, so it is deliberately left as future work.
            LoroValue::I64(i) => {
                // 2^53 is the largest magnitude for which every integer is
                // representable exactly as f64; `unsigned_abs` avoids the
                // `i64::MIN` overflow that plain `abs()` would hit.
                if i.unsigned_abs() > (1u64 << 53) {
                    tracing::warn!(
                        value = i,
                        "loro: i64 property value exceeds the f64-exact integer \
                         range (|i| > 2^53); precision is lost converting to \
                         PropertyValue::Num (see #1542)"
                    );
                }
                Ok(PropertyValue::Num(i as f64))
            }
            LoroValue::Bool(b) => Ok(PropertyValue::Bool(b)),
            LoroValue::List(items) => items
                .iter()
                .map(|item| match item {
                    LoroValue::String(s) => Ok(PropertyListItem::Text((**s).clone())),
                    LoroValue::Double(n) => Ok(PropertyListItem::Num(*n)),
                    LoroValue::I64(i) => Ok(PropertyListItem::Num(*i as f64)),
                    other => Err(AppError::validation(format!(
                        "loro: list item expected a string or a number, got {other:?}"
                    ))),
                })
                .collect::<Result<Vec<_>, _>>()
                .map(|items| PropertyValue::List(PropertyList(items))),
            other => Err(AppError::validation(format!(
                "loro: property value expected a scalar or a list, got {other:?}"
            ))),
        }
    }

    /// `self` as a list's item: a string or a number, and `None` for
    /// any other value.
    pub fn into_list_item(self) -> Option<PropertyListItem> {
        match self {
            PropertyValue::Str(s) => Some(PropertyListItem::Text(s)),
            PropertyValue::Num(n) => Some(PropertyListItem::Num(n)),
            PropertyValue::Bool(_) | PropertyValue::List(_) | PropertyValue::Null => None,
        }
    }

    /// Lossy string view for the legacy string-returning read paths and
    /// parity/debug callers. `Null` → `None`.
    pub fn as_legacy_string(&self) -> Option<String> {
        match self {
            PropertyValue::Str(s) => Some(s.clone()),
            PropertyValue::Num(n) => Some(n.to_string()),
            PropertyValue::Bool(b) => Some(b.to_string()),
            PropertyValue::List(list) => Some(list.to_json()),
            PropertyValue::Null => None,
        }
    }
}

/// Production-side wrapper around a `LoroDoc`.  Owns one document per
/// space.
///
/// ## Block hierarchy: [`LoroTree`]
///
/// Blocks are a [`LoroTree`] at `BLOCKS_TREE_ROOT`. `create`/`move`/
/// `delete`/`purge` map to tree ops; the parent is the tree structure, so
/// the engine gets Loro's **move-CRDT convergence and deterministic cycle
/// rejection** ([`loro::TreeID`] moves that would form a cycle fail with
/// `CyclicMoveError` locally and are resolved deterministically on merge)
/// for free, with no hand-rolled cycle/position edge-case handling.
///
/// **Sibling order is the tree's native fractional index**. The SQL
/// `position` column is a *derived* dense 1-based rank, reprojected from
/// [`Self::children_ordered_block_ids`] in the transaction of every create/move, so
/// `ORDER BY position, id` pagination and the frontend stay on integer
/// positions while the CRDT owns rank + concurrent-reorder convergence (equal
/// fractional indices tie-break by `idlp`). The index is Loro's default one, at
/// jitter `0`: the smallest encoding, and concurrent inserts at the same slot
/// still converge (`concurrent_reorder_converges`).
/// Ops carry a 0-based sibling **slot** (`index`/`new_index`); Loro derives the
/// convergent fractional key at apply time. The legacy `i64` `FIELD_POSITION`
/// meta survives only as the replay-conversion input for position-scheme ops
/// and the one-time import migration
/// (`Self::migrate_legacy_sibling_order_if_needed`).
///
/// ## `block_id ↔ TreeID` indirection
///
/// Tree ops take `TreeID`s but the domain identity is the ULID `block_id`
/// (stored in node meta under `FIELD_BLOCK_ID`). `Self::index` caches
/// the `block_id → TreeID` map: it is maintained incrementally on the local
/// `apply_*` write path and rebuilt wholesale from node meta after any
/// `import` (see `Self::rebuild_index`).
pub struct LoroEngine {
    doc: LoroDoc,
    /// `block_id` (ULID) → `TreeID` lookup. A derived cache of the tree's
    /// node-meta `block_id`s — authoritative source is the tree itself.
    index: HashMap<String, TreeID>,
    /// `block_id → intended parent block_id` for nodes whose parent was not
    /// yet present in the engine when the create/move was applied (e.g.
    /// out-of-order replay). Attached to the real parent once it appears.
    /// Essentially never populated in practice (op-log replay is seq-ordered
    /// and the UI creates parents first) — a correctness safety net.
    pending_parent: HashMap<String, String>,
}

impl LoroEngine {
    /// Fresh, empty document.  Loro auto-assigns a random peer id on
    /// first commit; for any path that needs a stable peer id (sync,
    /// op-log replay) use [`LoroEngine::with_peer_id`].
    pub fn new() -> Self {
        Self {
            doc: LoroDoc::new(),
            index: HashMap::new(),
            pending_parent: HashMap::new(),
        }
    }

    /// Construct a `LoroEngine` whose Loro peer id is derived
    /// deterministically from the `device_id` string (UUID-v4 in
    /// production — see [`peer_id_from_device_id`]).
    ///
    /// Returns an error rather than panicking on the off-chance
    /// `set_peer_id` rejects the value.  Loro's 1.12 source treats
    /// `set_peer_id` failure on a fresh doc as an internal-invariant
    /// violation (the doc has no ops yet), but we surface it as a
    /// validation error rather than panic so any call-site fault is
    /// reportable cleanly.
    pub fn with_peer_id(device_id: &str) -> Result<Self, AppError> {
        Self::with_peer_id_epoch(device_id, 0)
    }

    /// [`Self::with_peer_id`] with an explicit peer-id epoch.
    ///
    /// `epoch == 0` is byte-for-byte the legacy [`Self::with_peer_id`]
    /// mapping; `epoch > 0` derives a fresh `PeerID` via
    /// [`peer_id_for_epoch`] so a post-snapshot-RESET engine never
    /// re-mints `(peer, counter)` ids that collide with the device's
    /// pre-reset op history still held by peers. Production callers
    /// (`LoroEngineRegistry::for_space`, `rehydrate_registry`) pass the
    /// registry's current epoch, loaded from `app_settings` at boot and
    /// bumped inside the RESET transaction.
    pub fn with_peer_id_epoch(device_id: &str, epoch: u64) -> Result<Self, AppError> {
        let doc = LoroDoc::new();
        let peer = peer_id_for_epoch(device_id, epoch);
        doc.set_peer_id(peer).map_err(|e| {
            AppError::validation(format!(
                "loro: set_peer_id from device_id {device_id} failed: {e}"
            ))
        })?;
        Ok(Self {
            doc,
            index: HashMap::new(),
            pending_parent: HashMap::new(),
        })
    }

    /// Read back the engine's current Loro peer id.  Useful for
    /// asserting that two engines built from the same `device_id`
    /// landed on the same peer.
    pub fn peer_id(&self) -> PeerID {
        self.doc.peer_id()
    }
}

// -----------------------------------------------------------------
// Cohesive `impl LoroEngine` submodules. Rust allows the
// inherent impl to be split across files in one module; each submodule
// below holds one responsibility cluster and shares this module's
// private struct fields, consts, and free helpers via `use super::*`.
// -----------------------------------------------------------------

/// Tree slot/position mechanics, the `block_id -> TreeID` index, and the
/// pending-parent reconciler.
mod tree;

/// One-time migration of a position-scheme doc to fractional sibling order.
mod migration;

/// Op-application handlers (`apply_*` + their shared create/move impls).
mod apply;

/// Page aliases: apply, read, and the key an alias is filed under.
mod aliases;
pub use aliases::page_alias_key;

/// Property definitions: apply and read.
mod property_defs;

/// Attachment metadata: apply and read.
mod attachments;
pub use attachments::{AttachmentFields, EngineAttachment};

/// Read-back getters and queries (`read_*`, `list_children_walk`,
/// `count_alive_blocks`).
mod reads;

/// What a remote purge must not take.
mod keep;
pub use keep::KeptLocalText;

mod unseen;
pub use unseen::{BlockCopy, BlockWrite, Brought, MoveSaw, NodeTrace, Unseen, UnseenWrites};

/// The seeded spaces' blocks, imported from one fixed change on every device.
mod seeded;
pub use seeded::{SEEDED_GENESES, SeededGenesis};

/// Snapshot import/export I/O and the legacy-v1 rejection.
mod snapshot;
/// How the caller should refresh the inherited-tag cache after an import.
/// `pub` (not `pub(crate)`) so the app-crate sync/materializer callers reach it
/// as `crate::loro::engine::TagScope` across the crate boundary.
pub use snapshot::{ImportDelta, ImportPayload, SavedRowsImport, TagScope, is_used_op_id};

/// Sync-update generation + inbound-blob inspection.
mod sync;
/// Batched boot-replay blob gate verdict — `pub` for the same
/// cross-crate reason as `TagScope` (the sync crate drives the batch).
pub use sync::{InboundBlobScreen, ReplayBlobGate};
#[cfg(any(test, feature = "test-util"))]
pub use tree::sibling_read_spy;

/// Rollback-safe engine-apply staging primitives (`fork_staging`).
mod staging;

/// Process-global observability for cycle-rejected reparents.
pub mod cycle_rejected_metrics;

impl Default for LoroEngine {
    fn default() -> Self {
        Self::new()
    }
}

// ---------------------------------------------------------------------------
// Read helpers — extract a typed scalar from a nested LoroMap value
// slot.  Loro returns `Option<ValueOrContainer>`; we unwrap the inner
// LoroValue and then narrow it.  These return `AppError::Validation`
// for any shape-mismatch (writer / reader drift).
// ---------------------------------------------------------------------------

fn ctx_err(inner: &AppError, ctx: &str) -> AppError {
    AppError::validation(format!("loro: {ctx}: {inner}"))
}

/// True iff `e` is LoroTree's deterministic cycle-rejection error — a
/// `mov` whose target would become an ancestor of itself. The block
/// hierarchy uses this to skip (not fail on) a cycle-forming reparent that
/// reaches the engine despite the command-layer guard.
fn is_cyclic_move(e: &LoroError) -> bool {
    matches!(e, LoroError::TreeError(LoroTreeError::CyclicMoveError))
}

fn read_value(map: &LoroMap, key: &str) -> Result<Option<LoroValue>, AppError> {
    let Some(voc) = map.get(key) else {
        return Ok(None);
    };
    let value = voc.into_value().map_err(|_| {
        AppError::validation(format!("loro: expected scalar at key {key}, got container"))
    })?;
    Ok(Some(value))
}

fn read_string(map: &LoroMap, key: &str) -> Result<String, AppError> {
    let value = read_value(map, key)?
        .ok_or_else(|| AppError::validation(format!("loro: missing key {key}")))?;
    match value {
        LoroValue::String(s) => Ok((*s).clone()),
        other => Err(AppError::validation(format!(
            "loro: key {key}: expected String, got {other:?}"
        ))),
    }
}

fn read_text(map: &LoroMap, key: &str) -> Result<String, AppError> {
    let voc = map
        .get(key)
        .ok_or_else(|| AppError::validation(format!("loro: missing key {key}")))?;
    let container = voc.into_container().map_err(|_| {
        AppError::validation(format!("loro: key {key}: expected container, got scalar"))
    })?;
    let text: LoroText = container.into_text().map_err(|_| {
        AppError::validation(format!(
            "loro: key {key}: expected LoroText, got other container"
        ))
    })?;
    Ok(text.to_string())
}

/// Read a node-meta `deleted_at` slot: `None` for an absent slot or an
/// explicit `Null` (alive), `Some(ts)` for a soft-delete timestamp.
fn read_deleted_at_meta(meta: &LoroMap, block_id: &str) -> Result<Option<String>, AppError> {
    match meta.get(FIELD_DELETED_AT) {
        None => Ok(None),
        Some(voc) => {
            let value = voc.into_value().map_err(|_| {
                AppError::validation(format!("loro: block {block_id} deleted_at is not a scalar"))
            })?;
            match value {
                LoroValue::Null => Ok(None),
                LoroValue::String(s) => Ok(Some((*s).clone())),
                other => Err(AppError::validation(format!(
                    "loro: block {block_id}: deleted_at expected String|Null, got {other:?}"
                ))),
            }
        }
    }
}

fn block_map_get_text(
    block_map: &LoroMap,
    field: &str,
    block_id: &str,
    ctx: &str,
) -> Result<LoroText, AppError> {
    let value = block_map.get(field).ok_or_else(|| {
        AppError::validation(format!(
            "loro: {ctx}: block {block_id} has no {field} field"
        ))
    })?;
    value
        .into_container()
        .map_err(|_| {
            AppError::validation(format!(
                "loro: {ctx}: block {block_id} {field} slot is not a container"
            ))
        })?
        .into_text()
        .map_err(|_| {
            AppError::validation(format!(
                "loro: {ctx}: block {block_id} {field} is not a LoroText"
            ))
        })
}

/// Clamp a requested sibling slot to `0..=max` so `create_at`/`mov_to` never
/// error on an out-of-range index (e.g. a stale frontend slot or a converted
/// legacy position past the current child count). Clamping degrades to
/// "append at end" rather than failing the whole op.
fn clamp_slot(slot: usize, max: usize) -> usize {
    slot.min(max)
}

fn read_i64(map: &LoroMap, key: &str) -> Result<i64, AppError> {
    let value = read_value(map, key)?
        .ok_or_else(|| AppError::validation(format!("loro: missing key {key}")))?;
    match value {
        LoroValue::I64(n) => Ok(n),
        other => Err(AppError::validation(format!(
            "loro: key {key}: expected I64, got {other:?}"
        ))),
    }
}

// ---------------------------------------------------------------------------
// Tag-container helpers.  Centralised so
// `apply_add_tag` / `apply_remove_tag` / `read_tags` share one source of truth
// for the per-block container shape sniffing and the LoroList<String> ->
// String mapping on the legacy path.
// ---------------------------------------------------------------------------

/// The two shapes a per-block [`BLOCK_TAGS_ROOT`] slot can hold (see
/// the constant's docstring): the current name-keyed `LoroMap` or a
/// legacy `LoroList` kept in place.
enum TagsSlot {
    Map(LoroMap),
    List(LoroList),
}

/// Sniff the per-block tag container under the `block_tags` root.
/// `Ok(None)` when the block has no slot; an error when the slot holds
/// a scalar or an unexpected container type (writer/reader drift —
/// fail loudly).  `ctx` is the operation name (e.g. `"add_tag"`) for
/// error-context prefixing.
fn tags_slot(tags_root: &LoroMap, block_id: &str, ctx: &str) -> Result<Option<TagsSlot>, AppError> {
    let Some(voc) = tags_root.get(block_id) else {
        return Ok(None);
    };
    let container = voc.into_container().map_err(|_| {
        AppError::validation(format!(
            "loro: {ctx} block {block_id} tags slot is not a container"
        ))
    })?;
    match container {
        Container::Map(map) => Ok(Some(TagsSlot::Map(map))),
        Container::List(list) => Ok(Some(TagsSlot::List(list))),
        other => Err(AppError::validation(format!(
            "loro: {ctx} block {block_id} tags slot is neither a LoroMap \
             nor a legacy LoroList (got {:?})",
            other.get_type()
        ))),
    }
}

/// Walk a `LoroList` looking for an exact-string match; on any
/// non-string element this returns `false` (the writer only ever
/// pushes strings — a non-string element would be a writer/reader
/// drift, but at the contains check we degrade gracefully so a
/// corrupted list does not crash the apply path).
fn list_contains_string(list: &LoroList, needle: &str) -> bool {
    list_find_string(list, needle).is_some()
}

/// Return the index of the first `LoroValue::String` element matching
/// `needle`, or `None` if absent.  Walks the list via `len()` + `get()`
/// because `LoroList::for_each` exposes only the value, not the index.
fn list_find_string(list: &LoroList, needle: &str) -> Option<usize> {
    let len = list.len();
    for idx in 0..len {
        let Some(voc) = list.get(idx) else { continue };
        if let Ok(LoroValue::String(s)) = voc.into_value()
            && s.as_str() == needle
        {
            return Some(idx);
        }
    }
    None
}

/// Test-only `tracing` capture: run `f` under a throwaway subscriber and hand
/// back its result together with everything it logged, so a test can pin that a
/// path warns — or stays quiet. `set_default` is thread-scoped, so this needs
/// no process isolation.
#[cfg(test)]
pub(crate) mod test_log_capture {
    use tracing_subscriber::layer::SubscriberExt;

    #[derive(Clone, Default)]
    struct LogBufWriter(std::sync::Arc<std::sync::Mutex<Vec<u8>>>);
    impl std::io::Write for LogBufWriter {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(buf);
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for LogBufWriter {
        type Writer = LogBufWriter;
        fn make_writer(&'a self) -> Self::Writer {
            self.clone()
        }
    }

    pub(crate) fn capture_logs<R>(f: impl FnOnce() -> R) -> (R, String) {
        let writer = LogBufWriter::default();
        let subscriber = tracing_subscriber::registry().with(
            tracing_subscriber::fmt::layer()
                .with_writer(writer.clone())
                .with_ansi(false)
                .with_level(true)
                .with_target(false),
        );
        let result = {
            let _guard = tracing::subscriber::set_default(subscriber);
            f()
        };
        let logs = String::from_utf8_lossy(&writer.0.lock().unwrap()).into_owned();
        (result, logs)
    }
}

#[cfg(test)]
mod tests {
    use super::peer_id_from_device_id;

    // The engine stores property values with their native type
    // (Num/Bool) and round-trips them losslessly via `read_all_properties_typed`,
    // while the legacy string path stays back-compatible.
    #[test]
    fn typed_property_values_round_trip() {
        use super::{LoroEngine, PropertyValue};
        let mut e = LoroEngine::new();
        e.apply_set_property_typed("B1", "count", &PropertyValue::Num(3.5))
            .unwrap();
        e.apply_set_property_typed("B1", "done", &PropertyValue::Bool(true))
            .unwrap();
        e.apply_set_property_typed("B1", "title", &PropertyValue::Str("hi".into()))
            .unwrap();
        e.apply_set_property_typed("B1", "cleared", &PropertyValue::Null)
            .unwrap();

        let mut typed = e.read_all_properties_typed("B1").unwrap();
        typed.sort_by(|a, b| a.0.cmp(&b.0));
        assert_eq!(
            typed,
            vec![
                ("cleared".to_string(), PropertyValue::Null),
                ("count".to_string(), PropertyValue::Num(3.5)),
                ("done".to_string(), PropertyValue::Bool(true)),
                ("title".to_string(), PropertyValue::Str("hi".to_string())),
            ]
        );

        // The string shim still works and stores a String value.
        e.apply_set_property("B1", "note", Some("x")).unwrap();
        assert_eq!(
            e.read_all_properties_typed("B1")
                .unwrap()
                .into_iter()
                .find(|(k, _)| k == "note"),
            Some(("note".to_string(), PropertyValue::Str("x".to_string())))
        );
    }

    #[test]
    fn into_list_item_keeps_strings_and_numbers_only() {
        use super::{PropertyList, PropertyListItem, PropertyValue};
        assert_eq!(
            PropertyValue::Str("a".into()).into_list_item(),
            Some(PropertyListItem::Text("a".into()))
        );
        assert_eq!(
            PropertyValue::Num(2.0).into_list_item(),
            Some(PropertyListItem::Num(2.0))
        );
        assert_eq!(PropertyValue::Bool(true).into_list_item(), None);
        assert_eq!(PropertyValue::Null.into_list_item(), None);
        assert_eq!(
            PropertyValue::List(PropertyList(vec![])).into_list_item(),
            None
        );
    }

    // `from_loro` casts `LoroValue::I64` to `Num(f64)`, which is exact
    // only inside the f64-safe integer range `[-(2^53), 2^53]`. The conversion
    // is kept (a lossless `Int` variant is future work), but magnitudes beyond
    // that range must emit a loud `warn!` so the precision loss is observable
    // instead of silent. The in-range value below also pins that ordinary
    // date-ms / priority ints stay quiet.
    #[test]
    fn from_loro_i64_warns_only_beyond_f64_exact_range() {
        use super::{AppError, LoroValue, PropertyValue};

        let capture = |v: LoroValue| -> (Result<PropertyValue, AppError>, String) {
            super::test_log_capture::capture_logs(|| PropertyValue::from_loro(v))
        };

        // Just past the boundary: 2^53 + 1 cannot be represented exactly as
        // f64 — the guard must fire a WARN and the value still maps to `Num`.
        let big = (1i64 << 53) + 1;
        let (result, logs) = capture(LoroValue::I64(big));
        assert_eq!(result.unwrap(), PropertyValue::Num(big as f64));
        assert!(
            logs.contains("WARN") && logs.contains("2^53"),
            "i64 beyond the f64-exact range must emit a precision-loss WARN, captured: {logs:?}"
        );

        // Negative side of the boundary likewise warns (and `i64::MIN`, which
        // plain `abs()` could not handle, must not panic).
        let (_, neg_logs) = capture(LoroValue::I64(i64::MIN));
        assert!(
            neg_logs.contains("WARN"),
            "large-magnitude negative i64 must also warn, captured: {neg_logs:?}"
        );

        // A representative in-range date-ms value (and the exact +/-2^53
        // boundary, which IS f64-exact) must convert silently — no WARN.
        for in_range in [1_750_000_000_000i64, 1i64 << 53, -(1i64 << 53), 3] {
            let (result, logs) = capture(LoroValue::I64(in_range));
            assert_eq!(result.unwrap(), PropertyValue::Num(in_range as f64));
            assert!(
                !logs.contains("WARN"),
                "in-range i64 {in_range} must convert without a WARN, captured: {logs:?}"
            );
        }
    }

    #[test]
    fn peer_id_from_device_id_is_deterministic() {
        // Same input → same output, repeatedly, within a single run.
        // Combined with `xxh3_64`'s spec-pinned algorithm (see the
        // function's stability-contract docstring) this also implies
        // determinism across runs / Rust toolchains.
        assert_eq!(
            peer_id_from_device_id("DEV-A"),
            peer_id_from_device_id("DEV-A")
        );
        assert_ne!(
            peer_id_from_device_id("DEV-A"),
            peer_id_from_device_id("DEV-B")
        );
    }

    #[test]
    fn peer_id_from_device_id_is_stable_against_known_values() {
        // Locks the bytes-in / u64-out mapping against accidental
        // hash-function changes (e.g. a future `xxhash-rust` upgrade
        // that silently re-tunes `xxh3_64`, or someone swapping the
        // algorithm without realising the wire-format consequences
        // documented on `peer_id_from_device_id`).
        //
        // Updating this test value is a coordinated-migration event
        // — every existing device's stored op history is credited to
        // the OLD peer id, so changing the function changes the
        // identity of every existing peer.  Do NOT update this
        // expected value without a team review and a documented
        // migration plan.
        //
        // Fixed input — a representative ULID, matching the shape of
        // production `device_id` UUID-v4 strings.  The expected
        // u64 is the pre-computed `xxh3_64` of that input's bytes
        // (seed = 0, the library's default).
        assert_eq!(
            peer_id_from_device_id("01ARZ3NDEKTSV4RRFFQ69G5FAV"),
            0x11e7_9683_b730_ff1f_u64,
        );
    }

    // -----------------------------------------------------------------
    // Peer-id epoch: a snapshot RESET retires the deterministic
    // peer id instead of forking the (peer, counter) space.
    // -----------------------------------------------------------------

    /// Epoch 0 IS the legacy mapping — existing vaults (which have no
    /// epoch row) keep their wire-visible PeerID with no migration.
    #[test]
    fn peer_id_for_epoch_zero_matches_legacy_mapping_792() {
        use super::peer_id_for_epoch;
        for dev in ["DEV-A", "01ARZ3NDEKTSV4RRFFQ69G5FAV", ""] {
            assert_eq!(
                peer_id_for_epoch(dev, 0),
                peer_id_from_device_id(dev),
                "epoch 0 must reproduce the legacy mapping for {dev:?}"
            );
        }
    }

    /// Distinct epochs yield distinct peer ids for the same device —
    /// the property the post-RESET fork fix rests on.
    #[test]
    fn peer_id_for_epoch_distinct_across_epochs_792() {
        use super::peer_id_for_epoch;
        let dev = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
        let ids = [
            peer_id_for_epoch(dev, 0),
            peer_id_for_epoch(dev, 1),
            peer_id_for_epoch(dev, 2),
        ];
        assert_ne!(ids[0], ids[1]);
        assert_ne!(ids[1], ids[2]);
        assert_ne!(ids[0], ids[2]);
        // Determinism: re-derivation lands on the same value.
        assert_eq!(peer_id_for_epoch(dev, 1), ids[1]);
    }

    /// Pins the epoch-salted bytes-in / u64-out mapping for fixed
    /// inputs — same coordinated-migration rules as
    /// `peer_id_from_device_id_is_stable_against_known_values`: a
    /// device that went through a RESET re-derives its post-reset
    /// PeerID from `(device_id, epoch)` on every boot, so this mapping
    /// is wire-format. Do NOT update these values without a team
    /// review and a migration plan.
    #[test]
    fn peer_id_for_epoch_is_stable_against_known_values_792() {
        use super::peer_id_for_epoch;
        assert_eq!(
            peer_id_for_epoch("01ARZ3NDEKTSV4RRFFQ69G5FAV", 1),
            0xd95d_315c_0529_08ad_u64,
        );
        assert_eq!(
            peer_id_for_epoch("01ARZ3NDEKTSV4RRFFQ69G5FAV", 2),
            0x1799_4df7_4030_7445_u64,
        );
    }

    /// The OUTBOUND direction of the RESET fork. A RESET without an epoch
    /// bump reloads the engine empty under the SAME deterministic peer id,
    /// so its first ops reuse `(peer, counter)` ids the peer already holds
    /// with other content. Loro refuses such a snapshot whole (`UsedOpID`),
    /// so nothing of the post-reset doc reaches the peer. The companion test
    /// below shows the epoch bump prevents it.
    #[test]
    fn reset_reusing_same_peer_id_cannot_deliver_post_reset_ops_to_peer_792() {
        use super::LoroEngine;

        // Device A mints three blocks; peer B imports A's history.
        let mut a = LoroEngine::with_peer_id("DEV-A").expect("A");
        a.apply_create_block("PRE-1", "content", "one", None, 0)
            .expect("pre-1");
        a.apply_create_block("PRE-2", "content", "two", None, 1)
            .expect("pre-2");
        a.apply_create_block("PRE-3", "content", "three", None, 2)
            .expect("pre-3");
        let mut b = LoroEngine::with_peer_id("DEV-B").expect("B");
        b.import(&a.export_snapshot().expect("snap"))
            .expect("seed B");

        // A goes through a snapshot RESET without an epoch bump: engines reload
        // EMPTY under the SAME deterministic peer id (epoch 0) and op
        // counters restart at 0 — forking the (peer, counter) space.
        let mut a_reset = LoroEngine::with_peer_id("DEV-A").expect("A reset");
        assert_eq!(a_reset.peer_id(), a.peer_id(), "pre-#792: same peer id");
        a_reset
            .apply_create_block("POST-1", "content", "after reset", None, 0)
            .expect("post-1");

        let refused = b
            .import(&a_reset.export_snapshot().expect("snap2"))
            .expect_err("the forked doc reuses op ids B holds with other content");
        assert!(
            refused.to_string().contains("has been used"),
            "loro's UsedOpID, got {refused}"
        );
        assert!(
            b.read_block("POST-1").expect("read").is_none(),
            "the post-reset block does not reach the peer"
        );
        assert_eq!(
            b.read_block("PRE-1").expect("read").map(|s| s.content),
            Some("one".to_owned()),
            "the refused import leaves B as it was"
        );
    }

    /// The sync-pull import tells that refusal apart from an import
    /// that fails for another reason, so a catch-up can report the fork.
    #[test]
    fn a_sync_pull_import_refused_for_reused_op_ids_is_told_apart_7065() {
        use super::{LoroEngine, is_used_op_id};

        let mut a = LoroEngine::with_peer_id("DEV-A").expect("A");
        a.apply_create_block("PRE-1", "content", "one", None, 0)
            .expect("pre-1");
        let mut b = LoroEngine::with_peer_id("DEV-B").expect("B");
        b.import(&a.export_snapshot().expect("snap"))
            .expect("seed B");
        let mut a_reset = LoroEngine::with_peer_id("DEV-A").expect("A reset");
        a_reset
            .apply_create_block("POST-1", "content", "after reset", None, 0)
            .expect("post-1");

        let refused = b
            .import_with_changed_purged_tagscope(&a_reset.export_snapshot().expect("snap2"))
            .expect_err("the forked doc reuses op ids B holds with other content");
        assert!(is_used_op_id(&refused), "loro's UsedOpID, got {refused}");

        let undecodable = b
            .import_with_changed_purged_tagscope(b"not a loro blob")
            .expect_err("bytes that are no loro blob");
        assert!(
            !is_used_op_id(&undecodable),
            "another import failure, got {undecodable}"
        );
    }

    /// The same RESET scenario with the bumped peer-id
    /// epoch: the post-reset engine mints ops under a FRESH PeerID, so
    /// the peer imports them instead of silently dropping them.
    #[test]
    fn reset_with_bumped_epoch_delivers_post_reset_ops_to_peer_792() {
        use super::LoroEngine;

        let mut a = LoroEngine::with_peer_id("DEV-A").expect("A");
        a.apply_create_block("PRE-1", "content", "one", None, 0)
            .expect("pre-1");
        a.apply_create_block("PRE-2", "content", "two", None, 1)
            .expect("pre-2");
        a.apply_create_block("PRE-3", "content", "three", None, 2)
            .expect("pre-3");
        let mut b = LoroEngine::with_peer_id("DEV-B").expect("B");
        b.import(&a.export_snapshot().expect("snap"))
            .expect("seed B");

        // The RESET now bumps the persisted epoch; the reloaded engine
        // derives a fresh peer id and counters can restart at 0 safely.
        let mut a_reset = LoroEngine::with_peer_id_epoch("DEV-A", 1).expect("A reset");
        assert_ne!(
            a_reset.peer_id(),
            a.peer_id(),
            "the epoch bump must retire the pre-reset peer id"
        );
        a_reset
            .apply_create_block("POST-1", "content", "after reset", None, 0)
            .expect("post-1");

        b.import(&a_reset.export_snapshot().expect("snap2"))
            .expect("import");
        let snap = b
            .read_block("POST-1")
            .expect("read")
            .expect("#792 regression: the post-reset block must reach the peer");
        assert_eq!(snap.content, "after reset");
    }

    /// own-peer guard — a blob carrying our own peer id at counters beyond
    /// what we hold, while we already minted ops under that id, is the
    /// fork signature (a pre-epoch RESET reused the peer id). Importing
    /// it would corrupt loro-internal's causal state (the inbound
    /// SIGABRT direction of the issue — not reproducible in-suite
    /// because the failure is a destructor panic → abort), so the guard
    /// must flag it BEFORE any import.
    #[test]
    fn own_peer_fork_in_blob_detects_peer_held_pre_reset_history_792() {
        use super::LoroEngine;

        // The peer's copy of our pre-reset history (3 blocks of ops).
        let mut a = LoroEngine::with_peer_id("DEV-A").expect("A");
        a.apply_create_block("PRE-1", "content", "one", None, 0)
            .expect("pre-1");
        a.apply_create_block("PRE-2", "content", "two", None, 1)
            .expect("pre-2");
        a.apply_create_block("PRE-3", "content", "three", None, 2)
            .expect("pre-3");
        let peer_held_history = a.export_snapshot().expect("snap");

        // Our forked post-reset doc: same peer id, one re-minted block.
        let mut forked = LoroEngine::with_peer_id("DEV-A").expect("forked");
        forked
            .apply_create_block("POST-1", "content", "after reset", None, 0)
            .expect("post-1");

        let reason = forked
            .own_peer_fork_in_blob(&peer_held_history)
            .expect("the fork guard must flag the peer-held pre-reset history");
        assert!(
            reason.contains("fork") && reason.contains("#792"),
            "reason should be self-diagnosing, got: {reason}"
        );
    }

    /// own-peer guard control — the CLEAN post-reset resync (no local ops
    /// minted before the first inbound import) must pass the guard and
    /// import cleanly, with counters continuing from the imported vv.
    /// This is the issue's "control" probe and the path the snapshot
    /// catch-up heal relies on.
    #[test]
    fn own_peer_fork_in_blob_allows_clean_post_reset_resync_792() {
        use super::LoroEngine;

        let mut a = LoroEngine::with_peer_id("DEV-A").expect("A");
        a.apply_create_block("PRE-1", "content", "one", None, 0)
            .expect("pre-1");
        let peer_held_history = a.export_snapshot().expect("snap");

        // Freshly reset doc, SAME peer id, ZERO local ops.
        let mut fresh = LoroEngine::with_peer_id("DEV-A").expect("fresh");
        assert!(
            fresh.own_peer_fork_in_blob(&peer_held_history).is_none(),
            "a doc with no own ops has nothing to fork — resync must pass"
        );
        fresh.import(&peer_held_history).expect("clean resync");
        assert!(fresh.read_block("PRE-1").expect("read").is_some());

        // Counters continue from the imported vv: a new local op must
        // reach a peer that holds the full pre-reset history.
        fresh
            .apply_create_block("POST-1", "content", "continued", None, 1)
            .expect("post-1");
        let mut b = LoroEngine::with_peer_id("DEV-B").expect("B");
        b.import(&peer_held_history).expect("seed B");
        b.import(&fresh.export_snapshot().expect("snap2"))
            .expect("import");
        assert!(
            b.read_block("POST-1").expect("read").is_some(),
            "continued counters must deliver new ops to the peer"
        );
    }

    /// own-peer guard control — ordinary traffic never trips the guard:
    /// (a) a peer's update carrying only the PEER's ops, and (b) an
    /// idempotent echo of our own full history (blob end_vv == local).
    #[test]
    fn own_peer_fork_in_blob_allows_normal_updates_and_echo_792() {
        use super::LoroEngine;

        let mut a = LoroEngine::with_peer_id("DEV-A").expect("A");
        a.apply_create_block("A-1", "content", "from A", None, 0)
            .expect("a-1");

        // (a) B receives A's state, mints its own block, sends A the
        // delta since A's vv — the blob carries only B's ops.
        let mut b = LoroEngine::with_peer_id("DEV-B").expect("B");
        b.import(&a.export_snapshot().expect("snap"))
            .expect("seed B");
        b.apply_create_block("B-1", "content", "from B", None, 1)
            .expect("b-1");
        let delta = b.export_update_since(&a.version_vector()).expect("delta");
        assert!(
            a.own_peer_fork_in_blob(&delta).is_none(),
            "a peer-only update must not trip the fork guard"
        );

        // (b) An echo of our own history: blob end_vv[us] == local.
        let echo = a.export_snapshot().expect("echo");
        assert!(
            a.own_peer_fork_in_blob(&echo).is_none(),
            "an idempotent echo of our own ops must not trip the fork guard"
        );
    }

    /// own-peer guard robustness — sync input is untrusted bytes. The guard
    /// runs BEFORE the real import, so a malformed / truncated / hostile
    /// blob must degrade to `None` (warn + let the import surface the
    /// real error), never panic. Exercised against a doc that HAS local
    /// ops, so the decode path is actually reached.
    #[test]
    fn own_peer_fork_in_blob_tolerates_malformed_bytes_792() {
        use super::LoroEngine;

        let mut a = LoroEngine::with_peer_id("DEV-A").expect("A");
        a.apply_create_block("A-1", "content", "from A", None, 0)
            .expect("a-1");

        // Arbitrary garbage, empty input, and a truncated-but-prefixed
        // real blob (valid magic header, corrupt body/checksum).
        assert!(a.own_peer_fork_in_blob(b"not a loro blob").is_none());
        assert!(a.own_peer_fork_in_blob(&[]).is_none());
        let real = a.export_snapshot().expect("snap");
        for len in [4usize, 16, real.len() / 2, real.len() - 1] {
            assert!(
                a.own_peer_fork_in_blob(&real[..len.min(real.len())])
                    .is_none(),
                "truncated blob (len {len}) must not trip or panic the guard"
            );
        }
        let mut flipped = real.clone();
        if let Some(last) = flipped.last_mut() {
            *last ^= 0xFF;
        }
        assert!(
            a.own_peer_fork_in_blob(&flipped).is_none(),
            "checksum-corrupt blob must not trip or panic the guard"
        );
    }

    // -----------------------------------------------------------------
    // `unreachable_update_in_blob` reachability guard.
    // -----------------------------------------------------------------

    /// An Update-shaped blob whose `partial_start_vv` (causal base)
    /// is unreachable from this doc's `oplog_vv()` must be flagged BEFORE
    /// import (it would otherwise surface as an opaque Loro decode error).
    #[test]
    fn unreachable_update_in_blob_flags_unreachable_update_1054() {
        use super::LoroEngine;

        // Producer: 2 ops → vv → 3rd op; export the delta since the
        // post-2-ops vv (base = producer @ counter 2).
        let mut a = LoroEngine::with_peer_id("DEV-A").expect("A");
        a.apply_create_block("A-1", "content", "one", None, 0)
            .expect("a-1");
        a.apply_create_block("A-2", "content", "two", None, 1)
            .expect("a-2");
        let base_vv = a.version_vector();
        a.apply_create_block("A-3", "content", "three", None, 2)
            .expect("a-3");
        let update = a.export_update_since(&base_vv).expect("delta");

        // A fresh doc has never seen DEV-A's ops → base unreachable.
        let fresh = LoroEngine::with_peer_id("DEV-B").expect("fresh");
        let reason = fresh
            .unreachable_update_in_blob(&update)
            .expect("unreachable update must be flagged");
        assert!(
            reason.contains("#1054") && reason.contains("unreachable"),
            "reason must be self-diagnosing, got: {reason}"
        );
    }

    /// An Update whose base IS reachable must NOT be flagged
    /// (the guard must not block a legitimately-applicable update), and a
    /// snapshot blob is self-contained → never flagged, even on a fresh
    /// doc.
    #[test]
    fn unreachable_update_in_blob_allows_reachable_update_and_snapshot_1054() {
        use super::LoroEngine;

        let mut a = LoroEngine::with_peer_id("DEV-A").expect("A");
        a.apply_create_block("A-1", "content", "one", None, 0)
            .expect("a-1");
        a.apply_create_block("A-2", "content", "two", None, 1)
            .expect("a-2");
        let base_vv = a.version_vector();
        let snapshot = a.export_snapshot().expect("snap");
        a.apply_create_block("A-3", "content", "three", None, 2)
            .expect("a-3");
        let update = a.export_update_since(&base_vv).expect("delta");

        // A receiver that already holds the base (the first 2 ops): the
        // update's base is reachable.
        let mut b = LoroEngine::with_peer_id("DEV-B").expect("B");
        b.import(&snapshot).expect("seed B");
        assert!(
            b.unreachable_update_in_blob(&update).is_none(),
            "a reachable update must not be flagged"
        );

        // A snapshot is self-contained: never flagged, even on a fresh doc.
        let fresh = LoroEngine::with_peer_id("DEV-C").expect("fresh");
        assert!(
            fresh.unreachable_update_in_blob(&snapshot).is_none(),
            "a snapshot-shaped blob must always be safe to import"
        );
    }

    /// ADVERSARIAL — the load-bearing claim of the whole change
    /// is that `import_batch` yields ONE diff covering the WHOLE batch, so the
    /// returned `ImportDelta.changed` is the UNION of every blob's effect.
    ///
    /// Nothing in the change tested that directly (only the gate and the
    /// end-to-end replay). If loro emitted one diff per blob, or the re-attach
    /// diff (from `BatchImportGuard::finish`) were dropped by the root
    /// subscriber,
    /// `changed` would come back short or empty — and the batched replay would
    /// delete N slots having projected fewer than N blocks. Assert the batched
    /// delta equals the union the per-blob sequence produces.
    #[test]
    fn import_batch_delta_is_the_union_of_every_blob_3164_review() {
        use super::LoroEngine;
        use std::collections::BTreeSet;

        // One producer, a parent plus four children, each blob the delta since
        // the previous vv — the real inbox-leftover shape.
        let mut a = LoroEngine::with_peer_id("DEV-A").expect("A");
        let mut since = a.version_vector();
        a.apply_create_block("PARENT-0", "content", "p", None, 0)
            .expect("parent");
        let mut blobs: Vec<Vec<u8>> = Vec::new();
        let mut ids: Vec<String> = Vec::new();
        for i in 0..4usize {
            let bid = format!("KID-{i}");
            a.apply_create_block_at(&bid, "content", "payload", Some("PARENT-0"), i)
                .expect("child");
            blobs.push(a.export_update_since(&since).expect("delta"));
            since = a.version_vector();
            ids.push(bid);
        }

        // Reference: import the SAME blobs one at a time and union the deltas.
        let mut seq = LoroEngine::with_peer_id("DEV-B").expect("seq");
        let mut seq_changed: BTreeSet<String> = BTreeSet::new();
        for b in &blobs {
            let d = seq
                .import_with_changed_purged_tagscope(b)
                .expect("sequential import");
            seq_changed.extend(d.changed.iter().map(|id| id.as_str().to_string()));
        }

        // Subject: ONE batched import.
        let mut bat = LoroEngine::with_peer_id("DEV-C").expect("bat");
        let delta = bat
            .import_batch_with_changed_purged_tagscope(&blobs)
            .expect("batch import");
        let bat_changed: BTreeSet<String> = delta
            .changed
            .iter()
            .map(|id| id.as_str().to_string())
            .collect();

        assert_eq!(
            bat_changed, seq_changed,
            "the batched ImportDelta must name exactly the blocks the per-blob \
             sequence names — anything less means slots would be deleted whose \
             blocks were never projected (#535)"
        );
        for bid in ids.iter().chain(std::iter::once(&"PARENT-0".to_string())) {
            assert!(
                bat_changed.contains(bid.as_str()),
                "batched delta must include {bid}; got {bat_changed:?}"
            );
            assert!(
                bat.read_block(bid).expect("read").is_some(),
                "batched engine must actually hold {bid}"
            );
        }
    }

    /// A batch whose blobs arrive OUT of causal order must be gated
    /// STRICTLY MORE PERMISSIVELY than the per-row loop, in the one direction
    /// that is safe.
    ///
    /// The per-row loop reports a blob whose dependency appears LATER in the
    /// batch unreachable (it has not imported the later blob when it reaches
    /// this one). The batch gate is a fixpoint, so it **deliberately diverges**
    /// here: it accepts the middle slot the per-row loop drops.
    ///
    /// Why the divergence is the safe direction:
    ///
    /// * The per-row verdict was never *correct*, only *conservative*.
    ///   `import_batch` hands loro all three blobs at once; loro buffers the
    ///   out-of-order one in `pending_changes` and settles it when its dep
    ///   lands. Dropping the slot discarded data the CRDT would have accepted.
    /// * The fixpoint can only ever accept a SUPERSET of what the single
    ///   forward pass accepted **under the same predicate**: pass 1 of the
    ///   fixpoint IS that forward pass (same order, same base advancement), and
    ///   every later pass only ever adds. It still cannot accept a blob whose
    ///   deps the batch never supplies (pinned by
    ///   `gate_replay_blobs_rejects_genuinely_unreachable_update_3164`).
    /// * Accepting more is the data-loss-safe direction: a dropped slot is a slot
    ///   deleted without its blocks ever being projected.
    ///
    /// ADVERSARIAL NOTE — that superset property is scoped to the *predicate*,
    /// NOT to the per-row loop. The batch gate has a `start_frontiers`
    /// cross-peer check that the per-row guard
    /// (`unreachable_update_in_blob`) deliberately does not have, so the batch
    /// gate is strictly STRICTER on unmet cross-peer deps — see
    /// `gate_replay_blobs_rejects_unmet_cross_peer_dep_3189`, where the per-row
    /// guard accepts and the batch gate rejects. "batch ⊇ per-row" is therefore
    /// FALSE in general and is not asserted here; what is asserted is the exact
    /// verdict vector on both sides of this fixture.
    ///
    /// The per-row loop is still run below to pin the PRECONDITION — that this
    /// fixture really is a case the per-row loop drops — so the batch assertion
    /// cannot silently become vacuous if the fixture stops being out-of-order.
    #[test]
    fn gate_replay_blobs_beats_per_row_on_out_of_order_batch_3188() {
        use super::{LoroEngine, ReplayBlobGate};

        let mut a = LoroEngine::with_peer_id("DEV-A").expect("A");
        let mut since = a.version_vector();
        let mut blobs: Vec<Vec<u8>> = Vec::new();
        for i in 0..3i64 {
            a.apply_create_block(&format!("A-{i}"), "content", "x", None, i)
                .expect("create");
            blobs.push(a.export_update_since(&since).expect("delta"));
            since = a.version_vector();
        }
        // Slot order 0, 2, 1 — blob 2's dep lands only in the LAST slot.
        let shuffled: Vec<&[u8]> = vec![&blobs[0], &blobs[2], &blobs[1]];

        // Reference: the per-row loop — gate against the live oplog, import on
        // accept, drop on reject.
        let mut per_row = LoroEngine::with_peer_id("DEV-B").expect("per-row");
        let per_row_verdicts: Vec<bool> = shuffled
            .iter()
            .map(|b| {
                if per_row.unreachable_update_in_blob(b).is_some() {
                    false
                } else {
                    per_row
                        .import_with_changed_purged_tagscope(b)
                        .expect("import");
                    true
                }
            })
            .collect();

        let fresh = LoroEngine::with_peer_id("DEV-C").expect("fresh");
        let batch_verdicts: Vec<bool> = fresh
            .gate_replay_blobs(&shuffled)
            .iter()
            .map(|g| matches!(g, ReplayBlobGate::Accept { .. }))
            .collect();

        assert_eq!(
            per_row_verdicts,
            vec![true, false, true],
            "precondition: the per-row loop drops the middle slot, whose dep \
             only lands in the LAST slot — this is the data #3188 recovers"
        );
        assert_eq!(
            batch_verdicts,
            vec![true, true, true],
            "the #3188 fixpoint must accept the whole out-of-order batch: blob \
             2's dep is supplied by blob 1, later in the same batch, and \
             import_batch resolves it via pending_changes"
        );
    }

    /// The batch gate must accept ONE peer's linear dep chain in full.
    ///
    /// This is the regression the batched boot replay exists to avoid: mapping
    /// `unreachable_update_in_blob` over a batch compares every blob against
    /// the PRE-batch `oplog_vv()`, so blobs 2..N of a chain look unreachable
    /// and their slots would be dropped. The cumulative base fixes that; the
    /// assertion below pins BOTH halves (naive per-blob = reject, batch gate =
    /// accept) so the fix cannot silently regress.
    #[test]
    fn gate_replay_blobs_accepts_single_peer_dep_chain_3164() {
        use super::{LoroEngine, ReplayBlobGate};

        // One producer, four sequential creates, each exported as the delta
        // since the previous vv — exactly the inbox-leftover shape.
        let mut a = LoroEngine::with_peer_id("DEV-A").expect("A");
        let mut since = a.version_vector();
        let mut blobs: Vec<Vec<u8>> = Vec::new();
        for i in 0..4i64 {
            a.apply_create_block(&format!("A-{i}"), "content", "x", None, i)
                .expect("create");
            blobs.push(a.export_update_since(&since).expect("delta"));
            since = a.version_vector();
        }

        let fresh = LoroEngine::with_peer_id("DEV-B").expect("fresh");
        // Naive per-blob gating (what a batch must NOT do) rejects the tail.
        let naive_rejects = blobs
            .iter()
            .filter(|b| fresh.unreachable_update_in_blob(b).is_some())
            .count();
        assert_eq!(
            naive_rejects, 3,
            "precondition: per-blob gating against the pre-batch vv rejects \
             blobs 2..N of a dep chain — this is what #3164 must avoid"
        );

        let refs: Vec<&[u8]> = blobs.iter().map(Vec::as_slice).collect();
        let gates = fresh.gate_replay_blobs(&refs);
        assert_eq!(gates.len(), blobs.len(), "one verdict per blob");
        assert!(
            gates
                .iter()
                .all(|g| matches!(g, ReplayBlobGate::Accept { .. })),
            "the whole dep chain must be accepted by the cumulative-base gate, got {gates:?}"
        );
    }

    /// A blob whose metadata will not decode is accepted UNGATED, and does not
    /// disturb the verdicts around it.
    ///
    /// The batch gate cannot reason about a blob it cannot decode: it has no
    /// frontier to advance the cumulative base by, and no own-peer range to
    /// compare. Dropping the slot would discard content the real import might
    /// still apply, so the rule is to accept and let the import surface the
    /// error — with an EMPTY `end_vv`, so the caller is not asked to prove the
    /// op-log reached a frontier the blob never declared.
    ///
    /// `own_peer_fork_in_blob_tolerates_malformed_bytes_792` pins the same
    /// tolerance on the single-blob guard; nothing pinned it on the batch gate,
    /// so flipping this arm to `Unreachable` passed the whole estate.
    #[test]
    fn gate_replay_blobs_accepts_an_undecodable_blob_ungated_3188() {
        use super::{LoroEngine, ReplayBlobGate};

        let mut a = LoroEngine::with_peer_id("DEV-A").expect("A");
        let since0 = a.version_vector();
        a.apply_create_block("A-1", "content", "one", None, 0)
            .expect("a-1");
        let good = a.export_update_since(&since0).expect("delta");

        let fresh = LoroEngine::with_peer_id("DEV-B").expect("B");
        let garbage: &[u8] = b"not a loro blob";
        let verdicts = fresh.gate_replay_blobs(&[garbage, &good]);

        assert_eq!(verdicts.len(), 2, "one verdict per blob, positionally");
        match &verdicts[0] {
            ReplayBlobGate::Accept { end_vv } => assert!(
                end_vv.is_empty(),
                "an ungated accept must claim NO end frontier; got {end_vv:?}"
            ),
            other => panic!("undecodable blob must be accepted ungated, got {other:?}"),
        }
        assert!(
            matches!(verdicts[1], ReplayBlobGate::Accept { .. }),
            "the decodable blob beside it still decides normally, got {:?}",
            verdicts[1]
        );
    }

    /// The batch gate must still REJECT a blob whose base no blob in
    /// the batch supplies, and must not let an accepted blob's end frontier
    /// paper over a genuine gap.
    #[test]
    fn gate_replay_blobs_rejects_genuinely_unreachable_update_3164() {
        use super::{LoroDoc, LoroEngine, ReplayBlobGate};

        // Producer A: op 1 (exported), then ops 2-3 where only the LAST delta
        // is queued — its base (A@2) is supplied by nothing in the batch.
        let mut a = LoroEngine::with_peer_id("DEV-A").expect("A");
        let since0 = a.version_vector();
        a.apply_create_block("A-1", "content", "one", None, 0)
            .expect("a-1");
        let blob0 = a.export_update_since(&since0).expect("delta 0");
        a.apply_create_block("A-2", "content", "two", None, 1)
            .expect("a-2");
        let gap_base = a.version_vector();
        a.apply_create_block("A-3", "content", "three", None, 2)
            .expect("a-3");
        let orphan = a.export_update_since(&gap_base).expect("orphan delta");

        // The exact gap: the orphan's own-peer range starts where A-2 ended,
        // and the widest base this batch can build stops where blob0 ended.
        let a_peer = a.doc.peer_id();
        let base_counter = LoroDoc::decode_import_blob_meta(&orphan, true)
            .expect("orphan meta")
            .partial_start_vv
            .get(&a_peer)
            .copied()
            .expect("the orphan starts at A's gap");
        let have = LoroDoc::decode_import_blob_meta(&blob0, true)
            .expect("blob0 meta")
            .partial_end_vv
            .get(&a_peer)
            .copied()
            .expect("blob0 ends at A");
        assert!(
            have < base_counter,
            "precondition: the batch base ({have}) must stop short of the \
             orphan's start ({base_counter})"
        );

        let fresh = LoroEngine::with_peer_id("DEV-B").expect("fresh");
        let refs: Vec<&[u8]> = vec![&blob0, &orphan];
        let gates = fresh.gate_replay_blobs(&refs);
        assert!(
            matches!(gates[0], ReplayBlobGate::Accept { .. }),
            "the chain head must be accepted, got {:?}",
            gates[0]
        );
        match &gates[1] {
            ReplayBlobGate::Unreachable(reason) => assert_eq!(
                reason,
                &format!(
                    "boot-replay update base unreachable (#1054): requires \
                     peer={a_peer} counter>={base_counter}, batch base has \
                     counter={have}"
                ),
                "an own-peer counter gap is reported by the partial_start_vv \
                 half, with the exact counters the base fell short at"
            ),
            other => {
                panic!("a blob whose base the batch never supplies must be flagged: {other:?}")
            }
        }
    }

    /// The minimal shape the fixpoint exists for: a two-blob batch in
    /// REVERSE causal order. Blob B depends on blob A, and A sits AFTER B in
    /// the batch. A single forward pass rejects B (its dep has not been seen
    /// yet) and deletes its inbox slot; the fixpoint re-tests B once A has
    /// advanced the base and accepts both — which is what `import_batch` would
    /// have done anyway, buffering B in loro's `pending_changes` until A lands.
    #[test]
    fn gate_replay_blobs_accepts_dep_that_arrives_later_in_batch_3188() {
        use super::{LoroEngine, ReplayBlobGate};

        let mut a = LoroEngine::with_peer_id("DEV-A").expect("A");
        let since0 = a.version_vector();
        a.apply_create_block("A-1", "content", "one", None, 0)
            .expect("a-1");
        let head = a.export_update_since(&since0).expect("head delta");
        let since1 = a.version_vector();
        a.apply_create_block("A-2", "content", "two", None, 1)
            .expect("a-2");
        let tail = a.export_update_since(&since1).expect("tail delta");

        let fresh = LoroEngine::with_peer_id("DEV-B").expect("fresh");
        // Precondition: the tail is genuinely unreachable on its own — the
        // acceptance below comes from the fixpoint, not from a weakened gate.
        assert!(
            fresh.unreachable_update_in_blob(&tail).is_some(),
            "precondition: the tail blob's base is not in the pre-batch oplog_vv"
        );

        // Deliberately reversed: the dependency (head) is the LAST slot.
        let reversed: Vec<&[u8]> = vec![&tail, &head];
        let gates = fresh.gate_replay_blobs(&reversed);
        assert_eq!(gates.len(), 2, "one verdict per blob, positionally");
        assert!(
            gates
                .iter()
                .all(|g| matches!(g, ReplayBlobGate::Accept { .. })),
            "a dep that arrives LATER in the same batch must not cost the \
             dependent blob its slot (#3188), got {gates:?}"
        );
    }

    /// ADVERSARIAL — END-TO-END: the whole fixpoint rests on
    /// the claim that `import_batch` actually RESOLVES a blob whose dependency
    /// arrives later in the same batch, via loro's `pending_changes`. Every
    /// other fixpoint test stops at the gate's verdict, so the gate could happily
    /// admit blobs the import then leaves unprojected — slots deleted, blocks
    /// missing, the exact data-loss shape the gate exists to prevent. This drives
    /// the real batched import in out-of-causal-order and asserts the blocks
    /// land.
    ///
    /// Two things make the assertion non-trivial:
    ///
    /// * It reads the blocks BACK rather than trusting `Ok(())`.
    ///   `LoroDoc::import_batch` returns `Ok(ImportStatus { pending: Some(..) })`
    ///   when changes are still buffered for missing deps and the engine
    ///   wrapper discards that status, so `Ok` alone proves nothing.
    /// * The reversal genuinely survives into loro. `import_batch` reorders the
    ///   batch by `(mode, descending change_num)` using the STABLE
    ///   `slice::sort_by` (loro-internal's `import_blobs_as_batch`); every blob
    ///   here is `Updates` with one change, so the keys tie and the input order
    ///   is preserved.
    #[test]
    fn import_batch_projects_reversed_batch_the_fixpoint_admits_3188() {
        use super::{LoroEngine, ReplayBlobGate};
        use std::collections::BTreeSet;

        // One producer, a three-long linear dep chain, each blob the delta
        // since the previous vv — the inbox-leftover shape.
        let mut a = LoroEngine::with_peer_id("DEV-A").expect("A");
        let mut since = a.version_vector();
        let mut blobs: Vec<Vec<u8>> = Vec::new();
        for i in 0..3i64 {
            a.apply_create_block(&format!("A-{i}"), "content", "x", None, i)
                .expect("create");
            blobs.push(a.export_update_since(&since).expect("delta"));
            since = a.version_vector();
        }
        let ids = ["A-0", "A-1", "A-2"];

        // Fully reversed, and the 0/2/1 shuffle the gate test uses — both are
        // orders a single forward pass would have gated harshly.
        for (label, order) in [("reversed", [2usize, 1, 0]), ("shuffled", [0, 2, 1])] {
            let batch: Vec<Vec<u8>> = order.iter().map(|&i| blobs[i].clone()).collect();

            let mut fresh = LoroEngine::with_peer_id("DEV-C").expect("fresh");
            let refs: Vec<&[u8]> = batch.iter().map(Vec::as_slice).collect();
            let gates = fresh.gate_replay_blobs(&refs);
            assert!(
                gates
                    .iter()
                    .all(|g| matches!(g, ReplayBlobGate::Accept { .. })),
                "{label}: precondition — the #3188 fixpoint admits the whole \
                 batch, so every slot below will be DELETED; got {gates:?}"
            );

            let delta = fresh
                .import_batch_with_changed_purged_tagscope(&batch)
                .expect("batch import");
            let changed: BTreeSet<String> = delta
                .changed
                .iter()
                .map(|id| id.as_str().to_string())
                .collect();

            for bid in ids {
                assert!(
                    changed.contains(bid),
                    "{label}: import_batch must PROJECT {bid} that the gate \
                     admitted — a slot deleted without its block projected is \
                     the #535 violation #3188 must not create; got {changed:?}"
                );
                assert!(
                    fresh.read_block(bid).expect("read").is_some(),
                    "{label}: the engine must actually hold {bid} after the \
                     batched import (nothing left stranded in pending_changes)"
                );
            }
        }
    }

    /// ADVERSARIAL — END-TO-END sibling of the test above for the
    /// CROSS-peer shape: `gate_replay_blobs_accepts_cross_peer_dep_supplied_by_batch_3189`
    /// only pins the verdict, so it would still pass if `import_batch` left B's
    /// change stranded in `pending_changes` while the caller deleted both slots.
    /// Drive the real import in BOTH orders and assert both blocks project.
    #[test]
    fn import_batch_projects_reversed_cross_peer_batch_3189() {
        use super::{LoroEngine, ReplayBlobGate};

        let mut a = LoroEngine::with_peer_id("DEV-A").expect("A");
        let since_a = a.version_vector();
        a.apply_create_block("A-1", "content", "root", None, 0)
            .expect("a-1");
        let blob_a = a.export_update_since(&since_a).expect("delta a");

        let mut b = LoroEngine::with_peer_id("DEV-B").expect("B");
        b.import_with_changed_purged_tagscope(&blob_a)
            .expect("b imports a");
        let since_b = b.version_vector();
        b.apply_create_block("B-1", "content", "child", Some("A-1"), 0)
            .expect("b-1");
        let blob_b = b.export_update_since(&since_b).expect("delta b");

        for (label, batch) in [
            ("causal order", vec![blob_a.clone(), blob_b.clone()]),
            ("reverse order", vec![blob_b.clone(), blob_a.clone()]),
        ] {
            let mut fresh = LoroEngine::with_peer_id("DEV-C").expect("fresh");
            let refs: Vec<&[u8]> = batch.iter().map(Vec::as_slice).collect();
            let gates = fresh.gate_replay_blobs(&refs);
            assert!(
                gates
                    .iter()
                    .all(|g| matches!(g, ReplayBlobGate::Accept { .. })),
                "{label}: precondition — the gate admits both slots; got {gates:?}"
            );

            fresh
                .import_batch_with_changed_purged_tagscope(&batch)
                .expect("batch import");
            for bid in ["A-1", "B-1"] {
                assert!(
                    fresh.read_block(bid).expect("read").is_some(),
                    "{label}: {bid} must be projected — the cross-peer dep is \
                     supplied by the batch itself, so nothing may stay in \
                     pending_changes once import_batch returns"
                );
            }
        }
    }

    /// A blob whose CROSS-peer dependency the batch never supplies must
    /// be `Unreachable`, not silently accepted.
    ///
    /// `partial_start_vv` only records the blob's OWN-peer counter ranges, so a
    /// blob carrying just DEV-B's ops reports `{B: 0}` — trivially reachable —
    /// even though its changes depend on DEV-A ops the receiver has never seen.
    /// Passed through, that blob would land in loro's `pending_changes`, never
    /// advance the oplog, never be projected — and have its inbox slot deleted
    /// anyway, a silent data loss. The gate reads
    /// `ImportBlobMetadata::start_frontiers` and flags it, which the caller
    /// routes into snapshot catch-up.
    #[test]
    fn gate_replay_blobs_rejects_unmet_cross_peer_dep_3189() {
        use super::{LoroEngine, ReplayBlobGate};

        // A creates a root; B imports it and creates a CHILD of it, so B's
        // change depends causally on A's op.
        let mut a = LoroEngine::with_peer_id("DEV-A").expect("A");
        let since_a = a.version_vector();
        a.apply_create_block("A-1", "content", "root", None, 0)
            .expect("a-1");
        let blob_a = a.export_update_since(&since_a).expect("delta a");

        let mut b = LoroEngine::with_peer_id("DEV-B").expect("B");
        b.import_with_changed_purged_tagscope(&blob_a)
            .expect("b imports a");
        let since_b = b.version_vector();
        b.apply_create_block("B-1", "content", "child", Some("A-1"), 0)
            .expect("b-1");
        let blob_b = b.export_update_since(&since_b).expect("delta b");

        let fresh = LoroEngine::with_peer_id("DEV-C").expect("fresh");
        // Precondition — this is exactly the hole the cross-peer check closes: the own-peer-only
        // check (the live-gate-parity single-blob guard) waves this blob through.
        assert!(
            fresh.unreachable_update_in_blob(&blob_b).is_none(),
            "precondition: partial_start_vv alone cannot see the cross-peer dep"
        );

        let only_b: Vec<&[u8]> = vec![&blob_b];
        match &fresh.gate_replay_blobs(&only_b)[0] {
            ReplayBlobGate::Unreachable(reason) => {
                assert!(
                    reason.contains("#3189"),
                    "reason must name the cross-peer dep check, got: {reason}"
                );
                assert!(
                    reason.contains("#1054"),
                    "reason must stay self-diagnosing for the #1054 audit trail, \
                     got: {reason}"
                );
            }
            other => panic!("an unmet cross-peer dep must be flagged, got {other:?}"),
        }
    }

    /// The SAME cross-peer dep, satisfied by another blob in the
    /// batch, must be accepted. This is the half that keeps the cross-peer check from becoming
    /// a data-dropping over-correction: the new `start_frontiers` check is
    /// evaluated against the cumulative base, so a dep supplied elsewhere in the
    /// batch counts — in EITHER slot order, thanks to the fixpoint.
    #[test]
    fn gate_replay_blobs_accepts_cross_peer_dep_supplied_by_batch_3189() {
        use super::{LoroEngine, ReplayBlobGate};

        let mut a = LoroEngine::with_peer_id("DEV-A").expect("A");
        let since_a = a.version_vector();
        a.apply_create_block("A-1", "content", "root", None, 0)
            .expect("a-1");
        let blob_a = a.export_update_since(&since_a).expect("delta a");

        let mut b = LoroEngine::with_peer_id("DEV-B").expect("B");
        b.import_with_changed_purged_tagscope(&blob_a)
            .expect("b imports a");
        let since_b = b.version_vector();
        b.apply_create_block("B-1", "content", "child", Some("A-1"), 0)
            .expect("b-1");
        let blob_b = b.export_update_since(&since_b).expect("delta b");

        for (label, batch) in [
            ("causal order", vec![blob_a.as_slice(), blob_b.as_slice()]),
            ("reverse order", vec![blob_b.as_slice(), blob_a.as_slice()]),
        ] {
            let fresh = LoroEngine::with_peer_id("DEV-C").expect("fresh");
            let gates = fresh.gate_replay_blobs(&batch);
            assert_eq!(gates.len(), 2, "{label}: one verdict per blob");
            assert!(
                gates
                    .iter()
                    .all(|g| matches!(g, ReplayBlobGate::Accept { .. })),
                "{label}: a cross-peer dep supplied by the batch itself must be \
                 accepted, got {gates:?}"
            );
        }
    }

    /// ADVERSARIAL — the snapshot carve-out MUST be evaluated
    /// before the `start_frontiers` check, and this pins the ordering.
    ///
    /// For an UPDATE blob, loro builds `start_frontiers` from the changes' deps
    /// that the blob does not itself carry (loro-internal's
    /// `decode_updates_blob_meta`) — genuine dependencies, which is what
    /// the cross-peer check tests. For a SNAPSHOT blob it means
    /// something entirely different: loro sets it to the snapshot's
    /// `shallow_since_frontiers` (`decode_snapshot_blob_meta`), i.e. the point
    /// the history was TRUNCATED at — ops the receiver by definition does NOT
    /// hold. Reading that as a dependency would report every shallow snapshot
    /// unreachable and drop its slot, turning the check into the data loss it
    /// exists to prevent. `replay_base_miss` therefore returns early on
    /// `is_snapshot()` before either half runs.
    ///
    /// (Only `Snapshot`, `ShallowSnapshot` and `Updates` can reach the gate at
    /// all: `decode_import_blob_meta` returns `ImportUnsupportedEncodingMode`
    /// for the two `Outdated*` modes, which the gate
    /// treats as a decode failure and accepts ungated.)
    #[test]
    fn gate_replay_blobs_accepts_shallow_snapshot_despite_start_frontiers_3189() {
        use super::{LoroDoc, LoroEngine, ReplayBlobGate};
        use loro::{ExportMode, ID};

        let mut a = LoroEngine::with_peer_id("DEV-A").expect("A");
        for i in 0..3i64 {
            a.apply_create_block(&format!("A-{i}"), "content", "x", None, i)
                .expect("create");
        }
        let peer = a.doc.peer_id();
        // Truncate the history so the blob's `start_frontiers` names an op that
        // no receiver of this snapshot can possibly hold.
        let shallow = a
            .doc
            .export(ExportMode::shallow_snapshot_since(ID::new(peer, 1)))
            .expect("shallow snapshot");

        let meta = LoroDoc::decode_import_blob_meta(&shallow, true).expect("meta");
        assert!(
            meta.mode.is_snapshot(),
            "precondition: the blob must decode as snapshot-shaped, got {:?}",
            meta.mode
        );
        assert!(
            !meta.start_frontiers.is_empty(),
            "precondition: the shallow snapshot must carry a NON-EMPTY \
             start_frontiers — an empty one would make this test vacuous"
        );

        let fresh = LoroEngine::with_peer_id("DEV-B").expect("fresh");
        let refs: Vec<&[u8]> = vec![&shallow];
        match &fresh.gate_replay_blobs(&refs)[0] {
            ReplayBlobGate::Accept { .. } => {}
            other => panic!(
                "a snapshot's start_frontiers is its shallow-since TRUNCATION \
                 point, not a dependency — it must never be reachability-checked \
                 (#3189); got {other:?}"
            ),
        }
    }

    /// Own-peer guard boundary on a doc that HOLDS own ops — the `local_counter > 0`
    /// fork rule the batch gate decides in its first sweep. A blob carrying
    /// our peer exactly as far as we do is our own history echoed back and
    /// must be accepted; one op further is the fork. Both sides are pinned at
    /// the exact counter so a drifted comparison cannot pass on values that
    /// are merely far apart.
    #[test]
    fn gate_replay_blobs_forks_own_peer_exactly_one_op_past_local_792() {
        use super::{LoroDoc, LoroEngine, ReplayBlobGate};
        use loro::ExportMode;

        let mut local = LoroEngine::with_peer_id("DEV-OWN").expect("local");
        local
            .apply_create_block("X", "content", "x", None, 0)
            .expect("x");
        let own = local.doc.peer_id();
        let local_own = local
            .doc
            .oplog_vv()
            .get(&own)
            .copied()
            .expect("local minted ops");

        // A second lineage under the SAME peer id: the identical create (so
        // its counters end exactly where ours do), then exactly one more op.
        // Raw exports — `export_snapshot` would stamp the format version and
        // add an op of its own.
        let mut other = LoroEngine::with_peer_id("DEV-OWN").expect("other lineage");
        other
            .apply_create_block("X", "content", "x", None, 0)
            .expect("x again");
        let equal = other
            .doc
            .export(ExportMode::Snapshot)
            .expect("equal export");
        other.apply_restore_block("X").expect("one meta op");
        let beyond = other
            .doc
            .export(ExportMode::Snapshot)
            .expect("beyond export");

        let end_of = |bytes: &[u8]| {
            LoroDoc::decode_import_blob_meta(bytes, true)
                .expect("meta")
                .partial_end_vv
                .get(&own)
                .copied()
                .unwrap_or(0)
        };
        assert_eq!(
            end_of(&equal),
            local_own,
            "precondition: `equal` ends exactly where the local doc does"
        );
        assert_eq!(
            end_of(&beyond),
            local_own + 1,
            "precondition: `beyond` is exactly one op further"
        );

        let refs: Vec<&[u8]> = vec![&equal];
        let gates = local.gate_replay_blobs(&refs);
        assert!(
            matches!(gates[0], ReplayBlobGate::Accept { .. }),
            "a blob that ends where we do carries nothing beyond our history \
             and is no fork, got {:?}",
            gates[0]
        );
        let refs: Vec<&[u8]> = vec![&beyond];
        match &local.gate_replay_blobs(&refs)[0] {
            ReplayBlobGate::Fork(reason) => assert_eq!(
                reason,
                &format!(
                    "(peer,counter) fork detected for own peer id {own} (#792): inbound \
                     blob carries our ops through counter {} but this doc only holds \
                     {local_own} — a pre-epoch snapshot RESET reused the deterministic \
                     peer id; importing would corrupt causal state. Snapshot catch-up \
                     required.",
                    local_own + 1
                )
            ),
            other => panic!("one op past our own counter is the fork, got {other:?}"),
        }
    }

    /// Cross-peer check boundary at counter ZERO: a cross-peer dep on the very first op a
    /// peer ever minted is `(peer, 0)`, and the base must hold that peer at
    /// `>= 1`. The negative-counter skip just above that check must not
    /// swallow it — `0` is the smallest id loro can encode, not a sentinel.
    #[test]
    fn gate_replay_blobs_checks_a_cross_peer_dep_on_counter_zero_3189() {
        use super::{LoroDoc, LoroEngine, ReplayBlobGate};
        use loro::ID;

        // A's first-ever op is a single one — the sibling-order marker — so
        // A's head is (A, 0). Carrying the marker also spares B a marker op of
        // its own on import, which would put B's `partial_start_vv` ahead of
        // the cross-peer check.
        let a = LoroEngine::with_peer_id("DEV-A").expect("A");
        let since0 = a.version_vector();
        a.mark_sibling_order_current();
        a.doc.commit();
        let blob_a = a.export_update_since(&since0).expect("blob a");
        let a_peer = a.doc.peer_id();
        assert_eq!(
            a.doc.oplog_vv().get(&a_peer).copied(),
            Some(1),
            "precondition: exactly one op, so A's head is (A, 0)"
        );

        let mut b = LoroEngine::with_peer_id("DEV-B").expect("B");
        b.import(&blob_a).expect("b imports a");
        let since_b = b.version_vector();
        b.apply_create_block("B-1", "content", "b", None, 0)
            .expect("b-1");
        let blob_b = b.export_update_since(&since_b).expect("blob b");
        let meta = LoroDoc::decode_import_blob_meta(&blob_b, true).expect("meta");
        assert_eq!(
            meta.start_frontiers.iter().collect::<Vec<_>>(),
            vec![ID::new(a_peer, 0)],
            "precondition: B's change depends on (A, 0) and nothing else"
        );
        assert_eq!(
            meta.partial_start_vv
                .get(&b.doc.peer_id())
                .copied()
                .unwrap_or(0),
            0,
            "precondition: B's own range starts at 0, so only the cross-peer \
             half can refuse this blob"
        );

        let fresh = LoroEngine::with_peer_id("DEV-C").expect("fresh");
        let only_b: Vec<&[u8]> = vec![&blob_b];
        match &fresh.gate_replay_blobs(&only_b)[0] {
            ReplayBlobGate::Unreachable(reason) => assert_eq!(
                reason,
                &format!(
                    "boot-replay update cross-peer dep unreachable (#1054/#3189): \
                     requires peer={a_peer} counter>=1, batch base has no entry for \
                     that peer"
                )
            ),
            other => panic!("a dep on (peer, 0) is a real dependency, got {other:?}"),
        }
        // Supplied by the batch, the same dep is met at exactly counter 1.
        let both: Vec<&[u8]> = vec![&blob_a, &blob_b];
        let gates = fresh.gate_replay_blobs(&both);
        assert!(
            gates
                .iter()
                .all(|g| matches!(g, ReplayBlobGate::Accept { .. })),
            "with (A, 0) in the batch the dep is covered at counter 1, got {gates:?}"
        );
    }

    /// Cross-peer check boundary ONE op short: the batch base holds the dep's peer, just
    /// not far enough. `have == need - 1` must be refused and `have == need`
    /// accepted, so the comparison cannot drift by one in either direction.
    #[test]
    fn gate_replay_blobs_rejects_cross_peer_dep_one_op_past_the_base_3189() {
        use super::{LoroDoc, LoroEngine, ReplayBlobGate};
        use loro::ID;

        let mut a = LoroEngine::with_peer_id("DEV-A").expect("A");
        let since0 = a.version_vector();
        a.apply_create_block("A-1", "content", "root", None, 0)
            .expect("a-1");
        let head = a.export_update_since(&since0).expect("head");
        let since1 = a.version_vector();
        // Exactly one more op: the format-version stamp `export_snapshot`
        // writes.
        let full = a.export_snapshot().expect("stamp + snapshot");
        let tail = a.export_update_since(&since1).expect("tail");
        let a_peer = a.doc.peer_id();
        let end_of = |bytes: &[u8]| {
            LoroDoc::decode_import_blob_meta(bytes, true)
                .expect("meta")
                .partial_end_vv
                .get(&a_peer)
                .copied()
                .unwrap_or(0)
        };
        let have = end_of(&head);
        let need = end_of(&tail);
        assert_eq!(need, have + 1, "precondition: the tail is exactly one op");

        let mut b = LoroEngine::with_peer_id("DEV-B").expect("B");
        b.import(&full).expect("b holds all of A");
        assert_eq!(
            b.doc.oplog_vv().get(&b.doc.peer_id()).copied().unwrap_or(0),
            0,
            "precondition: B minted nothing yet, so its blob's own range starts \
             at 0 and only the cross-peer half can refuse it"
        );
        let since_b = b.version_vector();
        b.apply_create_block("B-1", "content", "child", Some("A-1"), 0)
            .expect("b-1");
        let blob_b = b.export_update_since(&since_b).expect("blob b");
        assert_eq!(
            LoroDoc::decode_import_blob_meta(&blob_b, true)
                .expect("meta")
                .start_frontiers
                .iter()
                .collect::<Vec<_>>(),
            vec![ID::new(a_peer, need - 1)],
            "precondition: B's change depends on A's stamp op"
        );

        let fresh = LoroEngine::with_peer_id("DEV-C").expect("fresh");
        let short: Vec<&[u8]> = vec![&head, &blob_b];
        let gates = fresh.gate_replay_blobs(&short);
        assert!(
            matches!(gates[0], ReplayBlobGate::Accept { .. }),
            "the head is self-contained, got {:?}",
            gates[0]
        );
        match &gates[1] {
            ReplayBlobGate::Unreachable(reason) => assert_eq!(
                reason,
                &format!(
                    "boot-replay update cross-peer dep unreachable (#1054/#3189): \
                     requires peer={a_peer} counter>={need}, batch base has \
                     counter={have}"
                )
            ),
            other => panic!("a base one op short of the dep must be refused, got {other:?}"),
        }
        let exact: Vec<&[u8]> = vec![&head, &tail, &blob_b];
        let gates = fresh.gate_replay_blobs(&exact);
        assert!(
            gates
                .iter()
                .all(|g| matches!(g, ReplayBlobGate::Accept { .. })),
            "with the tail in the batch the base reaches exactly `need`, got {gates:?}"
        );
    }

    /// Robustness — like the own-peer guard, malformed bytes must
    /// degrade to `None` (let the real import surface the error), never
    /// panic.
    #[test]
    fn unreachable_update_in_blob_tolerates_malformed_bytes_1054() {
        use super::LoroEngine;

        let mut a = LoroEngine::with_peer_id("DEV-A").expect("A");
        a.apply_create_block("A-1", "content", "from A", None, 0)
            .expect("a-1");
        assert!(a.unreachable_update_in_blob(b"not a loro blob").is_none());
        assert!(a.unreachable_update_in_blob(&[]).is_none());
        let real = a.export_snapshot().expect("snap");
        let mut flipped = real.clone();
        if let Some(last) = flipped.last_mut() {
            *last ^= 0xFF;
        }
        assert!(
            a.unreachable_update_in_blob(&flipped).is_none(),
            "checksum-corrupt blob must not trip or panic the guard"
        );
    }

    /// The hole the batch gate had: on an EMPTY / freshly-reset doc the
    /// per-blob own-peer guard short-circuits (`local_counter == 0`) and
    /// `gate_replay_blobs` never mutates the doc, so without a batch-level check
    /// EVERY blob in the batch is fork-accepted — including two slots carrying
    /// DIVERGENT lineages of our own peer id, which loro then imports by skipping
    /// the overlapping counters and applying the rest against the wrong causal
    /// prefix (silent op drop outbound, loro-internal panic inbound).
    ///
    /// The fixture is the real double-RESET shape: two engines built with the
    /// SAME `device_id` (so `with_peer_id` hands them the SAME deterministic
    /// `PeerID` — that reuse IS the RESET fork) mint UNRELATED histories, and both land in
    /// one boot-replay batch aimed at a doc that has minted nothing.
    ///
    /// Asserted in BOTH slot orders: the per-row loop catches this in one
    /// order only (it imports blob *i* first, raising the counter that gates
    /// blob *i+1*), and the batch gate must be order-free.
    #[test]
    fn gate_replay_blobs_catches_divergent_own_lineages_on_empty_doc_3190() {
        use super::{LoroDoc, LoroEngine, ReplayBlobGate};

        // Lineage 1 — this device's pre-reset history, as some peer still holds it.
        let mut l1 = LoroEngine::with_peer_id("DEV-OWN").expect("lineage 1");
        for i in 0..2i64 {
            l1.apply_create_block(&format!("L1-{i}"), "content", "one", None, i)
                .expect("create");
        }
        let blob1 = l1.export_snapshot().expect("lineage 1 export");

        // Lineage 2 — UNRELATED ops minted under the SAME peer id after a reset.
        let mut l2 = LoroEngine::with_peer_id("DEV-OWN").expect("lineage 2");
        for i in 0..3i64 {
            l2.apply_create_block(&format!("L2-{i}"), "content", "two", None, i)
                .expect("create");
        }
        let blob2 = l2.export_snapshot().expect("lineage 2 export");

        // Preconditions: same peer id, genuinely overlapping own-peer ranges,
        // and a receiver that has minted nothing (the empty-doc short-circuit).
        let fresh = LoroEngine::with_peer_id("DEV-OWN").expect("freshly reset");
        let own = fresh.doc.peer_id();
        assert_eq!(own, l1.doc.peer_id(), "precondition: peer id is reused");
        assert_eq!(
            fresh.doc.oplog_vv().get(&own).copied().unwrap_or(0),
            0,
            "precondition: the receiver is freshly reset — zero own ops"
        );
        let end_of = |bytes: &[u8]| {
            LoroDoc::decode_import_blob_meta(bytes, true)
                .expect("meta")
                .partial_end_vv
                .get(&own)
                .copied()
                .unwrap_or(0)
        };
        assert!(
            end_of(&blob1) > 0 && end_of(&blob2) > 0,
            "precondition: both blobs must carry ops credited to OUR peer id"
        );
        // Both start at counter 0, so the ranges necessarily overlap.
        assert!(
            end_of(&blob1).min(end_of(&blob2)) > 0,
            "precondition: the own-peer ranges must overlap"
        );

        for (label, batch) in [
            ("l1 first", vec![blob1.as_slice(), blob2.as_slice()]),
            ("l2 first", vec![blob2.as_slice(), blob1.as_slice()]),
        ] {
            let gates = fresh.gate_replay_blobs(&batch);
            assert_eq!(gates.len(), 2, "{label}: one verdict per blob");
            assert!(
                matches!(gates[0], ReplayBlobGate::Accept { .. }),
                "{label}: the first lineage the batch sees is adoptable — #792 \
                 calls a peer re-sending our pre-reset history into a reset doc \
                 the CLEAN resync path; got {:?}",
                gates[0]
            );
            match &gates[1] {
                ReplayBlobGate::Fork(reason) => {
                    assert!(
                        reason.contains("#3190"),
                        "{label}: the reason must name the batch-lineage check, \
                         got: {reason}"
                    );
                    assert!(
                        reason.contains("#792"),
                        "{label}: the reason must stay self-diagnosing for the \
                         #792 audit trail, got: {reason}"
                    );
                }
                other => panic!(
                    "{label}: a second, divergent lineage of our own peer id must \
                     be forked in EITHER slot order (#3190), got {other:?}"
                ),
            }
        }
    }

    /// Why the batch gate must NOT simply match the per-row loop.
    ///
    /// A single lineage split across two slots — `own@0..k` then `own@k..m` — is
    /// a legitimate CONTINUATION. The per-row loop drops the second slot (it
    /// imports the first, then compares the second's `partial_end_vv[own]`
    /// against the counter it just raised), a false positive. Disjoint counter ranges cannot
    /// disagree about any `(own, counter)` id, so the batch gate must accept
    /// both. The per-row verdict is computed here as a precondition so this can
    /// never go vacuous.
    #[test]
    fn gate_replay_blobs_accepts_own_peer_continuation_on_empty_doc_3190() {
        use super::{LoroEngine, ReplayBlobGate};

        // One lineage, exported in two consecutive chunks — the ordinary shape
        // of a peer echoing our pre-reset history back at us in two deliveries.
        let mut own_history = LoroEngine::with_peer_id("DEV-OWN").expect("history");
        let since0 = own_history.version_vector();
        own_history
            .apply_create_block("OWN-0", "content", "first", None, 0)
            .expect("own-0");
        let head = own_history.export_update_since(&since0).expect("head");
        let since1 = own_history.version_vector();
        own_history
            .apply_create_block("OWN-1", "content", "second", None, 1)
            .expect("own-1");
        let tail = own_history.export_update_since(&since1).expect("tail");

        // Precondition: the per-row own-peer guard DOES drop the tail once the head
        // has been imported — the lossy behaviour the batch gate must not copy.
        let mut per_row = LoroEngine::with_peer_id("DEV-OWN").expect("per-row");
        assert!(
            per_row.own_peer_fork_in_blob(&head).is_none(),
            "precondition: the head is adoptable into a doc with zero own ops"
        );
        per_row
            .import_with_changed_purged_tagscope(&head)
            .expect("per-row imports the head");
        assert!(
            per_row.own_peer_fork_in_blob(&tail).is_some(),
            "precondition: the per-row loop false-positives on the continuation \
             — this is the regression #3190 must not re-introduce"
        );

        let fresh = LoroEngine::with_peer_id("DEV-OWN").expect("freshly reset");
        let batch: Vec<&[u8]> = vec![&head, &tail];
        let gates = fresh.gate_replay_blobs(&batch);
        assert_eq!(gates.len(), 2, "one verdict per blob");
        assert!(
            gates
                .iter()
                .all(|g| matches!(g, ReplayBlobGate::Accept { .. })),
            "a single own-peer lineage split across two slots is a CONTINUATION, \
             not a fork — dropping the tail is the lossy direction #3190 forbids; \
             got {gates:?}"
        );
    }

    /// Order-freedom, pinned on
    /// the smallest batch that can actually break it: THREE own-peer blobs in a
    /// partial-overlap chain, `A=[0,a)`, `B=[s,b)`, `C=[a,c)` with `0 < s < a`.
    /// `B` straddles both `A` and `C`; `A` and `C` are adjacent, so they are a
    /// legitimate continuation of each other.
    ///
    /// Two things make this the test rather than the two-blob case:
    ///
    /// * The overlap predicate being symmetric does NOT make a greedy sweep
    ///   order-free once three blobs are in play — whichever blob is compared
    ///   first claims the counter space the others are then measured against.
    /// * `B`'s own-peer range starts at `s > 0`, so on a doc with zero own ops
    ///   `B` is only reachable AFTER `A` has been accepted. Deciding the fork
    ///   verdict in the first sweep (before reachability) let `B` claim
    ///   `[s,b)` and fork BOTH `A` and `C` — and then be dropped as
    ///   `Unreachable` itself, so the batch lost all three slots while a
    ///   different slot order kept two. A blob that is never imported must not
    ///   consume our `(peer,counter)` space.
    ///
    /// Every permutation must therefore agree, and must agree on the answer
    /// that keeps the continuation: `A` and `C` accepted, `B` forked.
    #[test]
    fn gate_replay_blobs_own_lineage_verdicts_are_order_free_3190() {
        use super::{LoroDoc, LoroEngine, ReplayBlobGate};

        // One engine, three overlapping export windows of its own peer's ops.
        // Content is irrelevant to the gate — only the counter ranges are.
        let mut e = LoroEngine::with_peer_id("DEV-OWN").expect("engine");
        let own = e.doc.peer_id();
        let counter = |e: &LoroEngine| e.doc.oplog_vv().get(&own).copied().unwrap_or(0);
        let mut n = 0i64;
        let grow_to = |e: &mut LoroEngine, target: i32, n: &mut i64| {
            while counter(e) < target {
                e.apply_create_block(&format!("X{n}"), "content", "x", None, *n)
                    .expect("create");
                *n += 1;
            }
        };

        let vv_0 = e.version_vector();
        grow_to(&mut e, 50, &mut n);
        let vv_s = e.version_vector();
        grow_to(&mut e, 100, &mut n);
        let vv_a = e.version_vector();
        let blob_a = e.export_update_since(&vv_0).expect("A"); // [0, a)
        grow_to(&mut e, 150, &mut n);
        let blob_b = e.export_update_since(&vv_s).expect("B"); // [s, b)
        grow_to(&mut e, 200, &mut n);
        let blob_c = e.export_update_since(&vv_a).expect("C"); // [a, c)

        let range = |bytes: &[u8]| {
            let m = LoroDoc::decode_import_blob_meta(bytes, true).expect("meta");
            (
                m.partial_start_vv.get(&own).copied().unwrap_or(0),
                m.partial_end_vv.get(&own).copied().unwrap_or(0),
            )
        };
        let (a_start, a_end) = range(&blob_a);
        let (b_start, b_end) = range(&blob_b);
        let (c_start, c_end) = range(&blob_c);
        // Preconditions — without these the permutations below prove nothing.
        assert_eq!(a_start, 0, "A must start our peer's history");
        assert_eq!(
            c_start, a_end,
            "A and C must be ADJACENT (a continuation), not overlapping"
        );
        assert!(
            a_start < b_start && b_start < a_end && a_end < b_end && b_end < c_end,
            "B must straddle A and C: got A=[{a_start},{a_end}) B=[{b_start},{b_end}) \
             C=[{c_start},{c_end})"
        );

        let named: [(&str, &[u8]); 3] = [("A", &blob_a), ("B", &blob_b), ("C", &blob_c)];
        let permutations = [
            [0, 1, 2],
            [0, 2, 1],
            [1, 0, 2],
            [1, 2, 0],
            [2, 0, 1],
            [2, 1, 0],
        ];
        for order in permutations {
            let fresh = LoroEngine::with_peer_id("DEV-OWN").expect("freshly reset");
            let refs: Vec<&[u8]> = order.iter().map(|&k| named[k].1).collect();
            let gates = fresh.gate_replay_blobs(&refs);
            let label: Vec<&str> = order.iter().map(|&k| named[k].0).collect();
            for (slot, &k) in order.iter().enumerate() {
                let (name, _) = named[k];
                let forked = matches!(gates[slot], ReplayBlobGate::Fork(_));
                assert_eq!(
                    forked,
                    name == "B",
                    "order {label:?}: {name} must be {} in EVERY slot order (#3190) — \
                     the straddling blob is the fork, and the adjacent pair is a \
                     continuation that must survive; got {gates:?}",
                    if name == "B" { "FORKED" } else { "ACCEPTED" }
                );
            }
        }
    }

    /// The gate accepts a blob on the strength of its declared
    /// `partial_end_vv`, and the caller deletes that blob's durable inbox slot
    /// on the strength of the accept. Nothing in between checks that the import
    /// actually REACHED the declared frontier — and `LoroDoc::import*` returns
    /// `Ok` when it could not: changes whose dependencies are missing are parked
    /// in `pending_changes` (`ImportStatus { pending: Some(..) }`) and never
    /// enter the op-log, so they are never diffed, never projected — and the
    /// slot that was their
    /// only durable copy would be deleted anyway. That is the never-drop-an-unprojected-slot invariant
    /// inverted.
    ///
    /// This pins the two facts the caller needs to refuse that delete:
    ///
    /// * [`ImportDelta::pending`] surfaces the buffered ranges the engine
    ///   wrapper used to discard (`.map(|_status| ())`), and
    /// * [`LoroEngine::oplog_shortfall`] reports the `Accept`-declared end
    ///   frontier as unmet against the POST-import `oplog_vv()`.
    ///
    /// Both directions are asserted, so neither check can rot into a constant.
    #[test]
    fn pending_changes_leave_the_oplog_short_of_the_declared_end_frontier_3194() {
        use super::{LoroDoc, LoroEngine};

        // A creates a root; B imports it and adds a child — so B's blob depends
        // on A's op but does NOT carry it (the ordinary cross-peer shape).
        let mut a = LoroEngine::with_peer_id("DEV-A").expect("A");
        let since_a = a.version_vector();
        a.apply_create_block("A-1", "content", "root", None, 0)
            .expect("a-1");
        let blob_a = a.export_update_since(&since_a).expect("blob a");

        let mut b = LoroEngine::with_peer_id("DEV-B").expect("B");
        b.import_with_changed_purged_tagscope(&blob_a)
            .expect("b imports a");
        let since_b = b.version_vector();
        b.apply_create_block("B-1", "content", "child", Some("A-1"), 0)
            .expect("b-1");
        let blob_b = b.export_update_since(&since_b).expect("blob b");

        let peer_b = b.doc.peer_id();
        let claimed = LoroDoc::decode_import_blob_meta(&blob_b, true)
            .expect("meta")
            .partial_end_vv
            .get(&peer_b)
            .copied()
            .expect("blob b credits peer B");
        assert!(claimed > 0, "precondition: blob b carries B's ops");

        // Import blob B alone, WITHOUT its dependency: loro returns Ok and parks
        // the whole change.
        let mut orphaned = LoroEngine::with_peer_id("DEV-C").expect("orphaned");
        let (delta, logs) = super::test_log_capture::capture_logs(|| {
            orphaned.import_with_changed_purged_tagscope(&blob_b)
        });
        let delta = delta.expect("import must still return Ok — that is the whole problem");
        assert!(
            logs.contains("WARN") && logs.contains("#3194"),
            "the buffered ranges must also be reported in the log, captured: {logs:?}"
        );
        assert!(
            !delta.pending.is_empty(),
            "loro reports the unapplied changes in ImportStatus::pending; \
             discarding that status is what let a caller read Ok as committed"
        );
        assert!(
            delta.changed.is_empty() && orphaned.read_block("B-1").expect("read").is_none(),
            "precondition: a pending change is not in the projection either"
        );
        assert!(
            orphaned.doc.oplog_vv().get(&peer_b).copied().unwrap_or(0) < claimed,
            "precondition: pending changes never enter the op-log, so oplog_vv \
             must fall SHORT of the frontier the blob declared"
        );
        let shortfall = orphaned
            .oplog_shortfall(&[(peer_b, claimed)])
            .expect("the unmet claim must be reported");
        assert!(
            shortfall.contains("#3194"),
            "the shortfall must be self-diagnosing, got: {shortfall}"
        );

        // Converse: with the dependency present the same blob settles, the
        // op-log reaches the declared frontier and nothing is withheld.
        let mut settled = LoroEngine::with_peer_id("DEV-D").expect("settled");
        let (delta, logs) = super::test_log_capture::capture_logs(|| {
            settled.import_batch_with_changed_purged_tagscope(&[blob_a, blob_b])
        });
        let delta = delta.expect("batch import");
        assert!(
            !logs.contains("#3194"),
            "a fully-applied payload has nothing buffered to warn about, captured: {logs:?}"
        );
        assert!(
            delta.pending.is_empty(),
            "a batch that supplies its own deps must leave nothing buffered, \
             got {:?}",
            delta.pending
        );
        assert!(
            settled.oplog_shortfall(&[(peer_b, claimed)]).is_none(),
            "a fully-applied payload must satisfy its declared end frontier"
        );
        assert!(
            settled.read_block("B-1").expect("read").is_some(),
            "control: the block really is projected in the settled case"
        );
    }

    /// The fixture seam builds the node a create would, at the slot given:
    /// a block seeded at slot 0 goes before the siblings already there.
    #[test]
    fn seed_block_at_slot_places_the_block_at_that_slot() {
        use super::LoroEngine;
        let mut e = LoroEngine::with_peer_id("DEV-SEED").expect("peer");
        e.seed_block_at_slot("P", "page", "page", None, 0, 1)
            .expect("seed page");
        e.seed_block_at_slot("C2", "content", "second", Some("P"), 0, 2)
            .expect("seed C2");
        e.seed_block_at_slot("C1", "content", "first", Some("P"), 0, 1)
            .expect("seed C1");

        assert_eq!(e.list_children_walk("P").unwrap(), ["C1", "C2"]);
        assert_eq!(
            e.read_block_content("C1").unwrap().as_deref(),
            Some("first")
        );
    }
}

// ---------------------------------------------------------------------------
// Engine-coverage tests for `apply_add_tag` / `apply_remove_tag` /
// `apply_restore_block` / `apply_purge_block` /
// `apply_delete_property`. Each method gets a happy-path test plus an
// idempotence test.
// ---------------------------------------------------------------------------
#[cfg(test)]
mod op_coverage_tests {
    use super::LoroEngine;

    const BLOCK_A: &str = "01HZ00000000000000000000AB";
    const BLOCK_B: &str = "01HZ00000000000000000000CD";
    const TAG_X: &str = "01HZ00000000000000000000T1";
    const TAG_Y: &str = "01HZ00000000000000000000T2";

    /// Helper: a fresh engine with one block already created so each
    /// test can focus on the new method under test.
    fn engine_with_block(block_id: &str) -> LoroEngine {
        let mut engine = LoroEngine::new();
        engine
            .apply_create_block(block_id, "content", "hello", None, 0)
            .expect("create block");
        engine
    }

    // ── AddTag ────────────────────────────────────────────────────────

    #[test]
    fn apply_add_tag_appends_to_block_tags() {
        let mut engine = engine_with_block(BLOCK_A);
        engine.apply_add_tag(BLOCK_A, TAG_X).expect("add tag X");
        engine.apply_add_tag(BLOCK_A, TAG_Y).expect("add tag Y");
        let tags = engine.read_tags(BLOCK_A).expect("read tags");
        assert_eq!(tags, vec![TAG_X.to_string(), TAG_Y.to_string()]);
    }

    #[test]
    fn apply_add_tag_dedupes_existing_tag() {
        let mut engine = engine_with_block(BLOCK_A);
        engine.apply_add_tag(BLOCK_A, TAG_X).expect("first add");
        // Second add of the same tag must be a no-op — list stays length 1.
        engine.apply_add_tag(BLOCK_A, TAG_X).expect("dup add");
        engine.apply_add_tag(BLOCK_A, TAG_X).expect("dup add #2");
        let tags = engine.read_tags(BLOCK_A).expect("read tags");
        assert_eq!(
            tags,
            vec![TAG_X.to_string()],
            "duplicate AddTag must not append a second copy"
        );
    }

    #[test]
    fn read_tags_for_unknown_block_returns_empty() {
        let engine = LoroEngine::new();
        let tags = engine.read_tags(BLOCK_A).expect("read tags");
        assert!(tags.is_empty());
    }

    /// Each tagged block's edges, and none for a block whose tags
    /// were all removed.
    #[test]
    fn read_tag_edges_lists_each_tagged_blocks_edges_6236() {
        const UNTAGGED: &str = "01HZ00000000000000000000EF";
        let mut engine = engine_with_block(BLOCK_A);
        engine
            .apply_create_block(BLOCK_B, "content", "", None, 1)
            .expect("create B");
        engine
            .apply_create_block(UNTAGGED, "content", "", None, 2)
            .expect("create UNTAGGED");
        engine.apply_add_tag(BLOCK_A, TAG_X).expect("add X to A");
        engine.apply_add_tag(BLOCK_A, TAG_Y).expect("add Y to A");
        engine.apply_add_tag(BLOCK_B, TAG_Y).expect("add Y to B");
        engine
            .apply_add_tag(UNTAGGED, TAG_X)
            .expect("add X to UNTAGGED");
        engine
            .apply_remove_tag(UNTAGGED, TAG_X)
            .expect("remove X from UNTAGGED");

        let mut edges = engine.read_tag_edges().expect("read edges");
        edges.sort_unstable();
        assert_eq!(
            edges,
            vec![
                (BLOCK_A.to_owned(), TAG_X.to_owned()),
                (BLOCK_A.to_owned(), TAG_Y.to_owned()),
                (BLOCK_B.to_owned(), TAG_Y.to_owned()),
            ],
            "every edge the tag maps hold, and none for UNTAGGED"
        );
    }

    /// A tag map kept for a block the doc no longer holds gives no
    /// edge. A tag added on one device while another moves the block to a new
    /// space leaves that map in the old doc, since the move's prune found none
    /// to delete; the doc that holds the block has its tags.
    #[test]
    fn read_tag_edges_skips_a_block_the_doc_no_longer_holds_6236() {
        let mut old_doc = LoroEngine::with_peer_id("DEV-OLD").expect("old doc");
        for (block, position) in [(BLOCK_A, 0), (BLOCK_B, 1)] {
            old_doc
                .apply_create_block(block, "content", "", None, position)
                .expect("create");
        }
        old_doc.apply_add_tag(BLOCK_B, TAG_Y).expect("tag B");
        let mut tagger = LoroEngine::with_peer_id("DEV-TAGGER").expect("tagger");
        tagger
            .import(&old_doc.export_snapshot().expect("export"))
            .expect("the tagger sees both blocks");
        old_doc
            .apply_purge_block(BLOCK_A)
            .expect("the move prunes A");
        tagger.apply_add_tag(BLOCK_A, TAG_X).expect("tag A");
        old_doc
            .import(&tagger.export_snapshot().expect("export"))
            .expect("the docs merge");

        assert_eq!(
            (
                old_doc.contains_block(BLOCK_A),
                old_doc.read_tags(BLOCK_A).expect("read A's tags"),
            ),
            (false, vec![TAG_X.to_owned()]),
            "precondition: the merge leaves a tag map for a block the doc no longer holds"
        );
        assert_eq!(
            old_doc.read_tag_edges().expect("read edges"),
            vec![(BLOCK_B.to_owned(), TAG_Y.to_owned())],
            "B's edge, and none from A's map"
        );
    }

    /// A tag slot that does not read fails the read.
    #[test]
    fn read_tag_edges_fails_on_a_slot_that_does_not_read_6236() {
        let engine = engine_with_block(BLOCK_A);
        engine
            .doc
            .get_map(super::BLOCK_TAGS_ROOT)
            .insert(BLOCK_A, "not a container")
            .expect("write a scalar slot");

        let result = engine.read_tag_edges();
        assert!(
            matches!(result, Err(agaric_core::error::AppError::Validation { .. })),
            "the slot's error is the read's, got {result:?}"
        );
    }

    // ── RemoveTag ─────────────────────────────────────────────────────

    #[test]
    fn apply_remove_tag_removes_present_tag() {
        let mut engine = engine_with_block(BLOCK_A);
        engine.apply_add_tag(BLOCK_A, TAG_X).expect("add X");
        engine.apply_add_tag(BLOCK_A, TAG_Y).expect("add Y");
        engine.apply_remove_tag(BLOCK_A, TAG_X).expect("remove X");
        let tags = engine.read_tags(BLOCK_A).expect("read tags");
        assert_eq!(tags, vec![TAG_Y.to_string()]);
    }

    /// Every `apply_*` leaves the doc COMMITTED — that convention is why
    /// `LoroEngine::commit` could be deleted as uncalled. `apply_remove_tag`
    /// is the one that has to think about it: it skips the commit on the
    /// idempotent no-op path, so the skip condition has to be the right way
    /// round. No read can tell — loro applies a handler op to `DocState` and
    /// to the op-log DAG at op time, and every export/import/fork commits
    /// internally first — so the pending transaction itself is the assertion.
    #[test]
    fn apply_remove_tag_leaves_no_pending_transaction() {
        let mut engine = engine_with_block(BLOCK_A);
        engine.apply_add_tag(BLOCK_A, TAG_X).expect("add X");
        engine.apply_remove_tag(BLOCK_A, TAG_X).expect("remove X");
        assert_eq!(
            engine.doc.get_pending_txn_len(),
            0,
            "a removal that changed the doc must be committed before the call \
             returns; only the no-op path may skip the commit"
        );
    }

    #[test]
    fn apply_remove_tag_is_noop_for_missing_tag() {
        let mut engine = engine_with_block(BLOCK_A);
        engine.apply_add_tag(BLOCK_A, TAG_X).expect("add X");
        // Removing a tag that's not on the block is a no-op (idempotent
        // mirror of the SQL DELETE that matches zero rows).
        engine
            .apply_remove_tag(BLOCK_A, TAG_Y)
            .expect("remove missing tag is a no-op");
        let tags = engine.read_tags(BLOCK_A).expect("read tags");
        assert_eq!(tags, vec![TAG_X.to_string()]);
    }

    #[test]
    fn apply_remove_tag_is_noop_when_block_has_no_tag_list() {
        let mut engine = engine_with_block(BLOCK_A);
        // Block was never tagged — removing must still be a no-op,
        // not an error (idempotent).
        engine
            .apply_remove_tag(BLOCK_A, TAG_X)
            .expect("remove on empty must not error");
        assert!(engine.read_tags(BLOCK_A).unwrap().is_empty());
    }

    // ── RestoreBlock ──────────────────────────────────────────────────

    #[test]
    fn apply_restore_block_clears_deleted_at() {
        let mut engine = engine_with_block(BLOCK_A);
        engine
            .apply_delete_block(BLOCK_A, "2025-01-15T12:00:00Z")
            .expect("delete");
        assert!(engine.read_deleted(BLOCK_A).unwrap(), "must be deleted");
        engine.apply_restore_block(BLOCK_A).expect("restore");
        assert!(
            !engine.read_deleted(BLOCK_A).unwrap(),
            "post-restore must not be flagged deleted"
        );
        // Block is still readable post-restore (restore must NOT
        // remove the block from the doc).
        let snap = engine.read_block(BLOCK_A).unwrap().expect("present");
        assert_eq!(snap.content, "hello");
    }

    #[test]
    fn read_deleted_at_round_trips_real_timestamp() {
        let mut engine = engine_with_block(BLOCK_A);
        // Alive block: no deleted_at slot → None.
        assert_eq!(
            engine.read_deleted_at(BLOCK_A).unwrap(),
            None,
            "an alive block must read back deleted_at = None"
        );
        // After delete, the real timestamp round-trips losslessly.
        // Production writes epoch-ms decimal strings (`created_at.to_string()`), not
        // RFC-3339 — the fixture must match that wire format.
        engine
            .apply_delete_block(BLOCK_A, "1779701400000")
            .expect("delete");
        assert_eq!(
            engine.read_deleted_at(BLOCK_A).unwrap(),
            Some("1779701400000".to_string()),
            "the stored deleted_at timestamp must round-trip exactly"
        );
        // Restore clears the slot back to None.
        engine.apply_restore_block(BLOCK_A).expect("restore");
        assert_eq!(
            engine.read_deleted_at(BLOCK_A).unwrap(),
            None,
            "post-restore deleted_at must read back None"
        );
    }

    #[test]
    fn read_deleted_at_is_none_for_absent_block() {
        let engine = LoroEngine::new();
        assert_eq!(
            engine.read_deleted_at(BLOCK_A).unwrap(),
            None,
            "an absent block maps to None (not deleted), not an error"
        );
    }

    #[test]
    fn apply_restore_block_is_noop_on_alive_block() {
        let mut engine = engine_with_block(BLOCK_A);
        // Block was never deleted — restoring must be safe (no-op).
        engine
            .apply_restore_block(BLOCK_A)
            .expect("restore on alive block must not error");
        assert!(!engine.read_deleted(BLOCK_A).unwrap());
    }

    #[test]
    fn apply_restore_block_is_noop_on_unknown_block() {
        // SQL semantics: `apply_restore_block_tx`'s UPDATE matches zero
        // rows when the block_id is absent — that's not an error.
        // Engine must align: a RestoreBlock op for a block purged on a
        // peer must not propagate as a hard error.
        let mut engine = LoroEngine::new();
        engine
            .apply_restore_block(BLOCK_A)
            .expect("restore unknown block must be a silent no-op");
    }

    // ── PurgeBlock ────────────────────────────────────────────────────

    #[test]
    fn apply_purge_block_removes_block() {
        let mut engine = engine_with_block(BLOCK_A);
        // Seed properties + tag so we can assert purge cascades.
        engine
            .apply_set_property(BLOCK_A, "k", Some("v"))
            .expect("set prop");
        engine.apply_add_tag(BLOCK_A, TAG_X).expect("add tag");

        engine.apply_purge_block(BLOCK_A).expect("purge");

        assert!(
            engine.read_block(BLOCK_A).unwrap().is_none(),
            "purged block must be absent"
        );
        assert!(
            engine.read_property_typed(BLOCK_A, "k").unwrap().is_none(),
            "purged block's properties must be wiped"
        );
        assert!(
            engine.read_tags(BLOCK_A).unwrap().is_empty(),
            "purged block's tags must be wiped"
        );
    }

    #[test]
    fn apply_purge_block_is_noop_on_unknown_block() {
        let mut engine = LoroEngine::new();
        // Purge of an absent block is idempotent (matches concurrent
        // purges converging on "gone").
        engine
            .apply_purge_block(BLOCK_A)
            .expect("purge unknown must not error");
        assert!(engine.read_block(BLOCK_A).unwrap().is_none());
    }

    #[test]
    fn apply_purge_block_only_affects_target_block() {
        let mut engine = engine_with_block(BLOCK_A);
        engine
            .apply_create_block(BLOCK_B, "content", "world", None, 1)
            .expect("create B");
        engine.apply_purge_block(BLOCK_A).expect("purge A");
        assert!(engine.read_block(BLOCK_A).unwrap().is_none());
        // BLOCK_B must survive untouched.
        let snap_b = engine.read_block(BLOCK_B).unwrap().expect("B present");
        assert_eq!(snap_b.content, "world");
    }

    /// Out-of-order replay can leave `block_properties` / `block_tags`
    /// entries for a block that has no tree node (its ops arrived before its
    /// create, or after a concurrent purge). Purging that id must still sweep
    /// those entries — the idempotent-cleanup half of `apply_purge_block`.
    #[test]
    fn apply_purge_block_sweeps_entries_of_a_block_with_no_tree_node() {
        let mut engine = LoroEngine::new();
        engine
            .apply_set_property(BLOCK_A, "k", Some("v"))
            .expect("set prop");
        engine.apply_add_tag(BLOCK_A, TAG_X).expect("add tag");
        assert!(
            engine.read_block(BLOCK_A).unwrap().is_none(),
            "precondition: no tree node"
        );
        assert!(
            engine.read_property_typed(BLOCK_A, "k").unwrap().is_some(),
            "precondition: the property entry exists without a node"
        );
        assert_eq!(
            engine.read_tags(BLOCK_A).unwrap(),
            vec![TAG_X.to_string()],
            "precondition: the tag entry exists without a node"
        );

        engine.apply_purge_block(BLOCK_A).expect("purge");

        assert!(
            engine.read_property_typed(BLOCK_A, "k").unwrap().is_none(),
            "purge must sweep the node-less block's property entry"
        );
        assert!(
            engine.read_tags(BLOCK_A).unwrap().is_empty(),
            "purge must sweep the node-less block's tag entry"
        );
    }

    // ── DeleteProperty ────────────────────────────────────────────────

    #[test]
    fn apply_delete_property_removes_key() {
        use super::PropertyValue;
        let mut engine = engine_with_block(BLOCK_A);
        engine
            .apply_set_property(BLOCK_A, "priority", Some("high"))
            .expect("set");
        assert_eq!(
            engine.read_property_typed(BLOCK_A, "priority").unwrap(),
            Some(PropertyValue::Str("high".to_string()))
        );
        engine
            .apply_delete_property(BLOCK_A, "priority")
            .expect("delete");
        // After delete the key must be entirely absent — distinct
        // from `apply_set_property(value=None)` which would leave
        // `Some(PropertyValue::Null)` (explicit-null clear).
        assert_eq!(
            engine.read_property_typed(BLOCK_A, "priority").unwrap(),
            None,
            "deleted property key must be absent (Ok(None)), not present-as-null"
        );
    }

    #[test]
    fn apply_delete_property_is_noop_for_missing_key() {
        use super::PropertyValue;
        let mut engine = engine_with_block(BLOCK_A);
        // Block has no properties yet.
        engine
            .apply_delete_property(BLOCK_A, "nope")
            .expect("delete missing must not error");
        // Set one, then delete a different key.
        engine
            .apply_set_property(BLOCK_A, "priority", Some("high"))
            .expect("set");
        engine
            .apply_delete_property(BLOCK_A, "other")
            .expect("delete other-missing key must not error");
        // Original key survives.
        assert_eq!(
            engine.read_property_typed(BLOCK_A, "priority").unwrap(),
            Some(PropertyValue::Str("high".to_string()))
        );
    }

    #[test]
    fn apply_delete_property_distinct_from_set_property_null() {
        use super::PropertyValue;
        // `set_property(value=None)` writes an explicit Null at the
        // key — `read_property_typed` returns `Some(PropertyValue::Null)`.
        // `delete_property` removes the key entirely — `read_property_typed`
        // returns `None`.  This invariant is the reason both ops exist.
        let mut engine_clear = engine_with_block(BLOCK_A);
        engine_clear
            .apply_set_property(BLOCK_A, "k", None)
            .expect("clear");
        assert_eq!(
            engine_clear.read_property_typed(BLOCK_A, "k").unwrap(),
            Some(PropertyValue::Null),
            "set_property(None) writes explicit-null"
        );

        let mut engine_delete = engine_with_block(BLOCK_A);
        engine_delete
            .apply_set_property(BLOCK_A, "k", Some("v"))
            .expect("set");
        engine_delete
            .apply_delete_property(BLOCK_A, "k")
            .expect("delete");
        assert_eq!(
            engine_delete.read_property_typed(BLOCK_A, "k").unwrap(),
            None,
            "delete_property removes the key entirely"
        );

        // Transition: explicit-null -> delete_property must also
        // collapse `Some(None)` to `None` (the key is gone, not just
        // re-cleared).  This guards the `block_props.get(key).is_none()`
        // early-return inside `apply_delete_property` from being
        // "tightened" to bail on `LoroValue::Null` values, which
        // would silently leak explicit-null entries past purge.
        let mut engine_null_then_delete = engine_with_block(BLOCK_A);
        engine_null_then_delete
            .apply_set_property(BLOCK_A, "k", None)
            .expect("clear");
        engine_null_then_delete
            .apply_delete_property(BLOCK_A, "k")
            .expect("delete after explicit-null");
        assert_eq!(
            engine_null_then_delete
                .read_property_typed(BLOCK_A, "k")
                .unwrap(),
            None,
            "delete_property must remove key even when value is explicit-Null"
        );
    }

    // ── read_all_properties ───────────────────────────────────────────

    #[test]
    fn read_all_properties_returns_every_entry_including_explicit_null() {
        use super::PropertyValue;
        let mut engine = engine_with_block(BLOCK_A);
        engine
            .apply_set_property(BLOCK_A, "effort", Some("3"))
            .expect("set effort");
        engine
            .apply_set_property(BLOCK_A, "assignee", Some("alice"))
            .expect("set assignee");
        // An explicit-null clear must round-trip as `None`, distinct
        // from an absent key (which simply won't appear in the vec).
        engine
            .apply_set_property(BLOCK_A, "cleared", None)
            .expect("set cleared");

        let mut props = engine.read_all_properties_typed(BLOCK_A).expect("read all");
        props.sort_by(|a, b| a.0.cmp(&b.0));
        assert_eq!(
            props,
            vec![
                (
                    "assignee".to_string(),
                    PropertyValue::Str("alice".to_string())
                ),
                ("cleared".to_string(), PropertyValue::Null),
                ("effort".to_string(), PropertyValue::Str("3".to_string())),
            ],
        );
    }

    #[test]
    fn read_all_properties_for_block_without_props_is_empty() {
        let engine = engine_with_block(BLOCK_A);
        let props = engine.read_all_properties_typed(BLOCK_A).expect("read all");
        assert!(
            props.is_empty(),
            "block with no properties yields empty vec"
        );

        // A block_id that has never existed at all must also yield an
        // empty vec (no entry in the block_properties root).
        let fresh = LoroEngine::new();
        assert!(
            fresh
                .read_all_properties_typed(BLOCK_B)
                .expect("read all")
                .is_empty()
        );
    }
}

// ---------------------------------------------------------------------------
// Version-vector + incremental-update tests for the two wire-facing
// methods on `LoroEngine`:
//   * `version_vector` — `oplog_vv().encode()` round-trips byte-stable
//     via `VersionVector::decode`.
//   * `export_update_since` — the bytes produced by passing in a
//     captured pre-vv contain only ops added AFTER that vv (the
//     incremental-sync invariant).
// ---------------------------------------------------------------------------
#[cfg(test)]
mod sync_vv_tests {
    use super::LoroEngine;
    use loro::VersionVector;

    const BLOCK_A: &str = "01HZ00000000000000000000VV";
    const BLOCK_B: &str = "01HZ00000000000000000000VW";
    const BLOCK_C: &str = "01HZ00000000000000000000VX";
    const BLOCK_D: &str = "01HZ00000000000000000000VY";
    const BLOCK_E: &str = "01HZ00000000000000000000VZ";

    /// `version_vector` returns the encoded form of `oplog_vv()`,
    /// round-trippable via `VersionVector::decode`.  Locks the
    /// wire-format invariant that the bytes are well-formed input
    /// to the standard Loro decoder.
    #[test]
    fn version_vector_returns_encoded_bytes() {
        let mut engine = LoroEngine::with_peer_id("DEV-VV").expect("set peer");
        engine
            .apply_create_block(BLOCK_A, "text", "alpha", None, 0)
            .expect("create A");
        engine
            .apply_create_block(BLOCK_B, "text", "beta", None, 1)
            .expect("create B");

        let bytes = engine.version_vector();
        assert!(!bytes.is_empty(), "encoded vv must not be empty");

        let decoded = VersionVector::decode(&bytes).expect("decode round-trip");
        // `oplog_vv()` returns by-value; compare against a freshly
        // captured copy.  Round-trip equality is the contract.
        let direct = engine.doc.oplog_vv();
        assert_eq!(decoded, direct, "decoded vv must equal oplog_vv()");
    }

    /// `export_update_since` carries only ops added AFTER the
    /// captured vv.  Apply 3 ops on a sender, capture vv, apply 2
    /// more ops, export updates since the captured vv, import into
    /// a fresh receiver.  The receiver must see only the 2 post-vv
    /// blocks — the first 3 are not in the delta and remain unknown
    /// to the receiver.
    #[test]
    fn export_update_since_carries_only_post_vv_ops() {
        let mut sender = LoroEngine::with_peer_id("DEV-S").expect("set peer S");

        // First batch — 3 ops; these should NOT appear in the
        // post-vv delta.
        sender
            .apply_create_block(BLOCK_A, "text", "first", None, 0)
            .expect("create A");
        sender
            .apply_create_block(BLOCK_B, "text", "second", None, 1)
            .expect("create B");
        sender
            .apply_create_block(BLOCK_C, "text", "third", None, 2)
            .expect("create C");

        // Capture the frontier between the two batches.
        let vv_after_first_batch = sender.version_vector();

        // Second batch — 2 ops; these SHOULD appear in the delta.
        sender
            .apply_create_block(BLOCK_D, "text", "fourth", None, 3)
            .expect("create D");
        sender
            .apply_create_block(BLOCK_E, "text", "fifth", None, 4)
            .expect("create E");

        let delta_bytes = sender
            .export_update_since(&vv_after_first_batch)
            .expect("export updates since pre-batch-2 vv");
        assert!(
            !delta_bytes.is_empty(),
            "delta covering 2 ops must not be empty"
        );

        // Receiver mirrors the sender's pre-batch-2 state, then
        // imports the delta.  Use the same peer-id so the engines
        // share an op-log identity for this fixture.
        let mut receiver = LoroEngine::with_peer_id("DEV-S").expect("set peer R");
        receiver
            .apply_create_block(BLOCK_A, "text", "first", None, 0)
            .expect("receiver create A");
        receiver
            .apply_create_block(BLOCK_B, "text", "second", None, 1)
            .expect("receiver create B");
        receiver
            .apply_create_block(BLOCK_C, "text", "third", None, 2)
            .expect("receiver create C");

        // Sanity: receiver does not yet know about the post-vv blocks.
        assert!(
            receiver.read_block(BLOCK_D).unwrap().is_none(),
            "pre-import: BLOCK_D must be absent"
        );
        assert!(
            receiver.read_block(BLOCK_E).unwrap().is_none(),
            "pre-import: BLOCK_E must be absent"
        );

        receiver.import(&delta_bytes).expect("import delta");

        // Post-import: only the 2 post-vv blocks are now visible
        // because the delta carried no ops for the first 3.  (The
        // first 3 were already there from the manual seed; the
        // delta did not duplicate them.)
        let snap_d = receiver
            .read_block(BLOCK_D)
            .expect("read D")
            .expect("BLOCK_D must be present after import");
        assert_eq!(snap_d.content, "fourth");
        let snap_e = receiver
            .read_block(BLOCK_E)
            .expect("read E")
            .expect("BLOCK_E must be present after import");
        assert_eq!(snap_e.content, "fifth");

        // The vv after import should equal the sender's full vv —
        // confirming the delta closed the gap exactly.
        let receiver_vv = receiver.version_vector();
        let sender_vv = sender.version_vector();
        assert_eq!(
            VersionVector::decode(&receiver_vv).unwrap(),
            VersionVector::decode(&sender_vv).unwrap(),
            "receiver vv must match sender vv after delta import"
        );
    }

    /// `imported_since` answers whether another peer's ops landed after a
    /// version was read: not for that version itself, nor for our own writes.
    #[test]
    fn imported_since_counts_only_another_peers_ops_past_the_version() {
        let mut a = LoroEngine::with_peer_id("DEV-A").expect("set peer");
        let mut b = LoroEngine::with_peer_id("DEV-B").expect("set peer");
        b.apply_create_block(BLOCK_A, "text", "from b", None, 0)
            .expect("create A");
        a.import(&b.export_snapshot().expect("export"))
            .expect("import");
        let read = a.version_vector();

        assert!(!a.imported_since(&read).expect("decode"), "no import since");
        a.apply_create_block(BLOCK_B, "text", "own", None, 1)
            .expect("create B");
        assert!(!a.imported_since(&read).expect("decode"), "an own write");

        b.apply_create_block(BLOCK_C, "text", "later from b", None, 1)
            .expect("create C");
        a.import(&b.export_snapshot().expect("export"))
            .expect("import");
        assert!(a.imported_since(&read).expect("decode"), "b's later op");
    }
}

/// LoroTree block hierarchy: tree-op behaviour, the
/// flat-map → tree snapshot migration, and concurrent-move convergence.
#[cfg(test)]
mod tree_tests {
    use super::*;

    /// Create A and B under root, C under A; verify the read surface
    /// derives parent/position from the tree + meta, then reparent C
    /// under B and re-verify.
    #[test]
    fn create_reparent_and_read() {
        let mut e = LoroEngine::new();
        e.apply_create_block("A", "content", "a-text", None, 1)
            .unwrap();
        e.apply_create_block("B", "content", "b-text", None, 2)
            .unwrap();
        e.apply_create_block("C", "content", "c-text", Some("A"), 1)
            .unwrap();

        let c = e.read_block("C").unwrap().unwrap();
        assert_eq!(c.parent_id.as_deref(), Some("A"));
        assert_eq!(c.position, 1);
        assert_eq!(c.content, "c-text");
        assert_eq!(c.block_type, "content");
        assert_eq!(e.read_parent("A").unwrap(), None, "A is a tree root");
        assert_eq!(e.list_children_walk("A").unwrap(), vec!["C".to_string()]);
        assert_eq!(e.list_children_walk("B").unwrap(), Vec::<String>::new());

        // Reparent C under B at a new position.
        e.apply_move_block("C", Some("B"), 7).unwrap();
        let c = e.read_block("C").unwrap().unwrap();
        assert_eq!(c.parent_id.as_deref(), Some("B"));
        assert_eq!(c.position, 1, "C is B's only child → dense rank 1");
        assert_eq!(e.list_children_walk("A").unwrap(), Vec::<String>::new());
        assert_eq!(e.list_children_walk("B").unwrap(), vec!["C".to_string()]);
    }

    /// `list_children_walk` returns live children in `(position, id)`
    /// order and excludes soft-deleted siblings — matching the SQL
    /// projection's `ORDER BY position` + `deleted_at IS NULL` filter.
    #[test]
    fn list_children_orders_by_position_excludes_deleted() {
        let mut e = LoroEngine::new();
        e.apply_create_block("P", "page", "p", None, 0).unwrap();
        e.apply_create_block("c2", "content", "", Some("P"), 20)
            .unwrap();
        e.apply_create_block("c1", "content", "", Some("P"), 10)
            .unwrap();
        e.apply_create_block("c3", "content", "", Some("P"), 30)
            .unwrap();
        e.apply_delete_block("c2", "2025-01-01T00:00:00Z").unwrap();

        assert_eq!(
            e.list_children_walk("P").unwrap(),
            vec!["c1".to_string(), "c3".to_string()],
        );
    }

    /// A cycle-forming reparent (move a node under its own descendant) is
    /// rejected deterministically by LoroTree and skipped (the apply
    /// succeeds, the parent is left unchanged) — the headline cycle-safety
    /// win over the old per-key-LWW flat map.
    #[test]
    fn cycle_move_is_rejected_and_skipped() {
        let mut e = LoroEngine::new();
        e.apply_create_block("A", "content", "", None, 0).unwrap();
        e.apply_create_block("B", "content", "", Some("A"), 0)
            .unwrap();
        // Move A under B (B is A's child) — would form a cycle.
        e.apply_move_block("A", Some("B"), 0).unwrap();
        // A stays a root; B stays under A.
        assert_eq!(e.read_parent("A").unwrap(), None);
        assert_eq!(e.read_parent("B").unwrap().as_deref(), Some("A"));
    }

    /// Soft-delete keeps the node in the tree (restore-able); purge removes
    /// it. `count_alive_blocks` reflects the soft-delete state.
    #[test]
    fn soft_delete_restore_purge_lifecycle() {
        let mut e = LoroEngine::new();
        e.apply_create_block("X", "content", "x", None, 0).unwrap();
        assert_eq!(e.count_alive_blocks().unwrap(), 1);

        e.apply_delete_block("X", "2025-06-02T00:00:00Z").unwrap();
        assert!(e.read_deleted("X").unwrap());
        assert_eq!(
            e.read_deleted_at("X").unwrap().as_deref(),
            Some("2025-06-02T00:00:00Z")
        );
        assert_eq!(e.count_alive_blocks().unwrap(), 0);
        // Still readable (node survives for restore + cascade derivation).
        assert!(e.read_block("X").unwrap().is_some());

        e.apply_restore_block("X").unwrap();
        assert!(!e.read_deleted("X").unwrap());
        assert_eq!(e.read_deleted_at("X").unwrap(), None);
        assert_eq!(e.count_alive_blocks().unwrap(), 1);

        e.apply_purge_block("X").unwrap();
        assert!(e.read_block("X").unwrap().is_none());
        assert_eq!(e.count_alive_blocks().unwrap(), 0);
        // Purge is idempotent.
        e.apply_purge_block("X").unwrap();
    }

    /// Re-applying `CreateBlock` for an existing id (boot-replay heal)
    /// updates in place rather than erroring or duplicating.
    #[test]
    fn create_is_idempotent_under_replay() {
        let mut e = LoroEngine::new();
        e.apply_create_block("P", "page", "p", None, 0).unwrap();
        e.apply_create_block("X", "content", "v1", Some("P"), 1)
            .unwrap();
        e.apply_create_block("X", "content", "v2", Some("P"), 1)
            .unwrap();
        let x = e.read_block("X").unwrap().unwrap();
        assert_eq!(x.content, "v2");
        assert_eq!(e.count_alive_blocks().unwrap(), 2);
        assert_eq!(e.list_children_walk("P").unwrap(), vec!["X".to_string()]);
    }

    /// Re-applying a `CreateBlock` for an already-existing node whose
    /// requested parent is *transiently absent* from the engine must NOT yank
    /// the node to root — it keeps its current parent (mirroring the move
    /// path's pending-parent handling): resolving the absent parent to root
    /// and calling `mov_to(node, Root, slot)` would detach the
    /// already-correctly-parented subtree.
    #[test]
    fn reapply_create_with_absent_parent_keeps_current_parent() {
        let mut e = LoroEngine::new();
        e.apply_create_block("P", "page", "p", None, 0).unwrap();
        e.apply_create_block("X", "content", "v1", Some("P"), 1)
            .unwrap();
        assert_eq!(e.read_parent("X").unwrap().as_deref(), Some("P"));

        // Re-apply CreateBlock for X naming a parent ("GHOST") that has not
        // yet arrived in the engine (e.g. out-of-order replay / sync catch-up).
        e.apply_create_block("X", "content", "v2", Some("GHOST"), 1)
            .unwrap();

        // X must stay under P (NOT be detached to root); content still heals.
        assert_eq!(
            e.read_parent("X").unwrap().as_deref(),
            Some("P"),
            "re-apply with an absent parent must keep X under its current parent, not move it to root",
        );
        let x = e.read_block("X").unwrap().unwrap();
        assert_eq!(x.content, "v2");
        assert_eq!(e.list_children_walk("P").unwrap(), vec!["X".to_string()]);

        // The pending intent is recorded: once GHOST appears, X re-attaches.
        e.apply_create_block("GHOST", "content", "g", None, 0)
            .unwrap();
        assert_eq!(
            e.read_parent("X").unwrap().as_deref(),
            Some("GHOST"),
            "once the pending parent arrives, X re-attaches under it",
        );
    }

    /// A *normal* re-apply (parent present) is unaffected — the node is
    /// still re-placed under the requested, now-present parent.
    #[test]
    fn reapply_create_with_present_parent_reparents_as_before() {
        let mut e = LoroEngine::new();
        e.apply_create_block("P", "page", "p", None, 0).unwrap();
        e.apply_create_block("Q", "page", "q", None, 1).unwrap();
        e.apply_create_block("X", "content", "v1", Some("P"), 0)
            .unwrap();
        assert_eq!(e.read_parent("X").unwrap().as_deref(), Some("P"));

        // Re-apply naming Q, which IS present — X moves under Q.
        e.apply_create_block("X", "content", "v2", Some("Q"), 0)
            .unwrap();
        assert_eq!(e.read_parent("X").unwrap().as_deref(), Some("Q"));
        assert_eq!(e.list_children_walk("P").unwrap(), Vec::<String>::new());
        assert_eq!(e.list_children_walk("Q").unwrap(), vec!["X".to_string()]);
    }

    /// A cycle-forming reparent reaching the engine is skipped (the
    /// node keeps its old parent) AND the skip is recorded in the
    /// process-global cycle-rejected counter, so a cross-peer spike is
    /// observable rather than buried in log noise.
    #[test]
    fn cycle_move_skip_is_counted() {
        let mut e = LoroEngine::new();
        e.apply_create_block("A", "content", "", None, 0).unwrap();
        e.apply_create_block("B", "content", "", Some("A"), 0)
            .unwrap();

        // Relative before/after so the assertion is robust when other tests
        // record cycle rejections concurrently under nextest parallelism.
        let before = cycle_rejected_metrics::count();
        // Move A under B (B is A's child) — forms a cycle, must be skipped.
        e.apply_move_block("A", Some("B"), 0).unwrap();

        // Skip behaviour intact: tree unchanged.
        assert_eq!(e.read_parent("A").unwrap(), None);
        assert_eq!(e.read_parent("B").unwrap().as_deref(), Some("A"));

        // Observability: the rejection bumped the global counter and the last
        // occurrence names the rejected block.
        let after = cycle_rejected_metrics::count();
        assert!(
            after > before,
            "a cycle-rejected reparent must increment the counter (before={before}, after={after})",
        );
        let last = cycle_rejected_metrics::last()
            .expect("a cycle-rejected occurrence must now be recorded");
        assert_eq!(
            last.block_id, "A",
            "the captured block_id must be the rejected node",
        );
    }
    /// Two devices concurrently reparent the same node to different
    /// parents; after exchanging snapshots both converge on the **same**
    /// parent (Loro's move-CRDT), not a per-key-LWW split. This is the
    /// core tree convergence guarantee.
    #[test]
    fn concurrent_reparent_converges() {
        let mut a = LoroEngine::with_peer_id("DEV-A").unwrap();
        let mut b = LoroEngine::with_peer_id("DEV-B").unwrap();

        // Seed a shared tree: two pages + one block under p1.
        a.apply_create_block("p1", "page", "P1", None, 0).unwrap();
        a.apply_create_block("p2", "page", "P2", None, 1).unwrap();
        a.apply_create_block("x", "content", "X", Some("p1"), 0)
            .unwrap();
        b.import(&a.export_snapshot().unwrap()).unwrap();
        assert_eq!(b.read_parent("x").unwrap().as_deref(), Some("p1"));

        // Concurrent divergent reparents.
        a.apply_move_block("x", Some("p2"), 0).unwrap();
        b.apply_move_block("x", Some("p1"), 0).unwrap();

        // Exchange full snapshots both ways.
        let a_bytes = a.export_snapshot().unwrap();
        let b_bytes = b.export_snapshot().unwrap();
        a.import(&b_bytes).unwrap();
        b.import(&a_bytes).unwrap();

        let pa = a.read_parent("x").unwrap();
        let pb = b.read_parent("x").unwrap();
        assert_eq!(pa, pb, "both peers must converge on the same parent for x");
        assert!(
            pa.as_deref() == Some("p1") || pa.as_deref() == Some("p2"),
            "converged parent is one of the two concurrent intents, got {pa:?}"
        );
    }

    /// A purge on one peer converges across a snapshot exchange: the block
    /// is gone on both sides.
    #[test]
    fn concurrent_purge_converges() {
        let mut a = LoroEngine::with_peer_id("DEV-A").unwrap();
        let mut b = LoroEngine::with_peer_id("DEV-B").unwrap();
        a.apply_create_block("root", "page", "R", None, 0).unwrap();
        a.apply_create_block("k", "content", "K", Some("root"), 0)
            .unwrap();
        b.import(&a.export_snapshot().unwrap()).unwrap();

        a.apply_purge_block("k").unwrap();
        b.import(&a.export_snapshot().unwrap()).unwrap();
        assert!(b.read_block("k").unwrap().is_none());
        assert_eq!(b.list_children_walk("root").unwrap(), Vec::<String>::new());
    }

    /// Purging a parent (the command emits ONE PurgeBlock op for the seed,
    /// SQL-cascades the rest) prunes the whole subtree from the engine read
    /// surface — a descendant is no longer readable as a stray live root
    /// block. And it converges across a snapshot exchange.
    #[test]
    fn purge_parent_prunes_descendants_from_read_surface() {
        let mut a = LoroEngine::with_peer_id("DEV-A").unwrap();
        a.apply_create_block("p", "page", "P", None, 0).unwrap();
        a.apply_create_block("c", "content", "C", Some("p"), 0)
            .unwrap();
        a.apply_create_block("g", "content", "G", Some("c"), 0)
            .unwrap();
        assert_eq!(a.count_alive_blocks().unwrap(), 3);

        // Purge the seed only (mirrors the command's single-op cascade).
        a.apply_purge_block("p").unwrap();

        // Seed and both descendants are gone from the local read surface —
        // not lingering as orphaned live root blocks.
        assert!(a.read_block("p").unwrap().is_none());
        assert!(a.read_block("c").unwrap().is_none());
        assert!(a.read_block("g").unwrap().is_none());
        assert_eq!(a.count_alive_blocks().unwrap(), 0);

        // Converges to a peer that shares the same tree (imported from A
        // BEFORE the purge, so the nodes share TreeIDs) and then imports the
        // purge.
        let mut a2 = LoroEngine::with_peer_id("DEV-A").unwrap();
        a2.apply_create_block("p", "page", "P", None, 0).unwrap();
        a2.apply_create_block("c", "content", "C", Some("p"), 0)
            .unwrap();
        a2.apply_create_block("g", "content", "G", Some("c"), 0)
            .unwrap();
        let mut b = LoroEngine::with_peer_id("DEV-B").unwrap();
        b.import(&a2.export_snapshot().unwrap()).unwrap();
        assert_eq!(b.count_alive_blocks().unwrap(), 3);
        // A2 purges the seed; B imports the purge.
        a2.apply_purge_block("p").unwrap();
        b.import(&a2.export_snapshot().unwrap()).unwrap();
        assert!(b.read_block("c").unwrap().is_none());
        assert!(b.read_block("g").unwrap().is_none());
        assert_eq!(b.count_alive_blocks().unwrap(), 0);
    }

    /// Purging the seed must also wipe every DESCENDANT's
    /// `block_properties` and `block_tags` entries from the LoroDoc, not
    /// just the seed's. The purge command emits a single seed `PurgeBlock`
    /// and SQL-cascades descendants; the engine has no per-descendant
    /// fan-out, so `apply_purge_block` must prune the whole subtree's map
    /// entries locally or they leak into the doc/snapshot forever (and are
    /// exported to peers), breaking engine/SQL parity. Fails pre-fix: the
    /// child's property/tag entries linger after the parent is purged.
    #[test]
    fn purge_parent_wipes_descendant_property_and_tag_entries() {
        // A tag id (raw ULID, as `apply_add_tag` expects).
        const TAG: &str = "01HZ00000000000000000000T1";

        let mut a = LoroEngine::with_peer_id("DEV-2694").unwrap();
        a.apply_create_block("p", "page", "P", None, 0).unwrap();
        a.apply_create_block("c", "content", "C", Some("p"), 0)
            .unwrap();
        // Property AND tag live on the CHILD, not the seed.
        a.apply_set_property("c", "k", Some("v")).unwrap();
        a.apply_add_tag("c", TAG).unwrap();

        // Precondition: the child's raw map entries exist before the purge.
        assert!(
            a.doc.get_map(BLOCK_PROPERTIES_ROOT).get("c").is_some(),
            "precondition: child must have a block_properties entry"
        );
        assert!(
            a.doc.get_map(BLOCK_TAGS_ROOT).get("c").is_some(),
            "precondition: child must have a block_tags entry"
        );

        // Purge the SEED only (mirrors the command's single-op cascade).
        a.apply_purge_block("p").unwrap();

        // The child's raw map entries must be GONE from the LoroDoc — not
        // merely the seed's. Without the descendant loop these linger and
        // bloat the doc/snapshot, and get exported to peers.
        assert!(
            a.doc.get_map(BLOCK_PROPERTIES_ROOT).get("c").is_none(),
            "purged descendant must not leak a block_properties entry"
        );
        assert!(
            a.doc.get_map(BLOCK_TAGS_ROOT).get("c").is_none(),
            "purged descendant must not leak a block_tags entry"
        );
        // The public read surface agrees (both read the raw maps directly).
        assert!(
            a.read_property_typed("c", "k").unwrap().is_none(),
            "purged descendant's property must be unreadable"
        );
        assert!(
            a.read_tags("c").unwrap().is_empty(),
            "purged descendant's tags must be unreadable"
        );
    }

    /// A cyclic move skips the reparent; the node keeps its current parent and
    /// sibling slot. `position` is the dense rank,
    /// so A stays at root rank 1 (B lives under A, not at root).
    #[test]
    fn cyclic_move_lands_position_not_reparent() {
        let mut e = LoroEngine::new();
        e.apply_create_block("A", "content", "", None, 5).unwrap();
        e.apply_create_block("B", "content", "", Some("A"), 0)
            .unwrap();
        // Move A under its own child B — cyclic, so the reparent is rejected.
        e.apply_move_block("A", Some("B"), 99).unwrap();
        let a = e.read_block("A").unwrap().unwrap();
        assert_eq!(a.parent_id, None, "reparent skipped (would be a cycle)");
        assert_eq!(a.position, 1, "A keeps its root slot (rank 1)");
    }

    /// A move whose `new_parent_id` is not (yet) in the engine must NOT
    /// detach the node to root — it keeps its current parent and slot, and the
    /// intent is recorded so a later create of the parent re-attaches it.
    #[test]
    fn move_to_unknown_parent_keeps_current_parent_then_attaches() {
        let mut e = LoroEngine::new();
        e.apply_create_block("P", "page", "", None, 0).unwrap();
        e.apply_create_block("X", "content", "", Some("P"), 1)
            .unwrap();
        // Move X under a parent that does not exist yet.
        e.apply_move_block("X", Some("ghost"), 9).unwrap();
        let x = e.read_block("X").unwrap().unwrap();
        assert_eq!(
            x.parent_id.as_deref(),
            Some("P"),
            "unknown parent must not detach X to root",
        );
        assert_eq!(x.position, 1, "X keeps its slot under P (rank 1)");

        // The parent appears → the pending intent re-attaches X.
        e.apply_create_block("ghost", "content", "", None, 0)
            .unwrap();
        assert_eq!(
            e.read_block("X").unwrap().unwrap().parent_id.as_deref(),
            Some("ghost"),
            "X re-attaches once its intended parent is created",
        );
    }
    /// `rebuild_index` (run on import) drops a stale `pending_parent` intent
    /// once the child is already attached to a real parent in the imported
    /// tree, so a later create of the (unrelated) intended parent cannot
    /// re-fire and mis-reparent it. Uses a single shared node (no block_id
    /// collision) moved by a peer — the realistic way the intent resolves.
    #[test]
    fn import_reconciles_stale_pending_parent() {
        // E creates `p`, then `c` referencing an absent parent `ghost` →
        // `c` is parked at root and pending_parent[c] = ghost.
        let mut e = LoroEngine::with_peer_id("DEV-E").unwrap();
        e.apply_create_block("p", "page", "P", None, 0).unwrap();
        e.apply_create_block("c", "content", "C", Some("ghost"), 0)
            .unwrap();
        assert_eq!(e.read_parent("c").unwrap(), None, "c parked at root");

        // Peer F shares E's tree (same TreeIDs) and moves `c` under `p`.
        let mut f = LoroEngine::with_peer_id("DEV-F").unwrap();
        f.import(&e.export_snapshot().unwrap()).unwrap();
        f.apply_move_block("c", Some("p"), 0).unwrap();

        // E imports F's move → `c` is now under the real parent `p`, so the
        // stale `ghost` intent must be reconciled away by rebuild_index.
        e.import(&f.export_snapshot().unwrap()).unwrap();
        assert_eq!(e.read_parent("c").unwrap().as_deref(), Some("p"));

        // Creating `ghost` now must NOT steal `c` back (intent was dropped).
        e.apply_create_block("ghost", "content", "G", None, 9)
            .unwrap();
        assert_eq!(
            e.read_parent("c").unwrap().as_deref(),
            Some("p"),
            "reconciled pending intent must not re-fire",
        );
    }

    #[test]
    fn a_move_to_the_root_drops_the_wait_for_an_absent_parent() {
        let mut e = LoroEngine::with_peer_id("DEV-E").unwrap();
        e.apply_create_block("c", "content", "C", Some("ghost"), 0)
            .unwrap();
        e.apply_move_block("c", None, 0).unwrap();

        e.apply_create_block("ghost", "content", "G", None, 1)
            .unwrap();

        assert_eq!(
            e.read_parent("c").unwrap(),
            None,
            "the block was moved to the root after it was parked there",
        );
    }

    /// A persisted v1 (flat-map) snapshot is now rejected loudly on
    /// import — the v1→v2 migration was retired, so a stray v1 snapshot must
    /// error with a clear message rather than silently yield an empty tree.
    #[test]
    fn import_rejects_legacy_v1_flat_map_snapshot() {
        // Hand-build a raw doc carrying the deprecated v1 `blocks` flat map.
        let doc = LoroDoc::new();
        let blocks: LoroMap = doc.get_map(LEGACY_BLOCKS_ROOT);
        let bm: LoroMap = blocks.insert_container("k", LoroMap::new()).unwrap();
        bm.insert(FIELD_BLOCK_TYPE, LoroValue::from("content"))
            .unwrap();
        bm.insert(FIELD_POSITION, LoroValue::from(0_i64)).unwrap();
        doc.commit();
        let bytes = doc.export(ExportMode::Snapshot).unwrap();

        let mut e = LoroEngine::new();
        match e.import(&bytes).unwrap_err() {
            AppError::Validation { message: m, .. } => assert!(
                m.contains("v1") && m.contains("flat-map"),
                "expected a v1-rejection message, got: {m}"
            ),
            other => panic!("expected Validation error, got {other:?}"),
        }

        // The guard is not a false-positive: a clean v2 snapshot imports fine.
        let mut a = LoroEngine::with_peer_id("DEV-A").unwrap();
        a.apply_create_block("x", "content", "X", None, 0).unwrap();
        let mut b = LoroEngine::new();
        b.import(&a.export_snapshot().unwrap()).unwrap();
        assert_eq!(b.count_alive_blocks().unwrap(), 1);
    }

    // ── Index-based apply path (apply_create_block_at / _move_block_to) ──

    /// `apply_create_block_at` inserts at the given 0-based slot among siblings,
    /// and the read-back `position` is the dense 1-based rank.
    #[test]
    fn create_block_at_inserts_at_slot() {
        let mut e = LoroEngine::new();
        e.apply_create_block_at("P", "page", "P", None, 0).unwrap();
        // Append A, then B; insert C at slot 1 (between A and B).
        e.apply_create_block_at("A", "content", "", Some("P"), 0)
            .unwrap();
        e.apply_create_block_at("B", "content", "", Some("P"), 1)
            .unwrap();
        e.apply_create_block_at("C", "content", "", Some("P"), 1)
            .unwrap();
        assert_eq!(e.list_children_walk("P").unwrap(), vec!["A", "C", "B"]);
        assert_eq!(e.read_block("A").unwrap().unwrap().position, 1);
        assert_eq!(e.read_block("C").unwrap().unwrap().position, 2);
        assert_eq!(e.read_block("B").unwrap().unwrap().position, 3);
    }

    /// `apply_move_block_to` re-places at a slot, including slot 0 ("to top" /
    /// "first child") which the position scheme rejected.
    #[test]
    fn move_block_to_slot_zero_is_valid() {
        let mut e = LoroEngine::new();
        e.apply_create_block_at("P", "page", "P", None, 0).unwrap();
        for (i, id) in ["A", "B", "C"].iter().enumerate() {
            e.apply_create_block_at(id, "content", "", Some("P"), i)
                .unwrap();
        }
        // Move C to the top (slot 0) → [C, A, B].
        e.apply_move_block_to("C", Some("P"), 0).unwrap();
        assert_eq!(e.list_children_walk("P").unwrap(), vec!["C", "A", "B"]);
        // Move A up between C and B (slot 1) → [C, A, B] unchanged… move B to 1.
        e.apply_move_block_to("B", Some("P"), 1).unwrap();
        assert_eq!(e.list_children_walk("P").unwrap(), vec!["C", "B", "A"]);
    }

    /// The frontend sends a **live**-sibling slot; a soft-deleted sibling
    /// ordered before the drop point must NOT shift the placement.
    /// CREATE path (`exclude = None`: the new node counts no live sibling out).
    #[test]
    fn create_block_at_live_slot_skips_soft_deleted_sibling() {
        let mut e = LoroEngine::new();
        e.apply_create_block_at("P", "page", "P", None, 0).unwrap();
        for (i, id) in ["A", "B", "C"].iter().enumerate() {
            e.apply_create_block_at(id, "content", "", Some("P"), i)
                .unwrap();
        }
        // Soft-delete A (the first sibling); live order is now [B, C].
        e.apply_delete_block("A", "2026-06-04T00:00:00Z").unwrap();
        // Create X and place it at LIVE slot 1 (after B, before C). With A
        // (deleted) still occupying tree slot 0, a naive tree-slot interpretation
        // would land X after A → wrong live order. The live-slot translation
        // makes it land after B among the live siblings.
        e.apply_create_block_at("X", "content", "", Some("P"), 1)
            .unwrap();
        // Full tree order keeps the tombstone; live order is what users see.
        assert_eq!(e.list_children_walk("P").unwrap(), vec!["B", "X", "C"]);
    }

    /// A slot short of the child count is translated, so an append at the live
    /// count lands before a trailing tombstone; a slot at or past the child
    /// count is the end, and reads no sibling to get there. Reads
    /// `sibling_read_spy`, a process-global counter (nextest isolates the
    /// process).
    #[test]
    fn create_block_at_a_slot_past_every_child_reads_no_sibling() {
        let mut e = LoroEngine::new();
        e.apply_create_block_at("P", "page", "P", None, 0).unwrap();
        for (i, id) in ["A", "B", "C"].iter().enumerate() {
            e.apply_create_block_at(id, "content", "", Some("P"), i)
                .unwrap();
        }
        e.apply_delete_block("C", "2026-06-04T00:00:00Z").unwrap();

        e.apply_create_block_at("X", "content", "", Some("P"), 2)
            .unwrap();
        assert_eq!(
            e.children_ordered_block_ids(Some("P")).unwrap(),
            vec!["A", "B", "X", "C"],
            "live slot 2 of [A, B] is ahead of the soft-deleted C"
        );

        sibling_read_spy::reset();
        e.apply_create_block_at("Y", "content", "", Some("P"), 4)
            .unwrap();
        assert_eq!(
            sibling_read_spy::count(),
            0,
            "a slot past all four children needs none of them read"
        );
        assert_eq!(
            e.children_ordered_block_ids(Some("P")).unwrap(),
            vec!["A", "B", "X", "C", "Y"],
            "slot 4 of four children is the end"
        );
    }

    /// MOVE path of the live-slot translation (`exclude = Some(moved node)`):
    /// the harder branch that must skip BOTH the tombstone and the moved node
    /// itself when counting live slots.
    #[test]
    fn move_block_to_live_slot_skips_soft_deleted_sibling() {
        let mut e = LoroEngine::new();
        e.apply_create_block_at("P", "page", "P", None, 0).unwrap();
        for (i, id) in ["A", "B", "C", "D"].iter().enumerate() {
            e.apply_create_block_at(id, "content", "", Some("P"), i)
                .unwrap();
        }
        // Soft-delete A (first sibling). Live order: [B, C, D].
        e.apply_delete_block("A", "2026-06-04T00:00:00Z").unwrap();
        // Move D to LIVE slot 1 — among the OTHER live children [B, C], slot 1
        // is after B / before C. The exclude branch must skip the tombstone A
        // AND the moved node D, landing D between B and C.
        e.apply_move_block_to("D", Some("P"), 1).unwrap();
        assert_eq!(e.list_children_walk("P").unwrap(), vec!["B", "D", "C"]);
    }

    /// The cycle skip is for `CyclicMoveError` ONLY. Any other `mov_to`
    /// failure — here the node is gone from the tree while the index still
    /// names it — must surface as the validation error, not be logged and
    /// counted as a cross-peer cycle. Reads the process-global
    /// `cycle_rejected_metrics` counter as a before/after delta (nextest
    /// isolates the process).
    #[test]
    fn move_of_a_node_missing_from_the_tree_is_an_error_not_a_cycle_skip() {
        let mut e = LoroEngine::new();
        e.apply_create_block_at("P", "page", "p", None, 0).unwrap();
        e.apply_create_block_at("X", "leaf", "x", None, 1).unwrap();
        let x = e.node_for("X").expect("X indexed");
        e.tree().delete(x).expect("drop X's node behind the index");
        e.doc.commit();

        let before = cycle_rejected_metrics::count();
        let err = e
            .apply_move_block_to("X", Some("P"), 0)
            .expect_err("a non-cycle mov_to failure must propagate");
        match err {
            AppError::Validation { message, .. } => assert!(
                message.contains("move block X: tree.mov_to"),
                "the error must name the failing tree call, got: {message}"
            ),
            other => panic!("expected Validation, got {other:?}"),
        }
        assert_eq!(
            cycle_rejected_metrics::count(),
            before,
            "a non-cycle failure is not a cycle rejection"
        );
    }

    /// The migration runs at IMPORT time — where a position-scheme snapshot actually
    /// arrives — not only when called directly. A fresh engine importing a
    /// legacy doc must come up in position order with the marker stamped.
    #[test]
    fn import_migrates_a_legacy_snapshot_onto_the_fractional_index() {
        let mut a = LoroEngine::new();
        a.apply_create_block_at("P", "page", "P", None, 0).unwrap();
        for (i, id) in ["A", "B", "C"].iter().enumerate() {
            a.apply_create_block_at(id, "content", "", Some("P"), i)
                .unwrap();
        }
        a.force_legacy_scheme_for_test(&[("A", 3), ("B", 2), ("C", 1)]);
        let bytes = a.export_snapshot().unwrap();

        let mut b = LoroEngine::new();
        b.import(&bytes).unwrap();
        assert_eq!(b.list_children_walk("P").unwrap(), vec!["C", "B", "A"]);
        assert_eq!(b.sibling_order_version(), SIBLING_ORDER_VERSION);
    }

    /// The smallest parent the reorder loop must not skip: exactly two legacy
    /// children in the wrong order.
    #[test]
    fn migrate_legacy_sibling_order_reorders_a_two_child_parent() {
        let mut e = LoroEngine::new();
        e.apply_create_block_at("P", "page", "P", None, 0).unwrap();
        e.apply_create_block_at("A", "content", "", Some("P"), 0)
            .unwrap();
        e.apply_create_block_at("B", "content", "", Some("P"), 1)
            .unwrap();
        e.force_legacy_scheme_for_test(&[("A", 2), ("B", 1)]);
        e.migrate_legacy_sibling_order_if_needed().unwrap();
        assert_eq!(e.list_children_walk("P").unwrap(), vec!["B", "A"]);
    }

    /// A genuine position-scheme doc (legacy `position` meta, NO marker, tree order
    /// DISAGREEING with position order) is reordered to the old
    /// `ORDER BY position ASC, id ASC` by the migration. This actually drives
    /// the reorder loop, unlike a doc built via the legacy apply path (which
    /// already inserts in position order, leaving nothing to reorder).
    #[test]
    fn migrate_legacy_sibling_order_reorders_divergent_doc() {
        let mut e = LoroEngine::new();
        e.apply_create_block_at("P", "page", "P", None, 0).unwrap();
        // Tree (fractional) order is A, B, C.
        for (i, id) in ["A", "B", "C"].iter().enumerate() {
            e.apply_create_block_at(id, "content", "", Some("P"), i)
                .unwrap();
        }
        // Forge legacy positions that DISAGREE with tree order: A=3, B=2, C=1
        // → position order is C, B, A. Also drops the scheme marker.
        e.force_legacy_scheme_for_test(&[("A", 3), ("B", 2), ("C", 1)]);
        assert_eq!(e.sibling_order_version(), 0, "marker must be cleared");

        e.migrate_legacy_sibling_order_if_needed().unwrap();

        // Tree is now reordered to position order, and the marker is stamped.
        assert_eq!(e.list_children_walk("P").unwrap(), vec!["C", "B", "A"]);
        assert_eq!(e.sibling_order_version(), SIBLING_ORDER_VERSION);

        // Idempotent: a second run (marker set) is a no-op.
        e.migrate_legacy_sibling_order_if_needed().unwrap();
        assert_eq!(e.list_children_walk("P").unwrap(), vec!["C", "B", "A"]);
    }

    /// `legacy_slot`'s `(position, id)` tie-break reproduces the position-scheme
    /// `ORDER BY position ASC, id ASC`: two siblings sharing a position order by
    /// ascending block-id.
    #[test]
    fn migrate_legacy_sibling_order_tie_breaks_by_id() {
        let mut e = LoroEngine::new();
        e.apply_create_block_at("P", "page", "P", None, 0).unwrap();
        // Insert in non-id order Z, A, M so tree order != id order.
        for (i, id) in ["Z", "A", "M"].iter().enumerate() {
            e.apply_create_block_at(id, "content", "", Some("P"), i)
                .unwrap();
        }
        // All three share position 5 → migration must tie-break by id: A, M, Z.
        e.force_legacy_scheme_for_test(&[("Z", 5), ("A", 5), ("M", 5)]);
        e.migrate_legacy_sibling_order_if_needed().unwrap();
        assert_eq!(e.list_children_walk("P").unwrap(), vec!["A", "M", "Z"]);
    }

    /// `legacy_slot` counts the siblings strictly before `(position, id)`:
    /// one already holding that very key is not before it.
    #[test]
    fn legacy_slot_does_not_count_a_sibling_with_the_same_key() {
        let mut e = LoroEngine::new();
        e.apply_create_block_at("P", "page", "P", None, 0).unwrap();
        for (i, id) in ["A", "B", "C"].iter().enumerate() {
            e.apply_create_block_at(id, "content", "", Some("P"), i)
                .unwrap();
        }
        e.force_legacy_scheme_for_test(&[("A", 1), ("B", 2), ("C", 3)]);
        let parent = e.tree_parent_readonly(Some("P"));
        assert_eq!(e.legacy_slot(parent, 2, "B", None), 1);
    }

    /// A parent with NO legacy `position` on any child is a pure
    /// new-scheme subtree — the migration must leave its fractional order
    /// untouched, even when some *other* parent in the doc carries legacy
    /// positions (which still triggers the doc-level migration pass).
    #[test]
    fn migrate_legacy_sibling_order_leaves_no_legacy_parent_untouched() {
        let mut e = LoroEngine::new();
        e.apply_create_block_at("P", "page", "P", None, 0).unwrap();
        // New-scheme parent Q, whose children carry no position meta.
        e.apply_create_block_at("Q", "page", "Q", None, 1).unwrap();
        for (i, id) in ["X", "Y", "Z"].iter().enumerate() {
            e.apply_create_block_at(id, "content", "", Some("Q"), i)
                .unwrap();
        }
        // A legacy child elsewhere (under P) forces the migration to run, but
        // Q's order must be preserved exactly.
        e.apply_create_block_at("L", "content", "", Some("P"), 0)
            .unwrap();
        e.force_legacy_scheme_for_test(&[("L", 7)]);
        assert_eq!(e.sibling_order_version(), 0, "marker must be cleared");

        e.migrate_legacy_sibling_order_if_needed().unwrap();

        // Q untouched: position-less children keep their fractional order.
        assert_eq!(e.list_children_walk("Q").unwrap(), vec!["X", "Y", "Z"]);
        assert_eq!(e.sibling_order_version(), SIBLING_ORDER_VERSION);
    }

    /// A parent that MIXES legacy position-bearing and
    /// position-less siblings must order the legacy nodes by their position
    /// while the position-less nodes KEEP their existing relative fractional
    /// order — they must NOT all be dumped at the end (an
    /// `unwrap_or(i64::MAX)` sort key would do that).
    #[test]
    fn migrate_legacy_sibling_order_mixed_parent_preserves_position_less_order() {
        let mut e = LoroEngine::new();
        e.apply_create_block_at("P", "page", "P", None, 0).unwrap();
        // Tree (fractional) order: N1, L1, N2, L2, N3.
        //  - N1, N2, N3 are position-less (new-scheme) siblings.
        //  - L1, L2 are legacy nodes whose positions DISAGREE with tree order
        //    (L1=20 sits before L2=10 in the tree → position order L2, L1).
        for (i, id) in ["N1", "L1", "N2", "L2", "N3"].iter().enumerate() {
            e.apply_create_block_at(id, "content", "", Some("P"), i)
                .unwrap();
        }
        e.force_legacy_scheme_for_test(&[("L1", 20), ("L2", 10)]);

        e.migrate_legacy_sibling_order_if_needed().unwrap();

        // Pinned-position-less semantics:
        //  - The position-less nodes N1, N2, N3 stay in their current tree slots
        //    (indices 0, 2, 4) and keep their relative order.
        //  - The legacy nodes are sorted by position (L2=10 before L1=20) and
        //    refill the legacy slots (indices 1, 3) in that order.
        // Slots: [N1, _, N2, _, N3] with legacy slots 1,3 ← [L2, L1].
        let order = e.list_children_walk("P").unwrap();
        assert_eq!(order, vec!["N1", "L2", "N2", "L1", "N3"], "got {order:?}");

        // An `i64::MAX` sort key would produce legacy-first then all
        // position-less dumped at i64::MAX in id order — assert we did NOT.
        assert_ne!(
            order,
            vec!["L2", "L1", "N1", "N2", "N3"],
            "position-less siblings must not be dumped at the end (i64::MAX bug)"
        );
        // Position-less siblings retain their relative fractional order.
        let positionless: Vec<&String> = order.iter().filter(|b| b.starts_with('N')).collect();
        assert_eq!(
            positionless,
            vec!["N1", "N2", "N3"],
            "position-less relative order must be preserved"
        );
        assert_eq!(e.sibling_order_version(), SIBLING_ORDER_VERSION);

        // Idempotent: a second run (marker now set) is a no-op.
        e.migrate_legacy_sibling_order_if_needed().unwrap();
        assert_eq!(e.list_children_walk("P").unwrap(), order);
    }

    /// jitter=0 soundness: two peers concurrently reordering siblings (including
    /// to the SAME slot) converge to an identical sibling order after a snapshot
    /// exchange — equal fractional indices tie-break deterministically by idlp.
    /// This is the property the struct docs' jitter note rests on.
    #[test]
    fn concurrent_reorder_converges() {
        let mut a = LoroEngine::with_peer_id("DEV-A").unwrap();
        let mut b = LoroEngine::with_peer_id("DEV-B").unwrap();
        a.apply_create_block_at("P", "page", "P", None, 0).unwrap();
        for (i, id) in ["A", "B", "C"].iter().enumerate() {
            a.apply_create_block_at(id, "content", "", Some("P"), i)
                .unwrap();
        }
        b.import(&a.export_snapshot().unwrap()).unwrap();
        assert_eq!(b.list_children_walk("P").unwrap(), vec!["A", "B", "C"]);

        // Concurrent reorders, both targeting slot 0 of the same parent.
        a.apply_move_block_to("C", Some("P"), 0).unwrap();
        b.apply_move_block_to("A", Some("P"), 0).unwrap();

        // Exchange full snapshots both ways.
        let a_bytes = a.export_snapshot().unwrap();
        let b_bytes = b.export_snapshot().unwrap();
        a.import(&b_bytes).unwrap();
        b.import(&a_bytes).unwrap();

        let oa = a.list_children_walk("P").unwrap();
        let ob = b.list_children_walk("P").unwrap();
        assert_eq!(oa, ob, "both peers must converge on one sibling order");
        // No loss: all three children survive the concurrent reorder.
        let mut sorted = oa.clone();
        sorted.sort();
        assert_eq!(sorted, vec!["A", "B", "C"]);
    }
}

// ---------------------------------------------------------------------------
// Tag-set convergence tests.
//
// Repro shape (pre-fix): the per-block tag container was a LoroList and
// `apply_add_tag` deduped with a local check-then-push, which is NOT
// convergent — two peers concurrently adding the same tag each pass the
// local check, and the list CRDT keeps BOTH concurrent inserts after
// merge. `apply_remove_tag` deleted only the FIRST occurrence, so one
// duplicate survived removal and `reproject_block_tags_from_engine`
// resurrected the tag in SQL on the next sync pull.
// ---------------------------------------------------------------------------
#[cfg(test)]
mod tag_convergence_tests {
    use super::LoroEngine;

    const BLOCK_A: &str = "01HZ0000000000000000000B01";
    const BLOCK_B: &str = "01HZ0000000000000000000B02";
    const TAG_X: &str = "01HZ0000000000000000000T0X";
    const TAG_Y: &str = "01HZ0000000000000000000T0Y";

    /// Full-snapshot one-way sync helper (test fixture shape used across
    /// this file's convergence tests).
    fn sync(from: &LoroEngine, to: &mut LoroEngine) {
        to.import(&from.export_snapshot().expect("export"))
            .expect("import");
    }

    /// Two peers share a block that already carries one tag (so the
    /// per-block tag container itself is shared, not racing on creation),
    /// then concurrently AddTag the SAME tag, merge, and one peer removes
    /// it. The tag must not survive removal on either peer — that
    /// survivor is what `reproject_block_tags_from_engine` would
    /// authoritatively re-insert into SQL.
    #[test]
    fn concurrent_add_tag_then_remove_does_not_resurrect() {
        let mut a = LoroEngine::with_peer_id("device-622-a").expect("peer a");
        let mut b = LoroEngine::with_peer_id("device-622-b").expect("peer b");

        a.apply_create_block(BLOCK_A, "content", "hello", None, 0)
            .expect("create block");
        a.apply_create_block(TAG_X, "tag", "Project", None, 1)
            .expect("create tag X");
        a.apply_create_block(TAG_Y, "tag", "Other", None, 2)
            .expect("create tag Y");
        // Establish the shared per-block tag container BEFORE the race —
        // otherwise the peers race on container creation at the map slot
        // (a different, pre-existing loro pitfall) instead of on element
        // insertion within one shared container.
        a.apply_add_tag(BLOCK_A, TAG_Y).expect("seed tag Y");
        sync(&a, &mut b);

        // Concurrent AddTag(X) on both peers; each local dedupe check
        // passes because neither has seen the other's insert yet.
        a.apply_add_tag(BLOCK_A, TAG_X).expect("a adds X");
        b.apply_add_tag(BLOCK_A, TAG_X).expect("b adds X");

        // Cross-merge the concurrent states.
        let a_bytes = a.export_snapshot().expect("export a");
        let b_bytes = b.export_snapshot().expect("export b");
        a.import(&b_bytes).expect("a imports b");
        b.import(&a_bytes).expect("b imports a");

        for (label, engine) in [("a", &a), ("b", &b)] {
            let tags = engine.read_tags(BLOCK_A).expect("read tags");
            let x_count = tags.iter().filter(|t| *t == TAG_X).count();
            assert_eq!(
                x_count, 1,
                "peer {label}: concurrent AddTag of the same tag must \
                 converge to ONE element, got {tags:?}"
            );
        }

        // Remove the tag on one peer and propagate.
        a.apply_remove_tag(BLOCK_A, TAG_X).expect("a removes X");
        assert!(
            !a.read_tags(BLOCK_A)
                .expect("read a")
                .contains(&TAG_X.to_string()),
            "peer a: removed tag must be gone locally"
        );
        sync(&a, &mut b);
        for (label, engine) in [("a", &a), ("b", &b)] {
            let tags = engine.read_tags(BLOCK_A).expect("read tags");
            assert_eq!(
                tags,
                vec![TAG_Y.to_string()],
                "peer {label}: RemoveTag must not leave a resurrectable \
                 occurrence behind"
            );
        }
    }

    /// Legacy-list race fixed in place: duplicates created by concurrent
    /// pushes into a shared legacy LoroList must (a) dedupe on read and
    /// (b) be removed wholesale by `apply_remove_tag`, on both peers.
    #[test]
    fn legacy_list_concurrent_duplicates_dedupe_and_remove_all() {
        let mut a = LoroEngine::with_peer_id("device-622-c").expect("peer a");
        let mut b = LoroEngine::with_peer_id("device-622-d").expect("peer b");

        a.apply_create_block(BLOCK_A, "content", "hello", None, 0)
            .expect("create block");
        // Seed an (empty) legacy LoroList container in the tag slot —
        // simulates a doc written before tags were name-keyed.
        a.seed_legacy_tag_list(BLOCK_A, &[]).expect("seed legacy");
        sync(&a, &mut b);

        // Concurrent adds land in the SHARED legacy list on both peers;
        // the local contains-check passes on each, so after merge the
        // list holds two TAG_X elements (list CRDTs keep both inserts).
        a.apply_add_tag(BLOCK_A, TAG_X).expect("a adds X");
        b.apply_add_tag(BLOCK_A, TAG_X).expect("b adds X");
        let a_bytes = a.export_snapshot().expect("export a");
        let b_bytes = b.export_snapshot().expect("export b");
        a.import(&b_bytes).expect("a imports b");
        b.import(&a_bytes).expect("b imports a");

        // (a) read-side dedupe: projection input must not carry dupes.
        for (label, engine) in [("a", &a), ("b", &b)] {
            let tags = engine.read_tags(BLOCK_A).expect("read tags");
            assert_eq!(
                tags,
                vec![TAG_X.to_string()],
                "peer {label}: legacy duplicate elements must dedupe on read"
            );
        }

        // (b) remove-all: removal must delete EVERY occurrence so no
        // element survives to resurrect the tag on reprojection.
        a.apply_remove_tag(BLOCK_A, TAG_X).expect("a removes X");
        sync(&a, &mut b);
        for (label, engine) in [("a", &a), ("b", &b)] {
            let tags = engine.read_tags(BLOCK_A).expect("read tags");
            assert!(
                tags.is_empty(),
                "peer {label}: remove must clear all occurrences, got {tags:?}"
            );
        }
    }

    /// A persisted doc whose legacy list ALREADY contains duplicate
    /// elements (written by pre-fix code) must project correctly after
    /// the fix: dedupe on read, remove-all on removal, surviving an
    /// export/import round trip.
    #[test]
    fn legacy_persisted_duplicates_project_and_remove_cleanly() {
        let mut a = LoroEngine::with_peer_id("device-622-e").expect("peer a");
        a.apply_create_block(BLOCK_A, "content", "hello", None, 0)
            .expect("create block");
        a.seed_legacy_tag_list(BLOCK_A, &[TAG_X, TAG_X, TAG_Y])
            .expect("seed legacy duplicates");

        // Round-trip through persistence bytes — the shape a vault
        // snapshot written by pre-fix code would arrive in.
        let mut fresh = LoroEngine::with_peer_id("device-622-f").expect("peer f");
        fresh
            .import(&a.export_snapshot().expect("export"))
            .expect("import legacy doc");

        assert_eq!(
            fresh.read_tags(BLOCK_A).expect("read tags"),
            vec![TAG_X.to_string(), TAG_Y.to_string()],
            "duplicate legacy elements must flatten on read (first \
             occurrence order)"
        );

        fresh.apply_remove_tag(BLOCK_A, TAG_X).expect("remove X");
        assert_eq!(
            fresh.read_tags(BLOCK_A).expect("read tags"),
            vec![TAG_Y.to_string()],
            "remove must take out BOTH legacy occurrences"
        );

        // Adding to a legacy-list block keeps working (slot stays a
        // list; in-place semantics, no structural migration).
        fresh.apply_add_tag(BLOCK_A, TAG_X).expect("re-add X");
        fresh
            .apply_add_tag(BLOCK_A, TAG_X)
            .expect("dup re-add is no-op");
        assert_eq!(
            fresh.read_tags(BLOCK_A).expect("read tags"),
            vec![TAG_Y.to_string(), TAG_X.to_string()],
        );
        // The dedupe is a real no-op on the legacy list, not a read-side
        // illusion: the raw list holds exactly [Y, X].
        let tags_root: super::LoroMap = fresh.doc.get_map(super::BLOCK_TAGS_ROOT);
        match super::tags_slot(&tags_root, BLOCK_A, "test").expect("tags slot") {
            Some(super::TagsSlot::List(list)) => assert_eq!(
                list.len(),
                2,
                "a duplicate re-add must not push a second X onto the legacy list"
            ),
            _ => panic!("fixture must still be a legacy list slot"),
        }
    }

    /// Name-keyed identity: the map key is the
    /// NORMALIZED tag name, so peers whose tag blocks spell the name
    /// with different case/composition still converge to one entry.
    /// Here one engine holds the tag block (key = normalized name) and
    /// both add the same tag_id concurrently — same key, one survivor.
    #[test]
    fn map_key_is_normalized_tag_name() {
        let mut a = LoroEngine::with_peer_id("device-622-g").expect("peer a");
        a.apply_create_block(BLOCK_A, "content", "hello", None, 0)
            .expect("create block");
        // Tag name in NFD with mixed case; key must be the NFC
        // lowercase form.
        a.apply_create_block(TAG_X, "tag", "Re\u{0301}ussi", None, 1)
            .expect("create tag");
        a.apply_add_tag(BLOCK_A, TAG_X).expect("add tag");

        let tags_root: super::LoroMap = a.doc.get_map(super::BLOCK_TAGS_ROOT);
        let slot = tags_root
            .get(BLOCK_A)
            .expect("slot exists")
            .into_container()
            .expect("container")
            .into_map()
            .expect("map-shaped slot (post-#622 write path)");
        let keys: Vec<String> = slot.keys().map(|k| k.to_string()).collect();
        assert_eq!(
            keys,
            vec!["r\u{e9}ussi".to_string()],
            "map key must be the NFC + lowercased tag name"
        );
        assert_eq!(
            a.read_tags(BLOCK_A).expect("read tags"),
            vec![TAG_X.to_string()],
            "read must surface the tag_id value, not the name key"
        );
    }

    /// When the tag block is NOT present in the doc (cross-space tag,
    /// out-of-order replay), the key degrades to the raw tag_id — set
    /// semantics still hold and removal still clears it.
    #[test]
    fn unresolvable_tag_id_degrades_to_id_key() {
        let mut a = LoroEngine::with_peer_id("device-622-h").expect("peer a");
        a.apply_create_block(BLOCK_A, "content", "hello", None, 0)
            .expect("create block");
        // TAG_X block never created in this doc.
        a.apply_add_tag(BLOCK_A, TAG_X)
            .expect("add unresolvable tag");
        a.apply_add_tag(BLOCK_A, TAG_X).expect("idempotent re-add");
        assert_eq!(
            a.read_tags(BLOCK_A).expect("read tags"),
            vec![TAG_X.to_string()]
        );
        a.apply_remove_tag(BLOCK_A, TAG_X).expect("remove");
        assert!(a.read_tags(BLOCK_A).expect("read tags").is_empty());
    }

    /// Rename staleness: add tag → rename the
    /// tag block → add again re-keys the same tag_id under the new
    /// name. Reads must dedupe the doubled value and removal must sweep
    /// BOTH keys — a key-only delete would leave the stale-name entry
    /// to resurrect the tag on reprojection.
    #[test]
    fn rename_then_readd_dedupes_and_remove_sweeps_stale_key() {
        let mut a = LoroEngine::with_peer_id("device-622-i").expect("peer a");
        a.apply_create_block(BLOCK_A, "content", "hello", None, 0)
            .expect("create block");
        a.apply_create_block(TAG_X, "tag", "foo", None, 1)
            .expect("create tag");
        a.apply_add_tag(BLOCK_A, TAG_X).expect("add under 'foo'");

        // Rename the tag block: "foo" -> "bar".
        a.apply_edit_content(TAG_X, 0, 3, "bar")
            .expect("rename tag");
        a.apply_add_tag(BLOCK_A, TAG_X).expect("re-add under 'bar'");

        assert_eq!(
            a.read_tags(BLOCK_A).expect("read tags"),
            vec![TAG_X.to_string()],
            "same tag_id under stale + current name keys must read as one"
        );

        a.apply_remove_tag(BLOCK_A, TAG_X).expect("remove");
        assert!(
            a.read_tags(BLOCK_A).expect("read tags").is_empty(),
            "removal must sweep the stale-name key too — no resurrection"
        );
    }

    /// Two DISTINCT tag blocks carrying the same name coalesce to one
    /// entry (per-key LWW) — name IS the identity. The later add wins.
    #[test]
    fn same_name_distinct_tag_ids_coalesce_by_name() {
        let mut a = LoroEngine::with_peer_id("device-622-j").expect("peer a");
        a.apply_create_block(BLOCK_A, "content", "hello", None, 0)
            .expect("create block");
        a.apply_create_block(TAG_X, "tag", "Project", None, 1)
            .expect("create tag X");
        a.apply_create_block(TAG_Y, "tag", "pROJECT", None, 2)
            .expect("create tag Y (same name, different case)");

        a.apply_add_tag(BLOCK_A, TAG_X).expect("add X");
        a.apply_add_tag(BLOCK_A, TAG_Y)
            .expect("add Y overwrites by name");

        assert_eq!(
            a.read_tags(BLOCK_A).expect("read tags"),
            vec![TAG_Y.to_string()],
            "same normalized name must coalesce to the latest tag_id"
        );
    }

    /// Rename + old-name reuse must NOT overwrite the renamed tag's
    /// block association. Distinct from
    /// `same_name_distinct_tag_ids_coalesce_by_name`: there both tags
    /// genuinely carry the same name *now*, so coalescing is intended.
    /// Here tag1's CURRENT name is "bar" — its entry only sits
    /// under the stale "foo" key because the rename left it there. A new
    /// tag2 named "foo" added to the SAME block would naively insert at
    /// key "foo" and clobber tag1's still-valid association, which the
    /// next reprojection silently deletes from SQL. The add path must be
    /// rename-aware: re-key tag1 to its current name first, so both
    /// associations survive.
    #[test]
    fn rename_then_old_name_reuse_keeps_renamed_tags_association() {
        let mut a = LoroEngine::with_peer_id("device-845-a").expect("peer a");
        a.apply_create_block(BLOCK_A, "content", "hello", None, 0)
            .expect("create block A");
        a.apply_create_block(BLOCK_B, "content", "world", None, 1)
            .expect("create block B");

        // tag1 named "foo" on block A.
        a.apply_create_block(TAG_X, "tag", "foo", None, 2)
            .expect("create tag1 'foo'");
        a.apply_add_tag(BLOCK_A, TAG_X)
            .expect("tag block A with #foo");

        // Rename tag1 'foo' -> 'bar'. block A now logically carries #bar
        // (tag1), but the engine map still holds the stale key 'foo' -> tag1.
        a.apply_edit_content(TAG_X, 0, 3, "bar")
            .expect("rename tag1 foo->bar");

        // A NEW tag2 reusing the old name 'foo' is created and added to a
        // DIFFERENT block. The collision target is block A's stale 'foo'
        // key when tag2 is later added there.
        a.apply_create_block(TAG_Y, "tag", "foo", None, 3)
            .expect("create tag2 'foo' (reuses old name)");
        a.apply_add_tag(BLOCK_B, TAG_Y)
            .expect("tag block B with new #foo");

        // Now add the new #foo (tag2) to block A as well — its name key is
        // 'foo', colliding with tag1's stale 'foo' entry on block A.
        a.apply_add_tag(BLOCK_A, TAG_Y)
            .expect("add new #foo to block A");

        // block A must still resolve to the renamed tag1 (#bar) AND carry
        // the new tag2 (#foo) — tag1's association must NOT be overwritten.
        let mut tags_a = a.read_tags(BLOCK_A).expect("read tags A");
        tags_a.sort();
        let mut want = vec![TAG_X.to_string(), TAG_Y.to_string()];
        want.sort();
        assert_eq!(
            tags_a, want,
            "block A must retain the renamed tag (tag1/#bar) after a new \
             tag reusing the old name (tag2/#foo) is added — got {tags_a:?}"
        );
    }

    /// A chain of renames: A leaves "this-week" for "last-week" and B takes
    /// "this-week" over from "next-week". A new tag named "next-week" added to
    /// the block must not overwrite B, whose entry still sits under its old
    /// "next-week" key: B's target key is held by A, which is moving away.
    #[test]
    fn a_rename_chain_then_old_name_reuse_keeps_every_tag() {
        const TAG_Z: &str = "01HZ0000000000000000000T03";
        let mut a = LoroEngine::with_peer_id("device-chain-a").expect("peer a");
        a.apply_create_block(BLOCK_A, "content", "hello", None, 0)
            .expect("create block");
        a.apply_create_block(TAG_X, "tag", "this-week", None, 1)
            .expect("create A");
        a.apply_create_block(TAG_Y, "tag", "next-week", None, 2)
            .expect("create B");
        a.apply_add_tag(BLOCK_A, TAG_X).expect("add A");
        a.apply_add_tag(BLOCK_A, TAG_Y).expect("add B");

        a.apply_edit_via_diff_splice(TAG_X, "last-week")
            .expect("rename A");
        a.apply_edit_via_diff_splice(TAG_Y, "this-week")
            .expect("rename B");
        a.apply_create_block(TAG_Z, "tag", "next-week", None, 3)
            .expect("create the new next-week");
        a.apply_add_tag(BLOCK_A, TAG_Z).expect("add it");

        let mut tags = a.read_tags(BLOCK_A).expect("read tags");
        tags.sort();
        assert_eq!(
            tags,
            vec![TAG_Z.to_string(), TAG_X.to_string(), TAG_Y.to_string()],
            "the block keeps both renamed tags and gains the new one"
        );
    }

    /// The re-key leaves an entry whose target key is held by a tag that
    /// really has that name now, so the two same-named tags still coalesce on
    /// the later add and nothing is moved onto a rightful holder.
    #[test]
    fn a_rekey_does_not_displace_a_tag_that_holds_its_name() {
        let mut a = LoroEngine::with_peer_id("device-chain-b").expect("peer a");
        a.apply_create_block(BLOCK_A, "content", "hello", None, 0)
            .expect("create block");
        a.apply_create_block(TAG_X, "tag", "foo", None, 1)
            .expect("create X");
        a.apply_create_block(TAG_Y, "tag", "bar", None, 2)
            .expect("create Y");
        a.apply_add_tag(BLOCK_A, TAG_X).expect("add X under foo");
        a.apply_add_tag(BLOCK_A, TAG_Y).expect("add Y under bar");
        // X takes Y's name: its entry is stale under "foo", and its target key
        // "bar" is held by Y, which is named "bar".
        a.apply_edit_via_diff_splice(TAG_X, "bar")
            .expect("rename X");
        a.apply_add_tag(BLOCK_A, TAG_Y)
            .expect("re-add Y: runs the re-key");

        let mut tags = a.read_tags(BLOCK_A).expect("read tags");
        tags.sort();
        assert_eq!(
            tags,
            vec![TAG_X.to_string(), TAG_Y.to_string()],
            "Y keeps its key and X stays under its stale one"
        );
    }

    /// A new tag that takes a trashed tag's name on a block writes the trashed
    /// tag's entry under its id before it takes the name key, where it wrote
    /// over it before (#7627).
    #[test]
    fn a_new_tag_under_a_trashed_tags_name_keeps_the_trashed_tag_on_the_block() {
        let mut a = LoroEngine::with_peer_id("device-7627-a").expect("peer a");
        a.apply_create_block(BLOCK_A, "content", "hello", None, 0)
            .expect("create block");
        a.apply_create_block(TAG_X, "tag", "urgent", None, 1)
            .expect("create the first urgent");
        a.apply_add_tag(BLOCK_A, TAG_X).expect("add it");
        a.apply_delete_block(TAG_X, "1700000000000")
            .expect("trash it");
        a.apply_create_block(TAG_Y, "tag", "urgent", None, 2)
            .expect("create the second urgent");
        a.apply_add_tag(BLOCK_A, TAG_Y).expect("add it");

        assert_eq!(
            a.read_tags(BLOCK_A).expect("read tags"),
            vec![TAG_X.to_string(), TAG_Y.to_string()],
            "the block carries the trashed tag and the new one"
        );
    }

    /// A tag kept under its id stays there after it is restored. Moved back
    /// to its name by a later add, it would sit under a key another device's
    /// removal of the tag that took the name deletes: X carries a restored
    /// `#urgent` under its id and the renamed `#soon` under the stale
    /// "urgent"; A adds a tag to X while B, apart, takes `#soon` off it.
    #[test]
    fn a_restored_tag_kept_under_its_id_is_not_moved_back_to_its_name() {
        const TAG_Z: &str = "01HZ0000000000000000000T03";
        let mut a = LoroEngine::with_peer_id("device-7627-e").expect("peer a");
        let mut b = LoroEngine::with_peer_id("device-7627-f").expect("peer b");
        a.apply_create_block(BLOCK_A, "content", "hello", None, 0)
            .expect("create block");
        a.apply_create_block(TAG_X, "tag", "urgent", None, 1)
            .expect("create the first urgent");
        a.apply_add_tag(BLOCK_A, TAG_X).expect("add it");
        a.apply_delete_block(TAG_X, "1700000000000")
            .expect("trash it");
        a.apply_create_block(TAG_Y, "tag", "urgent", None, 2)
            .expect("create the second urgent");
        a.apply_add_tag(BLOCK_A, TAG_Y).expect("add it");
        a.apply_edit_via_diff_splice(TAG_Y, "soon")
            .expect("rename the second");
        a.apply_restore_block(TAG_X).expect("restore the first");
        sync(&a, &mut b);

        a.apply_create_block(TAG_Z, "tag", "later", None, 3)
            .expect("create another tag");
        a.apply_add_tag(BLOCK_A, TAG_Z).expect("A adds it");
        // B's removal is written after A's add.
        for (id, position) in [(BLOCK_B, 4), ("01HZ0000000000000000000B03", 5)] {
            b.apply_create_block(id, "content", "written meanwhile", None, position)
                .expect("B writes on");
        }
        b.apply_remove_tag(BLOCK_A, TAG_Y).expect("B removes soon");

        let (a_bytes, b_bytes) = (a.export_snapshot().unwrap(), b.export_snapshot().unwrap());
        a.import(&b_bytes).expect("a imports b");
        b.import(&a_bytes).expect("b imports a");

        for engine in [&a, &b] {
            assert!(
                engine
                    .read_tags(BLOCK_A)
                    .expect("read tags")
                    .contains(&TAG_X.to_string()),
                "the restored #urgent stays on the block"
            );
        }
    }

    /// An add that takes no trashed tag's name leaves the trashed tag's
    /// entry where it is. Moving it deletes its name key, and that delete can
    /// beat another device's add of a live tag of the name: B's `#soon` is in
    /// the Trash when B adds `#urgent`, while A, apart, puts its own `#soon`
    /// on the block.
    #[test]
    fn an_add_that_takes_no_trashed_tags_name_leaves_its_entry_alone() {
        const TAG_Z: &str = "01HZ0000000000000000000T03";
        const TAG_W: &str = "01HZ0000000000000000000T04";
        let mut a = LoroEngine::with_peer_id("device-7627-c").expect("peer a");
        let mut b = LoroEngine::with_peer_id("device-7627-d").expect("peer b");
        a.apply_create_block(BLOCK_A, "content", "hello", None, 0)
            .expect("create block");
        a.apply_create_block(TAG_Z, "tag", "other", None, 1)
            .expect("create a tag both know");
        a.apply_add_tag(BLOCK_A, TAG_Z).expect("share the tag map");
        sync(&a, &mut b);

        b.apply_create_block(TAG_Y, "tag", "soon", None, 2)
            .expect("B's soon");
        b.apply_add_tag(BLOCK_A, TAG_Y).expect("B adds it");
        b.apply_delete_block(TAG_Y, "1700000000000")
            .expect("B trashes it");
        // A's add is written after B's add and before B's next one.
        a.apply_create_block(TAG_X, "tag", "soon", None, 2)
            .expect("A's soon");
        a.apply_edit_via_diff_splice(BLOCK_A, "hello again")
            .expect("A writes on");
        a.apply_add_tag(BLOCK_A, TAG_X).expect("A adds it");
        b.apply_create_block(TAG_W, "tag", "urgent", None, 3)
            .expect("B's urgent");
        b.apply_add_tag(BLOCK_A, TAG_W).expect("B adds it");

        let (a_bytes, b_bytes) = (a.export_snapshot().unwrap(), b.export_snapshot().unwrap());
        a.import(&b_bytes).expect("a imports b");
        b.import(&a_bytes).expect("b imports a");

        for engine in [&a, &b] {
            let mut tags = engine.read_tags(BLOCK_A).expect("read tags");
            tags.sort();
            assert_eq!(
                tags,
                vec![TAG_Z.to_string(), TAG_W.to_string(), TAG_X.to_string()],
                "A's live #soon stays on the block"
            );
        }
    }
}
