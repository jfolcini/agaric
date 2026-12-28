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
- Built beside "Selecting and copying" (session 5402) and brought onto it once that had landed: `cutBlocks` in `copy-blocks.ts` is the one cut, `copiedDocumentText` in `pasted-input.ts` the one reader of an Agaric copy. Page mode's own cut keeps its blocks as a closed slice, so a paste cannot join them to the line.
- The mock's clipboard plugin writes the browser's clipboard too. They are one on a real system, and a pressed `Ctrl+V` pastes from the browser's. Chromium refuses that write to a page without the permission, so `playwright.config.ts` grants it to every spec. Before, the mock hid the refusal and three specs pasted what was there before: red in CI on the pinned Chromium, green in a cloud session, whose own build allows the write.
- A paste pressed before a copy or cut by a key is done waits for it (`copy-in-flight.ts`). The copy's text comes from the backend, and with a few hundred blocks that takes longer than the time between two keys: the paste brought the old clipboard, and the cut then took the blocks and that text with them.

## Reds

- The first ten tests of `e2e/paste-lands.spec.ts`, run on the mock before the spec was listed in `REAL_BACKEND_SPECS`, with `main`'s frontend and mock: 9 red, each on the block list it reads back (`Hello world- Food`, `HelloFood`, new ids where the cut ones belong). Paragraphs in the middle of a line split it before as well.
- `tests/commands/paste_blocks_tests.rs`: 6 of its first 7 red before the backend change. The two-device tests (`block_move_across_spaces_tests.rs`) were written after it and are red when a paste takes the text instead of the cut blocks.
- `e2e-tauri/block-clipboard.e2e.ts`, the web page's list, red when `pasteBelow` gets no HTML. With the `paste` listener alone switched off it stays green, since the fallback then reads the HTML.
- `clipboard-html.test.ts`: 5 of its first 6 fixtures red with `main`'s `html-to-blocks.ts`, 4 of 6 without `normalizeClipboardHtml` alone.

- The three tests of a paste pressed before the copy is done, with `holdPastesUntil` returning its copy at once: red on the block list, where the cut block is missing or the old clipboard's text stands in its place.

## The independent review

Fifteen findings. All are fixed but the last part of the second.

- Blocks cut or copied in page mode joined the line they were pasted into, and a second paste lost their formatting.
- Page mode's `Ctrl+Z` left a paste that had gone through the backend, and took back the typing before it. It takes the paste back now. A page the paste made for a `[[name]]` stays, as it does when the name was typed; the page's own undo takes that too.
- The same nested list pasted twice went into the first one's last block.
- A checkbox on one item of a mixed HTML list was lost, and a Word list that starts at an inner level nested wrongly.
- Cut blocks came back as copies where their page had been deleted since and another page has its name now, and landed one place off where a deleted parent of theirs had stood above the caret.
- Plain words copied with a space at an end lost it, and in page mode a line break inside them made blocks.
- Blocks cut and pasted over several blocks in page mode were copies. They are the cut blocks now, and one undo brings back what they replaced.
- Two reds in this log were described wrongly; corrected above.

A second look at those fixes found six more, all fixed:

- A second paste of blocks cut in page mode, into the same page, lost their task state, dates and list style. It is made from the Document text now, as every other copy is.
- A nested list pasted again went below the first paste even where its last block had been moved away since. `pasteAgainBelow` checks that the block still ends that paste.
- *Paste* in page mode's block menu took two undos: one for the paste, one for the empty block it was put in.
- An undo of a paste in page mode took back what another device had written since the page was last read, and saved that. The page is read again before the paste, which leaves the moment of the `paste_blocks` call itself.
- A copied word that read as the block cut last was pasted as that block.
- The header of `page-copy.ts` described the paste before this change.

Each fix that shows in the app has a test in `e2e/paste-lands.spec.ts`; the two backend ones are in `paste_blocks_tests.rs` and the `paste_blocks` fixture.
