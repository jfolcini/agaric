# Session 5262 — The components' mutants before 1.1.0

Every surviving mutant on the lines changed in `89da68ae5..e5ed21fc4` under `src/components`, but for `editor`, `block-tree`, `canvas`, `DayPageEditor`, `DaySection` and the files enrolled in `stryker.modules.mjs`. Method: a scratch Stryker config with one range per changed hunk, run over the tests that reach the file, then a second run of the files that had survivors, over the new tests.

## What it found

- **No bug a user sees.**
- **A flaky test**, `a literal language "auto" does not poison the auto-detect cache entry`: a language with no grammar is auto-highlighted since #6351, so it passed only when it looked before the deferred highlight. The state it guarded cannot happen, so the test and the cache-key prefix behind it are gone.
- **Dead code**, deleted where a mutant showed that nothing reads it: the PR lists it.

## Traps

- A handler that throws reports to `window`, and the test passes. `uncaughtErrors()` collects them, so a test of an optional callback can fail.
- The test DOM runs no CSS animation, so Radix unmounts an overlay at once. `playExitAnimations()` keeps it up while it closes, to see what it shows then.
- React keeps its own mark of a prevented event. Whether the native event was prevented shows only to a native listener, as page mode's editor has around a React node view.
- The two datetime mutants of `ConvertUnfitValues` survive under Stryker alone: its test skips in a worker that ignores `TZ`.
- A layout by width is class names to a unit test. The week's full pane, the search hint's line and the fade of the bar's page name are killed in Playwright (`view-shell.spec.ts`, `search-view-layout.spec.ts`, `page-title-scrolls.spec.ts`).

- "Only React's key" and "`t` never changes" are no reasons to accept a mutant. The review killed both: `Breadcrumb` finds a folder behind its `…` by the crumb's id, and the app's language can change while a view is open.

## Suites

`just check-fe`, the related Playwright specs, and every new test seen red on its mutant, by the second Stryker run or `just falsify`.
