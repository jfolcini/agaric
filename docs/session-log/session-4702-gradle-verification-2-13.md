# Session 4702 — Gradle verification for the Tauri 2.13 stack

Main's `android-build` on the Tauri 2.13 merge (#7333) failed Gradle dependency verification. #7333's own CI was cancelled when it merged, so the pull-request path that regenerates `verification-metadata.xml` never ran.

## What shipped

- `src-tauri/gen/android/gradle/verification-metadata.xml` trusts the three artifacts behind the failure. They are the `org.gradle.kotlin.kotlin-dsl.gradle.plugin` 6.7.13 pom, plus the jar and module of `gradle-kotlin-dsl-plugins` 6.7.13. Each sha256 was computed from the file `plugins.gradle.org` serves.
- Gradle stops at the first configuration that fails, so other artifacts may be missing too. If so, this PR's `android-build` regenerates the whole file, and `gradle-verification-commit` commits it to the branch for review.
- They were. The 2.13 `tauri-cli` generates the Android project on AGP 9.5.2 and Kotlin 2.4.21, so the PR's `android-build` regenerated the file (6e08c8536), adding those artifacts and keeping the 9.3.1 and 2.4.0 entries. Three of the new hashes were checked against the files upstream serves, and all three matched: the AGP `gradle-9.5.2.jar` and the linux `aapt2-9.5.2` jar from Google Maven, and `kotlin-stdlib-2.4.21.jar` from Maven Central.

## Checks

- On the PR, `android-build` must pass on the final metadata.
- `android-launch-smoke.yml` is dispatched on the branch, because a `wry`/`tao` move can change Android JNI initialisation, which CI's build alone does not show.
