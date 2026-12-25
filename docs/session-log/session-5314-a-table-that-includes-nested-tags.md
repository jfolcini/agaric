# Session 5314 — A table that includes nested tags

Step 5 of #7857: *Include nested tags* above a tag's table also lists what carries `book/novel` on the page of `book`. It is off until turned on, and kept on the tag as `tag_nested_rows`.

**No new query.** The engine already has a leaf for the one tag (`TagOrRef`) and one for the tag and those nested under it (`Tag`); the switch picks between them, for the table and for *Also tagged* below it.

**Shown only where it does something**: on a tag with a table that another tag is nested under. The list of tags is the read the parents' fields already make.

**Ran.** vitest on what changed, `e2e/tag-page-table.spec.ts` on the bridge, and screenshots at desktop and phone size, light and dark, in *Spore print* and *Plain*. The engine's two leaves are pinned by `query_nested_tags.json`; no Rust behaviour changed but the list of internal keys.

**Shown red** by `TaggedTable.test.tsx`: the leaf, the cache key, the list below the table, a tag whose name only starts the same, the case of the parent's name, turning it off, the refresh, the error, and the switch without a nested tag; by the export's and import's tests: each side and a value that is no boolean. A second condition that kept the switch on a tag that lost its nested ones survived, did nothing, and is gone.
