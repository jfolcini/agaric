# Session 5012 — the frontend leads of the code review

The frontend half of #7588 § Left, the leads. All were found by reading, so each was first shown failing on `main`'s code or dropped. The missing tests and the tooling follow in session 5020.

Fixed, with what the user saw:

- **Recents after an upgrade** (`recent-pages.ts`): with synchronous storage the raw-key merge ran inside `create()`, before the store existed. It removed the raw keys, and its write then threw an error zustand swallows. It is deferred by a microtask, as the pinned-entry rescue beside it is.
- **A reopened tab's title** (`tabs.ts`, `page-rename.ts`): a rename, local or from a peer, now reaches the tabs `reopenClosedTab` can bring back.
- **Typed tags** (`inline-property-commit.ts`): a `#name` was looked up and created in the space active once the text had saved. One leave of a block now reads the space once, for its properties and its tags; page mode uses the space its page was opened in.
- **Autoscroll** (`useAutoScrollOnDrag.ts`): a drag scrolled by where the last one ended, or by 0, until its first move.
- **Broken links** (`useBacklinkResolution.ts`): `clearCache` emptied the set of ids the backend did not know, and a refetch that brings the same groups runs no pass to fill it again. The set now stays until the next pass answers.
- **The table menu** (`TableHandles.tsx`): it opened again when the caret came back to its cell.
- **Image properties** (`useImageProperties.ts`): a deleted width, alignment or caption stayed on the picture.
- **Page mode's drag** (`page-drag.ts`): the drop is a block index, and a block a peer adds while the pointer holds still shifted it. A peer's delete or move cannot do that: it rebuilds the plugin views, which cancels the drag.
- **Unwrapping a one-item list** (both input rules): an item that holds a nested list is left alone.
- **Focus after a merge or an Enter that splits** (`use-block-action-orchestration.ts`): a merge from the block menu, and an Enter on a block of several paragraphs, focused their block once saved even when the user was typing in another one. When such a write fails after the user moved on, a caret split and a Backspace merge included, what they had typed in the block is now saved, over the text the editor started from, so a peer's edit since is kept. Not when they went back into the block a caret split was made in: there the text after the caret is still lost, as before, rather than what they typed since.
- **A failed batch task state** (`use-block-multi-select.ts`): the page is read again, as it already was for CANCELLED. Page mode's own second read is gone.
- **Deleting a tag** (`TagList.tsx`): when only the purge fails, the tag is in the Trash, so it leaves the list and the message says where it is. Before, it stayed, and a second try always failed.
- **The virtual list's anchor** (`VirtualizedBlockList.tsx`): placed at the virtualizer's own offset, not at index times the estimate.

Not changed:

- Already fixed on `main`: the search sheet's query, auto-load's retry of a failing page 2, stale tag rows during the debounce, link mode's debounce and `AddFilterRow` (all #7572), and Enter in an IME composition (#7568).
- The sidebar drag's `localStorage` write per move: 0.003 ms median in Chromium with 1 MB stored, so nothing to gain.

`.nsprc`: both minimatch waivers are renewed to 2027-03-31. No 10.x release is patched, and the latest `@stryker-mutator/core` (10.2.0), `mocha` (12.0.3) and `archiver` (8.0.0, through `readdir-glob` 3) still ask for 10.x.

Reds on `main`'s code, `npx vitest run <file>`:

- `recent-pages.boot-hydrate.test.ts`: the raw entry is missing. `tabs.test.ts`: `B2` for `Renamed`. `useAutoScrollOnDrag.test.ts`: 236 for 209 and 155 for 200.
- `unmount-flush.test.ts`: the other space's scope. `useBacklinkResolution.test.ts`: `active` for `deleted`. `TableHandles.test.tsx`: the menu is shown. `StaticBlock.test.tsx`: `25%` for `100%`.
- `checkbox-input-rule.test.ts`, `list-style-input-rule.test.ts`: the rule fires. `use-block-multi-select.test.ts`: `TODO` for the stored states. `CollapsibleGroupList.virtualization.test.tsx`: 540 px for 900 px. `TagList.test.tsx`: the tag is still listed.
- `use-block-action-orchestration.test.ts` and `…enter-split-race.test.ts`: `setFocused` or `mount` is called.

Reds in a browser: `e2e/enter-merge-latency.spec.ts` "leaves the caret in the block the user went to meanwhile" (a key landed in the merged block: `onetwoz`) and the three "… keeps what they and a peer had typed" (`two` with the save removed, `two unsaved` for `PEER two unsaved` without its base) and "an Enter that fails once the user went back to its block…" (`two unsaved` for `twoXYZ`), and on the real backend `e2e/page-mode-gutter.spec.ts` "a block a peer adds while the pointer holds still…" (`one` landed after `two`).

Mutants on the changed lines: all killed but the `?.` in two lookups that always find their entry (`tabs.ts`, `VirtualizedBlockList.tsx`; equivalent) and the strings and object of one `logger.error` in `TagList.tsx`. `page-drag.ts` has no vitest; its spec went red with the line removed.

Ran: every vitest file, typecheck, lint, and the gutter, merge-latency, table, image-resize and tag-list specs. The e2e pick is the whole of each lane, so CI runs it.
