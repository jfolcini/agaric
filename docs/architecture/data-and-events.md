<!-- markdownlint-disable MD060 -->
# Data Model & Event Sourcing

The system has two halves: a **logical data model** (everything is a block; references are ULID-anchored) and a **physical event-sourcing pipeline** (every change appends to an op log; materialized views derive from it).

## Stack

| Layer | Choice |
| --- | --- |
| Desktop shell | Tauri 2 (Rust + WebView) |
| Frontend | React 19, TypeScript, Vite, TipTap (ProseMirror) |
| Backend | Rust + SQLite (via `sqlx`, async, compile-time validated) |
| CRDT | Loro (one `LoroDoc` for the vault) |
| State | Zustand (per-feature stores; per-page stores via factory + context) |
| Bindings | `tauri-specta` (`agaric_commands!` macro is the single source) |
| Lint / format | OXC (oxlint + oxfmt) — no ESLint / Prettier / Biome |

**Rejected:** Electron (size), CodeMirror (cell model worse for outliner), Diesel (sync-only), ESLint+Prettier and Biome (OXC is one toolchain for both lint and format).
See [`rejected.md`](rejected.md) for the full library-rejection catalogue.

## Everything is a block

One `blocks` table covers every entity.
The `block_type` column discriminates:

| `block_type` | What it represents |
| --- | --- |
| `content` | Paragraph, heading, code block, list item — anything in a page body. |
| `page` | A page (also nestable; pages may contain pages). |
| `tag` | A tag (a first-class entity with its own page). |

Tree shape: `parent_id` + 1-based integer `position` among siblings.
The mergeable hierarchy lives in the Loro engine as a `LoroTree` (convergent moves, cycle-safety), and the SQL `parent_id` / `position` columns are *derived* from it: `parent_id` is the tree parent's `block_id`, and `position` is a dense 1-based rank re-projected from the tree's child order on every affected parent.
**A fractional index in the SQL column was rejected** (precision drift, no stable cross-device comparator) — `position` stays an `i64` dense rank, so pagination cursors and the frontend's position arithmetic are unchanged.
The fractional index exists only inside the engine, where it is the merge truth.
See [crdt-and-recovery.md](crdt-and-recovery.md) § CRDT convergence.

All inter-block references are ULID-keyed:

- `[[ULID]]` — page / block link
- `#[ULID]` — inline tag reference
- `((ULID))` — block reference (transclusion)

Renames never break references because the link is by ULID, resolved to a current title at render time.

## Tags & inheritance

A tag is a `blocks` row with `block_type = 'tag'`.
Hierarchy is read from the names at query time: a `Tag` filter on `projects` also matches the tags named `projects/…` (`TAG_AND_NESTED_IDS_SQL`), and no row links a tag to its parent.
Queries can include inherited descendants (`include_inherited`).

Inheritance is **materialized**, not a recursive CTE — `block_tag_inherited` is maintained incrementally by the materializer.
This collapses cross-page tag-query latency from O(depth) to O(1) lookup.
Tag-to-tag inheritance (chains across tags, written to `block_tag_inherited`) will not ship — it complicates the model without enough payoff.

Inline tag references (`#[ULID]`) are tracked separately in `block_tag_refs`.
They contribute to chip counts but do **not** participate in inheritance — the inline ref is a per-block usage, not a category membership.

## Pages

Pages may nest.
Title sort order is a frontend preference (recent / alphabetical / created); the backend just returns the matching set.
The `blocks.page_id` column denormalises the owning page (set by `create_block_in_tx`; rebuilt by `cache/page_id.rs`) so list queries can join on it directly instead of walking parent chains.

## Soft delete & trash

