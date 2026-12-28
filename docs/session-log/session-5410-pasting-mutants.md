# Session 5410 — the mutants the pasting change left (#7976, #7977, #7978, #5966)

#7970 changed how a paste lands in page mode, and the mutation lane then named 132 mutants in the files it touched: `page-paste.ts`, `html-paste.ts`, `remote-patch.ts` and `token-ids.ts`. One was in a bug: words copied with a space and a `#` before them, ` # b` out of `a # b`, lost both when pasted into a line in page mode. The regex that takes a marker off HTML's lines took it off copied words too. It now takes a `#` at the start of the line only. With it, a copy that ends in a bare `-` after a line break types its `-`, where it made an empty list item.

Many were in a second spelling of a question the code already answers, and went with it. `page-paste.ts` had four regexes for a line's marker and now has one, `LINE_MARKER`; its task rule is `pastedTaskParagraph`, block mode's own; its walk for "holds nothing" is `holdsContent` of `token-ids.ts`. The rest are killed by whole pastes through the editor: which block a paste lands in, how deep, where the caret is, what one undo takes back.

Two are accepted in `mutation-accepted.tsv`: `read === null` made `true` has ProseMirror parse a text whose parse nothing uses, and the room a paste starts with is `null` or `undefined`, which no reader tells apart.

Traps:

- A surviving mutant in a guard does not show that no input reaches the guard. Five guards were taken out for that and are back, each with a test, once the reviewer sent the same pastes through the old code and the new: a file's front matter dropped in a page reads as no block and was lost; a rule after the one pasted over is what the deletion selects, and went too; a checkbox item in an empty list item showed its brackets; a list line after a no-break space went to the block path; a plain-text paste made while HTML was being read left that HTML's link as text. Compare old and new before calling a guard dead.
- The history joins two changes made within half a second where they touch. A test that two of them are undone apart passes for the wrong reason unless the clock moves on, or the second touches what the first typed.
- `holdsNoMarkdown` sends plain lines away before `page-paste.ts` splits them, so a test of how it splits needs Markdown in the text.
- TipTap's paste rules read `**bold**` and `[a](b)` after the default paste too. A test that a line was left to the default paste needs what they do not read, such as `$x^2$`.
- The mutation run counts a timeout as a kill, so the counts in the PR are from a run alone on the box.

Left as they are here, because a fix changes what a person sees (session 5411 has both):

- A list written only with `+`, pasted in page mode, comes in as its text. Block mode makes blocks of it. `holdsNoMarkdown` does not know `+` as a marker.
- Blocks of ours pasted into a list inside a block leave an empty line at the end of the list in page mode. Block mode drops it.

Reds: the mutants; and on `main`'s `page-paste.ts`, `cbd` for `c # bd`. Ran: `node scripts/run-mutation.mjs token-ids remote-patch html-paste page-paste`, `just check-fe`, and the paste and page-mode specs of `e2e/` on the mock.
