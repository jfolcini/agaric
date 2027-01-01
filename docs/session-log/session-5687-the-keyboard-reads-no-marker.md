# Session 5687 — the Android keyboard reads no Markdown marker before the cursor

#8322: words dictated behind a bold word stuck to it, `boldcall`.

**The cause was as the issue guessed.** A keyboard reads the line through Chromium, which counts any text in the page, `user-select` and `contenteditable="false"` or not. Read on an emulator with a small keyboard of our own that logs `getTextBeforeCursor`: behind a bold, italic, code, struck or highlighted word it got the closing marker, and behind a link `](https://e.org)`; behind a plain word the word. Gboard puts a space before a word after a letter or `)`, and none after `**`. It was never told of a sentence's end inside the bold either, so the next word got no capital.

**The closing markers are drawn by CSS there** (`data-drawn-text`, `markerDom`), on Android alone. Swiping "hello" with Gboard 15.1 behind `**word**` gave `wordhello` on `main` and `word hello` here; behind `**word.**`, `word.hello` and `word. Hello`. Dictation itself needs a voice and a phone: #6513.

**Traps, each found on the emulator:**

- A span with no child is one place to Chromium: a word composed beside it was lost and came back with the next letter (`call the call the dentist`). An empty comment in it is enough. An `inline-block` child works too, but lets the line break between the word and its marker.
- An opening marker, a heading's `#` and a quote's `>` stay text. With nothing before the caret, Android's own keyboard sends no Backspace, and nothing could delete them.
- A keyboard that composes takes up the word the caret touches, which is now the bold one. Its Backspace writes that word a letter shorter, and the letter went instead of the bold. `deleteMarkerNotLetter` puts it back.
- ProseMirror redraws the line as a composition starts where stored marks are set, which restarts the keyboard (`composed-word.ts`, #8304), which takes the word up again, without end. So it is not redrawn behind a word (`takeUpWord`). `main` redraws it after each tap on a bold word, and loses the next tap, beside a marker, to that. A flag set at the restart did not stop the loop: Chromium sends a keydown with each composition. And left out everywhere, a letter at a quote's start closed the editor.
- After 5 seconds ProseMirror takes a composition for over, so the next letter is a `compositionupdate` that starts one.
- After a Backspace the handlers cancel, Chromium still moves the caret by one, counting what is there by then. On `main` the next letter landed three places on, in the next word (`word mkre`), and behind a heading's `#` two places in. `keepCaret` puts it back.

Tried and dropped: no text in any marker, and a word joiner beside the `inline-block`.

1.1.2 draws the markers as text too, so it has the fault; that is from its source, not a run. The keyboard loop came after it.

Left: two faults `main` has too, in their own issues.

Each test was seen red by breaking what it covers. The probe that drove the keyboards is not kept: `e2e/markdown-reveal.spec.ts` sends Chromium what the keyboard sends, in every PR.
