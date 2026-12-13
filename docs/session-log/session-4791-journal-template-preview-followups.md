# Session 4791 — Journal template preview: daily-only lookup, mutants killed

Follow-up to #7429, asked by Javier after merge.

- Reviewer note: `useJournalTemplatePreview` looked the journal template up on every journal mount; it now loads only in the daily view, the one view that shows it. A JournalPage test pins that weekly mode issues no `journal-template` lookup.
- The diff-scoped mutation report left four survivors in `template-utils`, all equivalent as written. Rather than accept them, the code no longer holds them: `expandTemplateBlock` takes the context object instead of rebuilding it per `pageTitle`, `loadJournalTemplatePreview` takes a non-null space (the hook skips the load without one), and `isRecordingPlaceholder` takes `string | null`, so its `?? ''` callers and that line's accepted-equivalent entry are gone. A local `run-mutation.mjs template-utils` run leaves only survivors already in `mutation-accepted.tsv`.

Ran: vitest for `JournalPage`, `template-utils`, `useJournalAutoCreate`, `src/components/journal`; typecheck; oxlint; `node --test scripts/*.test.mjs`; the mutation run above.
