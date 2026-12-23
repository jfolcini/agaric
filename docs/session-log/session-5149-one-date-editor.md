# Session 5149 — One date editor for rows, blocks and properties

#7603, PR 8, the date line. A task row, a block, a property and a query table's cell each had an editor of their own, and they read different words: the property's had no calendar, the block's no quick picks, and a custom date property in the block's drawer was a plain text box that took only `YYYY-MM-DD`.

`DateEditor` (`src/components/common/`) is the one editor: a field, the quick picks and the calendar. It writes nothing; each surface wraps it with its own write (`DateChipEditor` for a row, `BlockDatePicker` for a block, `DateField` for a property). `useDateInput` and the property row's own `DateEditor` are gone.

Decisions and traps:

- The words are three layers. `parseDate` stays narrow, since a query uses it to tell a date from a text; `typedDay` adds weekdays, for the palette and the link picker; `readDateField` adds `tom`, `eow`, `eom`, `3d`, `3 days` and `15th`, for date fields only. A tag named "tom" must not turn into a day in a picker.
- The field starts empty and the calendar shows the current date. A field holding the current date had to be cleared before a word could be typed. `Enter` on an empty field writes nothing, so a query's cell is emptied with *Clear*; `e2e/query-table-columns.spec.ts` emptied the field and pressed `Enter`.
- "Could not parse date" waits for a pause in the typing, or Enter: "tomo" on its way to "tomorrow" is no error. The day that was read shows at once.
- A property offers no *Clear*: the row's own X removes it, and the backend refuses a property with no value. A query's cell deletes the property, so it does.
- An Escape pressed while a popover is still closing goes to that popover, not to the drawer under it. A spec waits for the editor to be gone first.
- The date fields of filters, *New meeting* and the Pages batch bar are still the browser's own.

Reds:

- `e2e/date-editor.spec.ts` on `main`'s build: a row's editor has no calendar, a block's has no *Next week*, a property has no button to press.
- `typed-day.test.ts`: `readDateField` cut to `typedDay` fails every new word; `typedDay` widened to take them fails the test that keeps "tom" a word for the palette.
- `BlockListItem.test.tsx`: a *Clear* that does nothing on a row's calendar button, or shows with no date, fails.

Mutants left alive on changed lines, each with no visible effect: `defaultMonth` spread when there is no date, the focus a query cell asks for after a pick (the popover gives it back anyway), and class names.

Tests that typed into the old inline field now open the editor (`src/__tests__/helpers/date-field.ts`); one assertion on a write changed: an emptied due-date field in the block's drawer no longer saves an empty date, since the row's X removes it. `useDateInput.test.ts` went with the hook.

Review, all fixed: the query-table spec above; a *Clear* test that passed only after its neighbours had loaded the editor; a write when the day picked is the one a property already has (`DateField.test.tsx`, red first); an assertion on a test id that is gone; `journal.typeDateLabel`, a `_typos.toml` entry and a translators' note left behind.

A flake met on the way, on `main` too: `BlockTree.test.tsx` opens the real query builder, whose tag search asks for tags once it has been open for 300 ms, so a slow run failed whichever test it was in. The shared stub answers now; a test held open past the debounce failed before and passes.

A second one: in `e2e/task-rows-undo.spec.ts` the front toast could cover the older toast's *Undo*, since sonner spreads its stack only under the pointer (1 run in 12). The helper points at the stack first (36 of 36).

A third, seen in CI: `e2e/task-checkbox-rows.spec.ts` read a task's text and its date one after the other, and on a tag's page the blocks move up in between when *Pages* turns out to be empty after them. With that answer held back 2 runs in 24 failed with CI's numbers. The spec reads both at once now (24 of 24).

A fault of this change, found by `e2e/property-datetime.spec.ts` on the bridge: the save of a picked day reset the time being typed after it. Each part follows its own saved value again, as on `main` (`DatetimeInput.test.tsx`, red first).
