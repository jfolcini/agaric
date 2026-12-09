# Session 4748 — search history Delete and block history Escape

Issue #7343's shortcuts work left two questions, answered by the maintainer: Delete in the search input removes the highlighted history row (only while one is highlighted), and the row's own key branch goes; the block History panel's Escape branch goes, and Escape keeps closing the sheet.

## Premise check

- **Search history.** The report said the input's handler takes only ArrowUp and ArrowDown. That holds for `useSearchHistoryCycling`, but `SearchPanel.handleInputKeyDown` already removes the highlighted row on Delete or Backspace before it calls the hook (added under #151, with vitest coverage). So the decided behaviour was on `main`; what was left was the unreachable row `onKeyDown` in `SearchHistoryDropdown` (the rows are `tabIndex=-1` and their mousedown keeps focus in the input), its comments, and the end-to-end pin. Backspace also removes the highlighted row today; kept, as the decision does not mention it.
- **Block history.** `HistoryPanel`'s only host is `HistorySheet`, whose Radix dialog closes on Escape first, so the panel's Escape branch never collapsed anything in the app.

## What shipped

- `SearchHistoryDropdown`: the row's Enter/Space/Delete/Backspace handler is deleted; the row keeps `tabIndex=-1` and takes a scoped `click-events-have-key-events` disable naming the input as the key owner. The comment beside the remove affordance now says keyboard users delete with Delete/Backspace in the input.
- `HistoryPanel`: the Escape branch and the header line claiming it are deleted.
- `docs/SEARCH.md`: one sentence on Delete/Backspace over a highlighted history entry. The shortcut catalog and `keyboard.md` list no search-history keys, and no label or screen-reader string changed, so no locale moved.

## Tests

- New e2e `search-history.spec.ts` "Delete on the highlighted row removes that entry" (bridge): ArrowUp highlights the newest entry, Delete removes it, and it is still gone after going to Pages and back. It passed on `main`'s behaviour, as the premise check predicts, so it is coverage, not a red-first fix.
- New vitest `SearchPanel.test.tsx` "Delete with no highlighted row edits the text".
- Removed, because they pinned the deleted branches: `SearchHistoryDropdown.test.tsx` "Enter / Space on a row triggers onPick" (drove a programmatically focused row) and `HistoryPanel.test.tsx` "Escape collapses the focused row" (the panel outside its sheet). `block-history-keys.spec.ts` already presses Escape with a row expanded and asserts the sheet closes.

## Falsification

- `SearchPanel.tsx`: the input's `'Delete'` key renamed → the new e2e red at `toHaveValue('')`, received `"delete-me"`.
- `SearchPanel.tsx`: the `activeIndex >= 0` gate dropped and the index clamped to 0 → the new vitest red, `expected '' to be 'bc'` (and the existing "does not delete history" test red).

## Ran

`npx vitest run src/components/search src/components/SearchPanel src/components/history src/components/__tests__/SearchPanel.test.tsx` (550 passed), `npm run typecheck`, oxlint, oxfmt; mock `block-history-keys`, `search-sheet-mobile`, `search-help`; bridge `search-history`, `block-history-sheet`, `search-recent-click`, `search-happy-paths` (19 passed).
