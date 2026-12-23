# Session 5031 — small things a person sees

PR 11 of the design-system sweep (#7602).

- The line under the current journal mode lies on the header's own line; it floated 5 px above it.
- The calendar's month name is level with its arrows, 4 px lower than it was.
- The `/` menu's four task commands are drawn as a page draws the boxes: empty, dotted, crossed, ticked. `/TODO` had the tick.
- The line where a dragged block lands is blue again. It took `--ring`, which became ink, and an ink line reads as a divider; block mode, page mode and the depth guides share `src/lib/drop-line.ts`. The dragged copy has the floating shadow and lands on the app's easing, without the overshoot.
- The phone's formatting toolbar is solid: the notes under it showed through.
- *Empty trash* is an outline button: the red one is in the dialog it opens. The focus ring of *Switch tab* is drawn inside it, where the strip does not cover it. A select answers the pointer as an outline button does.

Measured and left alone: the titles of Search, History and Pages are level with those of Tags, Trash and Templates already, at four window widths; the lines between toolbar groups are in the middle.

Waiting for its file: the colour of selected text (`src/index.css`, #7594). The boxes' corners were done in #7633.

Shown red on the old code: eight unit tests, and in the browser the mode's line and the month name.

The review found two: the journal modes' focus ring was cut above and below once the tabs took the bar's height, so it is drawn inside them; and a disabled select answered the pointer. Each has a test.
