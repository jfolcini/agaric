#!/usr/bin/env bash
# One-shot post-clone setup. Idempotent: safe to re-run.
set -euo pipefail

usage() {
  echo 'Usage: bash scripts/setup.sh [--install-system-deps]'
  echo '  --install-system-deps  Install Linux build/test packages (remote-session opt-in).'
}

# `--help` must win regardless of where it sits among the other arguments, so
# it is scanned for FIRST, before the strict per-arg validation below ever
# runs. Without this pre-scan, `--bogus --help` and `--help --bogus` disagreed
# — the first hit the unknown-option error before reaching `--help`, the
# second didn't — purely because of argument order (#3629 review).
for arg in "$@"; do
  case "$arg" in
    -h | --help)
      usage
      exit 0
      ;;
  esac
done

install_system_deps=false
for arg in "$@"; do
  case "$arg" in
    --install-system-deps) install_system_deps=true ;;
    -h | --help) ;; # handled by the pre-scan above; exhaustive here for clarity
    *)
      echo "error: unknown setup option: $arg" >&2
      exit 64
      ;;
  esac
done

# --- Transient-failure retry ----------------------------------------------
# Retry a flaky network command with exponential backoff (2s, 4s, 8s, 16s;
# 5 attempts total). Container provisioning sometimes runs this script before
# the proxied network is fully up, so a SINGLE transient fetch failure would
# otherwise abort the whole `set -euo pipefail` bootstrap — and with it the
# best-effort steps that follow (npm ci, .env, dev DB, git hooks), leaving a
# clone that can't build/test/commit. A retry lets that startup race self-heal.
# Mirrors the git push retry convention used elsewhere in this repo.
retry() {
  local -i attempt=1 max=5 delay=2
  while true; do
    if "$@"; then
      return 0
    fi
    if [ "$attempt" -ge "$max" ]; then
      echo "retry: command failed after ${max} attempts: $*" >&2
      return 1
    fi
    echo "retry: attempt ${attempt}/${max} failed: $* — retrying in ${delay}s…" >&2
    sleep "$delay"
    attempt=$((attempt + 1))
    delay=$((delay * 2))
  done
}

# --- Node toolchain --------------------------------------------------------
# Everything below needs a Node that satisfies package.json's `engines.node`.
# `.npmrc` sets engine-strict=true, so a mismatched node makes the very first
# `npm ci` abort with EBADENGINE. Don't assume the caller's shell is already on
# the right node: Claude's cloud VMs ship Node 20/21/22 by default, none of
# which satisfies it, so provision the version pinned in .nvmrc when the active
# one won't do.
#
# The "is the active node good enough?" test reads `engines.node` from
# package.json rather than comparing majors against .nvmrc. A major-only test
# is wrong in BOTH directions now that the range is derived from the dependency
# tree (`^22.23.4 || ^24.22.1 || >=26.12.1`, @wdio setting each line's floor): it would
# skip provisioning on 24.0–24.22.0 — same major as .nvmrc, but rejected by
# engine-strict, so `npm ci` fails immediately after the script says the node
# is fine — and it would provision needlessly over a perfectly supported
# 26.12.1+. Reading the range keeps this in lockstep with
# package.json automatically when the range is next re-derived.
#
# This deliberately uses nvm over plain HTTPS — Node from nodejs.org, and (only
# if nvm.sh is missing) nvm.sh from raw.githubusercontent.com — and NEVER
# `git clone`. In a sandboxed session the git credential is scoped to THIS repo,
# so cloning a third-party repo (e.g. nvm-sh/nvm) over git returns 403, whereas
# both HTTPS hosts are on the default "Trusted" network allowlist. So this works
# at every network-access level without touching the git proxy.
# Does the node currently on PATH satisfy package.json's `engines.node`?
# Evaluated by node itself, dependency-free on purpose: this runs BEFORE
# `npm ci`, so node_modules (and therefore the `semver` package) may not exist
# yet. Handles the `^X.Y.Z` and `>=X.Y.Z` comparators the derived range is built
# from.
#
# Three-way exit code — NOT a boolean — because "not satisfied" and "could not
# tell" are different failure classes with different safe responses (#3450):
#   0 = every version listed in the range parsed, and the active node matches
#       at least one of them.
#   1 = every version listed in the range parsed, and NONE match — the active
#       node genuinely does not satisfy `engines.node`.
#   2 = at least one `||`-separated alternative used a comparator this mini
#       parser doesn't handle (e.g. `>=26`, `22.x`, `>=24 <25`), and none of
#       the ones that DID parse matched either — so this function cannot tell
#       whether the active node is fine or not. Callers must not treat this
#       the same as 1: a caller that already ran `npm ci` should trust that
#       instead (engine-strict=true in .npmrc makes it the real check); a
#       caller running BEFORE `npm ci` should warn and continue rather than
#       hard-fail on an "unsatisfied" verdict this function never actually
#       reached. Verified against `semver.satisfies` across the parseable
#       range's boundaries.
node_satisfies_engines() {
  node -e '
    const r = (require("./package.json").engines || {}).node;
    if (!r) process.exit(0);
    const cur = process.versions.node.split(".").map(Number);
    const cmp = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
    let matched = false;
    let hadUnparseable = false;
    for (const part of r.split("||")) {
      const m = part.trim().match(/^(\^|>=)\s*(\d+)\.(\d+)\.(\d+)$/);
      if (!m) { hadUnparseable = true; continue; }
      const min = [+m[2], +m[3], +m[4]];
      if (cmp(cur, min) < 0) continue;
      if (m[1] === ">=" || cur[0] === min[0]) { matched = true; break; }   // ^ is major-locked
    }
    process.exit(matched ? 0 : (hadUnparseable ? 2 : 1));
  ' 2>/dev/null
}

