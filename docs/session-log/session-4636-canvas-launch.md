# Session 4636 — turn a page into a canvas, and switch views

Slice 4 (launch) of the canvas plan (#7214). Until now only a seeded page could carry the canvas marker; this slice gives every page a way in and out.

**Turning on and off.** *Page actions* gets a checkable *Canvas* row, offered on any page but a journal day or a tag, and hidden until the page's type is known. Checking it is one `set_canvas_properties` call: the marker and a grid rect for every unplaced top-level block, as one undo step. One call holds 1000 writes, so it places at most 999 blocks; the rest stay unplaced and are drawn in the unplaced grid. Unchecking writes only `{canvas: null}`, so the rects stay and checking it again brings the layout back. Both directions are announced.

**Switching views.** A canvas page opens as a canvas on every device. The header's *Canvas | Blocks | Page* switch shows its outline for the visit without changing the page. `Ctrl+E` and the palette command go between the canvas and the visit's outline mode: the device's Blocks or Page preference, or whichever the visit last picked, which resets once the page stops being a canvas. On a phone the *Page actions* menu has the same rows.

**The trap.** A switch from an open card started the page load while the card's save was still in flight. `load()` stores what it read and only schedules a re-read for after the save, so page mode could open on the text from before the save. The stored text was right; the last words vanished from view. The card editor's flush now waits for `whenEditsSettle` on the card. The race already existed on main, for Blocks-preference users pressing `Ctrl+E`. The slice moved it onto Page-preference users, where an existing bridge test caught it.

**Docs.** `docs/architecture/canvas.md` describes the canvas as built. Also updated: `docs/features/editor.md § Canvas`, the `Ctrl+E` row in `keyboard.md`, and a FEATURE-MAP row.

**What review found:**
- the stale text above;
- `Ctrl+E` going to Page was pinned for no test (the mutant to Blocks survived);
- the toggle said nothing to a screen reader;
- the 999 cap was untested;
- `canvas.md` claimed a page that is no canvas fetches none of the engine, but `PageEditor` now bundles `sceneFrom` and `readProperties`.

**Ran:**
- typecheck, type-aware oxlint, oxfmt, knip and prek at both stages;
- vitest over the canvas, pages, hooks, page-mode, i18n and keyboard-config suites;
- on the bridge: `canvas-launch` three times, `canvas-edit` twice, `canvas-create`, and every `page-mode*` spec and `journal-page-mode`;
- on the mock: the page-mode specs.

**Shown red:**
- turning on without rects, on the bridge;
- the undo entry;
- the reset of the visit's choice;
- the journal-day guard;
- `Ctrl+E` to Page;
- the cap;
- the announcements;
- the save wait, on the bridge.
