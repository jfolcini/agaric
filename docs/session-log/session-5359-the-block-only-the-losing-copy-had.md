# Session 5359 — The block only the losing copy had

Tests only: the one mutant the full mutation run on `cf7697f` found that `main` did not kill.

- A page moved to another space while this device, which had not heard, wrote a new block on the old copy. If `keep_latest_moves` reported that block as changed without putting it under the kept copy, it was in no doc any more, and every test was green. Now one asserts that the new space's doc and the live row both have it, under the page.
