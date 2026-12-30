# Session 5608 — the Android reminders check follows Quick capture and the date sheet

Asked: why the nightly Android start test failed on 30 December (run 52744252291, `android-e2e-reminders.mjs`: the captured task "never reached the journal"), after it passed on the 29th; and why run 51320895445 failed on the 23rd.

**No capture was lost.** The line was in the journal, as `agaricselected…[ ] agaricreminder…`. `android-e2e-entry-points.mjs` leaves a selected text in Quick capture, and since #8063 that text outlives the app, on purpose. The reminders script counted on `am force-stop` to clear it, so it typed its task at the end of the older text, and a `[ ]` in the middle of a line is no task. The label dump of a failed step is worth reading to its end: it held the answer.

Two more steps behind that one had gone stale:

- The date sheet of `/due` keeps the keyboard away on a phone (#8074), and the script waited for the cursor in its field. It taps *Tomorrow* now, as a finger does.
- The message of a capture stays eight seconds since it has *Undo* (#8089). At the emulator's 320 px it lies over the slash menu, so a tap on *DUE* before then hits the message. The accessibility dump lists what is covered too. The script waits until the message is gone. At 412 px it stands clear of the menu.

The check for the date was weak from the start: it looked for `Due ` anywhere, which the sheet's own title, *Due date*, has. It asks for the date on the task now.

The script now selects what the field holds before it types, and fails at that step unless the field holds the task alone.

Reproduced on the mock in Chromium at the emulator's 320×640: with the older text kept the journal gets the one joined line; without it every later step finds its labels, up to the next day.

The run of 23 December stopped earlier, in `android-e2e-safe-area.mjs`: the welcome's button had left the keyboard open, and the bottom bar is away while typing. #7740 fixed that the same day.

On the emulator the first version of this fix passed to the end (run 52843789341), where `main` failed on the same joined line at the same time (run 52842783855). The reviewer found the message over the menu, which that run had missed by a second or two.
