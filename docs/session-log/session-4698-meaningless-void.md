# Session 4698 — the useless `void`s that reddened lint on main

#7328 moved `oxlint-tsgolint` 7.0.2008 → 7.0.2009, which turned on `typescript(no-meaningless-void-operator)` in the type-aware run. Main merged it with its own CI unfinished, and every PR's `lint` job then failed on nine lines that used `void x` to silence an unused binding.

## What shipped

- An unused parameter takes the `_` prefix the `no-unused-vars` config already ignores: `recordException`'s `_exception` and `startSpan`'s `_options` in `tracer.ts`, and the test `BubbleMenu` mock's `role: _role`.
- An unused local goes: `todayStr` in `JournalPage.test.tsx`, `input` (and the comment about typing that the test never did) in `SaveViewDialog.test.tsx`, `gs1` in `block-keyboard-fundamentals.spec.ts`. In `tauri-mock.test.ts` the voided `foreignBlockId` was already read.
- `CanvasView.create.test.tsx` awaits inside a block body instead of `void (await …)`.
- `ViewDispatcher`'s exhaustiveness check is `currentView satisfies never`: `tsc`'s `noUnusedLocals` does not honour the `_` prefix, so the old `_exhaustive` binding needed its `void`.

## Checks

- `npx oxlint --type-aware --report-unused-disable-directives-severity=error`: nine errors before, none after.
- `npm run typecheck`: clean. Removing the `'graph'` case reddens it at the `satisfies never` line (TS1360), so the check still holds.
- `npx vitest run` over the five changed test files, `src/lib/observability` and `src/components/pages`: all pass. `e2e/block-keyboard-fundamentals.spec.ts`: 5 passed.
