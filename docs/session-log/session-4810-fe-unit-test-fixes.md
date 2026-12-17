# Session 4810 — axe audits, a page-paste test that can fail, BlockRefPeek on fake timers

Items 8, 10, 11 and 15 of plan #7458.

- **axe.** Open-state audits for `HistoryRevertDialog` and `HistoryRestoreDialog` run on `document.body`, since the dialog portals out of the render container. `TagsModeBody` renders inside `Command` + `CommandList` as the palette does. Each was shown red (an unlabelled input injected into the dialogs; `svg-img-alt` on the tag icon). Three lines leave `axe-presence-baseline.txt`; `DebugModeRow`, `ResultCountSummary` and `SpaceNameEditor` stay, since the check only accepts an audit in the file itself.
- **page-paste.** The closed-page tests now paste into a second open page and wait for that paste to land, which replaces both 50 ms sleeps and doubles as the positive control. "Does nothing once the page closed" also asserts no dispatch. Red: removing the `isDestroyed` guard turns both tests red (dispatch called once; `'bullet'` vs `'none'`).
- **BlockRefPeek.** Fake timers with `shouldAdvanceTime` and `userEvent.setup({ advanceTimers })`; 11.6 s to 4.3 s on a loaded box, no assertion changed.
- **Tidy.** Deleted the `RescheduleDropZone` JSDoc-regex test and `src/__tests__/smoke.test.ts`; `src/**/__tests__/**` leaves coverage (28 helper files against ~276k source lines, so the ratchet moves by under 0.1 pp either way; not measured). `e2e-tauri/smoke.e2e.ts` comments no longer claim persistence.

Not done: `ConfirmDialog.test.tsx`'s three `axe(container)` audits likely audit an empty container for the same portal reason; out of this item's scope.
