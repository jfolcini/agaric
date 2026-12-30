# Session 5487 — The two-device test looks for every line it read

`e2e-tauri/sync-two-device.e2e.ts` › "a day both devices made keeps every line typed in page mode as
they merge" was red on `main` (run 52668201996): expected "walx", received "wakx". The day was
right in the screenshot; the test compared the wrong lines.

- The test types while a sync merges the open day into the other device's page, and kept only the
  last read of the page that goes away. In the red run that read held the second line without the
  first, so the second was compared with the day's first. The app's log agrees: the block the old
  page was refused is asked for at place 0, as in a page whose saved line is already gone. 48
  repeats on the same build, 30 of them with every processor busy, never showed that moment again.
- It now keeps every text it read and looks for each among the stored lines, in the order typed.
  Shown red with a typed line taken out of what is stored, and with the lines swapped.
- The order check says nothing in a run whose merge comes before the second line has three letters.
- Run on the app CI built from `main` (`WDIO_SKIP_TAURI_BUILD=1` with the run's
  `e2e-tauri-binaries` artifact, `--mochaOpts.grep` for the pairing and this test): no build needed,
  and each repeat takes seconds.
