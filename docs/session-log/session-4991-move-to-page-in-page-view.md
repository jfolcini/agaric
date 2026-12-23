# Session 4991 — Move to page in Page view

Builds #7598's second PR: *Move to page…* in Page view, from the block menu (the cursor's block or a selection) and from `/move`. Session 4974 has the Blocks view half.

## How it is built

- The window, the move and the toast are Blocks view's. `moveToPickedPage` came out of `BlockTree.tsx`, so both views make the new page, count and move alike.
- The move takes its turn in Page view's save chain (`afterSaveAll`), so text typed just before it goes along. The page is then read again, because a save leaves the store alone and the move takes the blocks' places from there.
- The store's reload takes the blocks out of the document and brings them back on an undo, as it does for a change made elsewhere.

## Decisions and traps

- A save skips a marker (`[ ]`, `key:: value`, `#name`) in the caret's block, since it may still be being typed. A move takes the block away, so its save commits that marker first.
- Nothing moves while the save before it fails. The block would go with its old text, and the new text would stay behind as a new block without the old one's id, links and history. The toast about the failed save already says what is wrong.
- Undo is Page view's own: `Ctrl+Z` in the text takes back typing, and the page's undo is `Ctrl+Z` after `Escape`, or the toast's *Undo*.
- On a phone the first tap on the toast's *Undo* did nothing. It took the focus from the text, so the pinned toolbar went and the capture button came, and the toast dropped and narrowed from under the finger before the click. The toaster now keeps its place for a moment. Keeping the focus in the text instead would break *Install & restart*, which relies on the press to save the open text.
- The mock restores adjacent blocks in the wrong order when their move is undone. The back end does not, so only a bridge spec may assert that order.

## Shown red

Each with `just falsify <file> <old> <new> -- <the test's run>`, unless it was red before its fix.

- `PageBlockMenu.test.tsx`: `runSave(leaving)`, `withSections`, the `read()` before the move, the page itself among `excludedIds`, the count from `ids`, the menu's selection. The refused save was red before its fix.
- `e2e/move-to-page.spec.ts` (mock): `/move`'s `openMoveToPage`.
- `e2e/page-mode-touch.spec.ts` (mock): the first tap on *Undo* was red before its fix, and is with either half of the toaster's transition removed.
