# Session 5429 — Undo takes back the last thing you did

Issue #8019, ten faults around `Ctrl+Z` from the UX review of 1.1.2. The rule they share: outside the text, `Ctrl+Z` takes back the newest thing done since this screen came up, whichever page it was written on, never something older by surprise, and never at the cost of typed words.

## What changed

- **The newest change goes first.** `newestInView` (`src/stores/undo.ts`) finds the page whose latest step is youngest and younger than the view (`beginView`); only without one does the shortcut fall back to the open page or the journal day last worked in. Steps are taken one at a time (`stepInView`), since the next page is known only once the last step is off its stack.
- **Writes made away from their page are recorded with their op refs**: quick capture, page delete, *Link it*, picture size and caption, attachment name. `recordOffPage`, `offerUndo` and `takeBack` (`src/hooks/undo-message.ts`) are the one way to record such a write, offer *Undo* for it, and take it back.
- **A message goes with its change.** The store keeps the refs already undone (`isUndone`); `offerUndo` watches it. "Already reversed" counts as done.
- **Redo ends at the typed words.** Before the page's undo takes over, the editor redoes all it can, so what is saved is the full text. The redo chord is `UndoRedoKeys`, in both the block editor and *Edit as Markdown*.
- **An emptied line and its tidy-up delete are one step.** The mock now refuses to undo an edit of a trashed block, as the backend does (`undo_edit_of_a_trashed_block.json`).
- **A dialog over the page holds the page's undo back**; side panels do not.
- **"Go back"** says which page, or every page of all spaces: the backend's sweep is not limited to a space, so the issue's wording "in Personal" would have been wrong.

## Traps

- **A step without op refs is undone by time.** `undo_page_group` reverts everything of this device within half a second, whatever the stack thinks it holds. The attachment rename recorded none, so its undo took the words typed just before. `rename_attachment` now answers its op refs. Adding or deleting an attachment still records none.
- **A message lives 8 seconds; the waits of both test runners outlast it.** "The message goes" passes without any fix unless the assertion has a shorter timeout (`SOON` in the specs).
- Sonner lets a dismissed message go 200 ms later. A test file that ends sooner leaves that timer without a window, and the `undo-shortcuts` mutation run then failed before its first mutant; `page-undo-message.test.tsx` waits for it.
- A slash command is a step of its own too, so one `Ctrl+Z` leaves `/h2` as text. Making the command and its query one step (E9-05 of the review) is left for later, as the issue says.
- A `delete_block` replayed as a payload in a conformance fixture stamps row and op apart, so an undo of it needs `"via": "command"`.
- `PAGE_BROWSER_QUERY_ROOT` and `invalidatePageBrowserData` moved to `src/hooks/derived-caches.ts`; left where they were, `undo-message` closed an import cycle.
