# Session 5062 — even rows, Agenda's edge, the sidebar's easing

Second of two PRs for #7595.

## Already done on main

- A count stands 8 px from its label (#7630), where the issue asked for 6.
- KaTeX ships its `.woff2` files only (`katexWoff2Only`, #7633).

## Decisions

- A chip's block padding is 0.1em, not 0.15em: in a line that no longer grows, chips on two lines touched. Its block margin takes that back and 0.05em more, as Literata's baseline is not Inter's.
- On touch a chip is taller than a line, so it keeps its room there: with a negative margin, chips on two lines overlapped and took each other's taps (`phone-touch-targets.spec.ts`). A one-line row is 44 px tall anyway.
- Agenda's list lost its `pr-2`, which held room for a scrollbar that takes its own 10 px. The bar hangs in the page's margin, and a focused row draws its ring inside itself.
- A formula in a line still makes it about 1 px taller: the issue names code and tags only.
- Also here: a link to a heading far down a long page (`[x](#heading)`) landed screens away with motion on, as the glide passed rows that grew while it ran. It jumps, as the outline does.
- Also here, from the review of the first PR: the × of the selection bar is an `IconButton` with a tooltip, like the icons beside it.

## Reds

| Broken | Test | Red |
|---|---|---|
| before the change | `reading-room.spec.ts`, row heights | code 33.39 px and chips 33.42 px, not 32 |
| block padding back to 0.15em | same, tags on two lines | they overlap by 0.45 px |
| before the change | `strip-scrollbars.spec.ts`, Agenda | the card ends at 1142, *View* at 1160 |
| the list 8 px out, not 10 | same | 1158, not 1160 |
| no inset ring | same | `outline-offset` 2px, not -3px |
| the glide | `page-outline.spec.ts`, heading link | the heading is not on screen |

No test for the easing: read back from the running app, both sidebar parts use `--ease-out`.
