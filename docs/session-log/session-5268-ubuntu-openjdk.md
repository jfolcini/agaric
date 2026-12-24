# Session 5268 — the Android jobs take Ubuntu's OpenJDK 17

`main` was red in `android-build`: `setup-java` got a 403 for the Temurin download. The maintainer chose Ubuntu's OpenJDK 17 instead.

- **One composite action, `.github/actions/openjdk`,** used by `android-build`, the launch smoke, and `release.yml`'s Android build and `sign` jobs. `sign` ran on whatever Java the runner image had; it takes the pinned one now. The action fetches both `.deb`s through `pins.sh fetch` before it touches apt, installs their dependencies through `apt-install` and the two files with `dpkg -i`, and fails when `java` or `JAVA_HOME` is not the pinned JDK.
- **`apt-get install ./jdk.deb` does not install that file** when the archive has the same version: it downloads the archive's copy. The first version of this branch did that, and the reviewer caught it; a repacked `.deb` with an extra file in it shows `dpkg -i` uses the local bytes.
- **The URL is Launchpad's `+files`,** not `snapshot.ubuntu.com`: both keep superseded versions and serve the same bytes, but a snapshot URL needs a date that `pin-bump` cannot work out from a version.
- **The `ubuntu:` upstream is `exact`:** `compareVersions` ranks 17.0.21+9 above 17.0.21.1+2, so a point release would have read as current.

Shown red: one changed digit in the JDK's sha256 stops the fetch step with nothing installed; the check step on this box's own Java 21 fails, naming both homes. Run locally on Ubuntu 24.04 with the pinned Java: the action's scripts, then `sign`'s signing step on the 1.0.12 APK and App Bundle with their signatures removed and a throwaway keystore (`apksigner` and `jarsigner`, sign and verify). The rest of `sign` runs only in a release. Suites: `pins.test.mjs`, `apt-install-action.test.mjs`.
