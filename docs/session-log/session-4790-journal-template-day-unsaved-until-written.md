# Session 4790 — A templated journal day stays unsaved until written in

Javier: with a journal template set, opening the journal made today's page appear created though nothing was written in it.

The cause: the Daily view auto-creates today on arrival (`useJournalAutoCreate`), and the backend copies the template into every new day inside `create_page_in_space` (`apply_journal_template_in_tx`, #5395), so every day the journal was merely opened became a page with the template's blocks.

Decision: keep the backend as it is and stop the arrival create when the space has a journal template. The Daily view shows today's template as a static preview (`loadJournalTemplatePreview`, the same walk and variable expansion as `insertTemplateBlocks`); clicking it, or `n` / Enter, runs the existing `handleAddBlock`, so the backend creates the day with the template and the caret lands on its first block. A day nobody wrote in never exists, so page lists, search and sync never see it, with no new state to filter. Without a template the arrival create is unchanged.

Rejected: creating the day and discarding it when left untouched. Telling "untouched" apart durably needs an op-log or content comparison, the page still exists while on screen and syncs a create and a purge, and a killed app leaves it behind.

Boundary: the day is created when the user clicks into the template, not on the first keystroke; a click with no typing still leaves a page.

Ran: vitest for `JournalPage`, `useJournalAutoCreate`, `template-utils`, `src/components/journal`, `src/hooks`; `npm run typecheck`; oxlint; the new bridge spec in `e2e/templates.spec.ts`.
