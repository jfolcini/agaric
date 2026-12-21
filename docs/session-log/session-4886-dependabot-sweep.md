# Session 4886 — Dependabot sweep after 1.0.12

Javier asked to get the open Dependabot PRs merged and fix what blocked them.

oxlint 1.98 (Dependabot's lint-and-build group, merged on its own) added `jsx-a11y/no-noninteractive-tabindex`, which flags the focusable `role="separator"` of the side pane's resize handle and turned `main`'s `lint` red. A focusable separator is the ARIA window splitter, so the handle keeps its `tabIndex` behind a narrow disable with that reason. The other blockers were fixed on their own Dependabot branches: rustls 0.23.49 deprecates its `ring` provider, so the app installs `aws-lc-rs` (which `agaric-store` already used), and the iroh group moved `iroh-base` and `iroh-dns` without `iroh`.

Ran: `npx oxlint` over the tree (red on 1.98, clean after), the SidePane vitest file.
