# Session 4882 — Kill the classify span mutants left by #7526

The confirming `mutants-frontend` run on `main` (run 50799796750) found two new survivors in `classify.ts`: the `[]` initialisers of `consumedSpans` and `quotedSpans`, each replaced with `["Stryker was here"]`. Session 4877's `buildFreeText` tested a span with `s <= i && i < e`. A string in place of a span pair compares as `NaN`, so the bogus span was never "within" and both mutants were equivalent. The test now reads `!(i < s || i >= e)`, which is the same for numbers but takes a non-numeric span as covering every index. The consumed mutant then drops all text, and the quoted mutant keeps every run of whitespace, so existing tests kill both.

Ran: `node scripts/run-mutation.mjs classify classify-word` (no survivors), `file-mutation-survivors.mjs --lane frontend --dry-run --known-body-file /dev/null` (no new findings), `npx vitest run src/lib/search-query`.
