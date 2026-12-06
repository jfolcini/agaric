# Session 4674 — the nightly Android launch lane restores Gradle's modules cache

`scheduled-deep-checks.yml` went red on its 2026-12-05 schedule run (47524344773), tracked in #3388: `android-launch / launch` failed configuring `:buildSrc` with `Could not resolve org.jetbrains.kotlin:kotlin-gradle-plugin-api:2.3.21`, `Received status code 429 from server: Too Many Requests` from `repo.maven.apache.org`, after the `GRADLE_OPTS` retries. It is the failure session 4556 fixed in `ci.yml`'s `android-build`; that log noted the launch lane had not hit it yet.

**Fix**

`android-launch-smoke.yml` restores the `gradle-modules-release-<verification-metadata hash>` entry `ci.yml`'s `android-build` saves on `main`, with the same paths and `restore-keys`, before the APK build. It saves nothing, so it adds no cache entry to the quota. The restore runs after the scaffold reset, which puts the tracked `verification-metadata.xml` back, so the key hashes the same file `ci.yml` hashes, and Gradle's dependency verification still checks every cached artifact. `.github/AGENTS.md` § Caches allows the restore: the workflows `release.yml` calls may restore caches as they ship nothing, and this one discards its APK. Its header and the `android-launch` job's comment in `scheduled-deep-checks.yml` said the lane restores no cache; they now say it saves none.

**Checked**

`ci.yml`'s `android-build` on `main` run 47533271776 logged `Cache hit for: gradle-modules-release-bdb14e73…`, so the entry exists. `prek run` over both workflows passes (actionlint, zizmor), as do the manual-stage hooks. The lane itself shows the fix only when it runs: a `workflow_dispatch` of `scheduled-deep-checks.yml` with `lanes=android-launch` on this branch, or the next nightly once merged.
