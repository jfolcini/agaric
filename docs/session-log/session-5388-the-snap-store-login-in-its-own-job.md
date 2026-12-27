# Session 5388 — The Snap Store login in its own job

`publish-snap.yml` had one job, in the environment `snap-store`, that built the snap, started it and released it. The maintainer asked for two, so that the job with the Snap Store login builds and runs nothing.

`build` has no environment and no secret. It hands over the `snap` artifact, its file name and its sha256. `publish` runs in `snap-store` with `permissions: {}`, and releases the file only when the artifact holds that one file with that sha256.

Decisions:

- `build` cannot see whether the secret exists, so the "not set up yet" notice is deleted. Without credentials `snapcore/action-publish` stops with `login_data is empty`, `publish` fails, and the watchdog reports it after a release.
- The newest-release check moved from the first step into `publish`. "Re-run failed jobs" now re-runs `publish` alone, so in `build` the check would not run again, and an old release's run could be re-run over a newer version. The cost: an old Release run that is re-run builds its snap before it is refused.
- `permissions: {}` is enough for both reads: `download-artifact` without a `github-token` uses the run's own artifact service, and a public repository's releases need no permission.
- `pins.txt` stays as it is. Its comment on the snaps names the build, which installs all of them, snapcraft included; `publish` installs only snapcraft. A change to that file makes CI run every lane, so the review had the one-word edit dropped.

What ran:

- The hand-over step's own shell, taken from the workflow: green with the right file; red with a changed, an extra, a renamed and a missing file.
- A build-only dispatch on the branch (1.1.0, `publish=false`): the snap was built and started, and `publish` was skipped.
- A throwaway branch (`claude/snap-handover-probe`; the proxy refuses to delete it, so the maintainer does) with the real `publish` job minus its environment, secret and release step, and a stand-in file for the snap: the download and both checks passed with `permissions: {}`, and again when the failed job was re-run alone; tag 1.0.0 was refused as not the newest.
- The pre-commit and manual hooks over the changed files, and the watchdog's and the pins' tests.

Not run: the release to the store from the new job. The next release is its first real run.
