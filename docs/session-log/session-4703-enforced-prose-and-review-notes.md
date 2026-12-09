# Session 4703 — prose code already enforces, and where reviewer notes go

Two maintainer decisions, shipped together because both only change agent docs.

## Review notes

- The maintainer chose option B: a reviewer's non-blocking note is fixed in the same PR when it lands in the first minutes of that PR's CI run, because the push then replaces a run that has barely started.
- The fallback is a log. A note that lands later, or on a PR already green and approved, goes on issue #7338 and the PR merges as it stands. A later sweep clears the issue in one PR.
- The root `AGENTS.md` "Reviews judge impact" bullet and batch-issues § 7 say this. "The follow-up PR" section became "The pending-notes issue".

## Prose already enforced

Part of #7341's cleanup. The maintainer's rule: once a check enforces a rule where the mistake is made, its failure message is the documentation, so the prose goes. A pointer to the check is prose too. A line stays only for what nothing can enforce, such as which command to run.

- **Deleted, because a commit-time check enforces each one and names the fix:**
  - the React 19 bullet (`no-legacy-react-apis`, whose message now says what to write instead);
  - DCO (`dco-signoff` signs merge commits too, and the `dco` check rejects the rest);
  - SHA pins, checkout credentials and permissions (zizmor's `unpinned-uses`, `ref-version-mismatch`, `artipacked` and `excessive-permissions` audits).
- **Deleted as duplicates:** the `limit:` bullet, which invariant 10 already states.
- **Shortened:** the `typecheck` and `nextest` bullets stay, because nothing stops the wrong command. They point at their in-file explanations.
- **Fixed:** the stale `INTERNAL_PROPERTY_KEYS` bullet now uses `isInternalPropertyKey` (#7215).
- **`check-workflow-liveness.mjs`:** the comment no longer claims a prek hook runs it; the daily watchdog does.
- **`src/stores/AGENTS.md`:** rule 4 is gone, because `undo.ts` refuses to coalesce into an in-flight undo itself.
- **`src/components/__tests__/AGENTS.md`:** item 9 is gone, because the generated bindings make `undefined` for an `Option` a tsc error.
- **`src-tauri/src/mcp/AGENTS.md`:** the copied error-code list became a pointer to `app_error_to_rmcp` and its two tests. The pointer goes once the match has no wildcard arm, so the compiler asks for each new variant's code; that is #7341's MCP item.
- **batch-issues § 6 and § 7:** push with `scripts/push.sh`, and merge after `just merge-ready`, which checks what the removed bullets described.
- **Shortened here, deleted in a Rust PR:** patterns 6 and 8 are enforced by clippy. This PR cuts each to the rule and a pointer to its lint, but the `Cargo.toml` lint comments cite them by number. Deleting them outright would put Rust files in a docs PR and run the Rust CI lanes, so the deletion goes with #7341's clippy PR, which edits those comments anyway.

## Checks

- `prek run --files` on the changed files: markdownlint, link targets, ARCHITECTURE citations and typos.
- `node --test scripts/check-workflow-liveness.test.mjs`.
