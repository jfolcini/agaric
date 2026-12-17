# Session 4811 — Three prek guards become oxlint rules

Item 13 of plan #7458.

- `no-direct-sonner-import` and `no-ui-store-imports` are `no-restricted-imports` entries, `no-raw-local-storage` is `no-restricted-properties` (plus a ban on `window.localStorage`, since oxlint does not match the nested form; `QuickCaptureRow` now passes the bare global). Per-path exemptions are overrides. A later oxlint override replaces an earlier one's options for the same rule, so each `no-restricted-imports` override repeats the full set. Each rule was shown firing on a probe file, with a message that names the fix.
- Deleted the three hooks and `check-raw-local-storage.mjs`; `check-baseline-paths` lost its entry for that script and its self-test now uses `check-raw-tx.mjs`. `HOOK_CAP` is 97.
- `import-cycles` stays a guard: oxlint's `import/no-cycle` missed a cycle closed through a dynamic `import()`, which the guard catches and the lazy-loaded views make likely.
- Lint time before and after was inside the noise of a shared, loaded box; no claim either way.
