# Session 5184 — The one-line row is measured while it stands still

CI on `main` went red on `journal-day-dates.spec.ts`, "grouped by page beside the notes, a row under Today with no chip takes one line": text and controls 591 px apart.

**Cause.** The test resized the window and then measured the title and the two controls one after another. The panel moves beside the notes at that width, and it could move between two of the measurements. Under load the old test failed twice in 60 runs.

**Fix.** The window has its size before the app starts, and all three are measured at one moment. 120 runs under the same load passed. It is still red when the row wraps onto a second line.
