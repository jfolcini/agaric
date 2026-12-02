# Session 4565 — C4 diagrams

The maintainer asked for C4 documentation. `docs/architecture/c4.md` draws Agaric at the system-context, container and component levels as Mermaid `C4Context`, `C4Container` and `C4Component` blocks, and `docs/ARCHITECTURE.md` links it from its map. Each diagram is short prose plus links to the deep dive it summarises, so nothing in the deep dives is repeated.

**What the code said, against the brief**

- The sync daemon, MCP server, Markdown mirror and maintenance daemon are tokio tasks in the app process, not containers, so they sit at level 3. `agaric-mcp` is the only other binary the app ships.
- The Loro engine state is not a store of its own: it is the `loro_doc_state` and `loro_doc_delta` tables in `notes.db`.
- Outbound requests besides sync: the update check (GitHub Releases), link-preview fetches from the Rust core, external images from the webview, and the opt-in iroh relay (n0). The OTLP exporter sends only to loopback and *Report a bug* opens the browser, so neither is drawn.
- The Rust core takes three component diagrams (writes, sync, agent access with mirror and maintenance) to stay near twelve elements each.

**Layout traps**

Mermaid's C4 renderer places elements in declaration order on a fixed grid (`UpdateLayoutConfig`), draws every edge straight or as a slight curve, and puts all elements outside a boundary above it; sibling boundaries also carry a row counter between them. Boundary boxes therefore forced edges across other boxes, so the diagrams use no boundaries and colour carries them. Each grid was planned so every edge joins neighbouring cells. A label starts at its edge's midpoint rather than centring on it, so horizontal labels carry a negative `$offsetX` of half their width, and labels of crossing diagonals are pushed apart with `$offsetY`.

**Checks**

All six diagrams were parsed and rendered with mermaid 11.17.2 in headless Chromium and the PNGs inspected. `prek run --files` over the changed files ran markdownlint, typos, md-link-targets and the architecture-citation guard; `node scripts/check-doc-code-paths.mjs` checked the cited paths, and `lychee --include-fragments` the links and their anchors.
