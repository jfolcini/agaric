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

## Tests

`e2e/phone-swipes.spec.ts` was written first: on `main` every test in it failed but the one that pins scrolling inside a sheet.
