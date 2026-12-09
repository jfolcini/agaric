# Session 4765 — the toolbar's Insert query leaves the block showing its query

Issue #7343, editor area, last item. Found while building #7372: after toolbar *More › Insert query*, the block stayed in edit mode on an empty editor, though the query was stored; `/query` leaves the block showing the query's result.

## Cause

From the toolbar, focus goes from the More popover into the query builder without the block's editor ever losing it, so the editor stays mounted, on the text it held before the builder opened. `/query` opens the builder from inside the editor, whose blur unmounts it first (`useBlockDialogs` module docs, #4729). Probed: with the builder open, one block editor is mounted from the toolbar and none from `/query`.

## Fix

The toolbar's `OPEN_QUERY_BUILDER` handler (`use-block-tree-event-listeners.ts`) leaves the block once the builder is open for it, as `/query`'s blur does. It leaves before the save, not after: an unmount after the save would flush the editor's stale text over the query. `openQueryBuilder` has already registered the block against the empty-block cleanup while it still held focus.

Siblings: the toolbar's emoji picker keeps the editor live on purpose (its pick goes in at the caret); the Properties drawer writes properties, not the block's text; voice and meeting open only from slash commands, which blur the editor already.

## Test

`toolbar-controls.spec.ts` › *Insert query in More*: the result now has to render at once, where the test had left the block by editing another one. Red on `main` (no `query-result`); red again with the new `setFocused(null)` removed; green with it. `toolbar-controls.spec.ts` and `query-blocks.spec.ts` on the mock: 25 passed. `use-block-tree-event-listeners.test.ts`: 37 passed. Typecheck and lint clean.