A block is soft-deleted via `deleted_at`.
The Trash view lists root-only soft-deleted blocks; restore brings the whole subtree back.
Hard purge cascades via foreign-key `ON DELETE CASCADE` across every dependent table (`block_properties`, `block_tags`, `block_links`, `block_tag_refs`, `page_link_cache`, …) — no enumerated DELETE list to maintain.
A purge takes nothing out of the document at once: it writes, under the root map `purged`, what the purging device had seen (`agaric-engine/src/loro/engine/purged.rs`, #7901).
The block and all below it are gone for good while nothing on any of them was written outside what the purging devices had seen; otherwise all of it is in the Trash.
Every device works that out from the document, so they agree in whatever order the changes arrive, and an import purges the rows of what is gone in its own transaction.
A second delete of a block is not a write on it; a restore, a move, a property or a tag is.
The daily job takes the nodes out of the document and drops the mark once every paired device has said it holds the purge and this device holds all that the other one does (`settle_purges`).
That job writes no op, so History and undo do not see it.

Soft-pointer columns (`block_properties.value_ref`) `CASCADE` on hard delete to keep the exactly-one-value-column CHECK valid.

## Property values

Non-built-in properties live in `block_properties`, one row per (block, key), with the value held in exactly one of `value_text` / `value_num` / `value_date` / `value_ref` / `value_bool` / `value_list` (the `exactly_one_value` CHECK enforces precisely one non-NULL arm).
Built-in keys (`todo_state`, `due_date`, …) are denormalised to dedicated `blocks` columns instead and never hit this table.

**A list is one value in the one row (#6741).**
A key its space declares `multiple` (`property_definitions.multiple`) holds a list of items of the definition's type: `value_list` is a non-empty JSON array of strings (text, url, select, date, datetime and ref items) or numbers, in the order written.
No other key takes a list, and a key that holds a list takes nothing else; a boolean and a built-in key never hold one.
The engine keeps the list as one plain value in the slot a single value occupies, so two devices that change one block's list before they sync keep the later change whole.
A ref inside a list has no foreign key: the projection leaves out an item whose target has no `blocks` row, and a purge takes the purged ids out of the lists holding them (`cache::purge_refs_from_lists`), removing a row left empty.
Clearing the last item deletes the property; an empty list is never stored.

**All numeric properties are stored as `REAL` (`value_num`), by design.**
The numeric pipeline is `f64` end-to-end: SQL `value_num REAL` ↔ `PropertyValue::Num(f64)` (`src-tauri/agaric-engine/src/loro/engine/mod.rs`) ↔ `LoroValue::Double` in the CRDT.
There is deliberately **no `value_int` arm**.
The consequence is that an integer-valued property (count, ordinal, priority) round-trips as `3.0` rather than `3`, and an integer above 2⁵³ would lose precision in the IEEE-754 double.

This is an accepted tradeoff, not an oversight:

- It is **unreachable with real payloads** today — every numeric property in use (priority levels, date-as-epoch-ms) is far below 2⁵³, so no value is actually mis-stored.
- Adding a `value_int` arm is **not a DB-only migration**.
  The same `f64` cast exists at the engine layer (`PropertyValue::Num(f64)` persisted as `LoroValue::Double`), so a faithful fix would need a matching `PropertyValue::Int` / `LoroValue::I64` variant threaded through `to_loro`/`from_loro` and the SQL projection in lock-step — otherwise the fidelity loss just moves one layer down.

If a property type is ever introduced that is *semantically* a large exact integer (IDs, byte counts > 2⁵³, monotonic counters), revisit this as a coordinated three-layer change (column arm + `PropertyValue` variant + engine persistence) — not before.

## Concurrent edits

Convergence is CRDT-based: every op is **eventually** applied into the `LoroEngine` (`src-tauri/agaric-engine/src/loro/`), and the engine resolves concurrent writes deterministically — same op inputs produce identical state on every replica.

Both apply paths funnel through **one entry point**, `apply_op_projected` (`src-tauri/agaric-engine/src/apply/kernel.rs`): it re-derives the payload from the appended op record and runs the same engine-apply + SQL projection on both.
The paths differ **only** in the `advance_cursor` flag.
The **cursor-advancing path** (`apply_op` / `BatchApplyOps`, reached by boot replay and remote/sync import) passes `true` — engine-apply and cursor advance share the transaction.
The **live local command path** passes `false` from inside its own `CommandTx`: the engine is applied and the SQL row projected synchronously in the command's transaction, then `commit_and_dispatch` fires background cache rebuilds.
Local writes therefore reach the engine eagerly, and each engine write commits with a `loro_doc_delta` row that boot builds the engine from (#6521).
The local path leaves the cursor to the snapshot pass, so a boot that has to replay the op log re-applies the local ops committed after the last persisted snapshot (see "Apply-cursor semantics" below).
A delete's, a restore's or a purge's cascade over its cohort reaches the engine in the same transaction: the kernel writes it for an op it applies, and the batch delete, restore and purge commands, which do not route through the kernel, write it before they commit (#6521).
An op on a block the engine lacks is written to SQL alone; see [sql-only-convergence.md](sql-only-convergence.md).

## Database

SQLite, WAL mode, FK on, `synchronous=NORMAL`, `busy_timeout=5000`, `wal_autocheckpoint=5000` pages, `journal_size_limit=52428800` (50 MB WAL cap), `cache_size` and `mmap_size` per platform (`CACHE_SIZE_PRAGMA`, `MMAP_SIZE_PRAGMA`: smaller on Android, where the page cache is per-connection heap), `temp_store=MEMORY`.
Set per-connection on both pools by `base_connect_options` (`src-tauri/agaric-store/src/db/mod.rs`); `init_pools` (`src-tauri/src/db/pool.rs`) builds the pools.

**Durability.**
Under `synchronous=NORMAL` a commit is written to the WAL and not synced, so an app crash loses nothing, and a power cut or an OS crash can roll back the commits made since the last checkpoint.
A commit a paired device has received is the one that may not be lost that way: the device would come back behind its own history and reuse those Loro counters and op-log seqs.
So before sync sends this device's ops it calls `db::make_commits_durable` (`src-tauri/agaric-store/src/db/durability.rs`, #6524), which commits one small write on a connection of its own under `synchronous=FULL`.
That commit syncs the WAL file, which holds every commit the database file does not.
The pools stay on `NORMAL`.
Where the barrier sits: [`sync-and-network.md` § Durable before send](sync-and-network.md#durable-before-send).

**Pool architecture:** type-safe `WritePool` (2 connections) + `ReadPool` (4 connections, `PRAGMA query_only = ON`, so a write through it fails).
The newtypes prevent accidentally reading through the write pool or vice versa.
Cache rebuilds use the read pool until the final DELETE+INSERT batch, which acquires a write connection.

**Migrations:** `src-tauri/migrations/*.sql`, versioned SQL, auto-run on boot.
`sqlx::query!` / `query_as!` macros validate every query at compile time; the offline cache is `.sqlx/` (committed; CI fails on stale via `sqlx-prepare-check`).

**Triggers:** append-only enforcement triggers on `op_log` (`op_log_no_update` / `op_log_no_delete`, bypassed for compaction by a sentinel row in `_op_log_mutation_allowed`).
The `block_type` enum is enforced by the `block_type_valid` CHECK constraint on `blocks` (migration `0085_blocks_block_type_check.sql`), not a trigger, because a CHECK survives table rebuilds automatically.
Cache tables are rebuilt by the materializer, not by triggers — kept simple to avoid SQL-side hidden state.

## Op log

Append-only.
Composite primary key `(device_id, seq)` where `seq` is the device-local monotonic counter: `COALESCE(MAX(seq), 0) + 1 WHERE device_id = ?`, floored by the durable per-device high-water mark in `app_settings` so a wiped log never re-mints an address a peer already holds (`next_seq_for_device`, `src-tauri/agaric-store/src/op_log/high_water.rs`).
Per-device counters mean two peers can produce `seq = 5` independently without collision; renumbering would break the hash chain.

**Three truths.**
The op log is **globally-replicated audit truth**, the Loro engine is **state truth**, and SQL is **query truth**.
Own-device ops are dual-written to the log *and* applied to state (below); *foreign*-device ops also land in the log — streamed as `SyncMessage::OpLogBatch` after the Loro deltas, hash-verified, stored with `is_replicated = 1` — but purely as **audit metadata for cross-device History/attribution, never applied to state** (every state path filters `is_replicated = 0`).
State converges only through Loro CRDT sync; the replicated log cannot be a cross-device state-rebuild source, because op replay is order-dependent and non-convergent.

| Layer | Authoritative for | Rebuilt from |
| --- | --- | --- |
| Op log (`op_log`) | History and attribution: every device's records, and this device's own ops in order (the tail after the last engine snapshot is what a replay boot re-applies) | Nothing: append-only, shrunk only by compaction |
| Loro engine (`loro_doc_state` and `loro_doc_delta`) | Merged state: text, block tree, typed scalar or list properties, each space's property definitions | Its saved rows at boot; peers, by Loro sync; the op log replays only this device's own ops |
| SQLite tables | Queries: every projection and cache | The engine (`reproject_blocks_from_engine`), then the materializer for the caches |

**Hash chain.**
Each op carries a `blake3` hash of its own preimage.
The chain is **positional, not Merkle**: the preimage includes `parent_seqs` (the `(device_id, seq)` *positions* of the parent op(s)), not the parent op's hash — so a child's hash does not transitively depend on its ancestors' hashes.
The preimage is a null-byte-separated concat of fields (`\0`-delimited so a payload containing the delimiter would be unrepresentable — fields are guarded against `\0`).
`origin` is intentionally excluded from the preimage so local-only attribution metadata (e.g. `agent:claude`) doesn't perturb cross-device op identity.
See [`op-log-format.md`](op-log-format.md) for the exact preimage byte layout and verification rules.

ULIDs are normalised to uppercase Crockford-Base32 in the preimage (and in every `block_id` slot) — the hash is byte-stable only when the normalisation is.

**Op types** (the engine applies all of these; for attachments it holds the metadata, and the file bytes live on disk):

| Type | What it changes |
| --- | --- |
| `create_block` | Inserts a new block with `parent_id`, `position`, `block_type`, `content`. |
| `edit_block` | Replaces a block's content. |
| `delete_block` | Soft-deletes a block (and descendants — cascade is always-on). |
| `restore_block` | Reverses a soft delete. |
| `purge_block` | Hard delete; non-reversible. Records the block's space (`space_id`), the page it sat on (`page_id`) and the blocks purged with it (`descendants`, in id order), each omitted when there is none: History lists the purge and those blocks' earlier ops by them once the rows are gone. |
| `move_block` | Reparents or repositions. |
| `set_property` | Sets a typed property value. |
| `delete_property` | Removes a property. |
| `add_tag` | Adds a tag association. |
| `remove_tag` | Removes a tag association. |
| `add_page_alias` | Gives a page an alias; refused on the write path when another page holds it. |
| `remove_page_alias` | Takes an alias off a page. |
| `add_attachment` | Records an attachment binding (file blob managed separately). |
| `delete_attachment` | Removes the binding. |
| `set_property_def` | Creates, edits the options of, or deletes a space's property definition. The command writer refuses a built-in or a change of type; the op's apply does not. |
| `rename_property_key` | Moves a space's definition of one key, and every value under it, to another key; a block or definition already holding the new key keeps it. |
| `rename_property_option` | Renames one option of a space's select key in place, keeping the options' order, and every value of the space's blocks equal to it. |
| `rewrite_properties` | Absolute writes of a space's definitions and values, each recording what it replaced, with the reason (`merge`, `change_type`, `remove_unfit`, `convert_unfit` or `move_unfit`). |

`block_links`, `page_link_cache`, `block_tag_refs`, `block_tag_inherited` are caches, **never op types** — they are rebuilt deterministically from the underlying op-induced state.

**Page aliases are ops (#5387).**
`set_page_aliases` keeps its full-list signature: it diffs the list against the page's aliases and appends a `remove_page_alias` per alias that goes, then an `add_page_alias` per alias that comes, in one `CommandTx`, so one Undo reverts the edit and page history lists it; *Edit as Markdown* and import write the same ops.
`page_aliases` is the projection of the engine's alias map, unique across pages under `NOCASE`: an alias another page holds is refused on the write path, and when a merge leaves two pages claiming one alias the lower page id (the older page) holds the row on every device, the other page's engine entry staying unprojected and logged.
When the holder drops the alias or is purged (a page in the Trash keeps it), the next claimant takes the row, once per transaction so a re-cased alias stays put (`project_unheld_page_alias_claims`, #6229).
Rows written before #5387 are backfilled at boot as `add_page_alias` ops under the housekeeping origin (`repair::page_aliases`).

**Name ties are repaired by their creator (#6278).**
A page title and a tag name are unique per space under `name_key` on every write path, but two devices that each wrote one name while apart, a journal day or a bibliography import (which compare exact titles) can still leave a tie, which every read resolves to the lowest id.
`repair::name_collisions` clears it at boot, after the op-emitting repairs, and after each sync session that changed something, where `SpacePlacementSink` runs `repair::repair_after_sync`: the journal merge, then this pass.
Only the device that created the tie's later member acts: the one whose engine minted that block's tree node (`LoroEngineRegistry::created_here`, the node's `TreeID.peer` against the peer this device's engines write under), since a rename is a text splice and two devices each appending `(2)` would merge to `Foo (2) (2)`.
That device renames a later page to the first `Title (n)` no page of the space holds as a title or an alias, with one `edit_block` per page in one transaction per space, and never renames a journal-titled page, which the journal merge owns.
It merges a later tag into the keeper: `add_tag` and `remove_tag` for each live holder, an `edit_block` rewriting `#[LATER]` to `#[KEEPER]` for each live block naming it, a chunk of holders or referrers per transaction behind an id cursor, then a `delete_block` once nothing live holds or names it.
A tie whose later tag a block of another space holds or names is left whole, since a tag may not cross spaces.
Every op is housekeeping, each transaction re-reads the tie first, so a second run writes nothing, and a tie whose creator no longer syncs stays.
After a sync, the renames are the device's notice, `pages:renamed`.

**Property definitions are ops (#5841).**
`create_property_def`, `update_property_def_options`, `set_property_def_description` and `delete_property_def` each append one `set_property_def` carrying the space, the key, the definition it leaves (`def`, absent for a delete) and the one it replaced (`prior`), with the space as its `op_log.block_id`; writing the definition the space already holds appends nothing.
`property_definitions` is the projection of the document's `property_definitions` root.
A definition that moves a key's string values to another `block_properties` column (`date` over text, its delete, an undo of either) re-types the space's values under the key from the engine, on the device that wrote it and on every device that imports it.
A new space's defaults are ops too, and rows written before #5841 are backfilled at boot as `set_property_def` ops under the housekeeping origin (`repair::property_definitions`).

**A date under a key with no definition, and a ref under a key not declared a ref, is text.**
The engine holds a date and a ref as a string, and a reprojection puts a string in the column its key's declared type names, so `project_set_property_to_sql` writes an op's `value_date` to `value_text` when neither a built-in nor the block's space declares the key, and its `value_ref` to `value_text`, as the id, unless one of them declares the key a `ref`: every device then holds the same row.
The op keeps its slot.
A ref held as text needs no row for its target, so it outlives a purge of it; `validate_property_value` holds it to a select's options as it holds any text, so an id that is no option is refused.
Rows written before are moved at boot, in SQL alone (`repair::as_text`), and the agenda is rebuilt when a date moved.
`create_property_def` takes a `date` over a key whose every text is a day, and a `ref` over one whose every text is the id of a block of the space (`conflicting_existing_values`): the definition's apply moves them to their column as above, and undoing it makes them text again.

**Renaming and merging keys (#5841).**
`rename_property_key` appends one `rename_property_key`, filed under the space like a definition op, and refuses a built-in or app-internal key on either side (`INTERNAL_PROPERTY_KEYS`), an undeclared old key, and a new key the space declares or holds on any block, the Trash's included.
Its apply moves a value, and the definition, only where the new key is absent, so a boot replay that meets a later write under the old key leaves it there.
`merge_property_key` merges one declared key into another of the same type as one `rewrite_properties`: each value of the merged key is removed and, on a block without the target, written under it; a block holding both keeps the target, and its removed value is recorded for undo.
The merged key's definition goes and a select's options are unioned.
The writes are read from the document, so a value SQL cannot show (a ref whose block is gone) moves with the rest; whether a value moves is decided by the target values SQL shows, the ones the preview counts, and a target value only the doc holds is overwritten and recorded, so an undo puts it back.
`preview_property_merge` counts what the merge moves and drops, the Trash's blocks included; the merge recounts in its transaction and refuses a stale acknowledgement with `UnacknowledgedPropertyLoss`.
Neither op needs projection code of its own on a receiver: the definitions pass moves the definitions, and Pass A rewrites each changed block's properties.
A saved query naming the old key is not rewritten.
Either command then appends a `set_property` for the `tag_properties`, `tag_defaults` and `tag_referenced_by` of each of the space's tags, the Trash's included, that lists the old key (#7857, `move_tag_key`), so its op refs undo the key and the tags together; reverting the key's own op from History leaves the tags.
A tag that lists both keys keeps what it has under the new one.

**Renaming a select option (#5841).**
`rename_property_option` appends one `rename_property_option`, filed under the space, and refuses, in this order: a built-in key (`BuiltinPropertyLocked`), an app-internal one, a blank new name, a rename onto itself, an undeclared key, a key that is not a select, options that are not a JSON array of strings, an old name that is not an option, a new name that is already one, and a new name any block of the space holds, the Trash's included.
Taking a listed or held name would fold two options into one, which renaming back could not split.
Its apply renames the values equal to the old name, the Trash's included, and swaps the old name for the new in the options when they list the old and not the new, so a second apply changes nothing.
A select's value always projects to `value_text`, so the SQL projection is one `UPDATE` matching the engine's rule.
It needs no preview: a rename loses no value.

**Changing a key's type (#5841).**
`change_property_type` takes a declared user key to another type as one `rewrite_properties` with the reason `change_type`, filed under the space: the definition write, then a value write for each value of the space's blocks, the Trash's included, whose engine form the new type changes, each recording the value it replaces.
A value the type does not take is not written: it stays as it is, a string in `value_text` (#6206).
A value that keeps its form but moves column (a date held as text, a ref under a text key) is not written either: the apply re-types the key's values from the engine whenever the definition moves them to another column, as a `set_property_def`'s does.
The conversion is `loro::coerce::coerce`: a number is the trimmed text parsed as a finite `f64`; a boolean is exactly `true` or `false`, and numbers and booleans never turn into each other; a date is a calendar-valid `YYYY-MM-DD`; a ref needs only a ULID's shape, so a dangling id converts and the foreign-key guard hides it; anything converts to text, a ref as its raw id.
A select takes only the values among the options the change gives it.
The change refuses a built-in key (`BuiltinPropertyLocked`), an app-internal one, a malformed target, an undeclared key and the type the key has.
`preview_property_type_change` counts what it converts and what does not fit (`unfit`) from the `block_properties` rows, and `list_property_type_change_values` pages each kind by block id; the change recounts in its transaction and refuses a stale acknowledgement with `UnacknowledgedPropertyLoss`.
A value only the document holds (a ref whose block is gone) is not in the op: it stays in the doc and projects under the new type.

**Values that don't fit (#6206).**
A value doesn't fit its key when its `block_properties` row is not in the column the key's type takes (the rule of `declared_type_admits_shape`: a text takes `value_text` or `value_ref`, a select the same, a url `value_text`, a datetime `value_date` holding a canonical instant, every other type its own column), or when it is a select's text outside the options.
The built-ins count, except `space` and `is_space`; an undeclared key has none.
One query (`commands/property_unfit.rs`) finds them, driven by the definitions over `idx_block_props_key`.
`count_property_usage` adds `unfit` and `unfit_in_trash` to each key's row, and `list_unfit_property_values` pages one key's by block id, with each block's page, whether it is trashed, the value as text and the column it is in.
`remove_unfit_property_values` removes them all, the Trash's included, as one `rewrite_properties` with the reason `remove_unfit` and no definition write, each value recording the one it removed, so one undo restores them, still not fitting; it recounts in its transaction and refuses a stale acknowledgement with `UnacknowledgedPropertyLoss`, and appends nothing when there is nothing to remove.
`add_unfit_values_to_options` adds a user select's texts that don't fit, the Trash's included, to its options, sorted after the ones it has, as one `set_property_def` computed in its transaction; it loses nothing, so it takes no acknowledgement, and it refuses a built-in (`BuiltinPropertyLocked`), an undeclared key and a key that is not a select.

**Converting values that don't fit (#6206).**
`list_distinct_unfit_property_values` groups a key's values that don't fit by the text the list shows, so the text `42` and the number 42 are one value, with how many live and trashed blocks hold each, paged by that text in byte order.
`convert_unfit_property_values` takes a replacement for each value the user maps, reads it under the key's type as the projection reads a value (`coerce`) and admits it by the check every typed write passes (`check_property_value`: a calendar-valid date, no blank text, a select's options), and refuses one that doesn't fit.
Each block holding a mapped value, the Trash's included, gets one value write recording the value it replaced, all in one `rewrite_properties` with the reason `convert_unfit` and no definition write; a value left out stays.
The acknowledgement is each mapped value's counts, so a value left alone may change in the meantime; a mapped value whose counts changed is refused with `UnacknowledgedPropertyLoss`.
It refuses an empty mapping, a value mapped twice, a `ref` key and an undeclared key, and appends nothing when no block holds a mapped value.
A convert writes one key per block, so it is never a move: an undo of an older write keeps its key.
The walk that follows a key through renames and merges (`reverse::property_ops::forward_in_space`) reads only a rewrite's value writes, so a peer's reason this build does not know cannot fail an undo.

**Moving values that don't fit (#6206).**
`move_unfit_property_values` moves a key's values that don't fit it, the Trash's included, to another key of the space on the same blocks, as one `rewrite_properties` with the reason `move_unfit` and no definition write: per block, in block order, the value removed under its key, recording it, then written under the other key with no prior.
A value moves only where it fits the other key as a convert's replacement must (`coerce`, then `check_property_value`), so a number becomes its text under a text key; one that doesn't fit stays, and so does any value on a block that already holds the other key, whether or not it would fit.
The target cannot be the key itself, a built-in (`BuiltinPropertyLocked`), the app's own, a `ref` or undeclared; the key moved from may be a built-in.
`preview_unfit_property_move` answers `moved`, `occupied` and `unfit_there`, Trash included, and refuses as the move does; the move counts again in its transaction, refuses a stale acknowledgement with `UnacknowledgedPropertyLoss`, and appends nothing when nothing moves.
Its remove-then-write pairs are the shape the undo walk follows as a move, so an undo of an older write to a moved value lands under the other key.

**Lists in a type change, the don't-fit rules and the text surfaces (#6741).**
`change_property_type`, its preview and its list take `multiple` (`None` keeps the flag) and a `ListSeparator` (`comma` or `semicolon`; `None` neither splits nor joins); a change is refused as the type the key has only when neither the type nor the flag changes, and a boolean never holds a list.
One rule converts each held value (`ConversionRule::convert`): to a list, a text splits at the separator, each part trimmed and blanks dropped, and any other value is one item; every item must convert under the item type, a select's within its options, and a list of no item does not fit.
From a list, one item converts as that item would; a longer list converts only under a text or a URL with a separator, its items joined by `", "` or `"; "`.
A list to a list converts every item or does not fit.
The previews and the don't-fit list show a list as its line of text (`import::write_property_list`), so a list of one `a, b` item reads apart from a list of `a` and `b`.
Under a key that holds a list a value fits when it is a list the write check takes (`check_property_fields`), so a single value doesn't; a convert reads its replacement as a list (`import::property_list_items`), a list moves only to a key that holds one and whose items it fits, and `add_unfit_values_to_options` adds a multi-select's missing items.
In Edit as Markdown, Duplicate and an import's `key::` lines, a key that holds a list reads and writes the value as one line of text (`property_list_items` / `write_property_list`: comma-separated, an item holding a comma or a quote written as a JSON string), each item read as a single value of the item type is, a ref item by its id, `[[Title]]` or title; an item the definition refuses refuses the line.
`set_property` and the MCP `set_property` tool resolve a ref list's items the same way (`read_typed_ref_list`), and a `create_blocks_batch` spec's typed property takes a list.

**Date and time (#6758).**
A `datetime` value is an instant, `YYYY-MM-DDTHH:MMZ` in `value_date` (a `PropertyValue::Str` in the engine, as a date is); its fixed width makes lexical order chronological.
`set_property` takes only that form.
Every surface that reads a person's text (Markdown import, Edit as Markdown, the MCP tools, a type change, a convert) reads it with `agaric_core::date_validation::read_datetime` in the device's zone (`chrono::Local`), and every Markdown writer writes it with `write_datetime`, local time with its offset; both take the zone as a parameter.
A type change converts through `coerce_in`, which knows the source type: datetime to date is the local day, datetime to text or url the local form, and a date to datetime does not fit.
A date and a datetime share `value_date`, so `retype_moves_str_values` still re-projects between them.
Search, the query engine and the Pages view read a datetime key's operand before compiling (`filters::datetime_operand`): a full datetime becomes its instant.
A day operand is a `LocalDay` (the day and the device's local day as UTC bounds) on every filter surface, those three and the backlink filters, `filtered_blocks_query` and `query_by_property` alike, and `LocalDay::test` reads it per row by the stored value's form: a seventeen-character instant against the bounds (`=` within, `!=` not within, `>` at or after the end, `>=` at or after the start, `<` before the start, `<=` before the end), any other value against the day as written.
So an all-spaces search where one space declares a key `date` and another `datetime` matches each row as its own kind.
`DESIRED_AGENDA_SQL` takes only ten-character `value_date`s, so a datetime is no agenda date.

**Properties for tagged blocks (#6755).**
A tag block's `tag_properties` list names property keys, and its `tag_table` holds, as JSON, how the tag's page shows them as a table (`src/components/pages/use-tag-table.ts`).
`list_suggested_properties(block_id)` answers, in one query, each key the block does not hold that a tag on it lists: a tag attached to it or written inline in it (`block_tags` ∪ `block_tag_refs`), or a live tag of the same space whose name it nests under (`TAG_AND_NESTED_IDS_SQL`), the first tag by name winning a key two list.
The frontend shows them as empty rows; nothing is stored for a suggestion.
`set_property_on_tagged_blocks` selects the blocks itself in one `BEGIN IMMEDIATE` transaction, the set the tag page lists (attached or inline, pages and content blocks, live, the tag's space, no template page or saved view), optionally with the blocks of nested tags; it validates the value against the key's definition in the tag's space, refuses built-in and internal keys, recounts against the preview's `TaggedWriteCounts` (`UnacknowledgedPropertyLoss`), refuses more blocks than one undo reverts (`MAX_REVERT_OPS`), and appends one ordinary `SetProperty` per block that changes, so the returned op refs revert in one `undo_ops`.
No event names the blocks: the change feed refreshes the views.

**Defaults of a tag (#7857).**
A tag block's `tag_defaults` is a JSON object: under each user key, the text a property line would write (`validate_tag_defaults`); `today` under a date key is the device's day at the write.
A command that can tag a block commits through `commit_with_tag_defaults` (`src-tauri/src/commands/tag_defaults.rs`): from the ops of its transaction and the texts it replaced it works out the tags each block gained, and appends one ordinary `SetProperty` per key such a tag, or one it nests under, both lists in `tag_properties` and gives a default for, where the block holds no value.
The op is in the command's own transaction and op refs, so one `undo_ops` reverts the tag and the value, and two devices that tag one block apart merge two writes of one key as any others: the later one stands, be it the default or a value typed on the other device.
A tag in the text a split or a merge moves is not gained (`note_text_moved`).
Import, sync, undo, a restore from the Trash, duplicate, repair and boot's draft recovery write none.
The command's answer does not name the values, so the change feed's event lists the blocks in `defaults_given` and the frontend reads their properties again.

**The tag a reference takes its pages from (#7857).**
A tag block's `tag_referenced_by` lists the page-reference keys that take its pages.
`list_reference_classes(space_id, key)` answers the live tags that list `key`, by name, each with the live pages that carry it or a tag nested under it; the picker (`RefPageList`) offers those first and tags a page it creates with the first tag, and nothing refuses another page.

**A tag's page (#6755).**
Tag `x` of a space is paired with the page titled `Tag/x` of that space, by the title alone under `name_key` (`tag_norm::tag_page_title`, `tag_of_page_title`): no property, no column.
`create_tag_page(tag_id)` answers the page under that title, creating it (a `CreateBlock` and its `space` stamp) when there is none; the frontend finds the pairing with `resolve_page_title` and `list_all_tags_in_space`.
A create of a new page under `Tag/` is refused with `ReservedTagPageTitle` in `create_page_in_space_inner_with_id` (the `create_block` and `create_page_in_space` IPCs, the MCP `create_page` tool, a new file in the Markdown mirror's folder) and in a meeting's page; an existing title resolves as any other, and the Markdown import and the bibliography import are not refused.
`edit_block_in_tx` runs `tag_path_rename` before it writes: an ordinary page is refused a title under `Tag/`, and a live tag's page a title off the path, respelling excepted.
A tag and its page are renamed together: renaming the tag moves its page to `Tag/<new>`, and renaming the page within the path renames the tag, as a second `EditBlock` in the same transaction written after the first block's own name rules, so `edit_block`'s op refs revert both in one `undo_ops`; a clash of the second one's name is refused with `TagPageTitleTaken`.
Every revert (`revert_ops_in_tx`: the History view, a page's positional undo, `undo_ops`, point-in-time restore) takes the other half along (`with_tag_path_partners`): the pair is two adjacent `edit_block`s on one device, one of a tag and one of the page titled with its path before and after, read from the op log, so nothing links them but the log.
A restore, a move between spaces, an incoming op and the name-tie repair (`edit_block_off_tag_path_in_tx`) run none of the rename rules, so two devices that each started a tag's page end with `Tag/x` and `Tag/x (2)`.

**Lists in files and under undeclared keys (#6741).**
An undeclared key takes a list of text or number items, as it takes any value shape, but a key the app keeps for itself (`is_internal_property_key`) does not (`validate_list_value`), except `tag_properties` (#6755) and `tag_referenced_by` (#7857), which take only a list of property keys that are neither built in nor internal.
Front matter writes a list, and a text under a key that holds one, as a YAML flow sequence (`render_frontmatter`, `yaml_flow_sequence`), in an export, the mirror's file and the buffer alike.
A front matter YAML list reads as a list (`frontmatter_values` gives its items' `write_property_list` text, so an item holding a comma stays one): `PropertyLines::note_list` marks that `(key, text)` pair, and `PropertyLines::read` writes it as a list of text under an undeclared key, as a list under a key that holds one, and joined by `", "` under a key of one value or a key the app keeps.
A block's `key::` line carries nothing that says it is a list, so under an undeclared key it stays text; Duplicate and the journal and meeting template copies, which re-read the blocks' own rendering, mark each list the copied blocks hold the same way (`held_lists`), so a copy keeps it.
A bibliography import declares `authors` a list of text and writes one item per author, unless the space's own definition holds one value or the key stays undeclared, where it is one text joined by `"; "`.

**Draft lifecycle.**
`block_drafts` is the only mutable scratch table — it stores the in-flight content of focused blocks so a crash mid-edit doesn't lose work, and the edits of a block the engine lacks until a sync brings it ([The replay boot](#apply-cursor-semantics)).
`INSERT OR REPLACE` semantics; entries are reconciled at boot (see Recovery).
A block whose save failed owns its row from that save to the one that lands (`src/lib/unsaved-edits.ts`): every other delete of a draft goes through its `dropDraft`, which leaves that row.

## Materializer

Synchronous primary-state materialization, not pure CQRS.
Every op is dual-written: into `op_log` AND into the affected core tables (`blocks`, `block_properties`, `block_tags`, …) in **one** transaction.
Background cache rebuilds queue up after the core write commits.

```text
apply_op_projected(op, advance_cursor):
  BEGIN IMMEDIATE
    INSERT INTO op_log (...) VALUES (...)        -- the audit record
    apply op to core tables (blocks, ...)        -- primary state
    apply op to LoroEngine                       -- engine, same tx
    reproject engine-owned ordering (dense-rank)  -- when the op moved things
    if advance_cursor:                            -- REMOTE / boot replay only
      advance materializer_apply_cursor           -- atomic with above
  COMMIT
  post-commit: enqueue cache rebuild tasks (background)
```

Apply-and-advance share one transaction → crash never advances the cursor past the last applied seq, and a crash never leaves the engine ahead of (or behind) the SQL tables — they commit or roll back together.

### Queue architecture

- **Foreground queue**: small bounded channel (`FOREGROUND_CAPACITY`, 256).
  Used for synchronous-feeling user ops.
- **Background queue**: larger bounded channel (`BACKGROUND_CAPACITY`, 1024).
  Used for cache-rebuild fan-out, FTS reindex, agenda projection rebuild, attachment GC.
  A commit of several ops sends all their tasks in one slot (`MaterializeTask::CommitFanOut`, `Materializer::dispatch_commit`), which the consumer unpacks into its drain: sent one by one, a batch command at its cap offers the channel several times its capacity before the consumer runs, and the surplus is shed.
  So `background_queue_depth` and `bg_high_water` count a commit of several ops as one.
- **Dedup**: identical tasks within a flush window collapse via per-task-discriminant hash sets.
- **Panic isolation**: each attempt runs in its own spawned task, so under `panic = "unwind"` (debug/test) a panic in one task does not poison the queue and the next task drains; a panic counts on `fg_errors` / `bg_errors`.
  **This does not hold for the shipped binary**: `[profile.release]` sets `panic = "abort"` (argued in the workspace-root `Cargo.toml`), so a handler panic is a process abort, not an isolated task failure — no in-process test can observe it, because Cargo ignores a profile's `panic` key for test targets.
  The spawn-per-attempt machinery stays anyway, because it carries the cancellation contract independently of any panic behaviour.

### Retry semantics

Two-tier retry:

- **In-memory**: foreground retries once at ~100 ms; background retries up to twice at 150 ms → 300 ms, and runs that schedule again while it ends on a busy writer (`AppError::is_write_contention`): a task queued behind a command has not failed.
- **Persistent**: foreground apply path **persists exhausted ops** into `materializer_retry_queue` and warns; background global rebuilds (`RebuildTagsCache`, `RebuildPagesCache`, …) also persist using the `'__GLOBAL__'` sentinel for `block_id`.
  A sweeper retries the rows on the backoff in § Per-cache staleness contract.

`Barrier` tasks never retry.
Tasks with no `RetryKind` (full FTS rebuild, FTS optimize, attachment GC) are only counted on failure.

### Materialized caches

Rebuilt by the materializer; never read-through:

| Cache | What it stores | Triggered by | Serves stale during retry window? |
| --- | --- | --- | --- |
| `block_links` | `[[ULID]]` (page-link) and `((ULID))` (block-ref) tokens parsed out of block content; `kind` (`page_link` / `block_ref`) records which form (0119). `#[ULID]` inline tag refs are NOT here — they go to `block_tag_refs`. | `edit_block`, `create_block` (content scan) | Yes — `ReindexBlockLinks` is a persisted per-block task |
| `page_link_cache` | Page-level rollup `(source_page, target_page, edge_count)`, plus the liveness flags and the `space_id` both pages share (NULL across spaces) that the graph read filters on | derived from `block_links`; a `space` op rebuilds it | Yes — `RebuildPageLinkCache` is a persisted global task |
| `block_tag_refs` | Inline `#[ULID]` references | content scan, separate from explicit tag membership | Yes — `ReindexBlockTagRefs` is a persisted per-block task |
| `block_tag_inherited` | Materialized ancestor-tag inheritance | `add_tag` / `remove_tag` + tree moves | Yes — `RebuildTagInheritanceCache` is a persisted global task |
| `tags_cache` | Per-tag aggregate (usage, descendant count) | tag-touching ops | Yes — `RebuildTagsCache` is a persisted global task |
| `pages_cache` | Per-page aggregate. `title_sort_key` is the title NFKD-decomposed, combining marks stripped and lowercased, the key the Alphabetical sort orders by (`agaric_core::title_sort`). `last_edited_ms` is the newest op on the page or any block on it, raised in that op's own transaction, and again where a sync puts a block on another page, and never lowered, the key the Last-edited sort orders by. `space_id` is the page's `blocks.space_id`, which every Pages sort index leads with. | page-touching ops; a `space` op moves `space_id` in its own transaction | Yes — `RebuildPagesCache` is a persisted global task |
| `agenda_cache` | Per-date task index | due / scheduled / completed property writes | Yes — `RebuildAgendaCache` is a persisted global task |
| `projected_agenda_cache` | Occurrences of repeating tasks, 90 days back through the horizon | repeat / date / todo-state property writes (one block's rows); `template` and `journal-template`, lifecycle ops, cross-page moves and inbound sync (full) | Yes — `UpdateProjectedAgendaBlock` is a persisted per-block task, `RebuildProjectedAgendaCache` a persisted global one |
| `fts_blocks` (FTS5 virtual table) | Tokenised block content for search | edit_block, materializer post-commit | Yes for incremental per-block reindex (`UpdateFtsBlock` is persisted); **no** for a full reindex — `RebuildFtsIndex` has no retry row. Its clear replaces the strip's version record with a rebuild mark in the same transaction, and only its last step writes the version back, so a rebuild that fails or is cut short after the clear is rerun by the next boot |

**Rebuild order.**
Some rebuilds read what others write (`RebuildAgendaCache` reads the `blocks.page_id` that `RebuildPageIds` fills; `RebuildTagsCache` counts the `block_tag_refs` rows `RebuildBlockTagRefsCache` writes).
Each rebuild is its own transaction and the materializer is eventually consistent, so a rebuild that reads stale input only delays convergence by one drain; the dependency-correct order is `cache::rebuild_all_caches` (test-only).
Two pairs cannot lean on that, because nothing owes a later drain: page ids before the agenda, and tag refs before tags. The rebuild sets in `src-tauri/agaric-engine/src/materializer/dispatch.rs` enqueue `RebuildPageIds` first and `RebuildBlockTagRefsCache` before `RebuildTagsCache`, and `dedup_tasks` keeps enqueue order.

**Versioned derivations (#6488).**
A cache stores the output of a rule: the FTS strip, the link and tag-ref token regexes, the agenda projection, the Pages title sort key, the page-link roll-up, tag inheritance.
Changing the rule leaves every row already written holding the old output, which the integrity check then reports.
So each rule has a version (`Derivation` in `src-tauri/agaric-store/src/derivations.rs`); a completed vault-wide rebuild records it in `app_settings`, and boot rebuilds every cache whose recorded version is not the code's (`rebuild_stale_derivations` in `src-tauri/src/cache_gating.rs`).
A missing record counts as another version, so a writer that leaves a cache owing its vault-wide rebuild removes the record in the same transaction (`derivations::forget`): an inbound sync too large to seed a retry row per block.
The full FTS rebuild commits in steps, so before it reads anything it clears the index and replaces the record with a mark (`derivations::start_rebuild`), and at the end it writes the version only over that mark (`derivations::finish_rebuild`): cut short, or overtaken by an import that forgot the record after the rebuild read its blocks, it leaves the index recorded as stale.
A test hashes each rule's output over the shared conformance vectors and fails when the output changes and the version does not.

### Per-cache staleness contract (#2471)

The staleness **bound** for every cache above is engineered, not incidental: a task that fails all in-memory retries (or is dropped by a saturated background queue) is persisted to `materializer_retry_queue` and picked up by a sweeper on an escalating backoff.
A task that ran and failed climbs 1 min → 5 min → 30 min → **1 hour cap**; a task a saturated background queue dropped never ran, so it climbs 1 → 2 → 3 → **5 min cap** and each sweeper tick drains the backlog until a pass sheds (#4208; `backoff_delay_for` and `sweep_until_no_progress`, `src-tauri/agaric-engine/src/materializer/retry_queue.rs`).
So after a drop-then-persist event, a rebuild for any of the caches marked "Yes" above becomes **due again within five minutes of each shed**, and within an hour while the rebuild itself keeps failing.
`Materializer::settle_background` does not wait for the sweeper: after its flush it enqueues every shed task that left a retry row and flushes again, so the integrity check and the change feed read a settled vault.
`flush_background` stays a barrier, because quit, boot, the snapshot pass and the end of a pull call it and must not wait on a backlog.
Due is not the same as re-offered.
A tick drains due rows until a pass sheds, so while the consumer stays saturated a row deep in the `next_attempt_at` order waits its turn at one `SWEEP_BATCH_LIMIT` batch per tick.
Either way the row stays until a later unrelated mutation re-dispatches the same rebuild or the sweeper's own retry succeeds, and the sheds it collected meanwhile do not spend its give-up budget: the lease that finally dispatches it restarts `attempts` at 1.
Two counters on `StatusInfo` track this: `bg_dropped` (total drop-then-persist events) and `bg_dropped_global` (the subset attributable to a global rebuild rather than a per-block reindex), both defined in `src-tauri/agaric-engine/src/materializer/metrics.rs` and surfaced by `get_status`.

**Read-surface classification.**
Every user-facing read either resolves against a **primary** table (`blocks` / `block_properties` / `block_tags`) — always current, the write is in the same transaction — or against one of the **cache** tables above, which inherits the bound above.
The rule is mechanical: trace the read's `FROM` clause.
A read that touches a cache table is bounded-stale; a read that only touches primary tables is never affected by retry-queue staleness.
A lagging search result for a block whose primary content is already up to date is therefore possible and expected — the block opens fine, search just hasn't caught up.

| Read surface | Reads from | Kind | Bounded-stale? |
| --- | --- | --- | --- |
| Open / load a page, render blocks | `blocks`, `block_properties` (`src-tauri/src/commands/pages/listing.rs`) | primary | **No** — always current |
| Read one block's content | `blocks`, `block_properties` (`src-tauri/src/commands/blocks/crud.rs`) | primary | **No** — always current |
| Explicit tag membership on a block | `block_tags` (`src-tauri/src/commands/tags.rs`) | primary | **No** — written in-txn with the tag op |
| Full-text search / FTS | `fts_blocks` (`src-tauri/agaric-store/src/fts/search/fetch.rs`) | cache | **Yes** — `UpdateFtsBlock` is a persisted per-block task |
| Agenda (day / upcoming) | `agenda_cache` (`src-tauri/src/commands/agenda.rs`) | cache | **Yes** — `RebuildAgendaCache` |
| Repeating-task projections | `projected_agenda_cache` (`src-tauri/src/commands/agenda.rs`) | cache | **Yes** — `UpdateProjectedAgendaBlock` / `RebuildProjectedAgendaCache` |
| Tag-inheritance queries (`include_inherited`) | `block_tag_inherited` (`src-tauri/src/commands/pages/links.rs`) | cache | **Yes** — `RebuildTagInheritanceCache` |
| Backlinks / inbound page links | `page_link_cache` (`src-tauri/src/commands/pages/links.rs`) | cache | **Yes** — `RebuildPageLinkCache` |
| Pages-view per-page aggregate counts | `pages_cache` (`src-tauri/src/commands/pages/metadata.rs`) | cache | **Yes** — `RebuildPagesCache` |
| Per-tag aggregate counts (usage, descendants) | `tags_cache` (`src-tauri/src/commands/tags.rs`) | cache | **Yes** — `RebuildTagsCache` |

The boundary to remember: **the content of a note is never stale; the indexes that help you find or count it can be.**
Opening a page you just edited always shows the edit; searching for it, seeing it in the agenda, or seeing an updated backlink/count becomes due again within 5 min of each shed, or within 1 h while the rebuild keeps erroring; how soon a due row is re-offered depends on the drain keeping up.

**Surfacing the bounded-staleness state.**
`StatusPanel.tsx` (`src/components/agenda/StatusPanel.tsx`, Settings › App health) reads `StatusInfo.bg_dropped` alongside `retry_queue_pending` and, when **both** are non-zero (a drop happened *and* rows are still waiting in the retry queue), renders a notice that search, agenda and counts may be briefly stale, so a search missing a recent edit is distinguishable from the note not existing.
It gates on `retry_queue_pending > 0` rather than `bg_dropped > 0` alone because `bg_dropped` is a monotonic since-boot counter (a past drop that has since flushed should not keep the notice lit), whereas `retry_queue_pending` reflects the live queue.

### Durable retry: correctness vs. staleness (#2509)

Why `materializer_retry_queue` keeps its persistent tier although primary-state apply is synchronous and in-transaction on every path, instead of "mark dirty, rebuild on next boot/idle tick".
The queue carries **two structurally different payload classes**, and only one of them is the "derived cache" story above:

1. **Per-block / global cache-rebuild tasks** — every `RetryKind` except the one below (canonical list: `RetryKind` in `src-tauri/agaric-engine/src/materializer/retry_queue.rs`).
   Per-entity kinds persist under a real `block_id` / `tag_id`; global rebuilds persist under the `'__GLOBAL__'` sentinel, because SQLite STRICT mode forbids NULL in a PK column.
   These are exactly the caches in the table above: idempotent to rebuild from primary state, and their staleness is bounded by the backoff caps (5 min per shed, 1 h per failure).
2. **`ApplyOp` / `BatchApplyOps`** — a failed **primary-state application**, keyed by `(device_id, seq)` rather than a cache identity and persisted under the `'__APPLY_OP__'` sentinel.
   This class is a correctness backstop, not a cache-staleness concern:
   - `ApplyOp` tasks reach the foreground queue on **every replay boot** (see "Apply-cursor semantics"): the local command path applies with `advance_cursor = false`, so `materialized_through_seq` moves past local ops only when a snapshot pass persists the engines.
     That boot's replay re-enqueues the local ops committed after the last pass as `ReplayApplyOps` chunks of at most `REPLAY_CHUNK_SIZE` records, cut after every delete or restore because their descendant cohort reaches the engine only after commit (`src-tauri/agaric-sync/src/recovery/replay.rs`), each chunk applied and cursor-advanced in one transaction.
     A chunk that fails is re-applied one op at a time, so one bad op still lands in the retry queue on its own while its siblings apply.
   - `advance_apply_cursor` is `MAX(materialized_through_seq, seq)`.
     If op *N* exhausts its in-memory retry budget but op *N+1* in the same replay batch succeeds, the cursor jumps to *N+1* — and the next boot's `WHERE seq > cursor` query can **never see op *N* again**.
     The persisted row is the only remaining record that the op was never materialized, and the `SupersededByPurge` / `SupersededByAncestorPurge` / `SupersededByEdit` guards in `retry_queue.rs` make a late, out-of-order re-apply of such a row safe rather than a data-resurrection bug.
     Losing this class silently drops a user's write, not a cache entry.
   - Live incoming sync does **not** go through this path — it applies via the CRDT-native `apply_remote` (`src-tauri/agaric-sync/src/sync_protocol/loro_sync.rs`), which imports the Loro update and reprojects to SQL directly, and writes no `ApplyOp` row.
     Its projection does seed class (1) rows, for the cache and FTS rebuilds it owes (`seed_inbound_sync_rebuilds_tx`), so a kill before they run leaves them to the sweeper.
     `ApplyOp`/`BatchApplyOps` persistence is exercised in production by a replay boot only.
     While such an op is parked, boot keeps replaying: `recover_at_boot` leaves the saved-rows marker absent (`retry_queue::has_parked_apply_ops`).
   - Its counters are `fg_apply_dropped` / `fg_apply_dropped_persisted` (`src-tauri/agaric-engine/src/materializer/metrics.rs`), separate from `bg_dropped` / `bg_dropped_global`; neither is surfaced in the frontend.

Two premises of dropping class (1)'s persistent tier do not hold:

- **"Boot reconciles it anyway."**
  Boot re-dispatches the index fan-out only of the local ops above the apply cursor, and `recovery/cache_refresh.rs` refreshes caches only for draft-recovered block ids; neither is a general cache reconciliation pass.
  A cache task that is shed or fails without a persisted row has no re-trigger besides a later mutation of the same block, tag or page, so retiring the tier would trade the staleness bound for an *unbounded* one.
- **"Rebuild order needs the queue."**
  It does not (§ Rebuild order); ordering is orthogonal to whether a *failed instance* of a rebuild gets a durable retry.

#### Instrumentation and the retirement gate

Every persistent enqueue funnels through `record_failure` → `QueueMetrics::note_persistent_enqueue`, surfacing four `StatusInfo` fields (`metrics.rs`, wired through `Materializer::status_with_sync`):

- `retry_persist_apply_op` — reaches of the **correctness** class; expected to track boots with a nonempty prior session.
- `retry_persist_cache` — reaches of the **pure-cache** class: the retirement gauge.
- `retry_persist_cache_global` — the subset attributable to `'__GLOBAL__'` rebuilds (the most expensive to re-run).
- `retry_persist_capped` — reaches that escalated to the 1 h backoff cap.

Each counter is bumped on *every* reach (fresh INSERT and every escalating UPSERT), so they measure churn, not distinct rows; `persist_class` is also emitted on the `record_failure` warn line.
Like `bg_dropped`, they are process-global monotonic counters, not surfaced in Settings › App health.

**Keep the persistent tier; retire nothing until the counters say so.**
Class (2) stays regardless: durable retry protects something a boot rebuild structurally cannot (the `MAX`-cursor strand).
Class (1) could shrink to mark-dirty-and-rebuild (deleting the 1 min → 1 h backoff, the `(block_id, task_kind)` coalescing and the `'__GLOBAL__'` sentinel for those kinds) only if both hold: `retry_persist_cache` / `retry_persist_capped` stay ≈0, and a general boot/idle cache-reconciliation pass exists first.

### Crash recovery (boot)

`recover_at_boot` runs once per process: the ops past the apply cursor (their index fan-out again, or a replay boot's re-apply), leftover `loro_sync_inbox` slots, then draft reconciliation. The inbox replay alone also runs in the app, after a sync import whose rows were not written ([crdt-and-recovery.md](crdt-and-recovery.md), Recovery step 2).
The steps and the draft supersession rule are in [crdt-and-recovery.md](crdt-and-recovery.md#crash-recovery).

## BE→FE change-notification contract

The call direction (FE→BE) is the `agaric_commands!` macro / `tauri-specta` bindings (`src/lib/bindings.ts`) — every invocation is a typed, awaited request/response.
In the reverse direction Rust emits Tauri events (`AppHandle::emit`) and the frontend subscribes with `listen()` (directly or through `useTauriEventListener`, `src/hooks/useTauriEventListener.ts`).
This section is that direction's contract: what is emitted, and what ordering, delivery and staleness a listener can rely on.

### Event registry

Every row below is a **broadcast** event: `AppHandle::emit(name, payload)` on the Rust side, `listen(name, cb)` on the frontend, delivered to every registered listener with no addressee.
This is distinct from the per-invoke `tauri::ipc::Channel<T>` streams (`SyncProgressUpdate::Files` / `::Snapshot`, and the markdown-import `ImportProgressUpdate` channel in `src-tauri/src/commands/pages/markdown.rs`) that belong to one `invoke()` call and are not part of this contract.
`start_sync`'s channel outlives its call: the command only wakes the daemon and returns, and the next initiator session with that peer streams on the channel registered last for it (`SyncScheduler::register_channel`). It ends on `not_found` for a peer that is away: the dial timed out (`ChannelEventSink`), or there was no address to dial (`answer_if_not_found`).

The payload types and names of `sync:complete`, `sync:error`, `sync:local_text_kept`, `sync:paired` and `blocks:changed` are generated into `src/lib/bindings.ts` (`SyncEvent`, `BlocksChangedEvent`, `EVENT_SYNC_COMPLETE` and its siblings, registered in `specta_builder`), so a field renamed in Rust fails `ts_bindings_up_to_date` and the frontend type check.
Every other event is typed by hand in its hook.

| Event | Payload | Emitted when | FE consumer(s) | On receipt |
| --- | --- | --- | --- | --- |
| `sync:progress` (`EVENT_SYNC_PROGRESS`) | `SyncEvent::Progress { state, remote_device_id, ops_received, ops_sent }` | Per state transition of a **background/daemon-triggered** sync session — the raw `TauriEventSink` wired in `src-tauri/src/wiring.rs` for the auto-sync daemon | **None.** A sync this device starts (*Sync now*, *Sync all*, `useSyncTrigger`) reports progress over a per-invoke `Channel<SyncProgressUpdate>` instead, which the device row renders (#5842); only that channel carries attachment bytes, so a listener here could show a daemon session's op counts and never its attachment phase. | Nothing observes it. |
| `sync:complete` (`EVENT_SYNC_COMPLETE`) | `SyncEvent::Complete { remote_device_id, ops_received, ops_sent, changed_page_ids: Vec<String>, changed_blocks, pulled }` | Once per sync session, success, on both devices | `src/hooks/useSyncEvents.ts` | Ends the device's own error (`peerErrors`) when `pulled`, which is `false` on the device that only answered the other's pull; sets sync store to `idle`, which reads as `error` while another device has one, and moves *last synced*, with no toast (#6870). Unless `changed_blocks` (blocks and property definitions the session changed) is 0 it reloads: if `changed_page_ids` is non-empty (#1071 targeted invalidation), reload **only** the mounted page stores whose id is in the set, each keeping its undo and redo (a session appends only the peer's replicated ops, which the positional undo does not number, #6541), then run one resolve-cache preload and `invalidateDerivedCaches()` (`src/hooks/derived-caches.ts`); if the field is absent/empty (older peer, or the snapshot-catch-up path which reimports a whole space), fall back to reloading **every** mounted page store plus a full preload. |
| `sync:error` (`EVENT_SYNC_ERROR`) | `SyncEvent::Error { message, remote_device_id, code, peer_is_older }`, `code` and `peer_is_older` omitted when unset | Sync session failed, the user cancelled it (`code: cancelled`, #5739), or the peer is away (`code: peer_away`, #6523) | `src/hooks/useSyncEvents.ts` | Sets sync store to `error`, keeps the message for that device in `peerErrors`, and toasts only for a peer in `pressedSyncPeers`, a sync the user pressed (#6870). A `code` is worded by the frontend in place of `message` (`engine_format_mismatch` naming the older device by `peer_is_older`, #5728/#6523; `handshake_unanswered` and `own_history_fork`, #6523; `peer_history_fork`, #7065); `cancelled` and `peer_away` are not failures: they end that device's error and the store goes `idle` or `waiting` (`setWaiting`) unless another device has one, with no toast: a press on an away peer is answered on its channel (#7629). The daemon then reports that device's failure afresh if it recurs (`SyncScheduler::record_failure_and_take_report`). No data reload. |
| `sync:mdns_disabled` (`EVENT_SYNC_MDNS_DISABLED`) | `SyncEvent::MdnsDisabled { reason }` | mDNS peer discovery could not initialize (sandboxed platform) | `src/hooks/useMdnsStatus.ts` (mounted by `src/components/peers/DeviceManagement.tsx`), with a `getMdnsStatus()` backfill on mount for an emission that beat the listener | Shows the `mdns-disabled-hint` in the device list: an already-paired peer still syncs through its cached `last_address`, but no first pair is possible without mDNS. |
| `sync:endpoint_binding` (`EVENT_SYNC_ENDPOINT_BINDING`) | `SyncEvent::EndpointBinding` | The daemon is about to bind a sync endpoint, so what it reported about the previous one no longer holds; the reports that still apply are emitted again once the new endpoint is up | `src/hooks/useMdnsStatus.ts`, `src/hooks/useBindExposure.ts` | Each resets its state (mDNS healthy, no exposure). |
| `sync:internet_facing_bind` (`EVENT_SYNC_INTERNET_FACING_BIND`) | `SyncEvent::InternetFacingBind { address, port }` | The sync endpoint bound a globally-routable address | `src/hooks/useBindExposure.ts` (mounted by `DeviceManagement.tsx`), with a `getBindExposureStatus()` backfill on mount, which delivers it on almost every boot since the bind precedes any listener | Shows the bound address in the device list, for the user to judge. |
| `sync:network_blocked` (`EVENT_SYNC_NETWORK_BLOCKED`) | `SyncEvent::NetworkBlockedByOs { blocked, reason_key }` | The OS starts or stops blocking this app's traffic (Android's background firewall) | `src/hooks/useOsNetworkBlock.ts` (mounted by `PairingDialog.tsx`), with a mount-time query | Shows the banner naming the block, by its i18n key, until the pairing dialog closes. |
| `sync:local_text_kept` (`EVENT_SYNC_LOCAL_TEXT_KEPT`) | `SyncEvent::LocalTextKept { page_titles }` | Once per import, when a synced purge would have taken blocks this device wrote that the purging device never received, and their page is in the Trash instead (`agaric-engine/src/loro/engine/purged.rs`) | `src/hooks/useSyncLocalTextKept.ts` | One toast that stays until dismissed, naming or counting the kept pages, and opens the Trash. |
| `sync:paired` (`EVENT_SYNC_PAIRED`) | `SyncEvent::Paired { remote_device_id }` | On each device, when the pairing its open window was for completed (`sync_daemon::complete_pairing`), after the row has its key and name; also when the two devices were paired already | `src/components/dialogs/PairingDialog.tsx` | A dialog with a window open says *Device paired successfully* and closes. Nothing else shows that a pairing completed: a healthy pair's row does not change, and another device's session can bind a key meanwhile. |
| `block:properties-changed` (`EVENT_PROPERTY_CHANGED`) | `PropertyChangedEvent { block_id, changed_keys }` | After `set_property` / `set_property_batch` / `set_todo_state` / `set_todo_state_batch` / `set_priority` / `set_due_date` / `set_scheduled_date` / `delete_property` commits, one per block the caller named, built by `property_changed_events` (`src-tauri/src/commands/properties.rs`): a batch names every block it was handed, skipped or not, and `delete_property` names the keys it removed, none for a key the block lacked. A view that reads `agenda_cache` refetches again on the change feed's `blocks:changed`, which follows the write's rebuild (`properties` domain, #6545). The browser mock emits them as the command does, pinned by the conformance fixtures' `expected_ops[].events` (#6054); **and (#2505) after an MCP `set_property` or `delete_property` write commits**, via the RW tool's `ViewChangeEmitter` (`src-tauri/src/mcp/view_notify.rs`), with the byte-identical `{ block_id, changed_keys }` payload | **One module-level `listen()`** (`src/lib/property-change-dispatch.ts`) that fans the payload out to registered targets: `src/lib/block-property-events.ts` (150 ms-debounced invalidation counter, consumed via `useBlockPropertyEvents`), and the two read-path autocomplete caches `src/lib/property-keys-cache.ts` / `src/lib/property-values-cache.ts` — backed by TanStack Query (`useQuery` over the shared `queryClient` in `src/lib/query-client.ts`), each registering a target that calls `queryClient.invalidateQueries`. | Keyed, payload-aware invalidation, not a blanket clear: the value cache, keyed `['propValues', key, spaceId]`, evicts only the event's `changed_keys`, in every space (`invalidateQueries(['propValues', key])`), since the event names no space; the key cache, keyed `['propKeys', spaceId]`, invalidates each space whose key list lacks a `changed_keys` entry (skip-when-no-new-key, per space); the debounced counter still bumps wholesale. An edit touching only already-known keys does not refetch the key/value caches. The flip side is in § Staleness rule below: because eviction is keyed, a *missed* emission is not repaired by "the next event" for those two caches. |
| `blocks:changed` (`EVENT_BLOCKS_CHANGED`, `src-tauri/agaric-sync/src/sync_events.rs`) — the out-of-band local-write signal | `BlocksChangedEvent { changed_page_ids: Vec<String>, local_ops_appended: bool, domains: Option<Vec<ChangeDomain>>, local_command: bool, defaults_given: Vec<String> }` — `changed_page_ids` carries the **identical** semantics as `SyncEvent::Complete`'s #1071 field (deduped owning-page ids for the write); `local_ops_appended` (#6541) says whether the write appended this device's own ops; `domains` (#6545) names the cache groups to refetch (`structure`, `properties`, `property_defs`, `names`, `attachments`; `null` means all); `local_command` (#6545) marks the change feed's event; `defaults_given` (#7857) names the blocks those commits gave a tag's defaults | After each MCP read-write tool commits, via the RW tool's `ViewChangeEmitter` (`src-tauri/src/mcp/view_notify.rs`); the owning-page set is resolved post-commit by the same `resolve_changed_page_ids` `parent_id`-chain walk the sync path uses (`src-tauri/agaric-sync/src/sync_protocol/loro_sync.rs`); `create_tag` sends the tag's own id instead, since no page owns a tag and the empty set would reload every page, and only once `tags_cache`, which the `#` picker refills from, holds the tag (#6049). Also by the Markdown mirror after it reads an edited file into its page (`src-tauri/src/mirror/ingest.rs`), and (#4781 / #5251) by `SpacePlacementSink` (`src-tauri/src/spaces/placement.rs`) after every inbound sync session that changed something, once the debounced post-sync cache rebuild has drained — with the session's `changed_page_ids` and `local_ops_appended: false`, or empty (full reload) and `true` when the session placed a space-less block or a post-sync repair (#6278) wrote something. Every other producer sends `true`. All of these send `domains: null` and `local_command: false`. The change feed (#6545, `src-tauri/src/change_feed.rs`) sends the event too, with `local_command: true`: one for the local commits (commands, MCP, the mirror, boot replay) recorded since its last, once `settle_background()` has run their rebuilds, with the `domains` of `domains_for_op` (`src-tauri/agaric-engine/src/materializer/dispatch.rs`) | `src/hooks/useSyncEvents.ts` (the same hook that owns `sync:complete`) | Routes through the **shared `reloadChangedPageStores` helper** — the exact `forEachPageStore` targeted-reload path `sync:complete` uses: reload only the mounted page stores whose id is in the set, re-anchoring their undo (#731) unless `local_ops_appended` is `false` (an absent field counts as `true`) (empty/absent set → reload every mounted store), then one resolve-cache preload and `invalidateDerivedCaches()` (`src/hooks/derived-caches.ts`), which drops the `[[` / `#` pickers' name caches among the rest. No toast, no ops counter. An event with `local_command: true` reloads no page store, as the stores already hold those writes: it drops only its `domains`' caches (`invalidateDomains`, `src/hooks/derived-caches.ts`), all of them when `domains` is `null` (#6545), and has the properties of the `defaults_given` blocks read again. |
| `pages:renamed` (`EVENT_PAGES_RENAMED`, `src-tauri/src/repair/name_collisions.rs`) | `PageRenamed[]`, each `{ page_id, from, to }` (serialize-only, so typed by hand in `src/hooks/usePageRenameNotices.ts`) | By `SpacePlacementSink` after an inbound sync session, through `ViewChangeEmitter::emit_pages_renamed`, when this device's post-sync collision pass renamed pages it made that tied another page's name; after the session's `blocks:changed` | `src/hooks/usePageRenameNotices.ts` | One info toast that stays until dismissed, deduped by a fixed id: the rename's old and new title, or the count of several. |
| `mirror:ingested` (`EVENT_MIRROR_INGESTED`, `src-tauri/src/mirror/ingest.rs`) | `MirrorIngested { kind, page_id, path, op_refs, report }`, `kind` an `IngestKind` (`edited`, `created`, `renamed`, `trashed`); typed by hand | The Markdown mirror read a file into a page (§ Markdown mirror) | `src/hooks/useMirrorIngestEvents.ts`; `MirrorSection` | Puts the op refs on the page's undo stack and raises one toast (fixed id `mirror-read-back`) for pages created, renamed or trashed; `MirrorSection` reads the status again. |
| `mirror:held` (`EVENT_MIRROR_HELD`, `src-tauri/src/mirror/mod.rs`) | The space folders whose reading back is held, empty once the hold ends | A tick's held folders differ from the ones it last told (§ Markdown mirror, mass changes) | `src/hooks/useMirrorIngestEvents.ts`; `MirrorSection` | One toast (fixed id `mirror-held`) that stays until closed and opens Settings › Data, dismissed on an empty list. |
| `mirror:paused` (`EVENT_MIRROR_PAUSED`, `src-tauri/src/mirror/mod.rs`) | A `Pause`, `null` once the mirror writes again | A tick's pause differs from the one it last told (§ Markdown mirror) | `src/hooks/useMirrorIngestEvents.ts`; `MirrorSection` | One toast (fixed id `mirror-paused`) that stays until closed and opens Settings › Data, dismissed on `null`; `MirrorSection` reads the status again. |
| `deeplink:navigate-to-block` / `deeplink:navigate-to-page` (`EVENT_NAVIGATE_TO_BLOCK` / `EVENT_NAVIGATE_TO_PAGE`) | `BlockNavigatePayload { id }` | `src-tauri/src/deeplink/mod.rs` parses an inbound `agaric://…` URL | `src/hooks/useDeepLinkRouter.ts` | Resolves the block/page and navigates. |
| `deeplink:open-settings` (`EVENT_OPEN_SETTINGS`) | `OpenSettingsPayload { tab }` | Same deep-link router, `settings/<tab>` route | `src/hooks/useDeepLinkRouter.ts` | Sets the pending settings tab and opens the settings view. |
| `deeplink:capture` (`EVENT_CAPTURE`) | `CapturePayload`, tagged by `kind`: `{ kind: "prefill", text }` or `{ kind: "tooLong" }` | Same deep-link router, `capture?text=…` route (#6555); `tooLong` when the decoded text is over `MAX_CONTENT_LENGTH` | `src/hooks/useAppDialogs.ts` (owns the Quick Capture dialog), through `handleCapturePayload` in `src/hooks/useDeepLinkRouter.ts` | Opens Quick Capture holding the text, below any text already typed; never saves. `tooLong` shows an error toast and opens nothing. |
| `recovery:degraded` (`EVENT_RECOVERY_DEGRADED`, `src-tauri/agaric-sync/src/recovery/mod.rs`) | `RecoveryStatus { degraded, replay_errors, sync_quarantined_this_boot, restore_given_up }` | Once at boot, only if the boot-time op-log replay failed wholesale (`surface_recovery_status`, `src-tauri/src/boot_vault.rs`) | `src/hooks/useRecoveryStatus.ts` | Shows a persistent (`duration: Infinity`) degraded-boot toast, deduped by a fixed id. The backfill, which waits for the boot gate to open because the command is refused until the backend has started, alone also shows the sync-quarantine toast when `sync_quarantined_this_boot > 0` (#6057) and the given-up-restore toast when `restore_given_up` is set. |
| `mcp:activity` (`MCP_ACTIVITY_EVENT`, `src-tauri/src/mcp/activity.rs`) | `ActivityEntry { tool_name, summary, timestamp, actor_kind, agent_name?, result, session_id, op_ref?, additional_op_refs? }` (the two `?` fields are `skip_serializing_if`-omitted from the wire when absent/empty; `additional_op_refs` carries the rest of a multi-op call's refs and is absent when the call wrote one op) | After every completed MCP tool call (RO and RW), pushed to the in-memory ring buffer first and then emitted (`emit_activity`, `src-tauri/src/mcp/activity.rs`) | `src/hooks/useMcpActivityFeed.ts` (mounted only while the Agent Access settings tab is open) | Prepends the entry to a capped (100-entry) render buffer; on mount, `getMcpRecentActivity()` backfills it from the ring buffer. |

### Delivery guarantees

- **Fire-and-forget.**
  `AppHandle::emit` is a plain broadcast; there is no ack, no persistence, and no replay.
  `TauriEventSink::on_sync_event` (`src-tauri/agaric-sync/src/sync_events.rs`) and every other emit site log a `tracing::warn!` on failure but never propagate it — a missing/unmounted frontend does not block the backend.
- **No cross-event ordering guarantee.**
  Events are independent broadcasts; only events that share one Rust-side sequential emitter (e.g. `Progress`→`Complete` within one sync session) are ordered relative to each other.
- **Two recovery patterns are in use, inconsistently:**
  1. **Implicit reload-on-mount.**
     Per-page state lives in Zustand stores created by `PageBlockStoreProvider` (`src/stores/page-blocks.ts`) that call `load()` fresh each time a `BlockTree` mounts.
     Navigating away from a page and back re-fetches current state regardless of whether any event was missed while unmounted.
  2. **Explicit "emit + query-on-mount backfill".**
     Used by `recovery:degraded` (`getRecoveryStatus()` once the boot gate has opened, `src/hooks/useRecoveryStatus.ts`), by the deep-link router's launch-URL case (`getCurrentDeepLink()` on mount, `src/hooks/useDeepLinkRouter.ts`), by `sync:mdns_disabled` (`getMdnsStatus()` on mount, `src/hooks/useMdnsStatus.ts`), by `sync:internet_facing_bind` (`getBindExposureStatus()`, `src/hooks/useBindExposure.ts`) and by `mcp:activity` (`getMcpRecentActivity()` on mount, `src/hooks/useMcpActivityFeed.ts`), because each can be emitted by the backend *before* the frontend listener has registered (boot / OS launch races, or a settings tab opened after the tool calls).
- **No backfill wired for `sync:complete` or `block:properties-changed`.**
  A live emission missed while unmounted is gone.

### Staleness rule

What a missed event costs, and what eventually re-converges it:

| Event | Cost of a missed emission | What re-converges it |
| --- | --- | --- |
| `sync:complete` | The affected page store(s) keep rendering pre-sync content | The **next** `sync:complete` (each carries a full `changed_page_ids` set for ops applied *in that session*, not a cumulative diff, so a page whose only change was in the missed session stays stale until something else touches it), or navigating away and back (reload-on-mount) |
| `block:properties-changed` | Property-key/value autocomplete and the property-panel invalidation counter serve stale data | **Only partly self-healing — invalidation is keyed, not blanket** (see the registry row above). The debounced counter (`src/lib/block-property-events.ts`) ignores the payload, so *any* later event re-bumps it. The two autocomplete caches do not: `src/lib/property-values-cache.ts` evicts only the later event's own `changed_keys`, so a missed key re-converges only if some later event happens to carry that same key; `src/lib/property-keys-cache.ts` invalidates a space's list only when a later event carries a key that list lacks, so a missed event over keys the list already holds is never repaired by it. With `staleTime` = `Infinity` (`src/lib/query-client.ts`) and `gcTime` = `Infinity` on these two caches there is no time-based fallback either — for those two caches the reliable recovery is a full page/app reload |
| `recovery:degraded` | None — the `getRecoveryStatus()` backfill always runs once the boot gate has opened | Backfill, unconditionally |
| `deeplink:*` | The OS-launch URL is lost | Backfill via `getCurrentDeepLink()`, unconditionally, for the launch case only — a deep link delivered while the app is already running and the listener is momentarily not yet attached has no backfill |
| `mcp:activity` | The Agent Access activity feed under-reports recent tool calls | Backfill via `getMcpRecentActivity()` each time the Agent Access tab mounts, up to the ring buffer's capacity |
| `sync:mdns_disabled` | The user gets no explanation for an empty peer list | Backfill via `getMdnsStatus()` each time the device list mounts |
| `sync:internet_facing_bind`, `sync:endpoint_binding` | The exposure warning is missing, or stays after a rebind | Backfill via `getBindExposureStatus()` / `getMdnsStatus()` each time the device list mounts |
| `sync:local_text_kept`, `mirror:ingested`, `mirror:held`, `mirror:paused` | The toast is missing; a missed `mirror:ingested` also leaves its ops off the page's undo stack | For a hold and a pause, the hook reads the mirror's status once it listens; for the rest nothing. The Trash lists the kept pages first, and Settings › Data reads the mirror's status |
| `sync:paired` | The pairing dialog waits out its window and reports no response from a device that is paired | Nothing; the device list shows the device, and pairing again says so |
| `pages:renamed` | The user is not told that this device renamed a page of theirs | Nothing; History lists the rename. The boot pass renames before any listener exists, so its renames never toast |
| `blocks:changed` | An open page displaying a block an MCP tool just wrote keeps rendering the pre-write content | Any **later** `blocks:changed` (or `sync:complete`) that includes the page, or navigating away and back (reload-on-mount) — fire-and-forget, no backfill, same as `sync:complete` |

### Granularity and scope

- `blocks:changed` is deliberately the general **"out-of-band local write"** signal — one signal, one consumer — not an MCP special case: it reuses `sync:complete`'s `changed_page_ids` shape and `reloadChangedPageStores` path, and property writes additionally fire `block:properties-changed` with the payload local property commands emit. Any future local write path outside a page store's own optimistic flow (deep-link-driven mutations, automations) funnels through it rather than minting a new event.
- Both `sync:complete` and `blocks:changed` are per-**page**: there is no per-property or per-block reload channel.

## Apply-cursor semantics

`materialized_through_seq` (in `materializer_apply_cursor`) marks the local ops whose background index work is done.
A kill takes the queue with it, so at boot every local op above the cursor gets its index fan-out dispatched again (#3298).
Every apply path runs `apply_op_projected`, which applies the op to the SQL tables **and** the `LoroEngine` inside one transaction.
REMOTE apply and a replay boot advance the cursor in that transaction; the live LOCAL command path does not.

Local ops move the cursor with the compaction check.
`loro::snapshot::compact_when_due` runs every five minutes, on exit and when a mobile OS suspends the app.
Below the threshold it reads the local op-log head, drains the background queue and advances the cursor to the head; a replay boot rewinds a cursor above the lowest row stamp before it applies anything.
When one space's `loro_doc_delta` rows reach `DELTA_COMPACTION_BYTES`, or when a full pass is owed, it runs a snapshot pass instead.
A full pass is owed after a delta could not be saved and after a commit cleared the marker (`LoroEngineRegistry::owe_full_pass`): it writes every engine, not the dirty ones, and deletes every row up to the head it read.
An absent marker alone does not make a pass due: the next boot replays from the stamps, and a blob saved in between holds ops that replay applies a second time.
When boot's replay left an op in the log and in no engine (`LoroEngineRegistry::boot_left_ops_out`), a pass of that session saves its blobs under the lowest stamp the rows already carry and moves none, so the next boot's replay still starts below that op, and `save_engines_then_compact` prunes nothing from the op log.
The daily vault snapshot runs the check first, so no copy is taken while a full pass is owed.
Nothing is saved when a sync session ends: every engine write is durable with its own transaction.
A snapshot pass (`loro::snapshot::save_engines_and_advance_cursor`, run by the compaction check and before an op-log compaction, #6518) reads the local op-log head before collecting any engine, writes every dirty engine stamped with that head, deletes the `loro_doc_delta` rows those snapshots cover and moves every other row's stamp up to the head, all in one transaction, drains the background queue so no op the cursor is about to pass still owes its index fan-out, and then advances the cursor to the head.
A pass that cannot write one space writes none and leaves the cursor where it was.
Nor does a pass during which a transaction rolled back an engine write (#6521): an export is taken with no lock held, so it may hold the rolled-back write, under op ids the next write to commit reuses.
Passes run one at a time, whoever starts them.

**Boot from saved rows (#6521).**
The saved engine is its `loro_doc_state` snapshot and its `loro_doc_delta` rows; every engine write commits with its row ([crdt-and-recovery.md](crdt-and-recovery.md) § Loro state persistence).
With the `loro.boots_from_saved_rows` marker in `app_settings`, `rehydrate_registry` builds each engine from those rows and boot recovery applies no op.
So no op reaches an engine twice, which would land as a new write over whatever a peer wrote to the same block since, and what a sync import brought survives a kill from the moment its projection commits.

**The replay boot.**
Without the marker, `rehydrate_registry` deletes every `loro_doc_delta` row and builds the engines from the snapshots alone, `heal_orphaned_apply_cursor` rewinds the cursor to `MIN(applied_through_seq)` when a row lags it, and `replay_unmaterialized_ops` applies the local ops above both the cursor and that lowest stamp, saving rows of its own.
The rows of a pass carry one stamp, so together they hold every local op up to the lowest; the ops between the cursor and the stamp get their index fan-out and nothing else.
Boot replays:

- on the first boot of a new vault, or of one last opened by a build that kept no rows across a boot;
- when a space's rows leave changes pending, because they depend on an engine write that neither a row nor a blob in `loro_sync_inbox` or `loro_sync_quarantine` holds: boot logs an error, drops the marker and every row in one transaction, and builds from the snapshots;
- after disaster recovery rebuilt SQL from the snapshots (`db/recovery/engine.rs` clears the marker);
- after a rollback rewound an engine past ops a sync import had added to it, if the app is killed before the next compaction check: a row saved before the rewind may hold those ops, so the next commit clears the marker (`LoroEngineRegistry::take_rewound_past_an_import`) and owes a full pass, and that pass, having replaced every row, sets the marker again unless an op is parked;
- after a boot that left an op in the log and in no engine: a replay that aborted or whose cursor heal failed, or an op parked in `materializer_retry_queue`.

`recover_at_boot` sets the marker at its end when none of the last group holds.
The marker speaks for each op's engine writes, its cascade included, not for the one engine write that follows a commit: a kill between a sync import's projection and the tombstones it swept leaves the marker set and those blocks live in the engine until the next export mirrors them.
A replay boot loses from the engines what a peer sent since the last pass, which since passes run on size can be every import since the last compaction, until the next sync delivers it again, and applies a second time an op that committed between a pass's head read and its export.
What this device writes to such a block before that sync reaches SQL alone, and the sync's projection writes the peer's state over it.
The text is kept: an edit, and the undo of one, leaves a `block_drafts` row whose `base_text` is the text from before the first of them, and the import that brings the block merges the change into it ([crdt-and-recovery.md](crdt-and-recovery.md#crash-recovery), step 3).
An edit from before that boot which no peer has yet is lost there all the same, also when a later one, kept as the change from the row, was made on top of it.
The rest is lost there: a task state, date, property or tag set or taken off in that time, a move and a delete give way to what the peer has.
A block made under such a block keeps its row on this device, and reaches neither the engine nor a peer.

The stamps matter only to the replay boot, which needs every row to hold every local op up to its stamp.
A boot from saved rows keeps that true by marking dirty each space it built from delta rows, so the next pass writes that space's row before any stamp moves over ops only a delta held.

Builds before the saved rows could lose a sync import from the engine on a kill, and a block this device then created under it went to SQL only (#6525).
A one-time boot repair (`agaric_engine::repair::engine_missing_blocks`) hydrates the ones whose parent the engine holds.
It leaves a peer's block the engine lacks to the next sync, since seeding it from SQL would make a second node beside the peer's; a local block under such a peer block stays SQL-only.

## Markdown mirror (#5363)

The mirror (`src-tauri/src/mirror/`, desktop only) writes every live page of every space but its saved views (#6544) to `<folder>/<space folder>/<title path>.md`, and reads a file edited elsewhere back into its page.
Writing files, it renders through the reader pool and adds nothing to `commit_and_dispatch`; only an ingest takes a write connection, as one `apply_page_source_inner` save.

- **State lives in files, not tables.**
  One `app_settings` key, `mirror.folder`, turns it on; `mirror.read_back = 'false'` stops reading back; `mirror.unmirrored_spaces`, a JSON array, lists the spaces not mirrored, so a new space is.
  Each page has a state file `mirror/folders/<hash of the folder>/<PAGE_ID>.json` in the app data dir holding its path and the last texts written (`shadows`, each `{ text, line_ids, buffer }`, newest last; `buffer` is the page's buffer, every block anchored, from the read the text was written from).
  Beside a folder's states, the file `head` holds this device's last op as of the folder's last pass, `{ seq, hash, older }` (`store::Head`): outside `notes.db` because that is the file a restore replaces.
  The folder holds a `.agaric-mirror` marker naming this device.
  A table would need approval and would gain nothing: each page's state is written atomically on its own.
- **Trigger.**
  A 2-second tick takes the dirty set: this device's own ops since a `seq` watermark (any write path appends under the device's id), the pages a `SyncEvent::Complete` named (an empty set means a full pass), the source page of a moved block, and the pages linking to a page whose path changed.
  A page listed as diverged or failed is tried again on a ladder (`MirrorState::due_retries`): the next tick after its first failure in a row, then twice as many ticks after each further one, up to `RETRY_CAP_TICKS`, so an unwritable folder or a file left diverged does not cost a render of each page every tick.
  Every other dirty source writes it at once; a change to its file restarts its ladder, so a save is read once it settles, and `MirrorState::confirm_read_back`, as turning reading back on calls it, drops every ladder, as does a mass-change hold ending (`MirrorState::hold_mass_change`).
  A full pass also runs at start, when the folder is set, and hourly as a backstop.
  Peer ops are not read from `op_log`: their timestamps can predate the watermark, and a snapshot catch-up writes none.
- **Write order.**
  The `.md` first (temp file, fsync, rename), then the state file.
  After a crash between the two, the file equals the render and is adopted.
- **A file is never overwritten or removed unless it holds the newest shadow** (or equals the render).
  A missing folder or marker pauses the mirror, and nothing is created; so does a folder holding nothing but its marker once pages were written to it (`Mirror::emptied`).
  A tick that starts, changes or ends a pause tells it (`Mirror::tell_paused`, `mirror:paused`).
  Each folder keeps its own states (`StateDir::bind`), so choosing another folder moves nothing and a crash loses none: nothing a folder lacks reads as a file that vanished from it, and coming back to a folder finds its files as the mirror left them.
  Choosing an emptied folder again drops its states, the way out of its pause (`MirrorState::start_fresh`).
  A vault older than the folder pauses the mirror too (`Mirror::behind`, #6887): restored from a backup or new, it lacks pages and holds older texts, which the states would turn into files removed and rolled back.
  It is older when this device's last op, compaction's high-water mark counted (`next_seq_for_device`), is before the folder's saved head, or when its op at that `seq` has another hash, as once a restored vault has written past it; a folder with no head, or whose head's op was compacted away, is taken as the vault's own, and a vault found older is recorded so in the head (`older`), so compaction of that op does not resume the mirror.
  Each pass saves the head.
  Choosing the folder again starts fresh here as well, the head going with the states: with no state, no file is removed and one that differs from its page's render is left as diverged, and every file the vault lacks is no page's, so `set_mirror_folder` stores `read_back = false` when the folder holds any `.md` file (`pending` taken with no state, as it is while the fresh start is due).
  A fresh start keeps the folder's record of copies, so a copy changed there is not written over, and drops from it each copy whose attachment the vault lacks (`Copies::forget_except`), so it is never removed as unchanged.
  A restore from a daily snapshot (`db/snapshot_restore.rs`, #6744) leaves the folder's files newer than the vault, which the states would read as files to remove or write the older text over, and which read back would make a second page of each page a paired device gives back.
  So the restore drops every folder's states and record of copies (`store::forget_everything`) before boot opens the vault, and writes into the restored database `mirror.read_back = 'false'` and `mirror.restored`: while that key is set the mirror is paused, and choosing the folder again, turning the mirror off or adopting a folder clears it.
  Choosing an adopted folder again ends none of these pauses: which page a file is stands only in the states (`PageState::pin`), so without them a page renamed since would take another path and a file newer than its page would pass for the page's own text. The pause says to turn the mirror off and adopt the folder afresh.
  Every tick stats each page's file, so an edit to a page Agaric did not touch is seen too.
  The stat it compares with is taken before the file is read, or from the temporary file before its rename when the mirror wrote it, never after: a save landing right behind a read or a write would pass for it, and stay unread until something else made the page dirty.
  A write stats the file once more when its own bytes are synced, just before the rename (`store::write_atomic_over`), and leaves a file that changed since the read: the page stays dirty, and the next pass reads the save in first.
  That narrows the window in which a save from another editor is written over to the gap between that stat and the rename; it does not close it.
- **Writes keep the file's bytes** (`splice.rs`).
  A write replaces only the lines of the blocks whose render reads differently from the file (content, properties, depth, anchor or list number), located by the newest shadow's `line_ids`; every other line, the front matter included when it reads the same, keeps its bytes.
  In a file whose every line ends in CRLF, the replaced lines end in CRLF too.
  A result that would not read back as the render, block for block, is replaced by the render.
- **Ingest** (`ingest.rs`).
  A file that differs from the newest shadow is read once two ticks read the same bytes: UTF-8 required, a BOM dropped, line ends normalised, an empty file refused.
  Its lines take their anchors' ids, the rest `pair_unanchored_lines` against the shadow closest to the file (`closest`: the fewest of the file's non-blank lines left unexplained, then the fewest differing lines, newest on a tie), so an editor that kept an older text open does not undo what Agaric wrote since.
  `apply_page_source_inner` saves it with `merge: true` against that shadow's `buffer`, one command under the op cap, its op refs sent in a `mirror:ingested` event that puts them on the page's undo stack (`useMirrorIngestEvents`).
  The event's `kind` (`IngestKind`: `edited`, `created`, `renamed`, `trashed`) says which of the four ingests sent it; the hook raises one toast (fixed id `mirror-read-back`) naming or counting the pages created, renamed or trashed, and `MirrorSection` reads the status again on each event.
  The file is written back through the splice, so only an anchor the page now needs or no longer needs changes it.
  A refused file is not retried until its bytes change.
- **New files** (`read_new_files`).
  Each tick lists the folders below the mirror's, re-reading a folder only when its modification time changed (every folder again on a full pass).
  A `.md` file that is no page's file, in a space's folder, is read once two ticks read the same bytes: `create_page_from_source_inner` makes the page, titled by `folder_path_to_namespace_title` of the path below the space folder, and saves the file over its empty buffer, every line a new block, in one transaction.
  Its op refs go in one `mirror:ingested` event.
  A title the space already holds is refused, and so is a save the op cap refuses; either writes nothing, so no page is left, in the Trash or out of it.
  The file is then that page's, at its path; a later pass moves it if the layout puts the title elsewhere.
  A new file outside every space's folder is never read: `hold_outside_file` lists it as failed every tick it is there.
  New files are read before the tick's ingests, so a link written with the note it names (Obsidian writes both) finds the page instead of creating an empty one.
- **Renames and moves** (`renamed_from`, `ingest::rename`).
  A page whose file vanished is held for `MISSING_TICKS` ticks instead of being written again.
  A new file is its file renamed when its settled bytes equal one of that page's shadow texts, or when its anchors mostly name that page's blocks, by its shadows' `line_ids`; a file several vanished pages match is a new page.
  A renamed file then becomes `move_blocks_to_space_inner` with nothing acknowledged when the file's space folder is another space's, then `edit_block_inner` to the title its path names.
  Both commands' op refs go in one `mirror:ingested` event; a refused rename undoes the move, and the file is listed as failed until it changes.
  A file outside every space's folder that `renamed_from` matches is refused the same way (`hold_outside_file`, matched every tick without settling, since nothing of it is read), so its page is held where it was.
  The page's state then holds the new path, so an edit made with the rename is ingested on a later tick.
- **Copies** (`assets.rs`).
  With `mirror.copy_files = 'true'`, each render is localized before it is compared or written: every live attachment it links is copied to `<space folder>/assets/<ULID>/<name>` (`asset_name`, the export's `assetName`, pinned by `conformance/asset-names.vectors.json`), and its `attachment:<ULID>` link points at the copy, relative to the page's file.
  An ingest maps such a link back (`delocalize`) only for a live attachment, before its save, and the file is written back linking the copies of the attachments the render or the save links.
  Each folder has its own record, `copies` beside its page states (`StateDir::copies_file`), of each copy written there with its length and modification time, so the copy another folder holds at the same path is never taken for this one's (#6963); a `mirror/copies.json` from before each folder had one is adopted by the folder the mirror writes when it is found (`StateDir::adopt_legacy_copies`).
  A copy is written only when no file is at its path; a file there the record lacks is taken as the copy when it holds the attachment's bytes and is the user's otherwise (`Copies::ensure`); one whose length or time changed is the user's too, never written over or removed, and listed under `diverged` with an empty `page_id`.
  The others are removed once their attachment is gone, once copying is off, or once no page links them after a full pass that rendered every page.
  The new-file scan and `read_back::pending` skip `<space>/assets/<ULID>/` folders only.
- **Deletes** (`Mirror::trash`, `ingest::trash`).
  A page whose file stayed missing through the hold, claimed by no rename, goes to the Trash by `delete_block_inner`, a soft delete whose op refs ride a `mirror:ingested` event (`kind: trashed`), so undo on that page restores it, only while reading back is on.
  In front of it: the marker, a folder holding more than the marker, and the page's space folder, which an `rm -r` of one space or an unmounted link removes; without the space folder the file is written again.
  A page whose rename was refused is never trashed: it stays held.
- **Reading back** (`read_back.rs`).
  Off, `Mirror::ingest` answers `None`, so the pass leaves a changed file diverged, new files are not read, renames are not matched, and a vanished file is neither written again nor read: it stays held, listed as pending, so turning reading back on reads it in as the rename or the delete it was.
  `read_back::pending` lists what turning it on would act on, each as a `MirrorPending` with its `MirrorPendingKind`: each page's file that is not its newest shadow (`edited`, an unreadable one too) or is gone (`gone`), and each unowned `.md` in a space folder (`new`); the dialog groups them by kind and confirms them as listed, path and kind; it fails closed when the folder, its marker or the state files cannot be read.
  `set_mirror_read_back` derives it again and refuses a turn-on while any file in it is not among those the user was shown and confirmed, a file listed as `edited` and deleted since being `gone` and so not among them; the status carries it for the dialog that asks.
  `set_mirror_folder` stores its `read_back` only when it turns the mirror on, so choosing a folder while mirroring never turns reading back on, and stores `false` when a folder other than the one mirrored has anything pending (one chosen again after Turn off, or after another folder was mirrored, changed meanwhile), so those files are asked about first.
- **Mass changes** (`MirrorState::hold_mass_change`, `read_back::mass_changed`).
  Each tick, before anything is read in, the mirror lists the files it may act on (`outside_changes`): of the pages missing their file or listed as diverged or failed, each file in a mirrored space's folder that is gone or not its newest shadow, the test `read_back::pending` applies.
  More of them in one space folder than `read_back::MASS_CHANGE`, not counting the files the user confirmed, hold reading back for that tick: `Mirror::ingest` answers `None` as when it is off, and the status reports `read_back: false`, the folder under `held` and under `failed` with the reason, and `pending`.
  In an adopted folder, all one space's, every file counts toward that space, and the hold is keyed by the space's name, as a space folder's name reads as its space.
  `set_mirror_read_back` with the files shown is the answer (`MirrorState::confirm_read_back`); a confirmed file holds nothing while it stays changed as it was shown.
  Edits count as well as deletes, so renaming a note in Obsidian, which rewrites every file linking it, holds when more than that many files link it; whether that is wanted depends on the workflow, so asking is a setting, on by default (`mirror.ask_mass_change`, `set_mirror_ask_mass_change`): off, `Mirror::mass_change_held` passes the hold no file, and turning it off ends a hold already shown.
  The hold lives in `MirrorState`, recomputed every tick and forgotten by `MirrorState::restart`, so the task still takes no write connection, the hold lifts when the files are put back, and a restart asks again.
  Each tick compares the held folders with the ones it last told, before its pass and after it (`Mirror::tick`): when they differ, by a command since the last tick or by this one, `Ingest::notify_held` sends them as `mirror:held`, none once the hold ends; `useMirrorIngestEvents` raises one toast (fixed id `mirror-held`) that stays until closed and opens Settings › Data, and dismisses it on an empty list, and `MirrorSection` reads the status again.
  A caller about to act on many files changed outside Agaric adds them to that tick's list.
- **Spaces mirrored.**
  An unmirrored space's pages leave the layout (its folder name is still reserved among the others), so the vacate path removes its unchanged files and keeps a changed one listed as diverged.
  `read_new_files` reads no new file in its folder, and a file moved into it from a mirrored space is refused as a rename (`refuse_rename`), its page held where it was, neither moved nor trashed.
  `read_back::pending` counts only the mirrored spaces' files.
