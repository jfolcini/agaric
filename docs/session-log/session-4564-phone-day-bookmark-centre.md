# Session 4564 — the phone day's bookmark centred on its checkboxes

Reported after #7180: on a touch phone the Day view's bookmark still sat 1 px off its column. #7180 put the bookmark's icon box's left edge on the first task checkbox's left edge, but the boxes differ in width (the icon 20 px, the checkbox 18 px), so the glyph's centre sat at x 26 against the checkboxes' 25 (Pixel 7). Measured on the painted pixels at device pixel ratios 2, 2.625 and 3, not only the boxes; layout was whole-pixel at each, so no sub-pixel rounding was involved. The spec's `Math.round` was not what hid it: it compared left edges, which matched.

**Fix**

The row's margins split (`DayPageEditor`): `coarse:-ml-3.25 coarse:-mr-3`. The bookmark's icon box moves to 15–35, centred at 25 over the checkboxes; the ⋮ keeps its right edge under the top bar's search icon. The top bar's sidebar toggle stays centred at 26, so the bookmark now sits a pixel left of it: the checkboxes right under the bookmark are the column it reads against. The other places a bookmark shows on a phone have no column to share: a page's sits right of its title, and a Week day's beside its date.

**Test**

`journal-header-sections.spec.ts` › *journal on a phone*: the bookmark icon's centre equals the first checkbox's, and the ⋮ icon's the search icon's, unrounded. Red before the fix (26 vs 25); restoring `-mx-3` reddens the bookmark half (26 vs 25), dropping the right margin the ⋮ half (374 vs 386).

**Ran**

`npx vitest run src/components/journal`; `npm run typecheck`; Playwright every `phone-*`, `mobile-*`, `journal-*`, `touch-*` spec plus `android-phone`, `app-chrome`, `icon-button-sizes`, `week-touch-tap` and `bookmarked-pages`. `just e2e-related` selects 346 specs for `DayPageEditor`; the rest is CI's.
