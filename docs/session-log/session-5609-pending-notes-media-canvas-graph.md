# Session 5609 — Pending review notes: pictures, files, the canvas, the graph and looks

Asked: every open line of #7338 on pictures, files, sound, the canvas, the graph and looks, blocking or not, in one pull request.

## What a user sees

- **A file under a block in page mode starts where the block's text does.** It stood 12 px to the right of it.
- **One size bar on a block with two pictures.** The one that had the focus, as after closing the viewer, kept its bar while the mouse opened the other's. The corner handle and the hint show on the picture under the mouse alone too.
- **On a phone the size bar is on the screen whole**, at the picture's own edge, and in two lines where the screen is narrower than it.
- **A picture named by the clipboard** (`image.jpeg`, `pasted-…`) gets no name of its own as its description, as `image.png` did not.
- **On a canvas the camera follows the caret** in a card taller than the view, and typing in a card panned away brings it back. Both happened only when the card grew.
- **Moving a card and deleting it at once are two steps of undo.**
- **Text pasted in a card** keeps the sign before an amount, and display math that starts on its fence line or in `\[ \]`. A bulleted line that starts with a number keeps its `-`, as a numbered line keeps its number.
- **In the graph** the name of a node picked out stands clear of the dots where it can, and *Showing … of …* counts the edges drawn.
- After *Read aloud* a later jump to a row leaves no room for a message that is gone.
- A list in the journal's mode menu and in *Copy to space* does not say the menu's name twice to a screen reader.

## Tests that were missing

- The last finger of a pinch and a cancelled touch turn no picture; the double tap and the stroke to the next picture in a browser; *Dark pages* in the PDF reader.
- The order in which picked-out nodes get their names.
- With Literata: the grip, the chevron, page mode, the phone and a canvas card's checkbox, each against the capitals.

## Left or gone

- The hovered row in One Dark Pro is 1.09:1 on its card, as in Dracula and Solarized Dark; more needs its muted text recoloured, which has 4.64:1 on that fill.
- `notifyUndoNewAction` keeps three of its branches: 33 assertions pin the call's exact arguments. The canvas menu's virtual anchor stays: Radix keys on the object, so a `DOMRect` needs the same object built from it.
- The view of a pushed-in graph can hold a gap between nodes: the docs say so now.
- Already gone: the canvas opening on the cards' stored size, a file that made no step of undo, the embedded checkbox (1 px at most now, in both typefaces and the three sizes), the arrows of a narrow picture.

## Checks

- Each new test was red with its part of the change taken out, by `just falsify` or, for the pasted lines, with the old file back.
- The related unit tests, the print, picture, PDF and gutter specs on the mock, and the canvas and page mode specs on the real commands.
