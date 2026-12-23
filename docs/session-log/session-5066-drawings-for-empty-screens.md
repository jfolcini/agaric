# Session 5066 — drawings for empty screens

Third of four PRs for #7594. In the Spore print look an empty Trash shows a basket, an empty Agenda a mushroom under the moon, and empty Pages a young one with its roots.

## Decisions

- The issue's generator ran once; its three SVGs are in `src/assets/spore/`, inlined so they take `currentColor`, `--muted` and `--background` from the page. Only the ids and the size attributes were changed.
- `EmptyState` takes the name of the screen, `picture`, and asks the look for a drawing. A call site keeps its icon, which Plain shows, and says nothing about looks.
- A "no match" state and an error pass no `picture`, so they keep their icons in every look.
- The look cards take their names from `LOOKS`, a note of the first PR's review.

## Reds

`just falsify`, one change at a time:

| Broken | Test | Red |
|---|---|---|
| the look asked is always Plain; the drawing beside the icon | `EmptyState` | the icon is there |
| two screens with one drawing | same | 2 drawings for 3 |
| the look asked is always Spore print | same | no circle in Plain |
| `picture` dropped from Trash, Pages, then Agenda | `empty-screens.spec.ts` | no drawing there |
| the ink of the drawing fixed | same | it is not the theme's |

## Review

An independent session re-ran every red and the gates, ran the generator again for the same drawings, and looked at the three screens in both looks, light and dark, desktop and phone. No findings.
