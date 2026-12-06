# Session 4672 — review notes from #7299

The reviewer's one non-blocking note on #7299 (calendar month and year pickers): two throw guards in `src/components/ui/calendar.tsx` guarded states that cannot happen.

- `useCalendarView` threw when the picker context was missing. The custom components it served are rendered only by `<Calendar>`, inside its provider, so the hook is gone: the context defaults to a typed placeholder and the components read it with `use(CalendarViewContext)`.
- `useDisplayedMonth` threw on an empty `months` array. DayPicker always renders a month, so it now reads `months[0]` through a cast.

Checks: a refactor with no behaviour change, so the existing tests are the check. `npm run typecheck` and oxlint are clean; `calendar.test.tsx`, the journal component tests and the block-tree tests pass.
