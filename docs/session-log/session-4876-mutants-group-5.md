# Session 4876 — Kill the accepted mutants in the agenda, date and tree helpers

Javier asked for the equivalent mutants recorded in `mutation-accepted.tsv` to be killed rather than kept. This PR takes group 5: `tree-utils.ts`, `agenda-filters.ts`, `agenda-sort.ts`, `date-utils.ts`, `block-tree-ops.ts` and `page-blocks-move.ts`, 68 entries.

Nearly every entry guarded code with no observable effect, so the code went rather than gaining a test:

- **Type-only guards:** the `y/m/d === undefined` narrowing in `formatCompactDate` and `formatGroupDate` became destructuring defaults; `sortByPage`'s always-true `!== null` pair became one `titleA !== titleB` branch; `nextSiblingId`'s `?? -1` became a cast; `selectionRuns` keeps its current run instead of re-reading `runs.at(-1)`.
- **Redundant checks:** `formatJournalTitle` parses with date-fns and round-trips through `formatDate`, which replaces the regex, the identity fast path and both arms of the month/day check (the day arm was only observable under `Pacific/Apia`, which Stryker's thread pool cannot set). `monthShortLabel` lost its range checks (the caller already has them), `computeSelectionRoots` its empty-selection return, `applyPostFilters` its no-predicate return, `planRunMove`'s fold scan its slot bound, `computeDropIndex` its null-parent ternary, `wouldCreateMoveCycle` its null-parent return, and `reconcileProvisionalMoveSuccess` its `!cur` and same-array shortcuts.
- **Ties:** clamps and the dead zone moved to `Math.min`/`Math.max`, `unionRanges` sorts, `computeDropIndex` compares in the post-removal list (where the boundary case is reachable, now tested), and `getParentId` tests deeper before equal.
- **Restructured:** the `tag` case of `translateFilters` collects tag values for `resolveTagFilters` instead of only breaking; custom-property entries are a tuple or `'is-set'`; `groupByPriority`/`groupByState` index pre-built buckets; the unfiltered cursor decodes anything invalid to `{}` (exhausted); `serializeSingleBlock` calls a new `serializeBlocks`; `touchedIds` is gone from every splice, since re-setting a kept row in `blocksById` is a no-op.

One entry stays, with a sharper reason: `groupByDate`'s Overdue key, because Overdue is built first and nothing ever has to sort past it. The equivalence ledgers in the test files for these modules are deleted.

Ran: `node scripts/run-mutation.mjs` on all six modules, then `file-mutation-survivors.mjs --lane frontend --frontend-dir reports/mutation --dry-run --known-body-file /dev/null`; falsified the new bad-JSON cursor test (the emptied `catch` rejects with a TypeError); `npx vitest run src/stores src/lib/__tests__`; `npm run typecheck`; oxlint.
