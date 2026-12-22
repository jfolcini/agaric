# Session 4936 — theme cards and note typefaces

First of three PRs for #7593. *Theme* in Settings › Appearance is a grid of seven cards in each theme's own colours, and *Note typeface* offers Inter, Literata, Hyperlegible and System.

## Decisions

- `default` is stored until a typeface is picked, and picking the Inter card stores `default` again: a mounted preference writes its value back, so a face's name there would record a pick nobody made. #7594 (Spore print) changes what `default` looks like and adds `inter` then.
- `--font-note` is set by `.ProseMirror` and `.block-static` in `@layer base`, by `text-block-sm`, and by `font-note` on titles and lists. In the base layer, so `font-mono` or `font-sans` on the same element wins.
- Tag and block-reference chips, the row under a block, embed frames and query results go back to `--font-sans` in the same layer. In page mode they are drawn inside the note's own `.ProseMirror`, so they inherit its face there and not in block mode.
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
| `.block-metadata-row`, then `.tag-ref-chip`, dropped from the chips rule | same, own font | the chip in Literata |
| the arrow keys' pick dropped | same, arrow keys | the next card is focused, not chosen |
| the `segmented` check dropped from `ToggleGroup`'s phone rule | `settings-phone.spec.ts` | four typefaces in one row |

## Trap

A font check in block mode alone missed every leak: the chips there sit outside the text. Walk page mode too.
