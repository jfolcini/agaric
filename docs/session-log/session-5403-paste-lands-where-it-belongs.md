# Session 5403 — a paste lands where its content belongs, and cut and paste moves blocks

Issue #7964, "Pasting and moving", rows 6, 7, 8 and 11. Built on the one-document engine (#7961), without which a block could not move to another space.

- What is on the clipboard decides where it goes. `PasteSplice::landing` replaces the rule that the first pasted block always joined the text at the caret, which put `- Food` into the middle of a line. Page mode has a twin, `landingOf`, because its pastes stay in the editor's document until it saves; `e2e/paste-lands.spec.ts` drives both.
- Several plain paragraphs split a line only in its middle. At its end they go below, so the line stays as it is.
- One line with a list marker is a block, not text. One line of a heading or a list item copied from a web page is text where there is text around the caret, since a browser puts the element on the clipboard even for a part of it.
- A copy made in Agaric carries `data-agaric-blocks` also when it is words within one block. Blocks end their last line there and words do not, which is how a paste tells them apart (`ownCopy`). One block alone never joins a line; several plain ones split it in its middle, so a copy that starts and ends in the middle of blocks reads on.
- A cut is still a delete. The frontend remembers the ids and the clipboard's text (`rememberCut`), and a paste of that text sends the ids. The backend restores and moves them in one transaction when all are in the Trash, and otherwise pastes the text. No operation was added. `restore_block` leaves the text to the engine, so what another device wrote on a cut block meanwhile arrives on it at its new place.
- The refusals of a move into another space are gone: they were there because each space was a document of its own. A property keeps its value as it is where the new space defines it differently, and a link to a page of the old space shows as a broken one there, as after *Move to page*.
- What a cut remembers is in memory. After a restart of the app a paste makes copies, and the cut blocks are in the Trash.
- A paste on a selection takes the web view's own `paste` event. WebKitGTK fires it with no editor focused, before the fallback, and with the HTML, also of what the clipboard plugin wrote; its `clipboardData.types` can be empty while `getData` answers, so the code never asks `types`. `navigator.clipboard.read()` answers there for what Agaric copied, right after a key or click, and refuses another program's clipboard, so a paste from a menu reads another program's text alone on Linux. `enable_clipboard_access` would lift that, but only a window built in Rust takes it, and ours comes from `tauri.conf.json`.
- The fixtures of Notion, Google Docs, Word, Logseq and Obsidian are written by hand after the known shape of their clipboard, not captured from the apps.
- The mock's clipboard plugin writes the browser's clipboard too. They are one on a real system, and a pressed `Ctrl+V` pastes from the browser's.

## Reds

- `npx playwright test e2e/paste-lands.spec.ts` on `main`'s frontend and mock: 9 of 10 red, each on the block list it reads back (`Hello world- Food`, `HelloFood`, new ids where the cut ones belong). Paragraphs in the middle of a line split it before as well.
- `tests/commands/paste_blocks_tests.rs`: 6 of its first 7 red before the backend change. The two-device tests (`block_move_across_spaces_tests.rs`) were written after it and are red when a paste takes the text instead of the cut blocks.
- `e2e-tauri/block-clipboard.e2e.ts`, the web page's list, red when `pasteBelow` gets no HTML. With the `paste` listener alone switched off it stays green, since the fallback then reads the HTML.
- `clipboard-html.test.ts`: 5 of 6 fixtures red before `normalizeClipboardHtml`.
