# Session 5008 — A tag with fields shows what it is on as a table

Set out to build PR 3 of #7612, after the steady query table (session 4984) and the new order of a tag's page (session 5009).

**Two reads, two lists.** The table asks for the tagged pages and the tagged blocks with a value in one of the fields, the list below it for the other tagged blocks. Each is one `run_advanced_query` with `HasProperty`, `Or` and `Not`, so the backend did not change. The table's rows bring their values along, one `get_batch_properties` per loaded batch. A property write decides which list a block is in, so every property event reads both again.

**The rows stand still while a cell is edited.** A block leaves the table by the very write that empties its last field, and the cell would go from under the pointer with it. `TaggedTable` shows the rows it had until the cell's editor closes.

***New* reads the page it tagged by its id.** A page that existed already can be older than every loaded row, so waiting for the list to bring it would show nothing. Those pages stand last until a heading sorts; one that has gone to the Trash since is left out, where `get_block` would otherwise fail the whole read.

**Parents.** `book/novel` has its own fields first, then those of `book`; with more levels the nearest parent's come first. A nested tag whose parents alone have fields shows a table too.

**An empty *Pages* stands below the blocks.** *New* belongs under *Pages*, but with the heading and *New* first, the first block of a tag that is on blocks only started at 350 px, and the issue allows 300. The two panels are keyed, so when the first page is made React moves the blocks and not the field being typed in. A tag without fields that is on nothing keeps its line; a tag with fields shows the empty table with *New*, which says it too.

**Unread fields are not no fields.** The list of a tag's fields is written whole, so adding one to a list that could not be read would have replaced it. The read now fails as a read: the page says so and offers Retry, and nothing offers a write until it is there.

**A title takes its column.** It asks for 300 px at most, so a long one does not push the fields away, and at layout `min-width: 100%` wins over that, so it is not cut beside empty space.

**The guard for IPC error paths** (`check-ipc-error-path.mjs`) did not know `refuseInvoke`, the helper that tests a refused command, and asked for coverage that was there. It counts it now.

**Traps.**
- `keepPreviousData` also answers for a query that is disabled: with the only page tagged by *New* taken back, its row stayed.
- `overflow: hidden` on a button clips the pseudo-element that enlarges its touch area.
- Toasts are newest first in the DOM: a spec's Undo has to take the first, or it presses a covered one.
- The mock's `run_advanced_query` ignores `sort`, so what comes first is asserted on the real commands only.

**Checked.** `tag-page-table.spec.ts` on the real commands: a value moves a block up and down, an edit is there after going away and Undo takes it back, *New* makes a page or tags the one of that title, a nested tag's columns, 120 pages in batches with the sort notice, a phone. Red there with the held rows, the property events, the Undo, either filter or the emptied field taken out. Mutants left in the changed lines are log texts, parts of query keys, memo dependencies and a null space the page cannot have. Looked at: 1440 and 1024 px, a phone, light and dark, German, eight fields, a long list, a tag on nothing.
