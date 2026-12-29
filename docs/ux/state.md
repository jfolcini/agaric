# State, undo, optimism, multi-select

- **Zustand stores under `src/stores/`** — one store per concern, plus per-page stores via the factory + React context pattern (each `PageEditor` instance gets its own block / undo state — see how `BlockTree` consumes them).
  Always select individual slices (`useStore(s => s.slice)`); destructuring re-renders on every change.
- **`useStore.getState()` inside async callbacks is intentional.**
  It reads fresh state instead of the closure snapshot.
  Don't "fix" it to a hook-call.
- **Two-tier undo/redo.**
  In-editor (ProseMirror history, scoped to one edit session).
  Page-level (`UndoStore` over the op log, reversed by `agaric-engine/src/reverse/`).
  The page-level undo keeps to one visit (`visitStart`, set when the page's first store mounts) and coalesces ops within `UNDO_GROUP_WINDOW_MS` (`src/lib/constants.ts`); the redo stack is capped at `MAX_REDO_STACK` (`src/stores/undo.ts`).
- **Optimistic updates pattern.**
  Capture `previousContent`, apply optimistic write, await IPC, on rejection restore previous + `toast.error()`.
  Never leave the UI in a state that diverges from the backend.
- **Multi-select.**
  `Ctrl/Cmd+click` toggles, `Shift+click` extends, `Ctrl+A` selects all visible.
  On touch the block menu's *Select* starts one; every row then shows its checkbox and a tap anywhere on it ticks it.
  The one block `Escape` leaves selected starts none: on a phone or tablet with a keyboard the next tap still edits (`selectIsPicking`).
  A change keeps the selection; `Escape`, the bar's ✕, a click elsewhere in the view, a delete or a move ends it.
  A selected block shows only its checked selection checkbox in the gutter, centred on its first line; the row draws no highlight of its own (#7165).
  Batch operations must filter out descendants of already-selected ancestors to avoid double-deletes.
  Batches run one after the other (`inTurn` in `use-block-multi-select.ts`); what takes the blocks away waits for them.
- **Multi-select drag = contiguous-run drop.**
  Dragging a multi-selection moves the whole selection as ONE contiguous run, in document order, spliced among the target parent's non-selected children (`move_blocks_batch` remove-then-splice).
  `newIndex` is the run's base position over the non-moving siblings, not a per-block slot.
