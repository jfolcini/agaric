# Session 5356: mutation jobs that ran out of time

Seven of the first 14 `mutants (agaric, …)` jobs of deep-check run 51863274973 (on cf7697f20) went red: 90 minutes were over before every mutant of the job had been tried, which left 16 untested.

Two causes, from the `outcomes.json` of the same jobs in this run and in run 51736046997, the day before:

- The random page-move tests grew and the everyday histories came in since then. They are the slowest tests of the package, and the scan ran them for every mutant. On one machine the scan's selection takes 77 s with them and 45 s without.
- The runners were slower: up to 138 s for a build and 96 s for the tests, where the day before had 101 s and 33 s.

The scan now leaves out `two_device_move_proptest`, `move_sync_proptest` and `everyday_history_tests`. Nothing is lost: the second phase runs the whole suite on every mutant the scan did not catch.

The number of jobs follows from the slowest runner. With 58% of the 96 s left for the tests, a mutant takes 138 + 56 = 194 s and the baseline 437 + 52 = 489 s, so a job has room for 25. The list has about 650 mutants. 26 jobs would get 25 each, with none to spare; 28 jobs get 24.
