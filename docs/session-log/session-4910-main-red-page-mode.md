# Session 4910 — Red main: page mode's delete took a block a peer had moved under it

`main` went red at 7ac335a (#7562) in `page-mode.property.test.ts`: a save took a block the document shows out of the backend. Seed -1547215018, shrunk to three empty blocks 1, 2, 3, Backspace at the start of 3, and a peer's move of 1 under 2 brought in late.

**Cause.** An older loss that #7562's `late` step made reachable, not a regression in #7562's product code: `page-save.ts` and the same sequence at 10c08b9 send the same `delete 2` and lose block 1 the same way. The join deletes block 2. `planDeletes` holds a delete back while a block the document shows is under it, but it judges "under" by `state.tree`, which is what page mode last read. A peer's move that sync has applied reaches page mode only at `sync:complete`, so a save in between deletes block 2 and `delete_block` cascades over block 1. At the reload the block reads as deleted elsewhere and leaves the document.

**Fix.** Before its deletes, a save reads the page from the backend (`PageSaveApi.liveRows`) and holds back each delete with a block the document shows under it there, through blocks page mode has never seen as well. The held delete is told as a refused write, so the editor's existing path runs: read, bring in, save again, and that save moves the block out and deletes. A read that fails holds every delete. A save with no delete reads nothing.

`liveRows` is a plain `load_page_subtree`, not the store read `tree` is: a store load made here can overtake a reload page mode is waiting for (#7562's lead), and this read runs on every save that deletes.

Considered and dropped: telling an over-wide delete by the count it returns and restoring. The cascade walks by parent and does not stop at a nested page, whose blocks the page read (`page_id = ?`) does not list, so the two counts need not agree where nothing is wrong (read from the SQL, not run), and the repair is two more ops in the log.

Not changed: a block a peer *created* under a block deleted here, brought in late, still goes with it. The property's model already says so, and the document never showed it.

**The model was wrong in two places.** Deeper runs found two more failures, neither a loss, so `main` would have kept failing; no product code changed for them.

- About one run in a few hundred: a task marker typed in a block a peer edited, the edit brought in late. The save rebases the typed text on the peer's and the backend keeps both as `peer \[ \] `; the marker starts the block no longer and rightly makes no task, but the run still expected one (`expected undefined to be 'TODO'`). The step now drops that expectation for a late edit of the marker's own block.
- About one run in a few thousand: after an undo the backend held a peer's block the document lacked. A restore brings back, with the block, one a peer created under it, and the editor reads the page and brings it in after every save that restored (#7562's `result.restored`). The run did not, so nothing ever showed it the block. Its save now does, for the failing saves too, which is where the second counterexample of this kind came from. With #7562's old `reread` put back the property still fails on that PR's example.

All four counterexamples are committed examples.

**Trap.** `FakeBackend.tree` records itself in `calls`, which dozens of tests pin; `liveRows` does not, so no existing assertion changed.

**Mutants.** See the PR body for the counts; `PageModeEditor.tsx` is outside Stryker's modules, so its one new member was broken by hand (`just falsify`) and the component test caught it.

**Ran.** vitest for `src/editor/page-mode`; `npm run typecheck`; `npm run lint`; the property on copies with more runs and a fixed seed each (the PR body lists them). No e2e spec: the sequence needs a backend change the frontend has not heard of, which the component test makes against the mock's conformance-pinned cascade.