ensure_node() {
  local want
  want="$(tr -d '[:space:]' <.nvmrc 2>/dev/null || true)"
  : "${want:=24}"

  # Already on a node that engine-strict will accept? Nothing to do.
  if command -v node >/dev/null 2>&1; then
    if node_satisfies_engines; then
      echo "node $(node -v) satisfies package.json engines.node — skipping nvm"
      return 0
    fi
    echo "node $(node -v) does not satisfy package.json engines.node — provisioning Node ${want} via nvm…"
  fi

  export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"

  # nvm is NOT compatible with `set -euo pipefail` — its own README says so.
  # Sourcing nvm.sh and running nvm subcommands trip errexit/nounset/pipefail on
  # code paths we don't control. On the first-time-install path this surfaced as
  # a silent `exit 3` that aborted the whole bootstrap before the best-effort
  # steps (npm ci, dev DB, hooks) ran — and BEFORE the `retry` below, since the
  # death was at `. nvm.sh` / `nvm use`, neither of which was guarded. So: relax
  # the strict options for the entire nvm region (source + install + use +
  # alias) and restore them after. Only `nvm install` is retried — it owns the
  # network-prone steps (nvm's pre-fetch version resolution and the nodejs.org
  # tarball download) that hit the provisioning-time race; `use`/`alias` chain
  # after it as local-state ops that need no retry. All of it is idempotent.
  #
  # We hard-restore `set -euo pipefail` afterwards rather than snapshotting with
  # `set +o`: command substitution `$(set +o)` captures errexit as OFF (bash
  # auto-disables errexit inside `$(...)`), so an eval-restore would silently
  # leave errexit disabled for the rest of the bootstrap. The script header pins
  # these three options, so re-asserting them literally is correct and clearer.
  set +e +u +o pipefail # relax: nvm trips errexit/nounset/pipefail
  # Some cloud VMs ship nvm and some do not; fetch just nvm.sh over HTTPS where
  # it is missing (never `git clone` — see note above).
  if [ ! -s "$NVM_DIR/nvm.sh" ]; then
    echo "nvm not found — fetching nvm.sh over HTTPS…"
    mkdir -p "$NVM_DIR"
    # Retry: the proxied network may not be ready at provisioning time.
    # Checked against pins.txt before it is sourced: it runs in this shell.
    if ! retry bash scripts/pins.sh fetch nvm any "$NVM_DIR/nvm.sh.download"; then
      echo "error: could not fetch nvm.sh matching pins.txt — not sourcing it." >&2
      exit 1
    fi
    mv "$NVM_DIR/nvm.sh.download" "$NVM_DIR/nvm.sh"
  fi
  # shellcheck disable=SC1091
  . "$NVM_DIR/nvm.sh"
  # nvm checks its download only against nodejs.org's own list, so put the
  # archive pins.txt pins where nvm looks for one it has already.
  local slug platform
  platform="$(bash scripts/pins.sh platform)"
  slug="node-v$want-$(nvm_get_os)-$(nvm_get_arch)"
  mkdir -p "$NVM_DIR/.cache/bin/$slug"
  if ! retry bash scripts/pins.sh fetch node "$platform" "$NVM_DIR/.cache/bin/$slug/$slug.tar.xz"; then
    echo "error: could not fetch the Node pins.txt pins — not installing one." >&2
    exit 1
  fi
  retry nvm install "$want" \
    && nvm use "$want" >/dev/null \
    && nvm alias default "$want" >/dev/null
  set -euo pipefail # restore the strict bootstrap options

  # Verify we actually ended up on a new-enough node and fail LOUD + actionable,
  # rather than letting `npm ci` die later with a cryptic EBADENGINE (or, worse,
  # the bootstrap exiting with an opaque code and no explanation).
  if ! command -v node >/dev/null 2>&1; then
    echo "error: node provisioning failed — no 'node' on PATH after 'nvm install ${want}'." >&2
    echo "       Fix: run 'nvm install ${want}' manually, then re-run scripts/setup.sh." >&2
    exit 1
  fi
  # Capture the exit code rather than using it directly as an `if` condition's
  # command — under `set -e`, a bare failing command (even one whose `$?` is
  # read right after) still trips errexit unless it sits in a conditional
  # context. `|| status=$?` gives it one without masking which code it was.
  local post_status=0
  node_satisfies_engines || post_status=$?
  if [ "$post_status" -eq 2 ]; then
    # #3450: "unparseable range" is not "genuinely unsatisfied" — this mini
    # parser (no `semver` yet, since npm ci hasn't run) doesn't understand
    # every comparator engines.node could contain. Hard-failing here on a
    # Node that would actually work is exactly the bug being fixed. `npm ci`
    # right after this function returns is the REAL check (engine-strict=true
    # in .npmrc) and will fail loudly with EBADENGINE if node is genuinely
    # too old — so warn and continue rather than block on a verdict this
    # function couldn't actually reach.
    local engines_range
    engines_range="$(node -p '(require("./package.json").engines || {}).node ?? ""' 2>/dev/null || true)"
    echo "warning: package.json engines.node (\"${engines_range}\") uses a comparator scripts/setup.sh's pre-npm-ci range check can't parse — skipping the post-provision satisfies check for node $(node -v). 'npm ci' below (engine-strict=true) is the real check and will fail loudly if this node is genuinely too old." >&2
  elif [ "$post_status" -ne 0 ]; then
    echo "error: node $(node -v) still does not satisfy package.json engines.node after provisioning." >&2
    echo "       Fix: run 'nvm install ${want} && nvm use ${want}', then re-run scripts/setup.sh." >&2
    exit 1
  fi
  echo "using node $(node -v) (npm $(npm -v)); nvm default -> Node ${want}"

  # Make the provisioned Node the one EVERY shell sees — not just the ones that
  # source nvm.sh. Agent tooling and CI steps spawn non-login, non-interactive
  # shells that read a captured PATH placing the system Node (/opt/node22) ahead
  # of nvm's shims; nvm only rewrites PATH for shells that source it, so those
  # shells fall through to the old Node and trip `engine-strict` (Node ${want}
  # required) on `npm ci` / `npm test`. `~/.local/bin` is already first on PATH
  # in these environments, so a node/npm/npx symlink there wins everywhere with
  # no per-command `nvm use`. Idempotent; harmless if ~/.local/bin isn't on PATH.
  local node_bin shim_dir b
  node_bin="$(dirname "$(command -v node)")"
  shim_dir="$HOME/.local/bin"
  if [ -n "$node_bin" ] && [ -d "$node_bin" ] && [ "$node_bin" != "$shim_dir" ]; then
    mkdir -p "$shim_dir"
    for b in node npm npx corepack; do
      [ -x "$node_bin/$b" ] && ln -sf "$node_bin/$b" "$shim_dir/$b"
    done
    echo "shimmed $shim_dir/{node,npm,npx} -> $node_bin (Node ${want} wins on PATH for all shells)"
  fi
}
ensure_node

