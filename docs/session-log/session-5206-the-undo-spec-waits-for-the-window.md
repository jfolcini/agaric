# Session 5206 — The undo spec waits for the closing window

`main`'s run on `dee07631` was red in `e2e/move-to-page-kept.spec.ts`, *from Page view it keeps all it holds too, and one Ctrl+Z after Escape brings it back*: after Escape and Ctrl+Z the page did not go back to what it was.

The cause is a race in the spec. Since #7782 the *Move to page…* window closes with its animation, and while it closes it still takes Escape. The spec pressed Escape as soon as the text had the focus again, so the key went to the window, the focus stayed in the text, and Ctrl+Z was the text's own undo instead of the page's. Logged on a failing run: both keys land on the page's text, no focus change between them, and a dialog is still in the page.

`chooseMoveWithLink` now waits for the window to be gone, for all three tests that use it.

Shown: on the real commands the test failed 14 of 15 runs here without the wait (17 of 20 with three workers), also with the refusal of #7789 switched off, so that merge did not cause it. With the wait the whole spec passed 15 of 15.

Not changed: a window that is closing still takes an Escape pressed in that moment. A person loses one key press; nothing is written.
