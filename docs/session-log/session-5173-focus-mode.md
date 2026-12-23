# Session 5173 — Focus mode

The one PR of #7600, on top of #7610's recents row. The issue has the behaviour, decided by the maintainer; this is what it left open.

## Decisions

- **Focus mode keeps the journal's narrow layouts.** A wide Week is columns of tasks with one line of each day's notes, so there is nothing to write in. In Focus mode Week is the list at every width, as the day is without its column. Its task lists count as "everything under the notes".
- **Back has a step of its own, below the zoom's.** The issue put it at `BACK_PRIORITY_ZOOM`, where the last registered wins: a day zoomed before Focus mode would have stayed zoomed while the press left it. A page's zoom is a step of the history since the issue was written, so there Focus mode leaves the press to the history.
- **The recents row takes itself out, the rest is CSS.** The scroller's layout keys on the row being in the document.
- **The exit button has a row of its own** at the top, so at no width does it lie over the title or the text.
- **The message names the keys as set, or the button where there is no keyboard.** `Esc` in the page's title stays the title's, as in every field.
- **The place in the text is put back by hand**, by the code page mode's switch uses: WebKit has no scroll anchoring. A page at its top stays there.
- **The find bar comes after the block and its selection for `Escape`.** The issue's table has it first, but says too that every use `Escape` has today goes first, and leaving the block is one. In the bar's own field the first press closes it.

Found on the way: with a block zoomed, `Escape` on the block menu, or in a reference's preview opened from the keyboard, closed it and zoomed out. What counts as an open popup is one function now (`isPopupOpen`), for the zoom and for Focus mode, and the block menu and a reference's or a link's preview are in it. A property's list of values, a link's preview and the drag of a block acted on `Escape` without claiming it, so the view took the same press; they claim it now.

The listeners for Escape and `Ctrl+B` read the state at the press. Registered again by an effect, they missed a key pressed right after `F11`.

## Verification

Each was broken once and seen red.

- In the unit tests: each view and layout that turns it off, both refusals, the message's keys on each platform, the focus moved off what was hidden, Back's place between the zoom and the history, each kind of open popup, the palette's row on a phone.
- In `e2e/focus-mode.spec.ts`: each kind of hidden part, the toolbar that stays on touch and the room at its left, the place in the text on a page and in Stream, a tag's lists, the caret's line in view, a page at its top, the day without its column, Week as a list, `Ctrl+B`, find in page floating and closing first, the exit button leaving the caret where it is, and every step of `Escape`.

`axe` finds nothing on a page in Focus mode, with the side pane open too. Screens of a page, a day, a week, a canvas and the side pane in light and dark, and of a tablet with the toolbar up, were looked at.
