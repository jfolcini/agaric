# Session 4633 — the editor wave's accepted mutants, killed; four paste and key bugs fixed

#7244 (session 4618) enrolled five modules in the weekly mutation run and recorded 81 mutants as equivalent in `mutation-accepted.tsv`. This session takes those lines back down to 12. Code that did nothing is simplified away, so the mutant has no site left. Mutants whose equivalence reason was wrong get a test. A line stays only where neither works.

| Module | Accepted before | After |
|---|--:|--:|
| `in-page-find-replace` | 7 | 0 |
| `html-paste` | 6 | 1 |
| `page-keys` | 17 | 2 |
| `markdown-reveal` | 33 | 6 |
| `page-paste` | 18 | 3 |

**Corrections to session 4618.** Several of its equivalence reasons were wrong:
- **page-keys:** `joinBackward`'s `above === index - 1` fast path is not the same as the move-then-join path. The moved path adds a delete and an insert step, and an undo after a peer's edit to the joined block then loses the peer's text. A test now pins it.
- **markdown-reveal, early returns:** the early returns before a redraw (`!primaryButtonDown`, `next === editing`) were said to skip only an empty transaction. An empty transaction still makes a new `EditorState` and notifies every listener, so tests now pin both.
- **markdown-reveal, destroyed view:** "TipTap drops a transaction on a destroyed view" is false for TipTap 3, so the `isDestroyed` check stays.

Both "found, not fixed" items of session 4618 are fixed here.

**Bugs fixed.**
- **Backspace into a hidden block (page mode).** Take a block that opens with a list, right after a collapsed block's hidden blocks. Backspace at its start fell through to ProseMirror's join and put the list into the last hidden block. `joinBackward` now takes any caret at a block's first position: a block that opens with a list or quote joins through ProseMirror's `joinBackward`, past the hidden blocks, as a paragraph does.
- **Escaped Markdown pasted as plain text (page mode).** Text whose only Markdown is escapes pasted with its backslashes kept, and the italic paste rule could eat an asterisk.
  - Several lines: `holdsNoMarkdown` replaces `plainText`. Text is plain only when its parse keeps every non-whitespace character unmarked.
  - One line now goes through block mode's `pasteOneLine` (exported from `html-paste.ts`), with no paste event for the paste rules.
- **A one-line HTML paste split the block (block mode).** One line of HTML shaped like a `*` item (`<div>* item</div>`) was read with `parse`, which made it a bullet list and split the block around it. `insertInlineMarkdown` now reads it with `parseLine`.

**Behaviour that changes with the fixes.**
- **Delete at a collapsed block's end** now moves a next block that opens with a list into the collapsed block, as Backspace does; before, the key did nothing there. With no fold, Delete still joins the item's text.
- **The block menu's Merge** is offered for a block that opens with a list, and moves the list whole.
- **A one-line paste in page mode** reads marks, links, math and refs as block mode does. A line that reads as its own text, a bare URL, a task line, a line beside HTML or files, a Shift paste and a paste into code keep ProseMirror's own paste.
- **A lone `<p>$$E=mc^2$$</p>` HTML paste** becomes inline math, as a plain-text paste of the line already did.

**Simplified away** (each module's tests and `vitest related` pass):
- **find-replace:**
  - the scan's length ternary (`slice` already does it);
  - the `?? ''` text fallback;
  - the null and overlap checks `replaceIn` repeated (`ownPieces` now returns the text pieces a range overlaps, typed);
  - both no-ranges early returns, which only spared a parse.
- **html-paste:**
  - the ancestor loop, now TipTap's `findParentNodeClosestToPos`;
  - `pasteOneLine`'s node check, now `fragment.eq`;
  - the unused plugin key.
- **page-keys:**
  - the empty-selection guard;
  - the depth-0 ternary;
  - `applyRows`' optional chains (it reads the document directly);
  - `headingBlocks`' optional dispatch;
  - the `onNavigate` default and `?.` (the option is now required).
- **markdown-reveal:**
  - one `drawnIn` helper replaces three nullable reads;
  - the mark name in the widget key;
  - `dir > 0` is now `dir === 1`;
  - `stepInRtlText`'s out-of-block check;
  - `charUnderPointer` and two ternaries, now `pressAt`;
  - the plugin view's null checks (TipTap 3 runs the plugin's `view()` before any transaction reaches `apply`);
  - the `return true` after `preventDefault` (ProseMirror reads a prevented event as handled).
- **page-paste:**
  - the schema throw (now the `as NodeType` other page-mode files use);
  - the id filter;
  - `pasteKeepingIds(…, false)` (a plain `replaceSelection`);
  - `caretAtJoin`'s first-match check;
  - the empty-HTML check;
  - `addOptions`;
  - the unused plugin key;
  - the `pasting` initial value;
  - `blockPath?.(paste)`.

**Kept accepted lines**, each with its reason in the file:
- the four extension names and one plugin key label (nothing reads them by string, and a test asserting the string is vacuous);
- `OUTSIDE_HEADING_MARKER = true` and `data-find-skip`'s `''` (only presence is read);
- markdown-reveal's two `'after'` literals (`markerBesideCaret` reads any side but `'before'` as `'after'`);
- page-keys' `find(...)?.parent_id` (dropping it takes a cast);
- page-paste's `styles[k] ?? 'none'` and the clipboard HTML fallback.

**Found, not fixed:**
- **Outside HTML pasted in page mode turns literal Markdown into marks.** HTML from outside whose text shows a literal `**x**` (`<p>**x**</p>`) turns bold, through `page-block-ids.ts`'s paste meta. Block mode keeps it literal through Turndown. Dropping the meta would also stop URL autolinking on outside HTML.
- **An undo after a join past a fold can lose a peer's text.** Undoing such a join after a peer edited the joined text loses the peer's text, as any join done as a move does.
- **`markerBesideCaret` (`revealed-markers.ts`) reads any side but `'before'` as `'after'`,** which is why two `'after'` literals stay accepted.

**Traps.**
- **An app restart stops subagents mid-task and leaves no completion record.** The edits survive in the worktree. Resume the agent with a message to read its own diff first.
- **Main's dependency cleanup (#7242) replaced TipTap packages.** A worktree seeded with a symlink to the main checkout's older `node_modules` resolves the wrong packages; the seed script says so ("does not match package-lock.json"). The follow-up worktree took its own `npm ci`.

**Checks.**
- **Stryker on all five modules in the merged tree:** every survivor matches an accepted line, and there were 0 timeouts. The load average was 9–25 during the runs.
  - `in-page-find-replace` 120 killed, 48 s
  - `html-paste` 317 killed, 1 survived, 113 s
  - `page-keys` 301 killed, 2 survived, 341 s
  - `markdown-reveal` 465 killed, 6 survived, 427 s
  - `page-paste` 333 killed, 2 survived, 1 no coverage, 1 runtime error (`pasteOwn`'s guard forced on, as in session 4618), 249 s
- **Each bug fix's test was shown red on the old source** with the predicted assertion.
- **Static checks:** `npm run typecheck`; oxlint and oxfmt on the changed files; `check-stryker-modules`.
- **vitest:** `vitest related` on the five changed sources: 87 files, 2598 tests.
- **Playwright:** the paste, page-mode keys, reveal, block-menu, replace and chord specs: 114 passed on the mock, and the 113 tests of those `REAL_BACKEND_SPECS` lists passed on the bridge. The rest of what `e2e-related` selects (the whole of both lanes) is CI's.
