# Session 5701 — A half-bold word typed on is not doubled, on a phone

#8346: behind a link whose last word is half bold, `[see **im**portant](…)`, an Android keyboard wrote the word again: `importantimportantsh`.

**It was not the link.**
`**see *im*portant**` doubled too, and so did such a link with text behind it.
ProseMirror keeps the text being composed out of a redraw: it takes the texts beside it out of the mark's element they share and draws those anew (`protectLocalComposition`).
Chromium then no longer counts `im` to the word, and puts the whole word in the place of `portant`.
A word in several texts of one element is now not kept (`keepWordWhole` in `composed-word.ts`): the redraw leaves it where it is.

**Backspace in such a word of a link doubled it too**, by the next letter.
Chromium deletes the letter in a way that has the whole line drawn anew, so nothing could keep the word.
The keyboard is now started again there, as it is where a picked entry rewrites a word, and takes the word up anew.

Ways that did not do:

- Taking the address off the link, as `keepTextInLink` does for a word in one text: the redraw still cuts the word.
- An element for each text (`spanning: false`): it types right, but a link then shows its arrow behind each piece. The clip, the issue state and the printed address also count on one `<a>` a link.
- Keeping no word in several texts: the review found that Backspace in `wo**rd** more` then took ` more` with it. There each part has an element of its own, and the redraw after a deletion is not a small one.

The review also wrote a random test: lines of one to four formats, and letters added, deleted and replaced on them through `Input.imeSetComposition`.
Of 1168 lines 63 come out wrong with the fix and 92 without it, and none only with it.
It takes the word up again where the keyboard was started again, as a keyboard does.
Nearly all of those had a letter deleted or replaced in a word in several formats.

Left: a letter deleted or replaced in a word of several formats can still double it, as before.

`e2e/external-link-typing.spec.ts` has six new tests: three are red on `main`'s source, one on the fix without the new start of the keyboard, one on the version the review turned down, and one where a split word was remembered after it was typed: formatting it then started the keyboard again.
Whether the keyboard takes the word up again only an emulator shows.

On the Android 16 emulator, its own keyboard, real taps: 24 of 24 tries doubled the word before (run 53202093849), 0 of 56 with the fix (53218034304), half of them with a Backspace and 32 typed fast.
Not tried: a real phone, and Gboard.
