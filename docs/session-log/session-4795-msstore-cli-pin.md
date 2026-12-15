# Session 4795 — msstore-cli 0.4.5

The deep checks' stale-pins lane went red on `msstore-cli` 0.4.4 behind 0.4.5, past the 7-day cooldown. Bumped with `pins.mjs bump msstore-cli 0.4.5`, which recomputed the Windows zip's sha256 from the download. Only `publish-msstore.yml` uses it, so the next release's Store submission is its real check.
