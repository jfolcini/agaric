# Session 5413 — The texts for 1.1.1, `just` 1.60.0, and a flaky quit test

The Microsoft Store listing says what is new in 1.1.1, in its four languages. The entries are what a person notices since 1.1.0, with the update note first: a device with 1.1.1 does not sync with one that still has 1.1.0 or older, because the engine format changed with one document per vault (#7901).

`just` moves to 1.60.0: the `stale-pins` lane went red once that version was past the seven-day cooldown. The four sha256s are the ones in the publisher's own `SHA256SUMS`, and the new version reads the `justfile` to the same dump as the old one.

A comment in `scripts/file-fuzz-findings.mjs` still described the mutation filer's parent issue, which #7979 removed.

`tray::tests::macos_waits_until_the_page_has_saved` failed once in the review of #7982, on a loaded machine. Reproduced by running it 24 at a time: 8 of 72 runs failed, 0 of 120 after the fix. The test destroyed its window while the mock app's thread had not started its loop. The mock then removes the window without `ExitRequested`, so nothing let macOS go before the ten-second limit. The test now starts once the app reports `Ready`. The app itself is not affected: its page can only say that it has saved once the app runs.
