# Session 4699 — Session-log lessons, archive 4501–4600, docs accuracy sweep

The maintainer asked for three things in one PR: mine the unarchived session logs for lessons worth putting into `AGENTS.md` and the docs, fold the mined logs into an archive, and check every doc and `AGENTS.md` against the code, trimming as it goes, with the comparison docs brought up to date. The maintainer approved the `AGENTS.md` edits in the same request.

## How it ran

Two analysts read the logs in batches of about 100 (4501–4600, then 4601–4696) and checked each candidate lesson against the tree before reporting it. Docs agents then worked in parallel worktrees, one per area: top-level docs, three architecture groups, feature docs, comparisons and README, root and backend `AGENTS.md`, and frontend and e2e `AGENTS.md` plus the batch skill. Each commit was cherry-picked onto one branch. Only full hundreds are archived, so 4601–4696 were mined but stay as individual files.

## Lessons applied

- Root `AGENTS.md`: test property keys with `isInternalPropertyKey`, because canvas connector keys form a prefix family. Touch size comes from the primitives since #7165. The conformance recipe has one home (`src-tauri/tests/AGENTS.md`). `cargo mutants` runs `--in-place`, since copy mode cannot build past `include_str!` outside `src-tauri`. Snippets carry the U+E000/U+E001 sentinels, not `<mark>`.
- Batch skill:
  - A Dependabot PR that moves half a coupled stack is not merged on green.
  - Reviewers run the `--range` related recipes, because `check-fe`/`check-be` see only uncommitted files.
  - `e2e-related --run-bridge` runs the bridge specs.
  - The pitfalls page has the current advisory workflow and its own `npm ci` for a branch that changes the lockfile.
- Test guides:
  - Spy on DOM methods and restore them; never assign them (happy-dom shares classes across `vmForks` windows).
  - Stub a new or dropped IPC call in every suite that renders the component.
  - Cap tests lower the cap with `vi.hoisted`.
  - Mutation triage: run the final Stryker pass alone, and accept a mutant only as a last resort.
  - A portal's events bubble to React ancestors.
  - Read Radix Select options inside `select-content`.
  - On the bridge, a reload keeps the vault.
  - The mock refuses the commands it leaves to the backend.
  - The cloud container cannot show the sync address.
- Stores guide: a view switch awaits `whenEditsSettle`.
- `docs/UX.md`: the 44 px hit area needs neighbour spacing, and gains the i18n key rules.

## Dropped, with the reason

- These fixes belong in code, not docs, so they stay out of this PR:
  - `scripts/test-related-ts.sh` should select the tests that read `src/index.css`.
  - The `desktop_re` entry in `scripts/classify-changes.sh` names an untracked path.
  - A `scheduled-deep-checks.yml` comment is stale.
  - `SearchSheet.tsx` carries a redundant `grow-0`.
  - `e2e-tauri/sync-two-device.e2e.ts` lacks its `@journal` tag.
  - `e2e-related` falls back to the whole lane for untagged files.
- Android "dispatch the launch smoke for Kotlin or `cfg(android)` changes": `android_re` already routes Kotlin paths to the APK build, and the shared-Rust case is a deliberate trade.

## Comparison movement

- Logseq matrix: 168 rows became 169. Ahead/level/behind/not-ranked went from 48/62/55/3 to 50/61/54/4.
  - Points for file Logseq, DB Logseq and Agaric moved from 127/144/152 to 127/147/152. DB Logseq gained on journal, import/export and extensibility with 2.0.3 and 2.0.4.
  - New "Page as a board" row (the canvas, #7214).
  - Deadline warning period became a design choice (#7155).
  - Task notifications moved from Partial to Better (Android reminders, #7305).
- Obsidian matrix: totals unchanged.
  - Tag rename moved to Done (Obsidian 1.16).
  - Reminders moved to Better than core.
  - Core templates moved to Partial (1.16 adds a default template for every note).
  - The canvas cell now describes Agaric's canvas.
- `node scripts/comparison-scorecard.mjs --check` regenerates the totals.
