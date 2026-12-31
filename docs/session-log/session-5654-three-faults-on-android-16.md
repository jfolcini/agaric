# Session 5654 — three faults on Android 16

The checks on an Android 16 emulator (WebView 133) found three faults. One PR has a fix for each.

- **The block menu's *Paste* failed after *Copy* or *Cut***, and *Paste* in a page title's menu with it. A copy of blocks holds HTML, and Android's clipboard plugin refuses a clip whose type is not `text/plain`, which one with HTML does not name although it carries its text. The way after that, `navigator.clipboard.readText()`, is refused in the web view. `AgaricShareBridge.readClipboard` now reads the clip's text, and on Android it is the only way: `readPlainText` does not try the plugin there. It answers an empty string where the clipboard holds no text, so *Paste* does nothing then, as on a desktop. Text a browser put there has the same type and reads the same way, as text without its formatting.
- **A held block with blocks under it now and then opened no menu.** The hold unmounts the rows under it, and the cleanup of each took away the one `selectstart` listener that the held row had put on the document. A row now removes it only if the press is its own.
- ***Search* behind the app's icon opened with no keyboard.** The sheet now asks for it as *New note* does (`openToType`), and gives the field the focus back when it is already open with the keyboard put away. A tap on the bottom bar does not ask: the web view opens the keyboard by itself there.

`scripts/android-e2e-block-paste.mjs` is a new check in `android-launch-smoke.yml`: no test in a browser can show what Android's clipboard gives. It pastes a link, which as plain text would be no node of its own, so it goes red where the text read differs from the text copied and `readText` no longer knows the copy. `android-e2e-entry-points.mjs` looks for the keyboard after *Search* too.

Red before the fix, green after:

- `npx vitest run src/lib/__tests__/clipboard.test.ts`: the two tests under "on Android, whose plugin refuses a clip with HTML" (`Error: Read permission denied`).
- `npx vitest run src/components/block-tree/__tests__/use-block-touch-long-press.test.ts`: "lets none start either when another row leaves the page meanwhile" (`expected true to be false`).
- `PW_PORT=5199 npx playwright test e2e/android-phone.spec.ts -g "shortcuts open over"`: the last field the keyboard was asked for was *New note*'s, not `command-palette-input`.
