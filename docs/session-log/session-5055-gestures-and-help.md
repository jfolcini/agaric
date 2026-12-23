# Session 5055 — the two gestures come after the first line, and help can be found

Closes #7605. The gestures card came on the second launch, over whatever was there, and explained the capture button, which is on screen. It is now a bottom sheet with the two gestures nothing shows, and comes in the session the first line is written in, once the caret has left that line. While a line is being written, a field has the focus, a sheet or menu is open, or a line is held, it waits, so it takes neither the keyboard nor a tap away; the review found it opening over the search tapped from the line, and under a finger holding one. *Show the welcome again* brings it back too.

The reference had no way in but `?` and the palette. Settings › About now starts with it, and `/help` opens it from a line, which keeps its caret: the first form of `/help` ended the edit, and closing the reference left the focus nowhere. On a phone with no keyboard it is the *Writing guide*, the syntax alone.

The grey text of an empty block is one short line, and shorter still on a touch screen. *New page* no longer has a heading over an empty list.

Reds, each with the code broken on purpose: the saved line not announced (`page-blocks.crud.test.ts`), the touch wording of the grey text left out (`BlockTree.test.tsx`), `/help` missing from page mode's commands (`src/editor/page-mode`), the guide's focus left behind the sheet (`KeyboardShortcuts.test.tsx`), each condition of the sheet's wait (`GestureCoachMark.test.tsx`), the search opened from the first line, a line held from it and the next launch (`e2e/onboarding-first-run.spec.ts`); the caret after `/help` was seen lost before it was fixed (`e2e/settings-help.spec.ts`).

On the dev server, Enter in the middle of a line loses the caret with a phone's user agent; the production build keeps it, so only the dev server's double-mounted effects show it.
