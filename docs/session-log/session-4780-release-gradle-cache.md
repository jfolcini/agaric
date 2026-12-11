# Session 4780 — the release Android job restores Gradle's modules from main

The 1.0.8 release run (48675379346, attempt 2) failed `android-build-and-release` while configuring `:buildSrc`: Maven Central answered `429 Too Many Requests` for `kotlin-gradle-plugin-annotations:2.4.21`, the retries in `GRADLE_OPTS` (8 tries from 2 s) ran out, and Gradle disabled the repository. Every desktop build had passed, so the release could not publish.

- **Change:** the job restores `ci.yml`'s `gradle-modules-release-…` entry before the build, with the path and key `android-build` saves it under, restore only, as `android-launch-smoke.yml` already does. With a warm cache the build downloads nothing from Maven Central.
- **Why it is allowed on a publishing lane:** #3542 took the Rust and npm caches off this job because a restored `target/` tree or binary is an unverified input to the signed APK. A Gradle module is not: Gradle checks every module, cached or downloaded, against `src-tauri/gen/android/gradle/verification-metadata.xml` on every build. The maintainer asked for the cache here. The Rust and npm caches stay off. The "Free up runner disk space" comment no longer says every restore cache was removed.

Ran: `prek run --files .github/workflows/release.yml` (actionlint and zizmor included) passed. The latest `main` CI `android-build` job (run 48684151254) logs `Cache restored from key: gradle-modules-release-46f9…`, so the entry this step reads exists on `main`.

Not shown red: the failure is Maven Central rate-limiting the runner, and only a release tag runs this job. The next release is the first run of the step.
