# Session 5708 — frontend mutants before 1.2.1

The frontend mutation lane on c485058c left thirteen new survivors, in the code of #8344 and #8356, and no report for `date-utils`.

- `vault-import`: the log line for an attachment that cannot be read is asserted.
- `history-utils`: `readFirstPage` is tested where the entry it ended with is a page's last, shares its moment or its number with another entry, and where the history was empty before. Two survivors cannot be caught and are in `mutation-accepted.tsv`.
- `meeting-dialog`: a recording of exactly the limit is sent.
- `date-utils`: #8348 took out the tests' own storage clears, which `src/test-setup.ts` makes needless, but the lane ran this module without that file, so a week starting on Sunday leaked into the next test and Stryker stopped before its first mutant. The module has `setup: true` now.

Ran: `node scripts/run-mutation.mjs history-utils meeting-dialog date-utils`, which leaves accepted survivors only; the `vault-import` line was falsified by hand.
