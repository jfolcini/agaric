# Session 5523 — settings, shortcuts and keyboard layouts

Asked: the first heading of the approved UX list (#8055), 19 entries. All are built; none was gone before.

## Shortcuts

- **A shortcut is set by pressing it** (V7-03, N5-14). `keyboard-config/record.ts` is `match.ts` the other way round and asks the same `chordKey`, so a key pressed on a German, French, Spanish, Greek or Russian keyboard gives the binding that the same press fires. Typing it still works. The field keeps `Ctrl+A`, `C`, `V`, `X` and `Z`; the characters of AltGr are typed.
- **An empty field is no key** (V7-19), for Quick capture too, whose stored `''` already meant "nothing stored", so no key is stored as `none`. Its row has *Reset to default* and the same hint.
- **The system holds the Quick capture key**, so its field takes only keys that arrive as pressed: `global-hotkey` asks for Shift with a symbol, has no name for `+` or `Ö`, and on a Mac registers a letter by its US place. A typed letter had that Mac fault before and keeps it.
- **Both editors work alike** (V7-05), and the message far below its field is gone, since empty is no fault any more. The same fault is J5-17+N5-24 in #8048.
- **`Ctrl+,` opens Settings** (V7-18, N5-26). A Russian keyboard types the comma with `Shift`, so `,` joined the symbols for which the matcher does not ask about `Shift`. The key at the US comma stays `б` there, as #8073 decided for `.`.
- **The filter** (V7-20, N7-25) reads keys in every spelling the field takes, finds *Customized*, and stays readable in a narrow window.
- **The zoom keys say the level** (N7-21), with *Reset*. `Ctrl` with the wheel still does nothing.

## Rows and words

- **A failed read of the reminder settings** (S6-04) says so with *Retry*, and the controls stay off: turning reminders on could write 09:00 over the stored time.
- **A window made narrow keeps the section open** (N7-05).
- *View at startup* and *Space at startup* (V7-07); more everyday words for *Find a setting* (V7-17); no key named where there is no keyboard (V7-23); no address advice without a paired device (V7-08, which is also V8-08+V9-20); *Check notifications*, *Integrity check* and *Custom CSS* are rows like the others, and *Importing into* stands under its title (V7-10, V7-11); the rail fits the longest French name (V7-13); the picture cards line up with their labels (V7-09); on touch a tap on a switch's text flips it (V7-14).
- **Task in Quick capture** (W3-10) writes `- [ ] ` before the caret's line or takes it off. The text alone says what is captured, so a kept draft and several lines need no state of their own. The button sets the field's `value`: after `setRangeText`, React missed an edit back to the old text, so plain text was captured as a task. Dates and tags wait for J4-33.

## Checks

- Every new or changed unit test was run against `main`'s code and is red there, green here.
- `interface-zoom.spec.ts` waited for the section list after the window shrank; it goes back to the list itself now.
