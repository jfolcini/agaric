# Session 4561 — store publishing: AppImageHub, Snap, Microsoft Store, Google Play

The maintainer listed the stores to publish Agaric in, then narrowed them to Snap, the Microsoft Store and Google Play: the AUR had closed account registration, and Flathub forbids AI-written manifests and AI-opened pull requests, so it stays in the maintainer's hands.

**Done outside the repository**

- AppImageHub's discovery bot had already opened [AppImage/appimage.github.io#7535](https://github.com/AppImage/appimage.github.io/pull/7535) for Agaric. It failed on 0.13.1 (glibc 2.39, and the firejail sandbox refused `AppRun.wrapped`). A `/retest` passed on 0.27.0, with `screenshot-ok`; the PR waits for their maintainer. No second PR was opened.
- The snap name `agaric` is registered from the snapcraft.io dashboard. The store reviews it by hand and keeps it private until then.
- Build-only dispatches of `publish-snap.yml`, `publish-aur.yml` and `publish-msstore.yml` for 0.27.0 all passed. None had built a package before: every earlier run stopped at its notice. They produced a 24.3 MB snap, an AUR package, and a 24.6 MB MSIX that warns about the 0.x version and the placeholder identity. The maintainer chose to release 1.0.0 rather than add a permanent +1 major offset for the Store, which refuses a version starting with 0.

**Pull requests**

- #7184: the 1.0.0 release stopped at its bump commit: `cargo deny` failed on RUSTSEC-2026-0620 in `curve25519-dalek` 5.0.0, which comes in through `ed25519-dalek` under `iroh`. Both lockfiles take 5.1.0 and nothing else.
- #7183: the AppImage embeds `gh-releases-zsync` update information, and the release uploads its `.zsync`, as AppImageHub's test suggested. linuxdeploy-plugin-appimage skips the `.zsync` without a word when `zsyncmake` is missing, so both the release upload and `ci.yml`'s build fail without it. Tried locally on a 0.27.0 AppDir with the plugin build `pins.txt` pins.
- This PR: Google Play. Tauri's `android build` already produced an unsigned App Bundle that nothing used. The release now signs it with the release key, using `jarsigner` because `apksigner` refuses a bundle, then attests it and attaches it to the release. `publish-play.yml` uploads it the way the snap and Store workflows upload theirs. `jarsigner -verify` exits 0 on an unsigned file, so the step reads its `jar verified.` line; capturing the output first keeps `pipefail` from killing `jarsigner` when `grep -q` exits early. Ran the signing block from `release.yml` against a throwaway PKCS12 keystore: green as written, red when the bundle is left unsigned. Ran the decide step through all five of its paths.

**Open**

On Android the app checks GitHub for a newer release and offers a button to the releases page (#6546). A copy installed from Play must turn that off, as the store copies on desktop do through `self_update_disabled`, before the first Play review.
