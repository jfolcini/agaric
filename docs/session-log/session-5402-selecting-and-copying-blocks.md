# Session 5402 — Selecting and copying blocks as other apps do

#7964, rows 1 to 5, 9, 10 and 12: the usual keys, a mouse drag, the block menu and the bar do what Notion, Workflowy and Word do. Pasting and moving (the other rows) is its own pull request.

**What there is now.**

- With only the caret in a block, `Ctrl+C` copies the block with everything under it, a fold's section included, and `Ctrl+X` cuts it and puts the caret in the block before. `Ctrl+A` takes the block's text, then every block. Page mode does the same on the cursor's block, but its first `Ctrl+A` still takes the whole page: there the page is one text.
- A mouse drag that starts on text highlights words, in one block or over many; one that starts beside the text selects blocks (`use-block-drag-select.ts`). Both are live, both ways, over the journal's days, and scroll at the edges. Touch keeps its gestures.
- A copy of a highlight over several blocks takes its words from the blocks' content (`highlight-copy.ts`), not from the page's HTML. Released within one block, a highlight becomes the editor's selection.
- A copy is written once from the Document text (`block-clipboard.ts`): clean HTML, plain text, and the Document text itself in the HTML's `data-agaric-blocks`, base64 of its UTF-8. Every path writes it: the keys, the menu, the bar, and an editor's own `copy` and `cut` events, which is what the system's *Copy* runs.
- The block menu starts with *Cut*, *Copy*, *Paste*, *Copy link*, *Copy as*. *Copy subtree content* and *Copy selection* are gone: they are *Copy*. *Copy link* is an `agaric://block/` address in other apps and a block reference in Agaric.

**Decisions and traps.**

- The clipboard plugin's `writeHtml` is refused on Android, and nothing reads HTML through the plugin. So `writeCopy` tries the plugin, then `ClipboardItem`, then the text alone, and the app remembers its last copy: a paste that brings only that copy's plain text reads as its Document text.
- The plain text is no longer the Document text, so every reader of `text/plain` inside the app had to be looked at. *Edit as Markdown* lost a pasted block's properties until it read the Document text too.
- A selection's bar and menu act from the tree they are in, which need not hold the selection's last block. `selectionByPage` assumed it did, and from such a day took that day twice and missed the other.
- The bar of the selection appears above the rows and pushes them down, so during a drag the pointer was a row off. The bar waits for the release (`block-drag-selecting` in `index.css`).
- A selected row still has no tint while it is dragged over, only its tick: #7165 took the tint away on purpose.
- happy-dom does not run ProseMirror's paste on a dispatched `ClipboardEvent` in page mode, so page mode's *Paste* row is tested in the browser only.
- The caret's block is read from the store when a copy runs. As a dependency of the handler it re-rendered every row at each move of the caret (`BlockTree.focus-renders.test.tsx`).
- `enter-merge-latency.spec.ts`'s two *Add block* tests fail on the Vite dev server and pass on the build the Playwright config makes: reuse a dev server with `PW_REUSE` for the inner loop only.
- The browser draws the highlight. The app draws it only where the browser cannot: out of the block being edited, and from a press that keeps another block's editor. Extending the browser's own drag at every move made Chromium find the press inside the highlight and drag the text instead.
- A row that scrolls out of view becomes an empty placeholder, which cut a long highlight to its last screen. A row where the highlight starts or ends now stays (`useViewportObserver.ts`).
- WebKitGTK sends no blur when a focused editor is removed. After `Escape` TipTap still said `isFocused`, so the next press on text was cancelled, and a drag highlighted nothing. Only the real app showed it.
- `Ctrl+X`, `Delete` and `Backspace` do nothing on a highlight over several blocks. Removing exactly the words means joining the first and last block, giving the last one's children a parent, and deciding about what a fold in between hides: a change of its own.
- A right-click on such a highlight keeps the web view's menu, as ours would act on whole blocks. On words within one block ours opens, and its *Cut* and *Copy* take the words.
- WebKitGTK does not run a script's `execCommand('copy')`, so the real-app spec copies selected text with the key.