# npm 12+ is a hard floor (`engines.npm`), and no Node release bundles it yet, so
# install the `packageManager` pin on top of Node's own npm BEFORE `npm ci`.
# `npm run setup` reaches here on an older npm because `npm run` is not
# engine-gated; only the install below is.
bash scripts/require-npm.sh --install

npm ci
# Playwright's chromium for e2e (no longer pulled by a package.json postinstall
# — removed in #816, dead weight on the many CI jobs that never run e2e). This
# is BEST-EFFORT: e2e is not needed to build, test, or commit, and the 177 MB
# download is flaky, so it must never sink the rest of the bootstrap. Skip the
# download whenever a Chromium is ALREADY available:
#   * PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 — explicit opt-out (some CI/VMs); or
#   * an existing chromium build under PLAYWRIGHT_BROWSERS_PATH (or the default
#     cache) — Claude's cloud VMs preinstall one and point
#     PLAYWRIGHT_BROWSERS_PATH at it, so e2e runs against that browser (via
#     playwright.config's executablePath when the pinned build differs) instead
#     of re-downloading a version-matched build that may not even be reachable.
pw_path="${PLAYWRIGHT_BROWSERS_PATH:-$HOME/.cache/ms-playwright}"
if [ "${PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD:-}" = "1" ]; then
  echo "PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 — skipping Chromium"
