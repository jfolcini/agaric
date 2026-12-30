# Session 5550 — More words find a slash command, and its list leaves the text alone

Fourth of five PRs for #8044, the first half of its heading "Slash menu and pickers".

`/now`, `/later`, `/calendar`, `/video`, `/page` and `/mention` find the command they mean. `/today` and `/tomorrow` open the date picker on that day, so `Enter` takes it. *Turn into* from the keyboard is narrowed by typing. `/query` opens on its search field. `/home` at the end of a line no longer sets a location, `Status::` no longer opens the property list, and a canvas card opens no empty list. A press beside a row keeps the caret, and a list whose line is scrolled away closes. The example page says where a `/` works.

Decisions and traps:

- `openSlashPicker` writes two spaces after `/turn` and puts the caret between them. The first is part of the query, so the letters typed go on a word of their own; the second keeps the block's text out of it.
- That list stays open on letters that find nothing, and `Enter` or `Tab` closes it: closed, it would leave the next letters in the block. Its key pressed again does nothing: two of them open at once took the block's text with them. Its opening waits for no import, or a letter typed at once would go there too.
- A list closes on a scroll only once its line has been in view: the scroll that brings a line in runs after the list has opened.
- `/toggle` finds nothing. The menu has no command that folds, so there is nothing to name.

The caret after `/h2` in the middle of a line (E5-26) had been put right by #8082; a browser test holds it now in both modes.
