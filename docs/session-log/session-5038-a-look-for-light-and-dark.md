# Session 5038 — a look for Light and Dark

First of four PRs for #7594. *Look* in Settings › Appearance › *Make it yours* offers Plain and Spore print: cream or dark brown, notes in Literata. Plain stays the default until the fourth PR.

## Decisions

- `agaric:look` stores `default` until a look is picked. A mounted preference writes its value back, so a look's name there would record a pick nobody made, and the last PR has to tell the two apart.
- `<html data-look>` is always `plain` or `spore`. `useTheme` resolves it, so Solarized, Dracula and One Dark Pro are Plain without a rule for each, and so are more contrast, forced colours and paper: their own token sets are written against Plain's.
- The look's rules stand after the themes and before *Note typeface*, in `:where()`: a picked typeface wins by order, and a custom stylesheet's `:root` by coming last.
- *Note typeface* stores `inter` now. `default` is the look's own face.
- The theme, the look and the typeface are on `<html>` before React renders, and boot waits for the typeface's file with the locale's, or the first notes swap faces.
- The look's tile draws 72 lines, not the day's print, which is noise at that size.

## Values that differ from the issue's table

`theme-contrast.test.ts` runs every pair it knows over the look, light and dark, and asked for these:

- `--date-due-foreground` hue 60, not 58: 30° from the overdue red.
- `--alert-warning-foreground`, `--op-tag-foreground` and `--op-create-foreground` a little darker: under 4.5:1 on cream or on code's ground.
- `--star`, `--task-custom` and `--sync-idle` darker: under 3:1 on cream.
- The chips for create, edit, move, tag, scheduled and property sit on `--muted`: Light's pale fills are as light as the cream page and vanished on it.
- `--alert-note-border` is brown; the note callout is beige and kept Plain's violet edge.

The "P3 against the focus ring" comparison measured a chip's most colourful token, which on cream is the ring's own tone. It measures the chip's fill.

- `--elevation-resting` is `0 0 #0000`, not `none`: in a list of shadows `none` voids them all, so the block being edited lost its outline.

## Reds

`just falsify`, one change at a time, each red on its own assertion:

| Broken | Test | Red |
|---|---|---|
| `--star` left to Light | `theme-contrast` | 2.94 where 3 is asked |
| the due hue at 55 | same | 26° from overdue |
| the create, tag, scheduled and property fills left to Light | same | 1.00 to 1.08 against the page |
| the dark link left to Dark | same | the link is not the look's blue |
| the look kept on Dracula | `useTheme` | `spore`, expected `plain` |
| more contrast, then forced colours, dropped from the Plain rule | same | the media query asked is another |
| its listener dropped | same | `spore`, expected `plain` |
| `--elevation-resting: none`, as the issue has it | `settings-appearance.spec.ts` | the edited block's `box-shadow` is `none` |
| the cards left on under more contrast; the reason dropped | `AppearanceTab` | enabled; the other help text |
| paper printed in the look; the look not put back after | same | `data-look` around `beforeprint` |
| the look dropped from the Android push | same | no second push |
| the look dropped from the diagram's effect | `MermaidDiagram` | one render, expected two |
| the theme, the typeface or its file dropped from boot | `main-boot-error` | absent at the first render |
| the cards left on in Dracula; the reason dropped | `AppearanceTab` | enabled; no "Looks work with…" |
| the typeface cards fixed on Inter; Inter stored as `default` | same | Literata not checked; `default` stored |
| `:where()` dropped, light, dark and the shared block | `custom-css.spec.ts` | the look's cream, brown or Literata over the sheet's |
| `:not(.dark)` dropped | `settings-appearance.spec.ts` | the dark bookmark is the light look's |
| the `inter` rule dropped | same | Literata after picking Inter |
| `data-look` dropped from the theme cards | same | Light's card is white |
| the theme or the typeface's file dropped from boot | same | white, or not loaded, at the first content |
| the light block raised above the accent's rule | same | the look's `--primary` with Rose picked |
| the title's padding dropped | same | the "y" cut by 4 px |

## Traps

- The bundler hands the browser `lab()` for a token written in `oklch()`, so a computed colour never equals its source. Compare painted pixels.
- Literata's descender is deeper than Inter's: the day's title clipped its "y". The padding, taken back by a margin, is on every large title, as the journal's modes share one height.

## Checks

The unit suite's related files (nearly all of it), the appearance, settings, contrast, print and journal-day specs, and the screenshot tour run whole with the look on, light and dark, phone and desktop.

## Review

An independent session re-ran the reds and the gates. Its findings: the lost outline and the cards that took a pick under more contrast without showing it, both fixed here with a red; two rows of the table above named the wrong assertion, corrected; the help text names the journal's picture, which is the next PR's, kept as the issue words it.

CI's `mobile-overflow.spec.ts` then found the look card's print cut off by its tile at 768 and 820 px (red in the run of the first push). The print is now a quarter in the tile's corner, clear of the sample text at every width.

Main then brought the accent (#7682). Its rules stay after the look's blocks, so a picked accent wins; all seven colours pass the accent's contrast pairs on Spore print, light and dark.
