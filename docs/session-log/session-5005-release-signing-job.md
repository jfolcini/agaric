# Session 5005 — one release job signs

Part of #7646, the second of three PRs on `release.yml`. The signing secrets were used by the desktop matrix and the Android build. Now those jobs have no secret and no `release` environment: they build, attest and hand on unsigned files, and one job, `sign`, signs all of them.

- `sign` grew out of `generate-latest-json`, which already downloaded every updater payload. It checks the attestation of each file (workflow, tag and commit) before it signs anything, and verifies the updater signatures before it uploads them.
- Its tools are prebuilt: `cargo-tauri` from the Tauri release, pinned in `pins.txt`, and `zipalign`, `apksigner` and `jarsigner` from the runner image. The matrix legs no longer compile `tauri-cli`.
- The Android build hands its files on as a workflow artifact, so it no longer waits for the desktop builds. The maintainer approves `release` once, after everything is built, instead of twice.
- The Android SBOMs come from the build job, where the native library is. The SPDX one names the APK it was made from, so `sign` puts the signed APK's name and digest there.
- The macOS signatures now sign the files as named on the release, so the step that renamed the `.sig` files is gone.

The steps of `sign` were cut out of the workflow with a YAML parser and run in order with throwaway keys, on the desktop files of 1.0.12, an unsigned APK from a CI run and the 1.0.12 App Bundle with its signature removed:

- All 12 inputs of 1.0.12 pass the attestation check; a changed `.deb` or another commit stops the job before a signature.
- The seven updater signatures verify against the throwaway public key; a different public key, a changed payload, no key and a wrong password each fail. `latest.json` has the keys and URLs of the published one, and a missing `.msi` signature fails it.
- `apksigner verify` reports the same schemes as for the published APK, and `jarsigner` says `jar verified.`; a changed APK, an unsigned App Bundle and a missing keystore fail.

`gh release` was replaced by a copy in these runs, because GraphQL is refused in a cloud session. What only the next release can show: the artifact hand-over between the jobs, the attestation of the unsigned Android files, the runner image's Android and Java tools, and the approval of `sign`.
