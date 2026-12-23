# Session 5004 — the release waits for the maintainer

Part of #7646, the first of three PRs on `release.yml`. `publish-release` now runs in the `release-publish` environment: the maintainer installs the draft on a device or two and approves. #3076 had removed that wait because a draft made the updater's address return 404; `releases/latest` ignores drafts, so it no longer does.

After the approval, right before publishing, the job runs `gh attestation verify` on every asset, naming the workflow, the tag and the commit (a moved tag lets a newer run replace the files of a draft that waits). The files that are never attested are a list, so an unknown file fails. Published releases are immutable since 2026-12-22: every job that uploads to the release is in `publish-release`'s `needs`, and no other workflow writes to one.

Also here:

- The AppImage smoke waits for `boot: space bootstrap, sweep and repairs done` instead of the first log line, which a boot stuck in the migrations also reaches. The line is `info` from the same target as the old one, so a release build writes it to the same file; on 1.0.12 it comes 0.15 s after the old one.
- The verification recipe in the release notes could not work as printed: its globs said `agaric_*` for files named `Agaric_*`, and `agaric-*.spdx.json` matches five files where `gh` takes one. It is one command now, with the version filled in.
- The Android release job no longer restores Gradle's modules. Gradle checks the modules, but a cache entry is unpacked with absolute paths allowed, so it can hold more than modules.

Each script was cut out of the workflow with a YAML parser and run:

- **Draft check, on the published 1.0.12:** all 26 attested assets verify, the 19 others are skipped. Red on an unknown file, a changed file, a draft with no attested file, the wrong tag, and the wrong commit.
- **Smoke:** the 1.0.12 AppImage passes on the first attempt. A stub that logs the first lines and then hangs passes the old script and fails the new one.
- **Recipe:** substituted by the step's own code and run as printed, it passes.

`gh release download` was replaced by a copy in these runs, because GraphQL is refused in a cloud session. What only the next release can show: the wait and the approval, the download of a draft by this job, and its `attestations: read` token.
