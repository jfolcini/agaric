# Session 5610 — Pending review notes: tasks, dates, properties and query results

The lines of #7338 about tasks, dates, properties and query results, blocking or not, in one PR.

Decisions:

- **`created:` and `edited:` count days of the device**, as every other date filter does. One function gives a day's start (`local_day_start` in `agaric-core`), for the back end's three readers of it.
- **A property goes by its shown name in screen-reader labels and in the tag page's messages** (*Reviewer value*, not *reviewer value*), so most of the diff in `e2e/` is that name. The rename, merge and type dialogs keep the key, which is what they are about.
- **A table waits for its properties** the first time, and keeps its columns while the next query is read. The *Done* panel reads the page titles with the rows.
- **The Agenda does not follow a task that moves.** The cursor goes with it, the scroll does not. Home, End and the arrows still scroll.
- **A value sent and then put back is sent again**: `useSavedDraft` knows that a write is on its way.

Left:

- A day picked alone in a list of dates with times is still dropped with the editor: the empty time beside it shows that it is not done. Writing it as the editor goes away was built and taken out, for × takes the editor away too and brought the property back.
- `useJournalAutoCreate` (`begin`): the window is only from a sync that makes the day's page to the journal's next read, and the letter typed in it would have to reach the editor of a page the view has not read.
- `usePageTemplateMeta` (`template`): without it `PageHeader` passes the complexity limit.
- Page mode's property drawer for several lines: it shows one block's values. The toolbar's date buttons already took all of them (#8126); the due-date key does now.
- Groups by week with a week that starts on Sunday were fixed by #8126.

Traps:

- CI runs vitest and nextest in Chatham time, where noon UTC is the next day. The blocks of `query_random_filters.json` were made on the edges of UTC days; they are now made in the quarter of an hour after 10:00 UTC, which is one day from UTC-10 to Chatham. Run what touches a day with `TZ=Pacific/Chatham`.
- The language `de` has no catalog in vitest, so a test of translated words adds one (`AgendaFilterBuilder.test.tsx`).
- `just e2e-bridge` seeds tasks for today and tomorrow: they stand above a test's own.

Reds, each `just falsify <file> <old> <new> -- npx vitest run <its test>` unless named otherwise:

- `src-tauri/agaric-store/src/backlink/filters.rs` and `filters/primitive.rs`, `chrono::Local` → `chrono::Utc`, nextest `devices_day` in Chatham time.
- `useVirtualizedGroupedRows.ts`, the `last.key === key` return gone: `e2e/agenda-virtualization.spec.ts` "far down".
- `useVirtualizedGroupedRows.ts`, `isFirst` for a drawn row gone: `e2e/agenda-projected-repeat.spec.ts` on the bridge.
- The `key` on `BesideChip` in `BlockDatePicker`; `today` in the memo of `useParsedQuery`; the letter rule of `readDayWord`; `isHeld` in `undo-message.ts`; `wasOpen` in `PagePropertyTable`; `isDraft && !written` in `BlockPropertyDrawer`; `send` and `drop` in `InlinePropertyChip` and `QueryCheckboxCell`; `isSending` in `DatetimeInput` and `PropertyField`; `clearDates` and `dueDate` in the row and block menus.
- The menu's `onOpenAutoFocus` on a phone: `e2e/date-editor.spec.ts` "Pick a date…".
- `isComposingKey` gone from `PropertyDefinitionSheet`, `NewTaggedPage` and `PageTagSection`; `isSending` from `usePropertyRowEditor.ts`; `dueDate` from `ReferencingSections`; `dateChoiceLabel` from `AgendaFilterBuilder`; the `default` of `getPriorityLabel`; `reading` from `QueryResult`; `readAt === updatedAt` from `ResultTable`; the `await` of `readTitles` in `DonePanel`; `openDatesPicker` from `page-tasks.ts`.

The review's findings: the day written on closing (above), names still built from the key, two notes that said the engine reads a day as UTC, a refused tick without a test and four renamed values in `e2e/page-source-edit.spec.ts` were fixed. Dropped: a refused save of a draft that ends after the drawer moved to another block marks that key there; it needs a refusal and a switch within one save.
