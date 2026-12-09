# Session 4722 — e2e coverage of every keyboard shortcut

Issue #7343, area `shortcuts`: cover the non-covered H and M rows of the shortcut inventory (taken at 00c3eae68) with e2e tests, and fix the defects the issue gives this area.

## Defects

- **Space hotkeys.** The premise was stale: the catalog already had `switchSpace1` … `switchSpace9` (`Alt+1` … `Alt+9`) at 00c3eae68, matching `MAX_HOTKEY_SPACES = 9` and the handler's `n <= 9` loop. Nothing to make agree; `space-hotkeys.spec.ts` makes seven spaces, checks the nine hint chips and presses `Alt+3` … `Alt+9`.
- **`backspaceChip`** now reads "Delete the whole chip" in all five locales.
- **Chords missing from the catalog and help sheet:** documentation-only (`rebindable: false`) entries for Tab and Shift+Tab (conditioned on *Tab indents blocks*, reusing the indent and dedent descriptions), Ctrl+Shift+V, Alt+↓ on a block reference, Trash's Shift+R and Shift+Delete, and the palette's Ctrl+Enter and `1 … 9`. `docs/features/keyboard.md` gained the rows it lacked (palette digits and Backspace, `Ctrl+.` outside the editor, Trash keys, the peek).
- **Ctrl+. dual meaning:** the side with no block focused (`runLastCommand`) has its own test: a cold start opens the commands palette, and the next press re-runs the command picked.

`KeyboardShortcuts.test.tsx` pinned one "Indent block" and one "Dedent block" row; there are two of each now (Ctrl+Shift+Arrow and Tab), so those assertions count two.

## Rows dropped

- Palette Ctrl+Enter and the Tab row action menu: the chrome area's report covers both in `palette-desktop.spec.ts`, which it owns.
- `createJournalBlock`: the maintainer chose to delete it as reachable only in a race, but that holds for today alone. On an empty past or future day `n` creates the page (checked in the app). Held, and put back to the maintainer on #7343.
- Search history dropdown row keys: unreachable. The rows are `tabIndex=-1`, their mousedown keeps focus in the input, and the input's handler (`useSearchHistoryCycling`) takes only ArrowUp and ArrowDown, though the row's comment says it drives Delete. Dead code or a missing keyboard path; reported on #7343.
- Advanced Query board arrows and Enter, and the Due panel's jumps: already covered (`advanced-query-board.spec.ts`, `due-panel-keyboard-jumps.spec.ts`).
- L rows the report recommends skipping: journal calendar Escape, quick-access bar arrows, template picker arrows, canvas hold-Space, the suggestion popup's Space.

## Found while building

- Block history's Escape branch (`HistoryPanel.tsx`) should collapse the expanded row, but its only host is `HistorySheet`, and Radix closes the whole sheet on Escape first. Reported on #7343; `block-history-keys.spec.ts` covers the arrows and Enter only.

## Falsification

Each new test was shown red by one mutation of the code it covers, in one shell command that restored the file on exit. The red was the assertion predicted.

