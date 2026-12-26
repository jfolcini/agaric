# Session 5374 — A table that includes nested tags

Step 5 of #7857: *Include nested tags* above a tag's table also lists what carries `book/novel` on the page of `book`. It is off until turned on, and kept with the rest of the table in the tag's `tag_table`. A renamed or merged property is now followed there too.

**No new query.** The engine already has a leaf for the one tag (`TagOrRef`) and one for the tag and those nested under it (`Tag`); the switch adds the second to the first, for the table and for *Also tagged* below it. `Tag` alone would drop a query block that names the tag, which the list had.

**Shown only where it does something**: on a tag with a table that another tag is nested under. Whether one is comes from `useSpaceTags`, the read the tag pickers make, and the table waits for it so that the switch does not push it down. A name change reads it again, so the switch comes when the first nested tag is made on the open page.

**The table follows a renamed property.** `move_tag_key` moved a key in the tag's list, its defaults and the tag it takes pages from, and left `tag_table` with the old name, so a rename lost the column's sort, place and filter. It now writes the table too, as one more op the rename's Undo takes back. A tag that offers both keys of a merge, its own or a parent's, keeps what its table has for the one merged into, as it keeps that one's default; a sort by the merged one alone becomes one by the other. A sort or column under a name the tag does not offer is left from an earlier property, and goes: a column hidden under it would hide the renamed one. Filters all stay, since one works, and its chip shows, by a key the tag does not offer. The first version dropped such a filter in a merge, even from a tag that had nothing to do with it; the review caught it.

**A test that failed now and then.** `JournalPage.integration.test.tsx` answered `list_referencing_keys` (#7942) with an empty page where the backend answers a list.

**Ran.** `e2e/tag-page-table.spec.ts` on the bridge, vitest and nextest, and screenshots at desktop and phone size, light and dark, in *Spore print* and *Plain*. On the phone a filter's × reached into the switch's label; the switch's row has the full touch height there.

**Shown red**, in `TaggedTable.test.tsx` and `use-tag-table.test.ts`: each leaf, the list below the table, the switch without a nested tag, a tag whose name only starts the same, the case of the parent's name, turning it off, a stored value that is no boolean, the table before its switch, and a nested tag made while the page is open. In Rust by `a_rename_moves_the_key_in_a_tags_table_7857` and `a_merge_keeps_the_targets_place_in_a_tags_table_7857`: each part of the table, what is left over, and which key goes. `property_key_moves_in_tag_table.json` holds the mock to the same.
