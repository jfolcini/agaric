# Session 5436 — Search shows whole sentences, and find starts and ends where you are

Issue #8026: eleven small faults of the Search view, the phone's search sheet and find in page, with the maintainer's decisions in the issue. One commit per group.

## What changed

- **Find in page** starts at the first match from the caret, or from the top of what is in view when the caret is not, and goes back there when the words are not found. A second `Ctrl+F` with the same words keeps the count and the place. `Esc` and × leave the current match selected in its editor; with no match the caret goes back to where it was.
- **Search view**: coming to it again selects the kept words, `Ctrl+Shift+F` searches for the text selected in a page, and *Back* returns to the search as it was. `↓` goes from the box to the results. A tag result opens the tag's page, and `Ctrl+click` opens a result in a background tab.
- **Phone sheet**: its × stands in the row of the segments, the words of a search are kept after a result is opened, and the way to *Filters & regex* stays under the results.
- **Results** show the block as the editor does, with names in place of ids, whatever found it; a block of up to 200 letters arrives whole.

## Decisions

- **The positions the issue asks to count in the shown text travel as marks inside `snippet`**, as every other result's do, so the row has one way to draw a match. `match_offsets` keep counting in the raw `content`: the MCP `search` tool hands them to agents that edit that text (`tools_rw/tests.rs`).
- **The toggles still match the raw text.** Each raw match is mapped to the shown text (`Shown::range_showing`): one inside an id marks the whole name, one only in markup marks nothing.
- **A short term matches in the shown text**, so in a name it marks its own letters where the whole token was marked before.
- **The backend cannot know the row's width**, so the text before the first match is cut in the frontend (`maxLead`), where a palette row has one line and a Search row two. Without it a whole sentence would hide a late match that the old 32-letter window showed. A result list of 44rem has room for 200 letters and shows them all, by a container query, so a resized window needs no measuring. A wide letter counts as two.
- **On a phone, closing find does not select the match**: that would bring the keyboard up. The page takes the focus.
- 64 is the most tokens FTS5's `snippet()` takes.

## Traps

- The Search view's box mounts first in a detached header outlet and is mounted again when the outlet moves, so selecting its words in a mount effect selects nothing. The ref callback acts once `input.isConnected`.
- Chromium emulating a phone reports a hardware keyboard, which the phone's layout depends on; a spec of the bare phone deletes `Navigator.prototype.keyboard`.
- The mock returns no snippet, so a spec of a result's text is `@real-only`.
- The sheet opens on the words of the last opened result, so a phone spec that opened one clears the box before it reads the empty state.

## Tests

Red first, on a build of `main` (its own bundle and bridge), then green:

- `in-page-find.spec.ts`: "1 of 40" where the caret or the view asks for "2 of 40" and "19 of 40"; no block focused after `Esc`.
- `back-keeps-search.spec.ts`: typing over the old words gives "Welcomebread"; the selected text is not searched for.
- `search-results.spec.ts`: no result after `↓`, no tab after `Ctrl+click`, no *Tags* group.
- `search-sheet-mobile.spec.ts`: an empty box after a result was opened, × 24 px above its row, the rule 14 px off the middle.
- `search-shown-text-6277.spec.ts`: `🚀 **Qz** plan on [[…PAGE02]] with #[…TAG01]` for a short word, `…om upstairs, and the zirconia lamp` for a sentence. Its two tests of a match in sight are red without `maxLead`.
- `fts/tests.rs`: `marks_stand_in_the_text_the_editor_shows_whatever_found_it`, `a_short_block_is_shown_whole_and_a_long_one_around_its_match`. Both ends of `range_showing`, the lead and the end of a cut text, and each call of `mark_toggle_rows` go red when broken (`just falsify`).

## Review

Seven findings, all fixed: a match out of sight in a narrow desktop window, `↓` taken from an IME, a stub for a match at the end of a long block, two selected blocks run together in the box, the focus on nothing after closing find on a phone, `Ctrl+Shift+F` dead inside Search, and a sentence of `SEARCH.md` that was false for a tablet, whose sheet opens on *This page* without the kept words. The first six have a test, red before the fix. A second look at those fixes found two more, fixed the same way: `Ctrl+F` on a selection with two spaces in a row found nothing, since the one line meant for Search was made for both, and a row with a date or a priority beside its text still hid a late match, so it keeps 40 letters before it at every width.

CI found one more: on a phone the first key of a keyboard brought back the row of typed prefixes, which moved the field 45 px under the typing. Chromium also reports a keyboard by itself, most often before the sheet opens, so `typing-popups-stay-still` failed only now and then; it now takes that report away and fails every time without the fix.
