# Session 5153 — Folding, one curve, and a tapped drawer row

#7606, last part.

**Decisions.**

- Folding a block's children is as sudden as it was, and unfolding is now the same. A fade for folding would have kept rows in the virtual list after they left the tree, and the issue preferred no fade both ways to that.
- A plain `transition-*` eases with `--ease-out`, the curve of the overlays, through `--default-transition-timing-function`.
- On touch, a tapped drawer row is marked, and the mark plays the icon's hover animation once, sped up to end before the drawer has left. *Graph*'s move has a second step, so it is sped up more. *Sync* leaves the drawer open and takes no mark: one would stay, and play again after every later sync.

**Tests.** `e2e/mobile-drawer.spec.ts` records the icon's animation and that it ends before the drawer's, for *Tags* and for *Graph*, the longest, and that *Sync* takes no mark; `e2e/micro-animations.spec.ts` reads the curve.
