# Session 5501 — the unreliable bridge tests, a to o

The share: every spec on `REAL_BACKEND_SPECS` whose name begins with a to o. Each was read for waits that do not wait for what they need, and the whole share was run on `main` with the processor busy, in several workers, and with every backend answer held for 300 ms (`E2E_LATE_ANSWERS`). The slow tests of the same share are a pull request of their own.

The app was at fault twice:

- **The mirror kept a line edited outside Agaric a second time.** When the file was saved again before the first save was read in, the base for the merge was the newest text that left the fewest lines unexplained. An edited line counted the same as a new one, so an older text could win, and the line came back beside its edit. `closest` (`src-tauri/src/mirror/ingest.rs`) now breaks that tie on the lines that edit none of the text's own. Two lines are an edit of each other when what they share at both ends is at least three characters and over half of the shorter one; with less, "one" was an edit of "outside", and an existing test said so. `mirror-inbound` and `mirror-read-back` failed nearly every run once the mirror looked at the folder more often.
- **Ctrl+Z put an empty line on the page.** Zooming into a line with nothing under it makes a line to write on, deleted again on the way out. With nothing else to undo, the positional undo took back the newest op, that delete. It took the create along only within the half second of an undo group, so it depended on how long the look inside lasted. A blank line come and gone is now in no group: `enumerate_undo_group_in_tx`, its twin `undo_group_size`, and the mock. The fixture `undo_page_group_passes_over_tidied_line.json` pins both sides.

The rest were the tests:

- `block-keyboard-move`: 200 ms waits to see that nothing was sent. Each now makes a move that does send after it, and looks for that one alone.
- `block-ref-picker`, `inner-links`, `editor-lifecycle`: visibility and counts read once.
- `keys-in-blocks`: *Exit zoom* named two things while the zoom opened, and the later writes joined the undo group of the look inside when the run was quick.

Traps: tests that stop `page.clock` time out under `E2E_LATE_ANSWERS`, since the delay is a timer of the page. `undo_group_plan_seeks_the_attachment_ops_index_4335` holds a copy of the undo group's SQL.

Reds: each changed browser test, with a fault planted in what it covers (a refused move that is sent all the same, a picker with no rows, a tag chip without its name for tests, a blank line that stays); `keys-in-blocks` on a bridge from before the fix; the two mirror tests and the conformance fixture before theirs.
