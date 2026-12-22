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

All four counterexamples are committed examples, and so are two more for the loss that other sessions met on their own PRs while this was in work: a pasted block an undo deletes (seed -1889792983) and a cut an undo takes back (seed 843359419), each with a peer's late move under the block deleted. Both replay red at `expectShownKept` with the check taken out of `savePage` and pass with it: the check sits on the one list every delete comes from, whatever removed the block from the document.

**Trap.** `FakeBackend.tree` records itself in `calls`, which dozens of tests pin; `liveRows` does not, so no existing assertion changed.

**Reds.** Each on the code before its fix.

- The counterexample, a property example: `npx vitest run src/editor/page-mode/__tests__/page-mode.property.test.ts` fails at `expectShownKept`, `expected [ '01J…01' ] to deeply equal []`. The same with `await withoutShown(…)` put back to `planDeletes(desired, state)`.
- The named tests: `npx vitest run src/editor/page-mode/__tests__/remote-patch.test.ts -t "before the reload brought it in"`: `delete 01J…02` goes out beside the edit, and the moved block is gone from the live page.
- The editor's wiring: `npx vitest run src/editor/page-mode/__tests__/PageModeEditor.test.tsx -t "reload not here yet"` with `liveRows` returning nothing: `third` is gone from the backend.
- The task marker: the property with its example and no `dropTaskExpectedOfAnEditedBlock` call: `expected undefined to be 'TODO'`.
- The restore: the property with its two examples and no bring-in after `saved.restored`: `expectBackendHoldsDoc`, the backend holds `01PEER…01` and the document does not.

**Deeper runs.** Copies of the property with more runs and a fixed seed, deleted after. On the final code: 10000 runs on each of seeds 404, 606, 707, 808, all passing. Before the last harness change: 3000 on 11, 22, 33, 44 and 8000 on 101, 202, 303, 505, all passing; 8000 on 404 gave the second restore counterexample.

**Mutants.** Stryker, `node scripts/run-mutation.mjs page-save`: 474 mutants, 444 killed, 30 timed out, none survived. By hand with `just falsify`, all caught: `??=` to `=` at each of the two places the save's first failure is kept, the early return for a save with no delete removed, the walk down the backend's tree cut to one level, the check taken out of `savePage`, and in `PageModeEditor.tsx`, which is outside Stryker's modules, `liveRows` returning nothing.

**Review.** The independent review-branch run reproduced every red and found nothing blocking. Its two notes are fixed here: this log had no reds, and the helper that drops the task check was named as if it asserted no task.

**Ran.** vitest for `src/editor/page-mode`; `npm run typecheck`; `npm run lint`; the Playwright specs `just e2e-related` picks, on the mock. The bridge specs of that pick were left to CI: no bridge binary in this container. No e2e spec is added: the sequence needs a backend change the frontend has not heard of, which the component test makes against the mock's conformance-pinned cascade.
