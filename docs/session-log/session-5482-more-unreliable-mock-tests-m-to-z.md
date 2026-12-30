# Session 5482 — more unreliable tests of the mock lane, m to z

Asked: as session 5474, whose first find merged before the rest was looked for. The browser was slowed two to twenty times (`Emulation.setCPUThrottlingRate`), which showed faults a busy processor did not.

## Found and fixed

- **`onboarding-first-run`, *the gestures wait for the search opened from the first line*: the app was at fault.** Red 9 times in 9 with the browser slowed twice: the sheet that names the two gestures lay over the search just opened and took its keyboard. It waits for a free screen, looking twice a second, and what a menu row opens comes only once the menu has gone, so a look fell between the two; the search's sheet is loaded on first use as well, which widens the gap. Two looks in a row must find nothing now, and the search counts from the moment it is asked for. The test is unchanged: 9 of 9 slowed four times, and each test of the gestures 60 of 60 with the processor busy.
- **`clock.pauseAt` one second after a time read in the page, in eleven specs of all shares: the tests were at fault.** A page that takes longer than that second to answer is past it, and the pause fails with "Cannot fast-forward to the past": met in `sync-events` with the browser slowed twenty times. `pauseClock` in `e2e/helpers/gestures.ts` stops a minute ahead, as three tests did already.
- **From the review of #8095:** the welcome, closed over a day whose lines are there and none with the caret, kept what was typed for five seconds and lost it. It keeps the letters now only while *Start writing* looks for the line, or the journal has none yet.

## Red first

- `GestureCoachMark.tsx` with one look, and without the search's store: the unit test for each goes red.
- The pause held up by 1.5 s: seven of ten tests red before, the same ten green after.
- `WelcomeModal.tsx` with each part of the condition taken out: the unit test for each goes red.
