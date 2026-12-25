# Session 5334 — a date cleared from a list keeps the keyboard on its row

`task-rows-undo.spec.ts` lost the focus once in CI after *Clear*. Radix removes the closed date editor and gives its chip the focus a task later. A list that refreshed between the two removed the chip while nothing had the focus, so the row did not take it and the next key went to the page.

The row now takes the focus when Radix hands it back and finds no chip. Red first: *gives the row the focus its closed editor was about to hand back* in `TaskRowMarks.test.tsx`, which removes the chip in that gap.
