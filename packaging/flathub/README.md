# `packaging/flathub/`: ready, except the steps Flathub reserves for a person

**Status as of 2026-12-06, checked against [Flathub's requirements](https://docs.flathub.org/docs/for-app-authors/requirements): not submitted.** Everything Flathub lets an AI agent prepare is ready. What is left is what its generative-AI policy reserves for a person ([#6660](https://github.com/jfolcini/agaric/issues/6660)):

- **The manifest.** "Flathub manifests must not contain AI-generated or AI-assisted content. Disclosure does not exempt manifests from this restriction." An AI agent wrote [`io.github.jfolcini.Agaric.yml`](io.github.jfolcini.Agaric.yml), so it is a local test build only, never submitted, and neither is anything derived from it.
- **The pull request.** AI tools must not open or automate it, or write its commit messages, its description, or replies to reviewers.
- **The disclosure.** The submitter discloses the AI-generated material in the app and its Flathub packaging. Reviewers can still turn the app down over it.

**One blocker is not the policy: the Rust version.** Every crate's `rust-version` equals the toolchain `rust-toolchain.toml` pins (#640), and Flathub's newest `rust-stable` extension is older, so cargo stops at its version check before compiling anything. The code itself compiles on the extension's Rust. No release builds on Flathub until `rust-version` is lowered to the extension's version or the extension catches up.

## What's ready

| Piece | State |
|------|-------|
| [`io.github.jfolcini.Agaric.metainfo.xml`](io.github.jfolcini.Agaric.metainfo.xml) | Valid under `appstreamcli validate` and `flatpak-builder-lint appstream`. `scripts/bump-version.sh` adds each release's `<release>` and pins the screenshot URLs to its tag, so any release can be submitted once the Rust version builds. |
| [`io.github.jfolcini.Agaric.desktop`](io.github.jfolcini.Agaric.desktop) | Valid under `desktop-file-validate`. Tauri generates its own, but that one ships an empty `Categories=` and `Icon=agaric`. |
| [`screenshots/`](screenshots) | Real captures of the app, which the MetaInfo names. |
| `just flathub-sources <rev> <dir>` | Writes a release tag's `cargo-sources.json` and `node-sources.json` with the generators `org.flatpak.Builder` ships, the same ones Flathub's own docs name. They are generated, not written, and not committed here. |
| [`io.github.jfolcini.Agaric.yml`](io.github.jfolcini.Agaric.yml) | AI-written, for local test builds only. It builds the checkout it sits in on `org.gnome.Platform` 51 and installs it, which is how the app's behaviour inside the sandbox gets checked before you write yours. |

The MetaInfo and desktop files come into the Flatpak from the release tag, so the submission itself carries only your manifest, your `flathub.json`, and the two generated files.

## What you do

1. **Fork and branch.** Fork [`flathub/flathub`](https://github.com/flathub/flathub) with "Copy the master branch only" unchecked, clone it, and branch off `new-pr`.
2. **Write the manifest**, `io.github.jfolcini.Agaric.yml`, yourself. What it has to do is under [What the manifest has to do](#what-the-manifest-has-to-do).
3. **Write `flathub.json`**, limiting Flathub's build to `x86_64` with `only-arches`: it is the one Linux architecture releases are built and tested on.
4. **Generate the sources** into the clone. Run this from the Agaric checkout, with the release tag; it prints the tag's commit, which your manifest names:

   ```bash
   just flathub-sources <tag> <path to your flathub clone>
   ```

5. **Build, install, and lint**, as [Flathub's submission guide](https://docs.flathub.org/docs/for-app-authors/submission) does it, from the clone:

   ```bash
   flatpak run --command=flathub-build org.flatpak.Builder --install io.github.jfolcini.Agaric.yml
   flatpak run --command=flatpak-builder-lint org.flatpak.Builder manifest io.github.jfolcini.Agaric.yml
   flatpak run --command=flatpak-builder-lint org.flatpak.Builder repo repo
   ```

6. **Try it** on a Wayland session: write a block and find it after a restart; launch a second time and see the first window come forward; pair and sync with another device on the LAN; get a due-task notification; attach a file; export a page and find it in Downloads; play an audio attachment and record a voice note; open an `agaric://` link; run an MCP client with `flatpak run --command=agaric-mcp io.github.jfolcini.Agaric`.
7. **Submit.** Commit those four files, push, and open the pull request against `new-pr` from GitHub's web page, titled "Add io.github.jfolcini.Agaric", following Flathub's template. In your own words, disclose the AI-generated material ([What to disclose](#what-to-disclose)) and explain the permissions ([table below](#permissions-and-why-each-one-is-there)). Answer the reviewers yourself, and drop the PR link into #6660.

## What the manifest has to do

These are the facts about the app it has to respect; how to express them is yours.

- **Identity.** App ID `io.github.jfolcini.Agaric` (the Tauri identifier stays `com.agaric.app`); the command is `agaric`.
- **Runtime.** `org.gnome.Platform` and `org.gnome.Sdk` 51, the newest, which ship the WebKitGTK 4.1 the app links against, with the Rust (`rust-stable`) and Node 24 (`node24`) SDK extensions.
- **Source.** The release from `https://github.com/jfolcini/agaric.git` by tag and commit, plus `cargo-sources.json` and `node-sources.json`. Flathub's build has no network.
- **Build**, offline, from the checkout root: `npm ci`, then `npm run build`, then a release `cargo build --locked --offline` of the `agaric` and `agaric-mcp` binaries from `src-tauri/Cargo.toml` with the `tauri/custom-protocol` feature and `SQLX_OFFLINE=true` (the queries are checked against the committed `src-tauri/.sqlx` cache, not a database). The npm in the `node24` extension can be older than `package.json`'s `engines.npm`, which `npm ci` refuses unless engine checks are relaxed.
- **Install.** Both binaries; `packaging/flathub/io.github.jfolcini.Agaric.desktop` and `io.github.jfolcini.Agaric.metainfo.xml`; `LICENSE`; and the icons `src-tauri/icons/<size>x<size>.png` (32, 64, 128, 256, 512) under the app ID's name.
- **Permissions.** Those in the [table below](#permissions-and-why-each-one-is-there), and no others.

## What to disclose

- **The app's code, tests and docs** were written with AI coding agents (Claude Code) under the maintainer's direction; their commits carry `Co-Authored-By` trailers. How far that goes is yours to state.
- **The MetaInfo file and the desktop file** were written by an AI agent, and an agent's script took the screenshots (real captures of the app).
- **`cargo-sources.json` and `node-sources.json`** are generated by flatpak-builder-tools from the release's lockfiles, not by AI.
- **The manifest and `flathub.json`** are yours.

## Permissions, and why each one is there

| `finish-args` | Used for |
|------|----------|
| `--socket=wayland`, `--socket=fallback-x11`, `--share=ipc`, `--device=dri` | The window and the webview. |
| `--socket=pulseaudio` | Playing audio attachments and recording voice notes. |
| `--share=network` | LAN sync between paired devices (mDNS discovery and QUIC, straight from the app's own sockets), plus link previews. |
| `--filesystem=xdg-download` | Exports. On Linux, saving a page, attachment, or export ZIP goes through the webview's own download, which writes to Downloads (`saveBlob` in `src/lib/attachment-utils.ts`). |
| `--talk-name=org.freedesktop.Notifications` | Due-task notifications talk to the notification service directly (`notify-rust`), not through the portal. |
| `--own-name=com.agaric.app.SingleInstance` | The name `tauri-plugin-single-instance` claims. Without it, a second launch goes unnoticed and two windows end up on the same database. |

Files get imported and attached through the webview's file chooser (which is the file portal in a sandbox), links and the data folder open through the sandbox's `xdg-open` (the OpenURI portal), `agaric://` links arrive via the desktop file's `MimeType`, and the database lives under `~/.var/app/io.github.jfolcini.Agaric/data/com.agaric.app/`, a path every Flatpak owns. There's no keyring and no Google Calendar access to ask for, because that integration is gone.

The sandbox does take a few things away. Check them in step 6, and mention them in the submission if they still hold:

- **Launch at login** writes its autostart entry inside the sandbox, where the desktop session never looks.
- **The QR scanner** used during pairing needs a camera, and the permissions grant none.
- **Self-update** is off under Flatpak (`self_update_disabled` in `src-tauri/src/lib.rs`), which is exactly what Flathub wants.
- **Coming from the `.deb` or the AppImage:** move `~/.local/share/com.agaric.app` to the path above before the first launch. Copying instead of moving leaves two installs sharing one sync identity.

## A local test build

To check the app inside the sandbox without a submission, generate the sources beside the test manifest and build the checkout:

```bash
just flathub-sources HEAD packaging/flathub
cd packaging/flathub
flatpak run --command=flathub-build org.flatpak.Builder --install io.github.jfolcini.Agaric.yml
```

The generated files and the build output (`builddir`, `repo`, `.flatpak-builder`) stay out of git.

## Every release after acceptance

Once the app is in, Flathub creates `flathub/io.github.jfolcini.Agaric`, and all future updates go there, never through a new submission. `scripts/bump-version.sh` already updates the MetaInfo for each release. In that repository, point your manifest at the new tag and commit and regenerate both sources files with `just flathub-sources`. Every year or so GNOME retires a runtime, and the runtime version has to move with it.
