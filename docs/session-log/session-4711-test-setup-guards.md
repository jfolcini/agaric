# Session 4711 — test setup guards DOM prototype leaks and configures every axe import

Issue #7341 Tier 3 asked for two rules in the test AGENTS.md files to become code: a DOM prototype stub must not leak into later test files, and every `axe` import must have the `aria-hidden-focus` rule off.

## What shipped

- `src/__tests__/helpers/prototype-residue.ts` snapshots the own property descriptors of `Node`, `Element`, `HTMLElement` and `Range.prototype`. `src/test-setup.ts` takes the snapshot after its polyfills and, in an `afterAll`, restores anything changed and fails the file, naming each property. `afterAll` rather than `afterEach`, because `onTestFinished` restores run after `afterEach`.
- user-event's `setup()` swaps in its own `focus` and `blur` on `HTMLElement.prototype` (marked by a `patched focus/blur methods` symbol) and never undoes it. The guard restores those too, and the next `setup()` patches again, but leaves them out of the report: on the first full run they were the whole finding in 335 of 338 failing files.
- The full suite found three real leaks, each fixed in the test: `QuickAccessBar.test.tsx` restored `scrollWidth` only when `HTMLElement.prototype` had its own descriptor, which it does not, so the stub stayed; `TabBar.test.tsx` and `DiffDisplay.memo.test.tsx` spied without restoring, now `onTestFinished(() => spy.mockRestore())`.
- `src/test-setup.ts` mocks `vitest-axe` so its `axe` is `configureAxe({ rules: { 'aria-hidden-focus': { enabled: false } } })`. A test's own `rules` still merge over it. The helper `src/__tests__/helpers/axe.ts` is deleted and its importers import `vitest-axe` (the reviewer bot's note; no open PR added an import of it).
- Both rules are deleted from the AGENTS.md files, per the maintainer's ruling that an enforced rule leaves no pointer: the guard's failure message names the property and the fix.

## Checks

- `src/__tests__/axe-config.test.tsx` failed on a focus-guard sentinel with `aria-hidden-focus` before the mock, and again with the mock's `axe` line removed.
- `src/__tests__/prototype-residue.test.ts` went red with the diff disabled (`expected []`) and with the restore disabled (the deleted property stayed missing).
- A scratch test assigning `Element.prototype.scrollIntoView` failed with `This file left a DOM prototype property changed after its last test: Element.prototype.scrollIntoView.`
- The whole vitest suite ran twice: once to find the leaks, once after the fixes (1195 files pass). `npm run typecheck` and oxlint are clean.
