# Session 4731 — keep the journal's create-block chord

Issue #7343, area `shortcuts`, after #7353 merged.

The issue's premise for `createJournalBlock` (Enter or `n`), that it fires only in a race, holds for today alone. `useJournalAutoCreate` makes today's page on arrival, but on a past or future day with no page the chord starts that day's page. Checked in the app on the mock: Alt+← twice, then `n`, creates a block and focuses it. The maintainer first chose to delete the shortcut, then, shown that, to keep it.

Shipped: the condition now reads "On a day with no page yet" in all five locales, `docs/features/keyboard.md` gains its Journal row, and `keyboard-shortcuts.spec.ts` presses `n` and Enter on two empty past days. It checks the block editor takes focus, then that each block is still there after leaving the journal and coming back.

Falsification:
- 'n and Enter on a day with no page yet…': `useJournalAutoCreate.ts` `!createKeys.includes(…)` → `createKeys.length > 0` → Block editor Expected focused.
- The help-sheet test's new condition assertion was red first: Received "When daily page is empty".

Ran: both tests with `--workers=1`, and the keyboard-config, i18n and help-sheet vitests.
