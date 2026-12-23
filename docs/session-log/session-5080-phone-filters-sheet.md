# Session 5080 — One row of controls on the phone's lists

Last of three PRs for #7609. On a phone, Pages, Search and Graph have one row: the search field (not on Graph), *Filters* with the number that is on, and what the row had. The filters are in a bottom sheet, and those the user added show as one line of chips that scrolls sideways.

## Decisions

- **The count** takes in Search's switches that are on, and *Clear all* in the sheet clears them too. A count that *Clear all* leaves at one looks broken.
- **Replace and Help** stay in Search's row. The keyboard's Enter is the submit button there.
- **The sheet opens today's *Add filter* menu.** #7603 changes that menu.
- **The graph's page count** is in the sheet; the canvas starts below the row.
- **On its side** every phone view has its name in the top bar and no title in the page. The top bar said nothing there before, as its label went by width alone. The journal's large titles stay.
- **No magnifier in the Pages field on a phone.** With it, 320 px left 13 px for the words.
- **`FilterBar` draws *Clear all* itself** since #7684, so Graph's own copy of the button and its text went.

## Traps

- `clientWidth` of the field already leaves out its padding here. The spec measures the box and takes the padding off.
- Playwright renders a phone on its side as a tablet without `screen` beside `viewport`.
- An empty `line` of chips would leave an empty group for a screen reader; without filters there is none.

## Seen red

Each by `just falsify` against `e2e/phone-filters.spec.ts` on the real backend: the magnifier back (12.9 px for at least 36), the view buttons in a second row (93 px for 49), the title in Pages (101) and in Search (93), *Clear all* without the switches ("Filters, 1 active"), the bar's name by width alone (hidden).

## Review

An independent review found three things, all fixed: on its side a phone kept a second row, the words in the Pages field had 13 px at 320 px, and *Clear all* left the switches on.
