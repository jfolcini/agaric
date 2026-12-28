# Session 5414 — lines copied from Edit as Markdown paste as blocks

The paste session 5411 left for the maintainer, who asked for it in 1.1.1.

- A copy from the *Edit as Markdown* buffer holds HTML of its lines (`data-source-line`) beside their text, and both modes read the HTML first, so `# Head` and `**b**` came in as characters. `CopyForms` is the one paste handler both editors share; for that HTML it now sends the paste on with the text alone, so it is by construction the paste of the same text from a file: code, lists, tables, a page named in the text and `Ctrl+Shift+V` included. The HTML stays on the clipboard, since a paste into a buffer takes the block ids from it.
- Markdown previews in other apps number their lines in the same attribute (`data-source-line="3"`), so only the empty one, which the buffer writes, marks a copy of ours (`isBufferCopy`). The review found that a preview's paste had lost its formatting.
- A paste on a selected block reads the clipboard through `pastedInput`, not an editor, and brought the same characters; it asks for the same mark.
- A file's front matter alone reads as no block. Page mode threw on it, and block mode sent it to `paste_blocks`, which refuses it with an error toast. Both now put its lines in as text, less the line ends after them, page mode as its drop does. On a selected block there is no text to put them in, so `pastedInput` puts a line end before them, past which `---` opens no front matter, and each line is a block. Page mode also keeps it from the block path when it names a page, which would have raised the same toast.

Dragging lines out of the buffer is untouched: a drop fires no `paste`.

Reds, each seen without the change:

- `npx vitest run src/editor/page-mode/__tests__/page-paste.test.ts src/editor/extensions/__tests__/html-paste.test.ts src/editor/__tests__/pasted-input.test.ts`: `\# Head` for `# Head`, `ab\n\n\- item` for two blocks, the `TypeError` on `attrs`, and `ab` for the front matter's lines.
- `just e2e-bridge e2e/paste-lands.spec.ts -g "Lines copied from Edit"`: `\# Head` and `\+ Pack` stored with `copy-forms.ts` as it was; `see ` stored, with `there is nothing to paste` logged, with `html-paste.ts` as it was.
- `-g "front matter alone below"`: only `first` stored, with the same error, when `pastedInput` leaves the text as it is.

Ran: `just check-fe`; `paste-lands`, the other paste and copy specs, `page-source-edit` and `link-headings-and-copied-refs` on the real commands; `node scripts/run-mutation.mjs page-paste html-paste`: none survived in `html-paste`, three in `page-paste`, two of them in `mutation-accepted.tsv` before. The new one is equivalent and recorded there. The lines the review changed were mutated again: no other survivor.
