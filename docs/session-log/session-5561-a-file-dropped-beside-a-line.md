# Session 5561 — A file dropped beside or below the text

A file had to be dropped on a line itself: let go in the margin, in a nested line's indent or in the empty space under the last line, it was refused without a word. It goes to the nearest line now, and below the last line to that one, in block and page mode and in the journal. While it is held there the line it will go to shows the ring it shows when the file is over it.

**How.** `takeFilesBesideLines` listens on the window, before the lines do. A drag or a drop beside the lines is sent on to the nearest one, at the point of it that is nearest, so the line takes it as any other: one way to attach, one place that refuses a kind of file. `data-slot="under-lines"` names what lies under the lines to write on, or the space there would count as something else.

**Choices.**

- A query or an embed takes a file dropped on it since the sweep before this one, so it is a line like the others here. The page's title and header, what is listed under the page (references, history), the sidebar, the side pane, which only shows a page, dialogs and the canvas refuse as before.
- Below the last line the file goes to that line, and makes no new one: a file always belongs to a line, and a drop that also made a line would be two things to undo.
- Page mode shows the ring too, on a line under the pointer as well; it showed none before.

- In the week view the margin beside a day with no notes belongs to the nearest day that has some; its line shows the ring.
- A line that is out of sight, above or below, takes nothing, as its ring could not be seen.

**Reds.** `e2e/drop-upload.spec.ts` with one piece taken out at a time: the call in `main.tsx` (no line is ringed), the indent, the frame of an embed, the two halves of the out-of-sight check, the page footer's and the week view's `data-slot`, the `dragleave` listener. Each stopped at its own assertion.

**Trap.** Chrome sends only a `dragenter` for the first move over something new, and the `dragover` with the next, so the browser test sends each move twice, as a real drag repeats it.

**Not seen on a device:** a file dragged from a file manager on Linux (WebKitGTK), macOS and Windows.