**Reds.** Each by `just falsify`, the browser ones with `e2e/copy-blocks.spec.ts -g <test>` on the bridge, each at the assertion named by the test:

- `use-block-keyboard.ts`: no `onCopyBlock` call (*Ctrl+C with only the caret*); cut without `caretOnly` (*with text selected*); `Ctrl+A` without `allSelected`, and without `isEmpty` (its two tests).
- `use-block-copy.ts`: the caret not put in the block before (*Ctrl+X*). `copy-blocks.ts`: no `flushActiveDraft` (*typed but not saved*); no `taken` set, no other day's store, no blank check (`use-block-copy.test.ts`).
- `use-block-drag-select.ts`: no margin press, no edge scroll, no `CONTROL` check; the block being edited not left (*out of the block being edited*), a press beside another editor not drawn (*while another block is edited*), the browser's highlight set at a move too (*text of several blocks*), and the release's click swallowed twice (*from beside the text*: the next click did nothing).
- `highlight-copy.ts`: whole blocks instead of the parts (*text of several blocks*). `StaticBlock.tsx`: the highlight dropped at the release (*stay highlighted*, *never their block*). `use-block-copy.ts`: *Copy* on selected words taking the block, our menu on a highlight, `Escape` leaving it. `useViewportObserver.ts`: the first row made a placeholder (*to the edge*).
- `EditableBlock.tsx`: before its fix, the real app highlighted nothing after `Escape` (`block-clipboard.e2e.ts`).
- `use-block-drag-select.ts`: no click handed on (*stay highlighted*), the old highlight kept at a press (*no key deletes*, *text of several blocks*), an embed's text treated as margin (*words in an embed*). `highlight-copy.ts`: the embed's own words not told apart (*words in an embed*).
- A break that survived: extending the highlight as the view scrolls. Chromium and WebKitGTK both do that themselves, so the code went.
- `page-copy.ts`: cut without its delete (the keys' and the menu's page mode tests); the whole document instead of the selection (`page-block-ids.test.ts`, a copy from within one block to within another).
- `copy-forms.ts`: no `copy` handler (*text copied inside a block*). `clipboard.ts`: the last copy forgotten (*pastes back with all it had*), and kept over a *Plain text* copy (*the block menu starts with*). `BlockContextMenu.tsx` and `BlockBatchActionMenu.tsx`: *Cut* that only copies (the menu's and the bar's tests).
- `capabilities/desktop.json` without `clipboard-manager:allow-write-html`, the app rebuilt (`just e2e-real e2e-tauri/block-clipboard.e2e.ts`): the first try survived, because WebKitGTK takes the `ClipboardItem` that `writeCopy` falls back to. The spec now holds that fallback back, and goes red.
- `source-buffer.ts`: before its fix, a paste of a block lost its `priority::` line (`source-buffer.test.ts`).

**Edited assertions.** `block-menu-rows`, `link-headings-and-copied-refs`, `page-mode-block-menu` and `page-mode-gutter` specs, and the menu, toolbar and title menu tests, name the new rows and what they copy. The page mode tests paste a copy by a paste event instead of `pasteHTML`, which skips the handler that reads our own copy; no expected value changed. Three more follow from the rows: `editor-lifecycle` drags from the editor to the page title, as a drag onto another block now goes on over it (row 4); `side-pane` walks the menu to *Open in side pane*, as *Cut* comes first (row 9); `reading-room` counts nine buttons in the bar, still on one line (row 10). `journal-month-grid` went red on `main` too on 28 December: January's grid begins with that day's week, so today's seeded page was a second written day. It now uses the month after next.

**Review findings.** Fixed: words highlighted in a block that is not being edited were lost at the release, so `Ctrl+X` took the whole block; *Cut* and *Copy* in the menu did the same on selected words; *Plain text* pasted back with its formatting; the first quick click after a drag was lost; the "own press" test never pressed a link; comments that named the old rows. The second look found three more, fixed: a highlight let go in the margin did not open its block, so the menu's *Cut* took all of it; a click on a highlight over several blocks opened the block with all its text selected; words in an embed could not be highlighted. Left: the shortcuts hook's own copy of `cutBlocks`, since the pasting half moves that branch out.
