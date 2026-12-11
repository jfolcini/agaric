# Session 4784 — Remove the one-off Play key export

`export-play-signing-key.yml` (session 4783) did its job: the Play Console's app signing key for `com.agaric.app` is now the release key (SHA-256 `6C:E4:B2…`), the same one that signs the GitHub APK, so a phone moves between the two as an ordinary update. Its first run was rejected because the `release` environment only lets tags deploy. The maintainer allowed `main` for one run, and that rule should be removed again.

This deletes the workflow, the `pepk` pin, and the `last-modified` upstream reader that only that pin used.

Ran: `node --test scripts/pins.test.mjs`.
