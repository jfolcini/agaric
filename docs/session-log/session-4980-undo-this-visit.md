# Session 4980 — Undo outside the text takes back this visit only

First half of #7599: `Ctrl+Z` outside the text, *Undo last page action*, and `Ctrl+Z` in a block with no typing left stop where the visit to the page began. With nothing left they say so and offer *Open history*. The message that names the undone text is the second PR.

**How a visit is kept.** `beginVisit` runs when a page's first store mounts (`registerPageStore`) and sets `visitStart`; `endVisit` drops the entry with the last store. `clearPage`, which `PageEditor` calls on leaving, starts the visit anew while the page is still mounted in a side pane or an embed. The positional undo sends `visitStart` as `since`, which replaced `undo_page_group`'s `depth`: every caller passed 0 since the walk began passing over undone ops. A page with no start undoes nothing by age.

**Traps**

- An answer that lands after its visit ended must not touch the next visit's stacks; `updateVisit` compares the start it was sent with.
- The delete toast's Undo pushed an entry with no refs. With a bound, a later `Ctrl+Z` on that entry reported a failure where nothing was left. It now takes the undone refs off the stack.
- The page menu had its own undo handler and its own messages. It now calls `performPageUndo` / `performPageRedo`, so the three routes answer alike, and the four `pageHeader.*` strings are gone.
- An op stamp is a millisecond and a fixture runs faster than that, so a fixture that names an op as `since` makes both runners wait for the next millisecond before each op.

**Texts that promised more.** The import and Markdown mirror texts said Undo on the page reverts a change made while the page was closed. They now point at the page's history, in all five languages, and the feature docs say "when the page was open".
