<!-- markdownlint-disable MD060 -->
# Build & Release

Everything you need to build, test, and release Agaric. Self-contained.

## TL;DR

```bash
bash scripts/setup.sh                    # ONE command: Node + deps + .env + dev DB + prek hook toolchain
cargo tauri dev                          # run the app
prek run --all-files                     # every pre-commit-stage hook, whole tree (or: just check); not all of CI
```

**`scripts/setup.sh` is the single canonical dev-environment setup — run it and it handles the repository-managed toolchain.** `npm run setup` and `just setup` are exact aliases for it (use whichever you have). It is idempotent, so re-run it any time. It provisions the Node version pinned in [`.nvmrc`](../.nvmrc) via `nvm` when your active `node` does not satisfy the `engines.node` range, runs `npm ci`, copies `src-tauri/.env.example` to the gitignored `.env` beside it (sqlx reads `DATABASE_URL` at compile time), seeds the sidecar placeholder, provisions the local dev DB via `scripts/setup-dev-db.sh`, and installs the prek hook toolchain via `scripts/setup-hooks.sh` (see [Hook toolchain](#hook-toolchain) below). System package installation stays opt-in so normal local setup never invokes a privileged package manager; Claude's remote hook supplies `--install-system-deps` on its disposable Linux VM. The sidecar placeholder is also re-run automatically by `beforeDevCommand`, so `cargo tauri dev` needs no manual prep step after the platform prerequisites are present. On Claude's cloud VMs setup runs automatically — see [Claude Code on the web](#claude-code-on-the-web).

Tests: `npx vitest run` (frontend), `cd src-tauri && cargo nextest run --workspace` (backend; `--workspace` is mandatory, see AGENTS.md), `npx playwright test` (e2e), `cargo bench --features test-util --bench interactive_slo` (warm latency mean-budget gate).

## After-clone setup

Run `bash scripts/setup.sh` (or its aliases `npm run setup` / `just setup`) to provision the Node/npm/`.env`/dev-DB/hook-toolchain side of a fresh clone. It does **not** install a Rust toolchain, the `cargo-tauri` binary, or privileged system packages by default — those are separate prerequisites (see the platform sections below, and [Hook toolchain](#hook-toolchain) for `cargo-tauri` specifically). `--install-system-deps` is reserved for an explicitly disposable Debian/Ubuntu environment; the committed remote SessionStart hook uses it, while local setup remains warn-only. The steps that actually gate a fresh clone are:

0. **Node** — `engines.node` is `^22.23.4 || ^24.22.1 || >=26.12.1`; a mismatched `node` makes `npm ci` abort with `EBADENGINE` (`.npmrc` sets `engine-strict=true`). That range is **derived**, not chosen: it is the intersection of the `engines.node` declared by every installed dependency, where the `@wdio/*` packages set the floor of each line and `@babel/*` (`^22.18.0 || >=24.11.0`) excludes Node 23 — so re-derive it when those move rather than widening it by hand. `.nvmrc` pins the exact Node 24 release every CI job and this script install, a stricter choice than the floor. The script provisions the pinned version via `nvm` (Node from `nodejs.org`, both it and `raw.githubusercontent.com` for `nvm.sh` reachable over plain HTTPS — never `git clone`, so it works inside repo-scoped sandboxes too) when your active `node` doesn't satisfy the range, and leaves it as the `nvm` default. Already on a satisfying Node? It's a no-op.
1. **npm 12 or higher** — `engines.npm` is `>=12.0.0` and `packageManager` pins the exact npm; `.npmrc`'s `engine-strict=true` makes `npm ci` / `npm install` refuse an older npm (`EBADENGINE`). No Node release bundles npm 12 yet, so install it explicitly: `scripts/setup.sh` does it for you (`scripts/require-npm.sh --install`, which has the pinned npm install itself into the active Node's prefix before `npm ci`); by hand, run `bash scripts/require-npm.sh --install` (a plain `npm install -g npm@12` run by npm 10 crashes halfway). `npm run …` is not engine-gated, so the `just` recipes that run npm, the pre-push verify and `scripts/release.sh` call `scripts/require-npm.sh` and stop with that fix instead of running on an older npm. CI installs the same pin through [`.github/actions/setup-node`](../.github/actions/setup-node/action.yml). Why: npm 12 blocks dependency lifecycle scripts unless the root `allowScripts` policy allows them, and sets `allow-git` and `allow-remote` to `none` by default ([npm 12.0.0 release notes](https://github.com/npm/cli/releases/tag/v12.0.0)).
2. `npm ci` — frontend deps.
3. `cp src-tauri/.env.example src-tauri/.env` — sqlx reads `DATABASE_URL` from here at compile time (offline mode uses `.sqlx/` cache, but the env file must exist). Skipping this is the classic fresh-clone compile failure.

`scripts/setup.sh` does all of the above, then provisions the dev DB (`scripts/setup-dev-db.sh`) so pre-push Rust checks pass, and installs the hook toolchain (`scripts/setup-hooks.sh`, below). Playwright's chromium is fetched best-effort (e2e isn't needed to build or commit, and the step is skipped when `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`, as on the cloud VMs). It also seeds the `agaric-mcp` sidecar placeholder — but you do not need to run `node scripts/prepare-external-bins.mjs --placeholder-only` by hand, because `beforeDevCommand` in `src-tauri/tauri.conf.json` re-runs it on every `cargo tauri dev`. The real sidecar is produced later by `cargo build --bin agaric-mcp`; the placeholder just unblocks the chicken-and-egg first compile.

### Claude Code on the web

On [Claude Code on the web](https://code.claude.com/docs/en/claude-code-on-the-web) the dev environment bootstraps **automatically**: the repo ships a `SessionStart` hook ([`.claude/hooks/session-start.sh`](../.claude/hooks/session-start.sh)) that runs `scripts/setup.sh --install-system-deps` whenever `CLAUDE_CODE_REMOTE=true`, so a fresh Debian/Ubuntu cloud session installs the native WebKit/GTK build libraries and lands build-, test-, and commit-ready with no manual step. The privileged step is noninteractive and best-effort: it runs only when packages are missing, uses root or passwordless `sudo -n`, and leaves an actionable `Ready except` summary rather than hiding a privilege/network failure. Nothing to configure — it's part of the clone.

A few specifics for that environment:

- **Node.** The cloud VMs ship Node 20/21/22 by default, and none of them satisfies `engines.node` — `scripts/setup.sh` provisions the `.nvmrc` Node on startup, so you don't have to.
- **Linux system packages.** The remote-only opt-in installs the six native packages used by CI's Rust compile/test lane in [`_validate.yml`](../.github/workflows/_validate.yml) — `libwebkit2gtk-4.1-dev`, `libgtk-3-dev`, `libssl-dev`, `librsvg2-dev`, `libsoup-3.0-dev`, `pkg-config` — plus `patchelf`, which is bundle-time only but cheap and keeps `cargo tauri build` working in the same sandbox. It also installs `mold`, the project linker that `ensure_fast_linker` wires (see [Speed up Rust builds](#speed-up-rust-builds-linux)); like `patchelf`, a miss of only `mold` does not stop compiling or testing. It deliberately excludes `libayatana-appindicator3-dev` (bundling only). An already-provisioned VM performs no apt or network call.
- **Faster startup (optional).** `SessionStart` hooks run on every session and aren't filesystem-cached. For the quickest starts you can *also* paste `bash scripts/setup.sh --install-system-deps` into your environment's **Setup script** field in the web UI: setup scripts run once and Anthropic snapshots the result, so the system and heavy cargo-tool installs land in the cache instead of re-running each session. The committed hook still guarantees bootstrap even if you skip this.
- **Network.** `npm ci`, `nvm install` (`nodejs.org`), and `nvm.sh` (`raw.githubusercontent.com`) all use hosts on the default **Trusted** allowlist, so bootstrap works at every network-access level. Only `git clone` of third-party repos is blocked — the GitHub git proxy scopes the credential to this repo, independent of the network level.
- **Git hooks.** `scripts/setup-hooks.sh` runs in the background (log: `/tmp/agaric-setup-hooks.log`) and wires the git hooks as soon as the pre-commit-stage tools are installed, before the pre-push-only ones (`cargo-nextest`, `lychee`, `sqlx-cli`). Until it logs `git hooks wired`, commits run no hooks and CI's `lint` job is the first check. If `cargo-nextest` or `just` is still missing when you need it, run `bash scripts/setup-hooks.sh` in the foreground: a fallback to `cargo test` races its threads on the migrated test template (`table _sqlx_migrations already exists`). If prek cannot clone the two hooks it builds from upstream repos (`gitleaks`, `actionlint`), the script leaves the hooks unwired and says so in the log.

### Cloud container: disk, memory, tools

- **Disk.** The SessionStart hook sets `CARGO_INCREMENTAL=0` and `CARGO_PROFILE_DEV_DEBUG=0` for the whole session: incremental state and the per-object debug files are what fill the allowance, and a disk-full `cargo mutants` run counts its mutants as unviable, not caught. Every worktree still builds its own `target/`: check `df -h` before a full run, and delete finished worktrees' `target/`. "linking with `cc` failed" mid-build usually means ENOSPC, not a broken toolchain.
- **Never share a target dir between worktrees**, through `CARGO_TARGET_DIR`, a symlinked `target` or a hard-link copy (`cp -al`: cargo rewrites fingerprint files in place), not even one build at a time. Workspace crates get the same artifact names in every checkout, so one tree takes another's artifacts as fresh and builds or tests the wrong source. Recovery: `cargo clean -p` every workspace member in the shared dir, and re-run every gate that went through it.
- **Memory.** One cargo process at a time: the heavy recipes queue on `scripts/heavy-lock.sh`.

- **Playwright's browser.** `playwright.config.ts` falls back to the container's older Chromium. Pixel-measuring specs (`diagram-legibility`, `block-line-break`) can fail on that older build on clean `main` too: compare against `main` before chasing one.
- **The real-binary lane** runs here: [`e2e-tauri/AGENTS.md` § Running](../e2e-tauri/AGENTS.md#running) has the install and the build to run first. `sync-two-device` › "Settings shows this device's sync address" fails on clean `main`: the container's only interface is no LAN address to the bind policy, so the daemon binds loopback.
- **`just pins-stale`** gets 401 or 403 from `api.github.com` for every `github:` row; read the weekly `stale-pins` run instead.

### Hook toolchain

Nearly every hook in `prek.toml` is `language = "system"` — it shells out to a binary that must already be on PATH, or your first `git commit` aborts. `scripts/setup-hooks.sh` (run by `npm run setup` / `just install-hooks`) installs that toolchain, mirroring CI's install set in `.github/workflows/_validate.yml` so the local gate matches CI:

- **Pinned tools**, each through `bash scripts/pins.sh install <pin>` at its version and sha256 in `pins.txt`: `just`, `cargo-deny`, `cargo-machete`, `sqruff`, `typos-cli`, `taplo-cli`, `prek`, `zizmor`, `shellcheck`, `shfmt`, `cargo-nextest` and `lychee` as upstream's release binary, and `sqlx-cli` compiled from its crate, which takes a minute or two. They go to `~/.cargo/bin`, whatever copy `apt` or `brew` installed elsewhere, so that directory has to come first on your PATH, where rustup puts it. There is no fallback: a download that fails or does not match its sha256 says so, and so does a platform upstream has no build for (`cargo-deny` on an Intel Mac). `shfmt` reads its options from `.editorconfig`.
- **Platform package manager** (`brew` on macOS, `apt`/`dnf`/`pacman` on Linux): `go` — prek *builds* two hooks from pinned upstream repos rather than calling a host binary (`gitleaks` and `actionlint`).
- **npm devDependencies** (already installed by `npm ci`): `oxlint`, `oxfmt`, `knip`, `markdownlint-cli2`.

The script is best-effort and idempotent: tools already on PATH are skipped (a pinned tool only at its pinned version), and anything it can't auto-install on your platform prints a manual hint instead of failing (a partial toolchain still builds and runs the app — you just can't commit until the gap is filled). It runs `prek install` to wire the git hooks once the pre-commit-stage tools are in, then installs the pre-push-only ones. Re-run it any time to fill gaps.

## Prerequisites by platform

### Linux

Install what CI installs (the apt list of `scripts/in-jammy.sh`, the container CI bundles in, is authoritative — `libayatana-appindicator3-dev`, `patchelf` and the `gstreamer1.0-*` packages are needed only for bundling):

```bash
sudo apt install -y \
  libwebkit2gtk-4.1-dev libgtk-3-dev libsoup-3.0-dev \
  librsvg2-dev libssl-dev pkg-config \
  libayatana-appindicator3-dev patchelf \
  gstreamer1.0-plugins-base gstreamer1.0-plugins-good gstreamer1.0-pipewire gstreamer1.0-gl
```

The tray icon needs no library: Tauri's `linux-ksni` feature puts it on the session bus (StatusNotifierItem). `tauri build` does not look at that feature. For any app with a tray icon it wants `libayatana-appindicator3-dev` or `libappindicator3-dev` on the build machine, makes the `.deb` depend on that library and copies it into the AppImage. Install the first: Debian no longer ships `libappindicator3-1`, so a `.deb` that names it does not install there.

WebKitGTK captures the camera and microphone through GStreamer plugins. The AppImage carries its own: `bundle.linux.appimage.bundleMediaFramework` copies the build machine's plugin directory into it, so the build machine needs the `gstreamer1.0-*` packages above, and CI fails an AppImage without the capture plugins (`scripts/check-appimage-media-plugins.sh`, #5718). The `.deb` uses the host's plugins: its WebKitGTK dependency brings `gstreamer1.0-plugins-base` and `gstreamer1.0-plugins-good`, but WebKitGTK finds cameras through PipeWire, so the camera also needs `gstreamer1.0-pipewire`, which the `.deb` does not declare.

Plus Node 24 (see `.nvmrc`) and the Rust toolchain pinned in [`rust-toolchain.toml`](../rust-toolchain.toml) — `rustup` picks the pin up automatically inside the repo. The crates' `rust-version` is older (`src-tauri/Cargo.toml` says why).

The canonical quickstart used throughout this repo — `scripts/setup.sh` and the `justfile` — invokes `cargo tauri dev` / `cargo tauri build`. That dispatches to a `cargo-tauri` binary, which `npm ci` does **not** provide, so install it with `cargo install tauri-cli --locked`. Keep it in step with the pinned `@tauri-apps/cli` devDependency (see `package.json` for the current pin) so the Rust and JS CLIs stay on the same Tauri stack ([AGENTS.md § coupled dependency stacks](../AGENTS.md)). The `npm ci`-installed `@tauri-apps/cli` also exposes an equivalent `npx tauri …` if you prefer to avoid the extra cargo install; `ci.yml`'s bundle builds use it.

### Windows

WebView2 runtime ships with Windows 11. On older builds, install it from Microsoft. Visual Studio Build Tools provide the MSVC toolchain. See [Tauri's Windows prereqs](https://v2.tauri.app/start/prerequisites/) for the canonical list.

### macOS

Xcode Command Line Tools (`xcode-select --install`). The rest installs via `brew install rustup node`. WebView is system-provided.

### Android

**One command:** `just setup-android` (or `bash scripts/setup-android.sh`) installs everything below that is missing and skips what is present. It reads the SDK package versions from `pins.txt` and the Rust targets from the `android-build` job in `.github/workflows/ci.yml`, so it cannot drift from CI. It checks Java 17 and the SDK (it never downloads Google's command-line tools; with no SDK it tells you where to get them), installs the SDK packages and the `spike_test` AVD, adds the Rust targets, and prints the `ANDROID_HOME` / `ANDROID_NDK_HOME` / `NDK_HOME` lines for your shell profile (it does not edit the profile). `--check` reports what it would do and changes nothing. `--init-project` also regenerates `src-tauri/gen/android` (`cargo tauri android init`, then `scripts/patch-android-build.sh`); it is opt-in because it wipes untracked files under that directory. The manual steps follow.

- Android SDK (cmdline-tools, platform-tools, build-tools).
- Android NDK r27 (any 27.x patch; CI pins a specific build but local can float).
- JDK 17.
- Rust targets: `rustup target add aarch64-linux-android x86_64-linux-android` (32-bit ABIs are intentionally not supported).

Set `ANDROID_HOME` / `ANDROID_NDK_HOME` per Tauri's [Android setup](https://v2.tauri.app/start/prerequisites/#android).

`sdkmanager` is now a deprecated wrapper around the `android` CLI, whose first run downloads it to `~/.android/bin` and hangs silently meanwhile. Package names take slashes, licenses need no separate step, and the platform, build-tools and NDK versions are the `android-platform`, `android-build-tools` and `android-ndk` pins in `pins.txt` (`bash scripts/pins.sh version android-ndk`):

```bash
android sdk install platform-tools platforms/android-37.0 "build-tools/$(bash scripts/pins.sh version android-build-tools)" \
  "ndk/$(bash scripts/pins.sh version android-ndk)" \
  emulator system-images/android-37.0/google_apis/x86_64
avdmanager create avd -n spike_test -k "system-images;android-37.0;google_apis;x86_64"
```

`android emulator create` can neither name the AVD nor pick its image, so the `spike_test` AVD that [AGENTS.md § Android](../AGENTS.md#android) launches comes from `avdmanager`.

**Gradle dependency verification.** The tracked `src-tauri/gen/android/gradle/verification-metadata.xml` holds the sha256 of every Gradle dependency, and Gradle refuses an artifact that does not match. After a Tauri, Tauri-plugin or Android toolchain bump, CI's Android build fails with `Dependency verification failed`. On a pull request from this repository CI then regenerates the file itself and the `gradle-verification-commit` workflow commits it to the branch with a PR comment; review the hash diff, then reopen the PR or push to run CI against it. To regenerate by hand: build once (`npm run tauri -- android build --target x86_64 --debug`, which may stop at that same failure), then run `just update-gradle-verification` and commit the file with `git add -f`.

**Do not commit the build's change to `AndroidManifest.xml`.** An Android build has `tauri-plugin-deep-link` write a `DEEP LINK PLUGIN` block into the tracked manifest. Agaric declares no deep link for Android, so the block is empty: `git restore src-tauri/gen/android/app/src/main/AndroidManifest.xml` drops it.

### Developer tools (prek hook host-binaries)

The [`prek`](https://github.com/j178/prek) hooks shell out to host-installed binaries, so a fresh contributor who runs them without the toolchain hits hook-by-hook `command not found`. `bash scripts/setup-hooks.sh` installs the whole set — see [Hook toolchain](#hook-toolchain) above for what it covers and how to fill gaps by hand. `prek.toml` is the source of truth: each hook's exact `entry` and any install hint live there.

These local hooks are **optional**: if you cannot install them, open your PR anyway — CI runs the same gate via `.github/workflows/_validate.yml` (see [`CONTRIBUTING.md`](../CONTRIBUTING.md#bootstrap)).

### Code navigation in Claude Code

`.claude/marketplace` holds two language-server plugins, which give Claude Code go-to-definition and find-references in a terminal session (a cloud session starts neither):

- `tsc-lsp`, on by default: TypeScript's own server, from `node_modules`.
- `rust-analyzer-lsp`, off by default: the `rust-analyzer` that `rust-toolchain.toml` pins. It holds about 4 GB from the first Rust file a session touches, beside whatever cargo is building. To turn it on for yourself, put `{"enabledPlugins": {"rust-analyzer-lsp@agaric": true}}` in `.claude/settings.local.json`.

`rust-analyzer-lsp` runs no cargo check, build script or proc macro, so it never builds, writes to `target/` or waits on `scripts/heavy-lock.sh`. The price is that it reports no diagnostics (use `just clippy`), does not see code a macro generates, and misses references in the arguments of a macro like `sqlx::query!`: grep for those too. It covers the `src-tauri` workspace, not `src-tauri/fuzz`: grep that.

## Development

```bash
cargo tauri dev              # full app with hot reload
npm run dev                  # browser-only fallback (uses tauri-mock for IPC)
cargo tauri android dev --target x86_64   # Android emulator
```

### When to use which loop

| Loop | Wall time / edit | Use it for |
| --- | --- | --- |
| `npm run dev` (Vite HMR) | ~50 ms | Pure UI work: component layout, styles, copy, interactions wired through `tauri-mock`. |
| `cargo tauri dev` | Rust rebuild per Rust edit, ~50 ms (frontend edit) | Anything that hits real backend behaviour: sync, search, materializer, command handlers, sqlx queries, capability permissions. |
| `cargo tauri android dev --target x86_64` | minutes (cold), ~20 s (incremental) | Mobile-specific layout, touch gestures, Android-only IPC paths, keystore-signed builds. |

`cargo tauri dev` opens the real vault, because nothing sets `AGARIC_DATA_DIR`; export it to a scratch directory first when the session writes data you want to keep out of the vault. Its `beforeDevCommand` typechecks on every launch, so a type error stops the window from opening.

To iterate a frontend change against the real backend without a Rust relink, run the debug binary (plain cargo does not enable `tauri/custom-protocol`, so it loads `devUrl`, `http://localhost:5173`) against `npm run build && npx vite preview --port 5173 --strictPort`. The origin differs from the embedded build, which changes the CSP and the image, camera and attachment behaviour, so the final run uses the embedded binary.

The browser fallback covers most frontend work — every Tauri IPC is mocked via `src/lib/tauri-mock/`. Some space-scoping and live sync flows are stubbed there; for those, run the full app. The Rust loop on every UI tweak is otherwise the long pole of the dev cycle and worth avoiding.

### Backend iteration with `bacon`

For Rust-only edits, a continuously-running `cargo check` tightens the loop further than ad-hoc invocations:

```sh
cargo install bacon --locked
bacon                       # default: cargo check, re-runs on save
```

Keep a `bacon` window open next to the editor. Defaults are sensible; optional `bacon.toml` wires up custom jobs (clippy, nextest, …). No project-side config needed.

### Speed up Rust builds (Linux)

The link step is the long pole of incremental Rust compiles on this codebase, not codegen. Two things address that, and **`scripts/setup.sh` wires both automatically**:

1. **The mold linker.** `mold` is the project linker, as in CI. `setup.sh` (and `seed-worktree.sh` for a `git worktree add` checkout, whose gitignored `.cargo/config.toml` is otherwise absent) writes `.cargo/config.toml` on a Linux host, selecting `mold`; it falls back to `lld` only when mold is not installed. Install mold first:

   ```sh
   sudo apt install mold        # Debian/Ubuntu (mold has been in main since 22.04)
   # then re-run: bash scripts/setup.sh   (or: cp .cargo/config.toml.example .cargo/config.toml)
   ```

   With neither linker installed, nothing is wired and the default linker is used; a hand-written config naming a missing linker errors clearly (`cannot find -fuse-ld=…`) rather than failing silently.

2. **`split-debuginfo = "unpacked"`** (committed in `[profile.dev]`, `src-tauri/Cargo.toml`). Leaves DWARF beside the object files instead of packing it into the linked artifact, so the linker copies far fewer bytes — complementary to the fast linker. First-party debuggability and runtime are unchanged; the dev profile never ships.

Incremental `cargo check` is unaffected by the linker choice (check doesn't link); the win is on incremental builds and tests that relink.

**sccache (trial, #6560).** `bash scripts/seed-worktree.sh --sccache` routes a newly seeded worktree's rustc through [sccache](https://github.com/mozilla/sccache), so its first build reuses the dependency builds of other worktrees seeded the same way; the workspace's own crates and what depends on them still compile, because their paths differ per worktree. It needs `sccache` on PATH, writes only into a `.cargo/config.toml` that run creates, and turns incremental compilation off there (sccache cannot cache an incremental build), which makes `target/` smaller and a rebuild after an edit slower. Delete the `[build]` block to go back.

The active `.cargo/config.toml` is gitignored, so it never leaks into the tree — only the `.example` is tracked, and `setup.sh` and `seed-worktree.sh` never overwrite an existing file (a manual override wins). An unconditional `[target.…] rustflags` would break a fresh clone that hasn't installed the linker, which is why it's generated rather than committed. **Linux-only**: they only wire the Linux host triple, so macOS/Windows and Android cross-builds are untouched. Safe to delete any time.

## Testing

```bash
npx vitest run                                   # frontend
cd src-tauri && cargo nextest run --workspace    # backend (bare form is package-scoped only)
npx playwright test                              # e2e (chromium)
PW_PORT=5557 npx playwright test                 # e2e on its own port: one per git worktree, so each tests its own bundle
npx vitest --changed origin/main                 # while iterating: the tests the branch can reach, committed or not
just test-be -E 'test(name)'                     # one backend test, `--workspace` kept (args go to nextest)
just test-be-related                             # tests of the crates your uncommitted work touches (`--dry` previews)
just test-fe-related                             # vitest tests your uncommitted work can reach (`--dry` previews)
just check-fe                                    # typecheck, oxlint, then `just test-fe-related`
just check-be                                    # cargo fmt --check, `just clippy`, then `just test-be-related`
just test-fe src/lib/foo.test.ts                 # one frontend file (args go to vitest)
just test-doc                                    # Rust doc-tests: nextest does not run them (`just test` does)
just clippy                                      # clippy as CI runs it: --workspace --all-targets -D warnings
just test-be-release                             # backend under RELEASE semantics (#4677)
cargo bench --features test-util --bench interactive_slo  # warm latency mean budgets at 100K blocks
```

- **`just test-be-related`** runs `scripts/test-related-rust.sh --worktree`. It maps each
  staged, unstaged or untracked file to the workspace crate that owns it and runs
  `cargo nextest run --workspace -E 'rdeps(=<crate>) + …'`: that crate's tests, those of
  every crate depending on it, and the few tests that read its source files as data.
  `src-tauri/{src,tests,benches}/**`, `build.rs` and any other `src-tauri/` file outside a
  member crate belong to `agaric`, as do `conformance/**` and `src/lib/bindings.ts`, which
  its tests read. Migrations, a `Cargo.toml` or `Cargo.lock`, `src-tauri/.config/nextest.toml`
  and its setup scripts, and `rust-toolchain.toml` run the full suite. The diff is against
  `HEAD`; pass `--range origin/main...HEAD` to cover a branch's commits too. Pre-push
  Phase D runs the same selection over the push range, only when the push changes Rust.

- **`just test-be-release`** runs the backend suite with `debug_assertions` OFF and
  `overflow-checks` ON, via `[profile.release-test]`. Use it after promoting a
  `debug_assert!` to `assert!` or auditing arithmetic on a trust boundary: the dev profile
  keeps assertions the shipped binary drops, so it cannot show whether the check survives
  release. Needs the sqlx dev DB (`just setup-db`), same as `just test-be`. Slower, and not
  a per-change gate. Why `[profile.release]` itself cannot run tests is documented on the
  profile in `src-tauri/Cargo.toml` (#4677).

- **Frontend** tests use Vitest + happy-dom (default; some files opt into jsdom) + `@testing-library/react`. Every component test must include an `axe(container)` audit (enforced by the `axe-presence` prek hook).
- **Backend** tests use `cargo-nextest` with insta snapshots. Materializer tests use the `test_pool()` + `TempDir` fixture; multi-thread runtime is `#[tokio::test(flavor = "multi_thread", worker_threads = 2)]`. Snapshot updates: `cargo insta review`.
- **E2E** specs cover smoke flows, editor lifecycle, keyboard navigation, sync round-trip, and view dispatches. Specs live in `e2e/`. The real-backend lane (`e2e-tauri/`) also needs WebKitGTK's driver, Xvfb, D-Bus and a window manager; its recipe is in [`e2e-tauri/AGENTS.md`](../e2e-tauri/AGENTS.md#running).
- **Bench gates**: the product target is ≤200 ms p95 for interactive commands at 100K blocks; `interactive_slo` supports it by enforcing an accumulated mean against the per-command budgets defined in that bench, not by measuring per-call p95. It runs warm in the scheduled `bench-slo` lane. The sharded `bench-smoke` lane **smoke-runs every non-SLO bench once** (`--test`) so a drifted seed/fixture fails CI instead of rotting silently (#978 — validates fixtures, not perf); `interactive_slo` is deliberately excluded because cold `--test` timings can trip its budgets falsely. Run either lane by dispatching `scheduled-deep-checks.yml` rather than building the release bench graph locally; see `src-tauri/benches/AGENTS.md`.

### Mutation testing (weekly)

```bash
npm run mutation                             # every module
npm run mutation -- tokenize filters-model   # only named modules
npm run mutation -- --group 2/4              # group 2 of 4, modules dealt round-robin
```

[StrykerJS](https://stryker-mutator.io/) mutation testing over the frontend modules `stryker.modules.mjs` lists. It mutates each source line (flip a `&&` to `||`, drop a branch, swap a string literal, …) and checks whether the test suite notices; a "survived" mutant is a gap in assertion *strength*, not line coverage.

`stryker.vitest.config.mjs` carries a shim that widens the runner's per-mutant test filter, which on vitest 5 matched nothing and reported every mutant survived; delete it once [stryker-js#6214](https://github.com/stryker-mutator/stryker-js/pull/6214) ships and the two Stryker packages move past it.

Each module runs in its own Stryker invocation, scoped to run ONLY that module's own test file(s) — `stryker.modules.mjs` holds the mapping, and `stryker.config.mjs` / `stryker.vitest.config.mjs` explain why (vitest's default "related" test-selection resolves through barrel re-exports like `search-query/index.ts` and drags in unrelated component tests). Reports land in `reports/mutation/<module>/mutation.html` (gitignored).

The module set is chosen by RISK: code that reorders or renumbers the user's blocks, parses untrusted input, or rewrites text. Presentational code is not enrolled. Every candidate is measured before enrolment (mutant count from `npx stryker run --dryRunOnly`, wall-clock and survivors from a real single-module run), and the modules measured and *rejected* are listed, with their numbers and the reason, at the bottom of `stryker.modules.mjs`. Read that list before adding one more.

A module may set `setup: true` to load `src/test-setup.ts` (needed by anything tested through the global Tauri IPC mock). It is per-module and not the default: it multiplies the per-mutant test-run cost, which is most of what the rejected list is about.

A **diff-scoped per-PR lane** (`.github/workflows/mutation-pr.yml`) maps the PR's diff onto the enrolled modules (`scripts/select-mutation-modules.mjs`), mutates only those (capped), and writes the result to its run's step summary. It is not a required check and must never become one: equivalent mutants are undecidable and can never be killed, so a mutation gate carries permanent unactionable red. Its purpose is attribution, a survivor reported on the PR's own run. A mutant recorded as equivalent in `mutation-accepted.tsv` is left out of the report, as the weekly filer leaves it out of the module's issue.

The full sweep is a **weekly, non-gating** lane (`.github/workflows/scheduled-deep-checks.yml`: one `mutants-frontend` job per module group, `--group k/n`, and `mutants-frontend-merge` over their union) — surviving mutants are triage signal, not a merge gate. `scripts/file-mutation-survivors.mjs` keeps one issue per module or Rust file with survivors, and closes it once a run finds none.

Non-gating on *score* is not the same as unable to fail. Each group runs `run-mutation.mjs || true`, so the `Lane-liveness guard` step (`scripts/check-mutation-reports.mjs`, outside the `|| true`) fails `mutants-frontend-merge` when the reports directory is missing, a module in `stryker.modules.mjs` produced no or an invalid `mutation.json`, the total mutant count is zero, or a module counted mutants and killed none. `scripts/check-stryker-modules.mjs` (prek hook `stryker-modules-paths`, manual stage so CI runs it, plus `src/__tests__/check-stryker-modules.test.ts`) fails when a path declared in `stryker.modules.mjs` no longer exists, a module entry carries an unrecognised key (a misspelled `setup` fails open), or an enrolled path is not matched by the per-PR lane's `on.pull_request.paths` filter, which would make that lane silently never fire.

## Pre-commit & CI

```bash
prek run --all-files     # every hook (slow; the full gate)
prek run                 # only staged-file hooks (pre-commit)
```

The `prek.toml` file is the single source of truth for hooks. CI invokes the same `_validate.yml` reusable workflow, but a green local prek run does **not** imply a green CI `validate / validate-all`: local checks are range-scoped to the commits you're pushing (see below), while CI's `vitest`, `playwright`, and `cargo-tests` jobs, for the lanes the diff can affect (`scripts/classify-changes.sh`), run the *full* (non-range-scoped) vitest, Playwright, and `cargo nextest` suites over the whole tree (on a PR, Playwright runs the specs picked for a diff of specs and bundled UI files), and the `lint` job runs `cargo clippy --workspace --all-targets -- -D warnings` on any backend change (staged `pre-push` locally, so it never runs on a local `git commit` at all). Treat a green local push as "no local regression in what I touched," not as a CI guarantee.

### Pre-commit vs pre-push split

Pre-commit (every `git commit`): fast hooks only, staged-file-scoped — oxlint, oxfmt, tsc, cargo fmt (auto-fix), markdownlint, md-link-targets, zizmor, sqruff, taplo, typos, snapshot redaction, IPC error-path, axe-presence, and so on. A guard whose whole-tree scan takes over 500 ms of CPU is staged `manual` instead: CI's `lint` job runs it, the pre-push verifier runs it when the push touches its files, and `prek run --hook-stage manual --all-files` runs them all.

**`cargo-clippy`, `cargo-doc-links`, `knip`, `npm-audit`, and `lychee` are staged `pre-push` in `prek.toml`, and the related vitest and nextest runs are verifier phases, not pre-commit** — they're either too slow (clippy compiles the whole workspace + all targets; a change to `agaric-core` selects every crate's tests), too whole-repo (knip is a whole-repo dead-code scan), or too network-dependent (lychee, npm-audit hit external endpoints) for the commit path. Each runs once per push: as its own pre-push hook on a raw `git push`, or in Phase A2 of the verifier below under `scripts/push.sh`, before any test phase.

Pre-push (every `git push`): one chokepoint hook — `verify-ci-equivalent` — that runs [`scripts/verify-ci-equivalent.sh`](../scripts/verify-ci-equivalent.sh). Unlike CI, it is **range-scoped** to the commits being pushed (`@{upstream}..HEAD`, override with `PRE_PUSH_RANGE`) and runs its phases sequentially, not in parallel:

| Phase | What runs | Scope |
| --- | --- | --- |
| A | `prek run --from-ref <merge-base> --to-ref HEAD --hook-stage pre-commit`, category-aware `SKIP`, then the same with `--hook-stage manual` | Push range, and only the categories (frontend/backend/CI/docs) present in it, as `scripts/classify-changes.sh` gives them to CI's `lint`; whole-tree ratchets run whole tree when triggered |
| A2 | the same over the pre-push stage (clippy, rustdoc links, knip, lychee, npm-audit) | Push range; skipped inside `git push`'s own hook, where prek has already run them |
| — | `check-migrations-immutable.sh --range` backstop | Push range |
| B | externalBin placeholder | Only if Rust changed |
| C | `vitest related` (`test-related-ts.sh --range`) | Push range |
| C2 | `e2e-related.sh --range --run`: the Playwright specs the range can affect, on the mock | Only if the range touches frontend code; the pick runs whatever its size, after its spec count and test minutes are printed. A lane picked whole is left to CI and says so, and `E2E_DEFER_TO_CI=1` leaves any pick to CI |
| C3 | `e2e-related.sh --range --run-bridge`: builds the `bridge` bin, then runs the `REAL_BACKEND_SPECS` specs the range can affect on the real commands | Only if the range touches frontend or Rust code; left to CI as in C2 |
| D | `cargo nextest related` (`test-related-rust.sh --range`) | Push range; only if Rust changed |
| D2 | `cargo test --doc --workspace` | Only if a Rust library source or a Cargo manifest changed (`RS_LIB_RE`) |
| E | `cargo sqlx prepare --workspace --check` against `src-tauri/.sqlx` | Only if the range can have changed a query (`scripts/lib/sqlx-query-range.mjs`): a `.rs` hunk overlapping a query macro, a `.sql`, `.sqlx/`, Cargo manifest or `sqlx.toml` change, or a hunk in a `macro_rules!` wrapping a query macro or in a call of one; force with `PRE_PUSH_SQLX_CHECK=1` |
| F | `agaric-mcp` dev build + MCP UDS smoke + externalBin verify | Only if MCP paths changed |
| G | `npm audit signatures` (warn-only here; on a PR CI runs it only when an npm manifest moved, and blocks on it then) | Only if the range touches `package.json` or `package-lock.json` |

**Playwright runs the specs the range can affect** (Phase C2, `just e2e-related --run` for uncommitted work; on the bridge, Phase C3 and `--run-bridge`). A `src/` file picks the specs that execute it (`e2e/coverage-map.json`, rebuilt by `just e2e-coverage-map` and the weekly `e2e-coverage-map` lane); a file the map does not hold, and every other path, picks by area tag. The pick runs whatever its size, after its spec count and test minutes are printed; `E2E_DEFER_TO_CI=1 git push` prints them and leaves the pick to the PR's CI run. A lane picked whole (the mock, `e2e/helpers.ts`, the Playwright config, a file every spec runs) prints "CI runs the whole lane" and runs nothing: the PR's `playwright` and `bridge-specs` jobs run it. The WebdriverIO pick is printed and never run here, and a PR does not always run it either: it runs the smoke specs for the paths `scripts/classify-changes.sh` routes to them, and the run on `main` covers the rest. The full (non-range-scoped) `vitest run` / `cargo nextest run --workspace --profile ci`, and the desktop bundle build, are likewise CI/manual-only — see [Release pre-flight](#release-pre-flight) for the bundle build.

**A push that only merges `origin/main` skips the verifier**, saying why: when every commit it adds is a merge and none brings a commit that is not already on `origin/main` (a catch-up or conflict-fix merge), there is no change of its own to verify and CI runs the merge result. `PRE_PUSH_RANGE=origin/main...HEAD` verifies anyway. `scripts/push.sh` then pushes with `--no-verify`; a raw `git push` still runs the other pre-push hooks.

**Push with `just push` (or [`scripts/push.sh`](../scripts/push.sh)), not raw `git push`, for anything that changes `.rs`.** Because the verify runs *inside* the pre-push hook — which fires only after `git push` has already opened and is holding the SSH connection — a several-minute verify leaves that connection idle long enough for GitHub to close it, and the pack upload then fails (`Connection to github.com closed by remote host` / `failed to push some refs`) even though the gate passed in full. `just push` / `scripts/push.sh` runs the verifier *first*, pre-push hooks included, then invokes `git push --no-verify`, so the freshly opened connection uploads immediately. It forwards all `git push` args (`just push -- -u origin my-branch`, `just push -- --force-with-lease`).

`SKIP_CI_VERIFY='<reason>' git push` short-circuits the script; the other pre-push hooks still run, and `scripts/push.sh` then pushes without `--no-verify` so they run there too. The value must be a real reason (≥8 chars), NOT a truthy flag — a bare `SKIP_CI_VERIFY=1` (or `true`/`yes`/`on`/…) is hard-rejected. Use e.g. `SKIP_CI_VERIFY='docs typo, no source change' git push`. Reserve it for docs-only typo fixes that obviously cannot affect CI behaviour; anything that touches source code should let the verifier run.

### Is a PR ready to merge?

`just merge-ready <pr>` ([`scripts/merge-ready.sh`](../scripts/merge-ready.sh)) answers it from `gh api` alone and prints one line per check, exiting non-zero if any fails: `validate / validate-all`, `e2e-tauri-gate` and `dco` are success on the PR's current head sha; the newest review is APPROVED on that sha (a Markdown-only diff needs none, the reviewer skips it); `mergeable_state` is not dirty; no file the PR changes, Markdown and the root `mutation-accepted.tsv` left out, has changed on `main` since the `main` commit its CI tested against (main moving past it is fine; a changed PR file is not, and the line names the files and the PRs that changed them: on a conflict merge `main` in and push, otherwise test the combined tree and pass `--tested-with <main sha>`, which judges from that commit instead, see [`.github/AGENTS.md`](../.github/AGENTS.md#the-gate); the merge base stands in when the tested commit cannot be found, and the line says so); and the newest completed `ci.yml` run on `main` succeeded, with in-progress and cancelled runs skipped and the run named. A `main` run waits its turn behind the run testing (`ci.yml`, above `validate`), so the newest completed run can be a few merges old. A call it cannot make is a failure, never a pass.

`just merge-ready <pr> --merge` is how a PR merges: when every check passes it squash-merges the head it checked, so a push after the check is refused; when one fails it merges nothing. It composes with `--tested-with`.

### Release pre-flight

Pre-push does NOT run `cargo tauri build`: a full bundle build per push is too slow. `scripts/release.sh` (see [Releasing](#releasing) below) runs this check for you, but you can also run it standalone:

```bash
scripts/verify-release-build.sh                   # local-OS bundle build + path probes
```

The script does what release.yml does that `_validate.yml` does not: full Tauri bundle build for the current OS, with per-OS artifact path probes (AppImage + .deb on Linux, .dmg + .app on macOS, .msi + .exe on Windows). Cross-OS bundles are inherently un-buildable locally — only the matching CI matrix slot can verify them, but most release-blocker bugs surface in the LOCAL bundle build first.

## Production builds

```bash
cargo tauri build                              # current platform
cargo tauri build --target x86_64-apple-darwin # explicit target
cargo tauri android build                      # Android APK/AAB
```

Bundles land under `src-tauri/target/release/bundle/`. The exact filenames carry the current version from `tauri.conf.json`; cross-check there if you need to script asset upload.

**No cross-compilation.** Each platform builds natively because of the native webview. Linux artifacts produced on Linux, macOS on macOS, etc.

**Minimum OS versions.** The README's Install table states them; keep the two in step.

- **macOS 13 Ventura**, set as `bundle.macOS.minimumSystemVersion` in `tauri.conf.json`, which Tauri writes as `LSMinimumSystemVersion` (so macOS refuses to open the app on an older system) and as `MACOSX_DEPLOYMENT_TARGET` for the build. The floor is the system WebKit's: the app's CSS (Tailwind 4: `@property`, `color-mix()`) and regex lookbehind need Safari 16.4, and pdf.js 6 calls `Promise.withResolvers` as it loads, which needs Safari 17.4; the newer built-ins it calls come with its legacy build, the one the app uses, since macOS 13 stops at Safari 18. Monterey stops at Safari 17, where PDFs are untested. The Rust targets allow older systems (`x86_64-apple-darwin` 10.12, `aarch64-apple-darwin` 11).
- **Linux: glibc 2.35**, Ubuntu 22.04's, because `release.yml` builds the Linux bundles in an Ubuntu 22.04 container (`scripts/in-jammy.sh`; `ci.yml`'s `build` job does too, so a PR sees the same) and a binary needs the glibc it was built against or newer. It is the oldest Ubuntu LTS in standard support, which is where [AppImageHub](../packaging/appimagehub/README.md) tests the AppImage; a newer base image raises the floor for every user. The `.deb` and `.rpm` also need the distribution's WebKitGTK 4.1 at 2.40 or newer, the version wry builds against; the AppImage carries its own. Ubuntu 22.04, Debian 12 and Fedora 37 are the oldest releases with both.
- **Android 11**, `minSdk` 30. The system image's WebView can be older than the one the Play Store installs; a PDF needs version 125, because pdf.js sizes its pages with CSS `round()`.
- **Windows 10**, 64-bit. Rust's tier-1 `x86_64-pc-windows-msvc` target supports Windows 10 and later only, and the WebView2 runtime supports Windows 10 and 11. Tauri's installers have no OS-version setting, so nothing refuses an older system at install time. WebView2 updates itself, so the web features set no separate floor there.

**`bundle.publisher` stays unset (Windows).** Tauri derives the publisher `agaric` from the bundle identifier, and the NSIS installer remembers a custom install folder under `HKCU\Software\<publisher>\Agaric`, so a new publisher would make an in-app update of such an install land a second copy in the default folder. The Microsoft Store's MSIX takes its publisher from Partner Center, not from this value.

**AppImage icon fix (Linux):** the AppImage bundle's icon mapping is brittle. After `cargo tauri build`, run `scripts/fix-appimage-icons.sh` to repair `.DirIcon` so file managers display the icon. Set `FIX_APPIMAGE_STRICT=1` to fail the build on a missing icon (CI does this).

**Android 16 KB page size (#4425).** Android 15+ devices can boot with a 16 KB page size, and on those the dynamic linker refuses to map a 4 KB-aligned library — the app does not start at all. NDK r27 emits 16 KB-aligned output for its own build systems, but a Rust cross-compile links through cargo's invocation and inherits none of that, so `src-tauri/build.rs` emits `-Wl,-z,max-page-size=16384` whenever `CARGO_CFG_TARGET_OS == "android"`. It lives there rather than in `.cargo/config.toml` because that file is gitignored (see [Speed up Rust builds (Linux)](#speed-up-rust-builds-linux)) and would never reach CI. Verify any APK or `.so` with:

```bash
readelf -lW <lib>.so | awk '$1=="LOAD"{print $NF}' | sort -u   # must print 0x4000
node scripts/check-android-so-alignment.mjs <app.apk|lib.so>   # 0 clean / 2 finding / 3 could-not-verify
```

The guard also checks the second half of the requirement on APKs: a library the archive **stores** uncompressed is mmap'd in place, so its payload must begin on a 16 KB boundary too. That is zipalign's job — `zipalign -P 16`, not `-p`, which is documented as 4 KB and cannot be combined with `-P`. Both Android CI jobs run the guard, and `release.yml` runs it again on the signed asset.

**Android backup opt-out (#6538).** The tracked manifest keeps the app data, with the device identity, out of Auto Backup and device transfer, and `scripts/patch-android-build.sh` fails the build if the override is lost. On a release APK, `aapt2 dump xmltree --file AndroidManifest.xml <app.apk>` must show `allowBackup` false and `dataExtractionRules` on the `application` element.

## Releasing

One command, from a clean `main`. First, in an ordinary PR, burn down every kill-date marker at or below the new version (the `remove-after-markers` hook fails the bump commit itself and names each one), and write the Microsoft Store's *What's new* for it, in every language of [`packaging/msstore/listing.md`](../packaging/msstore/listing.md).

```bash
scripts/release.sh <new-version>          # e.g. scripts/release.sh 0.2.1
```

`scripts/release.sh` is the single canonical entry point. It:

1. **Preflight** — refuses unless the tree is clean, `HEAD` is on `main`, local `main` is in sync with `origin/main`, the required tools are present, and the tag doesn't already exist (locally or on origin).
2. **Local build check** — runs `scripts/verify-release-build.sh` (first migrates the sqlx dev DB, which compile-time queries check against; then a full `cargo tauri build` + bundle-path probes for your OS) so release-only failures surface before a CI run is spent. Skip with `--skip-verify-build`.
3. **Release vault** — runs `scripts/gen-release-vault.sh <new-version> HEAD`, a multi-minute build in a throwaway worktree: the code about to be tagged writes a small vault through its own boot path and commands, which replaces the previous release's under `src-tauri/tests/fixtures/release-vault/` (what it holds: the README there). The upgrade tests (`upgrade_vault_tests`, `upgrade_walk_tests`) then run over it, so a vault their expectations no longer match stops the release here and not on `main`. The vault is committed with the bump; from then on every PR boots what this release writes. If either half fails, nothing has been bumped, tagged or pushed: fix it in an ordinary PR and run the script again.
4. **Bump + tag + push** — runs `scripts/bump-version.sh` to bump every version manifest in lockstep (`package.json`, `package-lock.json`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`, `src-tauri/fuzz/Cargo.lock`, `src-tauri/tauri.conf.json` — the script's `Files updated:` header is the authoritative list), GPG-sign the commit + annotated tag, and push `main` + the tag.
5. The pushed tag triggers `.github/workflows/release.yml`, which builds every platform, attaches the artifacts to a **draft** GitHub Release, and — only if every terminal job succeeded — waits for you to try that draft and approve it ([Trying the draft](#trying-the-draft)). Its last job, `publish-release`, then publishes it. A partial, failed or rejected release stays a draft for you to inspect on the [Releases page](https://github.com/jfolcini/agaric/releases).

> **`src-tauri/fuzz/Cargo.lock` is not only a release concern.** A *version bump* is handled for you (step 4 above). But `src-tauri/fuzz` is its own workspace that path-depends on `agaric`, `agaric-store`, `agaric-sync` and `agaric-engine`, so its lock also resolves every requirement declared in the parent manifests: **adding or changing a dependency requirement in any `src-tauri/**/Cargo.toml` invalidates `src-tauri/fuzz/Cargo.lock` too**, and the `verify-lockfiles` step of `_validate.yml`'s `lint` job (#4142) reds on every such PR until it is regenerated — even when the diff never touches `src-tauri/fuzz`. No parent-workspace cargo command reaches it, so refreshing `src-tauri/Cargo.lock` alone does not fix it. Regenerate in the same commit with `cd src-tauri/fuzz && cargo metadata --format-version 1 >/dev/null` (any cargo command *without* `--locked` rewrites the lock conservatively, keeping every pin that still satisfies the manifests; `cargo metadata` is the cheapest — it runs no build). **Do not use `cargo generate-lockfile` or a bare `cargo update` there:** they re-resolve the whole graph to the newest compatible versions and lift deliberate holds. Dependabot cannot do this for you: its `/src-tauri/fuzz` entry takes security fixes only, so a `/src-tauri` bump that edits a manifest reds here and needs the one-command fix by hand. The lock is meant to hold the app's versions, so the fuzz targets run what ships; to catch up with them, run `cp src-tauri/Cargo.lock src-tauri/fuzz/Cargo.lock` and then the same `cargo metadata` command, which adds back `libfuzzer-sys`. See [AGENTS.md § Coupled Dependency Updates](../AGENTS.md#coupled-dependency-updates).

Useful flags (see `scripts/release.sh --help`):

- `--dry-run` — bump + commit + tag locally but don't push (review with `git show <tag>`).
- `--skip-verify-build` — skip the local bundle build (rely on CI).
- `-y` / `--yes` — skip the confirmation prompt.

**An engine-format bump** (`ENGINE_FORMAT_VERSION`) stops sync with every older build, so desktop and Android must ship it in the same release: never publish by hand a draft whose Android or `sign` job failed.

> **Why local, and why there's no CI "release" button.** Cutting a release means pushing a bump commit to `main`, which requires bypassing the branch ruleset. The in-workflow `GITHUB_TOKEN` is not a ruleset bypass actor (and its pushes don't trigger workflows anyway), so a CI bump can't land without a long-lived PAT — rejected on security grounds. The maintainer is an admin bypass actor, so the bump is cut locally and only the resulting tag triggers CI. This keeps branch protection intact (1 review + admin bypass) with no PAT. `scripts/bump-version.sh <version> --commit --tag --push` is still available if you want to drive the steps yourself.

### Trying the draft

Publishing offers the build to every install at once, and an app that cannot start cannot update itself. So `publish-release` waits for you once everything else is green. GitHub sends the reviewer a notification; the run page shows *Waiting*.

1. **Download** from the draft on the [Releases page](https://github.com/jfolcini/agaric/releases), signed in, or with `gh`:

   ```bash
   gh release download <version> --pattern '*.AppImage' --pattern '*.apk'
   ```

   Take the files for a device or two you have at hand: the `.AppImage` or `.deb`, the `-setup.exe`, the `.dmg`, the `.apk`.
2. **Install over the version you use**, as an update would, and start it. Your notes are there; type into a block, quit, start again, and the text is still there; two devices on the draft sync.
3. **Approve**: run page › *Review deployments* › `release-publish`, or `gh api` as in the header of `scripts/release.sh`. The job verifies the build provenance of every attested file on the draft and publishes it.

**Reject** it, or let 30 days pass (GitHub then fails the job), and nothing is published: fix `main` and [move the tag](#if-the-tags-ci-fails-after-the-bump-landed). A device that tried the draft stays on it, because an older version may not open a vault a newer one has migrated. If you publish the fix under the same version, install it there by hand: the device sees no newer version.

### After the release is published

- **The release is final.** Its files and its tag are locked, so a fix is a new version.

- **Microsoft Store:** nothing once it is set up ([Microsoft Store](#microsoft-store)).
- **Snap Store:** nothing once it is set up ([Snap Store](#snap-store)).
- **Google Play:** nothing once it is set up ([Google Play](#google-play)).

Each store workflow first checks its file with `gh attestation verify` against the provenance `release.yml` recorded when it built that tag. On its own it ships only the newest release, so re-running an older tag's release changes no store; run the workflow by hand to ship another tag.

### What `release.yml` does on tag push

1. **`verify-version`** — fail-fast if the tag's version doesn't match the manifests (it's the first job; the bump already happened locally).
2. **`validate`** — the `_validate.yml` gate CI runs.
3. **`e2e-tauri`** — the real-backend WebdriverIO lane (`e2e-tauri-weekly.yml`) over every spec, beside the builds; a red run blocks `publish-release`.
4. **`build-desktop`** — Linux + Windows + macOS (x86_64 + aarch64) desktop bundles, compiled by `_desktop-build.yml` with a token that can only read: no `id-token` or `attestations` permission, no secret, no cache. Each target's bundles, SBOMs and OpenVEX document leave it as the run's `desktop-<target>` artifact, and the job reports their sha256s as its output. The weekly `desktop-boot` lane of `scheduled-deep-checks.yml` runs the same workflow for Windows and the Intel Mac.
5. **`attest-desktop`** — compiles nothing and installs no package. For each target it downloads that artifact, checks every file against the sha256s the build reported (`scripts/handover.mjs`: a changed, missing or extra file fails the release), attests the files and uploads them, unsigned, to a draft Release it creates.
6. **`android-launch-smoke`** — builds a release-profile x86_64 APK (`android-launch-smoke.yml`), launches it on an emulator and fails on a dead process or a crash in logcat, then runs `scripts/android-e2e-safe-area.mjs`, `scripts/android-e2e-persist.mjs` (a typed block survives `am force-stop`), `scripts/android-e2e-block-paste.mjs` (*Copy* and *Paste* in the block menu), `scripts/android-e2e-folder-import.mjs` (*Import folder*), `scripts/android-e2e-export.mjs` (*Export this space*), `scripts/android-e2e-restart.mjs` (*Restore and restart*), `scripts/android-e2e-entry-points.mjs` (the icon's shortcuts, the quick settings tile, and text selected or shared in another app), `scripts/android-e2e-look.mjs` (a cold start in the look picked), `scripts/android-e2e-reminders.mjs` (a due task announced with the app closed) and `scripts/android-e2e-pick-while-composing.mjs` (an entry picked from an editor list on the on-screen keyboard); the nightly lane runs the same workflow.
7. **`android-build-and-release`** — the APK and App Bundle, built once the launch smoke is green, beside the desktop builds, with a token that can only read, as `build-desktop` has. It hands them on unsigned, as the run's `android-unsigned` artifact, reports their sha256s as its output, and restores no cache.
8. **`attest-android`** — compiles nothing and installs no package. It checks that artifact against the sha256s the build reported, as `attest-desktop` does, and attests the unsigned files; `sign` takes them from the artifact.
9. **Provenance + SBOMs** — each artifact gets a Sigstore bundle (`*.sigstore.json` — signature) and an in-toto SLSA statement (`*.intoto.jsonl` — provenance, what OpenSSF Scorecard's Signed-Releases provenance probe matches), plus, per platform, SPDX + CycloneDX SBOMs and an OpenVEX document written from that SBOM (`.github/actions/syft-sbom`): see SECURITY.md § Mitigations, "SBOM and OpenVEX".
10. **`sign`** — waits for your approval in the `release` environment once every build is done, then signs in one go: it checks the attestation of every file it is about to sign, signs the APK, the App Bundle and the updater payloads, attests the signed Android files, verifies every updater `.sig` with `minisign` against the pubkey pinned in `tauri.conf.json` (#2971), and writes the `latest.json` the in-app updater fetches. Without a signing secret it fails, so the release stays a draft.
11. **`finalize-release-notes`** — writes the draft's final notes: the changelog and a recipe for verifying the SLSA provenance.
12. **`publish-release`** — gated on *every* terminal job above reporting success, waits for your approval in the `release-publish` environment ([Trying the draft](#trying-the-draft)), refuses a version older than the newest release, runs `gh attestation verify` on every attested file of the draft, then publishes it and marks it Latest.

### If a release tag fails at `verify-version`

The manifests are out of sync with the tag. To recover:

```bash
git tag -d <bad-tag>                          # local
git push --delete origin <bad-tag>            # remote
scripts/release.sh <correct-version>          # re-cut cleanly
```

### If the tag's CI fails after the bump landed

When `verify-version` passed but a later job failed (a red `validate` job, say), the bump commit is already on `main`, no release was published, and `scripts/release.sh` refuses with "already at `<version>` — nothing to release". Fix `main` in an ordinary PR, then move the tag onto it by hand:

```bash
git pull --ff-only
git tag -d <version>                          # local
git push --delete origin <version>            # remote
git tag -s -m "Release <version>" <version>   # signed, on the fixed main
git verify-tag <version>
gh release view <version> --json isDraft -q .isDraft | grep -qx true && gh release delete <version> --yes
git push --no-verify origin <version>         # starts the workflow again
```

This is the push `scripts/bump-version.sh` ends with, so the same rules apply: the tag must verify, and the `release` environment still waits for your approval. `git verify-tag` checks only the signature locally; the script also asks GitHub whether the tag object is verified (`release_require_verified_tag`) and this manual path skips that, so confirm the tag shows Verified on GitHub.

The `gh release delete` line deletes a leftover draft only: a failed run that got as far as `attest-desktop` created one for the tag, and the next run would reuse it.

### Microsoft Store

`.github/workflows/publish-msstore.yml` turns each published release's `.msi` into an MSIX and submits it to the Store. No certificate of ours is involved: the Store signs an MSIX after certification, while an MSI or EXE submission would need our own Authenticode signature. Installed from the Store, the app runs from `C:\Program Files\WindowsApps\…`, turns its own updater off, and the Store updates it.

**When it runs.** After every successful `release.yml` run, whose last job publishes the release. It cannot listen for `release: published`, because that job publishes with `GITHUB_TOKEN`, whose events start no workflow. By hand, *Actions › Publish to Microsoft Store › Run workflow* with a tag, dispatched from `main` (the only branch the federated credential matches, so a run from another branch fails its login), builds and validates the MSIX, uploads it as the run's `msix` artifact, logs in to the Store once the setup below exists, and does what *send* says: *nothing* only checks the login, *draft* leaves a draft in Partner Center, and *submission* submits it. Until the variables and secrets below exist, a release's run stops at a notice and a manual run builds with a placeholder identity.

**Each release:**

1. Downloads `Agaric_<version>_x64_en-US.msi` from the release and checks it with `gh attestation verify` against the provenance `release.yml` recorded when it built that tag.
2. Unpacks `agaric.exe` and the `agaric-mcp` bridge from it with an administrative install (`msiexec /a`), which only copies the files out: no registry, shortcuts or custom actions.
3. Writes the manifest from [`packaging/msstore/AppxManifest.xml`](../packaging/msstore/AppxManifest.xml) and the logos from `src-tauri/icons/icon.png` (`scripts/msstore-stage.sh`), indexes the logos with MakePri and packs with MakeAppx, which validates the manifest and the files it names. Both come with the Windows SDK on the runner image. The package version is the tag's `x.y.z.0`.
4. Submits with the [Microsoft Store Developer CLI](https://learn.microsoft.com/en-us/windows/apps/publish/msstore-dev-cli/overview), pinned in `pins.txt`. It deletes any draft submission, copies a new one from the last published submission (listing, screenshots, age rating) and puts the package in it. `scripts/msstore-listing.mjs` puts the texts of [`listing.md`](../packaging/msstore/listing.md) in that draft, `scripts/msstore-pictures.mjs` the pictures, and it goes to certification.

**The listing.** The descriptions, features and *What's new* of every release come from `listing.md`, in each language, over what Partner Center holds. *What's new* belongs to the version its heading names: any other release goes out without one, and its run warns. Add a language in Partner Center first, then to `listing.md`, and submit it there once the last release's submission is through certification, or the next release's run discards the draft.

**The pictures.** `just pictures stores` takes them into [`packaging/stores/`](../packaging/stores), so a pull request shows what goes live, and `listing.md` holds their order and their captions in each language. A release uploads them only when they changed: each goes up under a name with its hash in it, which tells the next run that the Store has it. A screenshot that is not in `listing.md` is removed from the page. If the upload fails, or the Store refuses the submission with the new pictures, the run warns and the release goes out without them.

**To look before it goes out,** run the workflow by hand with *send* on *draft* and open the draft in Partner Center. Change nothing in it there: Microsoft's API [can no longer change or submit](https://learn.microsoft.com/en-us/windows/uwp/monetize/manage-app-submissions) a draft of its own that Partner Center edited. Delete it, or leave it for the next run to replace.

A release that lands while the previous submission is still in certification fails to submit; once certification is through, run the workflow by hand with that tag and *send* on *submission*. The Windows App Certification Kit does not run here: the runner image does not list it, and it installs the package, which only a signed package allows. The Store's certification runs its tests on every submission.

**One-time setup:**

1. **Version.** The Store refuses a package version whose first field is 0 ([package version numbering](https://learn.microsoft.com/en-us/windows/apps/publish/publish-your-app/msix/app-package-requirements#package-version-numbering)), so a `0.x.y` release cannot go to the Store, by hand or by the workflow, which builds it with a warning and refuses to submit it.
2. **Account.** Open a free individual developer account at [storedeveloper.microsoft.com](https://storedeveloper.microsoft.com); it asks for an identity check.
3. **Name.** In Partner Center, *Apps and games › New product › MSIX or PWA app*, reserve **Agaric**, the manifest's `DisplayName`. A reservation lapses after three months without a submission.
4. **Identity.** Copy the app's *Product management › Product identity* values into repository variables (*Settings › Secrets and variables › Actions › Variables*):

   | Variable | Partner Center value |
   | --- | --- |
   | `MSSTORE_IDENTITY_NAME` | Package/Identity/Name |
   | `MSSTORE_PUBLISHER` | Package/Identity/Publisher, the whole `CN=…` |
   | `MSSTORE_PUBLISHER_DISPLAY_NAME` | Package/Properties/PublisherDisplayName |
   | `MSSTORE_PRODUCT_ID` | Store ID |

5. **Submission API.** In Partner Center, *Account settings › User management › Microsoft Entra applications*: associate or create a Microsoft Entra tenant, add an Entra application with the **Manager** role. In the [Entra admin center](https://entra.microsoft.com), give that application a federated credential (*App registrations › the app › Certificates & secrets › Federated credentials › Add credential › GitHub Actions*) for this repository's `main` branch, with the subject `repo:jfolcini/agaric:ref:refs/heads/main`: the form fills in a subject with the owner's and repository's numeric IDs, which this repository's tokens do not carry, so edit it. The job logs in with its GitHub OIDC token, so no client secret is stored and none expires. Store as repository secrets `MSSTORE_TENANT_ID` (the tenant ID), `MSSTORE_CLIENT_ID` (the application ID) and `MSSTORE_SELLER_ID` (the Seller ID under *Account settings › Legal info › Developer*).
6. **First submission, by hand.** The CLI only updates an app whose first submission went through Partner Center. Run the workflow by hand with the release's tag, download the `msix` artifact, and in a new submission fill in:
   - *Pricing and availability*: free.
   - *Properties*: the category, and the privacy policy URL `https://github.com/jfolcini/agaric/blob/main/PRIVACY.md`.
   - *Age ratings*: the IARC questionnaire.
   - *Packages*: the `.msix`, and under *Device family availability* tick **Windows 10/11 Desktop**: unticked, the Store lists the app but [no new user on a PC can get it](https://learn.microsoft.com/en-us/windows/apps/publish/publish-your-app/msix/upload-app-packages#device-family-availability). Later submissions copy the setting, so correcting it takes a new submission from Partner Center.
   - *Store listings*, English (United States), German, French and Spanish: the text of [`listing.md`](../packaging/msstore/listing.md) and the screenshots of [`packaging/stores/`](../packaging/stores). The manifest's `Resources` lists English alone, whose listing the Store then asks for; add the other three by hand (*Add/remove languages*).
   - *Submission options*: why the package declares the restricted capability `runFullTrust`: Agaric is a desktop app that runs as an ordinary Win32 process, with a local database and a LAN sync server.

   Submit it and wait until it is published. From the next release on, the workflow submits by itself.

**Check on a Windows PC** ([#6515](https://github.com/jfolcini/agaric/issues/6515)):

- Install from the Store and start Agaric from Start: the window opens, and the taskbar and Start icons sit on no coloured plate.
- The updater stays off, and a Store update arrives.
- **The data folder.** A packaged app's new files under AppData go to its private copy, `%LOCALAPPDATA%\Packages\<package family name>\LocalCache\Roaming\com.agaric.app`, which uninstalling it deletes; files already there are read and written in place (Windows 10 1903 and later, the manifest's minimum). So the Store build opens the `notes.db` an NSIS install left in `%APPDATA%\com.agaric.app`, but what it creates (attachments, the database's `-wal` and `-shm` while it runs) only it sees. Check that someone moving from the NSIS install finds their notes, and that the move means uninstalling the NSIS build afterwards, not alternating between the two. The `unvirtualizedResources` restricted capability would turn the redirection off, but Microsoft reserves it for certain games from Microsoft and its partners, so the package does not ask for it.
- LAN sync pairs and syncs with no firewall prompt, also after a Store update (the manifest's firewall rule).
- An `agaric://` link opens the app, and a voice note asks for the microphone.
- *Agent access*: the MCP config the app copies names `agaric-mcp.exe` inside the versioned `WindowsApps` folder, which moves with every Store update.
- On a Windows 10 PC without the WebView2 Runtime: the MSI and NSIS installers fetch it, an MSIX cannot.

### Snap Store

`packaging/snap/snapcraft.yaml` makes the release's `.deb` into a strictly confined core24 snap, with WebKitGTK and GTK from the GNOME extension's content snap. `.github/workflows/publish-snap.yml` has three jobs. `build` has no secret: it builds the snap with LXD (`snapcore/action-build`), installs and starts it, fails unless it finishes its boot and stays up, and then keeps the `.snap` as the run's `snap` artifact. `publish` holds the store login and neither builds nor runs the app: it takes that artifact, checks that it is the one file `build` made, by name and sha256, and releases it to `stable`. `pictures`, which holds the login too, then sends the store page's pictures. The app turns its own updater off in its own snap (`SNAP_NAME` is `agaric`), so the store's refreshes are its only updates.

**When it runs.** After every successful `release.yml` run, whose last job publishes the release. It cannot listen for `release: published`, because that job publishes with `GITHUB_TOKEN`, whose events start no workflow. By hand, `gh workflow run publish-snap.yml -f tag=<version>` builds the snap of a published release, and releases it only with `-f publish=true`. A build-only run can be dispatched from any branch (`--ref`), to try a change to the snap; one that publishes only from `main`, the only branch the environment of `publish` and `pictures` accepts. Without the secret below, `build` still runs and `publish` fails.

One-time setup:

1. Create an Ubuntu One account and sign in to the [Snapcraft dashboard](https://dashboard.snapcraft.io/) with it.
2. Register the name: `sudo snap install snapcraft --classic`, then `snapcraft login` and `snapcraft register agaric`. The store can hold a name for manual review; the dashboard shows when it is yours.
3. Create the environment `snap-store` (*Settings › Environments › New environment*). Under *Deployment branches and tags* choose *Selected branches and tags* and add the branch `main`, so a workflow changed on another branch cannot read the secret. A job that names a missing environment creates it without that limit, so do this first.
4. Export credentials that can only upload this snap and release it to `stable`, and store them as that environment's secret `SNAPCRAFT_STORE_CREDENTIALS`:

   ```bash
   snapcraft export-login --snaps=agaric --channels=stable \
     --acls package_access,package_push,package_update,package_release creds.txt
   gh secret set SNAPCRAFT_STORE_CREDENTIALS --env snap-store < creds.txt && rm creds.txt
   ```

5. Publish the current release: `gh workflow run publish-snap.yml -f tag=<version> -f publish=true`.

The snap declares no interface the store reviews by hand: a second launch reaches the running window through the app's own lock file and socket (`src-tauri/src/snap_single_instance.rs`), not a `dbus` slot. snapd leaves `camera` (scanning a pairing QR code) and `audio-record` (voice notes) unconnected, so a user connects them once: `sudo snap connect agaric:camera` and `sudo snap connect agaric:audio-record`.

**The listing.** The summary, description, links and licence come from `snapcraft.yaml`, and the dashboard's Listing page (`snapcraft.io/agaric/listing`) holds a copy of them that a change to the yaml should repeat. The category exists only on that page. The dashboard's Builds tab, Canonical's build service, stays unlinked: it would build the repository on Launchpad, where the yaml finds no `agaric.deb`. The store page's Security tab takes Build, Commit and the SBOM from Canonical's build records, so they show as unavailable here; the release's SBOMs and provenance are on GitHub, which the description links.

**The pictures.** `just pictures stores` takes the screenshots and the banner into [`packaging/stores/`](../packaging/stores), and [`listing.md`](../packaging/msstore/listing.md#screenshots) says which screenshots are shown, in which order. After each release `scripts/snap-pictures.mjs` compares their sha256s with what the store page holds, and sends them only when they differ: a screenshot or a banner that is not ours is removed, the icon stays. If that fails, the run warns; the release is in the store by then. A build-only run from `main` changes nothing in the store: it prints each picture the page holds, or the permission that the login lacks. The store's documentation names one permission for reading and changing them, so run it after exporting a new login.

From then on every release reaches `stable` with no step of yours. **The credentials expire** a year after `export-login` unless `--expires` gave another date (`snapcraft whoami` prints it when they are in `SNAPCRAFT_STORE_CREDENTIALS`). After that the release's *Publish snap* run fails in its `publish` job and that release is not in the store: repeat step 4, then re-run the failed job, which releases the snap already built.

The workflow only starts the installed snap; the rest has not been tried in one yet. To check a build-only run's artifact, install it with `sudo snap install --dangerous`, connect `camera` and `audio-record`, and try a second launch (the first window should take focus), an `agaric://` link, pairing and syncing over the LAN, a QR scan, a voice note, a due-task notification, and launch at login, which `autostart:` hands to snapd. Two differences from the `.deb` are known. The data folder is `~/snap/agaric/current/.local/share/com.agaric.app`, so moving from the `.deb` or the AppImage means moving `~/.local/share/com.agaric.app` there before the first launch; a copy would leave two installs with one sync identity. And the MCP agent config names the bridge inside the snap's revision folder, which changes with every refresh.

### Google Play

`.github/workflows/publish-play.yml` uploads each published release's App Bundle to Google Play. `release.yml`'s Android job builds the bundle beside the APK, and its `sign` job signs both with the same release key ([Android release signing](#android-release-signing)) and attaches the bundle to the release as `agaric-<version>-android-aarch64.aab`.

**When it runs.** As the snap's does: after every successful `release.yml` run, or by hand with `gh workflow run publish-play.yml -f tag=<version>`, which downloads and verifies the bundle, checks the Google login, and uploads only with `-f publish=true`. Until the variables below exist, a release's run stops at a notice and a manual run only downloads and verifies. It uploads to the track the repository variable `PLAY_TRACK` names, `alpha` (closed testing) when it is unset, as a completed release, which Play reviews before testers or users get it.

One-time setup:

1. **Account.** A [Google Play Console](https://play.google.com/console) developer account: a one-time fee and an identity check. A personal account made after November 2023 must run a closed test with at least 12 testers opted in for 14 days in a row before it can apply for production access.
2. **The app.** *Create app* with the package name `com.agaric.app`.
3. **First release, by hand.** The API cannot set up app signing, so the first bundle goes through the Console. Download `agaric-<version>-android-aarch64.aab` from a release and create a *Closed testing* release with it. When the Console asks for the app signing key, choose to export and upload a key from a Java keystore, and follow its PEPK steps with the release keystore. The Play build and the GitHub APK then carry one signature, so a phone moves between them as an ordinary update; with a key Google generates, moving means uninstalling, which deletes that phone's notes (the manifest sets `allowBackup="false"`). The bundle is signed with the release key, so that key is the upload key too.
4. **Listing and policy forms**, which the first review needs: the store listing (description, icon, a 1024×500 feature graphic, phone screenshots), the privacy policy URL `https://github.com/jfolcini/agaric/blob/main/PRIVACY.md`, *Data safety* (no data collected or shared: notes stay on the device and sync only to the user's paired devices), the content rating questionnaire, the target audience, and *App access* (nothing is behind a login). Leave Android TV off: the manifest declares a TV launcher, and TV is opt-in under the app's form factors.
5. **Upload API.** The job logs in to Google Cloud with its GitHub OIDC token through Workload Identity Federation, so no key is stored and none expires. In a Google Cloud project, enable the *Google Play Android Developer*, *IAM Service Account Credentials* and *Security Token Service* APIs, and make a service account with no key. Make a workload identity pool with an OIDC provider for `https://token.actions.githubusercontent.com` that maps `google.subject=assertion.sub` and admits only `assertion.repository=='jfolcini/agaric' && assertion.ref=='refs/heads/main'`, then grant the subject `repo:jfolcini/agaric:ref:refs/heads/main` access to the service account (the pool's *Grant access › service account impersonation*). In the Play Console's *Users and permissions*, invite the service account's address with the account-wide rights to release to testing tracks and to production. Store as repository variables, since neither is a secret, `PLAY_WIF_PROVIDER` (the provider's full name, `projects/<project number>/locations/global/workloadIdentityPools/<pool>/providers/<provider>`) and `PLAY_SERVICE_ACCOUNT` (its address).
6. **Production.** Once the closed test has run its 14 days, apply for production access in the Console. When it is granted, set the repository variable `PLAY_TRACK` to `production`; from then on every release reaches Play's review with no step of yours.

## Android release signing

The `android-build-and-release` job in `.github/workflows/release.yml` builds the aarch64 release APK and App Bundle unsigned, and the `sign` job signs both with a keystore stored as a secret of the `release` environment. Local builds produce unsigned APKs by default; in CI a missing keystore secret fails `sign`, so a release never ships an unsigned APK.

### Generate the keystore (one-time)

The signing keystore is **not** stored in the repo — it lives only in the `release` environment's secrets (base64-encoded) and in the maintainer's offline backup. Generate it once with `keytool`:

```bash
keytool -genkeypair -v -storetype PKCS12 \
  -keystore agaric-release.keystore \
  -alias agaric-release -keyalg RSA -keysize 4096 -validity 10000
```

**Critical:** back up the keystore offline. Losing it means losing the ability to publish updates for the existing app ID.

### Required CI secrets

Four secrets must be set in the `release` environment (repo Settings → Environments → release, or `gh secret set <name> --env release`), not as repository secrets. The `Sign Android APK and App Bundle` step reads all four:

| Secret | Holds |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64` | the PKCS12 keystore, base64-encoded (`base64 -w 0 < agaric-release.keystore`); CI decodes it with `base64 -d` into a temp `release.jks` |
| `ANDROID_KEYSTORE_PASSWORD` | the keystore password (passed as `--ks-pass env:…`) |
| `ANDROID_KEY_ALIAS` | the key alias (`agaric-release` above) |
| `ANDROID_KEY_PASSWORD` | the key password, often the same as the keystore password (passed as `--key-pass env:…`) |

When `ANDROID_KEYSTORE_BASE64` is present, CI decodes the keystore, runs `zipalign -P 16 -f 4`, then `apksigner sign` (APK signing scheme v2/v3 + v4 idsig), verifies with `apksigner verify`, signs the App Bundle with `jarsigner`, and `shred`s the decoded `.jks`. When it is absent, the job fails (see above).

### Sign an APK locally for testing

Mirror the CI flow with the build-tools binaries:

```bash
BUILD_TOOLS="$ANDROID_HOME/build-tools/<latest>"
"$BUILD_TOOLS/zipalign" -P 16 -f 4 app-universal-release-unsigned.apk aligned.apk
"$BUILD_TOOLS/apksigner" sign \
  --ks agaric-release.keystore \
  --ks-key-alias agaric-release \
  --out signed.apk aligned.apk
"$BUILD_TOOLS/apksigner" verify --verbose signed.apk
```

## Signing posture

- **Updater signing**: active. `bundle.createUpdaterArtifacts` stays unset in `tauri.conf.json`; instead `release.yml` signs each platform's updater payload with `cargo tauri signer sign` in its `sign` job, which builds nothing and installs no package, then verifies every `.sig` with `minisign` against the `plugins.updater.pubkey` pinned in `tauri.conf.json` before stitching `latest.json` (#2971) — so a rotated-but-unsynced key reddens the release instead of silently breaking auto-update on installed clients. Key-rotation procedure (cadence, revocation, user notification): [`../SECURITY.md`](../SECURITY.md#updater-signing-key-rotation) § "Updater signing-key rotation".
- **macOS**: an ad-hoc signature only (`bundle.macOS.signingIdentity: "-"`), which needs no Apple account; Apple Silicon refuses an unsigned download as damaged, and an ad-hoc one should get the ordinary *Open Anyway* prompt instead (not yet checked on a Mac, #6514). No Developer ID and no notarization: the maintainer declined the Apple Developer Program. `bundle.macOS.hardenedRuntime` is `false` because the hardened runtime only matters for notarization, and under it the microphone (voice notes) and camera (QR pairing) need entitlements the app does not declare. Gatekeeper still warns on first launch (*System Settings* → *Privacy & Security* → *Open Anyway*).
- **Windows**: not signed yet; the application to SignPath Foundation is pending (#147, [README § Code signing policy](../README.md#code-signing-policy)). SmartScreen warns on first launch (*More info* → *Run anyway*).
- User-facing install steps for both live in the [README § Install](../README.md#install).
- **Linux** `.deb` / `.AppImage`: intentionally not signed.

## sqlx compile-time queries

```bash
just gen-sqlx
```

Run after touching any `sqlx::query!` / `sqlx::query_as!` call. Commit the regenerated `src-tauri/.sqlx` cache alongside the Rust changes; it is the only one, because sqlx's offline lookup falls back to the workspace root's `.sqlx` for every member crate and for the separate `src-tauri/fuzz` workspace. A stale cache is caught by pre-push Phase E and by CI's `lint` job (`scripts/clippy-sqlx-check.sh`). `just gen-sqlx` runs `cargo sqlx prepare --workspace -- --workspace --tests`: the second `--workspace`, passed to *cargo* after the `--`, is what captures leaf crates nothing depends on — a bare `cargo sqlx prepare` silently drops them and reddens CI's cache check.

## TypeScript bindings (specta)

```bash
cd src-tauri && cargo test --lib -- specta_tests --ignored
```

Run after touching any `#[tauri::command]` signature or any `specta::Type` derive. Commit the regenerated `src/lib/bindings.ts` alongside the Rust change. CI fails on drift via the `ts_bindings_up_to_date` Rust test in its `cargo nextest run` suite.

## Troubleshooting

- **Android: stale database crashes on launch.** Wipe and re-install: `adb shell pm clear com.agaric.app`.
- **Android: release APK won't install.** Likely a signing mismatch (signatures from different keystores conflict). Sync the phone with a computer first: uninstalling deletes the app-private `notes.db`, and the manifest keeps it out of Auto Backup and device transfer (#6538). Then uninstall the previous build, install, and pair again.
- **Rust compilation errors after SQL changes.** Run `just gen-sqlx` and commit the cache.
- **TypeScript errors after Rust type changes.** Run `just gen-bindings` and commit `src/lib/bindings.ts`.
- **WebView not found (Linux).** `libwebkit2gtk-4.1-dev` must be installed; older `4.0` won't work. Missing WebKit/GTK development headers block compiling and testing the Rust workspace, not only launching the Tauri app. On a disposable Debian/Ubuntu VM, run `bash scripts/setup.sh --install-system-deps`; local setup intentionally leaves privileged package installation to you.
- **Slow first build.** Cold compile of the Tauri + sqlx + Loro stack takes minutes. Subsequent incremental builds are seconds.
- **`src-tauri/target` fills the disk.** Install [cargo-sweep](https://github.com/holmgr/cargo-sweep) once (`cargo install cargo-sweep --locked`) and run it from `src-tauri/`. After a Rust toolchain bump, `rustup toolchain uninstall` the old one, then `cargo sweep --installed`: it deletes what toolchains no longer installed built, none of which the pinned one can reuse. `cargo sweep --time 14` deletes artifacts no build has used in two weeks. `rm -rf src-tauri/target/debug/incremental` is the quick win in between; the next compile rebuilds it.
