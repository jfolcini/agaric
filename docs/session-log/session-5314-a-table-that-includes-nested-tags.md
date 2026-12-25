# Session 5314 — A table that includes nested tags

Step 5 of #7857: *Include nested tags* above a tag's table also lists what carries `book/novel` on the page of `book`. It is off until turned on, and kept on the tag as `tag_nested_rows`.

**No new query.** The engine already has a leaf for the one tag (`TagOrRef`) and one for the tag and those nested under it (`Tag`); the switch adds the second to the first, for the table and for *Also tagged* below it. `Tag` alone would drop a query block that names the tag, which the list had.

**Shown only where it does something**: on a tag with a table that another tag is nested under. Whether one is comes from `useSpaceTags`, the read the tag pickers make, and the table waits for it so that the switch does not push it down. A name change reads it again, so the switch comes when the first nested tag is made on the open page.

**A press shows at once.** The switch says what was last asked for until that is written, and the writes go in order, so on and straight off again ends off.

**Ran.** vitest on what changed, `e2e/tag-page-table.spec.ts` on the bridge, and screenshots at desktop and phone size, light and dark, in *Spore print* and *Plain*. The engine's two leaves are pinned by `query_nested_tags.json`; no Rust behaviour changed but the list of internal keys.

**Shown red** by `TaggedTable.test.tsx`: the leaf, the cache key, the list below the table, a tag whose name only starts the same, the case of the parent's name, turning it off, the refresh, the error, the switch without a nested tag, a query block, a second press during the write, the table before its switch, and a nested tag made while the page is open; by the export's and import's tests: each side and a value that is no boolean. A second condition that kept the switch on a tag that lost its nested ones survived, did nothing, and is gone.
