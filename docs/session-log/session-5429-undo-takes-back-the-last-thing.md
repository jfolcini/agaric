# Session 5429 — Undo takes back the last thing you did

Issue #8019, ten faults around `Ctrl+Z` from the UX review of 1.1.2. The rule they share: outside the text, `Ctrl+Z` takes back the newest thing done since this screen came up, whichever page it was written on, never something older by surprise, and never at the cost of typed words.

## What changed

- **The newest change goes first.** `newestInView` (`src/stores/undo.ts`) finds the page whose latest step is youngest and younger than the view (`beginView`); only without one does the shortcut fall back to the open page or the journal day last worked in. Steps are taken one at a time (`stepInView`), since the next page is known only once the last step is off its stack.
- **Writes made away from their page are recorded with their op refs**: quick capture, page delete, *Link it*, picture size and caption, attachment name, a bookmark, a property set on several pages, a replace across pages, a saved view's delete and rename, a tag's fields and defaults, how its table is sorted and filtered, a page's template marks, a meeting, a file or voice note attached. A property changed from its chip, in the block's sheet or in the page's own list was on its page and still no step, so the words typed before it went first. `recordOffPage`, `offerUndo` and `takeBack` (`src/hooks/undo-message.ts`) are the one way to record such a write, offer *Undo* for it, and take it back.
- **A message goes with its change.** The store keeps the refs already undone (`isUndone`); `offerUndo` watches it. "Already reversed" counts as done.
- **Redo ends at the typed words.** Before the page's undo takes over, the editor redoes all it can, so what is saved is the full text. The redo chord is `UndoRedoKeys`, in both the block editor and *Edit as Markdown*.
- **An emptied line and its tidy-up delete are one step.** The mock now refuses to undo an edit of a trashed block, as the backend does (`undo_edit_of_a_trashed_block.json`).
- **A dialog over the page holds the page's undo back**; side panels do not.
- **"Go back"** says which page, or every page of all spaces: the backend's sweep is not limited to a space, so the issue's wording "in Personal" would have been wrong.

- **What is no step is a barrier.** Some changes have no page to be recorded on or no undo of their own: a move to another space, a property's definition and options, the journal template setting, a tag made, renamed, coloured or deleted, a space, the Trash, a page made or unmarked in Templates, a new saved view, a copy saved from the PDF reader, an import, a restore or revert in History, an agent's action undone. After one, `Ctrl+Z` takes nothing older until something newer is done or another screen comes up, on an open page too, and says so (`passOver`, and `withoutStep` around the write, in `undo.ts`). A new definition made from *Add property* needs none: the property set right after it is the step.

## Traps

- **A write can show before its answer is here**: the change feed takes a moved page's row from the list first, and a press in between took the step before. Such a write holds undo from the click (`holdUndo(null)`), and `stepInView` waits for the holds of every page (`allUndoHolds`), not only of the one it would pick.

- **A step without op refs is undone by time.** `undo_page_group` reverts everything of this device within half a second, whatever the stack thinks it holds. The attachment rename recorded none, so its undo took the words typed just before. `rename_attachment` now answers its op refs. Deleting an attachment from its list still answers none.
- **A message lives 8 seconds; the waits of both test runners outlast it.** "The message goes" passes without any fix unless the assertion has a shorter timeout (`SOON` in the specs).
- Sonner lets a dismissed message go 200 ms later. A test file that ends sooner leaves that timer without a window, and the `undo-shortcuts` mutation run then failed before its first mutant; `page-undo-message.test.tsx` waits for it.
- A slash command is a step of its own too, so one `Ctrl+Z` leaves `/h2` as text. Making the command and its query one step (E9-05 of the review) is left for later, as the issue says.
- A `delete_block` replayed as a payload in a conformance fixture stamps row and op apart, so an undo of it needs `"via": "command"`.
- `PAGE_BROWSER_QUERY_ROOT` and `invalidatePageBrowserData` moved to `src/hooks/derived-caches.ts`; left where they were, `undo-message` closed an import cycle.

## Reds

On `main`'s build, on the bridge (`npx playwright test <spec>`): all five first tests of `undo-from-message.spec.ts` and the block and page redo tests of `undo-keeps-words.spec.ts`; `pdf-viewer-keys.spec.ts` on the mock. On this branch before the review's fixes: *a bookmark, a property and a move…*, *a replace across pages…*, *words typed on today go first…*, and *a chip and a page property…* in both modes, and, before the second look's fixes, the first six of `undo-older-stays.spec.ts`; before the third look's fix, its paste right behind typed words, in block mode. `cargo nextest run conformance` for `undo_edit_of_a_trashed_block`.

By `node scripts/falsify.mjs <file> <old> <new> -- npx vitest run <test>`, each red at the assertion of the test named for it:

