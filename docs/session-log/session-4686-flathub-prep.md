# Session 4686 — Flathub: everything an agent may prepare, prepared

The maintainer asked for the Flathub submission to be prepared as far as Flathub's rules allow, leaving only the steps it reserves for a person. Its generative-AI policy, re-read on 2026-12-06, still bars an AI-written or AI-assisted manifest and any AI-opened or AI-worded submission pull request, and asks the submitter to disclose AI-generated material.

## What changed

- `just flathub-sources <rev> <dir>` writes a release's `cargo-sources.json` and `node-sources.json` with the generators `org.flatpak.Builder` ships. It takes the lockfiles from the tag with `git archive`, so the checkout's own `node_modules` never reaches the node generator, and it refuses a directory under `/tmp`, which the Builder's sandbox cannot see.
- `packaging/flathub/README.md` is rewritten around what is ready and the few steps left to the maintainer: fork, write the manifest and `flathub.json`, generate the sources, build and lint, try it, and open the pull request in their own words. It states the facts a manifest has to respect and what to disclose. The old steps had the maintainer copy the agent's manifest with one source changed, which the policy forbids.
- `flathub.json` is deleted: it was agent-written and belongs to the submission.
- The test manifest's header says it is never submitted, nor anything derived from it, and its cargo build passes `--ignore-rust-version`, so a local test build gets past the blocker below.
- `docs/BUILD.md`'s release line says `scripts/bump-version.sh` already updates the MetaInfo and names the recipe.
- `.gitignore` covers a local test build's `builddir`, `repo` and `.flatpak-builder`.

## Checks

- `just flathub-sources 1.0.3 <dir>`, run from outside the checkout, wrote files byte-identical to those of flatpak-builder-tools' current upstream commit, run on its own. A bad rev and a `/tmp` directory each stop with their error.
- At 1.0.3, the MetaInfo passes `appstreamcli validate --pedantic` and `flatpak-builder-lint appstream`; the desktop file passes `desktop-file-validate`.
- A `flathub-build` of the test manifest from the 1.0.3 tag (the git source Flathub builds) ran `npm ci` and `npm run build` offline, then stopped at cargo's version check: the crates declare `rust-version` 1.100.1, the pinned toolchain, and the GNOME 51 runtime's `rust-stable` extension has 1.98.0, the newest Flathub offers. `cargo +1.98.0 check --workspace --all-targets --ignore-rust-version` passes, so only the declaration blocks it. Lowering it moves dependency resolution too (edition 2024 resolves against `rust-version`), so it is left to the maintainer; the README names the blocker.
- With `--ignore-rust-version` added to a copy of that test build, `flathub-build` built and installed 1.0.3, and `flatpak-builder-lint repo` passed on its output. Under Xvfb with a private session bus, twice: the app booted to the frontend's `ready` with no warning or error line; the second boot loaded the identity the first minted; a second launch exited while the first kept running; and `flatpak run --command=agaric-mcp` printed its usage. Whether the first window comes forward, LAN sync, notifications, audio and the file portal need a desktop session and another device, so they stay on the maintainer's list. The test install and its data were removed afterwards.
