# Session 5009 — A tag's page shows what the tag is on first

Built PR 2 of *Tables and tag pages: four fixes* (#7612). A tag's page now has, from the top, its notes, the pages and blocks that carry it, *Search everything under #tag*, and the closed section **Fields and bulk edit** with the two field sections in it, unchanged.

**Notes are one line until there are some.** A tag without notes has the button *Add notes about this tag* and no heading; with notes the heading *Notes* is there as before.

**A tag on nothing has one line**: *Nothing has this tag yet. Write #book in a note to use it.* The tag is written as the editor reads it back, so a name with a space shows as `#[[deep work]]`.

**A list without rows is left out.** The issue asks for the first row within 300 px and for one line in place of two empty boxes. A tag that is only on blocks still had the empty *Pages* box above them, and its first row stood at 430 px. So each list shows only when it has rows, is loading or has failed, and the texts *No pages have this tag* and *No blocks have this tag* are gone.

**The open state is new, not reused.** The issue says the state is remembered per device as the journal's sections do. Those remember nothing (`useState`); the sidebar's *Bookmarks* does, so the section follows that one with a preference of its own, `tagFieldsCollapsed`. It is one for all tags: closed at first, then as it was left.

Red first: `tag-page-notes`, `tag-page-tagged-items` and `tag-suggested-properties` on the bridge with `src` as before gave 13 failures. The first row stood at 522 px for a tag on a page and at 734 px for a tag on blocks. The tests that open the section or press the new button stop at that missing control.

The busy button uses `loading` (#7602), which came to `main` meanwhile.

Falsified with `just falsify` over the four unit test files of the page: an empty panel shown; the one line shown when only one list is empty; a failed list and a loading list counted as empty; the tag written as `#name` whatever the name; the section open at first; its state not remembered; its content shown while closed; the *Notes* heading dropped. Each went red on the predicted assertion.

Edited assertions: the notes' empty state and its button's name; *shows its own empty state in each panel* is now *leaves out the panel that has no rows*; the axe test on the empty state moved to the one line; the order test in `PageEditor.test.tsx` has the fields last; the tests of the field sections open the section first; the e2e test of the headings' look also asserts the order.

The e2e test of the first row polls: read once, it could catch the empty list above it still loading (398 px with that answer held back).

Looked at in light and dark, at 1440 and 1024 px and on a phone, in English and German: a tag on nothing, a tag on pages and blocks, the section open, and with notes.
