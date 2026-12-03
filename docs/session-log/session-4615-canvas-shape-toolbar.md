# Session 4615 — shape and colour toolbar on the canvas

Slice 6 of the canvas plan (#7214), on slices 2b (#7234), 3a (#7238), 5 (#7235) and 7 (#7237).

**The toolbar.** Selecting cards shows a floating toolbar beside the selection.
- **Shape:** rectangle, ellipse or diamond. Rectangle is the default and is never written.
- **Colour:** the accent swatches plus *No colour*. A mixed selection checks no swatch.
- **One step:** a restyle of the whole selection is one write and one undo step. A refused write puts the cards back with a toast, and more than the batch cap is refused up front with its own message.
- **The ⋯ menu:** *Edit text*, *Copy block link* and *Delete*, opened by Shift+F10 or the Menu key; several cards get *Delete* alone. A hint line under it says nested blocks go to the Trash too.
- **Placement:** the toolbar sits outside the viewport element, so its keys never reach the canvas. It is placed by direct style writes on store events, so a pan does not re-render React. It flips below the selection when there is no room, stays inside the viewport, and hides while a drag pans the canvas or moves a card.

**Shapes.** The ellipse is CSS, the diamond an SVG polygon with a non-scaling stroke, and the selection ring keeps its screen width at any zoom. Text sits in the shape's inscribed box (√½ of each axis for the ellipse, ½ for the diamond), and the card grows to fit it.

**Left out:** *Open in outline* moves to slice 12, which wires it through `PageEditor`.

**What review found:**
- **A resized ellipse lost its place.** Its text-fit height was not a whole number, and `parseRect` reads only whole numbers, so the card fell back to the unplaced grid on the next visit. `fitHeight` rounds up, and a property test pins that every resized rect reads back for every shape.
- **The toolbar covered the selected card's top connect dot.** It now stands off by the dots' reach.
- **A mouse pick took focus from the canvas,** so Delete and the arrows stopped acting on the card. The toolbar keeps focus where it was.
- **Contrast claims in comments had no check.** Text on a tinted card and coloured connectors are now cases in `theme-contrast.test.ts`, across every theme and high contrast.
- Also: `aria-describedby` instead of `aria-description`, tooltips on shapes and swatches, the shared floating-toolbar styling, the Menu key, a tautological test deleted, and placement's flip and clamp tested.

The shared `ColorSwatchPicker` gained a variant (the custom-hex control optional, `''` for mixed, optional tooltips); `TagList` is unchanged.

**Ran:**
- typecheck, type-aware oxlint, oxfmt, knip and prek (both stages) on the changed files;
- vitest over the canvas, `src/lib`, `src/components/ui` and the shortcut suites;
- on the bridge, `e2e/canvas-style.spec.ts`, `canvas-resize`, `canvas-connect`, `canvas-move` and `canvas-edit`, and `canvas-style` repeated;
- on the bridge, the tag colour and management specs; on the mock, `canvas-render` and `tag-custom-color`.

**Shown red:**
- the shape and colour codecs, and the inscribed heights;
- the whole-pixel resize, in vitest and on the bridge;
- one undo step for several cards, the rollback and the too-many message;
- the shape write after leaving and returning;
- the toolbar's placement, flip, clamp, dot clearance and hiding;
- the ring's screen width;
- focus after a mouse pick and after the menu closes;
- each menu row, Shift+F10 and the Menu key;
- the contrast cases;
- the swatch picker's variant and tooltips.
