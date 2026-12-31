# Session 5641 — the view tabs answer the mouse and the keyboard as the sidebar's rows do

Maintainer's ask, no issue: the `underline` tabs painted nothing under the mouse, and drew
their keyboard ring as a square tight against the word. Release 1.2.0.

Both now sit on a `::before` layer in `src/components/ui/tabs.tsx`, out of flow, so no label,
bar, gap or row height moves. What decided its geometry:

- `inset-y-1.5` with the usual 2 px ring offset keeps the ring inside the tab's box from top to
  bottom in every row: clear of the selected bar below and of the Due panel's scroller there. It gives a 34 px fill in
  the journal's header, and a low one in the short rows.
- `pointer-events-none`: a pseudo-element hit-tests as its tab, and the layer is wider than it.
- The pressed fill is `active:` with no `not-aria-selected`: Radix selects on `mousedown`, so a
  tab held with the mouse is already selected.
- A day held over a Due panel tab hides the layer there: it crossed the edges of the drop box.
- A dialog's ground in the dark default themes is close to `--accent`, so half of it shows
  fainter there than on the page. The fill's strength was the maintainer's choice.

Reds, each seen on the assertion named:

- `npx playwright test e2e/journal-mode-tabs.spec.ts e2e/journal-day-beside.spec.ts` on the old
  `tabs.tsx`: no fill under the mouse, no ring on the layer (the touch spec passes there).
- `bash scripts/e2e-bridge.sh e2e/drag-task-dates.spec.ts -g "goes to the tabs that are a day"`
  before `data-drop-over:before:hidden`: the layer painted `accent/50` under a dragged task.
- `just falsify` on `tabs.tsx`: without `bare-touch:…outline-none` or `in-data-pointer:…` the two
  no-ring specs see `solid`; `inset-y-1.25` puts the ring on the bar; `-inset-x-3` puts it past
  the Due panel's scroller.
- `npx playwright test e2e/forced-colors.spec.ts -g "one ring"` before
  `forced-colors:aria-selected:before:outline-none`: the chosen tab with the keyboard on it drew
  the contrast theme's box and the rounded ring across it. The reviewer found it; the pictures
  showed it and were read as fine.
- `just falsify` on `themes.css` with a near-black `--accent`: the hovered-tab contrast pair fails.

Looked at (throwaway spec, not committed): the six places light, dark and at a 24 px root font,
and the header under forced colours, more contrast, a held press and a touch tablet.
