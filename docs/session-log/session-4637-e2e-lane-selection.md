# Session 4637 — UI changes run their smoke specs; Rust changes pick bridge specs

The maintainer asked for three things: widen the real-binary smoke lane's PR filter, give the bridge specs something similar, and wire both into `just` and the pre-push verify.

- **Why.** The smoke lane ran on a PR only for its whole-lane classes (`real_backend_re`). cd393f311 renamed the recording card's test id, which `e2e-tauri/mcp-settings-channel.e2e.ts` drives, so it broke that spec. The lane did not run on that PR, and the spec went red later on #7240.
- **CI.**
  - A changed UI path under `src/` or `public/` (outside the mock, the vitest setup and `__tests__/`) now adds the smoke specs tagged with its areas to `real_backend_specs`.
  - The area vocabulary moved to `scripts/lib/e2e-areas.sh`, which the classifier and `e2e-related.sh` both source, so CI and `just e2e-related` pick the same specs.
  - A path with no area runs none; the nightly and tag runs cover it. Unreadable tags run the whole lane.
  - Rust paths keep class-based selection, because the bridge lane already runs the real commands on every Rust change. CI's `bridge` output needed no change: any Rust change or any whole-Playwright frontend change already runs it.
- **Capacity.** Replaying the last 50 first-parent `main` commits, the lane goes from 8–9 PR runs (all whole-lane) to 18–22, with the new ones running about 9 of the 16 specs. The builder's replay and the reviewer's differ slightly. Each new run still pays the binary build.
- **Locally.**
  - `e2e-related.sh` picked no bridge spec for a Rust change. A `src-tauri/` path now picks the `REAL_BACKEND_SPECS` specs tagged with its areas. With no area it picks the whole bridge lane, and migrations always do.
  - `just e2e-bridge` builds the `bridge` bin as `bridge-build` does and runs specs on it.
  - The pre-push verify's new Phase C3 runs the related bridge pick of up to six specs. Like C2, it leaves the whole lane to CI.
  - Pre-commit stays as it was, because the bridge needs a cargo build. WebdriverIO stays CI-only, because it needs the real binary and a WebKit driver.
- **AGENTS.md.** With the maintainer's approval, the edits:
  - the pre-push and `e2e-tauri-gate` lines describe the new picks;
  - the tag vocabulary points at `scripts/lib/e2e-areas.sh`;
  - Build Commands lists `just e2e-bridge`.
- **Review.** An independent reviewer traced the classifier on real inputs and re-ran four of the reds. It deleted three paragraphs the change did not need, and judged both edited assertions legitimate.

Ran:
- `npx vitest run src/__tests__/classify-changes.test.ts` (165 passed)
- `node --test scripts/e2e-related.test.mjs` (24 passed)
- `bash scripts/verify-ci-equivalent.sh --self-test`
- `npm run typecheck`
- `prek run` and `prek run --hook-stage manual` over the changed files
- `shellcheck`
- `just e2e-bridge e2e/search-nested-result.spec.ts`, and `e2e-related.sh --run-bridge` over a Rust path (48 passed)

Every new test was shown red by a restoring mutation.
