# Session 4726 — apply the enforced-prose ruling to every AGENTS.md

#7341's maintainer ruling (2026-12-09) says that once code enforces a rule, its prose goes, including any pointer to the check. The check's failure message becomes the documentation.

## Audit

I walked every rule line in the 15 tracked `AGENTS.md` files and posted the table on #7341. For each claimed enforcer I planted one violation with a backup-and-restore command, then recorded where the check fired and whether its message names the fix. I left alone every line that another open item owns: #7342, #7344, #7345, #7346, the error-display, guards-tooling and e2e-coverage-map branches, and PR A and PR C, which are still being built. PR A owns all of `migrations/AGENTS.md` and the materializer dispatch section; PR C owns all of `commands/AGENTS.md` and `benches/AGENTS.md`. The three `commands/AGENTS.md` lines whose enforcers I verified (the bulk-equivalence baseline, the ValidationCode mirror and the `main_thread` emit) are PR C's to delete; this PR only fixes the clippy reason those deletions rely on.

Findings beyond the table:

- **The Radix accessible-description guard in `src/test-setup.ts` (#1505) was dead.** It waited for a `console.warn` that `@radix-ui/react-dialog` 1.3.1 no longer emits; no package in `node_modules` contains the string. Radix now sets `aria-describedby` only when a Description renders, so the defect the guard caught cannot happen. A Dialog with no description passed under the guard. I deleted the guard and its prose.
- **`.catch(() => {})` has no lint.** `oxlint --type-aware` passes a planted one, so the root Logging line stays.
- **Some checks can't have their messages fixed, so their prose stays.** tsc's message for a missing vitest import suggests `npm i @types/jest`. rustc's message for `AppError::Validation(msg)` suggests the struct literal rather than the constructors.

## What changed

I deleted the enforced prose; the per-file line counts are in the PR body. Several check messages pointed at a doc section, sometimes one that no longer exists. I rewrote those messages to stand alone:

- `axe-presence`: says that adding a file to the baseline is not the fix.
- `ipc-error-path-coverage`: no longer points at a doc section.
- `test-file-naming`: lists the `.property.test.ts` suffix.
- `snapshot-redaction`: no longer points at a doc section.
- `migrations-strict-tables`: names the `) STRICT;` fix.
- The once-residue message: says `vi.restoreAllMocks()` drains nothing. `once-residue-guard.test.ts` pins this, and was shown red without the text.
- The `SPACE_ARGS` coverage test: names `SPACE_ARGS` in `mcp/agents.rs` as the fix.
- The clippy `disallowed-methods` reasons for `emit` and `Channel::send`: now carry the "never `#[expect]` outside `main_thread.rs`" rule.

I added no hooks. Five checks that run only in CI or by hand are listed on #7341 as candidates to move earlier. The hook budget is at 102 of 103.

## Runs

- Falsified, with the stage each fired at:
  - at commit: oxfmt, oxlint (raw `invoke`), the tsc `satisfies` mirror, `axe-presence`, `ipc-error-path-coverage`, `test-file-naming`, `no-direct-sonner-import`, `hook-budget`, `snapshot-redaction`, `bulk-equivalence` and `migrations-strict-tables`;
  - when the tests run, at pre-push: the strict-IPC `afterEach`, the once-residue guard and `conformance-coverage.test.ts`;
  - at pre-push: `ts_bindings_up_to_date` (on a doc-comment-only change), `space_args_cover_every_tool_schema_5667` and the clippy `emit` ban;
  - in CI only: `strict-invoke-optout`, `pins.test.mjs` and `e2e-related.test.mjs`.
- `npm run typecheck`, the prek hooks over the changed files, and vitest over `src/__tests__`, `src/components/ui` and the dialog tests (73 files).
- `cargo clippy --workspace --all-targets -- -D warnings`.
