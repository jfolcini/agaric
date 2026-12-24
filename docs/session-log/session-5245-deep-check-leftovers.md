# Session 5245 — What the deep checks of 24 December left

Run 51530270488 ended with two red lanes, `stale-pins` and `e2e-coverage-map`. Its fuzz, bench-slo and desktop-boot lanes were green.

- `syft` is pinned at 1.58.0 (`just pin-bump`). The Linux archive was fetched again through `scripts/pins.sh` and its binary reports that version; the macOS and Windows sha256s are trusted on first use.
- `e2e/coverage-map.json` is the run's own artifact, built on eb80b10c2 with every spec of both lanes passing: five specs added. The lane is red whenever the committed map lacks a spec. `horizontal-overflow-helper.spec.ts` stays out of it, as before: it runs no app code.
- `verification-metadata.xml` loses the two Kotlin DSL 6.6.4 components (a note on #7338). `scripts/patch-android-build.sh` accepts only Gradle 9.9.2, and the one Kotlin DSL plugin version in that distribution's jars is 6.7.13. No Android SDK here, so the proof is the PR's android-build job.

Ran: the `pins`, `e2e-related` and `e2e-coverage-map` self-tests, and the hooks over the changed files. Not shown: `stale-pins` green, since a cloud session cannot read the GitHub releases it compares with.