elif compgen -G "$pw_path/chromium-*" >/dev/null 2>&1 || [ -e "$pw_path/chromium" ]; then
  echo "Chromium already present under $pw_path — skipping its download"
else
  bash scripts/install-chromium.sh \
    || echo "warning: Chromium did not install — run 'bash scripts/install-chromium.sh' before e2e tests"
fi
cp -n src-tauri/.env.example src-tauri/.env 2>/dev/null || true
node scripts/prepare-external-bins.mjs --placeholder-only
# Provision the sqlx offline-check dev DB so `cargo sqlx prepare --check`
# (pre-push Phase E) passes locally. Non-fatal: a frontend-only setup (or one
# without network for the sqlx-cli install) still completes.
bash scripts/setup-dev-db.sh || echo "warning: dev DB setup skipped — run scripts/setup-dev-db.sh before pushing Rust changes"

# Install the prek hook toolchain (every binary the commit/push hooks call)
# and wire the git hooks. Best-effort + idempotent: never fatal, so a missing
# tool can't block a fresh clone from building. Re-run scripts/setup-hooks.sh
# (or `just install-hooks`) to fill any gaps reported above.
#
# This is by far the SLOWEST part of setup: it fetches ~10 cargo tools and the
# pinned shellcheck and shfmt. It wires the git hooks once the pre-commit-stage tools are
# in, and installs the pre-push-only ones after that. Under the remote
# SessionStart hook, all of setup.sh shares one hard
# ~600s provisioning budget — and the hook-toolchain install reproducibly
# overran it: the provisioner SIGKILLed setup mid-install (right after
# cargo-machete), so the slower tools never landed and — because wiring ran
# last then — the git hooks were left UNWIRED. The fast critical path above (Node,
# npm ci, .env, dev DB) had already finished by then, so the clone was
# build/test-ready; only the commit/push gate was missing.
#
# Fix: when provisioning a remote sandbox, run this step DETACHED instead of on
# the time-boxed critical path. setsid puts it in its own session so the
# provisioner reaping the (now fast-returning) SessionStart hook can't take it
# down with a process-group signal; output is redirected to a log. The session lands
# build/test-ready immediately; the hooks wire once the pre-commit-stage tools
# are installed: prebuilt downloads, except a tool with no prebuilt build, which
# is compiled and takes far longer. It's best-effort + idempotent, so a detached run that is itself cut
# short (e.g. the container is reclaimed) just gets completed on the next
# session start. Local/manual runs stay synchronous — there's no hook timeout
# there and a developer wants to watch it finish.
hooks_log="${TMPDIR:-/tmp}/agaric-setup-hooks.log"
if [ "${CLAUDE_CODE_REMOTE:-}" = "true" ] && command -v setsid >/dev/null 2>&1; then
  echo "Provisioning the prek hook toolchain in the background (log: ${hooks_log})…"
  echo "  Watch with: tail -f ${hooks_log}"
  echo "  Git hooks become active once it logs 'git hooks wired'; until then commits"
  echo "  still work (those checks run in CI). Re-run scripts/setup-hooks.sh to fill gaps."
  setsid bash scripts/setup-hooks.sh </dev/null >"${hooks_log}" 2>&1 &
  disown 2>/dev/null || true
else
  bash scripts/setup-hooks.sh || echo "warning: hook toolchain setup skipped — run scripts/setup-hooks.sh before committing"
fi

