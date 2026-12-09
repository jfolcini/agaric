<!-- markdownlint-disable MD060 -->
# Rejected Alternatives

Why Agaric isn't built on the obvious off-the-shelf parts. Each entry exists to prevent a returning contributor from re-litigating the choice.

Adjacent rejections that already have homes:

- **No CRDT for in-editor cursors / operational-transform live merge.** Editor architecture rule, lives in [`editor-and-content.md § FE/BE authority boundary`](editor-and-content.md).
- **No conflict-merge model**. The Loro CRDT engine is the sole convergence path. See [`crdt-and-recovery.md § CRDT convergence`](crdt-and-recovery.md).
- **No tag-to-tag inheritance.** Data-model rule, lives in [`data-and-events.md § Tags & inheritance`](data-and-events.md).
- **No fractional index in the SQL `position` column.** Tree-shape rule, same file. (A fractional index does exist *inside* the Loro engine, where it is the merge truth.)
- **No SQLCipher** (encryption at rest delegated to OS). Security rule, lives in [`tooling.md § Security § Storage`](tooling.md).

## Frameworks & shells

- **Electron** — bundle size and memory footprint. Tauri 2 + native webview produces a fraction of the package and a fraction of the RAM at runtime.
- **TanStack Router** — store-driven navigation works better here. There's no URL we care about preserving; deep links are handled at the Rust layer and dispatched into Zustand.
- **TanStack Query over the *write* path** — layering a query cache over `op_log` → materializer → Loro would create a second cache competing with the materializer's own invalidation, so Zustand stores stay the only cache on that path. TanStack Query does back the read-only derived/aggregate/search surfaces — pages browser, backlinks, history, autocomplete — through the module-level client in `src/lib/query-client.ts`, invalidated by backend events rather than by the clock.

## Editor & content

- **CodeMirror** — line-cell model doesn't fit a block outliner. ProseMirror via TipTap models a tree natively.
- **`prosemirror-markdown`** — doesn't round-trip the locked-mark set (inline `[[ULID]]` / `#[ULID]` / `((ULID))` nodes, custom callouts). The custom serializer is the editor's, property-tested for round-trip identity and idempotence.
- **Radix Popover for the suggestion popup** — Radix's popper re-flips and re-measures as the list changes, so the popup would move while the user types. `suggestion-placement.ts` picks the side once at open and pins the edge beside the line; Floating-UI's `autoUpdate` re-places it only on scroll and resize.

## Data model & storage

- **Diesel** — sync-only API; `sqlx` async is non-negotiable for the Tauri runtime.
- **Offset pagination** anywhere user-facing — silently returns inconsistent results under concurrent mutation. Cursor pagination is the canonical pattern.
- **Lazy hash computation** in the op log — would let two devices believe they agreed on history when they didn't. Hashes are computed at op-insertion time.
- **`bincode` / `rkyv` for op-log wire format** — `serde_json` keeps debug-printable on the wire; debugging an op-log issue with raw `bincode` bytes would be miserable.
- **Client-side backlink filtering** — fan-out + post-filter at the FE is too slow at scale. Every filter dimension is pushed into the backend query (`BacklinkFilter` enum).
- **Destructuring Zustand stores** — `const { a, b } = useStore()` re-renders on every state change. The convention is individual selectors (`useStore(s => s.a)`).

## Sync & networking

- **`iroh-blobs`** (the transport itself is QUIC over iroh) — its content-addressed "hand over a hash, let the peer fetch" model is a genuinely different shape from what the attachment and snapshot call sites do ("stream the bytes the peer asked for"), and a plain QUIC stream is the same shape minus the workaround. See [`sync-and-network.md`](sync-and-network.md) § Transport.
- **magic-wormhole** — over-specified for a same-LAN pairing flow. A 4-word EFF-wordlist passphrase whose proof rides inside the first `HeadExchange` is the right shape.
- **Persistent shared passphrase** — passphrase theft becomes forever access. A pairing passphrase expires with its pairing window (`PAIRING_TIMEOUT`).
- **SPAKE2** for the pairing key derivation — no well-maintained Rust impl; complexity not worth the marginal threat-model upgrade.
- **Application-layer crypto wrapping** of pairing messages — the transport already supplies a confidential, mutually-authenticated channel. The QUIC session's TLS 1.3 is the only cryptographic envelope; the pairing passphrase is never used to encrypt anything, only to produce the #855 proof.

## Recurrence & scheduling

- **`rrule` crate** — RFC 5545 RRULE has more knobs than the user-facing model needs. The org-mode-style mini-language (`+1w`, `.+3d`, `++1w`) is fully covered by `src-tauri/src/recurrence/`, which we own end-to-end.
- **`apalis` / `faktory` job queues** — overkill for the materializer's task graph. The in-process bounded-channel queue with per-task dedup and a persistent retry table covers it.

## State machines

- **`statig` for sync state machine** — typed-enum dispatch is enough; the extra crate's lifetime + trait gymnastics paid off only at much higher state counts.

## Visualisations

- **`react-flow` / Cytoscape** for the graph view — both overshot scope (full graph-editing UX). `d3-force` in a Web Worker covers the simulation; we own the renderer.

## Frontend platform

- **Manual dropdown / dialog implementations** — Radix primitives handle focus trap + Escape + ARIA correctly; rolling our own loses the a11y story. `ConfirmDialog` is the unified wrapper.

## Process & ops

- **ESLint + Prettier, Biome** — rejected for one fast toolchain, the oxc tools (`oxlint` + `oxfmt`), with fewer config files.
