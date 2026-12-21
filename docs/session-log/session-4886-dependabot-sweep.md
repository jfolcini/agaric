# Session 4886 — Dependabot sweep after 1.0.12

Javier asked to get the open Dependabot PRs merged and fix what blocked them.

oxlint 1.98 (Dependabot's lint-and-build group, merged on its own) added `jsx-a11y/no-noninteractive-tabindex`, which flags the focusable `role="separator"` of the side pane's resize handle and turned `main`'s `lint` red. A focusable separator is the ARIA window splitter, so the handle keeps its `tabIndex` behind a narrow disable with that reason. The other blockers were fixed on their own Dependabot branches: rustls 0.23.49 deprecates its `ring` provider, so the app installs `aws-lc-rs` (which `agaric-store` already used), and the iroh group moved `iroh-base` and `iroh-dns` without `iroh`.

`main`'s `lint` was red on `npm audit` too: GHSA-wp8c-jm64-5g84 (high) in parse5 7.3.0, which only WebdriverIO's cheerio pulls in, and which only parse5 8.1.1 fixes. cheerio 1.2.0 is the newest and pins parse5 ^7 through its two parse5 adapters, so `overrides` lifts all three to 8.x, as #7451 did for css-what; cheerio still loads, queries and serializes. The `dco` job failed on Dependabot's fuzz-group PR because its 247-update message is longer than a pipe buffer: `printf | head -1` took SIGPIPE under `pipefail` (exit 141, reproduced with a 200 KB message), so the subject is now cut in bash.

Ran: `npx oxlint` over the tree (red on 1.98, clean after), the SidePane vitest file; `npm audit` after the override (no parse5 entry); the DCO subject cut, old and new, on a 200 KB message.
