# Session 5637 — The last two mutant issues, and new random histories every week

## What was open

- **#5960, `page-block-ids`.** `at === null` in `handleDrop` was recorded as equivalent: ProseMirror asks `posAtCoords` of the same point first and returns on null. The record counted its column from the start of the line, the script from the start of the code, so the issue came back. The condition can be tested after all, by calling the handler, and the record is gone.
- **#6106, `op.rs`.** The five mutants of `OpPayload::property_key` are killed by the test #8232 added; the issue was last written by a run on the commit before it. Each was made by hand on `main` and seen red.

## Decisions

- **A lane of its own for random sync histories.** `search_random_histories` ran weekly with its defaults, the same 20 seeds every time. `random-histories` takes 3,000 new ones with two devices and 2,000 with three; the run number sets the first seed, so a re-run repeats them.
- **What its first run found.** One history in 3,000 and one in 2,000 failed, both by the test's judgement, not by the app's doing; the judge now knows both cases.
  - Seed 2971014: C erases a character and undoes that; B, who has not synced, erases it too. The character stays. The judge took that for deleted text come back, because it only allowed for an undo made after both erases.
  - Seed 2971070: A tags a block and undoes that; B, who has not synced, tags it. On both devices A's removal wins, so A sees no tag, and deletes the page for good. The judge took the tag for lost unseen.
- **Pictures.** README and AppImageHub, taken again on 0d71b557f8 with `just pictures`.
- **`watch-prs.sh`** names a job that ran into its time limit. Such a job ends cancelled, so a pull request showed nothing red while its required check had failed.

## Traps

- A slice from inside a block (`doc.slice(1, …)`) opens at the text, so `holdsPageBlock` is false and `handleDrop` returns before the null check matters. The first version of the test passed with the mutant for that reason.
- `someProp('handleDrop')` asks every plugin; one of them reads `event.dataTransfer`, which a bare `MouseEvent` lacks.
