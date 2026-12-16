#!/bin/bash
# Remote-sandbox session bootstrap for Claude Code.
#
# Runs only when CLAUDE_CODE_REMOTE=true (i.e., Claude is provisioning a
# fresh sandbox/container). Local Claude sessions hit the existing local
# toolchain and skip this entirely. `.claude/settings.json` registers it for
# every session source except `compact` and `clear`: those keep the container,
# and setup.sh's `npm ci` would wipe node_modules under every worktree that
# links to it.
#
# Delegates to scripts/setup.sh — the single canonical post-clone bootstrap —
# with its remote-only system-dependency opt-in. That installs the Linux native
# libraries required to compile/test the Rust workspace, provisions the pinned
# Node version (.nvmrc), runs `npm ci`, installs Playwright's chromium, seeds
# src-tauri/.env, provisions the sqlx dev DB, and installs the prek hook
# toolchain + wires the git hooks (just, prek, cargo-deny, sqruff, typos,
# zizmor, taplo, lychee, shellcheck, shfmt, …).
#
# This hook runs under a hard ~600s provisioning timeout. The fast critical
# path (Node, npm ci, .env, dev DB) runs synchronously and finishes well inside
# it, so the clone lands build- and test-ready before this hook returns. The
# prek hook-toolchain install (~10 cargo tools)
# is launched DETACHED by setup.sh under CLAUDE_CODE_REMOTE — it overran the
# 600s budget when inline and got SIGKILLed mid-install, leaving the git hooks
# unwired. Backgrounded, it wires the git hooks as soon as the pre-commit-stage
# tools are installed (prebuilt downloads; a tool with no prebuilt build is
# compiled, which takes far longer) and installs the pre-push-only tools
# after that; until the hooks are wired, commits still work and those checks
# run in CI. See the retro in scripts/setup.sh for details.
#
# Everything is idempotent and best-effort: re-running on each remote session
# start only fills gaps — already-installed tools are skipped — so even if a
# detached install is cut short, the next session start completes it. That
# now holds for the apt step too: a SIGKILL at the 600s cap landing mid-
# `apt-get install` used to leave dpkg interrupted, which made the NEXT
# session's apt-get fail hard instead of resuming, so scripts/setup-system-
# deps.sh runs `dpkg --configure -a` before it installs anything (#3637).

set -euo pipefail

if [ "${CLAUDE_CODE_REMOTE:-}" != "true" ]; then
  exit 0
fi

cd "$CLAUDE_PROJECT_DIR"

# Incremental state and full debug info fill a cloud session's disk allowance,
# so every command this session runs builds without them.
if [ -n "${CLAUDE_ENV_FILE:-}" ]; then
  printf 'export CARGO_INCREMENTAL=0\nexport CARGO_PROFILE_DEV_DEBUG=0\n' >>"$CLAUDE_ENV_FILE"
fi

bash scripts/setup.sh --install-system-deps
