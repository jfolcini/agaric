# Session 5587 — the journal: Month, what a week finished, and Quick capture and meetings

Asked: the entries of #8048 for the journal, second half, and for Quick capture and meetings.

## What changed

### The journal

- **Month on a phone** used its upper half and showed a day as dots and a number. Now a tap on a day lists its first words and its tasks under the grid, at first those of the day you come from; a second tap opens the day. A finger that slides over the grid turns the month.
- **Month in a window** writes as many tasks in a cell as the row has room for, two at least, where two tasks and "16 more" stood over an empty cell. Pointing at a cut task shows all of its words, and a mouse that slips selects nothing.
- **The columns of a past week** have *Completed* under their tasks, with a count that opens onto what was finished that day.
- **A day whose only line is empty is not written on**, unless the day itself has a property or a tag, in Month, in the date picker and for *Hide empty days*: pressing + and changing one's mind marked the day for good.
- **Today** first goes to the week or month that holds today, if that is elsewhere or out of sight, and opens today from there. It had no effect in Week and Month when today was in sight.
- A dragged task that waits on ‹ or › turns the week or the month. The sheet a hold opens is headed by its task. The days' headings in Week and Stream are the dates, on one level. *Today* is a word from 640 px on with a mouse, and the date keeps its side of the bar.
- The calendar's week numbers take a whole fingertip.

### Quick capture and meetings

- **Quick capture**
  - Opened with the system-wide keys while the window was hidden or minimised, it puts the window back once it closes. A window that was only behind others stays: no system puts that back alike.
  - A note goes above a blank last line of the day, not under it; so do the link of a new meeting and what an agent adds. That line is left alone, because it may be open in the editor, whose save would replace what was written into it.
  - Several captures in a row show one message, the last one's, with its *Undo*.
  - In the command palette it has the pen its button has, and its keys.
  - A double tap on its button, or on *Search*, on a phone leaves the caret in the field: the second tap landed on the sheet's bare ground and took the keyboard away. This holds for every sheet.
- **New meeting**
  - It asks for title, day and template. *Add a recording* shows the audio, transcript and summary.
  - A title that is taken on that day is refused at the title, with a button that opens the meeting that is there.
  - A meeting from a template has no blank line above the template's any more, unless there is a recording or a summary to put on one, or the template has a `<% recording %>` line.
  - A blank title is sent as the word the field shows, so the page has that name in every language.
- **A meeting with a date on the day it is for** is named once in *Due*, not twice in one row.

## Left out, or gone before

- C2-20, a field in the journal's calendar to type a day into: *Go to…* takes a date.
- S8-22 needs a look at a real phone first.
- S5-14, the picture of the day while the app starts, is large and stays open.
- J1-04 went with #8084, W3-17 with #8088.

## Traps

- "Nothing written on it" cannot be read from the first line alone: a line without words can hold a file, a tag or a date, so the last question is the one the clean-up of blank lines asks (`carriesNothing`).
- The swipe is not on Day and Week: there a sideways slide belongs to the row under the finger.
- A held task that is let go is let go before React hears the end of the touch: `data-lifted` is gone by then, so a swipe has to be told on the way. A test that puts `data-lifted` there by hand and leaves it cannot show this; the browser test on a tablet does.
- With `PW_PORT` on a port that is not served, Playwright builds `dist` itself, also while a file is broken on purpose.
- `MeetingResult.recording_block_id` can be `null` now, for the agents' `add_meeting` too.
- `core:window:allow-hide`, `core:window:allow-minimize` and `core:window:allow-set-position` are new in `desktop.json`. Without them the window stays and the log has a warning, nothing else.
- A Mac calls a minimized window not visible, so `isMinimized` is asked first.
- An X11 window manager gives a hidden window a new place when it comes back, unless it asks for its own (`sendAway`, as `hide_window` in `tray.rs`).
- Not handled: the window is hidden, the keys open Quick capture, the user closes the window to the tray with the dialog open and opens it from there. Closing the dialog then hides the window. `visibilitychange` would tell, but a Mac sends it for a covered window too, as when text is copied from the other program.

## Reds

`node scripts/falsify.mjs <file> <old> <new> -- npx vitest run <test>`, each red at the assertion named for it: the swipe of a held task, the hold on the rows of *Completed*, a first line that is a task, the day listed at first, a property and a tag on the day itself. The swipe was red in the browser too.

The same for Quick capture and meetings: the three states the window goes back to and its being forgotten, the keys in the palette and their absence on Android, the message's `id`, the page named once, the sheet's ground with its body, the place kept on Linux, the mock's blank last line with each thing that can be on it, and in the dialog the default title, the refusal, its end on a new day, the folded fields and their focus. In Rust, the line above the blank one and the recording that nothing asks for.
