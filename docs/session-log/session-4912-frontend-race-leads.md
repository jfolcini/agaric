# Session 4912 — Reloads and late pages that overwrote newer state

A code review by reading left six leads about frontend races. Each got a test that had to fail first; four did, and two were already fixed.

**Fixed**

- A page reload racing a write that `optimisticWrite` does not carry brought the old rows back until the next load. These writes now take a load hold (`holdLoads`), so a reload waits for them and a read already sent is sent again. The brief named deletes and moves of several blocks. The same gap was in text edits, task states set or cleared on several blocks, a priority by key or slash command, a task state by slash command or typed checkbox, a slash command on the text, a due or scheduled date from the picker, the property drawer or a drag, and the empty block an empty page or zoomed block starts with. The independent review reproduced two of the single-block ones; its other findings were a conflict with `main` in `mutation-accepted.tsv` and gaps in this log.
- Closing the PDF reader while *Save* runs destroyed the document pdf.js was writing out, and the comment was lost. The reader stays open until the save ends.
- The agenda's *Load more* added a page to whatever list was on screen when it arrived. Each run of the query now has an `AbortSignal` that the page checks.
- A failed hover prefetch was handed to the page opened next, which showed an error. That page now reads for itself.

**Traps**

- A hold must be released before anything that awaits `load()`: the rollback of `remove` and the reconcile of `moveBlocks` do, and would wait for themselves.
- A paste's toast looked up its undo entry after the paste's reload. That reload now waits for an edit in flight, whose entry would then be on top, and *Undo* would have taken back the edit. The entry is read in `onPasted`, before the reload.

**Not changed**

- A checkbox saved as text (`commitCheckboxState`): it takes no hold, but the page is read again once the save lands (`trackPageFlush` in block mode, the save's own read in page mode).
- Restores: undo and *Restore* load after the command, and that newer load discards an older read.
- The Pages list retrying page 2 in a loop is fixed on `claude/search-palette-fixes`.
- A row left shifted by a cancelled touch was fixed in #7561.

**Reds and suites**

- `npx vitest run src/stores/__tests__/page-blocks.load-holds.test.ts` without the holds: every case red on `expect(shown()).toEqual(backend)`.
- `npx vitest run src/components/journal/__tests__/AgendaView.test.tsx src/stores/__tests__/page-blocks.paste-prefetch.test.ts src/components/dialogs/__tests__/PdfViewerDialog.test.tsx` before the fixes: the load-more, failed-prefetch and closing-while-saving cases red.
- `just falsify src/components/dialogs/PdfViewerDialog.tsx '!saving && onOpenChange(next)' 'onOpenChange(next)' -- just e2e-bridge e2e/pdf-annotation-1452.spec.ts`: the block keeps `report.pdf`, without the comment.
- `just falsify src/components/block-tree/paste-into-block.ts 'const entry = pushed' 'const entry = latestUndoEntry(pageId)' -- npx vitest run src/components/block-tree/__tests__/paste-into-block.test.ts`: the toast offers an Undo it must not.
- Green: vitest over `src/stores`, `src/components`, `src/hooks` and `src/editor`; the mock Playwright specs on deletes, pastes, undo, drags and the agenda; the PDF spec on the bridge. Stryker ran over the changed lines; the four mutants left are type-only guards, in `mutation-accepted.tsv`.
