# Session 4702 — Gradle verification for the Tauri 2.13 stack

Main's `android-build` on the Tauri 2.13 merge (#7333) failed Gradle dependency verification. #7333's own CI was cancelled when it merged, so the pull-request path that regenerates `verification-metadata.xml` never ran.

## What shipped

- `src-tauri/gen/android/gradle/verification-metadata.xml` trusts the three artifacts behind the failure. They are the `org.gradle.kotlin.kotlin-dsl.gradle.plugin` 6.7.13 pom, plus the jar and module of `gradle-kotlin-dsl-plugins` 6.7.13. Each sha256 was computed from the file `plugins.gradle.org` serves.
- Gradle stops at the first configuration that fails, so other artifacts may be missing too. If so, this PR's `android-build` regenerates the whole file, and `gradle-verification-commit` commits it to the branch for review.

## Checks

- On the PR, `android-build` must pass on the final metadata.
- `android-launch-smoke.yml` is dispatched on the branch, because a `wry`/`tao` move can change Android JNI initialisation, which CI's build alone does not show.
