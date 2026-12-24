# Session 5240 — /reflect over sessions 4797 to 5224

The second run of the `reflect` skill, on the maintainer's request before 1.1.0. The archive folded 4701–5200. Four readers each took one hundred; each candidate was then checked against today's code.

Reflected: sessions 4797–5224

## Fixed, by rung

- **Removed the path.** Two `just falsify` runs on one file restored each other's mutation (4982). The backup directory is now named after the file and is the lock.
- **Removed the path.** A `git commit -a` during a run took the mutation (4971). The run now compares `HEAD` with the mutated text at its end and exits 2.
- **Removed the path.** On a new cloud box `just` came after the hook tools, one of which compiles for minutes (4804, and this session). `setup-hooks.sh` installs it first.
- **The tool says it.** A spec on `REAL_BACKEND_SPECS`, named in a mock run, answered "No tests found" or passed on its `@mock-only` tests alone (4915, 4921, 4932, 4984, 4997, 5007, 5013, 5023). `playwright.config.ts` names such specs and prints the `just e2e-bridge` command.
- **Recipe.** `just mutants-diff` for the wrong forms of `cargo mutants --in-diff`: repo-relative paths mutate nothing and exit 0 (4913, 4916), the config leaves changed files out (5112, 5138, 5180), app tests in `agaric-tests` are not run, a worktree without `node_modules` counts every mutant as killed (4905).
- **Existing guards, earlier.** The pre-push verifier runs the manual-stage hooks over the push's files, about 13 s on a feature commit. They were seen only by CI or a reviewer (4915, 4981).
- **Prose.** Two sentences in `e2e/AGENTS.md`: values compared with each other are read in one `evaluate` (5072, 5160, 5184), and a closing overlay still takes keys (4914, 5160, 5206).

Trimmed: the cargo-mutants instructions in `src-tauri/tests/AGENTS.md`, now in the script; the clause on listed specs in `e2e/AGENTS.md`, now printed; and the pitfall that still asked for a rebase and a CI run before the second of two PRs, which `agaric-pr` § Merge dropped in session 4985.

## Seen red

- `node --test scripts/falsify.test.mjs` with the old `falsify.mjs`: the two new tests fail, on the exit code of the second run and of the run whose mutation was committed. The third, a mutation that undoes an uncommitted fix, fails on the first version of this branch's check.
- The verifier on a commit that closes a type-only import cycle, as in 4915: the old one went on to vitest, the new one stops at `import-cycles`.
- `npx playwright test e2e/attachments.spec.ts --list` said only "No tests found" before.
- `just mutants-diff` over #7813, narrowed to `names_template_property` in `agaric-store`: 4 mutants, 4 caught, in 8 minutes from a cold build. One mutant of `commands/agenda.rs` in the app crate, tested with `agaric-tests`: caught, in 12 minutes.

## Dropped

- **Specs that act before the app is ready**, the most repeated theme: each cause differs and `e2e/AGENTS.md` § Flakes names them; the two shapes it lacked are the prose above.
- **PRs that merge cleanly and break each other** (4922, 5013, 5037): `just merge-ready --tested-with` and the run on `main` are the maintainer's answer (4985).
- **Stale comments and copies**: judgment, and the review finds them.
- **Logs without their reds**: stopped after 4973.
- **`.catch(() => {})`** (4800, 4833, 4838): oxlint's nearest rule, `no-empty-function`, bans every empty function; the few left in `src/` are deliberate.
- **Two PRs without a session log** (5130): one incident, repaired there.
- **One build holding every mutant behind an environment variable** (5095b, 5131, 5158): worth a tool of its own, but it rewrites source, which is more than this PR should carry before a release.
- **A stale `e2e/coverage-map.json`** (4871, 4897, 5207): the weekly lane reports it, and a PR's CI runs the specs the map lacks.

## Review

An independent session reviewed the branch: 3 findings, all fixed.

- The new commit check in `falsify.mjs` took "the mutation is the committed text" for "a commit took the mutation", so the usual red-first run on an uncommitted fix exited 2. It now compares with `HEAD` before the run too.
- `AGENTS.md`, `src-tauri/migrations/AGENTS.md` and `prek.toml` still called the manual-stage hooks CI-only, and `AGENTS.md` still named `cargo mutants --workspace`.
- The Playwright notice also printed for `e2e-related.sh`, which runs the bridge itself.

Found beside it: a killed `falsify` run advised copying the backup over the file, which loses later edits; and `mutants-diff` had a 300 s limit where the weekly lane needs 900 (#3057).
