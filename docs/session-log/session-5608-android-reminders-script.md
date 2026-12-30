# Session 5608 — the Android reminders check follows Quick capture and the date sheet

Asked: why the nightly Android start test failed on 30 December (run 52744252291, `android-e2e-reminders.mjs`: the captured task "never reached the journal"), after it passed on the 29th; and why run 51320895445 failed on the 23rd.

**No capture was lost.** The line was in the journal, as `agaricselected…[ ] agaricreminder…`. `android-e2e-entry-points.mjs` leaves a selected text in Quick capture, and since #8063 that text outlives the app, on purpose. The reminders script counted on `am force-stop` to clear it, so it typed its task at the end of the older text, and a `[ ]` in the middle of a line is no task. The label dump of a failed step is worth reading to its end: it held the answer.

Two more steps behind that one had gone stale and would have failed next:

- The date sheet of `/due` keeps the keyboard away on a phone (#8074), and the script waited for the cursor in its field. It taps *Tomorrow* now, as a finger does.
- The sheet's title is *Due date* (#8193), which passed for the date on the task, since the check looked for `Due ` anywhere.

The script now selects what the field holds before it types, and fails at that step unless the field holds the task alone.

Reproduced on the mock in Chromium at the emulator's 320×640: with the older text kept the journal gets the one joined line; without it every later step finds its labels, up to the next day.

The run of 23 December stopped earlier, in `android-e2e-safe-area.mjs`: the welcome's button had left the keyboard open, and the bottom bar is away while typing. #7740 fixed that the same day.
