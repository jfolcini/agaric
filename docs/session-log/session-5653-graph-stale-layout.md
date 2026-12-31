# Session 5653: the graph drops a layout that answers an older request

The run on `main` after #8252 went red in `e2e/graph-view.spec.ts` (*a fitted graph is fitted again when the window gets narrower*), on code that pull request does not touch. The trace showed one fit after the resize, to the nodes where they stood before it; the nodes then moved to the new canvas's middle and nothing fitted them again, so most of the graph lay outside the view until *Fit to view* was pressed.

- The layout worker answers every `start`, `update` and `resize` with positions of its own. The view fetches its data again as it opens, so an `update` can still be on its way when the window changes size. Its answer spent the fit owed to the new size.
- Each request now has a number, which the worker puts on the positions that answer it, and the view drops those of an older request. After a filter they are of another node order as well.
- Red first: without the check, `useGraphSimulation.test.ts` (*fits the layout of the new size, not one still on its way from before the resize*) places the view at x 125 instead of 275, and both cases in `graph-sim-worker-raf.test.ts` see the old positions drawn.
- The independent review found one assertion that could not fail: the update case watched the drawing of the context it had just replaced. Fixed; with the check narrowed to `done`, both cases now go red on it.
