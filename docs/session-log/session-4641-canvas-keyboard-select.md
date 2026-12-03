# Session 4641 — keyboard selection and announcements on a canvas

The keyboard half of slice 4 of the canvas plan (#7214); the launch half merged earlier. A canvas can now be walked, selected and styled without a pointer, and a screen reader hears what changes.

**Selection.**
- The viewport keeps the focus and points `aria-activedescendant` at the single selected card.
- Cards are `treeitem`s, named by their first line ("Empty card" when blank), in an `aria-multiselectable` tree. `option` would make their links, fields and editor presentational. A roving `tabIndex` would blur the viewport and end its nudge, resize and pan sessions.
- `Tab` and `Shift+Tab` select the next or previous card in reading order (`readingOrder`): rows by vertical centre, then left to right, with ties broken by id. Past either end the key is left to the browser, so the canvas is no trap.
- `Tab` acts only with the focus on the viewport, so a link chip inside a card tabs as usual.

**The toolbar.** On main, `Tab` from the canvas reached the floating toolbar. Once `Tab` walked cards, the toolbar was out of reach, so a keyboard user could restyle only the last card. `Alt+F10`, the usual key for a floating toolbar, now focuses its first control. GNOME keeps `Alt+F10` for maximizing the window, so `F6` does the same. A toolbar hidden mid-drag takes no focus and leaves the key alone.

**Announcements.** `useCanvasAnnouncer` speaks through `announce()`:
- a change of the selection, of cards or of a connector;
- a move, resize or delete once its write is saved, never per frame and never for a refused write.

To support that last rule, `commitGesture` resolves whether it saved.

**Docs.** `docs/features/keyboard.md` gains a Canvas section with every canvas key; until now only `Ctrl+E` was listed. Also updated: `docs/features/editor.md § Canvas` and `docs/architecture/canvas.md`.

**What review found:**
- the unreachable toolbar, above;
- `Shift+Tab` from a link chip walked the selection while the focus stayed on the chip;
- each card's description span was read twice in browse mode;
- GNOME's `Alt+F10`;
- the toolbar key swallowed even when no toolbar took the focus.

**Ran:**
- typecheck, lint, oxfmt, and prek at both stages;
- vitest over the canvas, keyboard-config, i18n and shortcut-panel suites;
- on the bridge: `canvas-keyboard` three times, then `canvas-move`, `canvas-style`, `canvas-connector-style`, `canvas-edit`, `canvas-create`, `canvas-connect` and `canvas-resize`;
- on the mock: `canvas-render`.

After rebasing onto slices 4 and 8, the vitest suites and the bridge's `canvas-keyboard` and `canvas-quick-create` ran again.

**Shown red:**
- the row rule and the tie-break;
- `Tab` at either end;
- `isTabKey` for WebKitGTK's `Unidentified` key;
- `reveal`;
- `aria-selected` and `aria-activedescendant`;
- the empty-card name;
- each announcement, and silence for an unchanged selection and a refused move;
- the catalog's documentation-only rows;
- `Alt+F10` and `F6` reaching the toolbar, on the bridge;
- the viewport-only `Tab` gate.
