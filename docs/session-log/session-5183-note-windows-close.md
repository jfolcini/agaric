# Session 5183 — Windows opened from a note close with their animation

Follow-up to #7606, asked for after its last part.

**Decisions.**

- `/meeting`, the query builder, the emoji picker, *Move to page* and *Block history* (in Blocks and Page view) are mounted in `LazyOverlay`, as the windows of `App` are. What each was opened for is null once it closes, so `useLast` keeps it until the exit has ended.
- The emoji picker and *Move to page* leave the block open under them, so they give the focus back as they close, not once they have left: the next key goes into the block.
- An overlay marked `data-editor-portal` keeps the block open while it shows. One that is leaving still shows, so `focusStaysInEditor` leaves a closed one out: else a click on empty space in that time left the block open with nowhere to type.
- The property drawer, the voice recorder and the date picker still go at once. They were not asked for, and the drawer's fields save when they lose the focus, which a closing drawer would take from them.
- Ctrl+Enter still shows its check mark at once.

**Tests.** `e2e/windows-close.spec.ts` holds the exit of each window, runs a dialog and a sheet of a note with *Animations: Off* and with reduced motion, and types into the block while a window is leaving.
