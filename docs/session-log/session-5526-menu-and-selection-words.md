# Session 5526 — selecting blocks, their menu and dragging, second half

Asked: issue #8045, entries 13 to 24 of its first heading (session 5525 has the first twelve).

## What changed

- **The block menu's edges.** Two rows whose key has alternatives (`Ctrl+Enter/Ctrl+L`) ended 6 px before the others: `Kbd` put its padding classes together without `cn`, so the order in the stylesheet decided. The menu is as wide as its widest group from the start, where it shows keys. *Properties…* has the one sign.
- **Delete shows the key of a selected block**, `Delete/Backspace`. Page mode and *Edit as Markdown* have no such key and keep `Backspace (when empty)`.
- **A letter goes to the next row that starts with it**, accents and case aside.
- **On a phone the sheet slides away.** The menu was unmounted as it closed; it goes now once its sheet has gone, and asked for at another place before that it is open again.
- **A drag can start up to 40 px above the first block or below the last**, and `Escape` ends it: the key clears what the drag selected, and neither the moves after it nor the release do anything.
- **One block left by `Escape` shows the ring alone.** Its box gave a task two boxes side by side. It gives way only while the ring is drawn, so a selection is always seen, and stays from the second block on and after `Ctrl+click`.
- **The question before *Delete* counts what is inside**: "The 3 blocks inside them go too.", what a folded heading hides included, as the delete does.
- **Words.** An empty zoom says *Nothing inside this block yet.*; *Outdent* is the one word in English, as on the toolbar and the swipe.

## Gone before

- The page no longer scrolls under an open menu (#8088), a triple click beside a formula takes the whole line (#8080), and the grip's tooltip is beside it, not over the row (#8077).

## Left out

- Dragging a note, and not only a task, to another day of the journal (E4-27): a task dropped there changes its date, so one gesture would have two meanings. Cut and paste and *Move to page…* do it.
