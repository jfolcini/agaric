# Session 5363 — A tag's list follows its keys

Step 2 of #7857: renaming a property key, or merging it into another, moves it in every tag that lists it or gives it a default.

**In the command, not in the op.** The rename and merge ops do not change what they apply: the command appends an ordinary `set_property` per tag value after them, in its transaction. A peer needs no new code, an old op replays as it did, and the toast's Undo, which takes the command's op refs, brings the tags back too. Reverting only the rename from History leaves the tags on the new key, as each op there is its own.

**A tag in the Trash follows as well**, since the values of trashed blocks do; `set_property_value_in_tx` refuses those, so the ops go through `append_and_apply`.

**A tag with both keys** keeps the place and the default of the target, the rule a block's own values follow in a merge. Only a key the tag lists counts: a default left from before a key was taken off the list gives nothing, so it is neither moved nor kept in the way of one that is.

**Ran.** The `7857` and `5841` Rust tests, the conformance fixtures on both sides (`property_key_moves_in_tags.json` is new), and `e2e/tag-defaults.spec.ts` on the bridge.

**Shown red**, each by one of the three tests in `property_key_cmd_tests.rs`: the tags left alone by the rename, and by the merge; a target key listed twice; the merged key's default winning; another space's tags and those in the Trash; and an op that does not record what it replaced, which an undo needs for a list that came from another device; and, by a fourth, a left-over default that wins, comes back or stays. The mock's op refs and its space check by `property-key-moves.test.ts`.

**Notes left from step 1's review.** The copy of `apply_page_source_inner` that an import used is gone: the import commits `open_page_source`'s transaction itself. The docs say that a bulk change past what one Undo takes back is refused whole.
