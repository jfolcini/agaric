# Session 5548 — Typing over text highlighted across blocks

Text highlighted over several blocks could be copied and removed, but a letter typed over it did nothing, and a paste neither. Both replace it now, as in any editor: they go where the highlight began, in the undo step that takes the highlighted words away, so one `Ctrl+Z` brings the text back.

**How.**

- *A letter* is written with the text that is left, in one save, and keeps the formatting of the text before it. The letters after it are typed in the block as anywhere, and are undone as such. `startTypeAhead` keeps those pressed before the caret is there, now after `Ctrl+X` and `Delete` too, where they were lost.
- *An input method* writes only in editable text, and the blocks are none. After a drag with the mouse over blocks, the element that holds the highlight is made editable until any other key, a press or a copy. The word is composed in a small box where the highlight begins, never in the blocks, and is then put in as a letter is. Given up, the highlight comes back.
- *A paste* is the editor's own, made once the caret is where the highlight began. `takePaste` lets it into the undo step under way; every other paste keeps a step of its own.

**Choices.**

- Where the highlight begins and ends in an embed, a query or a picture there is no text to type in, so nothing changes. The other way, a new block for the letter, would leave a block nobody asked for.
- Option with a letter on a Mac types a character (`ś`), but not where that is a shortcut of the app (`Option+T`).
- A pasted picture or file takes the highlight's place too, but is an undo step of its own, as every file is: it has to be stored first, and waiting for a large one would hold the undo.
- A paste over a highlight says what it pasted, with no *Undo* or *Paste as text* beside it: they undo a paste alone, and `Ctrl+Z` takes back both.
- A key goes to the highlight only where the focus is on what holds it, or nowhere. In a menu, a dialog or on a button that a click left focused it is theirs, and so are `Delete`, `Backspace`, `Ctrl+X` and `Escape`, which changed the text under an open dialog before.
- After `Ctrl+C` an input method needs a new drag before it writes over the highlight; a plain letter does not.

**Trap.** Chrome puts the caret of an empty box without a size in the text before it, so a composed letter went into a block's own text on screen. The box has a size.

**Not seen on a device:** a real input method over a highlight, on macOS (WebKit), Linux (WebKitGTK) and Windows. The browser test composes through Chrome's own interface.

**Edited assertion.** `use-block-copy`, 'Delete and Backspace remove it…': it held that a letter leaves the highlight alone.
