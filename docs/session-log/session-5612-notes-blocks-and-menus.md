# Session 5612 — Pending review notes, blocks and menus

Asked: every line of four comments on #7338 about blocks, their menu, selecting, dragging and page mode.

## Decisions

- **A link is in a block's menu only when the click was on it**, or when the menu came from the keys, which have only the caret to go by.
- **The widest group of the block menu has a width per language.** One width for all would make the English menu as wide as the German one.
- **A task marker that made a saved block a task remembers what the block was**, so undo and redo set the state and the list style as well as the text.
- **A page switched to Page or Blocks keeps that until *Edit pages as* changes**, as the newer choice wins. Someone who tries the setting and puts it back finds the page as it was.
- **Deleting the page on screen also takes it off the recents list.** The second message over *Undo* came from a re-read of the page just deleted, and that read was also what had cleaned the list.
- ***Open* after a capture goes back to the space the text went to.** Each space has a Today of its own.
- **Only the ⋮ of the Week and Stream views closes on a scroll.** The Daily view's stands in the header, which does not move.

## Left as they are

- #8088, keys lost just after a page is opened by its name: gone since #8135. Enter and letters sent 0, 60 and 150 ms after the page opened all arrived on the real commands, also with answers 300 ms late.
- #8127, the reference count on a heading: the zoom is where its references are listed.
- #8188, a marker typed in a new block whose first save is refused: the refusal is already said, and keeping the marker needs a mechanism of its own. A page left before the first save keeps the task: both writes go out.
- #8135, an open list on a tag's page: it takes the moment in which the first field brings in the table above it, and nothing is lost.
- #8131, `arrowsGoTo`: the listener left over does nothing and goes at the next key.
- #8167, `TemplateSection`: written into its caller it takes `PageHeaderMenu` over the linter's complexity limit.

## Traps

- A menu closed by a scroll gives the focus back to its ⋮, and that focus scrolls the page back. `preventScroll` is needed wherever `useCloseOnScroll` is.
- The first browser test of the second trash message passed on the old code: the click on *Undo* waited until the message over it had gone. It now has three seconds.

## Review

One reviewer read the branch, reproduced the reds and ran the changed files. Fixed: a click into a line that closed a day's menu lost the caret to the ⋮ (a browser test, red first), and a comment that still said every block has a zoom. Said here and in the docs instead of changed: *Edit pages as* put back brings a page's own mode back.

## Tests

Every fault a user can see has a test that failed on the old code. The right click beside a link, the press let go beside a chip, the menu's width, the day's menu and the trash message are browser tests, run red against a build of `main`.
