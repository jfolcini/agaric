# Session 4678 — canvas slice 13: a tablet edits, a phone views

Slice 13 of #7214. Until now a finger on the canvas only moved the camera. Now a tablet finger edits the canvas: a tap selects, a drag on a card, a handle or a dot moves, resizes or connects, a drag on empty canvas pans, a hold opens the card menu or, on empty canvas, starts a marquee, and a second tap on a card edits it. A touch phone (`usePhoneLayout() && useIsTouch()`) only views: every drag pans, a tap selects a card, and its toolbar holds one button, *Edit in Blocks view*.

## Decisions

- **The camera and the gestures share one finger through `data-finger` on the viewport.** d3-zoom asks its filter only when a touch starts, so a hold on empty canvas that turns into a marquee needs a capture `touchmove` listener to stop the pan d3 had already begun.
- **A touch pointer is captured by the element it lands on.** Capturing it on the viewport fires `lostpointercapture` on the card first, so `onLostPointerCapture` cancels only for the viewport's own.
- **The hold reuses the outline's `LONG_PRESS_DELAY` and `exceedsThreshold`.** It also suppresses Android's own long-press `contextmenu`, as `use-block-touch-long-press.ts` does, because Android fires it at the same timeout. A phone, which has no hold, keeps the native menu.
- **On touch the dots stand `TOUCH_TARGET` off the card**, so their 44 px areas clear the handles' areas. The toolbar stands past the dots, except on a phone, which draws none.
- **`[[page]]` and block chips in a card navigate nowhere, on any device**, because `CardView` gives `StaticBlock` no `onNavigate`. That is not this slice, so the docs no longer claim a phone follows links.

## Traps

- **`useCardEditor` derives the card being edited from the global `focusedBlockId`.** Every board in a test file has the same ids, so a test that left an editor open broke the next one. The touch tests now reset it in `beforeEach`.
- **`e2e/helpers.ts`'s `openPageMobile` waited for a block row**, which a canvas page never renders, so it timed out there.
- **One run of the hold-menu e2e test failed and could not be reproduced.** It then passed every repeat, including six runs of the whole spec under two workers.

## Checks

- **Unit:** vitest over `src/components/canvas` and `src/lib/i18n`. Every new test was shown red under a mutation of the code it covers, and the reviewer re-ran a sample.
- **E2E on the mock:** the canvas and touch specs (`canvas-touch`, `canvas-render`, `touch-gestures`, `phone-views`, plus the users of the changed helper).
- **Static:** typecheck, oxlint and oxfmt.
- **Not run here:** `just e2e-related` selects the whole Playwright and bridge lanes because `e2e/helpers.ts` changed, so CI runs those. WebdriverIO was not run either.
- **Device:** an Android device remains the check for the gesture feel.
