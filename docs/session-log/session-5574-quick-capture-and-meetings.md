# Session 5574 — quick capture goes back where it came from, and a meeting asks for less

Asked: the entries of #8048 for Quick capture and templates, second half: capture and meetings.

## What changed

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

## Traps

- `MeetingResult.recording_block_id` can be `null` now, for the agents' `add_meeting` too.
- `core:window:allow-hide`, `core:window:allow-minimize` and `core:window:allow-set-position` are new in `desktop.json`. Without them the window stays and the log has a warning, nothing else.
- A Mac calls a minimized window not visible, so `isMinimized` is asked first.
- An X11 window manager gives a hidden window a new place when it comes back, unless it asks for its own (`sendAway`, as `hide_window` in `tray.rs`).
- Not handled: the window is hidden, the keys open Quick capture, the user closes the window to the tray with the dialog open and opens it from there. Closing the dialog then hides the window. `visibilitychange` would tell, but a Mac sends it for a covered window too, as when text is copied from the other program.

## Reds

`node scripts/falsify.mjs <file> <old> <new> -- npx vitest run <test>`, each red at the assertion named for it: the three states the window goes back to and its being forgotten, the keys in the palette and their absence on Android, the message's `id`, the page named once, the sheet's ground with its body, the place kept on Linux, the mock's blank last line with each thing that can be on it, and in the dialog the default title, the refusal, its end on a new day, the folded fields and their focus. In Rust, the line above the blank one and the recording that nothing asks for.
