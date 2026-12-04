# Session 4656 — The resolve store reads the batch cap instead of copying it

The follow-up to the sweep that merged #7283, #7284 and #7285. Only #7284's review left an open note: `TARGETED_PRELOAD_MAX_IDS` in `src/stores/resolve.ts` was a hand-kept copy of `MAX_BATCH_BLOCK_IDS`. The caps parity test (`src/__tests__/backend-caps.test.ts`) does not check it, and `resolve.test.ts` sized its fixtures with the literals 5000 and 5001. So the next cap bump could miss it.

The store now imports `MAX_BATCH_BLOCK_IDS` from `@/lib/ipc-helpers`, which the parity test already pins to the Rust constant. The copy is deleted, and its reason (past the cap a targeted preload falls back to the full scan, which is always a superset, #3321) moves to `narrowToTargetedIds`. The test sizes its at-cap and past-cap sets from the constant.

**Trap that no longer applies.** Session 3216 rejected this import because `useSyncTrigger.test.ts` mocks `@/lib/ipc-helpers` without the constant, and the store read it at load. Every read is now inside a function the mocked tests never call. All five files that mock the module without `importOriginal` pass unchanged, and none of their output mentions the constant.

**Checks:**
- vitest: `resolve.test.ts` and the five files that mock `@/lib/ipc-helpers` without `importOriginal`, 200 tests.
- `npm run typecheck`; oxfmt and oxlint on the two files.
- Falsified: with `narrowToTargetedIds` refusing at the cap (`>=`), the at-cap test went red at `expected +0 to be 1` on the `batch_resolve` count.
