# Session 4602 — the zoom buttons keep their own tap areas on touch

A review note on the canvas (#7228): on a coarse pointer an icon button is 36 px with a 44 px `touch-hit-area`, and `touch-hit-area` asks for 8 px between such neighbours. The canvas's zoom cluster had `coarse:gap-2`, but the image lightbox and the diagram viewer kept `gap-1`, so each button's tap area overlapped its neighbour's and a tap near an edge could press the wrong button. The cluster's own layout (`flex flex-col gap-1 coarse:gap-2`) now lives in `ZoomControls`, and the three callers pass only where it sits.

The diagram viewer's touch test and a new lightbox touch test check each button's 44 px box with `expect44`, after zooming once so no button is disabled (a disabled button takes no pointer events, so the probe would hit something else). The lightbox test uses the 310 px app icon as its image: the lightbox is only as tall as its image, and the spec's 120 px PNG is shorter than the cluster.

Ran: the lightbox, diagram-legibility and canvas-render specs (38 passed), the rendering and canvas vitest suites (208 passed), typecheck, oxlint, oxfmt, the e2e tag test. Both new tests were red on the old layout at `expect44`, and removing `coarse:gap-2` from `ZoomControls` reddens all three surfaces' tap-area tests.
