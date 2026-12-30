# Session 5484 — The frontend mutants that survived two days of merges

The complete run 52663272245 (`mutants-frontend`, `main` at 493f36b7) found 8 survivors in 5
modules. Three more were hidden in it: a mutant whose tests time out counts as caught, and on the
slow runner three of `page-tasks` that no test catches had timed out. One more came from the review
of #8091, in a file that is not enrolled. None showed a fault of the app.

Eight are caught by a test now:

- `block-value-write`: a task's row may be behind the task. A state picked there is written also
  when the block cannot be read first and the row shows that state already.
- `meeting-dialog` (two): a meeting whose link cannot be read is no page's undo step, and its
  message still takes it back.
- `page-keys`: with a picker open the indent key is the picker's. The test pressed the default key,
  which #8083 took away, so it had stopped testing anything; it sets one now.
- `page-tasks` (three): an attached picture put in the text goes from the list under it; a picture
  that another block holds is not this block's to delete once it is taken out of the text.
- `use-block-zoom-empty-seed` (#8091): the caret goes to the new line after the last line is deleted
  from its menu.

Two were code that changed nothing, and it is gone: `knownSpelling`'s early return for an exact
spelling, and the branch in `setRowTaskState` that left a null value out.

Two are in `mutation-accepted.tsv`: a fallback for the title of a new meeting's page, which always
has one, and the list of drawn pictures of a block without attachments, which nothing reads.

For the next one: read the timeouts of a run too.
