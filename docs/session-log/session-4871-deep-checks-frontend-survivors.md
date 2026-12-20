# Session 4871 — Frontend mutation survivors and the stale e2e coverage map

The first manual all-lanes run of `scheduled-deep-checks.yml` on `main` (run 50681726436) left two reds this PR clears.

- **`mutants-frontend`:** 15 findings past `mutation-accepted.tsv`, all in the space-file tag code (#6277): `spaceTags` in `export-graph.ts` and `restoreTag` in `vault-import.ts`. The export test now carries a tag with a null colour, an empty colour, an empty key list, a key list holding a number, and one missing from the batch answer, plus a space with `MAX_BATCH_BLOCK_IDS + 1` tags whose stub refuses an oversized batch as the backend does. The restore test reads each tag's rows by presence and compares with `toStrictEqual`, since `toEqual` let a `color: undefined` row pass, and adds a tag with an empty key list. Two mutants are equivalent and recorded in `mutation-accepted.tsv`: the `props[tag_id] ?? []` placeholder, and `parseTag`'s always-true colour arm.
- **`e2e-coverage-map`:** the committed map lacked five specs merged since it was built (`lacks` red), so no change picked them. `e2e/coverage-map.json` is that run's artifact.

Ran: `node scripts/run-mutation.mjs export-graph` and `vault-import`, then `file-mutation-survivors.mjs --lane frontend --dry-run` over the reports (no new findings); falsified `restoreTag`'s colour and empty-list guards (red on the strict compare and on the warnings list); `npx vitest run` on both test files; `npm run typecheck`.
