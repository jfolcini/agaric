# Session 5402 — Selecting and copying blocks as other apps do

#7964, rows 1 to 5, 9 and 10: the usual keys, a mouse drag, the block menu and the bar do what Notion, Workflowy and Word do. Pasting and moving (the other rows) is its own pull request.

**What there is now.**

- With only the caret in a block, `Ctrl+C` copies the block with everything under it, a fold's section included, and `Ctrl+X` cuts it and puts the caret in the block before. `Ctrl+A` takes the block's text, then every block. Page mode does the same on the cursor's block, but its first `Ctrl+A` still takes the whole page: there the page is one text.
- A mouse drag that leaves the block it started in selects blocks (`use-block-drag-select.ts`), live, both ways, over the journal's days, scrolling at the edges. Touch keeps its gestures.
- A copy is written once from the Document text (`block-clipboard.ts`): clean HTML, plain text, and the Document text itself in the HTML's `data-agaric-blocks`, base64 of its UTF-8. Every path writes it: the keys, the menu, the bar, and an editor's own `copy` and `cut` events, which is what the system's *Copy* runs.
- The block menu starts with *Cut*, *Copy*, *Paste*, *Copy link*, *Copy as*. *Copy subtree content* and *Copy selection* are gone: they are *Copy*. *Copy link* is an `agaric://block/` address in other apps and a block reference in Agaric.

**Decisions and traps.**

- The clipboard plugin's `writeHtml` is refused on Android, and nothing reads HTML through the plugin. So `writeCopy` tries the plugin, then `ClipboardItem`, then the text alone, and the app remembers its last copy: a paste that brings only that copy's plain text reads as its Document text.
- The plain text is no longer the Document text, so every reader of `text/plain` inside the app had to be looked at. *Edit as Markdown* lost a pasted block's properties until it read the Document text too.
- A selection's bar and menu act from the tree they are in, which need not hold the selection's last block. `selectionByPage` assumed it did, and from such a day took that day twice and missed the other.
- The bar of the selection appears above the rows and pushes them down, so during a drag the pointer was a row off. The bar waits for the release (`block-drag-selecting` in `index.css`).
- A selected row still has no tint while it is dragged over, only its tick: #7165 took the tint away on purpose.
- happy-dom does not run ProseMirror's paste on a dispatched `ClipboardEvent` in page mode, so page mode's *Paste* row is tested in the browser only.
