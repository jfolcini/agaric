# Session 5671 — the tile on a locked phone, the zoom keys, the largest text size

Three Android faults of one evening on the emulator, one PR: #8299, #8300 and #8301.

- **The *Quick capture* tile on a locked phone** (#8299). From Android 14 the tile hands `startActivityAndCollapse` a `PendingIntent`, and that call asks for the unlock itself. Called from inside `unlockAndRun` it runs after the PIN and asks for the unlock a second time, while the lock screen is already leaving, and Android drops the start: the device log shows both requests and no activity start. Android 13 and older have only the plain intent, which asks for nothing, so they keep `unlockAndRun`; no check runs on one.
- **The zoom keys** (#8300). The web view enlarges the page on `Ctrl+=`, `Ctrl++` and the keyboard's own zoom key when the page leaves the key to it, and leaves it alone when the page prevents the key. `dropWebViewZoom` prevents them on a phone, before anything else hears them, since the popover of a column's filter keeps its keys from `window`. It goes by the keys the web view knows, not by what the zoom is bound to.
- **The largest text size** (#8301). The web view multiplies the font sizes alone: at 200 % `1rem` and `1em` stay 16 px, and `1lh` is 48 px. So a text field is `max(36px, 1lh + padding and border)` high, and a block's chips `max(--block-chip-height, 1lh)`. The chips lose their `leading-none`, under which a line is no higher than its letters without their tails; the property chip's sideways-only cut, which worked around it, goes with it.

**Traps**

- `min-h-9` in place of `h-9` on the field is not the same look: on a computer the text moves up by 1 px. As a least height, a chip also grows by 2 px for the button in it. With `max()` 38 of 38 screens were the same to the pixel as `main`'s at the Medium note text size, on a phone and on a computer; the script did not reach Advanced query, Properties and History. At Large the chip text of the desktop Agenda sits 1 px higher.
- `cmd statusbar click-tile` is dropped while the panel is not shown yet. On an unlocked phone the tile's service starting says it is; on a locked one the service still runs from before. The check taps the tile on the screen instead.
- The PIN screen says it shows before its keys are there, and drops what is typed until then. The check's first version typed too early and went red with the fix and without it. It now waits for the keys, and fails by another name when the phone stays locked.

`Select` and `Button` keep their height: their letters are 28 px where a field's are 32, and on the emulator's pictures they are whole.

**Red first**

- Tile: `node scripts/android-e2e-entry-points.mjs` on an Android 16 emulator, without the fix, the phone unlocked by its PIN: "the tile on a locked phone, with the app behind another app, did not open Quick capture within 40s" (run 53100017301) and the same "with the app closed" (run 53099431928). With it both open (run 53096405363).
- Zoom keys: `npx vitest run src/hooks/__tests__/useAppKeyboardShortcuts.test.ts`, 6 red. On the emulator `visualViewport.scale` went from 1 to 1.25 with every zoom key, and stays 1 with the fix (runs 53094451428 and 53098078508).
- Text size: `npx playwright test e2e/nothing-cut-off.spec.ts -g "its chips and the field"`, 0.83 where more than 1.2 is asked. On the emulator at 200 % a field of 36 px cut its line of 48 px, and is 58 px high with the fix (the same two runs).

Ran: vitest for the changed files and what imports them, `property-fields` on the bridge, `nothing-cut-off`, `control-heights`, `block-metadata-row-layout`, `date-editor`, `nothing-moves`, `date-chip-editing` and `phone-touch-targets` on the mock, typecheck and lint, and the whole Android smoke on the emulator. The full suites are CI's.
