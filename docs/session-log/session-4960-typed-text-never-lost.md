# Session 4960 — typed text is not lost to a failed save, a slow overlay or the welcome dialog

Three ways typed text went missing, from a maintainer's working note with no issue behind it.

**A block's save fails.** `edit` put the old text back, and a draft existed only if the block had been open for the debounce; a later click into and out of the block deleted it. Page mode kept the text in its document but wrote no draft, so leaving the page lost it while its toast promised a retry. Now the typed text stays in the block, marked *Not saved*, and `src/lib/unsaved-edits.ts` holds it with the text the failed save was rebased from. That entry owns the block's `block_drafts` row from the failed save to the save that lands: every other draft delete goes through its `dropDraft`, which leaves the row. The next edit sends the kept base, `saveUnsavedEdits` saves again when the tree or canvas unmounts, and a store's `load()` shows the kept text over the row it read. Page mode's `commandsApi.edit` records the same entry, and `PageSaveState.retry` makes the document's first save write a block the entry names. No table, op type or store was added; the module is not a store (the layering hook says so if it moves back under `src/stores/`).

Keeping the text did not fight the reducer or sync for typed text. It did fight every caller that is not typing and relied on the rollback: *Turn into*'s remount, in-page replace's status and hand-off, the query builder's Save (page mode would hold store text its document does not show), a removed broken link, a repointed PDF link. Those pass `revertOnFailure: true` and behave as before; the default keeps, so a typed path nobody listed is safe.

Limits, on purpose: a new block whose create failed has no `blocks` row, so no draft (the foreign key); page mode then says to copy the text when the page is left. *Edit as Markdown* keeps its own buffer draft and is untouched.

**Typing straight after a shortcut.** `NewPageDialog`, `QuickCaptureDialog` and `KeyboardShortcuts` were plain `lazy`, so the first keys after `Ctrl+N` landed before the chunk did. They are `lazyWithPreload` and join the idle preload. The meeting dialog was probed and is not affected. The three also open inside the event that asks for them (`openForTyping`, a `flushSync`, in `useAppDialogs`): React otherwise renders them a task later, about 25 ms here, and a key sent straight after the chord beat that in the e2e on some runs and not others.

**The welcome dialog.** It took the focus from the block that had the caret and gave it to nothing on close. It now notes that block and focuses it again in `onCloseAutoFocus`, unless no page on screen holds it (sample pages or Settings opened instead).

## Reds, before the fix

- `e2e/unsaved-text-kept.spec.ts` on the bridge, against `origin/main`'s frontend in a worktree: all 11 red. Escape, Enter, arrow, Tab: `list_drafts` answers `[]`. Clicks: the row reads `beta`. View change, mode switch, both close rows, page mode left: no draft.
- `src/stores/__tests__/page-blocks.unsaved-edit.test.ts` and `PageModeEditor.unsaved.test.tsx`, as the reviewer ran them against `origin/main`'s source: 18 and 10 red, on the kept text, the draft and the toast.
- `e2e/new-page-dialog.spec.ts` on the bridge: "Weekly review" arrived as "review"; `quick-capture-keys` "d eggs"; `chrome-shortcuts-sheet` "r".
- `e2e/onboarding-first-run.spec.ts`: 5 of 6 red.

## What ran

`npm run typecheck`, the vitest files of every touched module, `e2e/unsaved-text-kept.spec.ts` and the three shortcut specs on the bridge and on the mock, Stryker on `page-save`, the new `unsaved-edits` module, and the changed line ranges of the other files.

## Independent review

Three findings; the reds reproduced.

- Page mode: an entry made by a failed save was cleared only by a later edit of that block landing, so text the person took back to what the backend held stayed as unsaved, with its draft, and the next leave or start-up wrote it back. Fixed: a page-mode save without an error marks saved the blocks whose save this document had been refused. Red first: "leaves no draft once the person took the text back". The reviewer's second look found the first form of this fix (every unsaved block of the page) dropped text a block-mode save of the same page could not write after page mode opened; "stays unsaved when block mode's save of it failed, though this page saves" was red on it, and two more tests pin when a block leaves that set. Page mode does not write such text itself: its document may hold older text than the entry an embed made.
- Block mode: the debounced autosave writes the row of an unsaved block, and a discard then left typing since undone in it. Fixed: `dropDraft` on an unsaved block writes the row from the entry again. Red first: "holds the unsaved text again after a discard…".
- A new block whose create is refused in page mode has no draft (the limit above). The brief says a draft exists whichever way the person leaves. Decided by the maintainer on 2026-12-22: the notice with *Copy my text* is enough, no draft without a block and no schema change.
