# Session 4793 — Android builds fetch Maven Central from Google's mirror

`main` went red on `android-build` (run 49114291672) and on the deep checks' `android-launch` job: Maven Central answered 429 to the Kotlin 2.4.21 build files for the whole of GRADLE_OPTS' retry window. The Gradle module cache did not help: no `gradle-modules-` entry existed any more, and the job saves one only after a green build, so a 429 on a cold cache could not heal itself.

The fix routes Maven Central through Google's mirror (`maven-central.storage-download.googleapis.com`) with an init script, `.github/gradle/maven-central-mirror.init.gradle.kts`, which the three Android jobs (`ci.yml`, `android-launch-smoke.yml`, `release.yml`) copy into `~/.gradle/init.d`. It rewrites every `repo.maven.apache.org` repository to the mirror and puts the mirror ahead of the plugin portal, which otherwise redirects Kotlin's modules to Maven Central. Dependency verification is unchanged: it checks hashes, not the host. Local builds are untouched.

Checked with Gradle 9.9.2 on a scratch project shaped like the generated scaffold (a `kotlin-dsl` buildSrc, `google()` + `mavenCentral()` everywhere): with the script no request reached `repo.maven.apache.org`; without it, the build went there. The real check is this PR's `android-build` run.
