# Session 5013 — theme cards and note typefaces

First of three PRs for #7593. *Theme* in Settings › Appearance is a grid of seven cards in each theme's own colours, and *Note typeface* offers Inter, Literata, Hyperlegible and System.

## Decisions

- `default` is stored until a typeface is picked, and picking the Inter card stores `default` again: a mounted preference writes its value back, so a face's name there would record a pick nobody made. #7594 (Spore print) changes what `default` looks like and adds `inter` then.
- `--font-note` is set by `.ProseMirror` and `.block-static` in `@layer base`, by `text-block-sm`, and by `font-note` on titles and lists. In the base layer, so `font-mono` or `font-sans` on the same element wins.
- Tag and block-reference chips, the row under a block, embed frames and query results go back to `--font-sans` in the same layer. In page mode they are drawn inside the note's own `.ProseMirror`, so they inherit its face there and not in block mode.
- The journal's day, week and month titles share one row (`JournalHeader`), so all three take the typeface; the Agenda's title is the app's own word and does not.
- `THEME_CLASSES` in `useTheme.ts` is one table for `<html>` and the cards.
- `theme-light` is also on the more-contrast block, or a Light card in a dark app would mix two palettes there.

## Reds

- `npx vitest run src/hooks/__tests__/useNoteFont.test.ts src/components/settings/__tests__/AppearanceTab.test.tsx src/components/pages/__tests__/SettingsView.test.tsx` before the change: 16 failed on the missing *Theme* radio group, *Make it yours* and `useNoteFont`.
- `just falsify`, one change at a time, each red on its own assertion:

| Broken | Spec | Red |
|---|---|---|
| `:where()` dropped from the Literata rule | `custom-css.spec.ts` | expected `"Sheet Serif"`, got Literata |
| `.theme-light,` dropped | `settings-appearance.spec.ts`, own colours | the Light card in Dracula's ground |
| `useNoteFont()` dropped from `App` | same, own font | expected Literata, got Inter after a relaunch |
| `--font-note` dropped from the base layer | same, reach the notes | expected Literata, got Inter |
| `text-block-sm`'s face marked `!important` | same, own font | page mode's code in Literata |
| `.page-block-metadata`, then `.tag-ref-chip`, dropped from the chips rule | same, own font | the chip in Literata |
| `[&_h1]:font-note` dropped from `JournalHeader` | same, reach the notes | the day's title in Inter |
| the arrow keys' pick dropped | same, arrow keys | the next card is focused, not chosen |
| the `segmented` check dropped from `ToggleGroup`'s phone rule | `settings-phone.spec.ts` | four typefaces in one row |

## Trap

A font check in block mode alone missed every leak: the chips there sit outside the text. Walk page mode too.

## Met on the way

Main gained *Find a setting* (#7604) meanwhile. Git merged the two cleanly and three tests went red: the search lands on `SettingRow`s only, and the cards were not. Both are one now, in its new `stacked` form, and *Note typeface* is in the list.

`just ui-review` could not shoot the Pages filter in light desktop, on main either: the tour pressed Escape again before the *New page* dialog's list had closed, and the list took every press. `dismiss` waits for each layer now.

## Review

An independent review found no correctness or data risk; all findings are fixed, each behind an assertion seen red unless said:

- The cards lay two to a row at the window the app opens with (1024 px): the panel there is narrower than `@lg`, so they switch at `@md`.
- In page mode an attachment and a Mermaid diagram's *Edit source* took the note typeface. The rule names `.page-block-metadata`, the whole box under a block, and still `.block-metadata-row`: an embedded task has the row without the box.
- A projected agenda row put `text-block-sm` on the whole row, so its badges followed the typeface; it is on the text now. Its size spec, which only the real backend can run, measured the row and now measures the text.
- Nothing showed that the typefaces' files load; `bundled-fonts.spec.ts` asks `document.fonts` for the upright and the italic of both.
- Nothing pinned the desktop column count; `settings-appearance.spec.ts` does.
- In forced colours the chosen card's outline ran into its name. Looked at, no test.
