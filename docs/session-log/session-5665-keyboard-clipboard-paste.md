# Session 5665 — lines from the phone keyboard's clipboard are pasted

Two faults on a phone: several lines tapped in Gboard's own clipboard left the caret inside the last word (#8277), and *New meeting*'s date opened as a popover at the top with one week in sight (#8278).

**The keyboard's clipboard.** Gboard commits its clip as typed text: one cancelable `beforeinput` of type `insertText`, not composing, with every line in `data`. Chromium then breaks the line for each `\n` and ProseMirror reads the change back short by as many characters. `KeyboardPaste` stops that event and dispatches a `paste` with the same text on the editor, so a block, page mode, a table's cell, a canvas card and *Edit as Markdown* each take it through the paste they had. The page's title is a field of its own and joins the lines as its paste does.

What tells it apart is a line break beside other text. A typed or swiped word and a correction have none, Enter sends a break alone, and dictation is a composition. One line cannot be told from a swiped word, so it stays typed text, and the caret was right there already.

The keyboard sends no HTML. *Paste* in Android's menu has it, and a web page's list is blocks only by it: plain lines with no blank line between them are one block by design. So where the committed text is what the system's clipboard holds, its HTML is read through `AgaricShareBridge.readClipboardHtml`. An older clip has only its text.

On the browser mock an IPC answer resolves inside the `beforeinput` dispatch, and the block's editor closes before the next key; on the real commands it does not, so `e2e/keyboard-clipboard-paste.spec.ts` runs on the bridge.

**The date in a sheet.** `DateField`'s `inSheet` kept its editor an anchored popover in a form that is a sheet, since #7817. The date filters of Search, of a page's references and of a query's columns passed it too, and there the field also took the focus, so the keyboard covered the month. The prop is gone: every date in a form opens as its own sheet. The sheet below takes the focus back until the new one has it, as `BlockDatePicker` already knew, so `DateField` gives it the focus from `onOpenAutoFocus` too.

The emulator's image has no Gboard, so a throwaway branch gave the APK a keyboard of its own (an `InputMethodService` that commits what a broadcast names) and ran it on Android 16 through `android-launch-smoke.yml`, run 53089896229: a list beside its HTML became four blocks, two marked lines of an older clip two, one line stayed typed, a word composed just before was kept, and the caret stood after the last word each time. Left to a phone: Gboard itself. For such a probe, `src-tauri/gen/android` ignores new files (`git add -f`), and a force-stop of the package takes its keyboard away.

Red on `main`'s bundle, green with the fix: `npx playwright test e2e/keyboard-clipboard-paste.spec.ts` (9 of 9, on the block lists) and the three "the date of … opens at the foot of the screen" tests of `e2e/date-editor.spec.ts`. Each condition of `keyboardPaste` and each wiring turns its unit test red under `just falsify`. Ran: `just check-fe` in full, both specs, and on the bridge the paste, page mode, canvas, voice typing, meeting and filter specs; the rest of the e2e lanes is CI's.
