# Graph

A force-directed graph of pages and the links between them.

- **Nodes** are pages; **edges** are `[[link]]` references.
- **Node size** grows with the page's links on screen, in and out; journal pages, once the filter lets them in, take a colour of their own; the selected node, else the page open in the active tab, is marked in the accent colour.
- **Layout**: a well-linked page pushes its neighbours further out than an unlinked one, and separate clusters stay close together instead of drifting apart.
  The layout takes the canvas's shape, tall on an upright phone and wide on a desktop window.
- **Filter bar** above the canvas: filter by tag, state, priority, presence of a due date, presence of a scheduled date, presence of incoming links, exclude templates, and exclude journal pages (pages titled `YYYY-MM-DD`).
  Filters stack as removable pills; there is no date-range or content-match filter.
  A space with no saved graph filters starts with *Exclude journal pages*; removing it is remembered per space.
  On a phone they are in a sheet behind a **Filters** button, as on Pages.
- **Local graph**: *Focus on this page* narrows the graph to the open page's 1- or 2-hop neighbourhood.
  Selecting a node re-centres the neighbourhood on it, so you can walk the graph hop by hop; nodes that stay keep their place, and *Back to "…"* returns to the page you started from.
  The count of pages the filters keep is left out meanwhile.
  *Show in graph* in the page menu (palette: *Show this page in graph*, `Ctrl+Shift+G`) opens it from the page; mode and depth are remembered per space, and a page the filters hide says so.
  Coming back to the graph shows the layout and zoom as they were left, for the session.
- **Zoom / pan** with mouse / trackpad / touch.
  One notch of the wheel zooms by a step, with `Ctrl` or without; a drag from empty canvas pans, and a drag from a node moves the node.
  A finger pans and two fingers zoom wherever they land, on a node too; a flick glides on and slows down.
  A pan or zoom keeps part of the area the graph covers in view, so it cannot be lost; zoomed far in, that part can be a gap between nodes.
  A fresh layout appears fitted to the view, and again once it settles unless you have moved it; *Fit to view* (`0`) frames every node again.
  When the window changes size or a tablet is turned, a fitted graph is fitted again, and one you have zoomed or panned keeps its zoom and what was in its middle.
- **Labels** show a page's own name: `Work/Projects/Kitchen` reads *Kitchen*, and in full once selected or in its tooltip.
  They stay the same size on screen at every zoom, with a halo in the background colour so they read over edges.
  The open page, the hovered, focused and selected nodes, and their neighbours are always labelled; other nodes are labelled once they are big enough on screen, so hubs come first and more appear as you zoom in, and a label that would overlap one already shown is hidden.
  A name stands right of its dot, or left, below or above it where the right side is cut off by the edge; the always-labelled ones also move to clear each other, and the dots where they can.
- **Select, then open**: a click or tap selects a node, which takes the accent, keeps its neighbourhood highlighted and shows its full title.
  A click or tap on empty canvas clears the selection, and so does Android's Back before it leaves the graph.
  A second click on the selected node opens it in place; Ctrl/Cmd-click or middle-click opens it in a background tab (on mobile, in place).
- **Keyboard**: one Tab enters the graph, on a node with a ring round its dot; the arrow keys move to the nearest node in that direction on screen, and typing moves to the next node whose name, or full path, starts with what was typed; the node moved to pans into view.
  Space selects, Enter opens, and Escape clears the selection; a screen reader announces the selected node.
- **Reduced motion**: the simulation honours `prefers-reduced-motion` and skips the layout animation.
