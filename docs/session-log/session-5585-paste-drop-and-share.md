# Session 5585 — Pasting, dropping and sharing text

Last of three pull requests for #8047: what other programs copy, where it goes, and text given to another app.

- **What a web page, Word or Google Docs marks stays marked**: the fixes are in the HTML reading (`clipboard-html.ts`, `inline-turndown.ts`). A page's text pasted in *Edit as Markdown* and in Quick capture comes as Markdown.
- **Plain text is read in one place**, `pasted-text.ts`, for both modes. Lines with no blank line between them are one block, also in page mode, which made a block of each before. `•`, `◦`, `▪` and `‣` start a list item. Text indented as code is one block with its lines. Lines pasted into an empty task or list block are one each.
- **A path, a pattern or a name on one line** (`C:\.ssh`, `__init__`, `a*b*c`) keeps its signs. Lines copied from *Edit as Markdown* are Markdown as they are; the paste carries `text/markdown` to say so.
- **A drop is a paste** at the pointer (`pasteDrop`, and `EditableBlock` for a line at rest), so a link, a list or a name dropped reads as the same text pasted does. The editor's own drags stay ProseMirror's. A word dragged out of the edited line onto one at rest is a `cut` event of that editor, or a `copy` with a key held.
- **Pictures inside a copied page** (`data:`) go to the block the pasted text ends in, through the paste of files that was there. `takePictures` takes them out of the HTML first: one left in put its bytes into the note. A picture alone brings its alt text as plain text, which is left out.
- **`Ctrl+V` with nothing selected** pastes at the end of the page, when one tree is mounted.
- **Share… on Android** is `AgaricShareBridge.shareText`: the text goes in the intent, so it has a length limit, and nothing is written to a file.

**Trap.** A cut of highlighted words, with a paste pressed right behind it, has nothing selected and no caret when the key arrives, and a caret once the cut is done. The new paste at the end of the page then ran beside the editor's own. `use-block-paste.ts` looks again after the wait; `copy-blocks.spec.ts` had caught it.

**The bar of selected words refused a drop.** It shows a quarter of a second after words are selected, so a drag begun sooner had it come up over the line below. `SelectionBubbleMenu` stays away while something is dragged; one in four runs under load had shown it.

**What the review found.** Text is code when two lines are indented, and that caught nested `•` lists, wrapped letters with a link and Markdown with a command in it: a bullet, a link, an address alone, a heading or bold words mean it is not. A comment of several lines means it is, though its lines start like a list. A drop on a divider or a formula replaced it, since such a block opens selected; the text goes below it now. `colspan="100%"` made a table of a hundred columns.

A word dragged to another line is a cut and a paste, so it takes the undo of both.

**Changed on purpose in older specs:** `block-paste-outline` expected a paste to do nothing once the block it was for is deleted; with nothing selected it goes to the end of the page. `page-mode-paste-names-6033` expected a name dropped to stay text, and `page-mode` and `page-mode-batch-writes` plain lines to be a block each, and `paste-lands` an italic word joined to the next one as `_two_world`, which no reader takes for italics.
