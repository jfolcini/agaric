# Session 5288 — A default a tag gives its blocks

Step 1 of #7857 (tags as classes): a tag gives a default under each key it lists, written when a block gets the tag.

**Where it is stored.** `tag_defaults`, an internal key on the tag block beside `tag_properties`, as the JSON object of a text per key. A list of pairs would have needed a second encoding of the same thing, and a key per default would have leaked into every property listing. Two devices that change one tag's defaults while apart keep one whole object, the last written.

**Where it is written.** One function at the commit, `commit_with_tag_defaults`, not a hook in `add_tag_in_tx` and another in the content writers: a tag comes by an op or by a text, both are known only at the end of the transaction, and import, undo and duplicate share those inner functions and must not write defaults. A command opts in by which commit it calls. `create_block` and `add_tag` ops name what they tagged; a text edit does not name the text before, so the writers note it on the `CommandTx`.

**Traps.** `block_tag_refs` is a cache behind the write, so gained tags are read from the texts. The bridge spec showed what the mock could not: the open page kept no chip for the new value, since the command's answer does not name it. The change feed's event now does (`defaults_given`). Two defaults saved at once lost one, as each write replaces the object: they queue in `useTagDefaultWrite`. An import that merges into a page shares the source buffer's write, so it got its own entry (`apply_imported_source_inner`).

**Ran.** The `7857` and change-feed Rust tests, the conformance fixtures on both sides (`tag_defaults.json` is new), vitest on what changed, `e2e/tag-defaults.spec.ts` on the bridge, and screenshots of *Fields and bulk edit* at desktop and phone size, light and dark, in *Spore print* and *Plain*.
