# Session 4611 — draw connectors on the canvas

Slice 7 of the canvas plan (#7214), on slice 5 (#7235). A card shows four dots just outside its sides, on hover and when selected. A drag from a dot onto another card writes `canvas_edge_<target>` = `{}` on the source through 2b's `commit.ts`, so it is one undo step: a refused write takes the connector away, and Esc puts everything back. Connectors are cubic Béziers between the facing side midpoints of the cards' drawn boxes, with a filled arrowhead path instead of a `<marker>`, and they follow their cards live. Storage holds at most one connector per direction. A drop onto a target the source already runs to writes nothing, even when that connector is styled. A connector is drawn only while both ends are cards of the page, so deleting a card writes nothing to any other card, and undo brings both directions back. The edge codec reads every member tolerantly and keeps unknown ones on write.

Review found that zoomed far out, a long card shrank to its title while its connectors still attached to its measured height, so their arrows ended in empty canvas. A far card now keeps the height its text last measured. Review also found three behaviours that no test pinned. A move must not rewrite a card's connectors, live or dangling: under sync, that would lose a restyle made on the other device. An undone connect must stop being drawn. A tall card's connector must start at its drawn bottom. Each now has a test, on the bridge as well. `EdgesLayer` now redraws only the connectors whose end records changed, and the perf scenario seeds a connector per card.

Ran:
- typecheck, type-aware oxlint, oxfmt, knip and prek (both stages) on the changed files;
- vitest over the canvas, `src/lib` and mock suites (6,804 passed);
- on the bridge, `e2e/canvas-connect.spec.ts`, `canvas-move` and `canvas-resize` (28 passed), and `canvas-connect` 3 times (33);
- on the mock, `e2e/canvas-render.spec.ts` (10).

Each of these was shown red: the dangling filter, the one-per-direction rule, the Esc cancel, the rollback, the facing side, the arrowhead at the target, the live follow, the dot and handle spacing, the far box, the never-rewritten rule, the undo on screen, and the measured attachment. On the bridge, not sending the write reddens the read after navigating back.
