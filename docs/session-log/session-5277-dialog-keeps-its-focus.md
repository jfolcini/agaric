# Session 5277 — a dialog keeps the focus when the page behind it takes it

`main` was red in `bridge-specs (3)` (run 51688346885): in `new-page-dialog.spec.ts` the New page window was open and its title never had the focus.

- **Cause:** the test began one second before midnight, so the journal opened on a day with nothing written. It then makes the first block and edits it, and here that editor opened after the window. A title with `autoFocus` has the focus before Radix's focus trap listens, so the trap had no field to give the focus back to and left it in the journal. Anyone who opens New page right after starting the app on a new day can meet it: what they type goes into the journal. Every window with an `autoFocus` field had the fault.
- **Fix:** `keepFocusFromBehind`, on the blur of `DialogContent`, `AlertDialogContent` and `SheetContent`: an open modal keeps the focus from anything behind it. Making the trap give the focus back was not enough: it selects the whole field, and the next key replaced what was typed.

Shown red: with the editor held back until the window is open, on an empty day, on the real commands, the title lost the focus in 5 of 5 runs before the fix and in none of 5 after it.
