# Session 4803 — Zoom into a block is a Back / Forward step

Set out to close #7455, a gap found in the comparison review: zoom was `useState` in `useBlockZoom`, so Back left the page instead of zooming out and a reopened tab lost the zoom.

- No new store: the zoom is an optional `zoomedBlockId` on the tab's page entry (`tabs.ts`, persisted) and on the page `NavLocation`, so recording a zoom pushes a history entry and replay restores it. `useBlockZoom` takes an optional held zoom; `PageEditor` passes the tab's.
- Phone: for a held page tree the back-chain zoom handler steps aside while history can go Back, so the gesture and the header Back walk the same entries; with nothing behind it, it zooms out and replaces the entry.
- Left as is, documented: journal day trees keep their own zoom (a journal entry is a period of up to seven trees); page mode keeps the tab's zoom and shows it on switching back to blocks, so Back across a mode switch can be one step with no visible change.
- Sibling: `renamePage` rebuilt entries as `{ pageId, title }`, which would have dropped the zoom.

Reds: `npx vitest run src/stores/__tests__/tabs.test.ts src/stores/__tests__/navigation-history.test.ts src/components/block-tree/__tests__/use-block-zoom.test.ts` against a no-op `setZoom`; the new `e2e/zoom-history.spec.ts` red under `just falsify` of the replay's `setZoom` call.

Ran: `just check-fe` (vitest 11416 passed); Playwright zoom, history, breadcrumb, shortcuts, touch and phone-header specs (93 passed).

Review findings, all fixed:
- A held zoom on a block the page no longer has (deleted, then Forward, a reopened tab or a restart) left no way out and pointed the references at the deleted block: `PageEditor` treats it as no zoom, one value for the tree and the references, without clearing the entry. Red: the new `PageEditor.test.tsx` case before the fix.
- The `if (!zoomHeld)` guard and `recordNextAsReplace()` had no test: `e2e/zoom-history.spec.ts` now switches between tabs on two pages, and a `use-block-zoom` case drives the no-history back press through the tabs store and history; each red under `just falsify`.
- Stale `onZoomChange` comments (the page no longer retargets through it) and the architecture doc's "zoom is ephemeral" corrected.
