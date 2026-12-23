# Session 5154 — change several selected blocks at once

PR 7 of the lists plan (#7603).

- The bar of selected blocks has *State* (with *Cancelled* and *No status*), *Priority* (a level, not a step), *Date* and *Tag*, and a quiet *Delete*. A change keeps the selection; `Escape`, the bar's ✕ or a click beside the blocks ends it.
- A second change waits for the first instead of being dropped: with the selection kept, two quick ones are the normal case.
- A block's own menu has *Due date…*, also in page mode, as `docs/features/editor.md` said it had.
- On touch the menu has *Select*. While something is selected every row shows its checkbox and a tap anywhere on it ticks it. On a phone the bar sticks to the foot, or under the last block of a short page, from one block on: it shifts nothing there, and a phone has no `Escape`.
- `add_tags_by_ids` returns the refs of the ops it wrote, so its Undo takes back that batch and nothing else. A priority batch is now undone by its refs too.

*Tag* attaches the tag, as tagging a page does, and leaves the text alone: a `#tag` appended to a query, a code block or a page's title would change what it is.

Reds: the new unit tests on `main`'s source fail on the missing buttons, rows and refs, on the cleared selection and on the dropped second change; the phone's test in `batch-operations.spec.ts` finds no *Select*. Mutants on the changed lines are killed but for log texts, constant dependency arrays and CSS classes, which the specs cover.

The review found six things, all fixed: a *Delete* from the block menu now waits for a change still being written; *State* and *Priority* open as a bottom sheet on a phone; a swiped row's *Delete* works while something is selected; a phone's toasts come from the top while something is selected, off the bar; a stale page mode test lists every state; and the docs say where the bar stands on a short page. It is not fixed to the screen as Pages' bar is, because two journal days can each have one. Its second look found one more: a selected row deleted by its own swipe or menu stayed in the selection, which kept a phone's page in selection mode with no bar. The row's delete now takes it out.

CI's phone specs found the last one: they leave the editor with `Escape`, which selects the block, and that alone put a touch screen in selection mode, so the next tap ticked instead of editing and the bar took the bottom navigation's place. A selection on touch now starts with a pick (`selectIsPicking`). `Escape` belongs to a phone or tablet with a keyboard.