# --- Linux system packages (opt-in, privileged) -----------------------------
# System packages are the sole intentionally-privileged part of bootstrap, so
# they remain an explicit opt-in (#3556). The remote SessionStart hook passes
# the flag on a disposable VM; local/manual setup — `npm run setup`,
# `just setup`, a bare `bash scripts/setup.sh` — never does, and retains the
# long-standing warn-only contract. Failure here must not strand the
# Node/.env/dev-DB setup that is still useful, but it is carried into the final
# Ready-except summary instead of being hidden.
#
# Dispatched HERE — after BOTH the fast Node/npm-ci/.env/dev-DB critical path
# AND the setsid launch of the hook-toolchain install above, not at the top of
# the script and not between those two. Nothing in either of those precedes
# this on the system packages: the sole consumer of $system_deps_problem /
# $system_deps_status is the Rust preflight below (rust_problems collection
# and the pkg-config webkit gate), both well after this point, and the setsid
# launch above reads neither variable — it only needs `setsid`/`bash` on PATH.
# So this synchronous, potentially slow apt call can sit after the detached
# launch without anything between them going stale.
#
# This placement matters because the two are coupled the other way around
# under the ~600s SessionStart budget this script operates under (see the
# hook-toolchain comment above): the detached setsid launch is what lets the
# SLOW hook-toolchain install escape that budget by running in the
# background. If the (synchronous, network-bound) apt dispatch sat ahead of
# that launch, its own duration would eat into the same budget before the
# detached process ever got a chance to start — re-coupling the hook install
# to apt's latency instead of decoupling it. Dispatching apt after the launch
# means the background hook install is already underway, running concurrently
# with apt, by the time apt's (possibly slow) network round-trip begins
# (#3629 review).
system_deps_problem=''
system_deps_status=0
if [ "$install_system_deps" = true ]; then
  bash scripts/setup-system-deps.sh || system_deps_status=$?
  if [ "$system_deps_status" -eq 42 ]; then
    # setup-system-deps.sh's own classification: exit 42 means only patchelf
    # (bundle-time) and/or mold (the linker) failed to install; the
    # compile/test package set is confirmed present. Don't repeat the "will
    # not compile or test" claim over packages the build does not need
    # (#3629 review).
    #
    # This is deliberately NOT 2: bash itself exits 2 on ITS OWN syntax
    # errors, so a future parse error in setup-system-deps.sh would (under
    # the old sentinel) be misread right here as "patchelf-only, compile/test
    # set confirmed intact" — a false all-clear. 42 is a status
    # setup-system-deps.sh alone ever returns; any other nonzero value
    # (including bash's 2, a not-found 127, a not-executable 126, or a
    # signal's 128+n) falls through to the `elif` below and is treated as
    # the generic, fail-loud "may not compile or test" case, which is the
    # correct outcome when this script cannot vouch for the compile/test set
    # at all — see setup-system-deps.sh's own comment on the sentinel choice.
    system_deps_problem='patchelf (bundling only) and/or mold (the linker; builds fall back to the default linker) could not be installed automatically (see the warning earlier in this log) — install them by hand, then re-run scripts/setup.sh; the Rust workspace will still compile and test without them. See docs/BUILD.md'
  elif [ "$system_deps_status" -ne 0 ]; then
    system_deps_problem='Linux build/test system dependencies could not be installed automatically (see the warning earlier in this log) — install them by hand, then re-run scripts/setup.sh; the Rust workspace will not compile or test until they are present. See docs/BUILD.md'
  fi
fi

# --- Rust link-speed: auto-wire mold (Linux, best-effort) -------------------
# The link step is the long pole of incremental Rust compiles on this codebase
# (see docs/BUILD.md → "Speed up Rust builds"); mold is the project linker (CI
# uses it too), lld only when mold is not installed. The logic is shared with
# scripts/seed-worktree.sh, because the config it writes is gitignored and so
# absent from every worktree. Runs after the system-deps step so a mold it just
# installed is the one wired.
# shellcheck source=lib/fast-linker.sh
. scripts/lib/fast-linker.sh
ensure_fast_linker || echo "warning: fast-linker auto-wire skipped (non-fatal)"

# --- Rust-side preflight (advisory, best-effort) ----------------------------
# Everything above verifies the NODE toolchain end-to-end, but this script
# used to end with an unconditional "Ready. Run: cargo tauri dev" without
# having checked the Rust side at all — a box missing rustc/cargo, tauri-cli,
# or (on Linux) the system webkit2gtk dev libs got the exact same all-clear as
# a fully ready one, and the developer's first `cargo tauri dev` failed with a
# far less actionable error than a preflight note would have given (#2950).
#
# Advisory only, matching this script's existing tolerance: never exit
# non-zero over a missing Rust tool (rustup / tauri-cli installs and system
# package managers are handled by the developer or scripts/setup-hooks.sh, not
# here) — just collect problems and fold them into the final summary, mirroring
# the warn-and-collect `MISSING:` pattern in scripts/setup-hooks.sh.
rust_problems=()

