# Session 5065 — Spore print by default

Last of four PRs for #7594. A new install, and everybody who never picked a theme, starts in Spore print. Whoever had picked Light, Dark or another theme keeps it in Plain.

## Decisions

- The choice is made once, in `applyStoredTheme`, before the first render, and saved under `agaric:look`. The issue's table is the test, a row each, and each row then changes theme three times to show the choice stays.
- Custom CSS makes no difference, as the issue says.
- The page before the script runs takes the look's ground from CSS alone, light or dark by the system. A picked theme sees that colour for the moment it saw white until now.
- Android's splash and the strips behind its bars start from `values/look.xml` and `values-night/look.xml`: `Theme.agaric.Look`, which stands on the generated `Theme.agaric`. The CI and `setup-android.sh` put tracked files back after `android init`, so `patch-android-build.sh` needs no line for them, and a build without them stops at the manifest's missing style. The first emulator run stopped at a `--` in a comment there, which XML forbids and no test here sees; the PR's Android build does.
- Android's web view is white until its page paints, over the window's ground, so `onWebViewCreate` gives it the same colour. Not seen on a device.
- Old folded images can fill the storage, and then the look is not saved and a stored Dark starts in Spore print once. `main.tsx` clears them before it applies the theme.
- One test holds the CSS and both Android colours to the look's own `--background`.
- The specs that store a theme go through `storeTheme` (`e2e/helpers.ts`), which also names the look, and have `spore-light` and `spore-dark` rows. The tour's `light` and `dark` sets show the default now, and Plain has the two sets the look had.
- The three README pictures in Light and Dark were taken again, from the same notes.

## Reds

`just falsify`, one change at a time:

| Broken | Test | Red |
|---|---|---|
| the choice not saved | `useTheme` | nothing stored, 10 rows |
| *System* and no theme get Plain | same | 3 rows |
| everybody gets Spore print | same | 7 rows |
| decided at every start | same | 12 rows: a later theme changes the look |
| either Android colour | `theme-contrast` | it is not the look's |
| the light ground of the page before the script | same | it is not the look's |
| the light, then the dark ground dropped | `settings-appearance.spec.ts` | the first frame is another colour |
| the theme not applied at boot | same | first content in Inter on a new install, and on the look's ground with Dracula stored |
| old folded images cleared after the theme is applied | same | a stored Dark starts in `spore` |

## Edited assertions

Tests that took Plain for granted now pick it first: the look and typeface cards (`AppearanceTab`, `settings-appearance.spec.ts`), the icon of an empty screen (`EmptyState`), the redraw of a diagram (`MermaidDiagram`) and the colour sent to Android (`useTheme`). `bundled-fonts.spec.ts` picks Inter as it picks the other faces, and its test of Inter alone is gone. Spore print's icons have an ink of their own, so in `theme-icons.spec.ts` its rows are with the palettes'. The corner of a list's card is 6 px (`list-rows-phone.spec.ts`), and the journal's heading row is told from the day's picture (`journal-day-heading.spec.ts`).

`rtl-text.spec.ts` clicked one pixel left of a marker, on the middle of a space 4 px wide, so the machine's Hebrew font decided the result, in Plain too. It clicks the marker's own left half now.

## Review

An independent session reproduced every red and found the late clearing of old images, the white web view, the `--` in the Android comment, and four tests that still took Plain for granted (`MermaidDiagram`, `bundled-fonts`, `list-rows-phone`, `journal-day-heading`). All fixed here.
