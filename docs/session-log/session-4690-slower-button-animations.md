# Session 4690 — button icon animations at half speed

The maintainer found the button icon animations too fast and asked for half speed. These are the icon micro-animations in `src/index.css`: the bin's lid, the external-link arrow, the refresh and settings turns, and each sidebar row's move.

## What shipped

- A new `--duration-icon` token, set to twice `--duration-moderate`, times every icon micro-animation. It covers each duration and delay, the bin lid's transition, and the external-link arrow, which goes from `--duration-normal` to `0.75 × --duration-icon`. The token follows `--duration-moderate`, so the Animations setting and reduced motion still reach these animations.
- The multipliers inside the block are unchanged, so each move keeps its proportions. Changing the pace again means editing one line.
- The sync spinner (`.lucide-refresh-cw.animate-spin`, 2 s a turn) stays as it was: it is a progress indicator, not a hover move.
- `docs/UX.md` § Animation lists the new token.

## Checks

- `e2e/micro-animations.spec.ts`: all ten tests pass.
- A scratch spec, since deleted, read the computed timings on hover: the settings cog's animation went from 0.5 s to 1 s, and the bin lid's transition from 0.2 s to 0.4 s.
