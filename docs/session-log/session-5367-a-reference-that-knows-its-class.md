# Session 5367 — A reference that knows its class

Step 3 of #7857: a page-reference key takes the pages of a tag (`author` takes `#person`). The picker lists those pages first, *Create* tags the new page, and any other page can still be chosen.

**Stored on the tag, not on the definition.** The issue allowed either. A new member of a definition changes the payload of its ops and its Loro entry; the tag already carries two values about keys. `tag_referenced_by` is the third, so the rename of a key, the export and the import treat it as they treat `tag_properties`.

**One picker.** The property rows' editor and the chip's editor each had their own page list. `RefPageList` is now the one, which is why the chip's editor lost its private copy and its `block.noPagesFound` line.

**More than one tag may list a key**, as two devices or an import can leave it. The setting on the tag's page shows the first and writes one; the picker heads the list with all of them and tags a new page with the first.

**Ran.** The `7857` Rust tests, the conformance fixtures on both sides (`tag_references.json` is new), vitest on what changed, `e2e/tag-references.spec.ts` on the bridge, and screenshots of the setting, the picker and *Create*, at desktop and phone size, light and dark, in *Spore print* and *Plain*.

**Shown red**, in Rust by the tests of `tag_references_cmd_tests.rs`: a tag or a page in the Trash, another space's tag, a nested tag ignored, `personal` read as nested under `person`, the case of a parent's name, blocks, templates and saved views among the pages, a tag written in a title ignored, the order of the tags, and a rename that leaves the list. In the frontend, by `RefPageList`, `TagPropertiesSection`, the export's and the import's tests: the split of the list, the tag of a created page, an existing page tagged by mistake, a name in use, each error, the tag before losing the key, its other keys kept, and what Undo takes back. Saved views, the order, the existing page, the other keys and the mock's trashed tag had no case until their mutation survived.

**After the review.** A page a list already holds was offered as a new one, and *Create* added it twice. The end of *Create*'s label, the tag, was cut off. The chip's popup chose its side before the tags were read and could run off the window. A page tagged in its title showed the tag's id, and a refused name's message stayed under the next name. The query read every tagging of the vault; it now starts from the tags, which the reviewer measured at 32 ms against 140 ms on 170K taggings (a scratch script, not a committed bench). Each but the last is shown red, as are a second press on *Create*, two tags on one key, and the mock's rename.
