# Session 5274 — the mutation-list check prints everything before it exits

`main` was red in `vitest (2)` on a9d8fe6, in `check-stryker-modules.test.ts`: the script's output had no last line. Nothing in that merge touched it.

- **Cause:** `check-stryker-modules.mjs` printed one line per problem and then called `process.exit(1)`. Node drops what a pipe has not taken yet. The test points the script at an empty folder, so it prints a line for every declared path; the list has grown until those lines no longer fit in the pipe while the test's process is busy.
- **Fix:** `process.exitCode = 1` and return, so the process ends once everything is written.

Shown red: a parent that starts the script and then stays busy for 1.5 s got 171 of 177 lines, without the last one; with a free reader 40 of 40 runs were whole. With the fix the busy parent gets all 177. Run locally: both parents, the script's `--self-test`, and the test file.
