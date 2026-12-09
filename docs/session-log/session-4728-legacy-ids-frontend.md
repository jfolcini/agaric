# Session 4728 — legacy item IDs out of the frontend, e2e, docs and CI

The maintainer asked for every mention of the pre-GitHub tracking-list IDs (`PEND-37`, `FEAT-4f`, `FE-H-22`, `H-12a`, `S-5`, `E2E-A9`, …) to go, except in session logs. This PR covers everything outside `src-tauri/`; the Rust side is its own PR so each runs only its own CI lanes.

## How the inventory was built

- Two regexes over `git grep` of `origin/main`, excluding `docs/session-log/**`, `src-tauri/migrations/**`, `public/**` and minified files: `[A-Z][A-Z0-9]*(-[A-Z]+)*-[0-9]+[a-z]?` and the letter form `…-[A-Z][0-9]+` (`SQL-A1`, `T-F3`). The first alone missed the letter form.
- Each prefix was classified by reading its hits. Standard ids (UTF-8, RFC, RUSTSEC, licences, `SM-5` the SuperMemo algorithm, `SM-X710` a phone model), test data (`"A-1"`, `WIP-1`, `ux230`), math (`N-1`) and key ranges (`F1-F24`) stay.
- Files that open PRs or unpushed `claude/*` branches were editing at the time are left for a final pass.

## What changed

- A tag that only labelled was deleted. An ID that named a concept became a plain name, from one shared glossary so both PRs read alike: "the unpaired-device gate", "the per-peer lock", "the boot-time op-log replay", "the `blocked_by` dependency warning".
- `#211 P2-5` and its siblings kept the issue pointer and lost the sub-item.
- Test and describe titles lost their IDs; e2e area tags stay last. `e2e/coverage-map.json` is keyed by spec file, not title (asked the #7340 session), so no map change.
- Local test identifiers built from an ID were renamed: `bug48EmptyResponse` and `BUG48_NOT_HANDLED` in `JournalPage.test.tsx`, and the `_maint127` / `_maint162` title suffixes.
- Out of scope and reported to the orchestrator: bare tokens with no dash (`D24`, `R27`, `#5160 D9`), mostly sub-items of current GitHub plan issues.

## Checks

- `npm run typecheck` and `npm run lint` are clean.
- `npx vitest run` over the 90 touched test files: 5697 tests pass.
- `node --test scripts/e2e-related.test.mjs` passes, so every renamed e2e title still carries its area tags.
