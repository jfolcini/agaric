# Session 5456 — Keys in blocks act as in any editor

Issue #8029, in its order, and one fault #8070 left. The rule for each key: no word may be lost, checked in the text, in what an undo gives back and in the stored Markdown.

**The lost words.** A list that found nothing kept `Enter` for itself, so words after a `[[` ran on in one block. The words that were really lost had another cause. A block left with several paragraphs is split, and the split's first save waited for the block's create, while the empty-block cleanup, which saw a block still stored empty, waited in the same queue and deleted it. `runUnmountFlush` now registers the split with `trackPendingSave`, so the cleanup waits for all of it.

**Enter at the start of a line** makes an empty block above (`createAbove`) and writes nothing to the line. That keeps the caret, the dates, the task state and every link, and one `Ctrl+Z` takes the block back. `Backspace` there takes the new block away again instead of merging into it (`takeBackLineAbove`), or the line's dates and links would stay on the block a merge deletes. Only while the caret stays in the line: whether any other empty line may go is a question for the backend, and a key pressed while it is asked could put text or blocks into the line before it goes. With all the text selected, `Enter` empties the block and makes one below: the emptied one is kept from the cleanup, or the undo has no block to give the text back to.

**Page mode.** Chromium puts the first letter typed after `Enter` at the start of the page's first line into the line above, as its own selection stays where it was. Dropping the DOM selection makes ProseMirror write it again. `main` had this too.

**Ctrl+Shift+arrow.** `indentBlock` and `dedentBlock` have no default key, the first rows of the catalog without one. An empty `keys` has no chord to match and no chord to clash with, and both lists say *No key*. The block menu shows `Tab` there while `Tab` indents.

**Zoom.** The empty line made for a zoom into a childless block goes when the zoom ends, through the same cleanup as any empty block, so typed text, a property or a tag keeps it. The cleanup never takes the zoomed block itself, which a zoom into an empty line made it do.

`e2e/keys-in-blocks.spec.ts` runs on the real backend, each key in both modes where both have it; on `main` every test of a fault failed. The specs that pressed `Ctrl+Shift+→` to build a nested page press `Tab` now. The vitest suites of the editor, stores, library, hooks and components were run, and the editor, page-mode, keyboard and settings Playwright specs on the mock and the real backend; the whole lanes are CI's.
