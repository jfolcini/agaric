# Session 5253 — More Rust mutation jobs at once

The maintainer wants every mutant killed before 1.1.0, so the weekly Rust lane was dispatched on `main` (run 51564837495). Its 41 shards ran four at a time, and after 85 minutes the first four were still in their scan, which may take 90. Eleven rounds of that is most of a day.

`max-parallel` goes from 4 to 14: three rounds. The cap of 4 is older than the account's move to GitHub Pro, which allows 40 jobs at once (#7632). 21 would make it two rounds but leaves too little beside it for a `main` run and pull requests.

Checked: `node scripts/check-mutants-scope.mjs` and the hooks on the changed files. The lane was dispatched on the branch to see it run; its length and results are in the pull request, not here.
