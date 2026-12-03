# Session 4638 — page mode keeps Markdown in HTML and Shift pastes as text

Session 4633 (#7262) listed three found-not-fixed items. This session fixes the paste one, finds a second paste bug of the same cause, and settles the other two.

**The cause.** Page mode left outside HTML (all but lists) and a plain-text paste (Shift) to ProseMirror's own paste. That dispatch carries `uiEvent: 'paste'` (from ProseMirror, and from `page-block-ids.ts`'s `handlePaste`), so TipTap's paste rules ran on the text. The mark rules (`flanking-marks.ts`, the stock Code rule) read `**x**`, `` `y` `` and `*z*` as marks, where block mode keeps them text.

**Bugs fixed.**
- **Outside HTML** pasted in page mode turned literal `**x**`, `` `y` `` and `*z*` into marks. It now goes through block mode's conversion, as HTML lists already did (#6727): Turndown writes Document text, which is read as several lines or as one line (`pasteOneLine`). So literal Markdown stays text, a bare URL is still linked (by the reader, as in block mode), and `<b>` is still bold.
  - What still keeps ProseMirror's own paste: a copy from an editor of ours, HTML that reads as no blocks, and one line that reads as its own text.
- **A plain-text paste (Shift)** in page mode turned `**x**` bold and linked a URL. It now lands with no paste event for the paste rules, as `Ctrl+Shift+V` is documented to.
  - This also covers `view.pasteText`, so `pasteAsText`, the block path's fallback when a paste is refused, lands literal too.
  - `plainPaste` is cleared on each paste's DOM event, because ExternalLink's handler, ahead of page mode's, can take a Shift-pasted bare URL. It is also cleared by the `handlePaste` that reads it, because programmatic pastes fire no DOM event.
  - The property test found the second clear: `pasteText` followed by a cut and paste of own blocks lost the moved block's id.

**What Stryker on `page-paste` turned up after the fix.**
- **`pasteAsText`'s `isDestroyed` guard did nothing.** TipTap 3's `dispatchTransaction` returns early on a destroyed view. Its one test had only been red through the paste rules, which threw on a destroyed editor and which a plain paste no longer runs. The guard is gone.
  - It never covered its real caller either: a destroyed TipTap editor's `editor.view` is a stand-in whose `isDestroyed` reads false. That caller can't reach a closed page anyway, because the page's save queue runs before the editor is destroyed.
  - Session 4633 wrote that TipTap does not drop a dispatch on a destroyed view. `Editor.dispatchTransaction` shows it does.
- **The clipboard read is simpler.** With no clipboard, `handlePaste` returns first. The only such paste left is ProseMirror's own `pasteHTML`, since `pasteText` is plain and is taken earlier. So the `?? ''` fallback and its accepted line are gone.
- **New tests for fallbacks no test reached once all outside HTML was converted:**
  - one line that reads as its own text (its underline kept);
  - paragraphs pasted into a list in a block's content;
  - one line beside a copy of ours.

**Behaviour that changes.**
- Outside HTML holding no list lands once its conversion answers, not at once.
- Edited tests, each pinning the old path: "keeps HTML holding no list to ProseMirror's own paste, at once" (now awaited and renamed), "keeps one line with HTML or a file beside it…" (waits for the HTML paste before moving the caret), and the conversion-failure log's message (`HTML list conversion failed` → `HTML conversion failed`).

**Not fixed, and why.**
- **An undo after a join past a fold can lose a peer's text.** This can't be fixed in ProseMirror's step model, which has no move step. A join past hidden blocks must carry some content across them as a copy. Today that copy is the one joined block. Moving the hidden blocks instead would put the loss on them. `joinBackward`'s doc comment now says so.
- **`markerBesideCaret` reads any side but `'before'` as `'after'`.** This is not a bug: the parameter is typed `'before' | 'after'`. Its two accepted mutants replace `'after'` with `""`, which TypeScript forbids and nothing at runtime passes. Session 4633 listed it as found-not-fixed; that was wrong.

**Found, not fixed.**
- **Lines pasted into a list or a table in a block's content in page mode.** Several lines there still keep ProseMirror's own paste, and so the mark paste rules. Block mode puts them in as literal lines.
- **A Shift-pasted bare URL** in page mode is still linked by ExternalLink's handler, which runs ahead of page mode's. Block mode's Shift paste puts it in as text.
- **Outside HTML dropped** (not pasted) in either mode still takes the mark paste rules, which run on drops too.

**Checks.** See the PR.
