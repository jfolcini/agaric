# Session 4622 — create cards on the canvas

Slice 3b of the canvas plan (#7214), on slices 3a (#7238) and 6 (#7241).

**Creating.** A card can be added three ways:
- a double-click on empty canvas, centred on the pointer;
- the *Add card* button above the zoom controls, or the one in the empty state;
- `N` while the canvas has focus and no editor is open (catalog row `canvasNewCard`).

*Add card* and `N` centre the card in the view and stack on an occupied centre; finding a free spot is slice 8's. The new card opens in edit mode. Both buttons are hidden on touch, where the board is view-only until slice 13, and the touch empty state keeps pointing at the Blocks view.

**The create path:** hold page loads and the canvas store, `createBlocksBatch` with a client ULID and the card's rect, draw it, `appendBlock`, release, then edit. A refused create toasts and leaves no card.

**Typed markers.** `- `, `1. ` and `[ ] ` typed at the start of a card's text stay as text: the roving editor takes `listInputRules: false` for cards, and the outline still converts them.

**Undo.** The create's refs are one entry keyed to the card, and every save of its text joins it, so one Ctrl+Z takes back the text and the card. A card left blank when editing ends reverts that entry by refs through the undo store's `discard`, with no toast and nothing to redo. It first waits for the card's saves to answer, through the page block store's `whenEditsSettle`.

**What review found:**
- **Ctrl+Z brought back an abandoned card.** The plan's abandon was an ordinary delete with no undo entry. On a page whose undo stack was empty, Ctrl+Z fell back to positional undo, which reverted that delete: the blank card came back and the earlier action stayed. The abandon now reverts the card's own entry, whose reverse ops positional undo never picks.
- **Erasing a card's text left a dead Ctrl+Z,** which reverted a card already gone.
- **A create answered after the view closed** left a stray blank card and focus on a block not shown.
- **The empty state told touch users to double-click.**
- **Two quick creates left a stale undo entry,** so a later Ctrl+Z failed.
- **A first fix's machinery was more than needed:** a late-save marker in the undo store and a one-microtask deferral, which relied on the backend running writes in send order. Waiting for the card's saves replaced both.

Positional undo still does not skip ops already reverted, so a later visit's first Ctrl+Z can pick a discarded create and change nothing visible. That is so on every page, not only the canvas.

**Ran:**
- typecheck, type-aware oxlint, oxfmt, knip and prek (both stages) on the changed files;
- vitest over the canvas, stores, editor, hooks and shortcut suites;
- on the bridge, `e2e/canvas-create.spec.ts` three times, `canvas-edit`, `canvas-move`, the page-undo specs and the outline's typing and save specs;
- on the mock, `canvas-render`.

**Shown red:**
- each way to create, and a double-click on a card still editing it;
- the blank abandon, on an empty stack and after leaving and returning;
- erased text, a card switch with unsaved erased text, and two quick creates;
- the create answered after the view closed;
- the refused create's release;
- the touch hint;
- the typed markers, and the outline still converting them;
- `whenEditsSettle`, including a resend after `pool_busy`;
- the create write's rect on the bridge.
