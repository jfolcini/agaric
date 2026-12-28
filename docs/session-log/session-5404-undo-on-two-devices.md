# Session 5404 — undo on two devices

Three faults the random histories found after one document for the whole vault (#7961), and four small things, before 1.1.1.

## Words lost after an undo: fixed

- `take_edit_back` read what the other device did to the block as one splice, from its first change to its last. A change before the text an undo takes back and one after it were therefore one change that holds the text, and the undo wrote its own text over both. It now compares piece by piece: what they changed before that text and what they changed after it are two changes, and both stay (`put_back_at`).
- A change that ends where the text starts, or starts where it ends, keeps the text at that place. Only a change that holds the text is searched, for the place where they left the most of the text around it. Two changes of theirs with none of this device's text between them are not cut apart. `None`, and the undo's own text written whole, is left for a block that no longer holds the text the edit wrote.
- The browser mock's twin is `takeEditBack`; its table has the same rows.
- Red on main: `cargo nextest run -p agaric-engine -E 'test(edit_rebase)'` gave `left: None, right: Some("buy milk eggs today")` in `their_changes_on_both_sides_of_the_text_taken_back_are_kept`; `cargo nextest run -p agaric -E 'test(undo_keeps_what_another_device_wrote_on_both_sides_of_the_word)'` gave `left: "milk eggs", right: "buy milk eggs today"`; eight of the new rows of `undo-keeps-their-text.test.ts` gave `expected null`. Seeds 2301418 and 2302899 (three devices, moves on) end with `text lost` on main and pass now.
- `an_edit_taken_back_keeps_both_texts` asserted that an undo keeps both texts exactly where an edit does. That was the fault, so the property is now one-sided: where an edit keeps both, the undo does too.
- Both type in one block, sync, both undo: no history on main has the words twice. `two_devices_that_undo_their_words_at_once_leave_the_line_as_it_was` is green on main and stays as the test of it; it goes red (`left: "breand eggs"`) when `rebase_edit` no longer shifts the range past what the other device typed.
- A device that wrote the whole line anew left none of the text around the text taken back, and a short text is then found in its new words by chance. `Call Ana at 5`, B makes it `Call Anna at 5`, A writes `Dinner at nine`, B undoes: `Diner at nine`. Main puts B's old line back there and loses A's. Neither is right; the doc comment of `take_edit_back` says which was chosen. A rule of "at least half of the text around it is left" stops it and refuses cases the tests want.
- Not changed: a save has the same one-splice rule (`rebase_edit` in `edit_block` and in the draft's write). A line open on B, in whose middle B types while a sync brings A's words before and after it, is saved as B has it, and A's words are gone. That is the last-write-wins of `docs/architecture/editor-and-content.md` § Typing during sync. `.or_else(take_edit_back)` there turns the reviewer's test of it green, and brings the trade above to every pause in typing: letters typed into a line another device rewrote would land in its words. It is a question for the maintainer, not part of these faults.
- Cost: the search is the block's length times the length of what they changed. An erase taken back between two changes of theirs, in a release build: 1 ms in a block of 2 KB, 18 ms in 10 KB, 0.5 s in 50 KB, 12 s in 256 KB, the longest a block can be. Left as it is: a block that long, changed at both ends on another device while an erase is taken back on this one, is far from everyday use.

### Does an undo write a character twice?

- Session log 5364 counted 21 of 2,034 random undos whose text held a character twice. Its probe is not in the repository. The everyday histories, in which every character is typed once, were given one for this: after each undo that changes a block's text, does the text hold a character twice?
- 1,140 two-device histories (seeds from 1) and 1,500 each with two and with three devices (seeds from 5000000), moves off, with main's `take_edit_back` and with this one: 2,347 such undos, none with a character twice, and both versions write the same text in every one. The fix shows only where another device wrote on both sides, as in the two seeds above. Nothing more was looked for.

## Erased text returns: left as it is

- Loro has no undelete. An undo of an erase types the words again, as new characters. Three histories follow from that:
  - A erases a word and takes that back, B erases the same word: the word is there (`deleted text back`, seed 2102156).
  - B types a word, A erases it and takes that back, B takes its typing back: the word is there (seed 2301085).
  - A and B both erase a word and both take that back: the word is there twice (`text doubled`, seeds 5000875 and 5002291).
- In all three the devices agree and nothing is lost. The first two are what one of the two users asked for. The third is wrong, and one keystroke repairs it.
- How near to everyday use: the same word has to be erased and put back on both devices before they sync. How it is put back makes no difference: the page's undo, the editor's own undo once the erase was saved (after a pause of 700 ms, `CONTENT_COMMIT_DEBOUNCE_MS`) and typing the word again all write new characters. Once one device has the other's undo, its own writes the word once (`undo_puts_back_once_what_the_undo_of_another_device_wrote_again`). Of 20,000 random histories, in which an undo follows every fourth step, two ended so, both the third kind.
- A fix has to tell the merge which characters an undo put back, so that two such undos count once and an erase of the old characters reaches the new ones. That is a record in the document, so a change of its format, or a device acting on the op log of another, which the op log is not for. Repairing after the merge is no way out: two devices that each remove a copy can remove both.
- `docs/features/sync.md` says what happens.

## Inherited tag left over: no fault

- A tags a block, C deletes it, B adds a child last: `a_block_put_last_under_a_tagged_block_another_device_deleted_inherits_no_tag` is green on main, on the two devices the child reaches after the delete and on the one the delete reaches after the child. Without `remove_inherited_of_deleted` in `project_pass_c` it fails where B takes the delete. Nothing was changed.

## Small things

- `plan_reverse_apply_order` takes `keep_unseen`; the caller no longer overwrites it in the plan.
- The two everyday-history tests of the pull request CI move pages between spaces. `started` was split out of `check`, so the seed kept for the moves-off history shares the vault of the others. With the move replaced by a panic, 5 of 9 two-device and 7 of 8 three-device histories fail, so these seeds do move pages.
- The comment above the boot line names `_desktop-build.yml`.

## Does the replay boot lose a user's text? Yes

- How a user gets there: most starts build the engine from what was saved with every write. A start replays instead after the app was killed at a bad moment: during an earlier replay, or after a change that failed and was rolled back over what a sync had just brought. It also replays after a disaster recovery, when the saved rows do not fit together, and on the first start after an update from a build that kept no rows. `docs/architecture/data-and-events.md` § The replay boot has the list.
- What is lost: the replay deletes the `loro_doc_delta` rows and builds from the snapshots, so the engine no longer holds what another device sent since the last snapshot, until the next sync. A block that came in that time has its row and no place in the engine.
- The scenario: A makes a block that reads `from A`. B syncs, types in it and is killed before the save, so the words are a draft (`from A, typed on B`, typed from `from A`). B starts with a replay boot. `recover_single_draft` writes the draft to the row and to the op log, finds no block in the engine to write it to, and deletes the draft. The next sync brings the block back as A has it and the row follows: both devices read `from A`.
- How it was shown: a test beside `session_save_tests.rs`, not committed: `paired(Boot::Replay)`, the block made on A and pulled by B, `save_draft` on B, the marker cleared, then `rehydrate_registry` and `recover_at_boot`. After the boot the engine has no such block, the row reads the typed text and no draft is left; after the next sync, and after another start, both devices read `from A`.
- The guard that was tried: `recover_single_draft` returns an error, and so keeps the draft, while the engine holds no block for it. The draft was then recovered at the start after the next sync, and both devices read `from A, typed on B`.
- The reviewer's own version of the guard turned 25 of the existing `recovery::tests` red; their vaults seem to have rows and no block in the engine. Whoever takes the guard starts there.
- Why it is not in: a save made in the same window, before the next sync, is lost the same way (`edit_block_inner` in the same test: the row reads `from A, saved on B`, and `from A` after the sync). The guard covers the draft and not the save. The maintainer decides whether to take it alone.

## What still ends differently

5,000 random histories each, seeds from 5000000, with the fix:

| devices | moves | histories that fail |
|---|---|---|
| 2 | off | 2: seeds 5000875 and 5002291, `text doubled`, both erase and both take it back |
| 2 | on | 0 |
| 3 | off | 0 |
| 3 | on | 0 |

Main fails 5000875 too, in its first 1,000 of each kind.

## Review

An independent session reviewed 105bea3: all reds reproduced, gates green, six findings.

- Five parts of `put_back_at` had no test (the rule that one text of theirs is not cut in two, each half of what they left, each check that theirs is part of the text put back). Fixed: five rows in the Rust table and the mock's. Each part was broken once in each; its row went red.
- The call of `rebase_edit` in `take_edit_back` was not needed. Deleted, in the mock too: a splice that ends before the text taken back, or starts after it, is the case that touches. Old and new give the same answer on all 1,771,561 triples of texts up to four characters of `a`, `b` and `é`. The reviewer also found the new function to answer as main's wherever main kept both texts, on 5,270,760 triples.
- The same one-splice rule in a save: not changed, reason above.
- A rewritten line gets a changed word: said in the doc comment, reason above.
- "It needs the page's undo" was wrong for the erased text that returns: corrected above.
- `docs/features/sync.md` now says "before they synced".

## What ran

- `cargo nextest run -p agaric-engine -E 'test(edit_rebase)'`, the tests of `src/spaces/` this touches, the vitest files related to the mock's change (`scripts/test-related-ts.sh --range origin/main...HEAD`), `npm run typecheck`, `npm run lint`, `just clippy`.
- `just mutants-diff`: all 45 mutants of `edit_rebase.rs` are caught, as it is after the review (before it, 44 and one that did not build); of the five of `history.rs`, two are caught and three do not build. The sixth of the app crate replaces the body of `bootstrap_spaces_and_sweep`, of which only a comment changed, and which nothing below the real binary calls.
- Running time of the two CI tests, alone on a quiet machine, twice each: two devices 6.0 s and 6.1 s on main, 5.8 s and 6.0 s now; three devices 9.9 s and 9.4 s on main, 9.1 s and 9.2 s now.
