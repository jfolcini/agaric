# Session 5693 — A word right behind a pasted list, on a phone

Two faults were left for somebody who types on a phone right after pasting a list (#8337, found with #8330).

**The last pasted character was overwritten.**
The line the caret lands in got its bullet up to 0.2 s after the caret.
Android's keyboard counts the bullet as text, is not told of it, and composes its next word one character too far left.
`landPaste` now has the pasted lines' properties read before the caret goes there, where something may have been typed meanwhile (`BatchPropertiesPeek.load`).
It reads known lines again too: the line pasted into may just have become the list's first.
The same wait gives the line that a kept Enter starts its bullet; it came without one before, on a computer too.
A first idea, a cache entry with the list style alone, would have hidden the line's other properties until the next read.

**Behind a long paste, the start of a word came twice.**
A tap under way as the paste lands has the keyboard send its whole word again, and the kept part is in the line by then.
`typeOverWordSentAgain` selects that part, once, for the first word composed after the landing.
#8337 says this was tried and still gave `OOok`; that was without the bullet fix.
The review found that it also took a part of a word which the keyboard had gone back into (`areas` came as `areareas`, seen in Chromium with a composition over existing text, not on the emulator).
Such a word is selected in the page, so the correction now leaves it alone when anything is.

On the Android 16 emulator, its own keyboard, real taps:

| 200 lines, `ok`, Enter, `book` at four letters a second | start of a word twice |
|---|---|
| `main` | 5 of 51 |
| with the bullet fix alone | 6 of 97 |
| with both | 0 of 117, the last 41 after the review |

After a list of three lines the last pasted character was overwritten in 9 of 160 trials before and in none of 32 with the fix.
Runs of the last state: 53172546979, 53172536035, 53172525768.

Not fixed:

- Right behind a paste of one line the bullet can still come a render (about 7 ms) after the caret, in 1 of 8 runs on the bridge.
- A single letter sent again cannot be told from the same letter typed twice.
- Letters tapped while the keyboard changes lines never reach the page. That is so for a plain Enter too: `book` came mostly as `ook`.
- Enter before a long paste is in can close the keyboard, on `main` as well (#8345).

A trap for whoever counts such trials: with the fix the next line has its bullet, and the keyboard acts differently in such a line.
Compared as they came, the fix seemed to close the keyboard; from the same kind of line `main` did so too.

Not tried: a real phone, and Gboard.
