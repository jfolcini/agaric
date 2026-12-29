# Session 5451 — Pickers, menus and search fields share one set of keys

Issue #8040, nine faults, each red first and one commit each.

**What the keys do now**

- The arrows and Enter act in the search box of Pages (`isListCursorShown` tells Enter which row, or *Create*, it means).
- A resting mouse chooses no row in a picker: `SuggestionList` compares the pointer's place, since a list that opens or scrolls under it sends the same enter and move events a moved mouse does.
- `[[` ranks the shown titles itself from the third letter on. FTS answers in its own order and with a limit, so the cache's titles are ranked with its rows; titles that only hold the letters stay out of that ranking (`PageMatches.loose`), below *Create* (CI's rename spec caught `[[Meetings` offering "Meeting Notes Template" to `Enter`), and out of *New page*'s similar pages.
- `/template` is a `Command` in a popover at the caret, a sheet on a phone. It loads on first use but not through `lazy`: React holds that back for 300 ms, and what was typed meanwhile went into the block.
- `#` puts *Create* first unless a tag has a word, or initials, that start with the text.
- `moveMenuFocus` walks the rows of every menu. It sits in `PopoverContent` and `MenuSheet`, not in `MenuPopoverContent` as the issue proposed: the Format, *Turn into*, table and *Add filter* menus use the plain one. A box without `PopoverMenuItem` rows is left alone.
- `isPageCovered` stops the app's shortcuts under a dialog or a sheet. The palette still opens over a window, as #8025 made it, but not over a question or unsaved work.
- `/heading 2` works; the menu closes once no listed name goes on that way.
- Escape empties a `SearchInput`, except in a dialog or popover.

**Traps**

- A trigger or an anchor around a `PopoverMenuItem` passed its own `data-slot`, so the rows of More that open a menu were no rows to a selector on it. The item's own slot now comes last.
- React bubbles a key from a portal to the toolbar the menu was opened from: `useRovingTabindex` checks the DOM, not the React tree.
- With `allowSpaces` a second slash no longer ends the slash menu's match, so `/usr/bin` kept it open; `allow` counts a slash as it counts a space.
- `holdsUnsavedWork` (#8063) looked for `data-unsaved` anywhere, which a half-typed property value on the page carries too. It stopped the shortcuts there, and that kept the text: React hears no blur from a field that goes away with its page. With `isPageCovered` in its place, a shortcut that leaves the page first calls `leaveUnsavedField`, which saves the value. `Ctrl+E` and `Ctrl+Shift+G` have listeners of their own and need both calls too.
- A chord blocked under a dialog still prevents its default, or `Ctrl+P` prints.

**Ran:** the unit tests the branch can affect, the changed specs and those of pickers, menus, toolbars, settings, tags and the palette on the mock, and their real-backend ones on the bridge. The whole lanes are CI's.
