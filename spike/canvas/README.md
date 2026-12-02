# Canvas spike: React Flow vs a custom engine

Throwaway spike, not for merging. The same whiteboard is built twice so the two can be compared on equal terms:

- `src/rf/` uses React Flow (`@xyflow/react`).
- `src/custom/` is hand-built on `d3-zoom`, which the app already ships.

Both render the same seeded scene (`src/scene.ts`) with the same card (`src/Card.tsx`) and the app's design tokens (`spike.css` imports `src/index.css`). Both offer: pan and zoom (wheel pans, Ctrl or pinch zooms, middle or right drag pans), floating Obsidian-style edges with labels, groups, drag and multi-drag with a 10 px grid snap, resize, drag-to-connect onto a card, box select, Delete, keyboard focus and nudge, a minimap, zoom controls, viewport culling and a title-only view when zoomed out.

## Run it

```bash
cd spike/canvas
npm install --legacy-peer-deps   # only @xyflow/react; everything else resolves from the repo root
../../node_modules/.bin/vite      # http://localhost:4317/?engine=rf|custom&n=300&cull=1&theme=light|dark
```

## Bench

```bash
../../node_modules/.bin/vite build && ../../node_modules/.bin/vite preview &
node bench/interactions.mjs                                   # real-input parity checks
DISPLAY=:99 node bench/run-all.mjs results.jsonl 3 2          # Chromium + WebKitGTK matrix
node bench/summarize.mjs results.jsonl
```

`bench/run-webkitgtk.py` drives a real WebKitGTK 4.1 WebView (the Linux engine Tauri uses) through PyGObject. Results and the comparison are added below once the matrix has run.
