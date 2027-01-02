# Session 5711 — radix-ui 1.10.0

Dependabot's #8364 moved radix-ui from 1.9.1 to 1.10.0 and failed one unit test, `PageBar.test.tsx` "leaves the actions where the keyboard is on them, and not where a mouse was". The app is right; the test's stand-in was not.

- An open tooltip now watches its own trigger with an `IntersectionObserver`. The test replaces that class and kept the callback of whichever instance was made last, so its report went to the tooltip instead of to the title's row. It keeps the callback of the instance that watches the row now.
- 1.10.1 is too young to take. Its fixes for the parts we use are for faults that 1.9.1 has too, such as an arrow key lost when two are pressed in quick succession, so 1.10.0 loses nothing against what we ship.
- The `ui-radix` chunk outgrew its size budget: 53,097 bytes gzipped against 50,774. The build holds only the parts we import and no package twice, so the growth is the library's own, and only that chunk's budget moved.
- A dialog that closes uncovers the page for assistive tech at once; 1.9.1 kept it hidden until the fade-out had ended. `focus-goes-on.spec.ts` "a button scrolled out of the Trash…" finds the list by its role and so had waited for that end without saying so. The wheel turns nothing during the fade-out, as before, and the test now waits for the dialog to be gone.
- `palette-link-insert.spec.ts` "goes after a trailing space…" had the same silent wait, between two Escapes. The palette gives the caret back as it closes and again as its fade-out ends; an empty block left in the 15 ms before that second time opens again. 1.9.1 does it too, once the fade-out is made to end there, and a third Escape leaves the block, so the app stays as it is and the test waits for the palette to be gone.
