# Session 5441 — A print reaches an editor still opening

`Page: Print… waits for an embed further down` (#8061) went red once in CI, on a branch that touches nothing of printing. The trace showed the cause: *Print…* asks everything on the page to fill in with one event, `PRINT_FILL`, and page mode's editor, a chunk of its own, opened after it. Its controls gate then waited for a scroll that a print never makes, so embeds, query results, checkboxes and chips further down were missing on paper.

`ControlsGate.watch` now asks `isPrintFilling()`, as `useEnteredViewport` already did. `useViewportObserver`, block mode's rows, had the same gap and starts out printing when it mounts during the wait.

The new e2e test holds the editor's chunk back until the print waits. It and the two unit tests were red on `main`: no "Weekly standup notes" on paper, no task marker, a row still off-screen.
