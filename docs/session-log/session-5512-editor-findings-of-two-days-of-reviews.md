# Session 5512 — The editor findings the reviews of two days left open

Eighteen findings that reviews of the pull requests merged on 29 and 30 December had left, each tried on `main` first. Four were fixed by then: the empty line `Ctrl+O` and `Escape` took away (#8088), an empty line in a pasted list and cells copied with a picture of them (both #8086), and *Turn into* opening two menus (#8077). The rest is below. The rule for each key and paste: no word may be lost, in the text, in what an undo gives back, or in the stored Markdown.

**The lost words.** `Backspace` under an empty line deleted the full block, with its date and the links to it, to keep the empty one; the empty line goes now. A paste of HTML waited for its converter, so leaving the line at once lost it. The converter comes with the editor, which is loaded on first use itself, and the paste is one synchronous step: most of the guards that were there for the wait went with it. *Duplicate* in page mode copied a block's text in the document, which holds nothing else of it; it goes through the backend. Undoing a deleted file took the words typed in the same half second along, because the step was undone by time: `delete_attachment` answers the op it wrote, as `rename_attachment` did. Letters from an on-screen keyboard stayed in the *New page* field, which closes; they have no key, so they are read off the field's end.

**Keys that came too early.** An `Enter` or `Backspace` during a join or a split was ignored. It waits for the one before it now, instead of being thrown away.

**A line only looked into.** Zooming into a line with nothing under it makes an empty one to type in, and leaving deletes it without an undo step. With nothing else to undo, `Ctrl+Z` takes the newest change of the visit by time, and that was the delete: the empty line came back. It showed only on a busy machine, where the making and the delete are more than half a second apart. The line is taken back now instead of deleted, unless something was written since. The store's `remove` does it (`madeBy`) and not the undo store's `discard`, which leaves the line on the page until the backend has answered: words typed in it by then were lost. `keys-in-blocks` waits the half second out.

**Typed right after a paste.** A paste of several blocks is written by the backend, and the caret moves to its last block once the page is read again; what was typed until then was lost, or stood before the paste in page mode. `keepTypedDuringPaste` keeps the letters and they go where the paste ends, also when the caret has left by then, through the store if no editor is there. `paste-lands` had lost one on CI. Two earlier versions put the letters into the line at a press or an arrow; the review found that this moved the pressed line from under the pointer, and that block mode lost them with a click in the same line. A shortcut and a composed letter still put them there, since they act on the text. An on-screen keyboard names no key, so its letters are not kept. A paste into a page closed before the save ahead of it has answered was lost too, and goes in now.

**Chips and marks.** `/code` and `Enter` inside an address dropped what Markdown can say. Code keeps the marks around it, which the serializer had refused so far.

**Several days of the journal.** Ticked blocks are one selection, but each day has its own tree. The keys reached every tree through a listener; the block menu's rows now go the same way (`onTickedBlocks`), so both share one undo step. *Move to page…* and *Read aloud* work on one page and are left out of a menu over several.

**A picture moved to another block** is drawn there and no longer below the block its file is attached to, as long as both are on one page. For another page this would take a search of all text at each page load, so it is still drawn twice.

**Linux.** WebKitGTK gives a page no undo in any text field, not only in the title, and tells it nothing of a middle click on text at rest. `gtk-clipboard.ts` does both. WebKit counts `insertText` as part of the typing before it, so a paste in the title was undone with the words before it, until the selection is set anew.

**A checkbox 2 px low.** A spec allowed exactly 2 px, with a comment that explained them. Beside an embedded heading it was 3.5 px high. `--block-first-line` had the page's line; an embedded row now has its own.

**React's warnings.** They print on the dev server only. A dialog takes the focus while React draws it, and the save of the block that loses the focus ran `flushSync` there. Opening the dialog in a transition does not avoid that, as a comment said.

**Made code.** What code cannot hold is written as Markdown before the toggle drops it. A list item only where the toggle takes it out of its list, which TipTap does when nothing else that is selected can be made code in place: otherwise the item stays a list, and its Markdown would stand in it as words.

**Traps.**

- *Turn into* on several lines has to write their text in the turn it reads it. Written after the list styles, it erased what was typed meanwhile, and a mock answers too fast to show it: the spec holds `delete_property` back.
- The desktop lane runs in a cloud container once `webkit2gtk-driver`, `openbox`, `xdotool` and `tauri-driver` are installed. Build the app from a plain shell and pass `WDIO_SKIP_TAURI_BUILD=1`.
- A picture with a chosen width fills its box, so its arrows look right; only one that is small by itself shows them at the end of the caption.
- Inside `stopEvent`, a file let go on a line open in an embed must stay React's: ProseMirror hears the drop first, and both would attach it.

**Shown red.** Each fault a person can meet has a test that failed on a build of `main`, on the real commands where the mock cannot show it: `keys-in-blocks`, `paste-from-programs`, `page-mode-like-a-document`, `page-mode-toolbar`, `typing-formats`, `table-math-code-edit`, `undo-from-message`, `ticked-blocks`, `removed-picture`, `phone-swipes`, `drop-upload`, `new-page-dialog` and `block-metadata-row-layout`. The middle click and the title's undo failed in the real desktop app (`e2e-tauri/block-clipboard.e2e.ts`). React's warnings failed on the dev server in `windows-close`, `voice-note-record` and `sync-pairing-flows`; `useEditorBlur.test.ts` holds the first with `just falsify`.
