# Session 4785 — Refresh the e2e coverage map

The hand-dispatched `scheduled-deep-checks.yml` run 48736634915 (all lanes, `main` at d0ea2c2) went red on `e2e-coverage-map`: every spec passed in both lanes, but the committed `e2e/coverage-map.json` held none of the 22 specs added since #7386 built it, so `just e2e-related` could not pick them for any change.

Shipped: the run's `e2e-coverage-map` artifact, committed as is. Nothing on `main` after d0ea2c2 touches `e2e/`, so the artifact matches the tree. `node scripts/e2e-coverage-map.mjs unknown .` now names only `e2e/horizontal-overflow-helper.spec.ts`, which tests a helper on `setContent` fixtures and executes no app file, so no map can hold it.

The same run's other red lane, `stale-pins`, is a separate PR.
