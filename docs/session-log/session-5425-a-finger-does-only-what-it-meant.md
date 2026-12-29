# Session 5425 — A finger on the phone does only what it meant

Issue #8015: ten faults of touch from the UX review of 1.1.2. On a phone a swipe, a hold or a drag could delete or move a block the finger was not acting on.

## What changed

- **A held tall block moved itself.** dnd-kit's drag chip is one line high, so `closestCenter` measured from the top of a tall row and picked the row before it. `use-block-dnd` asks `pointerWithin` first and falls back to `closestCenter`.
- **A drop by touch opened the block**, and the keyboard with it. It now only scrolls to the block, unless that block was being written.
- **A sideways finger deleted the block** over a wide table, equation or diagram, on a picture's grip, in the open viewer and on the line being written. The row now claims a touch for its swipe only when the touch starts in the row's own DOM, outside editable text, with nothing under it that takes a sideways drag (`takesSidewaysDrag`).
- **A hold on a word opened the block menu**, in block mode and page mode. The `contextmenu` a touch sends in editable text is left to the webview; page mode keeps its menu on links, chips and pictures.
- **The sheet of a held block reference closed as the finger lifted**: `useBlockRefPeek` ignores a touch's `pointerleave`, as it already did its `pointerenter`.
- **The picture's size bar** opened and closed by hover events a tap also sends. On touch the arrows are a button.
- **Sheets and the drawer follow the finger** (`use-sheet-pull.ts`).
- **A tap on page mode's frame, under the text,** puts the cursor at the end.

## Traps

- React hands a portal child's touches to the row that rendered it. That is how a swipe in the full-screen viewer reached the block; `currentTarget.contains(target)` tells them apart.
- What a finger hits is not always inside what scrolls: the *open* button of a diagram lies over its scroller. `ownsSidewaysDrag` reads `elementsFromPoint` as well as the target's ancestors.
- A child that stops only `touchstart` leaves the row with the last touch's start. The claim is therefore set between touches and released by a fresh start on the row.
- An earlier pull to dismiss (sessions 4401 to 4500) was taken out because a sheet pulled shut opened again shifted down. The offset lives in `translate`, apart from the exit animation's `transform`, and is cleared when the sheet opens and when a close is refused.
- Emulated touch makes no long press, so `e2e/phone-swipes.spec.ts` sends the `contextmenu` Android sends. A real hold on a device was not tried.
- The mouse click that opens a page in a spec leaves the mouse over the picture that then loads, which opens its size bar. The spec moves the mouse away.

- The same React path reaches page mode's frame: a tap in a property's field or beside the open picture was taken for a tap under the text, and moved the focus to the page's end.
- `onOpenChange` is not the only place a sheet refuses to close. The voice note refuses a tap outside and Escape while it records, so a pull asks `onInteractOutside` first; without that a slipped thumb lost the recording.

## The review

Five findings, all fixed: the two above, the caption field (a swipe on it deleted the picture's block, on `main` too; `isInsideEditableText` now counts fields, which also ends the block menu on a hold there), the PDF reader closing when page 1 is pulled at its top (`overscroll-y-none`), and the size bar's labels breaking in page mode.

## Tests

`e2e/phone-swipes.spec.ts` was written first: on `main` every test in it failed but the one that pins scrolling inside a sheet.

Run: the vitest files of every changed module and their folders; typecheck and oxlint; `run-mutation.mjs use-block-dnd` (no survivor on a changed line); 59 touch, phone, sheet, picture, drag and page-mode specs on the mock. The full Playwright, bridge and WebdriverIO lanes are left to CI, since the sheet is in nearly every view.

CI's real-backend lane went red on a test of #8014, not on this change: *a day both devices made keeps every line* looked its last line up by text, and when the page changed right after an `Enter` that text is `-end` alone, which another day's `…abcdef-end` holds first. It now takes the day's last block.
