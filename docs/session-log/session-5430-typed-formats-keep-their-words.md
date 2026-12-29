# Session 5430 — What is typed forms at once and keeps its words

Issue #8020: eleven faults in what forms as it is typed, in block mode and in page mode. All eleven were reproduced first.

## Shipped

- **Dividers** (`divider-input-rule.ts`, `page-divider.ts`): a typed `---` is alone in its block and writing goes on in the next one. `/divider` and *Turn into* › *Divider* put the rule in a block below the line, whose words stay.
- **Code** (`code-context.ts`): between backticks, also before the closing one, no mark, equation, link, picture or picker takes a sign, and no mark takes one out of a web address. The code mark excludes the other marks but the link, so a link on code keeps its address.
- **Changing a block's kind**: the heading keys, Callout and Code go through `convertBlockContent`; a quote of several lines becomes one code block.
- **Links**: the dialog marks the selected words and no longer writes them again, and offers no label where the selection holds a chip, a line break or two blocks. A typed address is linked, whole, once the caret has left it, and a link that reads as its own address follows an edit of it (`external-link.ts`).
- **Lists** (`TypedListMarkers`, one rule for both modes): the space after `-` or `1.` makes the item, however large the piece it comes in, and `Ctrl+Z` takes the bullet off with it.
- **Fences** (`fence-to-code.ts`): three backticks, a language's name or none, and `Enter`.
- `$$x^2$$` is a display equation: the inline rule took it at the first closing `$`.

## Traps

- **An input rule's `state` is not the editor's.** For typed text it already holds the text; once a composition ends it is the live document. The list rule tells the two apart to know whether the marker was there before.
- **"The block starts with a marker" is not "the caret is past one".** The first draft refused `- ` typed in front of text that itself starts with `- `. Only the page mode property test found it, on about one run in three.
- **An undo is told from a redo by the undo depth, not by the text.** The list rule first asked only whether the marker came or went, so a second `Ctrl+Z`, which takes the marker's own typing back, read as a redo and gave the bullet again.
- **An address is linked only where it was just typed.** Leaving a block whose text holds an unlinked address, or one `Ctrl+Z` unlinked, changes nothing: the plugin keeps the caret's place from the last typing, not a pattern over the block.
- **A link takes in what is typed at its end.** So an address half typed when the block is left, then finished, opened the half; and one linked in the middle of a composition swallowed the next word. Hence the edit that renames, and nothing while the view composes.
- `BlockTree` may not load ProseMirror: `fence-to-code.ts` imports types only.

## Tests

`e2e/typing-formats.spec.ts` types each case in both modes, reads the stored Markdown, and for the text cases opens the page again and reads it once more. `npx playwright test e2e/typing-formats.spec.ts` on `main`'s `src/`: every test failed but `- [ ]` then `Enter`, which passed and had to stay.
Each red was the stored text or list style named in the issue: `---Next meeting` for the divider, `init` for `__init__`, a link without its address, `- [docs](…)` as text. List markers also arrive as a composition, and with their space in the same piece as the next words. The spec runs on the real backend (`// @real-backend`), and passes there.

The unit tests of each new file cover what must stay as typed: code, a stored marker, an address only passed by, a fence with text beside it. `run-mutation.mjs`'s modules `page-keys` and `page-lists`, run over the changed lines, leave no survivor; that is what asked for the undo tests in page mode.

## Review

An independent session typed into the built app and reported eleven findings; all are fixed in the same PR.

| Finding | What was done |
|---|---|
| An address corrected in its middle was linked up to the caret; one left half typed and finished kept the half as its address; words composed after one went into its link; one followed by a word in one piece stayed text | One rule: the whole address is linked once the caret has left it, never during a composition; an edit of an address link renames it |
| Paired underscores or stars in a typed address became marks | No mark rule inside an address (`inAddress`); an address keeps the underscores at its end |
| `[[…]]` and `![…](…)` in code still being typed became a page and a picture | Every picker's and the picture's rule goes through `outsideUnclosedCode`, tags, block references and emoji too |
| A checkbox whose space came with the next word was no task in block mode | `CheckboxInputRule` keeps the text after it; `MarkerBefore` (`typed-marker.ts`) is the list rule's "was it there before", now shared |
| A quote made code lost link addresses and list signs | It holds the source, through `convertBlockContent` |
| Five guards without a test that goes red | A test each, seen red |
| A stale sentence in `editor-and-content.md`, a misplaced comment in `picker-plugin.ts` | Corrected |

The second look found three more, fixed too: a word composed after a stored address took its link off (the rule now keeps the place of the edit, not the caret's); a quote made code kept Markdown's escapes (`arr\[0\]`), which came from this review's own fix; and the heading test, whose two blocks could not fail.

The third look found two: words composed after a link with a name of its own went into it, as TipTap's autolink, held back during a composition, is also what takes a link off the space after it (now only its adding waits); and a quoted formula made code lost its backslashes.

The older browser specs found one more: editing a link's address moved the caret, which now stays as it was. Thirteen others fail in this container on `main` too, on the dev server: the `flushSync` warning, two bubbles and a contrast check.
