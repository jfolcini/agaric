# Session log — numbering and format

`docs/session-log/README.md` owns layout, numbering, and immutability; this file covers what a PR workflow adds.

**Number:** one log per PR, numbered by `node scripts/next-session-log.mjs` when you commit it. The script counts `main`, the branch and the open PRs' logs, not a sibling still building, so two can meet; that stops nothing. A committed number is settled: never push to change it, neither when a sibling merges a higher one nor when another PR took the same (`docs/session-log/README.md` § Layout splits a merged duplicate). `node scripts/next-session-log.mjs --rename <file>` moves a log the `session-log-numbering` guard refuses when you first commit it, and fixes the H1 the guard checks against the filename; stage both paths.

**Format:** the first line is `# Session NNNN — <title>` (a real H1). Then short prose for a future agent: what the session set out to do, the decisions and traps, what shipped (PR numbers), and which suites actually ran. Not a review diary: no round-by-round narrative, workflow snippets, or metadata.
