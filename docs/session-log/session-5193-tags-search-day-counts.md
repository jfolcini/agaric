# Session 5193 — Find or create a tag, a wide search field, translated day counts

#7603, PR 8 without its date and Query lines.

- **Tags**: one field finds and creates; the *Add tag* button is gone. Colour, rename and delete share a ⋮ (`TagList/TagRowMenu.tsx`); the colours take the menu's place in the same popover, so a phone keeps one sheet.
- **Search**: the field grows, *Typing…* and *Searching…* moved from its row to the hint's line, and the replace row opens with the cursor in it.
- **Day counts**: `getSourceLabel` takes `t`.

Decisions and traps:

- `list_all_tags_in_space` answers in creation order, so the list was never by name. The view sorts it.
- A list that is searched or sorted by use is flat, with whole names: a match without its parent would sit under a grey name that is in fact a tag.
- A new tag's name stays in the field, so the list shows what was made. The text belongs to its space: kept across a space switch, it hid every tag of the next space (`e2e/tags-lifecycle.spec.ts` caught it).
- The week lists due and scheduled tasks instead of counting them (#7680), so "3 Due" is no longer drawn. What was still English was the app's own `meeting_date`, and a date tag showed its raw `tag:<id>`. A user's property is named by its key, as everywhere.
- In the row of the search field, the *Typing…* note would have narrowed the field and moved the buttons on every keystroke.
- With an empty search `Ctrl+H` leaves the cursor in the search field, as the find bar in a page does. Once there is a text, `Ctrl+H` moves it to *Replace with*; pressed there, it closes the row, as before.

Reds, on `main`'s build:

- `e2e/search-view-layout.spec.ts`: the row ends 366 px short of its form; the hint is still 16 px high after typing.
- `e2e/search-replace.spec.ts`: the text typed after `Ctrl+H` is not in *Replace with*.
- `e2e/tag-management.spec.ts`: no field that finds, no ⋮.
- `DaySection.test.tsx`: the German week says "Meeting date" and `tag:…`.

Tag specs that pressed a row's own buttons now use `pickTagAction` and `createTagInView` (`e2e/helpers.ts`); what they assert about the tags is unchanged. The tests of the *Add tag* button's disabled state went with the button.

Mutants accepted on the changed lines:

- Class names, and the row's offset and indent (`TagList.tsx`, `TagRowMenu.tsx`): style, unchanged for the last two.
- `SearchHeader.tsx`, when the hint and the status line show and how wide the field is: `e2e/search-view-layout.spec.ts` kills them, no unit test can.
- `tagKey` in upper case: folds the names a tag can have alike.
- `?.` on refs and on `onTagClick`: every caller has them.
- `preventDefault` on the ⋮ menu's arrows keeps the page from scrolling, which happy-dom does not do.
- The field's `aria-label` equals its placeholder, which names it too.
- `hexColorInvalid`: the text of an error the picker's own tests show.

Review, all fixed: `Ctrl+H` went to *Replace with* on a search of filters alone, which has no text to replace, and closed the row it should have moved into; the row's click area covered a cut name, so hovering no longer showed it whole (`e2e/tag-management.spec.ts`, red first, which also holds the ⋮ inside a 320 px window); the docs drew the row's ⋮ as another button; test names spoke of buttons that are gone. `SearchPanel.test.tsx` counted the spinners inside the form, which *Searching…* has left; it counts them in the whole view now.

Flakes met on the way, none from this change: `e2e/search-filters.spec.ts` opened the tag picker before the backend had listed the 49 tags it had just made (3 runs in 12), and `e2e/search-nested-result.spec.ts` searched once for a block still being indexed. `e2e/search-replace.spec.ts` did the same after seeding its pages. The first and the last wait for the backend, the second searches again until the block is listed.
