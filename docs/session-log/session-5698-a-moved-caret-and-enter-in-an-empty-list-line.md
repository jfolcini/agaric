# Session 5698 — A moved caret, and Enter in an empty list line, on a phone

Two faults of Android's on-screen keyboard, both in `caret-behind-marker.ts`.

**A caret just moved went back to where it had been.**
Home, an arrow or a tap moves the caret, and the keyboard lets go of its word.
The page can hear of the move (`selectionchange`) only after `compositionend`, and #8338 puts the editor's own caret back there: a letter typed after Home landed behind the bold word, not in front of it.
That stopped the release of 1.2.0 (run 53170915821).
ProseMirror now reads the page at the key's `keyup` and at a `click`, where the new caret is already in the page.

**Enter in an empty bulleted or numbered line closed the keyboard.**
That is the normal way out of a list, and it was so in 1.1.2 too.
The keyboard sends a nameless `keydown` before its Enter, and Chromium then puts the caret back by counting the bullet's characters, so it lands in the bullet and is lost.
The line is now padded for that key as it already was for a deletion and the end of a word.

A trap, found in the review: the first version padded for every key of the on-screen keyboard.
Chromium works out the place of a composed letter before it sends `compositionstart`, so the first letter came twice behind a link, a marker or a number (`ooak`), and words typed while a paste was under way came scrambled.
The emulator had not shown it, as its runs typed only into the plain line behind the list.
Now only an empty line is padded, and the caret stands as far into the padding as it stood in the line.
No browser test sent a `keydown` with its composition before; `e2e/caret-behind-marker.spec.ts` does now.

On the Android 16 emulator, its own keyboard, real taps:

| | before | with the fix |
|---|---|---|
| letters after Home land elsewhere | 18 of 90 | 0 of 42 |
| Enter leaving a list closes the keyboard | 83 of 83 | 0 of 41 |

Runs: 53185870953 and 53185859401 before, on the code of 1.2.0, and 53192836068 with the fix, on this branch.
1.2.0 with the fix gave the same (53187252861).
Seven more tries before had their Enter in a plain line and do not count.

`scripts/android-e2e-pick-while-composing.mjs` leaves a list and types on; without the fix it stops there (run 53181644295).

Not fixed:

- Enter typed before a long paste is in can still close the keyboard (#8345): there the line is not empty.
- A word typed right behind a picked link came with a capital once in the phone lane (run 53188078147, without the fix). None of 90 tries without it did (53193560947, 53193549615), so nothing says whether this cures it.

Not tried: a real phone, and Gboard.
