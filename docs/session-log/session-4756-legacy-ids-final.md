# Session 4756 — last legacy item IDs, and orphan bare IDs outside src-tauri

The third PR of the legacy-ID removal. #7352 covered everything outside `src-tauri/` and #7376 covers `src-tauri/`. This one takes the files that open PRs were editing during #7352: the workflows, `BugReportDialog.tsx`, `use-block-properties.ts` and a dozen tests. It also takes IDs that landed on `main` since (`CI-R16`, `P1-F1`), and the maintainer's second call, orphan bare IDs, for everything outside `src-tauri/`.

## Decisions

- **Orphan bare IDs.** A dashless token (`D24`, `E13`, `R5`, `Audit H3`) that points at an item in an outside list with no issue number beside it is removed like a dashed one. Kept:
  - a token next to its issue (`#5160 D9`, `#7040 M6`);
  - local labels: fixture block ids `B1`, steps `S1`, priority values `P1`, the threat-model trust boundaries `B1`–`B6` that `threat-model.md` defines;
  - standard tokens: key names `F2`, headings `H1`, code points.
- **Workflow step names lose their tags.** Nothing matches a step name by string.
- **Test titles lose their tags,** and the e2e area tags stay last.

## Checks

- `npm run typecheck` and `npm run lint` are clean.
- `npx vitest run` over the 36 touched test files: 1867 tests pass.
- `node --test scripts/e2e-related.test.mjs` passes.
- A final scan with both dashed-ID regexes over this branch outside `src-tauri/`, and #7376's branch inside it, finds only standard ids, test data, math, session logs and migrations. The one exception is the `bindings.ts` line #7376 regenerates.
