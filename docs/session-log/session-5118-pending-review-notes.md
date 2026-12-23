# Session 5118 — the pending review notes

A sweep of #7338: every note checked against `main`, the ones that hold fixed in one PR.

Faults, each with a test seen red on `main`'s code:

- **Two imports, one retry row** (#7607). An import's rebuild of the inherited tags is owed in one global row, which its clear deleted whoever wrote it: a local rebuild that failed in between, or a second import still on its way, was then owed nowhere. The row now carries the import's own marker, a later import takes it over, and the clear deletes only its own.
- **Stream after midnight** (#7532). The stream kept the day it was opened on as its first; it now follows `useToday`.
- **A refused write in a selection's properties** (#7491) put back the old style over a newer one shown since.
- **A tick in the Agenda** (#7728) sent the keyboard back to the first row, and so did *Load more*. The cursor now starts over only on other filters, sorting, grouping or another space.
- **Undo while a question is open** (#7721) undid the page behind the dialog. The browser's own undo is stopped too: it took back the page title.
- **Duplicate** (#7597) lost text silently under a key made a reference since. It is refused, as the next occurrence of a repeating task is, and the message says which value is in the way.
- **A template with such a value** (#7597) lost it silently in a new day and in a meeting; a reference to a page since moved to another space refused both. The maintainer decided: the day is made, the value left out, and the user told which. A meeting is made from its template by the same copy, so it does the same.
- **Dates under a text key** (#7627) stayed in the date column when the boot repair ran, because the key was declared, though not as a date.
- **CI's lanes** (#7668): a change to `scripts/in-jammy.sh` picked no desktop build. **The pre-push verify** (#7490) hid why the classifier failed.

A flake met on the way: `the_tombstone_fan_out_skips_a_block_restored_since_its_projection_committed` failed 2 of 400 runs under load, as one poll could carry the import past its fan-out before the restore queued. It now holds both behind a gate, as the tag-refresh test beside it does: 0 of 1600.

The rest is comments, docs and small simplifications. Inlining the task helpers of the split path (#7408) was tried and dropped: it takes `handleEnterSave` over the complexity limit. `peer_unlisted_at_start` (#7574) stays: merged into the other field it could not tell a peer nobody looked up from one that is not paired. An arrow key on a button inside an Agenda row (#7728, #7738) stays open: what such a key should do in every row is one question.
