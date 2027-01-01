# Session 5674 — A pick while the keyboard composes

#8304: on Android an entry picked from an editor list while the on-screen keyboard was composing left the typed letters behind, and what came next was doubled, in the saved line too. 1.1.2 has it as well, on Android 14 with WebView 113.

There were two causes, and a third fault beside them.

**The rewritten word.** A keyboard holds the word it composes in a copy of its own. When the editor rewrites that text, Chromium drops the composition and sends neither the keyboard nor the page a word about it. The keyboard sees only the caret move. For `:smi` the new caret lies between the old one and the word's start, which AOSP's keyboard takes for a late echo of its own typing, so it writes the word again. For `/quo` the caret lands before the word, so it starts afresh, which is why `/` came out right; for `@hou` it was not composing at all. ProseMirror meanwhile holds on to the dead composition and redraws it 5 s later, which doubled a word after every toolbar button and after a plain pause. `composed-word.ts` notices that the composed text node changed by anything but the keyboard and toggles `inputmode`, on which Chromium restarts the keyboard's input. A blur and a focus did the same with more events; `mousedown` is no place for it, since a list's entries prevent it.

**The chip's text.** Chromium gives the keyboard a chip's text as if it were typed, so behind the link `Pictures` an `o` went in as `Pictureso`, with nothing picked at all. `chip-edges.ts` puts a no-break space of no width at each end. U+200B worked on the emulator too, but lets the line break beside the chip. The tag chip had to stop being a flex box: its text read as a line of its own, and the next word got a capital.

**The caret in a chip.** After an edit Chromium puts the caret back by counting characters, a chip's text included. ProseMirror read a caret in a chip as the chip selected, so after Backspace on a letter behind a chip the next letter replaced the chip. The caret goes back beside the chip. The review caught the first form of this, which asked only whether the line had been edited: a tap on an equation in another block then no longer opened it. It now asks where the page's caret is.

Left as it was (#8315): Backspace on a space right behind a chip closes the editor, on `main` too. Chromium tells the keyboard of the caret in read-only text before the page hears of it, the keyboard goes, and the app takes that for Back. Putting the caret back in a timeout came too late.

Only a real keyboard shows the first two, so the red is `scripts/android-e2e-pick-while-composing.mjs`, in the lane that ran already. On `main`'s app the first line reads `go 🥰smiok`. Three traps in writing it: `uiautomator dump --windows` names the keys only at times, and can leave the whole letter block out, so the keys are worked out from the keyboard's frame, read once; text from `input text` reaches the keyboard late, and a key pressed right behind it lands in the wrong place; the dump writes an emoji by its number.

Each part of `composed-word.ts` was broken with `just falsify` and seen red in `composed-word.test.ts`.
