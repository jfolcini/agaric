# Session log — numbering and format

`docs/session-log/README.md` owns layout, numbering, and immutability; this file covers what a PR workflow adds.

**Number:** one log per PR. A session shipping its own PR takes `node scripts/next-session-log.mjs` when it commits the log. An orchestrator gives each builder its number in the brief instead, distinct numbers above the script's answer: the script counts `main`, the branch and the open PRs' logs, not a sibling still building. The `session-log-numbering` guard checks a number against `origin/main` and the branch, so a sibling that merges a higher number first pushes yours out of the window: `node scripts/next-session-log.mjs --rename <file>` moves it and fixes the H1 the guard checks against the filename; stage both paths.

**Format:** the first line is `# Session NNNN — <title>` (a real H1). Then short prose for a future agent: what the session set out to do, the decisions and traps, what shipped (PR numbers), and which suites actually ran. Not a review diary: no round-by-round narrative, workflow snippets, or metadata.
