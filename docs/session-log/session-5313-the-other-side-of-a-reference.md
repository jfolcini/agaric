# Session 5313 — The other side of a reference

Step 4 of #7857: the page of a `#person` shows a *#book · Author* section with the blocks whose `author` is that page, one section per property, read from the values.

**Two reads.** `list_referencing_keys` answers the keys under which a live block of the space holds the page, with the tags that list each. The rows of a section come from the query engine, by the same `HasProperty` leaf a query block writes, so the section and the query agree. The rows hook of the tag's table was already that read; it is now `useQueryRows`, shared.

**Any page, not only a tagged one.** A key without a tag heads its section by its own name. Asking for the tag first would hide a book whose author is not yet a `#person`.

**A date page too.** It opens in the journal, never in the page editor, so the day has the section under its notes.

**The keys come before the tags.** The first query looked up the tags once per row that holds the page and took seconds on a scratch database of 100K blocks with 500 tags; it now finds the distinct keys first and takes well under a tenth of one. The scratch script is not a committed bench.

**Deleted.** A filter for the app's own keys: a reference under an undeclared key is stored as text, so no internal key can hold a page.

**Ran.** The `7857` Rust tests, the conformance fixtures on both sides (`tag_referencing_keys.json` is new), vitest on what changed, `e2e/tag-references.spec.ts` on the bridge, and screenshots at desktop and phone size, light and dark, in *Spore print* and *Plain*.

**Shown red**, in Rust by `a_page_knows_the_keys_that_hold_it_7857`: lists ignored, a text list that holds the id, blocks in the Trash, on a template, a saved view and in another space, and the tags' order, space and Trash. All but the lists and the tags' space passed at first: the test had set its values under undeclared keys, which hold no reference. In the frontend by `ReferencingSections.test.tsx`: the refresh after a sync and after a property write (which had no case), the retry, the count, a failed section, the press and the key on a row, each section's own key, folding, and the keys read again when the page is opened again; by `DaySection.test.tsx` the day's section, and by `PageEditor.test.tsx` its place above the links.
