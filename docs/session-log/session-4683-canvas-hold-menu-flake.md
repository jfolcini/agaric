# Session 4683 — a tablet hold's card menu closed as it opened

The maintainer asked for flaky tests to be found and fixed. `canvas-touch.spec.ts`'s "a hold on a card opens its menu" had failed under load before. Under a saturated CPU it failed 8 times in 15.

## What was wrong

The flake was a real bug.
- A throwaway spec logged the page's events around the hold. In every run, failing or passing, the menu opened on the release and closed about 40 ms later.
- Chromium had taken the release for a tap and sent `mousedown`, `mouseup` and `click` after it. The `mousedown` moved the focus to the canvas viewport, which dismissed the menu.
- The spec passed only when its `toBeVisible` caught the menu inside that window.
- On a device, the same happens whenever the browser does not count the hold as its own long press.

The outline met this before: `use-block-touch-long-press.ts` prevents the `touchend` of a release that opens its menu. The canvas's hold lacked that.

## What shipped

- **The release that opens the card menu prevents its `touchend`,** so no mouse events and no click follow it. `useCanvasGestures` marks that release in `onPointerUp`, which Chromium sends before `touchend`. A tap's `touchend` is left alone, so a link in a card is still followed by a tap.
- **The spec now uses the menu.** It taps *Edit text* and expects the editor. Before the fix that failed 6 times in 6 with no load at all, so it can no longer pass by catching the window.

## Checks

- **Vitest:** `CanvasView.touch.test.tsx`'s hold test expects the release's `touchend` prevented, and its tap test expects a tap's not. Each went red without its half of the fix: no `preventDefault`, then `preventDefault` on every `touchend`. `src/components/canvas` passed (403 tests). `npm run typecheck` and oxlint are clean.
- **Mock e2e:** `canvas-touch.spec.ts` ran 10 times over with six CPU hogs on four cores: 80 of 80 passed.
- **Not run here:** WebKitGTK, which may not send touch events at all; the change only stops mouse events that follow one.
