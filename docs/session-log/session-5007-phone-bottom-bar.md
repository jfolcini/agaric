# Session 5007 — A bar at the bottom of the phone

First of three PRs for #7609. A touch phone gets a bar at the bottom with Journal, Agenda, Capture, Pages and Search. The floating button, the header's magnifier and the drawer's four rows go.

## Decisions

- **`--phone-nav-h`** is one CSS token, 0 where there is no bar. The app's scroller pads its foot by it whether the bar shows or hides, so hiding the bar while typing moves nothing. It replaces `--fab-clearance`, which only some views applied.
- **Pages, on an open page**: the lit cell scrolls to the top, as the issue says; from the top the next tap opens the list. Without that second step nothing on a phone leads from a page to the list in one tap.
- **A segment pinned in the search sheet** still wins over *All pages*. The pin is the reader's own choice for that sheet.
- **Selection**: the issue takes for granted that every selection's actions were already at the foot; only Pages had them there, inside its list. `BatchActionToolbar` now does it itself on a phone, for Pages, Trash and History, and sets `--phone-nav-h` to its own height. The block selection's menu in a page stays at the top; the issue does not name it.
- **On its side** the capture circle is 40 px, since 48 would fill the 48 px bar. The cell is still the target.
- **Quick capture on a tablet** is a sidebar row wherever there is touch and a pinned sidebar, 1024 px and wider too.

## Traps

- A tap blurs a field on its press. A bar that came back at once stood between the finger and the row at the release, and the row missed its click, so `useTyping` lets go one task later.
- A menu that closes gives the focus back to the editor a moment later. The e2e helper that puts the keyboard away has to look twice.
- `space-y-*` puts a margin on a `fixed` child too, which lifted the selection bar off the foot.
- Pages rows scroll in a list inside the app's scroller once there are many. A spec that scrolled only `#main-content` never reached the last row.
- A spec for a phone on its side sets `screen` as well as `viewport`.
- An open modal takes the pointer from the whole body, so `elementFromPoint` never finds a bar painted over it. The spec gives the bar its own `pointer-events` before it asks.
- `just ui-review` keeps Vite's preview lock until its server ends; a stopped run leaves one behind and the next fails at once.

## Seen red

Each by `just falsify` with `e2e/phone-nav-bar.spec.ts` or `e2e/phone-bottom-sheets.spec.ts`, one break at a time:

- no `--phone-nav-h` in the scroller's foot: the lowest control on a long page ends 8 px under the bar's top;
- `useTyping` lets go at once: the tapped Pages row does not open;
- no 0.5rem in the toast's offset: gap 0 for 8, in portrait, landscape and after the sheet;
- the bar above the overlays: it is on top of the drawer's dimmed area;
- *Quick capture* only where the sidebar is a drawer: no such row on a tablet, upright or on its side;
- no `translate-y-full`: the bar's top stays at 364 of 412;
- typing not looked at: the bar stays visible;
- no plate on the lit cell: the fill is transparent.

Stryker over `PhoneNavBar`, `useTyping`, `useScrolledUp`, `useJournalNavRows` and `BatchActionToolbar`: what survives is class strings (measured in the browser spec), listener options and clean-up on unmount, and the focus return in `BatchActionToolbar`, which this PR does not touch. It showed two branches that could not change anything, and they are gone.

## Review

One independent review found eight things; all are fixed.

- `pages-header-routes.spec.ts` compared the phone's drawer with the desktop's rows. It runs on the bridge only, so the mock lane was green.
- `navigateMobile` read and tapped a cell after the bar showed; a page just made focuses its first block late and hid it again. Reading the bar and the tap are one retried step now: 20 of 20 on the bridge under load, where 13 of 20 had failed. The first try gave the tap 500 ms, which a tap that landed can exceed under load; the retry then waited for the bar behind the sheet. It has 5 s.
- On a phone on its side in Week, the tap on *Journal* scrolls down to today and the bar slid away. `useScrolledUp` takes the scroll a tap leads to for the app's; one that goes up still brings the bar back. Red without it: the bar's top is at 412 for 364.
- The selection bar's test never saw whether its height is observed; it does now.
- `data-shown` had no reader, *Settings* was said to have no capture button, and nine comments and test titles still spoke of the floating button.
- #6513 needs a line for the bar on a real phone and a new wording for its old item on the button. That comes with the PR.

## With main merged

#7598 keeps a phone's toast where it is until a tap on its button has landed. With the bar instead of the floating button the toast's width no longer changes, so only the `bottom` half of that rule stays. Upright the toast now drops 8 px, which a tap survives; on its side it drops 24 px. The rule's test taps on a phone on its side, and is red without the rule.

## Found while building PR 3

The bar is mounted anew for each view. *Search* opens on its field, and took the focus after the new bar's first render and before its listeners: the bar stood over the keyboard until the field was left. `useTyping` looks once more after it listens. Red without that: the bar is visible under a focused field, in the unit test and in `phone-nav-bar.spec.ts`.
