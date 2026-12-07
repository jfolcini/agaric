# Session 4689 — the restyle and toggle cap tests drew 5,001 cards too

Session 4688 (#7317) sped up the canvas move-cap test and listed two more tests built the same way, close to the 20 s timeout. This session gives both the same fix.

## What was slow

Both seed `MAX_BATCH_BLOCK_IDS + 1` blocks, which is 5,001. In a full `npx vitest run`:
- `PageEditor.canvas-launch.test.tsx`'s "past one call's cap, places what one call holds and leaves the rest unplaced" took 18.0 s.
- `CanvasView.style.test.tsx`'s "refuses to restyle more cards than one write carries" took 17.4 s.

## What shipped

- **Each test lowers the cap to 3, for itself only,** as the move test does. Each file mocks `@/lib/ipc-helpers` so that `MAX_BATCH_BLOCK_IDS` is read through a getter. The getter returns a `vi.hoisted` value, or the real cap when that value is null, and `afterEach` resets it. Every other test in the two files keeps the real cap.
- **The test bodies are unchanged.** The restyle test seeds 4 cards and expects the message with `max: 3`. The toggle test seeds 4 blocks and expects 2 rects beside the marker.

## Checks

- **Speed, alone:** the restyle test runs in 35 ms and the toggle test in 112 ms. Their files pass whole (19 and 10 tests).
- **Speed, under load:** a full `npx vitest run` passed (1,193 files, 28,611 tests). There the restyle test took 108 ms, the toggle test 453 ms and session 4688's move test 165 ms.
- **Falsification:** each test went red at the assertion predicted.
  - **`commit.ts` letting one card past the cap (`> cap + 1`):** the restyle test failed on its toast (`expected "vi.fn()" to be called 1 times, but got 0 times`).
  - **`useCanvasToggle.ts`'s slice without the marker's slot (`slice(0, cap)`):** the toggle test failed on the rect count (`to have a length of 2 but got 3`).
- `scripts/test-related-ts.sh --range origin/main...HEAD` passed. `npm run typecheck`, oxlint and oxfmt are clean.

## Left as it is

`CanvasView.test.tsx`'s "useCanvasData reads the properties of more cards than one call may name" also seeds 5,001 cards. It took 4.0 s in one full run and 9.3 s in another, so it is not near the timeout yet. The same lowered cap would apply to it.
