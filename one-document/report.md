## 3. The design as it is in the code

Read in the checkout of #7884, unless "main" is said. Terms used from here on:

- **Document**: a Loro document, the structure that can merge two devices' work without a server. Agaric has one per space, held in memory by an *engine* (`LoroEngine`, kept in `LoroEngineRegistry`).
- **Rows**: the SQLite tables that every screen reads.
- **Projection**: the code that turns the state of a document into rows.
- **Op log**: the table `op_log`, one typed entry per command, with the value it replaced.
- **Pull**: one sync session. Sessions only pull; each device pulls from the other.
- **Carry**: the machinery of #7775/#7884 that re-applies a device's own writes to the new copy of a moved page.

### 3.1 The documents describe it as three truths

`docs/architecture/data-and-events.md` calls the op log the audit truth, the engine the state truth and SQL the query truth. In the code there are more places that hold something nobody else can rebuild, or a copy that must agree with another:

| # | Place | Holds | Written by | When it is written | Must agree with |
|---|---|---|---|---|---|
| 1 | `op_log`, own entries | history, prior values for undo | every command | in the command's transaction | 3, 8 |
| 2 | `op_log`, `is_replicated = 1` | other devices' history, for reading only | the session (`OpLogBatch`) | during a pull | the other device |
| 3 | engines in memory, one per space | the merged state | commands, imports, undo, repairs, the sweep, recovery: 51 functions outside `loro/engine/` call an engine mutator, about 45 of them real writers | **outside** the SQL transaction, before or after the rows depending on the path (3.2) | 4+5, 8 |
| 4 | `loro_doc_state` | last saved document and the op number it covers | the save pass (`snapshot_dirty_engines`) | on a timer and at some events | 1, 3, 5 |
| 5 | `loro_doc_delta` | what was written since 4 | `CommandTx`, imports | in the transaction of the write | 3, 4 |
| 6 | `loro_sync_inbox` | received bytes not yet turned into rows | `apply_remote` | its own transaction, before the import | 3, 8 |
| 7 | `loro_sync_quarantine` | received bytes that could not be applied | the boot replay | at start | 3 |
| 8 | the base rows: `blocks`, `block_properties`, `block_tags`, `attachments`, `page_aliases`, `property_definitions` | the notes as every screen reads them | `blocks` 43 functions, `block_properties` 14, `attachments` 11, `block_tags` 10, `page_aliases` 7 | in the command's or import's transaction | 3 |
| 9 | parts of the base rows that SQL decides and then writes **back** into the documents | which blocks below a deleted one are deleted, and when | `fan_out_swept_tombstones`, `mirror_swept_cohort_into_engine`, `mirror_sql_tombstones_onto_engine` | after the commit, or before the next send | 3 |
| 10 | the derived tables and columns: `block_links`, `block_links_unresolved`, `block_tag_refs`, `block_tag_inherited`, `page_link_cache`, `pages_cache`, `tags_cache`, `agenda_cache`, `projected_agenda_cache`, `fts_blocks`, `blocks.page_id`, `blocks.space_id`, `blocks.position` | search, lists, links, agenda | each writer's own list of what to refresh | partly in the transaction, partly by a queue later | 8 |
| 11 | `sync_deferred_purges`, with the new column `writes` | blocks that left one document and were not yet seen in another, and what this device wrote on them | each document's import; commands on such a block | per document | 3, 8 |
| 12 | `materializer_apply_cursor`, `materializer_retry_queue` | how far the op log was applied; what has to be done again | commands, the queue, the start-up code | mixed | 1, 8, 10 |
| 13 | `app_settings`: `loro.boots_from_saved_rows`, `loro.peer_id_epoch` | which start-up path is safe; which writer id to use | `CommandTx`, the save pass, start-up, restore | mixed | 3, 4, 5 |
| 14 | `peer_refs` | per peer: what it has, when it last synced | the session | per session | the other device |
| 15 | files on disk, `attachment_blobs` | the bytes | the file phase, the garbage collector | outside any transaction | 8 |
| 16 | the open editor, the page stores, the undo stack | the text being typed, the list on screen | the frontend | on focus, blur, events | 8 |

Rows 3 to 13 are the subject of categories 1, 2, 4, 5 and 9 of section 2.

### 3.2 The order of writes depends on who writes

| Path | Order | If the second half fails |
|---|---|---|
| one command through the op kernel (`apply_op_projected`) | engine, then rows from the engine's answer, same SQL transaction | transaction rolls back, `RevertLog` rewinds the engine |
| delete, restore, purge of several blocks (`delete_blocks_by_ids_inner`, `restore_roots`, `purge_roots`) | op log and rows by an SQL cascade, then engine fan-out | the delete and purge fan-outs return no error; the integrity check would show it |
| undo, redo, revert (`apply_reverse_in_tx`, `drive_reverse_engine`) | rows, then engine | an unresolved space is logged as "SQL reversed without engine convergence" and the command succeeds |
| move to another space (`move_into_space_doc`) | rows, then delete in the old document, then create in the new one **from the rows** | rolls back |
| block without a document (`sql_only.rs`) | rows only | the block "stops syncing" until a repair at start |
| recovery of a draft | op and rows commit, the engine follows through the queue | needs the replay at the next start |
| import of a peer's changes (`import_and_project_saving`) | engine, then rows, then two more engine writes **after** the commit | inbox replay at the next start |

So the same question, "is this change in the document?", has seven answers. The type system knows none of them: any function that holds a connection can write `blocks`, and nothing asks whether an engine was written too. The hook `scripts/check-table-ownership.mjs` counts writers per crate, not per meaning.

### 3.3 How many ways the same thing is done

- **Delete a block**: at least 8 implementations. `apply_delete_block_via_loro`, `apply_delete_block_sql_only`, `delete_blocks_by_ids_inner`, `apply_reverse_delete_block`, `cascade_soft_delete_subtree`, `soft_delete_block`, `sweep_move_under_tombstoned_ancestor`, `reproject_block_deleted_at_from_engine`.
- **Purge**: at least 5. `purge_block_sql_cascade`, `purge_subtree_tables`, `project_purge_block_to_sql`, `project_purge_blocks_to_sql`, `prune_subtree_from_space_doc`.
- **Which document holds this block**: at least 10 resolvers over about 75 call sites. `resolve_block_space`, `resolve_soft_deleted_block_space`, `resolve_doc_space`, `resolve_op_space`, `doc_with`, `spaces_containing`, `copies_of`, `docs_that_had`, `resolve_attachment_doc`, `replayed_cascade_space`.
- **Rows from a change**: two families in `loro/projection.rs`. `project_*` (about a dozen functions) applies the *op*; `reproject_*` (6 functions) copies the *state of the document*. Local commands use the first, imports the second. The second alone would serve both, because the engine is written first in the op kernel.
- `src/bulk_equivalence/` (2,402 lines) exists only to prove that two of these implementations agree.

### 3.4 A move between spaces, step by step

`SetProperty(space)` is one op. In the documents it is: copy the rows of the page and everything under it into new nodes of the new document (`hydrate_page_subtree_into_engine`), delete the old nodes (`prune_subtree_from_space_doc`, a hard delete that hides whatever another device still writes there), and stamp the time.

After that the vault contains two nodes for one block id, in two documents that know nothing of each other. What a tree CRDT would do by itself is now done by hand, by these rules, each with its own code:

