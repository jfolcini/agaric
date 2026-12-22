# Session 4928 — pictures drawn once, whole words in tables, hanging lists, still text on focus

Four faults in how notes are drawn, each reproduced on `main` before its fix.

- **A pasted picture showed twice**, in the text and as the attached copy under it. `StaticBlockAttachments` now leaves out the images the block's text draws (`inlineImageIds`, read from the parsed text in block mode and from the document in page mode). Size, alignment and caption live on the attached copy only, so a block where one of them is set keeps the copy. The copy was also the one-click way to full screen, so the picture in the text has a button for it (`OpenImageButton`), and it no longer runs past the column.
- **Tables cut words in half**: `word-break: break-word` on the text box lets a column shrink to one letter. Tables break between words only. A query table's values break at the hyphen of a date and at `Due date`'s space too, so they are sized to their text up to 300 px, and the table scrolls in its own box.
- **Wrapped lines of a list item** started under the marker. The marker hangs in room the text box leaves (`--list-marker-width`, `--list-marker-gap`); in page mode it floats beside a text box of its own. The first line's text and the marker stay where they were.
- **Focus moved text**: highlight.js's stylesheet padded the static code block a second time, and `chip + chip` matches in the editor across bare text and misses touching chips, which ProseMirror puts its separator between.

Traps:

- The full-screen button takes the clicks of a picture smaller than itself: `inline-image-fold` and `linked-image-6342` went red on it. A container query on the picture's box hides it there.
- The viewer is the row's child in the React tree, so a click on its backdrop would start editing the block under it.
- A number from 10 on is wider than the marker's box. It sticks out before it: pushed into the text, it moved the first line only. The box undoes the inherited `word-break`, or `10.` breaks over two lines; `white-space` will not do, TipTap's stylesheet resets it on uneditable elements.
- Leaving page mode requests a web image the external-image policy blocks: TipTap's `EditorContent` drops the node views as it unmounts, and ProseMirror draws the bare `<img>`. Seen on `main`, reported to the orchestrator, not changed here.

Reds on `main`'s source: `list-hang`, `focus-moves-no-text`, `pasted-image-once`, and the new tests in `table-view-render` and `query-table-columns`. `inline-image-1434` pinned the second picture, and now pins that there is none.
