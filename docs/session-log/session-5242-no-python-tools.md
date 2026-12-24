# Session 5242 — No Python in the tools

The maintainer asked for no Python: `.mcp.json` ran `code-review-graph` through `uvx`, with its own version pinned and its dependencies not.

- Gone: `code-review-graph`, `.mcp.json`, the four skills that wrapped it, and `MCP_TIMEOUT`, which only it needed. The maintainer approved the two `AGENTS.md` edits (§ Code Navigation, and `uv tool` in § Supply-chain pinning).
- `rust-analyzer-lsp` sits beside `tsc-lsp` in `.claude/marketplace`, off by default. Driven over stdio it answers a definition in about 20 to 30 s from a cold start and finds all 16 references to `ulid::verify_active` across the crates, but holds about 4 GB. With build scripts, proc macros and the save check off it starts no build and creates no `target`. `cargo.noDeps` cuts it to 600 MB and is a trap: it drops the references from other workspace crates without saying so. Proc macros off has the same kind of gap, smaller: calls inside `sqlx::query!` arguments are missed, which `docs/BUILD.md` says. Linking `src-tauri/fuzz` too took it to 5.4 GB.
- `prek` and `zizmor` install from their GitHub releases, checked against `pins.txt`; `uv` is gone. The new sha256s equal the ones in the taiki-e/install-action manifest CI uses.
- `scripts/conventional-commit.mjs` replaces `conventional-pre-commit`. Over the last 1500 commit messages and an altered copy of each it agrees with the Python hook, apart from an all-capitals `MERGE`, which it refuses. The reviewer's wider run found it stricter on a CR and a U+2028 too.

Red: `just falsify scripts/conventional-commit.mjs '(?:\\n(?:\\n|$)|$)' '' -- node --test scripts/conventional-commit.test.mjs` fails "refuses feat: x / body with no blank line". Ran: the `scripts/*.test.mjs` suite, `classify-changes.test.ts`, the typecheck, and `setup-hooks.sh` in an empty home (a changed digest is refused). Not run: the plugin inside Claude Code, which starts no plugin servers in a cloud session, and the installs on macOS or arm64.
