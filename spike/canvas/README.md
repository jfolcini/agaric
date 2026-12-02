# Canvas spike: React Flow vs a custom engine

Throwaway spike, not for merging. The same whiteboard is built twice so the two can be compared on equal terms:

- `src/rf/` uses React Flow (`@xyflow/react` 12, MIT).
- `src/custom/` is hand-built on `d3-zoom`, which the app already ships for the graph view.

Both render the same seeded scene (`src/scene.ts`) with the same card (`src/Card.tsx`) and the app's design tokens (`spike.css` imports `src/index.css`). Both offer: pan and zoom (wheel pans, Ctrl or pinch zooms, middle or right drag pans), floating Obsidian-style edges with labels, groups, drag and multi-drag with a 10 px grid snap, resize, drag-to-connect onto a card, box select, Delete, keyboard focus and nudge, a minimap, zoom controls, viewport culling and a title-only view below 45 % zoom.

## Verdict

**Build the canvas on the custom engine; do not adopt React Flow.** In order of weight:

1. **Its data model fights Agaric's and Obsidian's.** React Flow owns the node array and models a group as a parent whose children use relative coordinates. A JSON Canvas group is a rectangle that cards sit on, and Agaric's truth is Loro plus block properties. Adopting it means a second copy of every card's geometry in React Flow's store, translated both ways, with its group semantics bypassed; the delete cascade below is that mismatch showing. The custom store is already the shape a property-backed canvas needs: records by id, per-id subscriptions, batched geometry writes.
2. **It loses at scale, and loses most in the engines Tauri uses.** In React Flow's best configuration (culling on, its SVG minimap off) the two are level in Chromium on pan, drag and zoom up to 3,000 cards. React Flow still mounts 7× slower at 1,000 cards and 16× slower at 3,000 (1.2 s against 73 ms), pans the whole-board view at half the frame rate, and holds 14× the heap. In WebKitGTK it also zooms at half the frame rate. A board of a few hundred cards cannot tell them apart; a large research board can.
3. **What it saves is small and known.** About 750 lines today. The features it has and the spike lacks (keyboard navigation with announcements, edge editing, a node toolbar, auto-pan at the edge) are each contained work, and its MIT source is a reference for them. It costs 42 KB gzipped and a second zustand.

React Flow would be the right call for canvases that stay at a few hundred cards, where time to a first version matters more than the ceiling. That is not what an Obsidian-class canvas asks for.

Not shown by this spike: Android (no device here), pinch on a touch screen, TipTap inside cards (both render static HTML, and invariant 4's roving editor applies to either engine alike), and real GPUs. The first production slice should run on a phone before anything else is built on it.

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

What React Flow has that the custom spike does not: keyboard navigation between nodes with `aria-live` announcements, edge selection and reconnect, `NodeToolbar`, auto-pan when dragging at the viewport edge, a zoomable minimap, animated `fitView`, `getIntersectingNodes`, a dot grid that thins out when zoomed out, and years of touch and browser fixes. Neither has: Obsidian's group drag (move what sits inside), alignment guides, TipTap editing, JSON Canvas import and export, persistence, undo, or ink.

## Performance

An in-page `requestAnimationFrame` timer (`src/bench.ts`) at 1440×900. Scenarios:

- **pan:** 3,000 × 1,200 px at 100 % zoom.
- **zoom:** 100 % to the whole board and back.
- **overview pan:** a pan with the whole board on screen.
- **drag:** one card, or a selection of 40, moved in circles with synthetic pointer events.

Chromium ran headed under Xvfb. WebKitGTK ran as a real WebKitGTK 4.1 WebView. This container has no GPU, so everything is software-rendered and the absolute frame rates are pessimistic (WebKitGTK pans at about 20 fps even at 200 cards, for both engines). Read the ratios, not the absolutes. Each cell is a median, with the min–max range across runs in brackets.

The table compares both engines with culling on (what either would ship) and the minimap off. React Flow's SVG minimap is its single most expensive part and would be replaced in a real build:

| browser | cards | engine | mount ms | zoom fps | overview pan fps | heap MB |
| --- | --- | --- | --- | --- | --- | --- |
| Chromium | 1,000 | React Flow | 502 (490–595) | 44.1 (42.1–44.1) | 32.2 (32.1–32.2) | 25 |
| Chromium | 1,000 | custom | 75 (68–98) | 47.4 (47.1–52.4) | 46.4 (45.7–47.1) | 4.8 |
| Chromium | 3,000 | React Flow | 1,153 (969–1,341) | 33.8 (31.2–36.8) | 9.4 (8.9–11.1) | 82.7 |
| Chromium | 3,000 | custom | 73 (71–78) | 34.1 (31.8–35.5) | 19.6 (19.3–21.9) | 6.1 |
| WebKitGTK | 1,000 | React Flow | 611 | 8.6 | 5.8 | – |
| WebKitGTK | 1,000 | custom | 174 | 12.1 | 7.7 | – |
| WebKitGTK | 3,000 | React Flow | 1,556 | 3.9 | 1.9 | – |
| WebKitGTK | 3,000 | custom | 173 | 7.3 | 3.3 | – |

Chromium figures come from three runs. WebKitGTK without the minimap ran once; its two runs with the minimap show the same ordering.

- **Pan and drag:** in Chromium both engines hold 60 fps at every size with culling on. WebKitGTK pans at 17–19 fps for React Flow and 22 fps for the custom engine.
- **WebKitGTK drag numbers are not comparable.** Under Xvfb its frame callbacks are not locked to a refresh rate, so a single-card drag in React Flow reports 112 fps.
- **Culling off:** React Flow falls apart (Chromium, 3,000 cards: pan 17 fps against 60, 40-card drag 8.5 fps against 27). Culling is the default either way.
- **Minimap:** React Flow's SVG minimap draws one element per card, about 3,250 extra DOM nodes at 3,000 cards. Removing it lifts Chromium zoom from 26.9 to 33.8 fps. WebKitGTK zoom stays at 3.9 fps, so the remaining gap there is React Flow's own per-frame work. The custom canvas-2D minimap costs nothing measurable.
- **Why the gap:** not profiled. The structural difference is that React Flow keeps every node, measured, in its store and filters all of them on each viewport change. The custom engine writes the transform straight to the DOM, queries a grid index, and re-renders only when the set of visible cards changes.

Full tables, every scenario and the runs with the minimap on: `node bench/summarize.mjs bench/results-matrix.jsonl` and `bench/results-nominimap.jsonl`.

Both engines render the same thing in light, dark and zoomed out. axe reports one moderate finding on each: the spike's HUD sits outside a landmark.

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
