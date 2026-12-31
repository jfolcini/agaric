# Session 5622 — The frontend mutants that survived in page mode and the editor

The 234 mutants that survived the `mutants-frontend` run 52884470006 (main at `e6d6dc64`) in thirteen
modules of `src/editor`: `page-keys` #8096, `remote-patch` #7978, `page-tasks` #5964, `page-paste` #7977,
`html-paste` #7976, `page-save` #5962, `page-block-ids` #5960, `page-gutter` #6108, `page-properties`
#5961, `page-tags` #5963, `page-lists` #5977, `page-collapse` #6107 and `markdown-reveal` #8008.

Four showed a fault of the app, each fixed with its test red first
(`npx vitest run src/editor/page-mode/__tests__/page-keys.test.ts`, and `remote-patch.test.ts` for the
last):

- Delete at the end of a quote or a list joined the next task in one press, and its checkbox was gone
  without a word. The checkbox goes first now, as `docs/features/keyboard.md` says. Red: `setTask` was
  not called. The key now does there what it does after plain text for every block below: `> q` and
  `b` make `> qb`, `- one` and `- two` make `- onetwo`, and a divider or a table stays its own block
  and takes the caret. It pulled each into the block before.
- Backspace or Delete that joined a block with sub-blocks to one whose fold was left over from a
  sub-block deleted while it was collapsed hid those sub-blocks. The join opens that fold. Red: the
  hidden blocks were `[E]`, not none.
- Backspace on an empty line put a sub-line back to a depth another device had changed, where the
  line stays. Red: the sub-line was at depth 1, not 0.
- A line deleted on another device right above or below a line just typed went with the break typed
  next to it, so an undo of the typing left an empty line. A line that was there first goes with the
  break that was there with it. Red: the block read `one\` and an empty line, not `one`.

The review found the Delete half of the second, which had been left open, and the Backspace half of the
first: at the start of a task that is a list, the task joined the line above and its checkbox was lost.
Both are fixed (`page-tasks.test.tsx` for the second; red: `setTask` was not called). It also found that
the last one still leaves the empty line when the old line had been edited here. That stays: asking at
each step of the history, not only at its oldest, which line is still there whole joined two lines at
the undo of a break typed after a bold word or a chip, a worse and more common fault, and it has a test
now.

Code no test could tell was there is deleted instead of tested: the second history close in
`landNodes`, the early return of `caretAtJoin`, `isEmptyLine`'s case for an empty code block, the
caret arithmetic of `joinEmptyLine`, null checks that a `Map` answers, and the task rule's check for a
marker its own pattern does not take.

- A mutant named "no coverage" can be covered: `page-tasks`' `[ ] ` rule had tests, but only in
  `PageModeEditor.test.tsx`, which its module does not run. The rule has its own tests now.
- A paste test at `a|b` does not show that `__init__` keeps its signs: TipTap's paste rule needs a
  space before them. The caret is after a space now.
- One line of HTML that reads as plain Markdown still goes through ProseMirror's own paste. It looked
  like dead code until a probe over many kinds of HTML showed what the short way loses: a no-break
  space, and a weight given by a style.

What no test can tell apart is in `mutation-accepted.tsv` with its reason: names both sides read from
one constant, null ids that only the type allows, and a length check that only saves a walk through
the undo history. Two entries whose line is gone are deleted.
