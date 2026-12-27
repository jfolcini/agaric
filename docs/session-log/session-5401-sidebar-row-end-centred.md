# Session 5401 — The sidebar row's end sits in the middle of the row

The maintainer's screenshot showed the *remove bookmark* button 6 px above the middle of its row in the Android drawer.

- **Cause:** `SidebarMenuAction` was placed by fixed `top` offsets for a 32 px row, and a coarse pointer's row is 44 px. It and `SidebarMenuBadge` are now centred by `inset-y-0 my-auto` with a set height, so no offset knows the row's height. The badge was already centred through an override in `AppSidebar`, which is gone.
- **Found on a touch tablet, same button:** its enlarged hit area was off (`md:after:hidden`) and `showOnHover` left it invisible at rest (`md:opacity-0`). Both followed the window's width and now also ask for a pointer that is not coarse, as the `hover-reveal` rule in `docs/UX.md` does. The two had to move together: a hit area on an invisible button would remove a bookmark unseen.
- **Other rows:** every row of the pinned sidebar and the drawer was measured, and no other end stands off its row's middle.
- **Trap:** `e2e/bookmarked-pages.spec.ts` is on `REAL_BACKEND_SPECS`, so its untagged tests run only on the bridge.
- **Red first:** `just e2e-bridge e2e/bookmarked-pages.spec.ts -g 'middle of their rows|shows at rest'` on the old `src/`: the phone test 6 px off, the tablet test `opacity: 0`. The desktop test passes there, desktop having been centred; `just falsify` showed it red with the button at `top-1`, the tablet tap red with `md:after:hidden`, and the phone badge red with the badge at `top-1.5`.
- **Ran:** that spec whole on the bridge.
