# Session 4996 — the next occurrence of a repeating task brings its lines

#7597. Completing a repeating task made an empty next occurrence, so its steps were copied by hand every time. `copy_lines_to_next_occurrence_in_tx` now copies them in the same transaction, by the text Duplicate writes and reads.

**Decisions and traps**

- `Then nothing carries an old completed_at` in the issue was not enough: a parsed DONE line carries `completed_at` as a property of its own, so the copy drops it.
- Completing is never refused, so whatever could fail in the copy is checked before its first insert: the text reads back, `check_property_write` says whether each value would be taken, and the ops are counted, attached tags included.
- A series is told apart by `repeat-origin`, and its first task can be purged while the key stays, so no query may ask for that block: an attempt that did copied a repeating step twice and left a cancelled series' next occurrence open.
- A key changed from text to `ref` in Settings keeps the text a line held. Written as a reference it names no block and the projection drops the row, so the check refuses it by shape. A list that names a purged block still copies, without that item.
- *Edit as Markdown* makes its occurrences after the whole buffer is written, one by one, each with its lines, so a repeating step completed in the same save as its task comes out the same in either order.
- A copied property under a key with no definition is read as text, as Duplicate reads it, so the tests declare theirs.

**Red first:** `just falsify <file> <old> <new> -- cargo nextest run -p agaric-tests --test commands -E 'test(repeat_)'`, one break at a time.

| Broken | Red |
| --- | --- |
| the call of the copy | 14 tests of `repeat_lines_tests`: every one that expects lines |
| `check_copied_properties` | `a_line_that_cannot_be_copied_leaves_the_occurrence_bare` |
| text under a `ref` key taken for a reference | the same test, its last case |
| the op cap, or the tags left out of it | `lines_too_many_for_one_undo_leave_the_occurrence_bare` |
| the ops so far multiplied into the cap | `hundreds_of_lines_are_within_one_undo_and_copied` |
| `series_origin` asks for a block that is there | `a_series_from_another_device_goes_on_once_its_first_task_is_purged` |
| `repeating_series` does | `a_repeating_line_from_another_device_is_copied_once_after_its_first_is_purged` |
| the series ends before the occurrences are made | `a_save_completes_a_step_of_the_occurrence_it_ends` |
| an older occurrence dropped with the newest in it | `a_repeating_line_nested_in_its_older_occurrence_is_copied` |
| a cancelled series is not ended | `ending_the_series_takes_the_copied_lines_and_one_written_there` and two of `repeat_cancel_tests` |
| completing in a batch makes occurrences | `several_tasks_completed_at_once_copy_nothing` |
| a plain cancel advances the series | `cancelling_an_open_task_makes_no_occurrence` |

Hiding the copy's ops from the undo entry reddens nothing: taking back the new occurrence takes its lines with it.

**Mutants** in the changed Rust lines: the PR has the result. `*` for `+` in the op count of a template's copy stays: a new day has one op pending, so the sum and the product are one apart.

**Ran:** the `repeat_*` tests of `tests/commands`, the engine's recurrence tests, the conformance fixtures on both sides, the mock's vitest suite, `task-repeat-lines.spec.ts` on the bridge; the full suites are CI's.
