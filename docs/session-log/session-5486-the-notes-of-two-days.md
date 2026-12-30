# Session 5486 — The notes of two days

The maintainer asked for every finding, blocking or not, left on the pull requests merged in the last 48 hours, fixed in one pull request.
Three sessions shared them: this one took what lies outside the editor's writing and the sync (R1 to R63), sessions 5540 and 5483 the rest, and this one joined the three.

## What a person notices

- The palette stops loading when its space goes away, and `#` answers with no tags in place of waiting (R2 to R4).
- The journal's stream opens each space with the days that space has loaded, not those of the last one (R10).
- A page titled with an address is one row, not a folder named `https:`, and one file in an export and in the mirror (R58).
- A block cut and then copied as Markdown or plain text pastes as a copy (R25). #8120 did the same for a normal copy, and keeps the cut where the later copy reads otherwise.
- A read that never ends holds up one print, not each later one (R42).
- After Escape in the welcome over a journal week, the keys are the app's at once; for five seconds they went nowhere (#8095's review).
  #8106 did the same for a day that has lines.
- Files pasted over a page title on Linux say nothing about a block (R22), and the spaces around a pasted address stay outside its link (R57).

## Decisions and traps

- R63 said that a jump down a long *Due* panel moves its rows by 16 to 144 px.
  Measured after each paint, at three widths, with rows of one and of several lines, nothing moves, with or without the browser's scroll anchoring.
  The shift is there only between setting the scroll and the rows' first draw, inside one frame.
  A probe that reads in `requestAnimationFrame` sees it, because the ResizeObserver runs after those callbacks.
- R33 asked to drop the `undoGroup` of a highlight's save: without it two trims of one block become one undo step, and `highlight-remove.test.ts` says so.
- R46: a page that was there already opens with no caret, so handing the letters over would only hold the keys for five seconds.
- R39: the release-vault generator also runs against older tags, which save one snapshot for each space, so the count cannot be exactly one.
- R11: the row's own handler prevents the default for Enter and Space alone, so the list remembers a row for no other key.
- R53: since #8115 an address is looked for in the text without its old link, which only the transaction has, so that one stays.
- R52 is the maintainer's to decide: a late task dated between a past week and today is in no list of that week.
- R58: a title is split into its folders by `pathParts` in the frontend and `title_parts` in the backend.
  A plain split on `/` anywhere between them loses an exported title on the way back in, for the import cleans the recorded title again.
- R15 to R17 stay: the tag needs the opener itself for its middle click, the block menu hands what it remembers to the hook that calls `keepTyped` and `dropTyped`, and the second giving-back of the focus serves a layer that took it and went during the exit.
  No spec needs that second one, but without it the code has one condition more and that case leaves the keyboard nowhere.
- #8088's last note is wrong: a dialog with its own close handler, unmounted while open, lets its block go, for Radix calls the handler then too.
- R27, R29, R37, R43, R47, R50 and R55 stay as they are; the pull request gives each reason.
- The mirror's failed start (R5) is told as part 3's `Pause::NotStarted`, and like every pause only where a folder is set.
- Fourteen findings were fixed already, most in the pull request they were found on.
