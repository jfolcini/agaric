# Session 5712 — a new page in page mode gets its cursor

`e2e/chrome-toast-actions.spec.ts` failed in CI (run 53268955494): a page made with Ctrl+N in page mode showed its editor without the focus, and the next words were lost. No issue.

Opening a page, the app gives `#main-content` the focus a frame later. An editor that mounts before that frame asks for its own in `focusSoon`, whose frame comes second, and took the focused view for the user having gone elsewhere. A box around the editor is now not elsewhere; a field and an open menu keep their focus as before. `CanvasView` already judges a focus around its viewport the same way.

To force the order in a browser: after typing the title, replace `requestAnimationFrame` with one that only keeps the callbacks, call them in order once `#main-content .ProseMirror` exists, then press Enter. Page mode failed that way without the fix and passed with it.

## Tests

`src/editor/__tests__/focus-soon.test.ts`: `takes the focus from the view around it` was red on the old code; the field test goes red when the guard line is removed (`just falsify`). No new browser test: the spec above covers the journey.