- `useUndoShortcuts.ts` in `undo-in-view.test.ts`: the holds left out of what is pending, and of the key's early return; the redo that falls back on the open page; the journal's message when there is something to undo.
- `undo.ts` in `undo.test.ts`: joining by time, with either side made outside the page.
- The record, one at a time: `PageBrowserBatchToolbar`, `useStarredPages`, `starred-pages`, `useSavedViews`, `SavedViews`, `NewTaggedPage`, `SetOnTaggedBlocks`, `notify-definition-write`, `usePageTemplateMeta`, `useSearchReplace`. The property writes, record and hold apart: `BlockPropertyEditor`, `BlockPropertyDrawer`, `PagePropertyTable`, `use-tag-table`, `usePropertySave`. The barrier, each place it stands (`TagList`, `TrashView`, `TemplatesView`, the two History dialogs, `ActivityFeed`, the space editors, `usePropertyRowEditor`, `TagNotesSection`, `useTagColors`, `PdfViewerDialog`, `useImportRunner`, both saved-view lists, `NewTaggedPage`, `useSpaceMove`, `notify-definition-write`, `JournalTemplateRow`), and in `useUndoShortcuts` and `undo.ts` themselves. A meeting's record and its page's history, an attached file's record and hold, and none for a picture in the text, a block undo's wait for a write on a page not known. The hold: `useStarredPages`, `useSpaceMove`, `useSavedViews`, `SavedViews`, `use-tag-fields` and `PageBrowserBatchToolbar` (two places each), `UnlinkedReferences`, `block-value-write` (three places). `derived-caches`: a tag's fields read again after an undo.
- `notify.ts`: 4 seconds in place of 8.

The hold tests ask right after the call goes out (`heldDuring`, `src/__tests__/helpers/undo-holds.ts`): `write().finally(holdUndo(null))` takes the hold in the same tick, but after the call.

- By the reviewer: the page choice of `newestInView`, `closeHistory` in the three editor extensions, the attachment rename's record, `COVERING_PAGE`, the joined tidy-up delete, the message's dismissal, `AlreadyReversed`, the nested page count, the mock's refusal, `take_appends`.

`run-mutation.mjs` over the covered modules this changes (`undo-shortcuts`, `block-value-write`, `template-utils`, `html-paste`, `page-paste`, `move-to-page`, `meeting-dialog`, `validation-codes`): no unexplained survivor.

## Review

One independent reviewer, thirteen findings, four blocking.

- Fixed: `large_futures` at the two `capture_op_refs` of the quick capture; a hand-written invoke stub in `undo-in-view.test.ts`; writes that no step recorded, so the one before went (blocking; found for bookmarks and the batch property, swept over the rest); the page picked before a pending save was recorded (blocking); this log's missing reds; the 8 seconds untested; comments naming code that is gone; a list's write joining words typed half a second before it; a redo of the open page after a change elsewhere; Spanish quotes; the batch property's message without *Undo*.
- Accepted: the redo-all loop and the blocks above a merged one (`use-block-page-history.ts`) have no unit test, the specs on the bridge go red without them.
- Left: `takeBack` counts "already reversed" as done for one op only, as the backend refuses a longer list whole; a batch over 5000 ops cannot be one undo. Both say so where they are.
- Found while fixing: property writes on a page were no steps either; a move's row goes before its answer (see Traps); an area tag missing on a `describe` title.

A second look at those fixes, four findings, two blocking. All fixed.

- The barrier did not hold with a page open: the key fell back on that page's own older step (blocking).
- More writes neither recorded nor barred: options of a property, tags, spaces, Trash, Templates, imports, meetings, attachments, saved views (blocking). Meetings and attachments are steps now, the rest pass over.
- Holds missing where the drawer and the page's list add a property or set a date, and at the template marks.
- An undo started on a page did not wait for a write held on no page in particular.

`main` brought tables, queries and boards (#8072) and pictures, PDFs and recordings (#8081) meanwhile. The first's *Save changes* of a saved view is recorded as the other edits of a view are; the second answers the refs of a new attachment, so an attached file is its own step, and a picture put in the text stays one step with that edit (`attachFile`'s `placed`).

A third look, one blocking finding and two smaller ones. All fixed.

- A file pasted or dropped in a block, or picked by `/attach`, within 0.7 seconds of typing was recorded before those words were saved, so `Ctrl+Z` took the words and left the file (blocking). The words are saved first now (`flushActiveDraft`), but not inside `attachFile`: page mode calls it from its own save queue, where the flush would wait for itself.
- Words typed on in the same block after a barrier joined the ones before it.
- The page a voice note, a pasted file and `/attach` are recorded on had no unit test.
- Left, found in the look at these fixes: with an unfinished `#name` in the line the flush saves nothing, as `active-draft-flush.ts` says it will not, so a file pasted then still goes below the words. A redo brings both back.
