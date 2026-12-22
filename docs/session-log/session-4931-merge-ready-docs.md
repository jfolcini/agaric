# Session 4931 — a doc that moved on main no longer costs a CI run

Maintainer decision of 2026-12-22: a PR needs no second CI run when the only files of it that changed on `main` since its tested commit are Markdown or the root `mutation-accepted.tsv`, as long as git merges them without a conflict. `scripts/merge-ready.sh` leaves those out of its "main moved" overlap and names them in the ok line. A conflict is the `mergeable` check's (`mergeable_state` dirty), so nothing new looks for one.

## Trap

Leaving out by the overlapping name alone is not enough. When the PR renames `notes.md` to `notes.ts` and `main` edits `notes.md`, the overlap is only the Markdown name, yet the merge puts `main`'s edit into code. A name counts when any change on either side that carries it also carries a code name.

`docs/architecture/ci-and-tooling.md` still said "since its merge base"; it now says the commit CI tested and points at `.github/AGENTS.md` for the exceptions.

## Reds

`node --test scripts/merge-ready.test.mjs`, before the change: the `docs/BUILD.md`-only, `mutation-accepted.tsv`-only and Markdown-plus-code tests fail, the first two on the exit code (1, expected 0), the third because `docs/BUILD.md` was listed as an overlap. The near-miss and rename tests pin what already held, so each was shown red with `just falsify scripts/merge-ready.sh <old> <new> -- node --test scripts/merge-ready.test.mjs`:

- `. == "mutation-accepted.tsv"` to `endswith("mutation-accepted.tsv")`: only the `something/mutation-accepted.tsv` test fails.
- `untested: endswith(".md")` to `untested: contains(".md")`: only the `docs/x.mdx` test fails.
- `($both - $code | join(", ")), ($both - ($both - $code) | .[])` to `($both | map(select(untested)) | join(", ")), ($both | map(select(untested | not)) | .[])`, the filter by name alone: only the rename test fails.

Only this test file ran; the diff touches no application code.
