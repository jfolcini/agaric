# Session 4794 — Dependabot sweep and Node 24.24.0

Folded the open Dependabot PRs into one PR, one commit per ecosystem, to spend one CI run instead of a dozen.

- npm: the tiptap line to 3.35.2 (every `@tiptap/*`, `extension-code-block` included), radix-ui 1.8.4, react-query, html5-qrcode, `@fontsource-variable/inter` (kept exact), knip, oxfmt 0.82 and oxlint 1.97 (both clean on the tree). The lock's old tiptap and radix entries had to be dropped before npm 12 would re-resolve them; `min-release-age=7` picked react-query 5.108.7, just past the cooldown.
- cargo: iroh, iroh-base and iroh-dns to `=1.6.0` together (Dependabot's group left `iroh` itself behind, which the coupled-stack rule forbids), iroh-relay 1.6.0, if-addrs 0.16, and the minor-and-patch group except notify-rust. The fuzz lock follows through `cargo metadata`, with noq held at the main lock's 1.6.0 (1.7.0 is inside the cooldown) and twox-hash 2.1.5.
- generic-array goes back from 0.14.9 to 0.14.7 on purpose: crypto-common 0.1.7 pins it with `=0.14.7`.
- Node 24.24.0 through `pins.mjs bump`, as the stale-pins lane asked.

Held, with their Dependabot PRs closed: rustls 0.23.48, qrcode 0.15, libsqlite3-sys 0.40 and notify-rust 4.19 (reasons in the previous sweep, session 4792), plus moxcms 0.8.2, which was published 2026-12-11 and so is still inside the 7-day cooldown.

Ran: `cargo check -p agaric-sync -p agaric-store --all-targets`, `npm run typecheck`, `npm run lint`, `npm run format:check`. CI runs the rest.
