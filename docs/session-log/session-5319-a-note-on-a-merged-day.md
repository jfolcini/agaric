# Session 5319 — a note written on a merged day

From the random everyday test before 1.1.0 (`claude/everyday-wider`), its journal steps.

Two devices each make today's page while apart. The first to sync merges the younger page into the older one: it moves the notes and deletes the emptied page. The other device, which has not heard, goes on writing on its own page. At the next sync that page arrives deleted, and what was written on it since goes to the Trash with it.

The journal repair now also takes such a day out of the Trash and merges it again. A day is one of these when the repair deleted it (a `delete_block` op marked `housekeeping`), an older page of its date is live, and blocks lie in the Trash with the day: the merge had moved all it held then, so these came later. A day that a user deleted too is left alone. The op log says who deleted it: this device's own ops, and the other's as a session brings them.

A restore indexes its blocks again after its commit, so the repair's driver does the same for the days it takes out.

Tests, in `merged_day_tests.rs`: `a_note_written_on_a_day_merged_away_meanwhile_is_on_the_day_that_is_left`, red without the change on the page the note is on, and `a_day_merged_away_and_deleted_by_hand_stays_deleted`, red without the clause that looks for a user's delete.
