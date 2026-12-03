# Session 4612 — edit the text of a card on the canvas

Slice 3a of the canvas plan (#7214), on slices 2b (#7234), 5 (#7235) and 7 (#7237).

**The editor.** One roving editor moves between a canvas's cards, as page mode replaces a page's `BlockTree` with one editor. `AGENTS.md` invariant 4 now says so, in the sentence the maintainer approved.
- **Opening it:** Enter or F2 on a single selected card, or a double-click. A double-click puts the caret where it lands.
- **The keymap:** it stays attached, with Enter as a hard break and Esc committing and selecting the card. Every other block callback is inert, so Tab, Backspace at the start and the rest never touch the tree.
- **Pickers:** `[[`, `#` and `((` work and are placed beside the caret under the zoom.
- **Paste:** a multi-line paste stays in the card as lines.
- **The toolbar:** its block-only buttons are hidden while a card is edited, since a card shows no task marker, priority, date or property.
- **Leaving:** switching views goes through page mode's `afterFlush`, so the open card commits first.

**What review found:**
- **A card split on blur.** The keymap's Enter rule steps aside in lists, code blocks and tables. Leaving a list and clicking away therefore split the card through `shouldSplitOnBlur`, so the text after the list became a new card. `EditableBlock` takes `oneBlock`, which saves through the store's `edit`, so a card holds several top-level nodes as one block.
- **An intermittent caret failure at 150 % zoom.** It was ProseMirror's 20 ms focus timer writing the end-of-text selection back over the spec's click, a trap `e2e/AGENTS.md` already documents. The spec now waits it out.
- **The edited card:**
  - it sat above the resize handles;
  - a press on its padding ended the edit.
- **Untested guards:** Enter on a focused link, a double-click in the open editor, the far tier while editing, and `reveal`'s drawn box and tall-card arm. Each is now pinned or deleted.

The `afterFlush` stays: page mode's shortcut on a page too long for page mode reaches neither the save nor the blur without it, and a bridge test pins that.

**Ran:**
- typecheck, type-aware oxlint, oxfmt, knip and prek (both stages) on the changed files;
- vitest over the canvas, toolbar, editor, stores and pages suites (8,893 passed);
- on the bridge, `e2e/canvas-edit.spec.ts`, `canvas-connect`, `canvas-move` and `canvas-resize` after merging slice 7 (43 passed), and `canvas-edit` three times (45);
- on the mock, `e2e/canvas-render.spec.ts` (10).

**Shown red:**
- the inert keymap;
- the paste routing and its guard;
- the toolbar opt-out at each layer;
- the gesture exemption;
- the touch guard;
- the one-block save;
- the padding press;
- the handles' stacking;
- the double-click caret;
- `afterFlush` on the too-long page;
- each pinned guard.
