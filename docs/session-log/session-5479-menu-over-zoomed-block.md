# Session 5479 — A menu opened over a block just zoomed into stays open

`e2e/page-icon.spec.ts` lost its ⋮ menu on `main` (run 52657732139). A person can lose it too: a
block without children gets an empty line when you zoom into it, or come back to the page still
zoomed, and that line took the focus when it arrived, which closes an open menu.

- `use-block-zoom-empty-seed.ts` leaves the focus alone when the last press since the zoom was on a
  button or in the title, as `use-block-auto-create-first-block.ts` already did for an empty page.
  Both use `watch-press-elsewhere.ts`.
- `e2e/zoom-history.spec.ts` holds the new line's answer until the menu is open. It is red on the
  commits before and after #8086, so the fault is older than that merge.
- With every processor busy, the spec from the red run failed 5 times in 16 on `main` and passes
  16 of 16 with the fix.
- `main` was also red on lint: #8084 and #8085 together took `PageSourceEditor` one over the
  complexity limit. The place of the save error now reads `actionsHere`, which is the same condition.
