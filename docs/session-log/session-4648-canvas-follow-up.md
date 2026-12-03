# Session 4648 — canvas follow-up: a blank card's discard, the perf canvas repeats

The review notes left by the canvas PRs merged in this sweep (#7269, #7273, #7274; plan #7214).

**Shipped:**
- **A blank card's discard reverts every undo entry of its edit.** `discard` found one `edit:<id>` entry, but an edit that passes `MAX_COALESCED_UNDO_REFS` leaves a second one. Reverting only one could leave the create in the backend while the local row was dropped. All of them now go in one `revertNewestFirst` call (`undoStack[0]` is the newest; the joined refs are oldest first, as that call expects). A total past `MAX_REVERT_OPS` is refused, and the blank card stays: nothing is lost.
- **perf.spec's canvas scenario times a real open on the bridge.** The bridge keeps its DB across repeats, and `create_page_in_space` answers with the existing page of a title, so each repeat added another thousand cards to one page. A reload also reopened the canvas, so the open measured almost nothing. The page is now seeded once, and each repeat starts from the Journal.
- `import type { TFunction }` in `SelectionToolbar`.

**Dropped:**
- **A double-click on a side dot.** Creating on `click` only below a click count of 2 left no card on a human double-click. The second press focuses the viewport, which blurs the first card's editor, and the blank card is discarded. The old behaviour leaves one card, as the accepted *Add card* double-click does.
- **The `useCardEditor` keys-memo pin.** Existing tests already cover it: removing `editingId` from that list turns 13 edit tests red, among them "the keymap follows the editor to the next card".

**Left for the next follow-up:** perf.spec's page-mode scenario reuses its title across repeats on the bridge the same way.

**Ran:**
- vitest over `src/stores` and `src/components/canvas`;
- on the bridge: `canvas-create`, `canvas-connect`, `canvas-connector-style`, `canvas-quick-create`, `canvas-edit`, `canvas-keyboard`, `canvas-launch`, `canvas-move`, `canvas-resize` and `canvas-style`;
- on the mock: `canvas-render`;
- the perf canvas scenario on the bridge at three repeats (999 edges in each, where it failed on 1998 before);
- typecheck, oxlint and oxfmt.

**Shown red:** the discard. Reverting only the newest entry fails the new test's call-arguments check, and removing only one entry fails its stack check.

**Review** (independent) re-ran the reds and the bridge specs. It found the dot double-click regression, by driving a real double-click on the mock with and without the change.
