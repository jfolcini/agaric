# Session 5068 — The phone's top bar

Second of three PRs for #7609. A page's and a day's bookmark and ⋮ stand in the top bar and no longer in the text. A page's name shows there while its own title is off the screen, and Back stands in the menu button's place where there is a step back.

## Decisions

- **Back** is `navigateBack`, the same step Android's Back takes; `canStep` says whether there is one.
- **The day's heading** stays for screen readers only on an upright phone, as it was. On its side it shows, now 16 px clear of the first note.
- **Weeks** that span two months take numeric dates ("28.9.–4.10.") under 412 px, where month names do not fit beside *Today* in every language; a week over two years does on every phone.
- **Under 360 px** the date is 12 px, or Portuguese is cut.
- **The journal's targets stand edge to edge** on a touch phone. The 4 px gap other bars keep is what 320 px does not have.
- **A toolbar's menu on a phone on its side** takes the focus from the text, so the top bar comes back behind it.
- **A Settings section's Back** (#7604) goes by the same `data-bar-back` rule.

## Seen red

Each by `just falsify` against `e2e/phone-top-bar.spec.ts`, one break at a time: the 36 px arrows, the 12 px date, the week over two months, the journal's gap, Back's marker, the bar hidden on its side, `useTyping`'s selector, the menu's bookmark row and the bar's bookmark by width, the bookmark twice on a page, the name while the title shows, the name's cut, ⋮'s place at the edge, the heading's distance.

The first try at the bookmark's place could not fail: an open sheet hides the bar from a query by role. The test looks before it opens the menu.

Stryker over the changed lines: what survives is class strings (measured in the browser spec), clean-up on unmount, guards the types ask for, and rows this PR only moved.

## Review

An independent review found four things, all fixed: the week's numeric dates showed at widths where the month names fit, and in a narrow window with a mouse, which keeps what it has; the list in `docs/UX.md` of what gives way missed both short dates; a comment still placed the page's menu in the title row on a phone.

## With main merged

#7699 draws the Spore print look's picture at full strength behind the day's first row on a phone. That row is gone, so the first note stood on it, at 2.3:1 in dark and 3.2:1 in light. Upright the picture is now full only in the padding above the first note and faint below; on its side the day's heading still gives it the room. `journal-day-picture.spec.ts` measured from a fixed 68 px, below the old row, and stayed green. It measures from where the notes start now, and is red with the old mask.
