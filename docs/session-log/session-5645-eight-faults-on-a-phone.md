# Session 5645 — eight faults on a phone

The checks of #6513, run on the Android emulator, found eight faults. One PR has a fix for each.

- **A held block that neither lifted nor opened its menu.** It is a race, not the height of the block: a one-line block failed in the same run in which blocks of 4 to 14 lines passed. Android's own long press comes about 100 ms after the hold and selects the word under the finger. dnd-kit cleared that selection at once, but when a frame with it had been drawn first, Android took the touch from the page (`pointercancel`, `touchcancel`) and the drag and the menu went with it. `useBlockTouchLongPress` now lets no selection start while a press is on, which replaces its clearing of one. Only the emulator shows it.
- **The menu over a double tap in the open block.** The web view sends the `contextmenu` of the word it selects as a mouse's. One that follows a touch on the open text sooner than a hold lasts now counts as that touch's, so a mouse's right click still opens the menu on a device that has both.
- **The names in the bottom bar** grow with Android's text size up to 1.15 times, where French *Recherche* still fits a 360 px phone. The web view multiplies every font size by that setting, `html`'s 16 px too, so the bar reads the factor there. It also lifts a font under 8 px to 8 before that, whatever the unit, so `MainActivity` lowers that floor: with it the names stayed at 16 px where 13.8 was asked for, and *Recherche* was 81 px wide in a cell of 72. No test in a browser shows this. Material's bar has a switch for not scaling its labels at all.
- **The search sheet** in *All pages* no longer scrolls as a whole: the results take the room between the field and the *Filters & regex* card. In a window too low for three results beside the card the sheet scrolls to it, as before. The desktop palette's list fills its dialog too, 29 px more at 1280 × 720.
- **The emoji picker**, wherever it opens from, takes the focus on its own shell on touch without a keyboard. A keyboard or a mouse still starts in its search.
- **Back closes *Edit as Markdown***, through the same path as Escape. Before the text has loaded it only closes, so a draft stored for the page stays.
- A board card breaks an address with no spaces, and a Trash row puts *Delete for good* under *Restore* where they do not fit side by side.

**Trap:** on a phone a `ConfirmDialog` is a sheet with the role `dialog`, not `alertdialog`.

Red before the fix, green after:

- `npx vitest run src/components/block-tree/__tests__/use-block-touch-long-press.test.ts`: "lets no selection start from the touch until its release" (`expected true to be false`), "of a double tap opens nothing" (`called +0 times, but got 1`).
- `npx vitest run src/components/mobile/__tests__/PhoneNavBar.test.tsx`: "no further than 1.15 times at 2" (`expected '' to be '0.43125rem'`), red as well with the 1.15 alone taken out.
- `npx vitest run src/components/EmojiPicker src/components/pages/__tests__/PageSourceEditor.test.tsx`: the picker's focus, and the three tests of Back.
- `npx playwright test e2e/android-phone.spec.ts e2e/list-rows-phone.spec.ts e2e/phone-bottom-sheets.spec.ts`: Back left the page, the Trash button ended at 401 px of 363, the picker's shell was not focused.
- On the bridge, `e2e/search-sheet-mobile.spec.ts` (the card's viewport ratio was 0) and `e2e/advanced-query-board.spec.ts` (the address ran 503 px past its card).

On the emulator (Android 14, WebView 113), run 53001998395 on `main`'s app lost 3 of 9 holds to `pointercancel` and `touchcancel`; run 53003419319 on this branch's lifted and opened the menu in 22 of 22, on blocks of one line to more than a screen, and a third hold dragged the tall block up. The same run has the double tap in the open block and in page mode (which had no fault), Back from *Edit as Markdown* to the same top line, and pictures of the bar and the Trash at the largest text size. The keyboard's menu key sends the same event as the double tap (a mouse's, `button` -1), which is why the fix goes by the time since the touch.

Beside those, 90 specs on touch, phones, the palette, the emoji picker, Trash and Markdown ran on the mock.

Review, all four fixed:

- Between 300 and 390 px of height the card left the results one row or less. They keep 8rem now, or their own height if that is less (`--cmdk-list-height`), and a spec at 740 × 336 holds it (41 px without).
- At 1.3 times, *Recherche* and *Búsqueda* were cut at 360 px. The limit is 1.15, and a spec at 360 px in five languages goes red for those two at 1.3.
- `NewTabTarget` still cleared the word a hold had selected; no hold selects one now, so the line is gone.
- The desktop palette's change was not written down.
