# Session 4728 — e2e coverage of the Pages, page header, Trash and references controls

Issue #7343 asks for end-to-end coverage of every control a user can operate. This is the first of two PRs for the journal-pages area: the Pages browser, the page header, Trash, the references panels and the Advanced query facets. Session 4729 covers the Journal, Agenda and History.

## Premise check

The area inventory (static, taken at 00c3eae68) was re-checked row by row against `main`. Rows already covered by a test that activates the control and asserts its effect were dropped:

- Batch Clear selection: `list-keys-overlays-focus.spec.ts` "Pages: Clear selection".
- Batch Add tag: `tags-lifecycle.spec.ts` "the Pages batch toolbar tags every selected page".
- Batch Move to space: `space-move-property-loss.spec.ts` "a batch move lists the properties it drops…".
- Phone More menu, Advanced query row: `navigateToView` goes through it on a phone (`advanced-query-layout.spec.ts`).
- Page actions Page / Blocks rows: `page-mode-touch.spec.ts` "Page actions switches the page to page mode…"; the Canvas row: `canvas-launch.spec.ts`.
- Edit mode switch Canvas: `canvas-render.spec.ts` "Blocks shows the same blocks as an outline…".
- Tag picker Create tag: `tags-lifecycle.spec.ts` "a tag created in the header is the one a typed #name applies".
- Search under tag: `tag-page-tagged-items.spec.ts` "expands a tagged block, and searches everything under the tag".
- Tab close ×: `recent-pages-strip.spec.ts` "the strip gives way to the tab bar while tabs are open"; middle-click: `tab-reorder.spec.ts` "a middle click closes the tab…".
- Purge selected and its confirm: `trash-bulk.spec.ts` "batch purge shows the non-reversible warning…"; batch restore over the threshold: `trash-bulk.spec.ts` "batch-restore confirmation dialog appears above the 5-item threshold".

Delete/Backspace on a focused tab and Ctrl+A in Pages went to the shortcuts area. Skipped as the area report recommends (L): Batch Cancel picker, Save view Cancel, Bookmarks header collapse.

The facet rows (State, Block type, Due date, Scheduled, Created, Links to, Linked from, Has parent matching and their editors) are not on Pages: `PageBrowser` renders its filter row without `showAdvancedFacets`. They live in the Advanced query's Add filter menu, so they are covered there, in `advanced-query-facets.spec.ts`. "View as canvas" is reachable (a touch phone, a canvas page, after Edit as blocks), so it stays and is covered.

## What shipped

- `pages-batch-actions.spec.ts` (bridge): Select all + Bookmark / Remove bookmark; Set property with to-do state, priority, due date and Clear, read back with `get_block`.
- `pages-list-controls.spec.ts` (mock): touch long-press multi-select, the phone ⋮ menu's Tags row, Create your first page in an empty space, the namespace tree's hybrid fold and delete.
- `advanced-query-facets.spec.ts` (bridge): State is-null, Block type, Due date and Scheduled through the date operator, Created before (kept after leaving the view), Links to through the page result row, Has parent matching.
- `pages-filter-facets.spec.ts` (bridge, since the count bug it shows reached users): Exclude journal pages added back from the menu, kept after leaving Pages.
- `page-tag-picker.spec.ts` (mock): the tag picker's emoji goes into the created tag's name.
- Added tests in `page-alias-add`, `tag-suggested-properties`, `canvas-launch`, `trash-bulk` (phone Restore all and Empty trash), `block-linked-references` and `unlinked-references`, all on the bridge.
- Fix, red first: the Pages match count vanished after leaving and returning to Pages. In `usePageBrowserData` the effect that blanks the count on a query change ran after the one that adopts it; a cached return fetches nothing, so the count was never set again. The reset is now declared first.

## Falsification

Each test was shown red once by one restoring command that mutated the code it covers:

- Select all: `onClick={onSelectAll}` no-op → "5 selected" never shown. Bookmark / Remove: `setMany(…, false)` / `(…, true)` → `data-starred` wrong after reopening.
- Set property: `setPropertyBatch` replaced by a fake count → `get_block` values null (mock and bridge). Clear: mapped to `'TODO'` → `todo_state` TODO.
- Long press: `onToggleMultiSelect` dropped → `data-selected` false; tap in selection mode: guard `if (false)` → "2 selected" never shown.
- Phone ⋮ Tags: `setView` dropped → heading stays Pages. Create your first page: `onClick` no-op → title input never focused.
- Tree hybrid: `onClick` no-op → child still listed; tree delete: `onDelete` dropped → confirm never shown.
- State is-null: `is_null: false` → chip `state: none` missing. Block type: `exclude` negated → chip `type: page` missing. Date operator: select `onChange` no-op → chip `due = 2030-01-10` missing. Created: before/after swapped → chip missing; an unmount `clearBuilder` → 6 rows, not 1, after returning. Links to: emits `LinkedFrom` → chip missing. Has parent: empty `And` matcher → 5 rows, not 1. Exclude journal pages: item calls `close()` only → chip missing.
- Count fix: with `usePageBrowserData.ts` reverted to `main`, `page-browser-count` "5 matching pages" is not found after returning, on the mock and on the bridge.
- Alias: remove sends `previous` → badge kept after reopening; Edit no-op → input not focused; Done no-op → input still there.
- Tag picker emoji: `onSelect` no-op → name `mood`, not `mood🚀`.
- Set on tagged: each checkbox's `onCheckedChange` no-op → the preview's counts missing.
- View as canvas: `onClick` no-op → canvas viewport hidden; `useCanvasChoice` `setOutlineOf` no-op → viewport still shown.
- Trash phone Restore all / Empty trash: confirm setter dropped → dialog missing.
- Linked references: `toggleExpanded` no-op → `aria-expanded` true; `PageLink` drops `navigateToPage` and the row drops `onBlockClick` → title stays. Unlinked row: `onClick` no-op → title stays.

One guard is not covered: `PageRow`'s `onClickCapture`, which swallows the click after a long-press release. Chromium's CDP touch sends no click after a long hold, so no spec can show it red.

## Found, not fixed

Two backend defects went to #7343 for a design call: History's Purge filter is always empty, and Advanced query's "Linked from" a page matches only links written in the page's title.

## Checks

`npm run typecheck`, oxlint, oxfmt, `node --test scripts/e2e-related.test.mjs` and the related vitest files (169 files) passed. The touched specs passed with `--workers=1` on the rebased branch. The new tests add 5 to the mock lane (10.8 s) and 16 to the bridge lane (44.3 s). An independent reviewer session re-ran the gates and the bridge specs and killed four more mutants; its two notes (the count spec's lane, a toast check that the previous round's toast also satisfied) are fixed.
