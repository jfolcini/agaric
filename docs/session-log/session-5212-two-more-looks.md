# Session 5212 — Two more looks: Fly agaric and Foxfire

Issue #7791, on the model of #7594. *Look* now offers Plain, Spore print, Fly agaric and Foxfire. Spore print stays the default.

## Decisions

- A look is a block of tokens in `src/index.css` plus one drawing in `LOOKS`. The new title tokens (`--font-title`, `--title-size`, `--title-weight`, `--title-tracking`, read by the `text-title` utility) follow the note face in every other theme and look, and a picked typeface wins over them.
- Fly agaric's red stays in the sidebar, the picture and small marks, so overdue is the red of the page. Its sidebar sets the tokens again on `[data-sidebar='sidebar']`, which the phone's drawer wears too.
- A chosen vertical tab uses `accent`, not `sidebar-accent`: Settings' list stands on the page, where Fly agaric's sidebar red was wrong. This changes the other themes slightly.
- `seeded`, `spread` and `wobble` moved to `src/lib/day-picture.ts`. Each place gives the cap and the stand of mushrooms their own coordinates, because a cap hangs and a mushroom stands. Spore print's fingerprint did not move.
- The two solid pictures have no fade, so they may not lie under anything. On the phone they get a band of their own above the notes; beside the notes the canvas slides right, and a narrow pane cuts the stand at the window's edge.
- Foxfire's glow is gradients, not a canvas `filter`.
- Colours that differ from the issue's table do so for contrast: Fly agaric's and Foxfire's dark primary, Foxfire's dark done mark, the warning ink of both lights, and a few light chips.

## Traps

- A drawing pinned only at scale 1 cannot tell `* scale` from `/ scale`; the dark fingerprint is taken at the tasks' size.
- Moving the cap did not turn the "nothing stands on it" test red beside the notes or on a phone's side: the canvas is kept clear by CSS there, so the CSS is what has to be broken.

## Seen red

- `journal-day-picture`: the cap and stand moved inside the canvas (tasks, phone), the notes' `margin-right` rule and the phone's `top` changed (notes, phone on its side); the drawer with a brown sidebar.
- `settings-appearance`: Foxfire's ground changed, the `data-note-font` rule gone, `--font-title` not loaded before the first render.
- Mutation on `day-picture`, `fly-agaric-cap`, `foxfire` and `useLook`: every mutant killed, or recorded in `mutation-accepted.tsv`.

## Ran

Vitest whole, `theme-contrast` for both looks in light and dark, typecheck, oxlint, knip, the specs that name a theme, and the `ui-review` tour of both looks, light and dark, desktop and phone.
