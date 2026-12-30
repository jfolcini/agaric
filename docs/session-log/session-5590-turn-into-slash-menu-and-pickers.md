# Session 5590 — Turn into, the slash menu and the pickers

Third and last PR for #8044: the second half of its heading "Formatting and Turn into", and its heading "Slash menu and pickers".

## Turn into, signs and word marks

*Turn into* shows each row's key and opens the code and callout pickers right under their row. `Ctrl+Alt+0` makes a block plain text and `Ctrl+\` takes formatting off. With nothing selected a mark acts on the word the cursor is inside of. `[] ` is a task and `1) ` a number. A task line in a quote or callout has its checkbox, `>>` after a quoted line is a quote in the quote, and the default highlight colour has a dot, as it looks like yellow.

Decisions and traps:

- `>>` is read only after a line with one `>`. At a block's start it stays text: a pasted Python prompt (`>>> print(1)`) starts so. Text that starts with `>>` right after a quote is written `\>>`, or the quote would take it in on the next read.
- The word at the cursor is formatted by the `toggleMark` command itself, so the buttons do it too. A TipTap command's `state.tr` is the running transaction and `tr` in its props is the same one; `state.selection` follows it once `state.tr` was read.
- The open picker stands between two `role="menu"` lists: a menu may hold no text field.
- Page mode reads a typed task marker when the caret leaves the block, `Escape` does not leave it. A browser spec has to move on first.
- The stock `Mod-Alt-0` of TipTap's paragraph is taken out: it kept the list style.

A callout's own title in place of its type (E7-14) stays out. *Turn into* › *Callout* makes the block's text the first line, so a whole paragraph would turn into a bold heading, and in the editor the first line of a paragraph cannot be styled apart from the rest. The separator in the bubble (E7-24, R1-15) had been put right by #8087.

## Slash menu

`/now`, `/later`, `/calendar`, `/video`, `/page` and `/mention` find the command they mean. `/today` and `/tomorrow` open the date picker on that day, so `Enter` takes it. *Turn into* from the keyboard is narrowed by typing. `/query` opens on its search field. `/home` at the end of a line no longer sets a location, `Status::` no longer opens the property list, and a canvas card opens no empty list. A press beside a row keeps the caret, and a list whose line is scrolled away closes. The example page says where a `/` works.

Decisions and traps:

- `openSlashPicker` writes two spaces after `/turn` and puts the caret between them. The first is part of the query, so the letters typed go on a word of their own; the second keeps the block's text out of it.
- That list stays open on letters that find nothing, and `Enter` or `Tab` closes it: closed, it would leave the next letters in the block. Its key pressed again does nothing: two of them open at once took the block's text with them. Its opening waits for no import, or a letter typed at once would go there too.
- A list closes on a scroll only once its line has been in view: the scroll that brings a line in runs after the list has opened.
- `/toggle` finds nothing. The menu has no command that folds, so there is nothing to name.

The caret after `/h2` in the middle of a line (E5-26) had been put right by #8082; a browser test holds it now in both modes.

## Pickers

`#` and `@` start with the tags used most and draw 50 at most. An emoji is found by every name GitHub and Slack give it and by the start of its keywords, no longer by letters scattered in them; `:x:` converts, and `:30` opens nothing. `[[nov 20` offers last November's page too when it exists. `::` at the start of a line offers *Create* for a new name, finds the properties that are only defined, and a property with fixed choices offers them in a list once its key is in, in both modes. Block references have an icon of their own. A sign that opens a list at the start of a heading, quote or list item keeps the letters after it in order.

Decisions and traps:

- The letters after such a sign went before it, on `main` too: ProseMirror leaves the caret behind the mark that wraps the typed sign, and after a marker that is no text Chrome inserts at the mark's start. The renderer puts the caret into the mark's text (`onBeforeStart`).
- The emoji data comes from emojibase, which already holds emoji of a Unicode version no font draws: the generator leaves those out by `NEWEST_DRAWN`.
- The value list opens only once the space's definitions are loaded, because the editor asks without waiting. Searching the keys loads them.
- `PropertyPicker` registers its value list after its key list: on a picked key the first closes before the second opens, and the closing one resets what the editor announces.
- A picker's plugin key must be in `pickerKeys` (`page-keys.ts`), or its Escape and arrows go to the page.
- Not done: the letter case and the hints of the menus' labels (E9-23, E9-24, E9-27), which the issue ties to #6902.
