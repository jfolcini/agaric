# Session 5542 — the palette's marks, recent pages first, and the page's actions as commands

The other twelve command palette entries of #8053: N2-32, N2-26, N2-29, N2-25, N2-28, N2-27, N2-33, N2-34, N2-06, and W2-10 with N4-16. N2-30 was gone already with #8075. N2-31 is left out: a stronger lit row changes the fill of every menu and list of the app, and high contrast has an outline there already.

**The page's actions** (`>rename`, `>print`, `>move`) go to the page on screen as one window event that `PageHeader` answers with what its menu runs, so there is one implementation of each. The palette has to be gone first: an open one takes the focus back from the title and the dialogs, so the command closes it with `flushSync` before it asks.

A space's name still switches to it first: with a page open, *Move to space* matches the same word and asks nothing.

**Recent pages** lift a page within its band (exact, starts with, contains) and never over one, so an exact title stays first. A page of the recents that is on screen gets no lift, since Enter would open what is there.

**Marks and accents** a title has need not be typed (`whats next`, `nodejs`), for texts of three letters or more: "c" is not "c++". Not for digits alone either, or `5.12` would be in every day of December 2025 (`2025-12-01`) and push the blocks that have it off the list. Letters swapped or left out stay unfound, because a match on them would put pages that were not meant above *Create page*.

`25.12.` is a day in the palette and the `[[` picker. Queries read it as a number, as before.

Shown red with `just falsify`, one per test. The recent page:

```
just falsify src/components/palette/ranking.ts "(recentIds.has(id) ? 0.35 : 0)" "0" -- npx vitest run src/components/palette/__tests__/ranking.test.ts -t "puts.a.recent.page"
AssertionError: expected [ 'Road', 'Roads', …(2) ] to deeply equal [ Array(4) ]
```

Ran: the vitest files of the palette, search rows, page header and typed days, and on the mock and the bridge `e2e/palette-*.spec.ts`, `e2e/search-sheet-mobile.spec.ts` and `e2e/closing-gives-the-caret-back.spec.ts`.
