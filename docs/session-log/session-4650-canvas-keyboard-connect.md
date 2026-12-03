# Session 4650 — Connect to… and Connections, from a card's menu

Slice 11 of the canvas plan (#7214): the keyboard twins of dragging a side dot and of clicking a connector.

**Connect to…** in a single card's `⋯` menu replaces the menu's rows with a search of the page's other cards, in reading order.
- **The filter matches names only.** cmdk's default scoring also matched block ids.
- **Choosing a card** stores a connector through the dot drop's own write. `storeConnector` was pulled out of `useConnectSession`'s `end`: one `set_canvas_properties` call and one undo step, announced once it is saved.
- **An existing A→B** is marked "Connected" in text, not by colour alone. Choosing it selects that connector and writes nothing. B→A is a connector of its own and is not marked.

**Connections** lists the card's drawn connectors, out before in, each in reading order of the card at its other end. A dangling one is left out. Choosing one selects it, so F6 or Alt+F10 reaches its toolbar.

**Focus.**
- After a choice, focus goes back to the viewport, through the menu's own close path.
- Esc at any level closes the menu and keeps the selection.
- `cardsInReadingOrder` now serves Tab and the list alike.

**A trap:** the toolbar's `onPointerDown` cancels a mouse press so it does not take focus from the canvas. React bubbles the menu's portalled events up to it, so a click in the search could not place the caret. A press outside the toolbar's own DOM now keeps its default.

**Left for slice 13:** the phone's sheet form of the menu.

**Ran:**
- vitest over `src/components/canvas` and `src/lib/i18n`;
- on the bridge: `canvas-keyboard` (with the keyboard-only *Connect to…* test, which passes axe), `canvas-connect`, `canvas-quick-create`, `canvas-style` and `canvas-connector-style`;
- typecheck and prek.

**Shown red:**
- the "Connected" marker forced off;
- on the bridge, source and target swapped in `connectTo`;
- the pointer guard removed;
- Connections' reading-order tie-break dropped, and out-first sorting with no reading order.

**Review** (independent) found:
- the caret trap;
- a helper that repeated the close path;
- the Connections test, which could not tell reading order from out-before-in;
- the translator comment, which named none of the new strings.

All four are fixed here.
