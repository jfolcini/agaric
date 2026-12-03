# Session 4634 — the maintainer's calls on the sweep's open questions

The maintainer settled the questions the 3 Dec sweep left open. This PR carries the decisions that need no new machinery. The e2e lane selection they also asked for is its own PR.

- **AGENTS.md.** With the maintainer's approval, the documentation map now calls FEATURE-MAP the index it became in #7243. § State Files sends a user-facing change to its `docs/features/<area>.md`, and touches the FEATURE-MAP row only for a new area or a changed one-line summary. FEATURE-MAP's intro sentence that stated the rule until then is gone.
- **The release main-CI skip is deleted.** `scripts/release.sh` pushes the bump commit and the tag together, so the tagged commit has no green `main` run yet when `release.yml` looks, and the skip almost never fired. It cost a step, an `actions: read` grant and a longer condition on four jobs. This reverts it, with its copies in `docs/BUILD.md` and `docs/architecture/ci-and-tooling.md`.
- **The bridge shards go back to `--shard`.** The maintainer left this call to the session. In the 75 CI runs before the measured-time deal, the three `--shard` indexes averaged 9.5, 9.4 and 9.5 minutes. So no shard was the long pole on average, and the spread within a run was runner noise, which dealing by time cannot remove. The times file also had no CI run to refresh it. The mock lane keeps its own deal.
- **Canvas test notes:**
  - `useCardEditor`'s `keys` memo needs its `editingId` dependency: without it, 19 canvas tests fail. A new test covers the one path none of them did, a double-click from one open card straight into another. It goes red when the dependency only tracks whether a card is open.
  - Two describes that spy on `logger.warn` now restore their spies after each test.
- **Not done here.** The `ci-main-debounce` wait timer is a repository setting; the maintainer sets it. #7251's rebased run failed when npm's attestation endpoint answered `OK` instead of JSON for one oxlint package, while main's identical check passed in the same minute; it waits on the maintainer's re-run.

Ran:
- `npx vitest run src/components/canvas` (268 passed)
- `npx vitest run src/__tests__/playwright-shard.test.ts`
- `node scripts/playwright-shard.mjs 1/4`
- `prek run` and `prek run --hook-stage manual` over the changed files

The new canvas test was shown red by a restoring mutation of the memo's dependency list.
