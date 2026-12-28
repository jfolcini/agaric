# Session 5410 — the mutants the pasting change left (#7976, #7977, #7978, #5966)

#7970 changed how a paste lands in page mode, and the mutation lane then named 132 mutants in the files it touched: `page-paste.ts`, `html-paste.ts`, `remote-patch.ts` and `token-ids.ts`. None was a bug a person could meet.

Many were in code no input reaches, or in a second spelling of a question the code already answers, and went with it. `page-paste.ts` had three regexes for a line's marker and now has one, `LINE_MARKER`; its task rule is `pastedTaskParagraph`, block mode's own; its walk for "holds nothing" is `holdsContent` of `token-ids.ts`. The rest are killed by whole pastes through the editor: which block a paste lands in, how deep, where the caret is, what one undo takes back.

One is accepted in `mutation-accepted.tsv`: `read === null` made `true` has ProseMirror parse a text whose parse nothing uses.

Traps:

- The history joins two changes made within half a second where they touch. A test that two of them are undone apart passes for the wrong reason unless the clock moves on, or the second touches what the first typed.
- `holdsNoMarkdown` sends plain lines away before `page-paste.ts` splits them, so a test of how it splits needs Markdown in the text.
- TipTap's paste rules read `**bold**` and `[a](b)` after the default paste too. A test that a line was left to the default paste needs what they do not read, such as `$x^2$`.
- The mutation run counts a timeout as a kill, so the counts in the PR are from a run alone on the box.

Left as they are, because a fix changes what a person sees:

- A list written only with `+`, pasted in page mode, comes in as its text. Block mode makes blocks of it. `holdsNoMarkdown` does not know `+` as a marker.
- Blocks of ours pasted into a list inside a block leave an empty line at the end of the list in page mode. Block mode drops it.

Reds: the mutants. Ran: `node scripts/run-mutation.mjs token-ids remote-patch html-paste page-paste`, `just check-fe`, and the paste and page-mode specs of `e2e/` on the mock.
