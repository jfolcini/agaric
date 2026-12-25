# Session 5352 — The mutants in what a moved page keeps

Tests only, after session 5332: the operators, match arms and guards of the changed engine files, which that session had not run, and `loro_sync.rs`.

- They were compiled into one build too, each behind an environment variable. An operator became a `match` on it, an arm got one more guard.
- The end of a pull that keeps one of two copies had no test in which this device had written on the other, nor one in which it had deleted it.
- A local move of a page that two docs still hold, between the two halves of a pull that was cut off, had no test.
- One mutant is accepted: a loop that asks for the change before the first one gets none, and ends as its condition would end it.
