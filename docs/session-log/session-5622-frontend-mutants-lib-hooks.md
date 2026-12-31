# Session 5622 — The frontend mutants of lib, hooks and components

The `mutants-frontend` run on e6d6dc64 left survivors in 25 modules, nearly all on lines whose behaviour only the browser specs showed. This is the half in `src/lib`, `src/hooks` and the components: vault-import (#3766), history-utils (#3756), classify-word (#6836), move-to-page (#7832), undo-shortcuts (#7834), meeting-dialog (#6435), date-utils (#3752), block-value-write (#7831), use-block-dnd (#7835), inline-property-parse (#3758), import-runner (#8218) and page-title-menu (#8219). Each is run with `node scripts/run-mutation.mjs <module>`.

## What a mutant showed to be wrong

All three are in a folder's import and were red first in `src/lib/__tests__/vault-import.test.ts`. The first two are about the heading that repeats a note's name (`wholeTitleHeading`).

- **A `.markdown`, `.mdx` or `.txt` note in a subfolder kept the heading.** The same note at the top of the folder lost it, and so did a `.md` one anywhere.
- **A heading under a blank line was rewritten to the whole title and stayed.** The backend takes the heading off only from the first line, or the first after the front matter, so the page of `Ideas/Ideas.md` came to say *Ideas/Ideas*. It stays as written now.
- **A Notion export with folders `pages/` and `journals/` was read as a Logseq graph.** Its pages kept Notion's 32-character ids in their titles and lost their folders. A pick whose file names say Notion is Notion's now, whatever its folders are called, unless it holds `logseq/config.edn`: a graph may be full of pages copied from Notion.

## Code that went

- `move-to-page`: the page's title line is split off once, with no list of the other lines to join again, and the folded lines are no longer optional: both callers pass them.
- `block-value-write`, `use-block-dnd`, `useImportRunner`, `vault-import`, `history-utils`, `classify-word`: a condition that another one already decided.
- `FileField` needs no id where no label points to it, as the meeting's summary file has none.

- `useImportRunner`: `settleImported` counts the page it settles, so no caller asks whether there was one.

New in `mutation-accepted.tsv` are the `?.` on `moveToDay`, the null check of `rootParentId` in `turnIntoPage`, and the two ends of the overlap test in `unknownKeyWords`, where words never touch. The entries whose line is gone are deleted.

## A message with two buttons (#8203's note on #7338)

*Open* and *Undo* after a capture left its words a column a few letters wide at 320 px. The buttons of such a message now always stand below its words (`src/styles/controls.css`), with no limit of width: the review measured German at 412 px, where *Seite öffnen* and *Rückgängig* left the words 72 px, and a message on a computer is narrower still. `e2e/nothing-cut-off.spec.ts` measures a 320 px phone, a 412 px one and a computer, the latter two in German, each red first.

The message is taller for it, and at the end of a page on a phone it lay on the line just pasted, which could scroll no further: `e2e/paste-message-touch.spec.ts` showed it. A page on a phone now scrolls 4 rem past its end (`--message-room` in `layout.css`), in blocks and in page mode, always and not only under a message, so that neither a message that goes nor the other mode moves the text. A tablet has none: its message stands in a corner, and the column of a day's tasks beside the notes is as long as the pane.

## Checked, and nothing to change

`QueryBoard`'s "gives each column three Tab stops" takes 0.3 to 0.4 s alone on a quiet machine, under the second it was to stay below: its 20 s were the machine's.
