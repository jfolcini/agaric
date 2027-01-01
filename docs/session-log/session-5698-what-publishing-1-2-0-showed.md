# Session 5698 — What publishing 1.2.0 showed

Small things found while 1.2.0 went to the stores, in one PR.

**The snap took three tries.** The first stopped where the job installs its own snap to start it: the Snap Store answered 408 for the assertion of a snap it depends on. `snap install` is now tried three times. The second built and started fine, but `publish` was handed the first try's file and its sha256 check refused it: the upload came before the start test, so a failed try left its artifact behind, and `download-artifact` takes the highest id among same-named ones, which is not always the newest. The upload is now the last step of `build`, so only a build that passed leaves one.

**AppImageHub** locked #7535 on 26 December and re-tests in pull requests of its own. The README there named the locked one for `/retest`.

**Two review notes:** one of the two spies in the reveal test that #8350's review found redundant is gone, and the comment on `VaultBytes::held()` says why a listed file's missing bytes are never read as an empty file (#7338).

Suites run: the retry loop against a stand-in `sudo` that fails zero to three times (goes on after up to two failures, stops the job after three), the vitest file of the reveal extension with the remaining spy shown red, the workflow linters. The moved upload first runs in a build-only dispatch of `publish-snap.yml` from this branch (run 53192432150, nothing sent to the store); the PR says how it ended.
