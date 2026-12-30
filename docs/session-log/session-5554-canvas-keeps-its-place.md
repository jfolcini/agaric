# Session 5554 — The canvas keeps its place, and a drag its card

The canvas half of #8051, the lesser findings of the 1.1.2 UX review on graph and canvas. Copy and paste of cards and the guide lines are large and stay open there.

What changed, and the choices the issue left open:

- **Drags** are measured in world points (`Press.at`), so the wheel can move the canvas under one, and a drag held at the edge pans it (`edgeSpeed`). The card is placed again in the camera's own frame, or it shakes against the pointer. Still one write and one undo step.
- **Coming back**: the camera and the selection are kept by page in memory (`leftViews`), not stored. A camera nobody moved is not kept, so such a board is fitted to what is on it by then.
- **A phone** opens a board it would draw too small to read at 100 %, on its first card.
- **Undo** names what it took back: an entry carries a `name` for its messages, through redo and back. A new card keeps its name as its text joins it; any other change that joins a step takes the name off. Only the canvas names a delete of several; the outline still counts its changes.
- **A finger**: a double tap does what a double-click does. d3-zoom stops the `touchend` of a finger on empty canvas before React hears it, so the guard against the browser's mouse events is a listener of its own; without it a new card lost the focus, and blank as it was, itself. *Select more* in the card menu has taps add to the selection until it is empty.
- **Colours in dark**: the fill stays, held down by link contrast; the edge is the accent itself, at 2 px. Its contrast is pinned in every theme.
- **Far titles** keep their words whole. In an ellipse or a diamond they are smaller at most, 28 px and not 36, or "Ship?" would not fit a default diamond.
- **Pasted Markdown** loses the signs of headings, lists and quotes; numbers and the boxes of tasks stay, as they say something, and so does all of fenced code and display math.
- **The title** over a canvas starts where the canvas does.

Three entries were gone already: `0` and `1` on a French keyboard, code cut off at a card's edge, which wraps, and lines that break at other words once a card is edited.

Checked: the unit and component tests of the canvas, its browser specs on the mock and on the real commands, and pictures at desktop, tablet and phone size, light and dark.
