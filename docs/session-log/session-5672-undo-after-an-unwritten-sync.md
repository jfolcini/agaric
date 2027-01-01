# Session 5672 — an Undo after a sync that could not write its rows

#8302: the random search reported a page deleted for good as back after an Undo. The app was right and the search judged it wrongly, so only `everyday_history_tests.rs` changes.

A purge is a mark that gives way to what another device wrote without the purging one knowing (`agaric-engine/src/loro/engine/purged.rs`, #7901): the page is then in the Trash again with that text. In the history B's typing does that, and the Undo of A's delete takes the page out of the Trash. It ends the same when the sync writes its rows.

After a sync that failed, the next command writes the rows owed before its own (#8245). The search did so before typing, setting, dragging and the like, but took its picture of "before" for Undo, purge and restore from the rows as they were ahead of that. So it saw no page that the Undo could have restored, and nobody who restored it. `World::rows_for_a_command` writes the rows owed first in all three.

A throwaway test ran thirteen histories each with the failed write, with a whole sync and with one gone on from at once. Undo of a page, of a block, of an older step, Undo after a restart, and the restart alone leave device A with the same rows in all three.

- A purge right after the failed sync takes what came with it for good, though no screen showed it. That is `apply_purge_block`'s rule, which counts all the document holds as seen, and the same as after a sync that worked; the search reported it as text lost, and now does not.
- Ctrl+Z does not reach this history: every purge in `TrashView` goes through `withoutStep` (`src/stores/undo.ts`), after which no older step is undone. *Revert* on the delete in the History view (`revertOps`) does, and gives back the page with B's text. So may *Undo* in the message about the delete while that is still shown (`takeBack`, read and not run).

## Checks

`cd src-tauri && cargo nextest run -p agaric -E 'test(a_sync_whose_rows_were_not_written_costs_nothing)'` holds the new histories. With `self.rows(d)` put back in one of the three:

- `undo`: `{"deleted block back": "page0"}`
- `purge`: `{"text lost to a purge": "乛 of block0"}`
- `restore`: a panic on `deleted_at mismatch`

`if true {` for the `due_before_a_command` check in `CommandTx::begin_immediate` leaves the histories green, since they write the rows owed themselves, and turns `a_command_writes_the_rows_a_sync_owed_before_its_own` red.

The random search with moves, failed writes and steps at once:

| Search | Histories | Fail |
| --- | --- | --- |
| seed 3020340, the issue's replay | 1 | 0 |
| two devices, seeds 8302000, 8303000 and 8304000, 800 each | 2,400 | 0 |
| three devices, from seed 8305000 | 400 | 0 |
| an Undo, a purge or a restore put after every failed write (not committed): two devices, seeds 8312000, 8313000 and 8314000, 300 each, and three from 8315000 | 1,100 | 0 |
| the same 1,100 with `rows_for_a_command` only reading | 1,100 | 3 |

The three are a purge (twice) and a restore right after the failed sync.