1. Two devices moved it to the same space: keep the smallest node id, append the text of the other (`merge_twin_nodes`, `carry_text_to_replacing_nodes`).
2. To different spaces: compare wall clocks (`moved_at`, `keep_latest_moves`).
3. Another device wrote on the old copy: read its own operations out of the old document's history, decide which are still newer than what the move saw, and write them again on the new copy (`unseen.rs`, `carry_writes.rs`).
4. The new copy has not arrived: keep the old rows on screen, write new commands to rows and to a JSON list (`awaiting_move.rs`, `sync_deferred_purges.writes`).
5. It never arrives: rescue what was written into a page in the Trash (`deferred_keep.rs`).
6. Only "the device that wrote it, and … no other" may carry a write, or it is applied twice.

`docs/session-log/session-5291` lists about 18 rules of this kind "most of them found by the random test and not by thinking". This is a second replication protocol, written by hand, on top of the one Loro provides.

By my count (script `notes/crossdoc.py`, production lines with comments), **about 4,700 lines exist only because one vault is several documents**, about 2,200 of them new in #7884. About 1,300 more exist because a block can be without a document. The sync, engine, apply, undo, recovery and repair code is about 50,000 lines in all.

### 3.5 The state machines nobody drew

Only the session has a written one (`session_state_machine.rs`: Idle, ExchangingHeads, StreamingOps, ApplyingOps, Complete, with ResetRequired and Failed). The others are spread over flags and rows:

1. **A received change**: written to the inbox, imported, cleared, or kept, tried again at start alone, quarantined, let in again.
2. **A block that left a document**: deferred, given writes, carried, rescued to the Trash, or swept. It waits for the *last* session in flight to end well.
3. **A block awaiting its move**: on screen and editable, without a node in any document.
4. **An engine's debts**: `owe_full_pass`, `rewound_past_an_import`, open checkpoints, dirty marks, `marker_cleared`, `boot_left_ops_out`, `no_rewind_since`.
5. **The way the app starts**: from saved rows; from saved rows plus the inbox; or by replaying the op log. Which one is safe is one row in `app_settings`.
6. **A queue entry**: waiting, leased, applied, replaced by a later write (four different tests for that), given up.
7. **A page being created**: exists without a space between two ops, so without a document.
8. **A deletion**: a set of blocks held together only by an equal millisecond timestamp.
9. **A draft**: on disk, flushed as an op, applied, removed.
10. **A file**: row, link, wanted, received, unused, deleted, inside the undo window or not.
11. **A peer**: discovered, asked, proved, pinned, backed off, on another format.
12. **A device's writer id**: current, rewound, replaced (`loro.peer_id_epoch`), forked.

### 3.6 What the code relies on and nothing enforces

