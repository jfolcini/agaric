# Session 5654 — three faults on Android 16

The checks on an Android 16 emulator (WebView 133) found three faults. One PR has a fix for each.

- **The block menu's *Paste* failed after *Copy* or *Cut***, and *Paste* in a page title's menu with it. A copy of blocks holds HTML, and Android's clipboard plugin refuses a clip whose type is not `text/plain`, which one with HTML does not name although it carries its text. The way after that, `navigator.clipboard.readText()`, is refused in the web view. `AgaricShareBridge.readClipboard` now reads the clip's text, and `readPlainText` asks it first. Where the clipboard holds no text, a picture alone, it answers `null`, and the two older ways refuse as before, so *Paste* still says that it failed. Text a browser put there has the same type and reads the same way, as text without its formatting.
- **A held block with blocks under it now and then opened no menu.** The hold unmounts the rows under it, and the cleanup of each took away the one `selectstart` listener that the held row had put on the document. A row now removes it only if the press is its own.
- ***Search* behind the app's icon opened with no keyboard.** The sheet now asks for it as *New note* does (`openToType`), and gives the field the focus back when it is already open with the keyboard put away. A tap on the bottom bar does not ask: the web view opens the keyboard by itself there.

`scripts/android-e2e-block-paste.mjs` is a new check in `android-launch-smoke.yml`: no test in a browser can show what Android's clipboard gives. It pastes a link, which as plain text would be no node of its own, so it goes red where the text read differs from the text copied and `readText` no longer knows the copy. `android-e2e-entry-points.mjs` looks for the keyboard after *Search* too.

Red before the fix, green after:

- `npx vitest run src/lib/__tests__/clipboard.test.ts`: the two tests under "on Android, whose plugin refuses a clip with HTML" (`Error: Read permission denied`).
- `npx vitest run src/components/block-tree/__tests__/use-block-touch-long-press.test.ts`: "lets none start either when another row leaves the page meanwhile" (`expected true to be false`).
- `PW_PORT=5199 npx playwright test e2e/android-phone.spec.ts -g "shortcuts open over"`: the last field the keyboard was asked for was *New note*'s, not `command-palette-input`.

The whole vitest suite ran, and 92 specs on phones, search, touch and copying on the mock.

**Trap:** a Kotlin method bound with `addJavascriptInterface` that returns `null` gives the page `undefined`. Only `== null`, `??` or `||` sees both.

Review, all fixed:

- The bridge gave an empty text for a clipboard with a picture alone, by `coerceToText`, so *Paste* did nothing and said nothing. It reads the item's own text now.
- The first fix for that tested the answer with `!== null`, so page mode would have pasted a block that reads "undefined". The unit test's stub gives `undefined` now and was red (`promise resolved "undefined" instead of rejecting`).
- The device check after the restart looked for a line that contains the pasted text, which dnd-kit's announcement of the hold does too. It wants the exact line now.
