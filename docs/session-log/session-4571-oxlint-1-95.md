# Session 4571 — oxlint 1.95 lints the functions it used to skip

Dependabot's #7194 bumps oxlint 1.94 → 1.95 and oxfmt 0.79 → 0.80. Dependabot never answered a rebase request after the npm-audit fix (#7210) landed, so the bump was redone by hand on current `main` and pushed over its branch.

**What changed upstream:** oxc #29655. oxlint 1.94 skipped every `react/*` rule for a whole component or hook carrying an `exhaustive-deps` or `rules-of-hooks` disable directive (the React Compiler's suppression bailout), and `react/rule-suppression` reported those skipped functions. 1.95 lints them normally, and `react/rule-suppression` now reports only when one of two built-in compiler validations is off, which no `.oxlintrc.json` key can do. On the same tree, 1.94 gave 34 `rule-suppression` warnings; 1.95 gives none and 42 errors in 13 files (35 `react/refs`, 6 `react/set-state-in-effect`, 1 `react/static-components`), all real findings the skip had hidden. oxfmt 0.80 rewrites nothing.

**Dispositions:**

- `react/rule-suppression` leaves `.oxlintrc.json` with its comment, and `src/__tests__/oxlint-react-compiler-suppression.test.ts`, which pinned the skip, is deleted (3 of its 6 tests fail on 1.95; its docblock asked for exactly this).
- `useGraphSimulation`'s six latest-value mirrors move into a `useLayoutEffect`, the `docs/architecture/frontend.md` pattern: a plain `.ts` hook whose every reader is a passive effect. Deleting the `nodesRef` write reddens "accents the current page when the nodes arrive after mount".
- Everything else gets a per-site disable with its reason, keeping behaviour as it is: render-phase mirrors that a memo calls while rendering (`BacklinkGroupRenderer`, `ProjectedEntries`, `useRichContent`), `useDraftAutosave`'s block-id mirrors (moving them changes timing on a data-loss path), the `useMemo` reuse caches in `useListStyles` and `useExtraBlockProperties`, state an effect's own IPC owns (#4407 style), and `HistoryItemCore`'s `opIcon`, which only returns module-level icons. An earlier session's uncommitted attempt rewrote several of these to layout-effect mirrors; that changes when render-time resolvers see a value and can switch the React Compiler on, so it was not taken.

Ran: `prek run oxlint --all-files` and the oxfmt hook (pass), `npx oxlint` with the hook's flags over 2917 files (0 diagnostics), `npm run typecheck`, and vitest over `src/__tests__` plus the touched hooks' and components' tests (1125 tests passed).
