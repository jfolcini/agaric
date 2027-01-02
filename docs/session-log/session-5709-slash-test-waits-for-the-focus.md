# Session 5709 — The slash test waits for the focus

`e2e/page-mode-slash.spec.ts` "/tomorrow, Enter, Enter links tomorrow, and /h2 mid-line keeps the caret there" failed once in a full local run of the real-backend specs: the menu never opened after `/h2`.

- The link stands in the line at once, but TipTap's `focus()` gives the editor the focus a frame later. *Home*, pressed in between, was lost, so `/h2` was typed behind the link.
- With `requestAnimationFrame` held back 400 ms the test fails with the same error. It waits for the focus now and passes with the same delay. Without the delay it had passed 88 of 88 runs under load.
- Every other spec that closes a date or emoji picker and goes on typing waits for the focus, or for something that comes after it.
