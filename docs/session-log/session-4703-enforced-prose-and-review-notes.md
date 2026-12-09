# Session 4703 — prose code already enforces, and where reviewer notes go

Two maintainer decisions, shipped together because both only change agent docs.

## Review notes

- The maintainer chose option B: a reviewer's non-blocking note is fixed in the same PR when it lands in the first minutes of that PR's CI run, because the push then replaces a run that has barely started.
- The fallback is a log. A note that lands later, or on a PR already green and approved, goes on issue #7338 and the PR merges as it stands. A later sweep clears the issue in one PR.
- The root `AGENTS.md` "Reviews judge impact" bullet and batch-issues § 7 say this. "The follow-up PR" section became "The pending-notes issue".

## Prose already enforced

Part of #7341's cleanup. A subagent checked each enforcing check before changing the prose:

- **Root `AGENTS.md`:**
  - the `typecheck` and `nextest` bullets point at their in-file explanations;
  - the React 19 bullet points at `no-legacy-react-apis`, and the `limit:` bullet at `limit-literal-guard.test.ts`;
  - patterns 6 and 8 point at clippy;
  - the stale `INTERNAL_PROPERTY_KEYS` bullet now uses `isInternalPropertyKey` (#7215).
- **`.github/AGENTS.md`:** DCO points at the `dco-signoff` hook and the `dco` check; SHA pins, checkout credentials and permissions name the zizmor audits that enforce them.
- **`check-workflow-liveness.mjs`:** the comment no longer claims a prek hook runs it; the daily watchdog does.
- **`src/stores/AGENTS.md`:** rule 4 is gone, because `undo.ts` refuses to coalesce into an in-flight undo itself.
- **`src/components/__tests__/AGENTS.md`:** item 9 is gone, because the generated bindings make `undefined` for an `Option` a tsc error.
- **`src-tauri/src/mcp/AGENTS.md`:** the copied error-code list became a pointer to `app_error_to_rmcp` and its two tests.
- **batch-issues § 6 and § 7:** push with `scripts/push.sh`, and merge after `just merge-ready`, which checks what the removed bullets described.

I restored one instruction the trim had dropped: every checkout sets `persist-credentials: false`, and top-level `permissions` are read-only.

## Checks

- `prek run --files` on the changed files: markdownlint, link targets, ARCHITECTURE citations and typos.
- `node --test scripts/check-workflow-liveness.test.mjs`.
