# Session 5042 — an accent colour

Last of three PRs for #7593. *Make it yours* gains *Accent*: *Theme default*, *Each space's own* and seven colours.

## Where the code said otherwise

- `ACCENT_SWATCHES` has six colours, without orange. The seven are `TAG_COLOR_PRESETS`, which tags and canvas cards use, so the swatches come from there. A space still offers six.
- Solarized Dark, Dracula and One Dark Pro set a `--ring` of their own, so it does not follow `--primary` there. The accent sets it too.
- `accentVar` falls back to `--accent-current`, which is `var(--primary)` until the space store has loaded: with the accent on that is a cycle. The seed names its token directly, and a colour this version does not know becomes `DEFAULT_ACCENT_TOKEN`.

## Decisions

- More contrast and forced colours are a media query around the rules, not a condition in `useAccent`: no listener, and it follows a change at once.
- *Theme default* and *Each space's own* are words in the swatches' own radio group (`namedChoices`), since no single colour shows them.
- `--accent-seed` is inline on `<html>`; what is mixed from it is in `index.css` under `:where()`, so a stylesheet's `:root { --primary }` wins.

## Reds

`just falsify`, one change at a time:

| Broken | Test | Red |
|---|---|---|
| dark mix at 78% | `theme-contrast.test.ts` | violet links on Solarized Dark's warning callout, 4.45 |
| `--ring` dropped | `settings-appearance.spec.ts`, accent | Dracula's ring stays violet |
| the more-contrast half of the query dropped, then the forced-colours half | same | `--accent-ink` still set |
| `:where()` dropped | `custom-css.spec.ts` | the accent beats the sheet's `--primary` |
| `useAccent()` dropped from `App` | `settings-appearance.spec.ts`, switching space | the accent stays the first space's |

Rose sits 0.037 from One Dark Pro's overdue red in Oklab, the closest of the pairs the test holds apart.
