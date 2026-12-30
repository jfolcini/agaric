# Session 5481 — The notes of two days

The maintainer asked for every finding, blocking or not, left on the pull requests merged in the last 48 hours, fixed in one pull request.
Three sessions shared them: this one took what lies outside the editor's writing and the sync (R1 to R63), sessions 5482 and 5483 the rest, and this one joined the three.

## What a person notices

- The palette stops loading when its space goes away, and `#` answers with no tags in place of waiting (R2 to R4).
- The journal's stream opens each space with the days that space has loaded, not those of the last one (R10).
- A page titled with an address is one row, not a folder named `https:` (R58).
- A block cut, pasted and then copied pastes as a copy (R25).
- A read that never ends holds up one print, not each later one (R42).
- Files pasted over a page title on Linux say nothing about a block (R22), and the spaces around a pasted address stay outside its link (R57).

## Decisions and traps

- R63 said that a jump down a long *Due* panel moves its rows by 16 to 144 px.
  Measured after each paint, at three widths, with rows of one and of several lines, nothing moves, with or without the browser's scroll anchoring.
  The shift is there only between setting the scroll and the rows' first draw, inside one frame.
  A probe that reads in `requestAnimationFrame` sees it, because the ResizeObserver runs after those callbacks.
- R33 asked to drop the `undoGroup` of a highlight's save: without it two trims of one block become one undo step, and `highlight-remove.test.ts` says so.
- R46: a page that was there already opens with no caret, so handing the letters over would only hold the keys for five seconds.
- R39: the release-vault generator also runs against older tags, which save one snapshot for each space, so the count cannot be exactly one.
- R27, R29, R37, R43, R47, R50 and R55 stay as they are; the pull request gives each reason.
- Eighteen findings were fixed already, most in the pull request they were found on.
