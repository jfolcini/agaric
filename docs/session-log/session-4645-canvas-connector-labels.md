# Session 4645 — connector labels on a canvas

Slice 10 of the canvas plan (#7214). A connector can carry a short label, typed in place and shown at its midpoint.

**Labelling.**
- A double-click on a connector or on its chip, or *Label* in the connector toolbar, opens a field at the curve's midpoint.
- `Enter` or a blur saves through the toolbar's restyle path (`restyleEdge`, now shared): one `set_canvas_properties` call and one undo step. A refused save rolls back and toasts its own message.
- `Esc` cancels. The text is trimmed, a blank label removes the `label` member, and `maxLength` keeps it within the 200-character rule.
- While the field is open, the canvas keys (Delete, Backspace, N, the arrows, Ctrl+A) stay in it, and the connector toolbar hides.
- An Enter or Esc that confirms or cancels an IME candidate is the IME's. That includes WebKit's confirming Enter, which comes after `compositionend` with `keyCode` 229, as `use-block-keyboard` already handles.

**The chip.** An opaque one-line chip at the midpoint (`connectorMidpoint`, t = 0.5), truncated, with the full label on hover. It hides in the far tier, while an open field stays at least 100 % on screen. A press on a chip acts on its connector.

**Sync.** A field whose connector is deleted elsewhere closes, and the focus goes back to the canvas.

**Touch.** A double tap opens nothing; the board is view-only on touch until slice 13.

**What review found:**
- the field outlived a connector deleted by sync, kept the toolbar hidden for the visit, and came back by itself, taking focus, when the connector returned;
- a redundant `next !== prior` check, deleted;
- WebKit's IME-confirm Enter saved and closed the field (non-blocking; fixed here).

**Rebased onto slice 4's keyboard half** (#7273): the gestures take both the announcer and the label opener, and a click on a label selects its connector through the announcer.

**Ran:**
- typecheck, lint, oxfmt, and prek at both stages;
- vitest over the canvas and i18n suites;
- on the bridge: `canvas-connector-style`, `canvas-connect`, `canvas-create`, `canvas-edit`, `canvas-move`, `canvas-resize` and `canvas-style`; on the mock, `canvas-render`;
- after the rebase onto #7273: typecheck, vitest over the canvas and i18n suites, and on the bridge `canvas-connector-style` and `canvas-keyboard`.

**Shown red:** WebKit's `keyCode` 229 guard. With the clause removed, the field closes on the confirming Enter, and the new case fails at its first query for the field.
