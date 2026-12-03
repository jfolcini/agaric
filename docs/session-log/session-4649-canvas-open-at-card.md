# Session 4649 — open a canvas at a card, and a card in the Blocks view

Slice 12 of the canvas plan (#7214).

**A navigation to a card lands on it.** A search result, a link or a backlink reaches a canvas through `selectedBlockId`, as it reaches the outline. Until now the canvas ignored it and left it for the outline.
- **Where it is spent:** a layout effect in `CanvasSurface`, after the opening fit and before paint. It selects the card through the announcer, centres the camera on it (`centre`: the current zoom, or 100 % when cards are drawn titles-only, with no animation) and focuses the viewport. Then it clears the target.
- **Touch:** a finger can neither select nor clear a selection yet, so the card is only centred.
- **Edge cases:**
  - a card not read yet lands when it arrives;
  - a nested or foreign target is left for the outline;
  - a selection the user makes first ends the wait.
- The camera is still not stored. `reveal`'s far branch now uses `centre`.

**Open in Blocks view** in a single card's overflow menu switches this visit to Blocks, and the outline's own reveal opens that block's editor. It is one render, because the menu shows only while no card is being edited, so `leave` has nothing to flush. The plan named it *Open in outline*. In English, "Outline" is the headings sheet ("Open outline"), so the row is named after the view the switch calls Blocks, as the other locales already were.

**A trap:** the page's blocks and its canvas marker load independently. If the blocks win, the outline's reveal spent a card's target before the canvas mounted. That reveal now waits for the marker too, as the first-block auto-create already did.

**Ran:**
- vitest over `src/components/canvas`, `src/components/pages` and `src/lib/i18n`;
- on the bridge: `canvas-open-at-card` (new), `canvas-keyboard`, `canvas-create` and the other canvas specs, plus `search-results` and `search-nested-result`;
- on the mock: `canvas-render`;
- typecheck, type-aware oxlint, oxfmt and prek.

**Shown red:**
- the target never spent, the user's selection not ending the wait, the effect not re-run as cards arrive, a foreign target spent, no focus, `centre` at a fixed zoom, the menu row hidden or passing the wrong id, and the marker guard;
- on touch, the select and the focus each re-enabled;
- on the bridge: landing broken, centring broken, and the outline's `setSelectedBlockId` removed.

**Review** (independent) found the touch selection that no finger could clear, and the English label's clash with "Open outline". Both are fixed here.
