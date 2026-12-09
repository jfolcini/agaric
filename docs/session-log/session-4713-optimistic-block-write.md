# Session 4713 — one helper for an optimistic block write

Issue #7341, Tier 3. The rules for a writer that shows a block's new state before its command answers lived as prose in `src/stores/AGENTS.md` and had been broken six times. This session put them in one function and moved the writers that fit onto it.

## What shipped

- `optimisticWrite(blockId, plan)` on the page store (`src/stores/page-blocks-optimistic.ts`). It queues the writes to one block, calls `plan` on the state the write before it left, holds loads until the command answers, and on a refusal puts back only what no newer write replaced. A write is a `patch` (fields of the block, put back field by field) or a `splice` (the page rearranged, put back whole or reloaded); `plan` returns `{ skip }` when there is nothing to send.
- On it: `reorder`, `indent`, `dedent`, `moveUp`, `moveDown`, `moveToParent`, and the task-state and priority cycles of `useBlockProperties`. The store's `enqueueMove` and the hook's `useToggleQueue` are gone.
- `src/stores/AGENTS.md`: the four rules are deleted. One line stays, "use `optimisticWrite`", because nothing stops a hand-written writer: `setState` is public, and `holdLoads` stays exported for the three callers below.

## Premise check

The issue counted five `enqueueMove` callers and four `holdLoads` callers. The five are the movers. Of the four, only the task-state cycle is a queued optimistic write to one block. The other three stay on `holdLoads()`:

- `createCard` (`useNewCard.ts`) and `handleAddBlock` (`PageEditor.tsx`) are not optimistic. They append the row once the create has answered, and hold loads so a snapshot read meanwhile is read again.
- `cyclePriorityOnBlocks` writes many blocks in several commands, and a refusal leaves the earlier chunks written. The helper's rollback is all or nothing for one block.

## Three bugs the move fixed

Each has a test that was red on the code before it.

- The five movers held no load. A reload whose snapshot was read before a move, landing after the move committed, put the block back at its old slot, and the next move was computed from that slot.
- `moveToParent` had the same gap. It was not on the issue's list, but it is the movers' twin.
- The priority cycle held no load either: a reload during `set_priority` put the old priority back and nothing wrote the new one again.

## Behaviour that changed on purpose

- One queue per block per store. A task-state cycle, a priority cycle and a move of the same block now wait for each other, where each kind had its own queue. Two trees over one store share it, where each hook instance had its own.
- A `commit` that throws rejects the write and does not roll it back: the command has landed. The movers used to catch that and roll back a move the backend held.

## Traps

- A new module in the `page-blocks-*` family has to be added to `PAGE_BLOCK_STORE_FAMILY` in `scripts/check-store-layering.mjs`, or the `store-layering` hook reads its import as a cross-store edge.
- `moveToParent` under the page itself takes its non-optimistic branch (the page is not a loaded block), and that branch's own reload supersedes a stale one. A test of the stale-reload race has to reparent under a loaded block.
- The helper lets loads go before `commit` and before the rollback, because either may call `load()`, which would wait on the helper's own hold.

## Review

An independent reviewer session found no blocking defect and two things worth a line of code. The helper took its load hold before the splice, so a splice that threw left every later load of the page waiting; the hold is now taken once the write shows, in the same tick. And nothing tested that a settled write leaves the queue, without which a block's later writes show a microtask late. Both have a test.

## Checks

- `src/stores/__tests__/page-blocks.optimistic-write.test.ts`: 15 tests on the helper with deferred promises. Eleven mutations of the helper, one per rule, each turned the test written for it red with the predicted assertion: no queue, plan before the queue, no load hold, loads released after the commit, hold taken on a skip, patch rollback without its guard, patch rollback restoring the whole block, no rollback, commit inside the `try`, splice rollback without its guard, a settled write left in the queue.
- Existing tests: none edited in what it asserts. Two hand-built `PageBlockState` fakes (`PageOutline.test.tsx`, `useCheckboxSyntax.test.ts`) gained the new `optimisticWrite` member, and two comments in `page-blocks.reorder.test.ts` name the helper instead of `enqueueMove`.
- `npm run typecheck`, `npm run lint` and `knip` are clean.
- `just test-fe-related --range origin/main...HEAD`: 336 files, 9439 tests pass.
- `just e2e-related --range origin/main...HEAD` selects the whole mock and bridge lanes (`@editor @pages`), so CI's run is that check. Run here: on the mock, `block-dnd-mouse` and `block-dnd-parent-child`, 10 tests pass; on the bridge, `block-keyboard-move`, `task-repeat-toggle-race`, `task-checkbox-rows`, `undo-redo-blocks`, `batch-toolbar-actions` and `heading-folds-drag`, 36 tests pass.
