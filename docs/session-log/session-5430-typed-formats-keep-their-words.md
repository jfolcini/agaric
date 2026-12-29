# Session 5430 — What is typed forms at once and keeps its words

Issue #8020: eleven faults in what forms as it is typed, in block mode and in page mode. All eleven were reproduced first.

## Shipped

- **Dividers** (`divider-input-rule.ts`, `page-divider.ts`): a typed `---` is alone in its block and writing goes on in the next one. `/divider` and *Turn into* › *Divider* put the rule in a block below the line, whose words stay.
- **Code** (`code-context.ts`): between backticks, also before the closing one, no mark, equation, link or picker takes a sign. The code mark excludes the other marks but the link, so a link on code keeps its address.
- **Changing a block's kind**: the heading keys, Callout and Code go through `convertBlockContent`; a quote of several lines becomes one code block.
- **Links**: the dialog marks the selected words and no longer writes them again, and offers no label where the selection holds a chip, a line break or two blocks. A typed address is linked whatever follows it, on `Enter` and as the block is left (`external-link.ts`).
- **Lists** (`TypedListMarkers`, one rule for both modes): the space after `-` or `1.` makes the item, however large the piece it comes in, and `Ctrl+Z` takes the bullet off with it.
- **Fences** (`fence-to-code.ts`): three backticks, a language's name or none, and `Enter`.
- `$$x^2$$` is a display equation: the inline rule took it at the first closing `$`.

## Traps

- **An input rule's `state` is not the editor's.** For typed text it already holds the text; once a composition ends it is the live document. The list rule tells the two apart to know whether the marker was there before.
- **"The block starts with a marker" is not "the caret is past one".** The first draft refused `- ` typed in front of text that itself starts with `- `. Only the page mode property test found it, on about one run in three.
- **An undo is told from a redo by the undo depth, not by the text.** The list rule first asked only whether the marker came or went, so a second `Ctrl+Z`, which takes the marker's own typing back, read as a redo and gave the bullet again.
- **An address is linked only where it was just typed.** Leaving a block whose text holds an unlinked address, or one `Ctrl+Z` unlinked, changes nothing: the plugin keeps the caret's place from the last typing, not a pattern over the block.
- `BlockTree` may not load ProseMirror: `fence-to-code.ts` imports types only.

## Tests

`e2e/typing-formats.spec.ts` types each case in both modes, reads the stored Markdown, and for the text cases opens the page again and reads it once more. `npx playwright test e2e/typing-formats.spec.ts` on `main`'s `src/`: every test failed but `- [ ]` then `Enter`, which passed and had to stay.
Each red was the stored text or list style named in the issue: `---Next meeting` for the divider, `init` for `__init__`, a link without its address, `- [docs](…)` as text. List markers also arrive as a composition, and with their space in the same piece as the next words. The spec is on `REAL_BACKEND_SPECS`, and passes there and on the mock.

The unit tests of each new file cover what must stay as typed: code, a stored marker, an address only passed by, a fence with text beside it. `run-mutation.mjs`'s modules `page-keys` and `page-lists`, run over the changed lines, leave no survivor; that is what asked for the undo tests in page mode.
