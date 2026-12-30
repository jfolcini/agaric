# Session 5518 — bare addresses that touch, in the reveal property and in the app

`markdown-reveal.property.test.ts` ("saves the same Markdown and undo history as the plain editor under the same edits") was red by chance on `main` and in the CI of #8111. It draws a new seed each run, and any pull request could meet it.

**The test's fault.** The editor links an address just typed, or takes the link off one edited to be none, once the caret has left it. The property presses an arrow in the revealing editor and copies the caret to the plain one. It did that wrongly in two ways:

- Where the arrow had moved nothing, it still set the plain editor's caret, which made that editor forget the address typed (seed -1054363961).
- Where the arrow had left the address, the revealing editor changed the link, and the test took that for an edit of the key's own. It pressed the key in the plain editor, which does not move a caret there (seeds -1071734096 and -1071446576).

So the lost link that the seeds report is the right outcome: `hxttps://a.io` is no address. The three cases stand beside the property, red before. #8111 came first with the second of the two; its version still fails the first case.

**The app's fault, next to it.** The property cannot show it, as both its editors do the same; `external-link.test.ts` does.

- A letter changed in a bare URL that touches another link, or code, took its link off. `linkTyped` took the whole run without spaces for the address, met the other link and gave up. The run now ends at its neighbours.
- At the end of the address, the caret's position is that of the link after it, which lost its link instead. The edited one is now looked for from the letter before the caret.
- A space typed after an address that has a word right before it, as in `Link:https://a.io`, took its link off. An address that reads as before is now left alone.
