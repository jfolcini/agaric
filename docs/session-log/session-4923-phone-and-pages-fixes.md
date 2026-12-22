# Session 4923 — find, the toolbar's focus and page rows on a phone

A batch of checked defects with no issue: find in page, the editor toolbar's menus, the Pages list, vibration on Android.

## What was wrong

- **Find in page marked nothing on a phone.** The open search sheet marks the page behind it `aria-hidden`, and `contentTextNodes` skipped text under any hidden ancestor, its own root's included.
- **Find said "0 of 0" on a page opened from the journal, and in the journal opened from a page.** `JournalPage` and `PageEditor` each cleared the shared find container twice, once from the ref callback and once from an effect's cleanup. The cleanup runs after the next view's ref has registered, so it took that registration with it. The effects are gone. The e2e helper opens pages through Pages, which registers no container, so no spec saw it.
- **Closing a toolbar menu lost the caret.** The menus have no Radix trigger, so Radix gives the focus to nothing. `toolbarMenuClose` gives it to the editor when nothing else took it. While the menu is open it also keeps Escape from the editor, which took the same key as leaving the block.
- **A page row reacted only on its middle 20 px.** The title button now fills the row; nested rows get 44 px on touch.
- **Ctrl/Shift+click on a page's title opened it**, where the docs say it selects.
- **Holding a page row moved the list**: the checkboxes made each row taller, and the batch bar pushed the list down.
- **A digit typed first in the palette ran a row**, so a page named "2026 …" could not be searched by its start. Number keys now run a row in the command list only.

## Decisions and traps

- On a phone the batch bar follows the list and sticks above the capture button. It can open under the finger, so the row cancels the `touchend` after a hold. Without that the release pressed the bar's Trash, or *Move to space*.
- A row in a `/` group still has no selection, so Ctrl+click opens it.
- `VIBRATE` is in the manifest; no run here shows a phone vibrating.
- A tooltip is the topmost Radix layer, so with one showing the menu never hears Escape and the block was left (independent review). The shared tooltip keeps the key while a popover is open: the first Escape closes the tooltip, the second the menu. With no popover open Escape on a hovered button still leaves the block.

## Reds, each seen on `main`'s build

- `block-text.test.ts`: `[]` for `['STRONG']`; `search-sheet-mobile.spec.ts`: no highlight, on the bridge.
- `in-page-find.spec.ts`: "0 of 0" for "1 of 3" and "1 of 1".
- `toolbar-controls.spec.ts` and `phone-toolbar.spec.ts`: the editor not focused after More, Format, Turn into, Date and the table grid, or the block left on Escape.
- `pages-list-controls.spec.ts`: a click 2 px inside a row opens nothing; the held row moves from y 351 to 565. With the `touchend` line out, the short-screen test fails on Trash's dialog.
- `phone-touch-targets.spec.ts`: page rows under 44 px; `pages-browser-happy-paths.spec.ts`: no selection bar, on the bridge.
- `palette-keys.spec.ts`: "2026" typed on opening closes the palette.
