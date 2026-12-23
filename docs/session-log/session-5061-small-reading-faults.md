# Session 5061 — even rows, Agenda's edge, the sidebar's easing

Second of two PRs for #7595.

## Already done on main

- A count stands 8 px from its label (#7630), where the issue asked for 6.
- KaTeX ships its `.woff2` files only (`katexWoff2Only`, #7633).

## Decisions

- A chip's block margin takes back its padding, and 0.05em more (0.1em on touch), as Literata's baseline is not Inter's. The chip looks as before.
- The scrollbar's room beside Agenda's card hangs in the page's margin.
- A formula in a line still makes it about 1 px taller: the issue names code and tags only.
- Also here: a link to a heading far down a long page (`[x](#heading)`) landed screens away with motion on, as the glide passed rows that grew while it ran. It jumps, as the outline does.
- Also here, from the review of the first PR: the × of the selection bar is an `IconButton` with a tooltip, like the icons beside it.

## Reds

| Broken | Test | Red |
|---|---|---|
| before the change | `reading-room.spec.ts`, row heights | code 33.39 px and chips 33.42 px, not 32 |
| `margin-block: -0.15em` | same, Literata | 32.39 px, not 32 |
| touch chips with `-0.2em` | same, Literata on touch | 33.33 px, not 32 |
| before the change | same, Agenda | the card ends at 1152, *View* at 1160 |
| the glide | `page-outline.spec.ts`, heading link | the heading is not on screen |

No test for the easing: read back from the running app, both sidebar parts use `--ease-out`.
