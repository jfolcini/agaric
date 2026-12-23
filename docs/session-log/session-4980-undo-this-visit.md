# Session 4980 — Undo outside the text takes back this visit only

First half of #7599: `Ctrl+Z` outside the text, *Undo last page action*, and `Ctrl+Z` in a block with no typing left stop where the visit to the page began. With nothing left they say so and offer *Open history*. The message that names the undone text is the second PR.

**How a visit is kept.** `beginVisit` runs when a page's first store mounts (`registerPageStore`) and sets `visitStart`; `endVisit` drops the entry with the last store. `clearPage`, which `PageEditor` calls on leaving, starts the visit anew while the page is still mounted in a side pane or an embed. The positional undo sends `visitStart` as `since`, which replaced `undo_page_group`'s `depth`: every caller passed 0 since the walk began passing over undone ops. A page with no start undoes nothing by age.

**Traps**

- An answer that lands after its visit ended must not touch the next visit's stacks; `updateVisit` compares the start it was sent with.
- The delete toast's Undo pushed an entry with no refs. With a bound, a later `Ctrl+Z` on that entry reported a failure where nothing was left. It now takes the undone refs off the stack.
- The page menu had its own undo handler and its own messages. It now calls `performPageUndo` / `performPageRedo`, so the three routes answer alike, and the four `pageHeader.*` strings are gone.
- A journal day has no `PageEditor`, and with the day open in the side pane too its store never goes. `DaySection` calls `clearPage` when the day's tree leaves, also for a Stream day scrolled away.
- A save still in flight when the page is left, longer than the reopening takes, lands in the next visit, and `Ctrl+Z` there takes it back. Left as is: it is that one save, redo returns it, and telling them apart needs the visit passed through every save.
- An op stamp is a millisecond and a fixture runs faster than that, so a fixture that names an op as `since` makes both runners wait for the next millisecond before each op.

**Texts that promised more.** The import and Markdown mirror texts said Undo on the page reverts a change made while the page was closed, and the space-move question said Undo puts the removed values back, though the move closes the page. They now point at the page's history, in all five languages, and the feature docs say "when the page was open".

**Specs that pinned undo across visits.** Ten e2e tests left the page and pressed `Ctrl+Z` on the return. Five of them asserted the reach itself and now assert that the earlier change stays; five only used the return to prove persistence and now undo first. A template that *New page* inserts before the page opens (#7618) would be outside the visit too, so the dialog begins the visit itself and the mount goes on with it.

**Shown red**

- `just falsify src/stores/undo.ts "undoPageGroup(pageId, visitStart," "undoPageGroup(pageId, 0," -- bash -c "npx playwright test e2e/undo-redo-blocks.spec.ts e2e/journal-undo.spec.ts -g 'leaves the earlier visit alone|starts a new visit|a press past it'"` on the bridge: each fails on the missing *Nothing left* message.
- `just falsify src-tauri/src/commands/history.rs "enumerate_undo_group_in_tx(&mut tx, &page_id, since, window_ms)" "enumerate_undo_group_in_tx(&mut tx, &page_id, since + 1, window_ms)" -- bash -c "just test-be -E 'test(undo_page_group_takes_nothing_older) | test(conformance_fixtures_match)'"`: the op stamped exactly on the bound is missing from both.
- The same with `undo_group_size(pool, page_id, since, window_ms)` given 0: the sized group no longer matches the undone one.
- *it does while the day is open in the side pane too* (`journal-undo.spec.ts`) and *one Ctrl+Z takes the lines away* (`new-page-from-template.spec.ts`), on the bridge before `DaySection` and `NewPageDialog` were changed: the first finds no *Nothing left*, the second still has the template's lines.
- Stryker over the changed lines of `undo.ts`, `page-blocks.ts` and `useUndoShortcuts.ts`. What survives cannot change behaviour: `clears -= 1` (any change drops the queue), `redoGroupSizes.length > 0` made true (an empty list slices to an empty list), the initial value of `newestFirst` (read only once something was undone), the empty string for `NOTHING_LEFT`, a default history that carries an undefined start, the redo's cap on a stack it cannot outgrow, and the guard against an undo that answers with no results, which the back end never sends.
