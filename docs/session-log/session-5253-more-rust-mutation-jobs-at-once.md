# Session 5253 — More Rust mutation jobs at once

The maintainer wants every mutant killed before 1.1.0, so the weekly Rust lane was dispatched on `main` (run 51564837495). Its 41 shards ran four at a time, and after 85 minutes the first four were still in their scan, which may take 90. Eleven rounds of that is most of a day.

`max-parallel` goes from 4 to 14: three rounds. The cap of 4 is older than the account's move to GitHub Pro, which allows 40 jobs at once (#7632). 21 would make it two rounds but leaves too little beside it for a `main` run and pull requests.

The run on this branch (51579170710) then showed a second problem. All 12 `agaric` shards ended green, but none had finished its slice: 190 of the crate's 633 mutants were never tested, and only a notice in each job said so. The crate has grown since its shards were counted, and five of the twelve runners were slow.

- **26 shards for `agaric`.** On the slowest runner the baseline took 471 s and a viable mutant 186 s, so 90 minutes hold 26 mutants; 633 over 26 shards is 25 each, one to spare. By the average (363 s and 146 s) 20 would do, and the slow runners would truncate again.
- **A shard that stops part-way is red.** Its results are still uploaded, merged and filed; the weekly failure issue now names the lane.

Checked: `node scripts/check-mutants-scope.mjs` and the hooks on the changed files. The lane was dispatched on the branch to see it run; its length and results are in the pull request, not here.
