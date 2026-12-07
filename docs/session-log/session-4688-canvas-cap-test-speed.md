# Session 4688 — the canvas move-cap test drew 5,001 cards

While pushing #7316, the pre-push verify's parallel vitest phase timed out twice in a row on `CanvasView.gestures.test.tsx`'s "refuses the move when it starts, with a message, and moves exactly the cap". It took about 5 s alone and over 20 s under load. That push changed no canvas code.

## What was slow

- The test seeded `MAX_BATCH_BLOCK_IDS + 1` cards, which is 5,001.
- Laps around each step showed no hotspot. Every step costs time per card: 0.9 s to seed, 1.7 s to draw, 0.5 s to select all, 0.3 s each for the drag and the Ctrl-click, and 0.9 s for the move of 5,000 cards. A loaded machine multiplies each of them.
- The full count proved nothing a small one does not. The mock's `set_canvas_properties` enforces no cap, and `commit.test.ts` already checks `beginGesture` against the real constant.

## What shipped

- **The test lowers the cap to 3, for itself only.** `vi.mock('@/lib/ipc-helpers')` serves `MAX_BATCH_BLOCK_IDS` through a getter that returns a `vi.hoisted` value, or the real one when that is null. `afterEach` resets it.
- **The rest of the file keeps the real cap.** That matters because `resolve.ts` subtracts from it, so a file-wide 3 would have changed the other 33 tests.
- **The test body is unchanged.** It reads the cap through the same getter, so it seeds 4 cards, expects the message with `max: 3` and expects 3 refs in the undo step.

## Checks

- **Speed:** the test went from 5,042 ms to 48 ms alone. The whole file passed (34 tests).
- **Falsification:** two mutations of the check in `commit.ts`, each in its own command. Refusing at the cap (`>=`) failed where the cap-sized move should have stored its rect (`expected null to be '[10,0,240,120]'`). Letting one card past (`> cap + 1`) failed on the first refusal (`expected [ 510, 500 ] to deeply equal [ +0, +0 ]`).
- **Full suite:** `npx vitest run` passed (1,193 files, 28,611 tests). The test took 135 ms there. `scripts/test-related-ts.sh --range origin/main...HEAD` passed. `npm run typecheck`, oxlint and oxfmt are clean.

## Still slow

The same run's JSON report showed two more tests that seed `MAX_BATCH_BLOCK_IDS + 1` cards, both close to the 20 s timeout under load:
- `PageEditor.canvas-launch.test.tsx`'s "past one call's cap, places what one call holds and leaves the rest unplaced" took 18.0 s.
- `CanvasView.style.test.tsx`'s "refuses to restyle more cards than one write carries" took 17.4 s.

This change leaves both as they are. The same lowered cap would apply to them.
