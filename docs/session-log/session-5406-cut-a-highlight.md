# Session 5406 — `Ctrl+X`, `Delete` and `Backspace` on text highlighted over blocks

Issue #7964, row 13, the last one. Built on the pasting half (session 5403). A highlight over several blocks could be copied (session 5402), but no key removed it.

- `highlight-remove.ts` takes the parts `highlight-copy.ts` copies. It cuts the two end blocks' documents, not their Markdown, and saves the join with `mergeInto`; the blocks between then go with `removeMany`. No backend change.
- The first block stays, as in page mode and as with Backspace at the start of a line: its id, task state and properties are the line's, also when all of its text was highlighted. The last block goes to the Trash with its own.
- What would go with a deleted block but was not highlighted (what a fold hides, the last block's children, what follows the last block under a parent that goes) is moved out before anything is deleted: under the first block, or the nearest block above it that stays and is no deeper than the old parent. So no block gets deeper, and the depth limit cannot refuse.
- Everything `mergeInto` could refuse is decided before the first write. Then both ends are trimmed instead: two pages, code, a table, ends in different wrappers (a quote and a paragraph, two kinds of list), a text over the length cap. A heading and a paragraph do join, as in page mode.
- An embed or a query shows words that are not in its block's text, so where an end of the highlight falls in it cannot be told. It stays as it is, unless nothing it shows is outside the highlight (`cutInto`). A block that is only a picture or a divider is told the same way.
- A file attached to the last block shows under its text, so a highlight in the text ends before it. It would go to the Trash with its block, so then the lines do not join (`attachedAfter`).
- An end that is only touched is left out, as in a copy, so those lines do not join; page mode joins them. The user docs say so.
- The undo store keeps a stack per page. `holdUndoWhile` now takes the other pages an action writes to and puts its one entry on each page's stack; an undo by refs on one takes them off the others. So one `Ctrl+Z` in either day of the journal brings both back. With the entry on the first day only, an undo in the second took back its half and left the first day's failing. An undo puts back whole texts, so while the other day holds a newer change it is refused with a message, else that change would be lost; a write in the other day ends the redo for the same reason. A redo puts the entry on both days again (`redoOtherPages`). The first day counts as the day last worked in (`markTreeInteracted`), as it can be left with no block for a caret. The cap of 200 refs on an entry is for typing; one action goes up to what one `undo_ops` call takes, or a cut of a few hundred blocks needed two undos.
- With a highlight no editor has the focus, so a paste pressed right after `Ctrl+X` goes to the page's body. `copy-in-flight.ts` held only pastes into an editor. It holds that one too now, and sends it to the editor the cut left the caret in. Selected blocks have a paste of their own (`use-block-paste.ts`), so a held one is not sent to the body.
- A highlight that is copied or cut clears what the last cut of whole blocks remembered: words paste as new blocks, also where they read the same.
- A cut of selected blocks now selects the block above them, or the one below, as a cut with the caret puts the caret there: with nothing selected, a `Ctrl+V` right after it did nothing. The key goes through `useBlockCopy`'s `copy`, as the bar and the menu do. A held paste looks up what is selected once the cut is done, as the block it was pressed on is gone. Over two days it is the block above the first of them all, also when the last day is left empty. Held down, the key cuts once: its repeats would take the neighbours one by one, and the clipboard would keep only the last. The same holds with the caret in a block, where a cut highlight leaves it (*Ctrl+X held down takes the highlight and leaves the lines after it*, red before with only one line left). A paste lands beside the selected block, so a cut from between two levels can come back at the neighbour's, as with the caret.
- A letter typed over such a highlight does nothing, as before.

Traps:

- A redo pressed while an undo from inside a block still runs is dropped (`runBlockPageHistory`). The caret comes back when it is done, so the specs wait for that.
- A code block's static render starts with its scroll area's `<style>` text, so a spec that counts characters starts at its `code`.

## Reds

The browser tests are in `e2e/copy-blocks.spec.ts`, *Removing a highlight over blocks*. All twelve were red on the bridge before the change. In nine the assertion was the one named by the test: nothing was removed, no notice, no caret. The other three were red for a mistake of the spec (where a code block's text starts, a row out of view, a comparison that already held before the cut), and were shown red again with `just falsify` on the bridge, together with two more:

- `highlight-remove.ts`: code allowed to join (*an end in a code block*: `above let b = 2`); the other page's writes left on its own history (*over two days*: one undo brings back only the first).
- `highlight-copy.ts`: no `cutInto` (*an embed the highlight ends in*: the embed is gone).
- `copy-in-flight.ts`: only a paste into an editor held (*a few hundred blocks*: nothing is pasted). It survived until the spec slowed the clipboard's write.
- `undo.ts`: one action under the cap for typing (*a few hundred blocks*: one undo brings the blocks between back, but leaves the join).

A cut of selected blocks: *of a selected block by the key* / *by the menu leaves a neighbour selected* and *on a selected block, after a cut* in `e2e/paste-lands.spec.ts` were red before the change (nothing selected; the block not pasted).

Found in review, each red on the bridge before its fix: *a picture and a divider the highlight stops before stay* (the picture's block was gone), *from inside an embed the line under it is trimmed* (the caret was not in that line), and the two *over two days of the journal* tests (an undo with no caret in the day, and one in the second day).

The second review's: *an undo or a redo in one day leaves what was written since in the other* (the words typed there were overwritten), the picture followed by words in *a picture and a divider the highlight stops before stay* (the picture was gone), and *a cut of blocks selected over them selects the block above the first* (nothing was selected).

From the PR's review: *one that only touches the first day leaves the caret at the join in the second* (the first day's tree answered, and the caret went to the line's end: `keeps thisX`).

The two-day tests first dragged under the page's header and to the window's bottom edge, where the browser scrolls and the highlight ends elsewhere than aimed; they now use a taller window.

The unit tests' reds are the killed mutants of `node scripts/run-mutation.mjs`, with the changed modules added to `stryker.modules.mjs` for the run. The first run found one test that could not fail for the table rule and gaps in the order of the moves; a bug in that order had already shown in the unit test of *what follows the highlight*. What still survives in the changed lines are guards for the type checker and default values. The rest is older code the browser specs cover.

**Edited assertion.** *a highlight over blocks: no key deletes under it* pressed the three keys and expected nothing to change, which is what row 13 changes. It keeps its second half, `Escape` and a click.

## Suites

`just check-fe`. `copy-blocks.spec.ts` whole on the bridge, and on the mock through a temporary config without it in `REAL_BACKEND_SPECS`; there its paste of a copy's plain form fails, as the mock keeps property lines as text. On both, the paste, undo, selection and cut specs (`paste-lands`, `journal-undo`, `block-undo-chains-page-undo`, `undo-redo-blocks`, `select-blocks`, `week-cross-day-clipboard` and the like). `just e2e-related` picks every lane whole, because `undo.ts` changed: CI runs them.
