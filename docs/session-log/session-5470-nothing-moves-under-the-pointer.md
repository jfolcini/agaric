# Session 5470 — nothing moves under the pointer

The eight boxes of #8036: picking rows, a message, a dialog, a tip or a web link leaves the next press where it was aimed. No box is left out.

## Causes worth knowing

- **The bar stood in the flow.** Above the list it pushed every row down as it came, so the second press of a double click hit the row above. It floats at the foot of the pane now, for blocks, Pages, Trash and History (`SelectionBar`), and the scroller's foot (`--phone-nav-h`) grows by its height, on the computer too.
- **A floating bar comes up under the pointer itself** when the row pressed is at the foot, so it ignores the second press of a double click.
- **It is drawn into the pane, not where its view is.** Inside the scroller an `absolute` bar would scroll away, and `sticky` would give it a place in the flow again.
- **One tree per day.** Week and Stream mount a `BlockTree` for each day, and each drew a bar for its own share. The trees publish their shares (`selection-shares.ts`); the first draws the bar, and an act runs on every share inside one `holdUndoWhile`, so one Ctrl+Z takes it back on every day.
- **The backdrop is what the second press hits.** Radix takes it for a press outside, and its `mousedown` also took the focus from the dialog's field. The issue asked for half a second in which no press outside counts; that broke every test that presses outside at once, and would have turned others flaky. The browser counts the presses itself (`detail`), so the scrim ignores the second one and nothing else.
- **An empty day takes the focus the space picker gives back**, so the tip shows only on a change to a space whose day has blocks. The spec changes space twice for that. The tip itself is gone since #8088, whose tooltips open only for a focus that a key moved; here is only its test.

## Choices

- The bar is as wide as the lists (`max-w-list`), not a pill round its buttons: its buttons then hold still when the count changes.
- A drag in the margin still hides the bar until the button is up.
- On a phone the bar for blocks is at the foot of the screen on a short page too; it used to follow the last block.
- *Move to page…* over several days gives one message and one undo step per day. The other acts are one step.
- Shift+click from one day to another, the second half of E4-18, is not in the issue and not built.
- The sheet has the dialog's guard too: on a phone the same windows are sheets.

## Red first

`e2e/nothing-moves.spec.ts` ran on a build of `main` with #8085 first, and its first sixteen tests failed: a row 74 px lower, the last block at 647 of 72 px, two bars for two days, an alert dialog nobody asked for, a link opened by a drag, a dialog gone, the toaster focused by Alt+T. The one about a message over the bar stopped at the message's words there, since the bar stood at the top; it fails on the overlap when `AppToaster` leaves the bar's room out.

## What the review found

- **The bar moved the rows as it went.** Without its room the view was too short for where it was scrolled to, and jumped 74 px. The view keeps the room now until it is scrolled out of it. `--nav-bar-h` is split from `--phone-nav-h` for that: the phone's bottom bar is not as tall as the room.
- **A double click in a menu of the bar lost its second press**: React sends a press in a portal through the bar.
- **Blocks of several days** went to the end of their own day when that day was the page picked, and lost the selection when they could not be moved.
- **A block taken with `Shift+↓`** at the foot came to lie under the bar.

Each has a test, seen red with its line taken out.

## Old behaviour that tests pinned

- `BatchActionToolbar.test.tsx`: off a phone the bar stayed in the flow and claimed no room.
- `BlockTree.test.tsx`: the bar's place before or after the rows. Its place is measured in the spec now.
- `use-block-multi-select.test.ts`: the message's parameter is `count`, for its plural.
- `recents-row-hides.spec.ts`: the row of recent pages kept clear of the block bar at the top, where the bar no longer is.
- Eleven specs look for the region *Notifications F8* rather than *Notifications alt+T*.
