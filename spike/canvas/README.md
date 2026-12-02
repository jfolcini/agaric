# Canvas spike: React Flow vs a custom engine

Throwaway spike, not for merging. The same whiteboard is built twice so the two can be compared on equal terms:

- `src/rf/` uses React Flow (`@xyflow/react` 12, MIT).
- `src/custom/` is hand-built on `d3-zoom`, which the app already ships for the graph view.

Both render the same seeded scene (`src/scene.ts`) with the same card (`src/Card.tsx`) and the app's design tokens (`spike.css` imports `src/index.css`). Both offer: pan and zoom (wheel pans, Ctrl or pinch zooms, middle or right drag pans), floating Obsidian-style edges with labels, groups, drag and multi-drag with a 10 px grid snap, resize, drag-to-connect onto a card, box select, Delete, keyboard focus and nudge, a minimap, zoom controls, viewport culling and a title-only view below 45 % zoom.

## Verdict

<!-- VERDICT -->

## Parity

`bench/interactions.mjs` drives both with real Playwright input:

| check | React Flow | custom |
| --- | --- | --- |
| drag card (+200, +100) | pass (moved 188, 92: the first move is eaten by the drag threshold) | pass (198, 102) |
| resize card | pass | pass |
| connect cards | pass, after adding `onConnectEnd`: by default the drop must land on a handle | pass |
| box select | pass | pass |
| delete selection | **fail**: a box touching a group selects it and Delete cascades to its child cards (4 selected, 12 deleted) | pass |
| wheel pans, Ctrl+wheel zooms | pass | pass |
| keyboard focus and nudge | pass | pass |

The delete cascade is not a React Flow bug but its model: a group is a parent node (`parentId`) whose children live in its coordinate space. JSON Canvas (Obsidian's format) groups are plain rectangles that cards sit on, membership decided by geometry. Getting Obsidian semantics out of React Flow means not using its sub-flows and writing group drag ourselves, which is most of what the custom engine does anyway.

What React Flow has that the custom spike does not: keyboard navigation between nodes with `aria-live` announcements, edge selection and reconnect, `NodeToolbar`, auto-pan when dragging at the viewport edge, a zoomable minimap, animated `fitView`, `getIntersectingNodes`, and years of touch and browser fixes. Neither has: Obsidian's group drag (move what sits inside), alignment guides, TipTap editing, JSON Canvas import and export, persistence, undo, or ink.

## Performance

<!-- PERF -->

## Cost

| | React Flow | custom |
| --- | --- | --- |
| JS added (gzip) | 132 KB (42 KB), plus a second zustand (4.5 beside the app's 5) | 14 KB (5 KB) |
| CSS added (gzip) | 17 KB (3 KB) | 3 KB (1 KB) |
| spike code (TS + CSS lines) | 269 + 41 | 862 + 206 |

`d3-zoom`, `d3-selection` and `d3-drag` are already in the app's bundle, so neither column pays for them.

## Run it

```bash
cd spike/canvas
npm install --legacy-peer-deps   # only @xyflow/react; everything else resolves from the repo root
../../node_modules/.bin/vite      # http://localhost:4317/?engine=rf|custom&n=300&cull=1&minimap=1&theme=light|dark
```

## Bench

```bash
../../node_modules/.bin/vite build && ../../node_modules/.bin/vite preview &
node bench/interactions.mjs                                   # real-input parity checks
DISPLAY=:99 node bench/run-all.mjs results.jsonl 3 2          # Chromium + WebKitGTK matrix
SIZES=1000,3000 VARIANT='&minimap=0' DISPLAY=:99 node bench/run-all.mjs results.jsonl 3 1
node bench/summarize.mjs results.jsonl
node bench/screens-and-axe.mjs <dir>                          # screenshots + axe scan
```

`bench/run-webkitgtk.py` drives a real WebKitGTK 4.1 WebView (the Linux engine Tauri uses) through PyGObject, with `WEBKIT_DISABLE_DMABUF_RENDERER=1` as `src-tauri/src/lib.rs` sets it. `bench/results-*.jsonl` hold the runs quoted above.
