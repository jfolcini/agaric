# Session 4848 — AGENTS.md wording fixes (#7457)

Six prose claims in the AGENTS.md files had drifted from the code; the maintainer approved editing exactly these lines.

- Invariant 10: the generated bindings take a plain `number`, so the `SafeLimit` brand gates only the two `ipc-helpers` parameters; the literal guard is `src/__tests__/limit-literal-guard.test.ts`, the rest is backend validation.
- § Filters: `fts/filter_builder.rs` still exists, but it is now the structural builder that routes through `SearchProjection`; the legacy `append_*` fragments are gone, so the "not the legacy fragments" clause is dropped.
- `src-tauri/benches/AGENTS.md`: dropped the pointer to `space_filter_canonical.rs`. The file still exists on main until #7484 deletes it.
- `e2e/AGENTS.md`: the bridge specs no longer claim a weekly `full-suite` re-run (the weekly Playwright leg is removed by the ci-lanes PR).
- `src/editor/AGENTS.md`: after #7461 a property or checkbox leave writes its text first but still registers through `trackPendingSave`, because the state lands only after an IPC answers.
- `src-tauri/src/commands/AGENTS.md` rule 6 names neither restore nor purge, so it is unchanged.

Docs only; `prek run --files` over the changed files.
