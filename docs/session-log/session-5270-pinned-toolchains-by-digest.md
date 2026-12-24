# Session 5270 — the toolchains that build what ships, checked by digest

The second of two PRs for the maintainer's rule (known digest, checked at install, 7 days old). The first is session 5266.

- **Rust:** `pins.txt` has the sha256 of the channel manifest of the pinned stable and nightly. rustup checks components against the manifest it fetched itself, so `pins.sh verify-rust` compares the hashes in the manifest it kept with the pinned one before anything is built. Not the file's own sha256: rustup writes the manifest out again in its own layout.
- **Node and npm:** `setup-node` (the composite) puts the verified archive in the runner's tool cache, where `actions/setup-node` finds it and downloads nothing. Every job now goes through it, the weekly test on the `engines.node` floor included (`node-floor` in `pins.txt`). npm installs itself from its verified tarball, offline and with `--ignore-scripts`; Node's own npm 11 ran a test package's postinstall without that flag.
- **Android:** `scripts/install-android-sdk.sh` unpacks the platform, build-tools and NDK from verified zips in `ci.yml`, `release.yml` and `android-launch-smoke.yml`, in place of `setup-android` and sdkmanager. `boot-emulator.sh` replaces the emulator action, which downloads the emulator unchecked.
- **The pinned Android packages were not the ones in use.** The generated project compiles against API 37 and AGP asked for build-tools 36.0.0, so Gradle used the image's copy or fetched its own while the workflows installed `android-36` and 36.1.0. Tauri's plugin modules are Gradle modules of their own and name `android-36`. The platform pin is now 37.0, `patch-android-build.sh` sets the platform and build-tools of every module from `pins.txt`, and `android.builder.sdkDownload=false` makes a missing package an error.
- **Trap: API 37.0 needs a `package.xml`.** sdkmanager writes it; without it AGP says `Failed to find target with hash string 'android-37.0'` with the platform in place.
- **Trap: a workflow's `env.ANDROID_HOME` is empty** unless a step set it; the runner's own variable is not in that context. `setup-android` used to set it, so `install-android-sdk.sh` does now.
- **Trap: on the runner, avdmanager and the emulator look for the AVD in different places** (`XDG_CONFIG_HOME` is set), and adb is not on PATH. The emulator action and `setup-android` covered both; `boot-emulator.sh` and `install-android-sdk.sh` do now.
- **Signing** uses the pinned build-tools in the release and the smoke test, not the newest ones the image has.
- **Chromium:** `scripts/install-chromium.sh` fetches the two builds Playwright drives and puts them where `playwright install --dry-run` says. A Playwright bump that moves them fails naming the `just pin-bump` it needs. Its ffmpeg is gone: no config records video.
- **release.yml uses the npm Tauri CLI,** as `ci.yml` does, instead of compiling `tauri-cli`.
- `pins.txt` and `install-android-sdk.sh` now trigger the Android lane.
