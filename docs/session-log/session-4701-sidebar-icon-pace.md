# Session 4701 — sidebar icon animations at half speed

The maintainer found the icon animations on the sidebar's buttons too fast and asked for half speed again, after session 4690 had already halved every icon micro-animation.

## What shipped

- `src/index.css`: the sidebar (`[data-sidebar='sidebar']`, desktop and phone drawer alike) redefines `--duration-icon` as four times `--duration-moderate`, twice `:root`'s factor. Every icon move inside it takes twice as long: the rows' own moves, the settings and sync turns, and the Trash row's lid. Icons elsewhere keep their pace.
- The override derives from `--duration-moderate`, so the Animations setting and reduced motion still reach it. It cannot derive from `--duration-icon` itself, because a custom property that names itself is a cycle.
- The sync spinner (`.lucide-refresh-cw.animate-spin`) is unchanged: it is a progress indicator with a fixed duration, not a hover move.

## Checks

- `e2e/micro-animations.spec.ts` gained "a sidebar row's icon moves at half the pace of the same icon elsewhere". It compares the bin lid's transition in the sidebar's Trash row with the same lid in a page's Delete menu item. Before the CSS change it failed with `Expected: 0.8, Received: 0.4`.
- The whole spec passes, 11 tests.
- `oxfmt --check`, `oxlint` and `npm run typecheck` are clean.
