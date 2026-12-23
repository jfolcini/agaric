# Session 5139 — Search words that fit in no block have their own reason

#7619. A view with only search words that no query block can hold (`[[Page]]`, `state:TODO` as words) had *Copy as query block* off with "Search words and these conditions do not fit in one block", though it has no conditions. It now says "These search words do not fit in a block", in all five languages. The maintainer chose the text.

`viewQueryBlock` returns which of the two reasons holds instead of `null`. The row's test, over the old text, was red on the description a screen reader hears. Mutants on the choice and on the description are killed.

**A race in `pages-reopen`** turned this PR's CI red: the Pages list was fetched twice where the spec allows once. The backend announces a new block only after its rebuild, and the spec went back to Pages without waiting for that, so the event could land on the open list. Under CPU load 2 of 16 runs failed. `returnToPages` now lets the backend settle first, and the spec that types a block first waits for the write to be stored, as the text shows before it is. No failure in 44 runs under more load; still exactly one fetch.

**The next run** was red on `batch-toolbar-actions`, untouched here: the *Undo* of 5,001 deletes ran past the test's 60 s. The undo grows in line with the number of blocks, about 6 ms each on the unoptimised build, on a quiet machine; the runner was twice as slow. The step gets 180 s, and still has to bring every block back.