- space-hotkeys 'Alt+3 … Alt+9 each switch to that space': useAppKeyboardShortcuts.ts space loop n<=9 → n<=6; red: switcher Expected "A7" Received "A6"
- keyboard-shortcuts 'the help sheet lists every working chord…': red first before the catalog change (Indent block rows Expected 2 Received 1); KeyboardShortcuts.tsx footer `setView('settings')` removed → h1 Expected "Settings" Received the journal day; filter `if (!filter.trim())` → `if (filter.length >= 0)` → shortcuts-filter-empty not found; en `keyboard.backspaceChip` back to 'Re-expand chip for editing' → 'Delete the whole chip' rows Expected 1 Received 0
- keyboard-shortcuts 'Ctrl+. with no block focused…': useAppKeyboardShortcuts.ts `lastId` forced undefined → second Ctrl+. h1 Expected "Trash" not found (palette opened instead); cold-start `setMode('commands')` removed → placeholder Expected "Run a command…" Received "Type to search a page or a block…"
- palette-keys 'a digit with an empty query runs that row…': CommandPalette.tsx `tryNumericPrefixJump(e)` call removed → palette input Expected hidden Received visible
- palette-keys 'Backspace on an empty commands query returns to search': `query.length === 0` → `query.length < 0` → placeholder Expected "Type to search a page or a block…" Received "Run a command…"
- keyboard-customization 'Enter saves the binding input, while Escape and Cancel discard it': KeyboardTab.tsx Escape branch `cancelEdit()` → `saveEdit()` → keys Expected not "Alt" Received "Ctrl+Alt+BCustomized"; Enter branch `saveEdit()` → `cancelEdit()` → keys Expected "Alt" Received "Ctrl+B"; Cancel button `onClick={cancelEdit}` → `onClick={saveEdit}` → keys Expected not "Alt" (at the Cancel step)
- keyboard-customization 'Reset all to defaults asks first, then restores every binding': `handleResetAll` without `resetAllShortcuts()` → Customized Expected 0 Received 2
- keyboard-tabs-drawers 'Ctrl+1 and Ctrl+3 … Ctrl+8 switch to that tab': useAppKeyboardShortcuts.ts `selectedTabIndex` loop n<=8 → n<=7 → tab 8 aria-selected Expected "true" Received "false"
- keyboard-tabs-drawers 'a focused tab moves with the arrows, Home and End, and Delete or Backspace closes it': TabBar.tsx End → index 1 → tab 3 Expected selected; close test `e.key.toLowerCase()` → `e.key` → tabs Expected 2 titles, Received 3
- trash-keyboard-controls › Trash batch chords › Shift+R restores the selected rows to their page — useTrashListShortcuts.ts `e.key === 'R' || 'r'` → `'Q' || 'q'` — red: `trash-item` toHaveCount(0), received 2
- trash-keyboard-controls › Shift+Delete asks, then purges the selected rows for good — useTrashListShortcuts.ts `'Delete' || 'Backspace'` → `'Insert'` — red: dialog "Permanently delete 2 items?" not visible
- pages-keyboard-controls › Ctrl+A selects every page…, Escape clears — usePageBrowserKeyboard.ts `e.key === 'a'/'A'` → `'q'/'Q'` — red: toolbar "5 selected" not found; second mutation: Escape branch `clearMultiSelection()` → `void 0` — red: toolbar /selected$/ toHaveCount(0), received 1
- history-selection-keys › Ctrl+A selects every row, and Escape clears them — useHistoryKeyboardNav.ts `onSelectAll()` → `void 0` — red: selected rows expected 10, received 0; second: `onClearSelection()` → `void 0` — red: expected 0, received 10
- history-selection-keys › Shift+Click selects the rows between the last click and this one — useListMultiSelect.ts `if (e.shiftKey)` → `if (e.altKey)` — red: selected rows expected 3, received 2
- block-keyboard-select › Shift+Click selects the range from the last click, and Ctrl+Click adds one more — StaticBlock.tsx `onSelect(blockId, 'range')` → `'toggle'` — red: batch toolbar "3 selected", received "2 selected…"
- table-keys › Alt+Shift+ArrowUp moves the caret's row up, one undo takes it back — table-edit.ts `moveTableRowTo(editor, at.row - 1)` → `at.row` — red: row 1 expected to contain "c", received "a1"
- table-keys › Tab and Shift+Tab move between cells and leave the block where it is — use-block-keyboard.ts Tab rule drops `&& !ctx.inTable` — red: cell "two" count 0; Shift+Tab rule drops `&& !ctx.inTable` — red: cell "bee" count 0
- quick-capture-keys › Ctrl+Enter in Quick capture saves the text to today's journal — QuickCaptureDialog.tsx `e.key === 'Enter'` → `'F13'` — red: toast "Captured to today's journal" not visible
- keyboard-collisions › Ctrl+Alt+3 to Ctrl+Alt+6 set heading levels 3 to 6 — keyboard-config/match.ts `headingChordLevel` loop `level <= 6` → `level <= 2` — red: `h3` in block 0 not visible
- monthly-grid-keys.spec.ts "Month grid: arrows, Home and End move between days and Enter opens the day": removed `onKeyDown={handleGridKeyDown}` from the grid in src/components/journal/MonthlyView.tsx → red at `expect(cell(11)).toBeFocused()` after ArrowRight (Received: inactive).
- pdf-viewer-keys.spec.ts "PDF viewer: arrow, Page and Home / End keys move between pages": dropped `goToNext()` from the ArrowRight/PageDown case of the document keydown effect in src/components/dialogs/PdfViewerDialog.tsx → red at `after ArrowRight` (Expected "Page 2 / 3", Received "Page 1 / 3").
- emoji-picker-keys.spec.ts "emoji grid: arrows, Home and End move the active emoji and Enter inserts it": removed `onKeyDown={handleGridKeyDown}` from the grid in src/components/EmojiPicker/EmojiPicker.tsx → red at the first ArrowRight (`expectFocusedCell` Expected "0-1", Received "0-0").
- block-history-keys.spec.ts "block history: arrows move the expanded row and Enter restores it": removed `onKeyDown={handlePanelKeyDown}` from the list in src/components/history/HistoryPanel.tsx → red at the first ArrowDown (`row(0)` aria-expanded Expected "true", Received "false").
- node-view-keys.spec.ts "image resize handle: arrows, Shift + arrow and Home set the stored width": (a) `const step = e.shiftKey ? KEY_STEP_LARGE : KEY_STEP` → `const step = KEY_STEP` in src/editor/extensions/ImageResizeHandle.tsx → red `after Shift+ArrowUp` (Expected 130px, Received 90px); (b) dropped `onCommit(null)` from the Home branch → red `after Home` (Expected 100px, Received 130px).
- node-view-keys.spec.ts "math source field: Enter and Escape close it and keep the edit": in src/editor/extensions/MathNodeView.tsx `if (e.key === 'Enter' || e.key === 'Escape')` → (a) `=== 'Escape'` only → red at the post-Enter `expect(source).toHaveCount(0)` (Received 1); (b) `=== 'Enter'` only → red at the post-Escape `toHaveCount(0)` (Received 1).
- list-keys-views.spec.ts "Agenda results: …": `itemCount: flatItems.length` → `itemCount: 0` in src/components/agenda/AgendaResults.tsx → red at the first ArrowDown (`rows.nth(1)` lacks `list-cursor`).
- list-keys-views.spec.ts "Done panel: …": `useKeyboardNavigableList(flatItems.length, …)` → `(0, …)` in src/components/agenda/DonePanel.tsx → red at the first ArrowDown (`rows.nth(1)` lacks `list-cursor`).
- list-keys-views.spec.ts "Linked references: …": `itemCount: flatVisibleBlocks.length` → `0` in src/components/backlinks/LinkedReferences.tsx → red at the first ArrowDown (`linkedRows.nth(1)` lacks `list-cursor`).
- list-keys-views.spec.ts "Unlinked references: …": same mutation in src/components/backlinks/UnlinkedReferences.tsx → red at the first ArrowDown (`unlinkedRows.nth(1)` lacks `list-cursor`).
- list-keys-views.spec.ts "Tag page: …": (a) Pages list `useKeyboardNavigableList(rows.length, …)` → `(0, …)` in src/components/pages/TaggedItemsSection.tsx → red at the Pages ArrowDown; (b) Blocks list `itemCount: visibleBlocks.length` → `0` → red at the Blocks End.
- list-keys-views.spec.ts "Query results: …": `itemCount: results.length` → `0` in src/components/query/QueryResultList.tsx → red at End (`rows.nth(count - 1)` lacks `list-cursor`).
- Search history dropdown keys (SearchHistoryDropdown.tsx row onKeyDown, Enter/Space/Delete/Backspace): unreachable. Rows are tabIndex=-1, the row's mousedown preventDefault keeps focus in the input, and the input's handler (useSearchHistoryCycling) handles only ArrowUp/ArrowDown, so no key ever reaches a row. Its comment ("the real keyboard path drives this through the input's history-cycling handler") is false. No test written.
- Block history panel Escape: HistoryPanel's Escape branch (collapse the expanded row) never runs where it matters: the panel's only host is HistorySheet, and Radix's Escape handler closes the whole sheet first. The test covers ArrowDown/ArrowUp/Enter only.
- Advanced Query board (QueryBoard): ArrowDown/ArrowUp/Enter are already pressed in advanced-query-board.spec.ts (bridge); Home/End not added.
- Due panel list: Home/End/PageDown/ArrowDown already covered by due-panel-keyboard-jumps.spec.ts; not repeated.

## Lanes and runs

Every new test is on the mock lane. The rows that would have extended a bridge-listed spec (`history-keyboard-controls`, `search-history`, `pdf-annotation-1452`, `inline-image-1434`, `block-history-sheet`, `journal-monthly`) or a spec another area owns (`palette-desktop`, `table-handles`, `emoji-picker`, `spaces-management`) went into new spec files instead.

The new tests add about 80 s of test time to the mock lane, and nothing to the bridge or WebdriverIO lanes.

Ran: the new and changed specs with `--workers=1` on this checkout's port, the keyboard-config, i18n and help-sheet vitests, `npm run typecheck`, oxlint and oxfmt.