1. Every live block is in exactly one document, once. Checked only when the user runs the integrity check (`engine.blocks.copies`).
2. The rows equal the projection of the documents. Checked only there, and for deleted blocks before a send.
3. Whoever writes a base row also writes the document. No type, no test over all writers.
4. The document that a command picks is the one that holds the block. No type; wrong picks were the cause of #5630, #5647, #7851, #7789 and three faults inside #7884.
5. All blocks of one deletion carry the same millisecond, and no two deletions share one.
6. A document's history is complete. The carry reads its own old operations, so trimming history would break it.
7. No operation id is ever used twice, across crashes, restores and rewinds (#792, #7065, #7107, #7475).
8. The order in which documents arrive makes no difference *after* the sweep. Before it, it does.
9. Two devices' clocks are close enough for `moved_at`.
10. Each writer names every derived table, and every open screen, that its change can affect.

### 3.7 What a session that is cut off leaves behind

A pull imports one document at a time, and each import commits its rows. The clean-up that makes the documents agree with each other (`sweep_deferred_purges_if_last`) runs only when a session ends well and no other is in flight. So after a cut-off session, and with phones that is a normal session:

- a moved page can be on screen in its old form, its new form, or not at all, depending on which document came first;
- its blocks are in no document, so a command on them writes rows and a JSON note only;
- references and tags to blocks of a later document are missing;
- `sync_deferred_purges` keeps its rows until a later pull completes. All of this survives a restart.

#7884 lists three open faults of this kind ("the page can show the other device's copy", "an undone change returns", "a block emptied from the Trash comes back").

### 3.8 Format, saved state, restart

- `ENGINE_FORMAT_VERSION` is 10. Devices with different versions refuse to sync, so each bump makes the user update all devices together. There were nine bumps in seven months, four of them since mid-November (releases 0.25.0, 0.26.0, 1.0.x, and `main`). The last release, 1.0.12 of December 21, is on 9 and `main` is on 10, so **1.1.0 forces such an update already**, with or without #7884.
- Loro never forgets: `loro_doc_state` grows with every edit ever made. Trimming is possible in Loro only below a point that every device has passed; nothing in Agaric computes that point yet, although `peer_refs` has the data.
- The start-up path that replays the op log exists beside the one that loads the saved documents. It is documented to lose what a peer sent since the last save, and it can apply an op twice. Since the delta rows (first released in 0.24.0, November 14) it is an exception: for a vault last opened by an older version, or after a failure that cleared the marker `loro.boots_from_saved_rows`.

### 3.9 How many mechanisms only repair another part

Appendix B lists 38: **15 because the vault is several documents, 11 because document and rows are two stores without a common commit, 4 because a purge destroys what another device may still be writing, 5 because derived data is patched, 3 because of history**. A repair that runs at start or after a sync is not wrong in itself. But it means that the state between the fault and the repair is a legal state, and every other function has to live with it.

### 5.2 Root 1: the document is cut along a line that people move content across

A CRDT can merge two changes when both are changes to the same document. Agaric decides *which document* a page lives in by a field the user can edit: the space. So "change this field" turns into "delete here, create there", the one thing a CRDT cannot merge (sections 3.4 and 4.1). Everything in group C3 follows from that, and so do 14 bugs in other groups.

The original plan (issue PEND-09, May 2026) gave one reason for a document per space: "matches the existing `spaces` partitioning" and one global document "would couple all spaces' op streams together unnecessarily". It did not mention moves, and the module comment of `registry.rs` still says "Cross-space ops are impossible by construction". Since then nothing has made use of the split:

- all spaces go to all devices; there is no choice per device (`HeadExchange` lists every space);
- all documents are loaded at start (`rehydrate_registry`) and kept in memory;
- a space is a filter on what the user sees, not a boundary of trust or of sharing.

So the split costs about 4,700 lines and 41 recorded bugs, and buys: smaller locks (a long import blocks typing only in its own space), a smaller unit for a full export, and the *option* to give a device only some spaces, which is not planned anywhere I could find. (The task I was given speaks of "per-space documents that need not all be on each device". In the code and the issues that is not so today. If it is a wish, it changes the answer; see decision 3.)

### 5.4 Root 3: "delete for good" is a real delete in a system where another device may still be writing

Emptying the Trash removes the nodes from the document (`tree.delete`). What another device wrote on them before it heard of it merges perfectly and is invisible. My model shows how often: with a hard delete, 361 of 5,000 random two-device histories lost text that nobody had thrown away; with a mark that says "gone, as far as I had seen it" none did (6.1, experiment 5). The app repairs this afterwards with `keep.rs` and `deferred_keep.rs`, and the repair has gaps of its own (6.1, E1 and R1). R1 is a loss by rule: a block dragged onto such a page is gone everywhere. Kleppmann, Weidner, Evolu and Actual Budget all separate the decision to delete from the clean-up, and Kleppmann gives the condition for the clean-up: every device has heard (4.3).

The same shape in small: a deletion is recognized by an equal millisecond, and the marks of the blocks below it are computed in SQL and written back into the document. So a *derived* fact lives in the shared state and can be older than it (#4390, #6565, #6772, #6785, #7607b; E2 and E5 in 6.1).

## 6. What I ran, and attacks on my own conclusions

### 6.1 Experiments

All programs are in this folder (`exp/`, `notes/`); nothing was changed in the two checkouts. "Lost" always means the strict check: after all devices have synced, some typed word is gone or there twice, a value on screen does not come from a write that no later write had seen, a block is missing or doubled, or two devices, or the rows and the document, disagree.

**Experiment 1. A small model with Loro itself, same document structure as Agaric, without any repair code** (`exp/onedoc`).

| Design | Random histories | With a loss |
|---|---|---|
| document per space, no moves | 3,000 | 0 |
| document per space, a move is delete and copy | 3,000 | 1,295 (43 %) |
| one document, the space is a value on the page, no moves | 20,000 | 0 |
| one document, moves, two devices | 20,000 | 0 |
| one document, moves, three devices | 20,000 | 0 |

**Experiment 2. The real code of the app** (`notes/arch_probe_final.rs`). Real commands, real SQLite, real import, two or three devices, syncs cut off after some of the spaces. The middle column is #7884 as it stands. The right column is the same code with one document (experiment 3). Both columns ran the same histories.

| Random histories | Number | #7884: a document per space | the same code, one document |
|---|---|---|---|
| **Nothing moves to another space** | | | |
| two devices: typing, properties, tags, new blocks, drags, Trash, undo, cut-off syncs, killed apps | 600 | 0 | 0 |
| the same with three devices | 300 | 0 | 0 |
| two devices, also with "delete for good" | 600 | 1 (0.2 %) | 1 (0.2 %) |
| three devices, also with "delete for good" | 300 | 4 (1.3 %) | 3 (1.0 %) |
| **Pages move to another space** | | | |
| two devices, one moves pages, the other writes | 600 | 3 (0.5 %) | 0 |
| two devices, both move and write | 500 | 18 (3.6 %) | 0 |
| two devices, both move, and everything above | 400 | 13 (3.2 %) | 1 (0.2 %) |
| three devices, all move and write | 300 | 25 (8.3 %) | 1 (0.3 %) |

Of the 59 histories with moves in which #7884 loses something, 20 follow rules that it writes down. In 18 both devices typed in one block, and the text of the device that moved the page goes. In 2 a page deleted for good comes back because the other device had moved it. **The other 39 (2.2 % of 1,800) follow no rule, and in 17 of them only one device moves pages**, the case #7884 was written for. (Sorted by hand from the shortened histories; the list is `notes/losses_7884.tsv`.) In fairness: #7884 does not claim to be complete. It lists nine points under "Known, next", and some of the 39 are of those kinds: three devices that each move or change the page at once, and a drag off a page that goes away and comes back.

A second set of 1,100 fresh histories with moves, run on the merged `main` in the afternoon: 47 with a loss (4.3 %), with one document none (8.1).

One document has two entries in the rows with moves, and neither comes from a move. One is E2 below. The other is a check in test builds (`assert_dense_positions`) that my prototype trips, because the pages of all spaces are now siblings in one tree. The entries without moves are E1, E2, E5 and R1 below, the same in both designs.

`main` for comparison, on the first 300 histories of each kind:

| Random histories, two devices | Number | `main` | #7884 |
|---|---|---|---|
| one moves pages, the other writes | 300 | 148 (49.3 %) | 1 (0.3 %) |
| both move and write | 300 | 88 (29.3 %) | 12 (4.0 %) |
| nothing moves | 300 | 8 (2.7 %) | 0 |
| nothing moves, also "delete for good" | 300 | 3 (1.0 %) | 0 |

So #7884 repairs nearly all of what `main` loses in moved pages, and an everyday fault besides: on `main`, when two devices delete the same block, or one the block and the other its page, they keep different Trash times for it for good.

Shortened automatically to the fewest steps, losses in the code of #7884 look like this:

| Steps | What is lost |
|---|---|
| A deletes a block. A moves the page. B moves the same page to the same space. | the deletion |
| A types in a block. A moves the page. B moves the same page to the same space. | A's text |
| A sets a tag. A moves the page to one space, B to another. | the tag |
| A sets a property. A moves the page. B moves it elsewhere. | the property |
| A drags a block to another page. B moves the first page away and back. | the drag |
| A moves the page. B types in a block. B's sync is cut off after one document. B types in the block again. | B's first text |
| A moves page 1. B types in block 2. A syncs. B drags block 2 to page 0. A moves page 0. | B's text |
| Both type in one block, and one of them moves the page. | the text of the one who moved it. This is the documented rule of #7884; without a move, both texts are kept |
| Three devices: A moves the page. B and C type in one block. B's sync from A is cut off after two documents. | C's text |

The fifth, sixth and seventh are inside the scope that #7884 set itself: one device moves, the other writes.

**Faults on the everyday path.** The same test without any move between spaces led to six faults that nobody had recorded. Four came out of the random histories with two devices (E1, E3, E4, E6), two out of those with three (E2, E5). I repeated each as a fixed story with two devices (`arch_story` in the probe) and read the code. **All six are on `main` too**; #7884 did not bring them. The worst are at the top.

| | Steps | What the user gets | Cause |
|---|---|---|---|
| E1 | A types in a block (or tags it). B deletes the page; A syncs. B deletes the page for good; A syncs. | On A the page and the block stay in the Trash but are in no document, whatever is synced later; B has nothing. If the user restores the page on A and types on, the next sync takes the page away again and puts the block back into the Trash. | The block should be kept (`keep_in_trash`). That function asks `resolve_block_space` for the space of the page, and `resolve_block_space` answers nothing for a page in the Trash, which this page is by then. A function for that case exists (`resolve_soft_deleted_block_space`). The failure is one line in the log. The project's tests of the rule delete a page and purge it in one go, so there the page is never in the Trash. |
| E2 | A drags a block onto a page. B deletes that page and then syncs from A. A drags the block back off. | The block is in the Trash, although it sits on a live page and nobody deleted it. The maintainer's rule of August 26 (#4204, #4389) says that it stays live. | The import on B marks the block as deleted with the page and writes that mark into the document (`fan_out_swept_tombstones`). Its comment says that every device derives the same marks from the same state. But B's state was not the final one, and the mark travels. |
| E3 | B deletes a page and syncs. A restores it. B syncs, and within five minutes the app on B is killed, the usual end of an app on a phone. (On one device: delete a block, delete its page, restore the block, which brings the page back, kill the app.) | The page is on screen, but search does not find it until it is edited again. | At start `fan_out_replayed_ops` repeats the index work of the last ops. For the old deletion that is `RemoveFtsBlock`, which removes the search row without looking at the block. |
| E4 | One device: drag a block to another page, undo. | The number of blocks in the Pages view is wrong on that page, and with it the "Stub" filter, until something else changes there. | The op kernel recounts both pages after a move (`maintain_pages_cache_counts_after_op`). The undo path (`revert_ops_in_tx` in `commands/history.rs`) does not. The same column was wrong after a restore in June (#342). |
| E5 | B deletes a page. A had added a block there; A syncs and then undoes the adding. | The two devices keep different Trash times for that block for good. Nothing to see until a restore, which goes by that time. | `apply_reverse_delete_block` leaves the rows as they are, because the block already has a mark, and writes the new time into the document only. |
| E6 | B adds a block to a page that A has deleted; both sync. | Nothing visible: a search row stays for a block in the Trash, and search filters it out. | The cascade inside the import (`project_pass_c`) reports the block to the document, not to the list of derived tables to refresh. |

E3, E4 and E6 are root 2 in its purest form: one path did the bookkeeping, another forgot it, or repeated it as a command ("remove the row") where it should have asked the block ("is it in the Trash?"). E1, E2 and E5 are root 3: a real delete under another device's hands, and a derived mark that lives in the shared state.

**And one loss that follows from a rule (R1).** B deletes a page, then deletes it for good. A, not synced yet, drags a block from another page onto it. After the next sync the block is gone on both devices: on no page, not in the Trash, no message, although B never saw it on that page. This is not an oversight. The decision of November 11 on #6561 says that "deleted wins" stays the rule for moves, #6731 lists the case, and two tests expect it (`a_block_only_moved_under_the_purged_page_is_purged_6561` in `keep.rs`, `a_block_dragged_onto_a_page_purged_for_good_goes_with_it_7775` in #7884). But that decision was about text written on the deleted page. Here an old block goes that somebody only tidied away onto it. After a cut-off sync the same drag already ends differently: the block goes back to where it was (`deferred_keep.rs`). I would ask the maintainer again (decision 9).

Four of the six are small. I put repairs for E1, E3, E4 and E6 into my copy of #7884, about 45 lines together, and ran the same 1,800 histories without a move again:

| Histories without a move | Before: unequal or lost / a derived table stale | With the four repairs |
|---|---|---|
| 600, two devices | 0 / 17 | 0 / 0 |
| 300, three devices | 0 / 5 | 0 / 0 |
| 600, two devices, with "delete for good" | 1 / 18 | 0 / 1 |
| 300, three devices, with "delete for good" | 4 / 8 | 2 / 2 |

The two that stay are E2 and E5. The three stale rows are inherited tags of a block in the Trash (`block_tag_inherited`), the same fault as E6 in a table that my repair did not cover.

While I was writing, two pull requests came that repair most of this. #7896 has E1 and E5 (for E5 four lines: a block in the Trash keeps the time it went there). #7897 has E3 and E4, with three production lines more than before, net. I built both and ran the fixed stories and the 53 histories of this table that had failed. **Together they close E1, E3, E4 and E5.** Left are E2, which needs another design (option T), and E6, which no user sees.

**Experiment 3. One document in the real app.** `exp/agaric-7884` is a copy of #7884 in which all spaces share one document and a move writes one value: about 190 added lines, and about as many again for the names and the conversion of an old vault (experiment 4). The repair code for moves is still there and has nothing to do. No history lost anything because of a move, with two and three devices, with and without cut-off syncs and killed apps.

I also ran the project's own tests for moves on it, 127 cases in eight modules, 71 of them from #7884. With a document per space all 127 pass. With one document 110 pass. The other 17:

- 4 expect that of two moves to different spaces the one with the later wall clock wins (see option A, "What gets worse");
- 3 expect "what the device that did not move the page has is kept"; one document keeps both texts;
- 3 expect a half-arrived state that no longer exists;
- 4 look at internals or at states in between;
- 1 imitates an old build that moves by delete and copy;
- 2 are limits of my prototype: property definitions that differ between two spaces, and a nested page that is moved alone keeps its parent in the other space.

None of the 17 loses something a user wrote.

**Experiment 4. Converting existing vaults.** Each device joins its own documents alone, without talking to the other, and all must end with the same history. Two ways:

- *Write today's value again where the join shows another one.* This loses: in the model one of 6,549 changes, in the real code a property or a tag in about 8 of 600 histories. The new write wins against a change that the other device has not sent yet.
- *Give the maps of each old document their own names in the joined document, so that old and new writes never meet, and write nothing.* In the model: 6,000 histories, 3,855 of them with pages moved before the conversion, 6,549 property changes made while the devices were apart: **no loss**. In the real code: 500 histories with moves before and after the conversion and 300 with everything else as well: 17,208 blocks joined, none read differently afterwards, **no loss**.

*Not covered*: a page moved on one device and not yet synced at the moment of the conversion. The instruction to users is one sentence: after your last move of a page, sync all devices once, then update. The conversion can ask for it when `peer_refs` shows that a paired device is behind.

**Experiment 5. "Delete for good" against another device's work** (model with Loro, `exp/onedoc/src/bin/purge.rs`), 5,000 histories each.

| | Two devices | Three devices |
|---|---|---|
| hard delete, histories that lose text nobody had thrown away | 361 | 553 |
| a mark with what the purging device had seen | 0 | 0 |
| pages that stay gone with the mark | 921 | 301 |
| pages kept because another device had written on them | 465 | 713 |
| the same with drags between the pages (R1): hard delete | 229 | 341 |
| with drags: the mark | 0 | 0 |

**Experiment 6. Size and speed of one document** (`exp/onedoc/src/bin/cost.rs`). Loro alone, without SQL, on a server processor and not on a phone. 100,000 blocks with two edits each, each design in a process of its own:

| | one document | three documents (60, 30 and 10 %) |
|---|---|---|
| saved size | 27.6 MB | 27.4 MB |
| load | 76 ms | 76 ms |
| read every block once | 895 ms | 680 ms |
| memory after that | 181 MB | 125 MB |
| one edit in the largest document | 0.6 ms | 0.5 ms |
| import of one edit; of 1,000 edits | 0.1 ms; 38 ms | 0.2 ms; 31 ms |
| save the largest document whole | 87 ms | 51 ms |
| take an engine write back after a failed transaction (`fork_at`, used by `revert_to_frontier`) | 4.5 s | 2.5 s |

Everyday work does not depend on the size of the document. The last line does. It is a rare path, and at 10,000 blocks it takes 0.16 s, but somebody should look at it before A ships.

### 6.2 Attacks

I tried to refute each main claim, in the code, in the bug list, and by running.

**"The merge inside a document is right."**
- *Counter-evidence looked for:* bugs where one document gave two results. Found: C17 (containers created twice, tags keyed by name) and C19 (an operation id used twice). Both are misuse with a known rule, both are fixed.
- *What remains against it:* two devices rewrite the same passage of a block, and afterwards both versions stand there side by side. That is how text CRDTs work; nobody lost anything.
- *Limit:* my histories are short (up to about 25 steps) with six blocks. A fault that needs hundreds of steps would escape.

**"One document removes the move bugs."**
- *Could the losses just move elsewhere?* The prototype still has all other machinery, and the same test ran on it: in 1,800 histories with moves nothing was lost because of one, and in 1,800 without moves it shows the same faults as #7884 and none of its own.
- *Bugs that stay:* links and references across spaces (#5272), nested pages moved alone (#7586f), property definitions that differ between the spaces: a value whose definition the new space does not have must be handled as today. The prototype keys definitions without the space, so this part is **not** solved there.
- *Does it create new ones?* Two that I know: two spaces that each define a property `status` differently now sit in one document and need the space in the key; and two moves made at the same time are decided by Loro's order instead of the wall clock.
- *Did the prototype fail at first?* Yes, and the failures are worth knowing. 11 of the 127 cases failed because `keep_in_trash` looks for a page's space in the list of documents, finds none, writes a warning and leaves the row in no document. One call of `doc_of(space)` repaired it. This is the kind of place step 1 of the way there must find: every use of "space" that means "document".
- *Is it only better because my check fits it?* The check knows nothing about documents. It looks at rows.

**"Do not fix the remaining losses in moved pages."**
- The strongest argument against me: #7884 works. When one device moves pages, `main` loses something in 49 % of the random histories and #7884 in 0.3 % of the same ones. When both do, it is 29 % against 4 %.
- Why I stay with it: the rate for three devices is still 8 %; each new rule has so far uncovered the next; the code that carries unsynced work is by now about 2,200 lines, nearly half of all that exists only for several documents; and the prototype does it with none of it.

**"The four sessions should test the everyday path."**
- Against: nobody has reported a loss there, and in 2,800 histories without "delete for good" my own test found none.
- For: E1 to E6 above, none of them longer than six steps. One leaves the two devices different for good, one puts a live block into the Trash. Of the 26 bugs that a user reported or that showed in a real vault, none is about a moved page. And the probe reaches only a part of everyday use; what it leaves out is in Appendix C.

**"A shared kernel for all writers would have prevented 56 bugs."**
- This is judgement, not a measurement. #2017, #3834, #5240, #6785 show the pattern clearly, and E4 is a fresh one; for about ten of the 56 a careful person could argue. The kernel would also have had bugs of its own, and one bug in one place then hits every path at once. That is the price, and it is also why such a bug is found on the first day.

**"The op-log replay can go."**
- Counter-example looked for: a case where the saved document is behind the op log and nothing else helps. Found in the code: an op whose engine write failed and was parked (`has_parked_apply_ops`), and a rollback after an import. Both exist only because an op may commit without its engine write. As long as recovery of drafts does that, the replay is needed. So C comes after D's step 4, or drafts are fixed first.

**"The document unit was a design error from the start."**
- For it: PEND-09 weighed one document against one per space and did not mention moves.
- Against it: at that time spaces were new and moves were a side feature. It was a reasonable guess that was not looked at again when moves became normal (#2346, July). The error is not the first decision but the 30 repairs after it.

**"355 bugs."** The number depends on how finely one splits. The 355 rows carry 308 different issue or pull request numbers; nine numbers of December alone hold 47 rows. Counted by number, the group "one state in several stores" keeps its 45 % (140 of 308), but the moves shrink from 30 to 16. So "27 % of December" says as much about how carefully December's pull requests list their findings as about the code. The argument for one document does not rest on that count. It rests on the experiments and on the size of the repair code.

## 7. Options

For each: the idea, what it would have made impossible, what it would not, what is deleted, cost and risk, the way there, what gets worse. "Would have made impossible" means: the direct cause in Appendix A could not be written down in the new design. The lists are in `notes/optmap.py`; a script checks and counts them. Bugs can appear under two options.

| Option | Bugs made impossible | Of these in December | Production lines that go | Needs a yes for |
|---|---|---|---|---|
| **A** one document for the vault | **41** | 24 | about 4,700, and most of about 5,500 lines of tests about moves | format 11 (or 10, see 8.4) |
| **D** one way in, one projection | **56** | 10 | sql_only, bulk and reverse arms, half of `projection.rs`; I did not count them line by line | nothing |
| **C** no replay of old ops | 23 | 4 | about 1,900 | nothing |
| **T** one mark per deletion | 12 | 2 | the fan-outs and mirrors, about 240 | the new format number of A and F |
| **F** purge as a mark | 9 | 4 | `keep.rs`, `deferred_keep.rs`, part of the sweep: about 530 alone, about 180 after A | one new root map in the document |
| **J** no save without its base text | 6 | 3 | none | nothing |
| **E** a page is created with its space | 4 | 0 | placement at start, "not yet filed" special cases, part of 1,300 | one optional field in the create op |
| A+E+F+T | 64 | 28 | | |
| all of the above | 136 | 43 | | |
| **G** simulator with three checks | none; it *finds* them | | none | nothing |
| **H1** daily rebuild of the derived tables | none; it *heals* C4 (30 bugs) and E3, E4, E6 | | none | nothing |
| **H2** rows written again from the document where they differ | none; it *heals* C1 and C9 (50 bugs) | | some of the 12 repairs | nothing |

The bugs behind each number are listed in Appendix D. What no option touches: pairing, session, status (59), files, names, migrations (21), most of the editor (8 of 14), the older undo and op-log faults (which the stored old values already ended), and the mechanisms that were deleted since. Architecture does not remove those. Tests and time do.

### A. One document for the whole vault

**Idea.** All spaces live in one Loro document. A page's space is one value on its node, and a block's space is that of its page. A move between spaces writes that one value.

**Makes impossible (41).** 27 of the 30 bugs of C3: #2907, #5238, #5239, #5267, #5712, #6047, #6080, #7586 (seven of eight), #7770, #7775 (all five), #7686, #7759, #7789 and the four found with #7884. Also "which document?" faults elsewhere: #5630, #5647, #2910, #5100, #7851, #7573c, #4775, #4801, #6236, #6245, #7637 (both), #2536, #802.
**Does not:** #5262 (undo read the wrong log), #5272 (links across spaces are refused after a move), a page nested in a page of another space (needs a rule: re-root it, as now).
**Does not need F or T.** Today's handling of "delete for good" works under one document; the prototype passes all 13 cases about it after one repaired line. F and T are improvements of their own that also change the format, which is why I would take them in the same release.

**What goes.** `unseen.rs`, `awaiting_move.rs`, `carry_writes.rs`, `deferred_keep.rs`, two thirds of the space code in `loro_apply.rs`, the "which document" half of the registry, the deferred sweep, twin merge, table `sync_deferred_purges`, node fields `moved_at`, `left_at`, `move_saw`, `left_saw`, `merged`, the version vector *per space* in the handshake, and the ten resolvers of 3.3. A sync session imports one update in one transaction, so a cut-off session leaves either the old state or the new one. That is the "atomic pull" for free. (`deferred_keep.rs` and the sweep go only when an import handles a purge at once, which it can as soon as there is no other document to wait for. The prototype still uses them.)

**Tested, not only thought:**
- In a small model with Loro itself: 40,000 random histories with moves, two and three devices, no loss. The same model with a document per space and a delete-and-copy move: loss in 43 %.
- **In the real app code** (6.1, experiments 2 and 3): about 190 added lines, and as many again for the conversion. The same histories that lose something in #7884 lose nothing there: 59 of 1,800 histories with moves against none.
- **The conversion of an existing vault**, in the model and in the real code (6.1, experiment 4): each device converts alone, and all end in the same history. No loss in 6,000 histories of the model and 800 of the real code.

**The way there.**
1. (Useful alone.) Take `space` out of "which document": one function `doc_of(space)` in the registry, with a type of its own for the answer (`DocKey`, not `SpaceId`), so that a space can no longer be passed where a document is meant. About 75 call sites. No change of format, and the compiler then finds every place that confuses the two; my prototype had missed one (6.2).
2. (Useful alone.) Write the space on the page node as well, in the per-space documents. Then the document says where a page belongs, and not only the document's name.
3. The conversion, at the first start of the new version, on each device alone:
   - Take each space's full history as Loro's JSON updates (`export_json_updates`) and import all of them into one new document (`import_json_updates`). Then take a fresh writer id.
   - Replace each writer id by a hash of (writer id, space). Today a device uses the same writer id in all its documents, so two different operations have the same name. Every device computes the same new names, so the same operations stay the same everywhere.
   - Properties, tags, aliases and files hang on the block id outside the tree. For a block that was moved in the past, the old document's writes would meet the new document's, and an old one could win. So each old document's maps keep a name of their own in the joined document, and new writes go to the maps of the space the block was in when it was converted, or to new ones. No value is written during the conversion, so nothing can win against a change that another device has not sent yet.
4. Raise the format number. Old versions refuse to sync, as with every format change so far.
5. Delete the old code after the first release that has converted everybody.

Stop after 1 or 2 and nothing is lost.

**What stays in the format for good:** a small table in the document that says which old writer id belongs to which old space (a few entries per device), and the names per old document. Property definitions can be kept apart per space with the same names; I did not test that part.

**What gets worse.**
- One lock for the vault: while a large import runs, typing waits in every space and not only in that one. Import of 1,000 edits was measured at about 200 ms (#6521), most of it the index rebuild.
- **Two moves of one page to different spaces at the same time are decided by Loro's own order, not by the wall clock.** All devices agree, but the move made later does not always win, as #7586 asked, unless one device had already seen the other's move. If the clock matters, store the time next to the space and let the projection choose.
- A full copy (new device, or a format change) is one large transaction instead of several. At 100,000 blocks a first sync takes 27 to 28 s today (`operations.md`); it is the sum in both designs, but a cut in the middle now restarts from zero. In Loro alone, 100,000 blocks load, change and sync as fast in one document as in three. Memory is higher (181 MB against 125 MB), and taking back an engine write after a failed transaction takes 4.5 s instead of 2.5 s (6.1, experiment 6).
- **It closes the door to "this space only on that device".** Nobody offers that today. If it comes, the unit should be a *sync group* that the user picks once and that pages do not wander between. That can be added later as a second document.
- Deleting a whole space no longer drops a document; it is a purge of many pages.

**Risk.** A mistake in the conversion hits every vault. Counter-measures: the old documents stay in the database under their old keys for one release; the conversion compares all rows before and after (the app already has that comparison) and refuses to finish when they differ. And before it ships it must run on copies of real vaults, with their long histories and old formats; mine were a few dozen steps old.

### T. One mark per deletion, and F. purge as a mark

**T idea.** The document holds one mark per thing the user deleted, with an id for the deletion. "In the Trash" for a block is computed: its own mark or that of a block above it. Nothing is ever written back for the blocks below. This is no new rule. The maintainer decided it on August 26 (#4204): the deletion mark of a block is "a function of the converged tree", the mark of the nearest deleted block above it, or none. The code computes it that way today, but then writes the result into the document, where it lives on as if somebody had decided it. T only stops the writing back.
**F idea.** "Delete for good" writes `purged[page] = what I had seen` (a version vector) into the document and changes nothing else. A page is gone when nobody has written on it, or put a block there, beyond what the purging device had seen; otherwise it is in the Trash. That is a pure function of the document, so all devices agree at once, in any order. The nodes are deleted for real when every paired device has the mark.

**Makes impossible.** T 12 (#345, #1055, #1549, #4112, #4188, #4233, #4390, #6565, #6772, #6785, #7607b, #7775f) and the new faults E2 and E5 (E5 has a small repair since, in #7896); F 9 (#6561, #6543, #7637 both, #7742, #7802, #2292, #7075, #7116) and E1; it also ends the loss R1 of 6.1.
**Tested.** Model, 5,000 histories each: hard delete loses unseen work in 361 (two devices) and 553 (three devices), the mark in none; of the pages purged by two devices 921 stayed gone and 465 were kept because the other device had written on them. With drags between the pages as well: 229 and 341 against none.
**Cost.** T changes what is written into the document (no more marks for the blocks below), so devices on old and new versions would treat a deletion differently: take it together with a new format number. F needs a root map in the document and "which device has seen what", which `peer_refs` already stores. A device that never comes back keeps the nodes alive; that costs disk, not correctness.
**Worse.** Purged text stays in the history until all devices have synced. With Loro it stays in the history anyway today.

### E. A page is created with its space

Creating a page is two ops today, with a moment in between when the page has no space and therefore no document. One optional field in the create op ends that. 4 bugs (#4717, #4743, #5644, #4781), and the reason for half of `sql_only.rs`. Comes nearly free with A.

### J. No save without the text it was based on

`editBlock(id, text, null)` means "overwrite whatever is there". Make the third argument a choice with two names, `{ base: text }` or `{ replaceAll: reason }`, in TypeScript and Rust. 6 bugs (#2459, #5278, #6533b, #7567, #7625, #7744a), and it shows the five calls that still pass `null`. One small pull request.

### G. A simulator, as the gate for sync

**Idea.** One test program runs 2 or 3 real devices in one process, takes random commands from the whole command surface, and between any two steps may cut a sync, kill and restart a device, or set a clock wrong. After each history three checks: the devices are equal; the rows and derived tables equal a rebuild (`reconciliation_oracle`, exists); **nothing the user wrote is lost** (every value comes from a write that no later write knew of). A failure is shortened automatically to the fewest steps.

The third check is the one the project does not have. `two_device_move_proptest.rs` compares the devices and what B wrote. My version is about 1,200 lines of test code (`notes/arch_probe_final.rs`). It found the losses and the faults E1 to E6 of 6.1, and it prints them as stories of two to six steps: "B drags block1 to page1; B undoes its last step. The count of page0 is 1, not 2."

**It removes nothing.** But it would have found most of C1, C2, C3, C8 and C9 before the merge, and it tells you when to stop looking: the project has no such signal now.
**Cost.** Small: the parts exist. It needs a nightly job with fixed and fresh seeds, and one rule: a sync change merges only when N fresh histories pass.

### 8.2 The plan

**Before 1.1.0**

1. **Keep #7884, which is merged, and freeze the space move there.** That merge was right: when one device moves pages, `main` before it loses something in 49 % of the random histories and #7884 in 0.3 % of the same ones; when both do, it is 29 % against 4 %. It does nothing where no page has moved (`record_unseen_writes` returns at once). Its two-device cases (71 in the version I tested) are acceptance tests for one document later: 59 of them pass there unchanged, and the other 12 describe the old mechanism (6.1). Of its follow-ups take #7896, which also repairs the everyday path, and leave out the three that concern only moved pages (decision 1). Write what stays open into the release notes as one plain sentence: "Sync before you move a page to another space; otherwise the other device's changes on that page may not all arrive."
2. **Run the everyday path at random, as the gate for the release, and repair what it finds (6.1).** The probe is there (`notes/arch_probe_final.rs`, about 1,200 lines, test code only). #7896 repairs E1 and E5, #7897 repairs E3 and E4: merge both. I ran them: of the 53 everyday histories that had failed, only faults of the kinds E2 and E6 are left. E6 is a row in a derived table that no user sees; in my copy it took a few lines in `project_pass_c`. E2 needs option T. It is rare (one of 1,800 histories), and 1.1.0 can ship with it.
3. **Two cheap doors to close:** the save without its base text (J), and an automatic run of the integrity check after a sync in debug and test builds.
4. **Then release, and do not wait for a new document layout.** Since 1.0.12 (December 21) 275 pull requests have been merged. Among them are repairs of everyday faults that no release has yet: #7573, #7577, #7581, #7607, #7627, #7637, #7744, #7843, #7859.

**Right after 1.1.0**

5. **The daily rebuild of the derived tables (H1).** Small, no format, heals what nobody has found yet.
6. **One document for the vault (A), with the space given at creation (E), the purge as a mark (F) and one mark per deletion (T).** In this order: `doc_of(space)`; the space on the page node; the conversion, with a comparison before and after; format 11; delete the old code. They belong together because each needs a new format, and a new format makes every device update at once: do it once. If that is too much for one release, E, F and T can wait; A alone works.
7. **The simulator (G) as a nightly job**, with the rule that a change to sync, engine, undo or recovery merges only when a set number of fresh histories pass. It has to exist before A is merged.

**Later, in small steps**

8. **D**, one way in: single commands first, then bulk, then undo, then close the door with a type. Each step deletes code. Stop where it no longer pays.
9. **C**, delete the replay of old ops, once no command and no recovery step commits an op without its document change.
10. **H2** in release builds: write the rows again from the document, count, report.

**Never, unless the product changes:** a document per page; SQL as the merge engine; a server; more rules for moves between documents.

## Appendix B. Mechanisms that exist only to repair what another part of the design breaks

38 in the checkout of #7884. "Where" names the function, table or file. I counted a mechanism when it does nothing on a vault where no other part ever went wrong or was cut off; ordinary retries of network calls are not in the list.

### Because the vault is several documents (15)

| Mechanism | Where | Needed because | Issues |
|---|---|---|---|
| Twins merged to the smallest node | `merge_twin_nodes` (loro/engine/tree.rs) | two devices moved a page to the same space | #7586 |
| Text of the losing twin appended | `carry_text_to_replacing_nodes` (loro/engine/keep.rs) | the twin that goes held text | #7586, #7718 |
| Latest move kept, other copy deleted | `moved_at`, `keep_latest_moves` (loro_sync.rs), `latest_move` (registry.rs) | two devices moved a page to different spaces | #7586, #7759 |
| Blocks that left a document wait | `project_pass_d`, `defer_to_the_sweep`, table `sync_deferred_purges` | the delete arrives before the copy | #5712 |
| The sweep at the end of the last session | `sweep_deferred_purges_if_last`, `sweep_under_the_lock` | somebody must decide what the waiting blocks were | #5712, #7637 |
| Blocks held twice wait | `defer_doubled_blocks` (loro_sync.rs) | the copy arrives before the delete | #7586 |
| Unseen writes recorded and carried | `unseen.rs`, `record_unseen_writes`, `settle_what_moved` (carry_writes.rs) | another device wrote on the old copy | #7775, #7884 |
| Commands on a block that waits | `write_on_a_waiting_block` (awaiting_move.rs), column `writes` | the block is on screen and in no document | #7775, #7884 |
| Rescue of what was put under a waiting page | `rescue_strays`, `keep_in_trash` (deferred_keep.rs) | the pull never ended | #7637 |
| Nested pages put back under their parent | `renest_pages_detached_by_space_move`, `detach_nested_pages` | the move leaves nested pages behind | #5239, #5267 |
| References to blocks of a later document | `project_dropped_refs`, `project_dropped_tags` (projection.rs) | documents are projected one by one | #6236, #6245 |
| Aliases that nobody holds any more | `project_unheld_page_alias_claims` (projection.rs) | the holder is in another document | #6229, #7586e |
| Blocks without a space placed after a sync | `place_space_less_blocks`, `SpacePlacementSink` | no space means no document | #4717 |
| Blocks no document holds, once per vault | `hydrate_engine_missing_blocks_once` (src/repair.rs) | rows were written without a document | #6525, #5670 |
| Writes without a document | the 10 `*_sql_only` arms (apply/sql_only.rs) | space unknown, or block not in the document chosen | #802, #6047 |

### Because document and rows are two stores without a common commit (11)

| Mechanism | Where | Needed because | Issues |
|---|---|---|---|
| Engine rewind after a rollback | `RevertLog`, `RevertScope`, `revert_to_frontier` | the engine is changed before the commit | #2603, #7475 |
| Write-ahead row for each received change | `loro_sync_inbox`, `stamp_purged_tombstone` | the import is not in the transaction of the rows | #535 |
| Replay of that row at start | `replay_inbox_batch`, `gate_replay_slots` | as above | #1054, #3188, #3213 |
| Quarantine of rows that never apply | `loro_sync_quarantine`, loro_sync_quarantine.rs | as above | #3226 |
| Projection again on an import that brings nothing | `noop_import_is_trusted`, `healing_fallback_delta` | an earlier attempt may have stopped half-way | #2292 |
| A full save pass owed | `owe_full_pass`, `take_rewound_past_an_import`, `marker_cleared` | a saved row may hold a write that was rolled back | #6765, #7573 |
| Mirror of SQL deletions before each send | `mirror_sql_tombstones_onto_engine`, `export_settled` | a deletion may be in the rows only | #1257, #6565 |
| Deletions written back after the commit | `fan_out_swept_tombstones` (loro_sync.rs), `mirror_swept_cohort_into_engine` | SQL decides which descendants are deleted | #4390, #7607 |
| Failed ops retried later | the `ApplyOp` class of `materializer_retry_queue` with four "was it replaced?" tests | an op can be in the log and not applied | #850, #2212, #3294 |
| Start by replaying the op log | `replay_unmaterialized_ops`, `heal_orphaned_apply_cursor` | saved documents may be behind the log | #6525, #7722 |
| Checks and repairs before that replay | `flag_other_devices_ops_as_replicated`, `fan_out_ops_past_the_cursor`, `boot_left_ops_out` | as above | #5647, #7573 |

### Because a purge or a deletion touches what another device may still be writing (4)

| Mechanism | Where | Needed because | Issues |
|---|---|---|---|
| Local blocks under a purged page kept | `keep_unseen_local_blocks`, `save_kept_blocks`, `restamp_kept_pages` | `tree.delete` hides concurrent work | #6561, #7742, #7802 |
| "Trash page" for what cannot stay | `seed_kept_page`, `keep_in_trash` | as above | #6561 |
| Live block under a deleted one | `sweep_move_under_tombstoned_ancestor`, `inherited_cohort_before_move`, `unsweep_inherited_cohort_after_move` | deletion is copied to every descendant | #4112, #4389 |
| Restore walks up as well as down | `clear_cohort_deleted_at_downward`, ancestor restore | as above | #1884, #2017 |

### Because derived data is patched (5)

| Mechanism | Where | Needed because | Issues |
|---|---|---|---|
| Missing ancestors fetched in an import | `backfill_missing_ancestors` (loro_sync.rs) | the change list names the changed blocks only | #4083 |
| Tag inheritance refreshed after the commit | `refresh_tag_inheritance` (loro_sync.rs) | kept by increments | #5240, #7607 |
| Obligations written before a derived rebuild | `seed_obligations_tx` and its kin (retry_queue.rs) | rebuilds run later, outside the transaction | #3298, #6771 |
| Sibling ranks written once more | `rank_siblings_once` | `position` was patched | #7559 |
| Duplicate days and names merged | `repair_after_sync`, `repair_name_collisions` | uniqueness cannot be decided by one device | #4715, #6278 |

### Because of history: reused ids, old formats (3)

| Mechanism | Where | Needed because | Issues |
|---|---|---|---|
| Fork checks on receive and at start | the own-history and peer-history fork outcomes (loro/engine/sync.rs) | a rewound device reuses operation ids | #792, #7065 |
| Commits made durable before a send | `make_commits_durable` (agaric-store/src/db/durability.rs) | a power cut rewinds the device | #7107 |
| Tag entries re-keyed from names | `rekey_stale_tag_entries`, `seed_legacy_tag_list` (loro/engine/apply.rs) | tags are keyed by name in the document | #845, #7627, #7788 |

## Appendix C. How I worked, and what I could not verify

### Sources

- **Tracker**: all 7,891 issues and pull requests, #1 to #7892, April 25 to December 25, 2026, through the REST interface with their bodies. Title words and labels selected 2,026, words in the body 1,340, together 2,459; I read all of those titles and about 330 bodies, and the comments of #7775, #7586, #6521 and #7884. #7894 to #7897 appeared after the count and are not in it; I read them for 8.1.
- **Session logs**: 118 files, 14.2 MB, 3,735 entries. 455 contain at least six sync words and one word for a loss; 285 of these do not point to an issue that I had already recorded. I read their titles, all titles of sessions 4010 to 5291, and about 25 entries in full.
- **Code**: the checkouts of `main` (`fa80efaa5`) and of #7884 (`6ef4fc207`).
- **Not counted**: the design before Loro (before May 10, 2026), which was replaced as a whole.

### Verified by running

- All results of 6.1: the model, the probe on `main`, on #7884 and on the prototype, the conversion, the purge model, the cost run. The result files are in `exp/results/`, with the seeds, so each can be repeated: `exp/runprobe.sh <binary> <out> <shrink> <devices> <mode> <n> <first seed>`.
  - Binaries: `exp/probe11` is my copy of #7884, with one document when `ONE_DOC=1` is set; `exp/bmain`, `exp/bpr7894` to `exp/bpr7897` and `exp/bcutoff` are the merged `main` and the branches, built by `exp/buildat.sh`; `exp/probemain10` is `main` before the merge. I deleted earlier builds of the probe. The build folder `exp/target-app` (7 GB) can go when nobody wants to build here again.
  - `f_*`: the final runs, from which `notes/tables.py` makes the tables of 6.1. `i_*`: the same with the four small repairs. `n_*`: the merged `main` and the follow-ups of #7884 (8.1).
  - `k_*`, `m_*`: histories shortened to the fewest steps. `g_*`, `h_*`: single histories run again. `stories9_*`, `new_*`, `p_*`: the fixed stories, with every step. `q_*`: the everyday histories on #7896 and #7897. `r_*`: what #7894 still loses, in its shortest form. `cost.txt`, `purge_moves_*`: cost and purge model.
  - `notes/losses.py` writes `losses_7884.tsv`, the 59 losses of #7884. Which of them follow a written rule I sorted by hand.
  - The probe raised three false alarms, which I took out of the tables (`CLEARED` in `notes/tables.py`): in two (seeds 12183 and 23295) its check did not know the rule of #6561, and with the rule in the check they run clean; in the third (8263) the user had undone the very text that was missed.
- The 127 move cases of the project on the prototype and, as a control, on the unchanged design.
- The follow-ups #7894 (`d9e268a18`), #7895 (`c0c58f75d`), #7896 (`a0cdf8b88`), #7897 (`be64437eb`) and `moved-pages-cutoff` (`429ca0c09`), as they stood at 15:00 UTC: the table in 8.1 (`notes/branches.py`). Which of the fresh losses follow the rule "both wrote in one block" I sorted by hand from their shortest forms (`r_*`). One flagged history (43075) was a false alarm of the kind of 8263 and is taken out. The three branches for moved pages also repair files, aliases and defined properties, which my probe does not touch, so the table does not show that part of their work.
- E1 to E6 and R1 as fixed stories, on `main`, on #7884 and with one document: the same result in all three. The cause of each read in the code. The small repairs of E1, E3, E4 and E6 run in my copy (switch `EVERYDAY_FIX=1`).
- The counts of 2.2 and of the option table, by script (`notes/classify.py`, `notes/optmap.py`).

### Verified by reading only

- Section 3: owners, order of writes, the ways to delete and purge, the state machines. Counts of functions and lines come from scripts (`notes/writers.py`, `engine_writers.py`, `crossdoc.py`, `fnlines.py`) that match names with patterns; they can be off by a few.
- The direct cause of each bug in Appendix A: from the issue, the pull request or the log, not reproduced again.
- "Link it" in the unlinked references overwrites a newer text (`UnlinkedReferences.tsx`).
- All statements about other systems: from the linked pages.

### Believed, not verified

- Which bugs an option "would have made impossible": my reading of the direct cause against the new design, bug by bug (`notes/optmap.py`). For option A the experiments support it. For D, C, T, J and E it is judgement.
- That the cost of D is acceptable for bulk operations.
- That nobody plans to give a device only some of the spaces. I found no trace of it, but the task text suggests it.

### Limits of the probe

- It calls the Rust commands directly. The screens, the editor, drafts and the network layer are not in it. A sync is the real export and import, one document after the other, but without a connection.
- It does not touch files, aliases, dates, templates, property definitions, tags' own pages, or spaces that are created or deleted.
- The op log of the other device is not exchanged, so nothing about History or about who wrote what is tested. For the same reason I ignore `pages_cache.last_edited_ms`.
- All clocks are right. The app is killed only between two steps, never inside a command or an import. A cut-off sync ends after a whole document.
- `repair_after_sync` is not called; the repairs at start are.
- Histories are short: two pages and four blocks at the start, up to about 25 steps.
- In one-document mode the app's check of page order compares all top-level pages of the document, but the rows rank them per space. I replaced that one check by a comparison per space.
- Values lost on a block that another device deleted for good are counted apart: today's rule gives up properties, task states and places there and keeps text, tags and files.

## Appendix D. Which option makes which bug impossible

The same bug can stand under two options. "Impossible" is my reading of the direct cause in Appendix A against the new design, bug by bug. Bugs that H would heal and G would find are not listed.

| Option | Bugs |
|---|---|
| **A** one document (41) | C1: #2910, #5100, #5630, #5647, #7851<br>C2: #7573c<br>C3: #2907, #5238, #5239, #5267, #5712, #6047, #6080, #7586a, #7586b, #7586c, #7586d, #7586e, #7586g, #7586h, #7686a, #7759, #7770, #7775a, #7775b, #7775c, #7775d, #7775e, #7789, #7884a, #7884n, #7884k, #7884m<br>C5: #802<br>C8: #7637a, #7637b<br>C9: #4775, #4801, #6236, #6245<br>C12: #2536 |
| **D** one way in, one projection (56) | C1: #612, #620, #1245/#1249, #1257, #1322, #1571/#2031, #2017, #2651, #2655, #2674, #2868, #2909, #3834/#3856, #4390, #4743, #5644, #6565, #7559, #7581a, #7607a, #7607b, #7627a, #7627c, #7627d, #7851<br>C2: #6785<br>C4: #461, #2541, #3296, #3298, #4285/#4286/#4293, #4745, #5240, #5241/#6242/#6243, #5252, #5275, #6522, #6843, #7884b<br>C5: #343, #345, #604, #657, #802, #1253, #3280<br>C7: #7577a<br>C8: #3818, #3819, #4232/#4287, #4233<br>C9: #56, #85/#55, #1324, #2128, #2908 |
| **C** no replay of old ops (23) | C1: #603, #1527, #5630, #5647, #5670<br>C2: #621, #850, #851, #1248, #1255, #2212, #3294, #3309, #6722, #6765c, #7573b, #7573e, #7627e, #7722<br>C4: #3298<br>C6: #412, #1538, #4661 |
| **T** one mark per deletion (12) | C1: #4390, #6565, #7607b<br>C2: #6785<br>C5: #345<br>C8: #1055, #1549, #4112, #4188/#4204, #4233, #6772, #7775f |
| **F** purge as a mark (9) | C2: #2292, #7075, #7116<br>C8: #6543, #6561, #7637a, #7637b, #7742, #7802 |
| **J** no save without its base text (6) | C10: #2459, #5278, #6533b, #7567, #7625, #7744a |
| **E** a page is created with its space (4) | C1: #4717, #4743, #5644<br>C14: #4781 |
| (done since October: each op keeps the value it replaced, #6014, #6016, #6046) (13) | C3: #5262<br>C5: #181, #343, #3280, #4259/#4262<br>C6: #2549, #3281, #3644, #4627, #5155, #5918/#6014, #6046<br>C7: #7727 |

