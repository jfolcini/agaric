# Session 5633 — views follow a change made elsewhere

Asked: the query view does not show an undo, a redo, a sync or an agent's write while it is open; the editor is in the start-up code again; the tag page's list and the Templates view miss changes.

## What changed for a user

- **A query's results follow the change**, as a table, a list or a board: `Ctrl+Z` after a card was moved puts it back in its column, and `Ctrl+Y` moves it again.
- **A tag's page beside a tagged block** shows the block's text as it is edited, and so do the blocks that hold a page in a property ("Referencing", the sibling with the same fault).
- **Templates** lists a template that arrives by a sync or is made in another pane, and a title edited elsewhere.
- **The editor loads after the first paint again.**

## How

- `useAdvancedQuery` listens to the two counters every other list listens to, and each reader invalidates its own key. Invalidating the `advancedQuery` prefix would have made each column of a board read all the others again.
- TanStack reads every loaded page of an infinite query again, so the pages of Load more stay. The hold of a pressed row (`useRowsInPlace`) covers the new reads as it did the old.
- Rows that are only read again are no longer dimmed. The dimmed state takes no pointer, so a change arriving under a press would have lost it. It now stands only while the answer to a changed question is on its way, and `useRowsHeld`, which made one exception from it, is gone.
- A plain text edit announces `structure` alone, which is why lists that listened only for properties missed it.
- `TemplatesView` reads through TanStack now, since its own load state had nothing to invalidate. A removed template leaves the list from the cache, at once.
- `tagText` stood in an editor module that imports TipTap, and the tag page's list imported it. It is in `src/lib/name-tokens.ts`. `check-bundle-budget.mjs` now also fails when the built `index.html` preloads the `editor` chunk, or names no entry chunk.

## Trap

In a browser test, `saveBlock` presses Enter, which opens a blank line. Its removal at the next focus announces every kind of change, so a test of what one edit announces passed without the fix. It leaves by Escape.

## Left out, with what was seen

- **Search, Done and the agenda panels** follow a property change but not a text edit made beside them. They start over from page one when they follow, so following every text edit would drop the pages loaded.
- **History** follows no change while it is open.

## Shown red

- `npx vitest run src/hooks/__tests__/useAdvancedQuery.test.ts src/components/pages/__tests__/TaggedItemsSection.test.tsx src/components/pages/__tests__/ReferencingSections.test.tsx src/components/templates/__tests__/TemplatesView.test.tsx` before the fix: the nine new tests, each at its assertion.
- On a build of `main`, on the real commands (`just e2e-bridge`): the undo in `advanced-query-board.spec.ts` (the card stayed where it was put), "lists a template made elsewhere" in `templates-view.spec.ts`, and the side pane in `tag-page-tagged-items.spec.ts` ("Weekly standup notes idea", without the text typed after it).
- `npm run build && node scripts/check-bundle-budget.mjs` before `tagText` moved: `STARTUP: dist/index.html preloads the editor chunk`.

## Ran

`npm run typecheck`, `npm run lint`, `npx knip`, the whole vitest suite, the script tests, and the query, task-row, tag, reference and template specs on both lanes.

## Review

One finding: comments in `AdvancedQueryView` and the title of one test still said the rows are dimmed on every refetch. They say "while a changed query is read" now.
