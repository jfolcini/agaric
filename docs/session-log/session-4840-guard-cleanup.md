# Session 4840 — Entry-point guard becomes `import.meta.main`; two dead guards go

Part of the #7457 cleanup (review items CI-DX-5, 6, 9, 13).

- Every script's realpath entry-point check is now `if (import.meta.main)`. On Node 24.24.0 and 22.23.5 it agrees with the realpath form in every case, symlinked directory, symlinked file and import included, so the `main-module-detection` guard's stated reason was false. Deleted the guard, its two hooks and the comments that explained the old idiom; dropped the `realpathSync` imports that only it used.
- That guard's self-test was the only thing still running `file-mutation-survivors.mjs --self-test` (the #3667 cap derivation against the real repo). Rather than lose it, the hook is now `mutation-survivors-filer-selftest`, running the filer directly on the same files.
- Deleted `architecture-citations` (no catch since #2546), its id in the docs-lint step and the pre-push skip, and the empty `post-commit` shim. `HOOK_CAP` is 95.
- The sonner and ui-store hooks were already `no-restricted-imports` rules (#7469); re-checked both fire on a probe file.
- `dbg_macro`, `todo` and `unimplemented` are on in `agaric-{engine,store,sync}`: zero hits, each shown firing on a probe, and `just clippy` is clean.
- Ran: every `scripts/**/*.test.mjs` under `node --test`, the vitest files that drive scripts, `npm run typecheck`, the touched prek hooks in both stages, `just clippy`.
