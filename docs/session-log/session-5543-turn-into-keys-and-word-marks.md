# Session 5543 — Turn into shows its keys, and a mark takes the word at the cursor

Third of five PRs for #8044, the second half of its heading "Formatting and Turn into".

*Turn into* shows each row's key and opens the code and callout pickers right under their row. `Ctrl+Alt+0` makes a block plain text and `Ctrl+\` takes formatting off. With nothing selected a mark acts on the word the cursor is inside of. `[] ` is a task and `1) ` a number. A task line in a quote or callout has its checkbox, `>>` after a quoted line is a quote in the quote, and the default highlight colour has a dot, as it looks like yellow.

Decisions and traps:

- `>>` is read only after a line with one `>`. At a block's start it stays text: a pasted Python prompt (`>>> print(1)`) starts so. Text that starts with `>>` right after a quote is written `\>>`, or the quote would take it in on the next read.
- The word at the cursor is formatted by the `toggleMark` command itself, so the buttons do it too. A TipTap command's `state.tr` is the running transaction and `tr` in its props is the same one; `state.selection` follows it once `state.tr` was read.
- The open picker stands between two `role="menu"` lists: a menu may hold no text field.
- Page mode reads a typed task marker when the caret leaves the block, `Escape` does not leave it. A browser spec has to move on first.
- The stock `Mod-Alt-0` of TipTap's paragraph is taken out: it kept the list style.

A callout's own title in place of its type (E7-14) stays out. *Turn into* › *Callout* makes the block's text the first line, so a whole paragraph would turn into a bold heading, and in the editor the first line of a paragraph cannot be styled apart from the rest. The separator in the bubble (E7-24, R1-15) had been put right by #8087.
