# Session 5675 — print with tabs open, and arrows over a link's icon

Two faults found by hand on a Linux desktop (WebKitGTK 2.52.6), both in 1.1.2 as well: #8308 and #8309.

## Seeing WebKitGTK from a container

Chromium shows neither fault by itself. The mock build of the frontend runs in a real WebKitGTK window here: `/usr/bin/python3.12` with `gi` and `WebKit2` 4.1 (other Python versions lack `_gi`), a `Gtk.Window` under `xvfb-run` and `dbus-run-session`, `evaluate_javascript` to drive it, and `WebKit2.PrintOperation` with the `Print to File` printer for the PDF. The first sheet out of it was the one in the issue: tab bar on top, cream box ending short of the foot.

## Print (#8308)

- `print.css` named what to hide beside the page, and the tab bar was missed. It now hides every child of the shell's main pane but the view header and the content, so the storage failure banner, which was missing as well, and whatever comes next stay off. The find bar and the side pane were hidden already. The view header stays named: on the journal it holds the day's title.
- The shell's own ground is white on paper. Setting `--background` instead would have been one line, but a P1's letters and several mixed colours are drawn from it.
- `page.pdf({ printBackground: true })` prints as WebKitGTK does, which is how `e2e/print-page.spec.ts` shows the tint.
- A folded bullet's ring is left out: its children are on the paper. Block mode unfolds for the print and never had it.

## Arrows (#8309)

Over a chip's `::before` WebKitGTK answers, from `caretPositionFromPoint` and `caretRangeFromPoint` alike, with offset 0 of the block's first box: the list marker, or the first text where there is none. The fix is in `caretAt`, which the arrows, clicks and the highlight drawn over blocks share, and applies only where the answer lies before the chip under the pointer. The svg icons of external links and attachments are in the DOM and answered right.

Page Up and Page Down read their landing in the mounted editor through ProseMirror's `posAtCoords`, which is given the same wrong answer; they now ask `caretAt` for a chip first. The review found that one.

`caretAt` compares the point with the chip, not its node: over a chip's right edge in the editor both engines answer with the paragraph around it, past the chip, and an element around another counts as preceding it.

## Reds

- `npx playwright test e2e/print-page.spec.ts -g "two tabs|folded section"`: the sheet holds `#fdfbf9`, and the bullet has the ring.
- `npx vitest run src/editor/__tests__/click-caret.test.tsx`: the caret is before `see`, not before the link.
- `e2e-tauri/smoke.e2e.ts` on the real app built without the fix: `•xxSee the …` for the two arrows, and `•xSee the …` for Page Down.

Ran here: the related vitest files, `print-page`, `click-caret` and the smoke spec. Its two screen-reader tests need `org.a11y.Bus`, which the container lacks. `print.css` makes `e2e-related` pick every lane whole, so those are CI's.
