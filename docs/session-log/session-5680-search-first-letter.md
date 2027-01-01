# Session 5680 — the first letter typed in the full Search stays first

#8320: arriving at the full Search with an empty field, "garden" typed became "ardeng".

## Cause and fix

`setQueryAndCaret` parks the wanted caret in `pendingCaretRef` for the `[query]` effect in
`SearchAutocomplete`. When the query does not change, that effect does not run and the caret is
applied after the next letter instead. The query could be left unchanged by the empty handoff into
an empty field, ArrowDown on an empty field with history, picking the recalled entry from the list,
and accepting a completion that equals the word.

`handleInputChange` now drops a waiting caret. It and `setQueryAndCaret` are the only writers of the
query, so this covers every caller at once; comparing values in the setter would have made it depend
on `query` and re-created it per keystroke. The caret is still not moved for a query that did not
change, as before.

1.1.2 shows the fault: its frontend, built against the mock, typed "ardeng" on both routes.

## Checks

Red before the fix, green after:

- `npx vitest run src/components/__tests__/SearchPanel.test.tsx -t 8320`: four tests, one per way of
  leaving a caret behind.
- `just e2e-bridge e2e/search-happy-paths.spec.ts e2e/search-view-mobile.spec.ts -g 'stay in order'`:
  the palette route on a desktop and the sheet route at an iPhone's size.

The independent review found no product defect; its two test-code findings (the palette command is
run through `runPaletteCommand`, two comments repeating the source's are gone) are fixed here.
