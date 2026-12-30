# Session 5482 — more unreliable tests of the mock lane, m to z

Asked: as session 5474, whose first find merged before the rest was looked for. The browser was slowed two to twenty times (`Emulation.setCPUThrottlingRate`), which showed faults a busy processor did not.

## Found and fixed

- **`onboarding-first-run`, *the gestures wait for the search opened from the first line*: the app was at fault.** Red 9 times in 9 with the browser slowed twice: the sheet that names the two gestures lay over the search just opened and took its keyboard. It waits for a free screen, looking twice a second, and what a menu row opens comes only once the menu has gone, so a look fell between the two; the search's sheet is loaded on first use as well, which widens the gap. Two looks in a row must find nothing now, and the search counts from the moment it is asked for. The test is unchanged: 9 of 9 slowed four times, and each test of the gestures 60 of 60 with the processor busy. The sheet comes up to a second after the last thing now, so the test that types a second line types for longer than that.
- **`clock.pauseAt` one second after a time read in the page, in eleven specs of all shares: the tests were at fault.** A page that takes longer than that second to answer is past it, and the pause fails with "Cannot fast-forward to the past": met in `sync-events` with the browser slowed twenty times. `pauseClock` in `e2e/helpers/gestures.ts` stops a minute ahead, as three tests did already.
- **`touch-gestures`, *hold-and-release opens BlockContextMenu…*: the app was at fault.** Red about 1 time in 12 with the browser slowed four to six times: Escape did not close the menu. dnd-kit tells of a drag's end only once the drag's start has rendered. A finger lifted right at the hold's threshold came before that, so the block tree went on dragging and claimed every Escape, and with it the back gesture, until the next drag. The query board, the table headings and the rescheduled tasks start their drags with the same sensor, which renders the start at once now.
- **`table-math-code-edit`, *an equation of several lines…*: the test was at fault.** It looked once for the source after a click and clicked again where it was not there yet; by then the source was open and nothing was left to click. Red 9 times in 20 slowed four times, 0 in 20 with the second click gone: one click opens it, as the test above it says.
- **`view-change`, *the first Agenda and the first calendar…*: the test was at fault.** The parts loaded ahead had to come within 15 s of the test's start, and the app's own start took most of that. The wait begins once the app is there.
- **From the review of #8095:** the welcome, closed over a day whose lines are there and none with the caret, kept what was typed for five seconds and lost it. It keeps the letters now only while *Start writing* looks for the line, or the journal has none yet.

## Red first

- `GestureCoachMark.tsx` with one look, and without the search's store: the unit test for each goes red.
- `reorder-dnd.ts` without the render at the start: a drag tells `start` and no `end`, by mouse and by finger, and both unit tests go red.
- The pause held up by 1.5 s: seven of ten tests red before, the same ten green after.
- `WelcomeModal.tsx` with each part of the condition taken out: the unit test for each goes red.
