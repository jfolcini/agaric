# Session 5701 — A half-bold word typed on is not doubled, on a phone

#8346: behind a link whose last word is half bold, `[see **im**portant](…)`, an Android keyboard wrote the word again: `importantimportantsh`.

**It was not the link.**
`**see *im*portant**` doubled too, and so did such a link with text behind it.
ProseMirror keeps the text being composed out of a redraw: it takes the texts beside it out of the mark's element they share and draws those anew (`protectLocalComposition`).
Chromium then no longer counts `im` to the word, and puts the whole word in the place of `portant`.
A word in several texts whose end shares its element is now not kept (`keepWordWhole` in `composed-word.ts`): the redraw leaves it where it is.

Ways that did not do:

- Taking the address off the link, as `keepTextInLink` does for a word in one text: the redraw still cuts the word.
- An element for each text (`spanning: false`): it types right, but a link then shows its arrow behind each piece. The clip, the issue state and the printed address also count on one `<a>` a link.
- Keeping no word in several texts: the review found that Backspace in `wo**rd** more` then took ` more` with it. There each part has an element of its own, and the redraw after a deletion is not a small one.

The review also wrote a random test: lines of one to four formats, and letters added, deleted and replaced on them through `Input.imeSetComposition`.
Of 1168 lines 68 come out wrong with the fix and 92 without it, and none only with it.
Nearly all of those had a letter deleted or replaced in a word in several formats.

Left: typing on and then deleting a letter of the same word still doubles it when text follows the link, as before. Other deletions in a word of several formats can too.

`e2e/external-link-typing.spec.ts` has four new tests; three are red on `main`'s source, the fourth on the version the review turned down.