if [ -n "$system_deps_problem" ]; then
  rust_problems+=("$system_deps_problem")
fi

if ! command -v rustc >/dev/null 2>&1 || ! command -v cargo >/dev/null 2>&1; then
  rust_problems+=("rustc/cargo not found — install via https://rustup.rs, then re-run scripts/setup.sh")
else
  # rust-toolchain.toml pins an exact channel (e.g. `channel = "1.95.0"`); note
  # (don't fail on) a mismatch — rustup auto-selects the pinned toolchain
  # per-directory via that file, so an out-of-date DEFAULT toolchain usually
  # self-heals on the first cargo invocation in this repo, but a stale rustup
  # install (missing the pinned version entirely) will not.
  pinned_channel="$(sed -n 's/^channel *= *"\(.*\)"/\1/p' rust-toolchain.toml 2>/dev/null | head -1)"
  have_rustc_version="$(rustc --version 2>/dev/null | awk '{print $2}')"
  if [ -n "$pinned_channel" ] && [ -n "$have_rustc_version" ] && [ "$have_rustc_version" != "$pinned_channel" ]; then
    echo "note: active rustc ${have_rustc_version} differs from the ${pinned_channel} pin in rust-toolchain.toml — rustup should auto-select the pinned toolchain for this repo; if a build still picks the wrong one, run 'rustup toolchain install ${pinned_channel}'."
  elif command -v rustup >/dev/null 2>&1 && ! rust_check="$(bash scripts/pins.sh verify-rust "$pinned_channel" 2>&1)"; then
    rust_problems+=("$rust_check")
  fi
fi

if command -v cargo >/dev/null 2>&1; then
  if ! cargo tauri --version >/dev/null 2>&1 && ! command -v cargo-tauri >/dev/null 2>&1; then
    rust_problems+=("cargo-tauri not found — install with 'cargo install tauri-cli --locked', or run 'npx tauri dev' instead of 'cargo tauri dev'")
  fi
fi

# Gate: skip only when the apt attempt genuinely could have left the
# compile/test set incomplete (status 1, or never ran, or any other nonzero
# status) — NOT for status 42, where setup-system-deps.sh already confirmed
# the compile/test set installed and only patchelf and/or mold failed. A
# blanket "any system_deps_problem -> skip" (the pre-#3629-review behaviour)
# wrongly suppressed this probe — the only other consumer of the system
# packages — over a patchelf-only miss that has nothing to do with webkit.
if [ "$(uname -s)" = "Linux" ] && { [ "$system_deps_status" -eq 0 ] || [ "$system_deps_status" -eq 42 ]; }; then
  # Package name vs. pkg-config module name mismatch: apt ships this as
  # `libwebkit2gtk-4.1-dev` (see docs/BUILD.md), but the .pc file it installs
  # is `webkit2gtk-4.1.pc` — no `lib` prefix. Verified against a box with the
  # apt package installed: `pkg-config --exists libwebkit2gtk-4.1` (with the
  # `lib` prefix) falsely reports missing; `webkit2gtk-4.1` is the real module
  # name and correctly reports present.
  #
  # Wording (#3556): this used to end "…before running the Tauri app", which
  # understates the impact and invites a session to skip it. The missing
  # headers make `gdk-sys` (via `wry`) fail to configure, so the crate does not
  # COMPILE — `cargo check --all-targets` and `cargo nextest` fail, and with
  # them the whole pre-push gate. Say that, and keep a copy-pasteable command.
  if ! command -v pkg-config >/dev/null 2>&1; then
    rust_problems+=("pkg-config not found — it and the Linux WebKit/GTK development headers are required to build and test the Rust workspace, not just to run the app: cargo check/nextest fail without them. See docs/BUILD.md")
  elif ! pkg-config --exists webkit2gtk-4.1 2>/dev/null; then
    rust_problems+=("libwebkit2gtk-4.1 (system webkit) not found via pkg-config — the WebKit/GTK development headers are required to build and test the Rust workspace, not just to run the app: cargo check/nextest fail without them. Install with 'sudo apt-get install libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev patchelf' (see docs/BUILD.md)")
  fi
fi

if [ "${#rust_problems[@]}" -eq 0 ]; then
  echo "Ready. Run: cargo tauri dev"
else
  echo "Ready except:"
  for p in "${rust_problems[@]}"; do
    echo "  - $p"
  done
fi
