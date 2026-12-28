# Session 5411 — page mode pastes `+` lines as blocks, and leaves no empty line in a list

Two pastes went another way in page mode than in block mode. Session 5410 found them; the maintainer asked for both in 1.1.1.

- Lines whose only Markdown is a `+` or a `1)` came in as their text. A block's own Markdown keeps both as text, so `holdsNoMarkdown` took the lines for plain ones. It now asks block mode's `LIST_LINE_RE` first; `LINE_MARKER` will not do, since its `\s` takes a no-break space beside a dash for a marker's. `+1`, `+34 600 …` and `2 + 2` stay text, as in block mode. One `+ milk` line goes into the text as `milk`, also as in block mode: the backend's `is_paragraph` does not tell a `+` item from a paragraph. Two more pastes follow block mode with it: one `- x` line after a tab is a block, and plain lines right above a `+` line are one block, as they were above a `-` line.
- Blocks copied in Agaric and pasted into a list inside a block left empty lines after them: a copy of blocks ends its last line. Line ends after the text are now taken off, as in block mode; words copied with the space after them keep it.

Found and left for the maintainer, since it changes block mode too: lines copied in *Edit as Markdown* and pasted into a block or a page come in as their characters, `# Head` and `**b**` included. The buffer's copy holds HTML of its lines (`data-source-line`) beside the text, both modes read the HTML first, and its text is Markdown shown as text. The first fix reaches a clipboard of text alone, such as a Markdown file's. The browser test takes the buffer's text and puts it on the clipboard alone.

Reds, each seen without the change to `page-paste.ts`:

- `npx vitest run src/editor/page-mode/__tests__/page-paste`: `+ Pack` for `Pack`, `buy + milk` for `buy milk`, and two empty lines after `two`.
- `just e2e-bridge e2e/paste-lands.spec.ts -g "Page mode pastes what"`: `  + Pack` at the top level for `Pack` one deeper, and the empty lines stored.

Ran: `just check-fe`; `paste-lands` and the `page-mode-paste` specs on the real commands; `node scripts/run-mutation.mjs page-paste`: 565 killed, 2 survived, both in `mutation-accepted.tsv` before.
