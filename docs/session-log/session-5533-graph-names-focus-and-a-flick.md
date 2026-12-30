# Session 5533 — The graph's names, focus and flick

The graph half of #8051, the lesser findings of the 1.1.2 UX review on graph and canvas; the canvas half follows in a pull request of its own.

What changed, and the choices the issue left open:

- **Names** (`graph-labels.ts`): `visibleLabels` answers a side per label. A pinned name (hovered, focused, selected, open page, their neighbours) takes the first of right, left, below, above that clears the names before it; any other name only leaves the right side when the canvas would cut it there. That also ends the cut names on a phone, so the fit does not have to make room for names and stays as large as it was.
- **Focus**: the ring is CSS on the dot (`controls.css`), so it shows on keyboard focus only. The drawing gives up its tab stop while it has nodes.
- **Opening**: a node is hidden until its first position is drawn, and a view never moved before is fitted at once instead of easing in from the unzoomed place.
- **Panning**: `keepInSight` is the zoom's `constrain`. The first two rules tried were wrong: a strip of the nodes' box can be an empty corner of it, and "one node in view" makes a pan jump over a gap wider than the canvas. Half the box, or half the canvas, each way is smooth and always shows some of the graph.
- **Flick** (`pan-glide.ts`, for the canvas too): a finger's pan glides on, a mouse's does not. d3's zoom interpolation dips out and back in on the way between two places at one zoom, so the helper swaps it for a straight line there.
- **Android's Back** clears a selected node first, as it ends every other selection.
- **Count**: left out while the local graph is shown, where it told of pages that are not drawn.
- A space with journal days only says so, and blames no filter.

Checked: the unit and component tests of the graph, its browser specs on the real commands, and pictures at desktop and phone size.
