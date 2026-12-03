# Session 4631 — select and style connectors on the canvas

Slice 9 of the canvas plan (#7214), on slices 6 (#7241), 7 (#7237) and 3b (#7246).

**Selecting.** A click on empty canvas within 6 screen pixels of a connector selects it; the test is geometric, run once per click against each drawn curve and its arrowheads, at 6 px ÷ zoom. A card under the pointer wins over a connector, and at a crossing the one painted later wins. Cards and a connector are never selected together: a modified click, Ctrl+A or a marquee selects one kind alone. Esc lets the connector go, and so does its source or target card leaving the board. A drop onto a card the source already runs to now selects that connector instead of writing nothing.

**Styling.** The selected connector gets a toolbar with line (solid, dashed, dotted), ends (none, end, both) and colour, plus *Delete*. Each pick is one `set_canvas_properties` write and one undo step through `commit.ts`, and `formatEdge` keeps the members of the stored value it does not change. A refused write puts the look back with a toast. The toolbar sits above the connector's two cards, placed by the same code as the card toolbar, and Shift+F10 or the Menu key opens no native menu while a connector is selected.

**Deleting.** Delete, or the toolbar's *Delete*, removes the connector's key from its source card, as one undo step. `writesSince` now deletes connector keys that are gone from a card's connectors.

**Creating.** A double-click on a connector creates no card; its first click selected it.

**What review found:**
- **The toolbar covered both cards' titles.** It stood above the connector's middle, so for two cards side by side it hid their title lines, and a click on a title restyled the connector instead of selecting the card. It now stands above the two cards.
- Shift+F10 over a selected connector could open the webview's own menu.
- The two toolbars' shared parts lived in the connector's file; they now live in `SelectionToolbar.tsx`.
- No component test showed the toolbar going when its connector stops being drawn.

Connector selection and deletion are not announced yet: the SVG is hidden from assistive technology and focus stays on the viewport. Slice 4's announcements cover it.

**Ran:**
- typecheck, type-aware oxlint, oxfmt, knip and prek (both stages) on the changed files;
- vitest over the canvas, ui and keyboard shortcut suites;
- on the bridge, `canvas-connector-style` three times, and the other canvas specs;
- on the mock, `canvas-render`.

**Shown red:**
- the reach divided by the zoom, and a dot press staying a dot press;
- `formatEdge` keeping unknown members, in vitest and on the bridge;
- the style write on the bridge;
- the deleted connector key in `writesSince`;
- the toolbar's placement over the cards, in vitest and on the bridge by clicking a title;
- Shift+F10 and the Menu key;
- the toolbar going with its connector;
- the double-click on a connector.
