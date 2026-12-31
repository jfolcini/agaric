# Session 5613 — review notes of the palette and search

The open lines on #7338 from the reviews of #8129, #8174 and #8194, and three of 8235053358, in one PR. Each was read on `main` first.

## Wrong premise, left as it was

- **`[actionMenu, isOpen]` for the effect that closes a row's menu (#8129).** An answer can take the menu's row away while both stay the same. With a dependency list, "has its menu closed when an answer takes the row away" is red. The part about closing the palette moved into a subscription to the palette's store, so the effect now waits for that one thing alone.
- **`handleRemoveFilter` from `shownAst` (#8194).** `shownAst` lacks the word still being typed, so the new query loses it: two tests in `SearchPanel.autocomplete.test.tsx` go red with `expected '' to be 'state:'`.
- **The `try/catch` in `useTypedDayPage` (#8194).** The query client has no `onError`, so without it nothing logs the failure.
- **`Ctrl+J` and its like on a layout that is not Latin (#8041).** #8166 fixed the keys. What was left: the palette did not know such a key as a choice, so an answer that landed after it took the choice back.

## Choices

- **A shortcut that leaves the page** (`leavePage`) keeps the caret, then closes the palette. In the app only `Ctrl+W` lost it, which the end-to-end test holds; the others share the call.
- **The row menu closes with any change of the palette's store.** While it is open it holds the focus, so nothing can be typed; what changes the store then is a key that shows the search or the commands, or the palette closing.
- **The sections of Settings stand in the Settings group**, below what acts on the page, also before anything is typed. Moved only once something is typed, a row would change its group with the first letter.
- **The sheet closes when a tap goes into a text.** #8194 left it open there on purpose, so this reverses that part: a tap elsewhere and a scroll still leave it. The other way was to move the sheet, the formatting toolbar and the scroll target around each other above the keyboard, which is a new mechanism for a strip that comes back with its words. The end-to-end test's assertion that the sheet stays open changed for this. The sheet closes the find store in the same step: a render later, the page's own find bar mounted for a moment and took the focus from the block, which the end-to-end test showed.
- **`Look in the Trash` is not offered for an `OR` or a `NOT`.** The Trash looks for every word, so any words handed over would be another question. A bare `AND` is dropped, since that is what the Trash does anyway.
- **A quote that is never closed** is dropped before the operator words are quoted: the search reads the words after it as plain words, and it would pair up with the quotes put there.
- **The pages found without their marks** are no longer cut, and are only those the matcher misses. All pages that hold the text would have a big space ranked on each key.
- **A title is cut at its front only when it is longer than its row.** The limits of a block's snippet hid the start of names that fit. The row's room is counted in letters, as a snippet's is.
- **The tag of the very name stays first after the answer too**, or a lit two-letter tag such as `hr` would give way to a longer one at the moment of `Enter`.

## Find in page under load

`e2e/page-title-scrolls.spec.ts`, "Find in page…", on `main`'s code: `--repeat-each=60 --workers=8` on four cores, 60 of 60 passed. Before #8135 it failed 2 of 30. Nothing to fix.

## Reds

Shown on `main`'s production code with the new tests, by assertion:

- held Enter: `expected 'PAGE_S' to be 'CUR'`; the menu after `Ctrl+O` and `Ctrl+T`: `expected <div …> to be null`;
- `HR` behind eight `Client N/HR`: `expected [ 'C0', 'C1' ] to deeply equal [ 'HR', 'C0' ]`; `Node.js` behind nine others: no such row;
- the caret, for five shortcuts: `expected { focusedBlockId: null, … } to match object { focusedBlockId: 'B1', … }`;
- the tag of the very name: `expected [ 'palette-tag-T1' ] to deeply equal [ 'palette-tag-T2' ]`; the most used tags after a cleared text: `expected [] to deeply equal [ 'garden' ]`;
- `Ctrl+О` on a Russian layout: the first row lit, not the chosen one;
- `>properties`: `expected 'Settings › Properties' to be 'Properties…'`; the marks: `expected [] to deeply equal [ 'Node.js' ]`;
- the operator words beside a quote: `expected '"salt and pepper" not' to be '"salt and pepper" "not"'`;
- the search a result is opened from: `expected [ 'alpha' ] to deeply equal [ 'alpha beta' ]`; the folded page: `aria-selected` stays false;
- the count at the limit, the date of a journal page, the replaced message under a filter, `Look in the Trash` for `roses or tulips`, and `call (Re: budget) NOT (draft)` in a query block: each at its new assertion.
