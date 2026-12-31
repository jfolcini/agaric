# Session 5655 — the emulator checks on Android 16

`android-launch-smoke.yml` booted Android 14, whose WebView 113 does not show the paste fault of #8258: `main`'s app before that fix passes `android-e2e-block-paste.mjs` there (run 53048775436), and fails it on Android 16, WebView 133 (run 53052494650, nothing pasted). The pinned image is `36_r02` now, so the check can go red.

`android-e2e-entry-points.mjs` told *All pages* by `checked`, which Android 16 did not give for that segment (run 53052496964: the sheet was open and the wait ran out). It waits for *Open full search…* now, which only that segment has.
