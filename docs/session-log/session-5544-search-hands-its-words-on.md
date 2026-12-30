# Session 5544 — search hands its words on, and says once what it found

The last ten search and find entries of #8053: N3-25, N3-26, N3-28, N3-30, V1-29, V1-30 and V6-23. N3-24 was gone already with #8085, and V4-17 is done in its small form with N3-16. N3-12, the same filter in four views, is large and stays open.

**Words to find.** Opening a block hands the search's words to find. Find looks for one literal text, so words that stand apart in the block cannot be handed over whole: then it is the first word the search marked. The same words are marked for two seconds where the block opens, with find's own highlight, which paints over the text and does not touch it. The marks are set again ten times a second, because the block's editor replaces the text while it opens.

**A page found by its name** is a card with its row and no header. The entry proposed the other way round, the word marked in the header and no row. The row is what the arrow keys light and `Enter` takes, so without it such a page could not be reached from the keyboard. Where blocks of the page match as well, the header is needed for them and the row stays under it.

**The signs of a block** (`##`, `>`, `-`, `1.`) are cut from the snippet as shown, not from the index: a search for the sign itself still finds and shows it, because the mark then stands inside it and the pattern does not match.

**The Trash's field** opens with the words the link wrote for it, for that one visit. Kept longer, they would hide what was deleted since from someone a message sent there. It asks for every word in any order, like the search that sends you there, or the link could lead to an empty list.

Shown red with `just falsify`, one per test. The words handed to find:

```
just falsify src/components/SearchPanel/useSearchResults.ts "matchesSearchFolded(block.content ?? '', typed) ? typed : marked?.text" "typed" -- npx vitest run src/components/__tests__/SearchPanel.test.tsx -t "hands.the.words"
RED
```

Ran: the vitest files of search, the palette, Pages, the Trash and the catalogs, and on the mock and the bridge the specs of search, replace, Pages and the Trash.
