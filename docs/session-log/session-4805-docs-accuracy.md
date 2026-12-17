# Session 4805 — correct stale claims in the docs (#7457)

Docs-only pass over claims that reading the code or live data showed false; each was checked before the edit and every copy was grepped.

- Scorecard: live `Code-Review` is a partial score from approved PR changesets, not 0, and `main` is reached through PRs with the reviewer bot's approval. `SECURITY.md` and `docs/architecture/ci-and-tooling.md` now describe the flow (Markdown-only PRs skip the bot and merge through the admin bypass) and quote no score; the old "Code-Review = 0 is structural" section is replaced. `GOVERNANCE.md` and the `dco.yml` comment only state that the bypass can push directly, which the live ruleset still allows, so they stay.
- `docs/BUILD.md` phase F is a dev build; `docs/ARCHITECTURE.md` lists the `bridge` and `e2e_sync_peer` binaries of `diagnostics`; `scripts/README.md` no longer cites a pre-push hook for `test-related-ts.sh`.
- `ci-and-tooling.md` gains phase D2, drops the "weekly run" reason for the shared `rust-mcp` cache (the lane has no cron; `mcp-tests` is simply the one writer), and says prek comes from `taiki-e/install-action`.
- `docs/UX.md`: overlays go through the Radix primitives with floating-ui only outside React; the filters pitfall no longer claims names everywhere; the hand-rolled `TagValuePicker` is no longer listed as canonical; the ARIA roles list is gone; `touch-target` sits beside the other touch utilities.
- `CONTRIBUTING.md`, `justfile`, `README.md`, `docs/BUILD.md`: `just` is not described as entirely optional (`just gen-sqlx` is mandatory), the Rust toolchain is the pinned one, and prek installs at the `pins.txt` version.

Not touched: `docs/architecture/tooling.md` (#7453), `AGENTS.md`, `docs/features/`. Docs-only, so no tests; checked with `prek run --files`.
