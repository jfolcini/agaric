<!-- markdownlint-disable MD060 -->
# CRDT Convergence, Snapshots, Recovery

How persisted state stays consistent across crashes and across peers.

## CRDT convergence (the Loro engine)

Every op application routes through a per-space `LoroEngine` (`src-tauri/agaric-engine/src/loro/`). Every op type applies via Loro-native CRDT primitives (`LoroTree`, `LoroText`, `LoroMap`, `LoroList`):

- `create_block`, `delete_block`, `restore_block`, `purge_block`, `move_block` → `LoroTree`-modelled hierarchy. Each block is a tree node; its meta map holds `block_id` / `block_type` / `content` (a `LoroText`) / `position` (a legacy `i64` `FIELD_POSITION`) / `deleted_at`. The **parent is the tree structure**, so a reparent (`move_block`) is Loro's convergent move-CRDT and a cycle-forming move is rejected deterministically (`CyclicMoveError`). Soft-delete sets/clears the `deleted_at` meta (the node survives for restore + the SQL descendant-cascade derivation); `purge_block` is `tree.delete`.

  Sibling order **is** the tree's native fractional index. The SQL `ORDER BY position` key is a *derived* dense 1-based rank, re-projected from the engine's child order (`LoroEngine::children_ordered_block_ids`) on every affected parent by `reproject_dense_positions` (`src-tauri/agaric-engine/src/loro/projection.rs`); a block seeded at space assignment (a new page or tag among its space's roots) moves only the ranks from its slot on, and `reproject_dense_tail` sends only those. That re-projection runs **inside the same transaction on both apply paths** — the live local command path and the remote/boot-replay path both run `apply_op_tx`, and a transaction that creates many blocks re-projects each parent once, before it commits (`ChunkAccumulator`) — so SQL `position` tracks the engine's converged order at every commit. A **provisional** rank (`index_to_provisional_position`) survives only as the op-payload breadcrumb and as the write made by the `sql_only` fallback, which has no engine to project from (see [sql-only-convergence.md](sql-only-convergence.md)); boot replay does not re-apply that op, so the rank stands. SQL sibling order is therefore a deterministic function of the converged CRDT tree, not an independently-merged scalar. The `i64` `FIELD_POSITION` meta is written only on the legacy op-replay path.
- `edit_block` (content) → `LoroText` character-level CRDT merge (the block's `content` meta).
- `set_property`, `delete_property` → `LoroMap` per-key writes, storing each value with its **native type** (`LoroValue::Double` / `Bool` / `String`, and a plain `LoroValue::List` of strings and numbers for a list, #6741) so engine→SQL re-projection is type-lossless. A list is one value in its slot, never a container: concurrent writes of one block's list resolve by the same per-key LWW, the later one whole. The projection reads a string as its key's declared type reads it (`loro::coerce::coerce`, #5841): one the type does not take (anything but `true` or `false` under a boolean, a non-date under a date, a non-number or non-finite number under a number) is kept in `value_text`, out of the column the type's readers read (#6206). A native number or boolean keeps its own column whatever the type.
- `add_page_alias`, `remove_page_alias` → per-page `LoroMap` under the `page_aliases` root, keyed by the alias trimmed and ASCII-lowercased (the fold `COLLATE NOCASE` compares with; value = the alias as written), so concurrent adds of one alias converge to one entry and an add races a remove by per-key LWW (#5387). The per-page map is a mergeable child (`ensure_mergeable_map`), so two devices giving a page its first alias share one container rather than one hiding the other's.
- `set_property_def` → the space's `property_definitions` root, one plain map value `{value_type, options}` per declared key (with `multiple: true` on a definition that holds a list, #6741, and `description` on one the user described) and no container, so concurrent edits of one key converge to one whole definition by per-key LWW (#5841). The import projects each key the diff names and, when a definition moves a key's string values to another `block_properties` column, re-types the space's values under it from the engine. The built-ins are code constants and never in the root.
- `rename_property_key`, `rename_property_option`, `rewrite_properties` → the same `block_properties` and `property_definitions` roots, so they need no format bump: a rename moves each block's value, and the definition, to the new key where it is absent, in one commit; an option rename sets each block's value equal to the old name to the new one and swaps the name in the options, in one commit. Replaying an option rename also renames a later local write of the old name, which that write's own replay, after it, puts back; a peer's value imported between the op and a crash is renamed and syncs as an ordinary write; a rewrite's writes land in one commit (#5841), a type change's among them, and a receiver re-types the key's other values in its definitions pass.
- `add_tag`, `remove_tag` → per-block `LoroMap` keyed by the tag's **normalized name** (`tag_norm::normalize_tag_name`; value = the `tag_id` ULID), so concurrent adds of the same tag converge to one entry by per-key LWW. Older docs may still hold a legacy `LoroList` of tag_ids in the slot, kept in place with read-side dedupe and remove-ALL-occurrences semantics.

Concurrent writes from multiple devices converge automatically and deterministically: same inputs → identical final state on every replica. No DAG walk. No resolver. **No user-visible conflict surface.** For the tree, concurrent reparents **and reorders** converge via the move-CRDT (the tree owns sibling rank — SQL `position` is then re-derived from it, see above); for scalar/property/`deleted_at` writes, Loro's internal Lamport ordering picks the winner for concurrent writes to the same `(block_id, key)`; the per-peer monotonic counter is the tiebreaker for same-device replays.

**The block hierarchy is the only mergeable structure that owns its own ordering invariant.** The SQL `parent_id` / `position` / `page_id` columns are *derived* from the engine tree (`parent_id` = the tree parent's `block_id`; `position` = a dense 1-based rank re-derived from the tree's fractional-index child order; `page_id` is a pure SQL/app derivation). Validation, the built-in definitions, and the soft-delete descendant cascade stay in the app + SQL layer — the engine stores only the per-block seed, and each space's own definitions (#5841).

**Who owns sibling order, layer by layer.** Three layers hold an ordering, and each is *derived* from the one below it — none merges positions independently. The engine tree's fractional index is the **merge truth** (concurrent reorders converge here). The SQL `position` dense rank is the **query truth**, re-projected from the engine's child order on every affected parent. The frontend's per-page `blocks` array is the **render truth** between loads: optimistic reorders splice the array and compute target slots from *array order* — the frontend never compares or arithmetics stored `(position, id)` keys to decide placement — and any structural mutation reloads the array from the backend's dense rank. Keeping the derivation strictly one-directional is what lets each layer stay simple: two layers disagreeing about order can only be a stale-derivation bug, never a merge conflict.

**Attachment metadata is in the engine; the bytes are not** (#5608). `add_attachment`, `rename_attachment` and `delete_attachment` write a per-block mergeable `LoroMap` under the `block_attachments` root, keyed by attachment id, whose entry is a mergeable map of the op's fields (`filename`, `mime_type`, `fs_path`, `size_bytes`, `created_at`, optional `content_hash`). Every field merges last-writer-wins on its own. A delete stamps `deleted_at` and never removes the key: deleting a key only hides a mergeable child, which the next `ensure_mergeable_map` resurfaces whole, so a key delete racing an add would bring the attachment back. An add clears a tombstone the device can see and otherwise leaves `deleted_at` alone, so a concurrent backfill never outvotes a delete, and an undo's re-add does. The import projection writes the `attachments` rows from these entries ahead of the session's file phase, which then requests the bytes; an existing row keeps its device-local `fs_path` and `content_hash`. The add op carries `content_hash` (#5728), so a peer's row has it: the file phase links bytes the device already holds instead of requesting them, and refuses an offer of other bytes. The integrity check in Settings › App health compares the `attachments` rows with these entries (`reconciliation_oracle::reconcile_engine`). The bytes stay in the filesystem and travel in the sync file phase.

**`block_links` and similar caches are also out-of-engine.** They are derived state, re-parsed from `blocks.content` by the materializer post-commit.

**`device_id → Loro PeerID` mapping.** `loro::peer_id_from_device_id` hashes the device id via `xxh3_64` for cross-toolchain stability. Changing the hash is a wire-format change (the engine state in `loro_doc_state` is keyed by `PeerID`, so the mapping must be deterministic).

## Loro state persistence

Per-space Loro state is persisted in `loro_doc_state` (migration 0052) as the encoded `LoroDoc` snapshot. The engine is updated **eagerly on every apply path**: the live local command path routes each op through `apply_op_projected` (`src-tauri/agaric-engine/src/apply/kernel.rs`) inside its own `CommandTx` — the same function boot replay and remote-sync apply run — applying the op to the per-space engine *and* the SQL projection in one transaction (the paths differ only in whether they advance the apply cursor; see [data-and-events.md](data-and-events.md) "Apply-cursor semantics"). Engine freshness therefore tracks local writes live; boot builds each engine from its saved rows and replays no op, and the boot that does replay (below) re-applies only the ops committed after the last snapshot pass. Post-commit, `commit_and_dispatch` enqueues background SQL cache-rebuild work; the cascade of a delete, a restore or a purge over its cohort is written to the engine before the commit, in the op's transaction (#6521). The engine serialises its state via `LoroEngine::export_snapshot` when a snapshot pass folds a space's delta rows into its `loro_doc_state` row: `loro::snapshot::compact_when_due` (every five minutes, on exit and on a mobile suspend) runs one once a space's rows reach `DELTA_COMPACTION_BYTES`, and op-log compaction runs one first (#6521, #6518).

**Deltas (#6521).** A snapshot pass saves a space some time after the write, so a write is in SQL and the op log before it is in `loro_doc_state`. `loro_doc_delta` (migration 0132) holds what each write added to an engine, committed with the write (`src-tauri/agaric-engine/src/loro/delta.rs`):

- A transaction that writes an engine (`CommandTx`, the materializer's `apply_op` and its batch and replay twin) exports, at commit, each engine's Loro update since the transaction first touched it, from the checkpoint the rollback log already holds, and inserts it in that transaction. A failed export or insert fails the transaction and rewinds the engine.
- The cascade of a delete, a restore, a purge or a move's re-derived tombstones over its cohort is in that transaction too: the apply kernel (`apply_op_tx`, through `dispatch_cohorts`) and the batch delete, restore and purge commands write it to the engine before they commit. The op's row holds it, and a failed save leaves neither the op nor its cascade.
- One engine write still follows a commit: the tombstones a sync import's projection swept (`fan_out_swept_tombstones`) run under the write lock in a transaction of their own that saves their delta, and only for the blocks SQL still holds deleted under that lock. A kill between the two leaves those blocks deleted in SQL and live in the engine until `mirror_sql_tombstones_onto_engine` writes the tombstones before the next export. When the delta cannot be saved the tombstones stay in the engine, and no row holds them until the full pass that failure asks for (`LoroEngineRegistry::owe_full_pass`, below) saves the space.
- A sync import writes the engine before its projection transaction opens. What it added is exported under the engine lock (`LoroEngine::capturing_delta`) and saved in the projection transaction that clears its `loro_sync_inbox` slot, or on its own when that transaction does not commit. Both saves happen after the engine lock was released, so they write the row only while the space's engine still holds every op in it (`delta::insert_held_delta`): a purge that evicted the engine or a rollback that rewound it past the import leaves a row built on nothing. The export's format stamp, the tombstones `mirror_sql_tombstones_onto_engine` writes and the sibling-order migration a boot rehydrate can append are saved the same way.
- A snapshot pass deletes the rows its `loro_doc_state` row covers in the transaction that writes that row; the purge of a space deletes its rows with its snapshot. The purge evicts the space's engine before it commits, and its rollback log holds the engine: a purge that does not commit puts it back (`RevertLog::record_eviction`).
- A delta that could not be saved, and a commit that cleared the saved-rows marker, each owe a full pass: the next compaction check exports every engine and deletes every row up to the head it read, so the rows stand for the engines again whatever was missing from them.

A space's saved engine is therefore its snapshot, its `loro_doc_delta` rows, and any blob `loro_sync_inbox` or `loro_sync_quarantine` still holds for it. The test oracle `delta::saved_engine_divergences` rebuilds every engine from its saved rows and compares it with the live one, and the shared `settle` test helper runs it, so an engine write that saves no row turns a test red.

**Boot reads them.** `rehydrate_registry` builds each engine from its snapshot and its rows (`LoroEngine::import_saved_rows`: the snapshot, then the rows as one batch, since a row can depend on a later one), and a space no pass has saved yet from its rows alone. It then marks each space it built from rows dirty, so the next pass writes it. Boot recovery applies no op; a leftover inbox blob is imported and projected as before. Three outcomes are not a boot from saved rows:

- A snapshot or a row that will not import stops boot with the dialog (#6525), and nothing is deleted.
- Rows that leave changes pending depend on an engine write no row holds (a swept-tombstone fan-out or an import whose own save failed, or a kill during a sync import's projection after a local write on the same space). Boot first looks for the missing write among the blobs `loro_sync_inbox` and `loro_sync_quarantine` hold for the space (a kill after an import reached the engine and before its projection committed leaves it there), imports the ones the rows are built on and saves each as a row (`snapshot::import_with_inbound_blobs`). When changes are still pending the engine would lack that write and every later one of its peer, so boot logs an error, discards every row and replays the op log instead. The snapshots are imported before the rows are deleted, so an unreadable one still stops boot with every row in place.
- Without the `loro.boots_from_saved_rows` marker boot replays the op log, as it did before the rows were read. [data-and-events.md](data-and-events.md) § Apply-cursor semantics lists when the marker is absent.

The replay boot deletes the rows before it writes an engine (`delta::start_replay_boot`): a replayed op is a new engine write under the op ids a row already holds, so kept rows would rebuild another state under an equal version.

A snapshot pass exports with no lock held, so an export can hold the write of a transaction that is still open. A pass during which any engine was rewound commits nothing (`LoroEngineRegistry::no_rewind_since`): its row would keep the rolled-back write under op ids the next commit reuses, and a boot from that row and the later write's delta would drop the committed write.

There are two materialization targets: the SQL primary state (`blocks`, `block_properties`, `block_tags`, …) and the Loro engine state. A local op writes both in one transaction; sync envelopes carry the Loro state, never the SQL projection, which the receiver projects from its engine.

**Engine format version + migration.** The engine has a format version (`loro::engine::ENGINE_FORMAT_VERSION` = 9). Version 1 was the legacy flat-`LoroMap` block model; version 2 is the `LoroTree` hierarchy; version 3 adds the `page_aliases` root (#5387); version 4 adds the `block_attachments` root (#5608); version 5 keeps the doc and changes how sync carries its bytes (#5761); version 6 adds the per-space `property_definitions` root (#5841); version 7 lets a property slot hold a list and a definition be `multiple` (#6741), which a version-6 build fails to read; version 8 lets a definition be `datetime` (#6758), which an older build's `property_definitions` cannot project; version 9 lets a definition carry a `description`, which an older build would drop when it rewrites the definition. The sync handshake turns away a peer on another version, which would carry state one side cannot project or bytes it cannot read. A persisted version-2 to -8 snapshot imports as is: a version-4 doc is a version-5 doc, a version-6 doc is a version-7 doc that holds no list, a version-7 doc is a version-8 doc with no `datetime` definition, a version-8 doc is a version-9 doc with no description, the others lack only the later roots, and the boot backfills (`repair_page_aliases`, `hydrate_attachments_into_engine`, `repair_property_definitions`) bring the engine up to the rows written before them. A v1 snapshot is **rejected loudly** at import (`reject_legacy_v1_snapshot`, `src-tauri/agaric-engine/src/loro/engine/snapshot.rs`), not migrated forward, and a snapshot stamped with a newer format than this build supports is likewise rejected (`reject_unknown_format_version`). At boot, a snapshot that fails to import, for these reasons or any other, stops boot with a dialog (`rehydrate_registry`, #6525): skipping the space would let its next save replace the blob with a near-empty one. A v1 vault must first be opened with a pre-#332 build, which migrates it forward.

**Cross-format handshake gate.** Two peers on different engine formats are kept from merging raw bytes primarily by the sync handshake, not just receiver-side import rejection: `HeadExchange` carries `engine_format_version`, and the responder rejects a non-zero mismatched peer up front (`SyncState::Failed`) before any raw-byte Loro merge (`sync_protocol/session_state_machine.rs`). A legacy peer that omits the field (value `0`) falls through to the import-time guards above as the fallback.

## Op-log compaction

A maintenance job (`op_log_compact`, 24 h cadence; it waits up to
`IDLE_JOB_GRACE`, an hour, for the app to go to the background) deletes every
op older than `DEFAULT_RETENTION_DAYS` (90), bounded by the per-device frontier (`{device_id → MAX(seq)}`) it read in
its own `DEFERRED` read transaction. The purge commits in one
`BEGIN IMMEDIATE` transaction together with the `materializer_apply_cursor`
clamp that keeps a purged-to-empty log from reading as an impossible state at
the next boot.

The purge also deletes ops above the apply cursor, the ones a replay boot
restores an engine from, so both triggers (the job and the History card's
`compact_op_log_cmd`) run a snapshot pass first through
`save_engines_then_compact`. A pass that left a dirty engine unwritten purges
nothing and reports the failure: those ops are then all that boot can restore
that engine from (#6518).

The purge earns its keep: per op, `op_log` (JSON payload, blake3 hash,
per-row timestamps) is materially larger than the Loro copy of the same edit,
so it is the dominant term in vault growth. It does not *bound* growth:
`loro_doc_state` is ungoverned and grows forever (sizes in
[operations.md](operations.md#loro-engine-cost-6563)).

**What compaction costs the user.** Undo and page history go dark on ops older
than the window.

The `compaction_watermark` table (migration 0116) is **retained but dead**:
nothing writes or reads it, and migrations are append-only, so it stays until a
migration retires it.

### There is no snapshot blob (#4699)

Compaction used to build a zstd-CBOR dump of the derived SQL tables into
`log_snapshots` on every tick, and `apply_snapshot` could restore one over a
wiped database. Both are gone. Three reasons, each sufficient:

- **Nothing read it.** Sync catch-up sends Loro snapshots the receiver
  *merges*, so the blob had no production reader.
- **It duplicated the derived view, not the truth.** It dumped `blocks`,
  `block_tags`, `block_properties`, … and never `loro_doc_state` — so it was a
  second, staler, partial copy of exactly what `db/recovery/engine.rs` reprojects from
  the merge truth on demand.
- **It cost memory where there is least of it.** Collecting every derived row
  and encoding it buffered the whole vault against Android's ~24 MB release
  heap, on every compaction tick, for an artifact nothing consumed.

Disaster recovery reprojects from the saved engines, `loro_doc_state` and the `loro_doc_delta` rows boot reads (`db/recovery/engine.rs`).

## Crash recovery

`recover_at_boot` (`src-tauri/agaric-sync/src/recovery/boot.rs`) runs once per process (guarded by an `AtomicBool`). The steps, in order:

1. **The ops past the apply cursor.** With the engines built from their saved rows they are applied already, and only their index fan-out is dispatched again. On a replay boot, **replay unmaterialized ops**: walk `op_log WHERE seq > materializer_apply_cursor.materialized_through_seq`; enqueue each row no saved snapshot holds through the materializer foreground queue in chunks of at most `REPLAY_CHUNK_SIZE`, one transaction per chunk; drain via Barrier. Local writes advance the cursor only through the snapshot pass, so this re-applies the local ops committed after the last persisted snapshot — the engine state no snapshot holds.
2. **Leftover sync-inbox slots.** `apply_remote` writes each inbound message to `loro_sync_inbox` before importing it and clears the slot in the projection's transaction; a slot a crash left is imported and projected again (`replay_sync_inbox`), since the op log never carries remote state.
3. **Reconcile drafts.** Walk `block_drafts`; for each row, emit a synthetic `edit_block` op iff no newer op supersedes it (`src-tauri/agaric-sync/src/recovery/draft_recovery.rs`; `recover_single_draft` only ever constructs `OpPayload::EditBlock` — there is no `create_block` synthesis path). A draft whose block is missing or soft-deleted is dropped as orphan noise rather than recreating the block. Supersession is the **#1256 seq-anchor** check: each draft carries `(draft_anchor_device, draft_anchor_seq)` — the local device's op-log high-water seq at save time (migration 0092) — and is superseded iff a block-scoped `edit_block`/`create_block` op exists with `device_id = draft_anchor_device AND seq > draft_anchor_seq`. A seq anchor, not a wall clock, because a backward clock step (NTP correction) could defeat a time comparison. A peer's op never supersedes a draft: the op written back replays the draft's change from its `base_text` on the block's current text, as a save does ([editor-and-content.md § FE / BE authority boundary](editor-and-content.md#fe--be-authority-boundary)), and `flush_draft` and `flush_all_drafts` write through the same `draft::write_draft_in_tx`. A draft's row is deleted once it is recovered or found superseded or orphaned; one whose recovery failed is kept for the next boot, since before its op commits it is the only copy of the text.
4. **Attachment hash backfill.** Rows without a `content_hash` get one from their file, best-effort.

Then `refresh_caches_for_recovered_drafts` rebuilds the caches of the blocks step 3 recovered.

Per-draft errors are captured in a `RecoveryReport`; a single corrupt draft does not block boot.

**Materializer is constructed before recovery runs**, then passed by reference into `recover_at_boot`. Recovery's foreground enqueues use the constructed materializer.

### Missing-`blocks`-table rebuild

Separate from `recover_at_boot` above, `init_pools` runs disaster recovery around the migration step (`src-tauri/src/db/pool.rs`, helpers in `src-tauri/src/db/recovery/`):

1. `ensure_blocks_table_exists` **before migrations**: if the `blocks` table is missing (a partial blocks-rebuild migration DROP that was not rolled back, or external corruption), recreate it empty in its head shape and arm the `engine_reproject_pending` marker in the same transaction. A vault older than migration 0089, or one with no engine snapshot and no `loro_doc_delta` row boot reads, is refused with a boot error that says to open it once with Agaric 1.0.10, whose op-log replay rebuilds it.
2. `reproject_blocks_from_engine` after migrations: upserts every block, property, tag, page alias and attachment row out of the saved per-space Loro engines, each space's own block first so its `is_space` row registers the space before its pages are stamped into it, then rebuilds the visibility-critical caches (`blocks.page_id`, `fts_blocks`, tag inheritance) that the live sync path would normally rebuild via the materializer (which does not exist yet at `init_pools` time). A Personal or Work doc saved before its space block joined it gets the block from its fixed genesis, as every device's doc does. A block no doc holds (one whose ops all took a SQL-only fallback) is not rebuilt.

Step 2 runs on this boot's recovery signal or on the persisted marker, which it clears only when every space and block projected, so a crash or a skipped space retries on the next boot. Step 2 builds each engine as the boot that follows does (`loro::snapshot::load_saved_rows`). With the `loro.boots_from_saved_rows` marker that is the snapshot and its `loro_doc_delta` rows, which hold every engine write, a peer's included, and the marker stays. Without it, or when a space's rows leave changes pending, it is the snapshot alone: step 2 clears the marker, and the replay boot that follows brings back the local ops past the snapshot from the op log.

The three-truths boundary is what this encodes: **op log = audit truth, Loro engine = state truth, SQL = query truth**; only the engine can rebuild whole synced state (`a_lost_blocks_table_comes_back_with_its_spaces_7457`).

## What's intentionally NOT crash-safe

- A commit is not synced to disk when it is made (`synchronous=NORMAL`), so a power cut or an OS crash, though not an app crash, can roll back a device's last commits. Sync makes them durable before it sends them (#6524), so what is lost is only what no paired device had received ([`data-and-events.md` § Database](data-and-events.md#database)).
- Filesystem-level encryption is the user's responsibility (no SQLCipher; rejected for the overhead and key-management complexity — the SQLite DB lives where the OS encrypts the user's home directory).
- File attachments stored on disk are recovered via OS file system, not via op log replay. A torn write on a 1 GB video file is the OS's problem.
- The derived views (`fts_blocks` and the caches) are rebuilt after the commit they derive from, not in it. Boot compares them with their source only for three coarse signs (`boot_cache_gating` in `src-tauri/src/lib.rs`): an empty `fts_blocks` or `block_tag_refs` over content that would fill it, and a `pages_cache` row that is missing, unfilled or in another space than its page. Beyond those it reruns what is recorded as owed: the rows in `materializer_retry_queue` (a task that failed or was shed, and the rebuilds an inbound sync's projection seeds in its own transaction, `seed_inbound_sync_rebuilds_tx`), and each vault-wide rebuild whose current version is not recorded in `app_settings` (`derivations`: a full FTS rebuild that was cut short leaves its `start_rebuild` mark there, and `forget` removes the record for the FTS and link passes of an import too large to seed per block).
