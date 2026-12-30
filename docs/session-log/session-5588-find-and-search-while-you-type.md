# Session 5588 — find where there is text, and a search that does not judge half a word

The search and find entries of #8053, built in two halves. The first is N3-16, N3-22 with W4-28, N3-23 with E5-32, N3-17, N3-18, N3-19, N3-13, N6-10, C3-09 with N3-29, N3-14 and N3-10. The second is N3-25, N3-26, N3-28, N3-30, V1-29, V1-30 and V6-23. N3-24 was gone already with #8085. N3-12, the same filter in four views, is large and stays open.

**A word with a colon** the search does not know is text now, unless it is a slip of a filter's name: one letter off, or two for a name of five letters or more. So `Re: budget` and `localhost:3000` are searched for, and `stat:todo` is still named as wrong. A query block keeps refusing every unknown word, since its text is written as a query and a typo there would change its result silently. The two share the parser, so the block's compiler asks for those words by itself (`unknownKeyWords`).

**A filter still being typed** is left out of the chips and of the search while its suggestions show. It is derived from the caret the suggestion list reports, not from a timer: when the list closes, by a pick, Escape, Enter or a blur, the word counts again. A word that is a whole value counts at once, or `state:TODO` typed by hand would wait for nothing. In a group the word stays, because `(tag:#a OR )` does not read. A caret that walks through a filter typed before leaves it applied: only a caret at the end of its word is typing it.

**What the review found.** A click on a result was lost while a filter was half typed: the press took the focus, the filter was judged, and its chip moved the row before the release. A press on a control in the view keeps the focus in the field now. The × of a chip could take another filter, since it was counted by index; it goes by the place in the text. In the Journal the lists under the notes were still searched.

**Find on a phone** keeps the shared sheet, without the grey and not modal, so the page behind scrolls and takes taps. Switching to *All pages* makes the sheet modal, which remounts its content; the end of the old one must then not hand the focus to the page. A pull on the grip closes the sheet through the same event a tap outside does, so only that one is let through.

**`Ctrl+F` in a view without text** goes to the view's search box. That is #8053's V4-17 for the Graph too, in its small form.

Emulated touch in Chromium shows no on-screen keyboard, so the browser cannot show it going; the test asserts that the field loses the focus.

**Words to find.** Opening a block hands the search's words to find. Find looks for one literal text, so words that stand apart in the block cannot be handed over whole: then it is the first word the search marked. The same words are marked for two seconds where the block opens, with find's own highlight, which paints over the text and does not touch it. The marks are set again ten times a second, because the block's editor replaces the text while it opens.

**A page found by its name** is a card with its row and no header. The entry proposed the other way round, the word marked in the header and no row. The row is what the arrow keys light and `Enter` takes, so without it such a page could not be reached from the keyboard. Where blocks of the page match as well, the header is needed for them and the row stays under it.

**The signs of a block** (`##`, `>`, `-`, `1.`) are cut from the snippet as shown, not from the index: a search for the sign itself still finds and shows it, because the mark then stands inside it and the pattern does not match.

**The Trash's field** opens with the words the link wrote for it, for that one visit. Kept longer, they would hide what was deleted since from someone a message sent there. It asks for every word in any order, like the search that sends you there, or the link could lead to an empty list.

Shown red with `just falsify`, one per test. The half word:

```
just falsify src/components/SearchPanel.tsx "withoutWordAt(debouncedQuery, autocomplete.at)" "debouncedQuery" -- npx vitest run src/components/__tests__/SearchPanel.autocomplete.test.tsx -t "neither.judges"
AssertionError: expected "vi.fn()" to be called 1 times, but got 2 times
```

The words handed to find:

```
just falsify src/components/SearchPanel/useSearchResults.ts "matchesSearchFolded(block.content ?? '', typed) ? typed : marked?.text" "typed" -- npx vitest run src/components/__tests__/SearchPanel.test.tsx -t "hands.the.words"
RED
```

Ran: the vitest files of what changed, and on the mock and the bridge the specs of search, find, replace, the graph, Pages, the Trash and the search sheet.
