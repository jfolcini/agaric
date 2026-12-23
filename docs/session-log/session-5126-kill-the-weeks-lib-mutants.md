# Session 5126 — Kill the week's mutants in the frontend libraries and stores

The frontend part of a sweep over what merged since the last whole mutation run (`0d3fd157`): the enrolled Stryker modules and the other `.ts` files under `src/lib/` and `src/stores/`, the changed lines only. The PR has the table per file.

**How.** Modules that are not enrolled ran from a scratch config with a range per changed hunk, against the tests that import them. Traps for the next such run:

- A run with the file's own unit test alone reports survivors that a component's test kills (`settings-index`, `preferences`, `integrity-report`, `page-blocks-reducers`). Rerun the survivors with the callers' tests before writing one.
- A `Timeout` on a loaded machine is not a kill. Each was run again on its own with a longer limit; what still timed out loops for ever.
- Stryker runs vitest in threads, where a test's own `TZ` is ignored: `last-edited`'s day boundaries are killed only with `TZ` set to a real zone outside.
- Mutants in the text or fields of a log call were left out as a class where the file is not enrolled.

**Code the mutants showed to be unneeded** was deleted: guards for a state no caller makes in `undo`, `undo-holds`, `space` and `spore-print`, a second reset in the import runner's test helper, a `?.` in `page-blocks-reducers`, a `+` in `word-starts`.

**Decisions.** The spore print is pinned by a digest of its drawing commands per look, since no single number in it means anything to a reader. Stored keys of preferences are asserted as text: a renamed key loses what the user chose.

**Also.** `space.ts` was run whole, for survivors from before this week. Two `template-utils` records that #7530 brought back are gone: a test kills one and the line of the other no longer exists. `sendText` in `page-blocks-reducers` was left alone, since the `claude/keep-peer-edits` branch rewrites it.

**A test that passed too early.** `SettingsView.search-index.test.tsx` compares the rows on screen with the search list, and stopped as soon as they agreed: before *Keep running* had its answer and showed. It now compares again at the end.

Ran: Stryker per file as above, `just check-fe`, and the pre-push verify over the range. No end-to-end lane ran here: `just e2e-related` picks each of them whole, which is CI's.
