# Session 5501 — the unreliable bridge tests, a to o

The share: every spec on `REAL_BACKEND_SPECS` whose name begins with a to o. Each was read for waits that do not wait for what they need, and the whole share was run with the processor busy, in several workers, with every backend answer held for 300 ms (`E2E_LATE_ANSWERS`) and every frame for 80 ms (`E2E_LATE_FRAMES`). The slow tests of the same share are a pull request of their own.

The app was at fault twice:

- **The mirror kept a line given more words outside Agaric a second time.** A page made in Agaric is mirrored empty, then with its first line; with that line then edited in another editor, the file explained the empty text as well as the newest, and the empty text lost less. So the save was read as a new line beside the old one. `closest` (`src-tauri/src/mirror/ingest.rs`) no longer counts a line of the newest text as lost when the file has it with words put in. `mirror-inbound` and `mirror-read-back` failed nearly every run once the mirror looked at the folder more often.
- **Ctrl+Z put an empty line on the page.** Zooming into a line with nothing under it makes a line to write on, deleted again on the way out. With nothing else to undo, the positional undo took back the newest op, that delete. It took the create along only within the half second of an undo group, so it depended on how long the look inside lasted. A blank line made and deleted within the visit that held nothing in between is now in no group: `enumerate_undo_group_in_tx`, its twin `undo_group_size`, and the mock.

Decisions, all from the review:

- Likeness is not enough to call one line an edit of another. "call Bob" added in an editor that still has the old text open is as like "call Ana" as an edit of it would be, and taking it for one deletes "call Ana". So a word changed outside, in a line the mirror wrote since the text before, still leaves both lines: what is kept twice can be seen and deleted, what is lost cannot.
- The undo passes over no line from an earlier visit, which may have carried a file or a state, and none that held another line, whose move out cannot be undone while its parent is in the Trash.
- Only a line of the newest text counts as grown. One typed with a pause was mirrored in two goes, and correcting it outside would read as a change of the first go and leave both. The price is as before: a line changed here and in an editor with the old text open takes the editor's words.

The rest were the tests:

- `block-keyboard-move`: 200 ms waits to see that nothing was sent. Each now makes a move that does send after it, and looks for that one alone.
- `block-ref-picker`, `inner-links`, `editor-lifecycle`: visibility and counts read once.
- `keys-in-blocks`: *Exit zoom* named two things while the zoom opened, and the later writes joined the undo group of the look inside when the run was quick.
- `mirror-inbound`: it waited for one more pass of the mirror after the line was read in, but an idle mirror makes none, so it failed when the pass had ended first. It asks for the state itself, and `mirrorPassAfter` is gone.
- `closing-gives-the-caret-back`, `canvas-open-at-card`, `insert-emoji`, `enter-merge-latency`: keys sent within a frame of the click that opens a line, before it had the caret. The first failed once in the soak and 5 times in 22 with frames held for 80 to 300 ms and the processor busy; the other three have the same fault by reading, and were not seen red. Each waits for the caret. `canvas-edit` sends them that early on purpose: the app keeps those once its editor is loaded.
- `back-to-your-place`, *Week*: it counted the Saturday's tasks, among them the seed's own for tomorrow and yesterday, so it failed every Friday and Sunday. `agenda-advanced`, `features-coverage`, `agenda-every-task`: a month of four weeks, February 2027, has 28 cells, and its last day has no tomorrow in the grid. Found by running the share with the clock of the browser and of the bridge moved (libfaketime for the bridge, a `Date` of its own for the page) to 28 February and other days.

Traps: tests that stop `page.clock` time out under `E2E_LATE_ANSWERS`, since the delay is a timer of the page. `undo_group_plan_seeks_the_attachment_ops_index_4335` holds a copy of the undo group's SQL.

Reds: the other changed browser tests, with a fault planted in what it covers (a refused move that is sent all the same, a picker with one row or with ids for text, a tag chip without its test id, a blank line that stays); `keys-in-blocks` on a bridge from before the fix; `a_line_only_the_newest_text_holds_given_words_outside_is_no_second_line` and the fixture `undo_page_group_passes_over_tidied_line` on the code before; `a_line_added_in_a_stale_editor_keeps_the_blocks_agaric_added_since`, `a_line_typed_with_a_pause_and_corrected_outside_is_no_second_line` and the fixture `undo_page_group_takes_a_blank_line_that_held_something` on the first version of each fix.
