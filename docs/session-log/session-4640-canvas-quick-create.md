# Session 4640 — quick-create connected cards

Slice 8 of the canvas plan (#7214). A card connected from another is now added in one move.

**Three ways in.** A click on a card's side dot, or `Alt` and an arrow key with one card selected, adds a card on that side, joined from the source. Dragging a dot onto empty canvas adds one centred on the drop. The new card takes its source's shape, colour and stored size, and opens for typing. A hovered dot's tooltip says what a click and a drag do. *Add card* and `N` now place their card at the first free spot from the middle of the view, instead of stacking on an occupied centre.

**Placement.** `besideSpot` puts the first try one gap (`CARD_GAP`) past the source's side, centred on it so the connector runs straight. `freeSpot` then walks `spotsFrom`: along that row nearest first, then a row further out. The gap is measured from the source's drawn box, which a long text makes taller than its stored rect.

**One undo step.** A connected card is two writes, the card and then the connector on its source. `commitGesture` is split so `sendGesture` writes without recording, and both writes' refs go into the card's one `edit:<id>` entry. The blank-card rule therefore takes the card and its connector back together.

**What review found:**
- an import cycle between `useConnectSession` and `useNewCard`, a type-only edge that the manual-stage `import-cycles` hook counts and CI's lint runs;
- Alt+Arrow's "no gesture under way" guard was untested;
- the plan says a card made from another copies its shape, colour and size, and the first build did not;
- the dots did not say what a click does;
- the gap measured from the drawn box was pinned by no test, since a mutant measuring from the stored rect survived.

**Edited tests:** a drop on empty canvas and a click on a dot used to write nothing, and now add a card. So `canvas-connect`'s "a drop on empty canvas writes nothing" now drops on the source, and two connector vitest cases follow suit. *Add card* and `N` assert the first free spot, `[200,200]`, where they asserted the occupied centre.

**Ran:**
- typecheck, type-aware oxlint, oxfmt, knip, and prek at both stages;
- vitest over the canvas, keyboard-config, i18n and undo suites;
- on the bridge: `canvas-quick-create` three times, then `canvas-create`, `canvas-connect`, `canvas-connector-style` and `canvas-style`.

**Shown red:**
- each way in, in vitest and on the bridge;
- the free-spot search;
- a cancelled drag and a drop on the source writing nothing;
- the connector's refs joining the card's entry, including the blank-card discard on the bridge;
- the view gone mid-create;
- the guards: a key repeat, one selected card, and no gesture under way;
- copying shape, colour and stored size;
- the drawn-box gap, on the bridge;
- the dot tooltip, which shows for the eye only and never on touch;
- the import cycle.
