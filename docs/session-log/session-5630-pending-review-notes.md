# Session 5630 — Review notes left by #8221, #8227 and #8228

Five leftovers. Three are code (`makeDay`, the date choices of the agenda filter, `DatetimeInput`), one is a comment, one a value in CSS.

## Decisions

- **Escape on a `datetime`'s date button keeps dropping a typed time.** With the calendar closed it leaves the whole field, as Escape in the time does. Escape that only closes the calendar does reach the wrapper, through the portal, and its `contains` check ignores it. `DatetimeInput.test.tsx` pins both.
- **The first `holdUndo` of `useBlockTags.handleCreateTag` stays.** It was noted as covering a write with no undo entry. Removing it changes two things: the app's end no longer waits for `create_block`, so a quit there creates the tag and never applies it; and an undo pressed meanwhile is sent before `add_tag` instead of after it. The comment names the first.
- **`--message-room` is 4.5rem on a phone held upright.** At 320 px the buttons of *Pasted N blocks* take two rows in German, Spanish and French, and at the end of the page the message lay 2 px over the last line's row, its words 8 px clear. English and Portuguese fit one row.

## Traps

- Resizing a mobile Playwright viewport resizes its screen with it, so a low window also matches `max-device-height`. A keyboard is `viewport` low with `screen` tall.
- `uncoverCursor` keeps the cursor clear, not its row, so after a paste the page can stop short of its end. `--message-room` only counts at the end, and a spec of it scrolls there.
- Awaiting a toast's `getAnimations()[].finished` rejects when a slide is cut short. `paste-message-touch.spec.ts` reads the resting place from the toaster instead, as `messageTop` does.

## Seen red

- `npx vitest run src/components/properties/__tests__/DatetimeInput.test.tsx`: with the wrapper's `contains` check gone, and with only the time's Escape dropping the time. The new test failed each time.
- The same file and `ListEditor.test.tsx` with the window listeners' condition inverted: the two page-press and page-hide tests.
- `npm run typecheck`: a choice in a list that `DateChoice` lacks, and a `DateChoice` with no label.
- `npx playwright test e2e/paste-message-touch.spec.ts -g French` at 4rem: 2 px over.

## Ran green

`just check-fe` (149 related test files), and `npx playwright test` over the agenda, journal, date property, paste, caret and cut-off specs. The bridge, WebdriverIO and whole Playwright lanes are CI's.
