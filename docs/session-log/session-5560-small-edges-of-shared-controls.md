# Session 5560 — small edges of the shared controls (#8058)

The second pull request of #8058: the shared controls, the head of Search, and what happens while the theme changes.

## Built

- **Fills**: a ghost and an outlined button are darker while pressed than under the pointer (S1-09), a dialog's × has both fills (S6-19), an outlined button sets its own text colour (S1-19), the calendar's arrows are not half faded (J1-18).
- **Checkbox on touch** (S1-13): the 44 px box around it is as high as before, so stacked boxes keep their distance and no row changes, but no wider than the box; `touch-hit-area` on the box takes the finger. The old wrapper took none: it was a `div`, so only the 20 px box could be pressed.
- **Search** (N3-27): *Add filter* ends the hint's line, *Clear all* ends the chips' line, and the field gives way in a narrow window before the ? wraps. The first result stands about 50 px higher, with a filter on 16 px.
- **Theme** (S3-02, V7-16): `data-theme-changing` switches the transitions off for two frames. *Toggle theme* (S3-06, S3-17) goes between the last light and the last dark theme that was picked.
- **Diagrams** (S3-08, S3-19) keep their drawing until the next is ready, and follow a change of contrast.
- **Edges** (C3-16, S1-11, S1-16): the count in Search, a full stop after a highlight, the icon of a property chip, the day numbers of Month, a keycap over a tooltip's arrow, the Create row. Left as they are: the callout tint that hangs past the column (`docs/UX.md`, "One left edge"), the house of *Today*, and a fade at the end of a column of tasks, which would dim its last row.
- **R2-08**: the tab row of Tasks scrolls only when it is wider than its box, so WebKit draws no bar under it.

## Decided

- System still means Light and Dark: a night theme for System would be a new setting.
- S1-10 (one hover for every row) changes many call sites and comes last.

## Traps

- `mermaid.render` takes an element with the id it is given off the page before it draws. With one id per component the old drawing went all the same; each render has its own now.
- A yes or no cell in a table is its own target through `::before`, and so is `touch-hit-area`: on that checkbox the cell's wins, by `static` and `before:transform-none`.
- A highlight's `-mx-0.5` put its tint over the last letter before it, because inline boxes paint in order. Only the margin after it is negative: what follows paints over the tint.

## Verified

- Every new browser test was red on the first pull request's build, each at the assertion it was written for (`npx playwright test small-edges settings-appearance graph-happy-paths …` with `PW_REUSE=1` on that build), the Month one on the bridge.
- `npm run test` over the whole frontend, and the neighbouring specs of Search, menus, diagrams, highlights and touch targets.
