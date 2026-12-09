# Session 4768 — a toast leaves the header once its bottom sheet closes

Issue #7393: on the bridge, `trash-bulk.spec.ts` › *Restore all brings every trashed block back to its page* (phone) failed once in CI. After Restore in the confirm sheet, `openPageMobile` clicked the header's search trigger and the search sheet never opened. The first attempt read the trace as "the confirm's DOM is gone but its effect cleanup has not run", and every repro of that stayed green.

## Cause

The trace says something else. Its incremental snapshots refer back to unchanged nodes, so the confirm's overlay and content were still mounted at the click, in `data-state=closed` and playing their exit. The sonner toaster had `data-y-position=top`, and right after the click the "2 items restored" toast had `data-expanded=true` and swipe variables: the press landed on the toast.

`AppToaster` moves toasts to the top while `useBottomSheetOpen()` holds (#7165), and that counted a bottom sheet for its whole time on screen, its exit included. During the exit the scrim takes no taps and the header is live again, but the top toast lies over it, and `[data-sonner-toaster][data-y-position='top']` takes taps. A user who taps the header search within the exit hits the toast. The test fails only when the toast has slid in far enough before the 200 ms exit ends, which a loaded runner allows.

The CI shard lineup (`--shard 3/3`, 3 workers, the run's own bridge binary and merge commit) was started, then stopped once the trace showed the cause.

## Fix

`useBottomSheetOpen` counts a bottom sheet only while it is open. `Sheet` publishes its open state through a context (tracking an uncontrolled sheet through `onOpenChange`), and `BottomSheetMark` counts only while that is true. The exiting sheet's toast now sits at the bottom, over a sheet that takes no taps.

## Tests

- `phone-bottom-sheets.spec.ts` › *A toast leaves the header once its sheet closes*: motion on and slowed (`--motion-scale: 25`), Restore all, wait for the toast to finish entering while the confirm is still exiting, a bare `touchscreen.tap` on the trigger, the search sheet must open. Playwright's own tap would wait out the toast. Red on `main` (no `search-sheet`), red again with `BottomSheetMark`'s open check removed, green with the fix.
- `sheet.test.tsx` › *follows a sheet its trigger opens and its close button closes*: the uncontrolled path. Red with the `onOpenChange` tracking removed.
- `phone-bottom-sheets.spec.ts` on the mock: 46 passed. Every `@mobile` mock spec: 445 passed. `vitest related sheet.tsx`: 9360 passed. Typecheck and lint clean. `e2e-related` picks the whole Playwright, bridge and WebdriverIO lanes, so CI runs them.
