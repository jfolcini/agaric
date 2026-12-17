# Session 4807 — Typed dates: last and this weekday, week, month and year words

Set out to close #7456, a gap found in the comparison review: `parseDate` rejected `last friday`, `this week`, `next month`, `+1y` and kin.

- New forms: `last <weekday>` (strictly before today), `this <weekday>` (today or the next one), `this week` (today, as `next week` is today plus seven), `end of week` (the coming Sunday), `next month`, `next year`, `in N years`, `+Ny`, with month and year steps clamped by date-fns.
- `parseDate` is pure and cannot read the week-start setting, so week words take Monday to Sunday; said in code and in the Logseq matrix row.
- No Rust parser mirrors this one.

Red: `npx vitest run src/lib/__tests__/parse-date.test.ts`, 10 failures of `expected null to be '…'`. Green: 65 passed. Also `npm run typecheck` and oxlint.
