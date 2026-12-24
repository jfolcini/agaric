# Session 5264 — The mutants that need a browser, before 1.1.0

#7840 and #7839 left 15 mutants alive because the test DOM lays nothing out, plays no animation and moves no focus by itself. All 15 are handled, and `PageTitleMenu` and `RescheduleDragSourceProvider` are in the weekly lane.

| Mutants | Killed by |
|---|---|
| fade between views (6, `App.tsx`) | `micro-animations.spec.ts` "a new view fades in, and so does each page after another", from the animations the browser starts |
| ring in Focus mode (2, `useFocusMode`) | `focus-mode-ring.spec.ts` |
| scroll at a pressed row (2, `useListKeyboardNavigation`) | `list-keys-views.spec.ts` "… leaves the page still when the next row is in view" |
| *Insert emoji…* (1, `SelectionToolbar`) | deleted: no effect once the bug below is fixed |
| dependency lists (2, `useSavedViews`, `useFocusMode`) | a change of language in the mounted component |
| `preventScroll` (2, `PageBar`) | deleted: nothing around `#main-content` can scroll |

**Bug fixed:** on a canvas card, *Insert emoji…* opened the picker but the keys still went into the card. The search box's `autoFocus` ran before Radix's focus trap listened, so the card's editor, which focuses a frame later, kept the focus. The box now gets it from the trap, as the first control, and the card gets it back when the picker closes. `insert-emoji.spec.ts` was red on both halves.

`TagSearchList`, on the lines #7825 wrote: 29 of 29 killed, after an `aria-label` cmdk already gives, a second check for an empty list and an invisible tick went. `RescheduleDragSourceProvider`: new tests for the scrolling at the edge, a task without text, and the empty drag instructions. The last only look dead: without them dnd-kit puts its own English text in a hidden node, which the find bar counts. What is left of it and of `PageTitleMenu` is in `mutation-accepted.tsv`, each with its reason.

Trap: a pointer move and a wait inside one `act` test nothing, since React applies the move when the `act` ends.

Ran: each mutant above by `just falsify`; the four browser tests 20 times each, 80 of 80; Stryker on the three components; the vitest files of the folders touched; typecheck; the related Playwright specs.
