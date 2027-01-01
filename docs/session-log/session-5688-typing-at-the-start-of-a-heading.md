# Session 5688 — typing at the start of a heading, and at the end of a link's label

Two faults an Android keyboard that composes words ran into, found while #8322 was worked on.

**A letter in front of a heading's, a quote's or a bold word closed the editor (#8332).** The cause was the one of #8315: Chromium puts the caret back by counting, and lands in text that takes no typing. There it was a chip, here the marker drawn in front of the word. `caret-behind-chip.ts` asked the document for a chip before the caret; it now asks the page for anything before the caret that is not the line's own text. That covers the bullet or number of a list item too, which the issue did not name. The characters of no width go to the line's start instead of in front of the chip: they take whatever count comes, and nothing has to be walked.

1.1.2 has the fault too, seen with its own build on the emulator: a letter closes the editor in front of a heading, a quote, bold, italic, code and a link, and so does a Backspace that takes the letter right behind a marker.

**Typing on at the end of a link's label wrote the label again (#8333).** Chromium puts text typed at the end of an `<a>` behind it, unless the `<a>` has no `href`, which is then taken off for the edit alone (`keepTextInLink`). With the caret behind the link's `](url)` it stays on, or the letters would join the label.

Red first: the unit test of every marker and of the bullet fails on `main` with "expected false to be true" (where Chromium's count lands), and the spec in `e2e/external-link-typing.spec.ts` with `See [wordwordsh](…)`. Each condition of `keepTextInLink` taken out reddens its own test. In happy-dom ProseMirror puts a stray caret right at once, so a test that looks at the caret afterwards passes without the fix.

A word composed over several texts, half of it bold, is left alone: Chromium makes that `<a>` anew as it stands, and without its address the link was gone. The review found that one. Such a word at the very end of a line still doubles when typed on, as it did.
