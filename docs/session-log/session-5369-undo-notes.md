# Session 5369 — two notes from session-5364

Follow-up to session-5364 (#7932).

**A revert from the History view is now tested with another device's words in the line.** It puts back the text the History view shows, and is not replayed over what came since, as an undo is. `just mutants-diff` over `history.rs` left one mutant alive, the guard `keep_unseen` replaced with `true`; `a_revert_from_history_puts_back_the_text_it_shows` kills it.

**The browser mock compares two ways of joining texts by their UTF-8 length**, as the backend does. It counted UTF-16 units, so for a line that mixes Latin and Chinese it could pick the other way. The case is in both tables.
