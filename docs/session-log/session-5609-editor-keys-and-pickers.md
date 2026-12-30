# Session 5609 — Pending review notes: editor keys, pickers, signs, turning blocks

The lines of #7338 on the editor's keys, its pickers and typed signs: the notes on #8130, #8157,
#8168, #8169 and #8189, and what builders had seen and not written down. Each was checked on `main`
first; the browser ones by a throwaway spec on the mock and on the real commands.

What changed for the user:

- `::` opens the property list only at the start of a line, which is where a property is read. That
  one rule settles three notes (`**Status**::`, `the ::state`, `::` after a chip).
- The value list of a property offers what the text can hold (a choice with Markdown signs would be
  stored with a backslash), and goes on after each comma where the property holds several.
- The *Turn into* list: what is typed in it is no step of the history, and the chords that move or
  copy the block wait until it closes. `SlashCommand` marks every transaction while its menu is
  open (`dispatchTransaction`), which replaced the mark on each of its own.
- `:o:`, `:dog:`, `:cat:` and others mean what GitHub says. The generator gave a name to the first
  emoji that had it in any list; GitHub's own names go first now.
- A block that takes in one with sub-blocks while folded unfolds, in both modes, for Delete and
  Backspace. Page mode pinned the opposite in three tests; they were edited.
- A link whose text has code with a lone bracket keeps its address (`scanBalancedClose` skips code).
  A footnote's label cannot hold a backtick any more: `[^` then a code span with a bracket reads as a
  link's text, and the round-trip property found it.
- A slash command picked in an unlocked embed says why nothing happens. Running it there would need
  every handler to act on another page's store.

Traps:

- A guard in `use-block-keyboard.ts` that reads `editor.storage` goes after the key check: an image's
  node view mounts the hook on an editor without that storage.
- Suggestion rows render in a unit test only with `EditorContent` mounted.

Left, with the reason on #7338: `one<u>**two</u>six**` loses bold on one letter when edited. The
serializer nests the longer mark outside, and here that delimiter would stand between two letters;
keeping it needs a second nesting rule, for bold that starts in a word exactly where underline does.
And in page mode Ctrl+Z in the text does not take back a date: the text's history holds typing alone,
and the page's undo, after Escape, takes the date back, as `docs/features/editor.md` says.

Fixed before this session, checked in the app: Ctrl+O then Escape on a new block, Tab and the caret,
Tab over code lines, `/code` with a link, Ctrl+K on a reference, bold around code, *Turn into* on a
bullet, Ctrl+Shift+L, *Duplicate* in page mode, a property at the end of a list item, the first
sub-item joined into a dated line, four quick Backspaces, `- ` and the checkbox in an embed.
