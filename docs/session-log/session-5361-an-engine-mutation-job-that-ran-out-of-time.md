# Session 5361 — An engine mutation job that ran out of time

`mutants (agaric-engine, 18, 22)` of deep-check run 51863274973 (on `cf7697f20`) went red: it had tried 79 of its 82 mutants when its 90 minutes were over. The three were run by hand: two are caught, and the third is on the accepted list.

The number of jobs follows from the slowest runner, as in session 5356. There the baseline took 212 s and a viable mutant 77 s (41 s to build, 36 s for the tests), so a job has room for 67. The list has 1802 mutants: 22 jobs get 82 each, 27 get 67 with none to spare, 28 get 65.

`agaric-sync` and `agaric-store` still fit by the same rule. `max-parallel` stays: 63 jobs, 14 at a time, are five rounds, as 57 were.
