# Session 5360 — A waiting page moved again

Tests only: the engine mutants of the full mutation run on `cf7697f` that `main` did not kill.

- The user moves a page that waits for another device's move. Nothing in the engine's own tests asked whether the writes on record for the page and its blocks are dropped, once the new doc has them, or whether those of a block its old doc still holds stay. One test asks both, and that the new doc says how much of the old one this device had.
- A property set on a block that its space's doc lost is counted for App health. Only a block in no space had been tested.
