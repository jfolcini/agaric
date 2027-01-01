# Session 5686 — The pictures for 1.2.0

The README's and the stores' pictures show the app as 1.2.0 ships it.
They were taken with `node scripts/ui-review.mjs --pictures <kind>` for `readme`, `appimagehub` and `stores`, and taken a second time on 611b97c2: no picture differed visibly from the first round, so the first round stands.
They had to be in before the release, because AppImageHub and the store runs take them from the release's tag.

Three sentences were wrong or missing, the two in `AGENTS.md` files approved by the maintainer word for word:

- `e2e-tauri/AGENTS.md` did not name `at-spi2-core`, which the screen reader spec needs.
- The materializer's `AGENTS.md` said that engine-first recovery heals dropped refs and tags. Only inbound sync does.
- `docs/features/keyboard.md` now says how to turn off the letter keys Orca takes for itself: typed letters seemed to vanish with Orca on.

The e2e coverage map is not in here: the lane that rebuilds it runs after the release.
