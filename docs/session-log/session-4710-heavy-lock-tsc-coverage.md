# Session 4710 — heavy-gate lock and tsconfig coverage

Two items from #7341: two prose rules that code can enforce.

## Heavy-gate lock

"Run one heavy gate at a time" was a sentence in `AGENTS.md`. Concurrent nextest, clippy or pre-push runs still got OOM-killed, sometimes with exit 0.

- `scripts/heavy-lock.sh <command>` runs the command under `flock -o` on `/tmp/agaric-heavy.lock`. `-o` keeps a daemon the command leaves behind from holding the lock. Without `flock` (stock macOS) it warns and runs unlocked.
- `AGARIC_HEAVY_LOCK` names another lock file. The batch skill's per-lane locks are now this variable, so lanes still build in parallel and a recipe inside a lane does not also wait on a global lock.
- The wrapper exports `AGARIC_HEAVY_LOCK_HELD`. A nested call under the same lock runs at once instead of waiting on its parent, so `check-be` → `clippy`, the verify → its pre-push hooks, and a builder's `bash -c` chain → `just gen-sqlx` cannot deadlock.
- Callers: `verify-ci-equivalent.sh` re-execs itself under the lock after its skip exits, so a skipped push does not wait. The `just` recipes that compile the workspace (`test-be`, `test-be-related`, `test-be-release`, `test-doc`, `clippy`, `gen-bindings`, `ipc-check`, `gen-sqlx`) take it. So do the pre-push `cargo-clippy` and `cargo-doc-links` hooks, which a raw `git push` or a `SKIP_CI_VERIFY` push runs outside the verify.
- The `AGENTS.md` sentence is gone, and its Rust test and clippy lines now name `just test-be` and `just clippy`, which take the lock. The skill keeps only the lane choice.

## tsconfig coverage

`check-tsc-root-files.mjs` now also requires the referenced projects' resolved root files to cover every tracked `.ts`/`.tsx` file. `NOT_ROOT_FILES` lists the exceptions with a reason; today that is only `src/lib/bindings.ts`, which is generated and checked through its importers. The new check fails closed on four inputs: a project `tsc --showConfig` cannot resolve, a project with no root files, an empty `git ls-files`, and a stale exception. It needs no self-test, because the new part reads tsc's and git's output and has no parser of its own. The `e2e/AGENTS.md` tsconfig paragraph is gone: the guard's failure names the unclaimed file and the fix.

## Checks

- `scripts/heavy-lock.test.mjs` (4 tests, added to the `lint` job's node:test list). Each test was shown red by one mutation: dropping the held-lock passthrough deadlocks the nested call; running without `flock` lets a second taker in; passing through on any held lock skips a different lane's lock.
- The tsc guard went red on a staged `unclaimed-dir/probe.ts`, on an emptied `git ls-files`, on a stale exception, and on a dropped project reference (which also listed every `e2e-tauri/` file and `wdio.conf.ts`).
- By hand: with the lock held, `just test-be-related --dry` and the verify both print the wait line and run once the lock is free. A nested call with the lock already held runs at once.
- `verify-ci-equivalent.sh --self-test` shows the same 15 failures on `origin/main`'s copy. They come from Node 22's SQLite ExperimentalWarning in this container (`.nvmrc` pins 24), not from this change.
