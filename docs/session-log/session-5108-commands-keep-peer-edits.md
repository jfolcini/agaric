# Session 5108 — Commands keep another device's edit

Three review notes from #7631, #7562 and #7566 that were still true on `main`. A slash command, *Turn into*, a blur that splits a block and one that folds a task marker, a property line or a tag out of it wrote the block whole, over an edit another device had made meanwhile. Undoing a delete in page mode could delete a block another device had created. An undo pressed between the two writes of *Turn into* took back the text only.

**Decisions and traps**

- Each of those writes now sends the text it started from, as typing does (`base_text`), in page mode too.
- Typing that a command finds unsaved is sent first, as an edit of its own. A `# ` at the start and a word at the end are one splice over the whole text, which overlaps any remote edit.
- A remote insertion at the very start of the block goes before the command's marker: `Peer: # title`, text kept but no heading. Changing the rule in `rebase_edit` for this would change every save; it is in the docs instead.
- The divider, the code block and a quote or callout of several lines change both ends of the text, so they still replace a remote edit between them. The query builder's write into an existing query and *Paste as text* send no base either; neither was in the brief.
- The note said *Edit as Markdown* sends no base. It does (`apply_page_source`), and a changed page refuses the save or is merged. Only the docs were wrong.
- An idle save answering after a command had mounted its text set the editor's baseline back to the older text, and the next save, from that base, dropped the remote edit. `useDebouncedContentCommit` now leaves the baseline of a text mounted since, which the editor's new `mountCount` tells. Comparing baselines could not: the first save of a new block moves it too, and the review found a letter written twice (`abccd`). `main` wrote it twice in the reverse order, an idle save answering before the first save a dialog sends; `useEditorBlur` compares the mount count there now.
- Page mode's restore reads the live rows first: an ancestor that was live before the restore did not come back with it, so it is not deleted again.
- `/code`, `/quote` and the list commands need no hold: they leave the editor's own history, which takes the `Ctrl+Z`.

**Edited assertions**

- `unanswered-save-peer-edit`: *a slash command after two saves* pinned the loss (`# …`, without `Peer: `). It keeps both now, also after the block is left.
- `block-undo-chains-page-undo`: *after /h2…* holds the answer of the heading's save, no longer of every `edit_block`: the typing goes out first.
- `useEditorBlur`: *leaves a baseline a newer commit moved meanwhile* had the order the wrong way round. A block's saves answer in order, so what answers meanwhile is older, and the baseline follows the newer text.
- Unit tests that pinned an `edit`, `edit_block` or `splitBlock` call have the base in it, and stubs answer with the text they were sent, which the store now adopts.

**Red first:** the new tests, run on `main`'s code.

| Test | Red |
| --- | --- |
| `command-keeps-peer-edit` (real commands), all seven | `Buy milk` for `Buy oat milk` |
| `page-blocks.command-base`, `page-commit-base` | the other device's word gone |
| `page-save`: takes a restored block out of the new block a peer moved it into… | that block deleted |
| `useDebouncedContentCommit.base`: the baseline a command mounted | set back to the older text |
| `editor-lifecycle` (real commands): typing saved while the first save of a new block is unanswered, on the branch as reviewed | `abccd` for `abcd` |
| `editor-lifecycle` (real commands): typing saved by a dialog while the idle save of a new block is unanswered | `abccd` for `abcd` |
| `undo-holds`: an undo pressed between the text and the list style…, five cases | list style `none` for `bullet` |
| `BlockTree`: an undo pressed before Turn into has written the list style… | the undo sent before the style |

**StrykerJS** on the changed lines leaves the log and toast texts of a refused list style.
