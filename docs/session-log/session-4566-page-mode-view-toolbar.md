# Session 4566 — page mode's formatting toolbar in the view's slot

The maintainer asked for page mode's toolbar to move: block mode's placement looks better and takes less height. Page mode (#5691) drew `FormattingToolbar` sticky at the top of its document frame, always on desktop and only while editing on touch. It now publishes the bar through `useViewToolbar` (#6562) into `ViewToolbarSlot`, where block mode's shows.

**What changed**

- `PageToolbar` (`page-toolbar.tsx`) renders nothing itself: it calls `useViewToolbar` with the bar and an `onBlur`, and `PageModeEditor` mounts it only while `editing`. The bus registration, the touch block-menu button, indent and outdent, the `TIPS` override and `onTurnIntoCode` are unchanged.
- `editing` now applies on desktop too. It turns on with focus anywhere in the document's box (`SURFACE` and the text in it) and off through one `leave(related)` that the document's `onBlur` and the slot's `onBlur` share. `leave` keeps block mode's rule (`focusStaysInEditor` with the surface as the wrapper): the bar's root and its popovers carry `data-editor-portal`, and the slot is excluded from the "a visible overlay holds the edit" scan. Escape leaves the focus on the surface and keeps the bar; a click outside ends it. The footer's *Edit as Markdown* is outside the surface, so focusing it ends the edit.
- The bar uses block mode's classes, now one constant (`VIEW_TOOLBAR_CLASS`, `view-toolbar.tsx`). The touch scroll margins find the pinned bar by `.formatting-toolbar[data-pinned]`, as the roving editor does, since the bar is no longer inside the frame.
- `App.tsx`'s `room` already covered page mode: it keys on the view (`page-editor`, `journal`), not on the mode. Only one bar at a time: page mode replaces the page's `BlockTree`, `takeCursor` clears block mode's focus before page mode mounts, and the slot's last-owner rule handles the rest. The journal's week and stream views stay in block mode, and its day uses the same `PageModeEditor`.

**Traps**

- The view's `room` decides whether the bar *covers* the first line, not whether showing it moves text: the bar is absolutely positioned. A test that only compares the first line's top stays green with `room={false}`. The new e2e test checks both (the strip's bottom against the frame's top too), with the view scrolled to the top first. The switch to page mode keeps the scroll place, a journal day set up in block mode is scrolled a few pixels, and the sticky bar covers whatever scrolls under it, in either mode.
- Keyboard access needed no code. Nothing tabbable sits between the slot and the document, so with *Tab indents blocks* off, native Shift+Tab from the text reaches the bar's tab stop and Tab comes back. A page titled `tag/…` puts `TagPageLink` in between. A `focusViewToolbar` Shift+Tab path and an `aria-controls` prop were written for that case, then removed as speculative.
- The Format popover keeps the focus in the editor (`onOpenAutoFocus` prevented), so a Bold click never blurs the document. The page-mode wiring a bar click can break is the block command bus, so the e2e test presses the task button as well as Bold.

**Tests**

- vitest: `page-toolbar.test.tsx` renders the slot; `PageModeEditor.test.tsx` gains "shows the toolbar in the view slot while the document is edited, through the bar", on desktop and touch.
- Playwright (`sticky-toolbar.spec.ts`, mock lane): on a page and on a journal day, the bar is in `[data-view-toolbar]` and not in the frame, focusing moves the first line by 0 px, and the strip covers none of the frame. Bold and the task button act and are saved, with the focus kept. The bar goes after Escape and a click outside. After Ctrl+E back to blocks the bar is block mode's (`aria-controls="editor-<id>"`), and it goes with block mode's Escape. Shift+Tab and Tab cross between the text and the bar. On a phone the bar is pinned from the slot and a tap moves no text. Each was shown red by breaking the code it covers. `page-mode-toolbar.spec.ts` (bridge) now focuses the document before looking for the bar.
- Ran: `npm run typecheck`; vitest over the touched files; the mock-lane page-mode and toolbar specs; the bridge-lane page-mode specs against the main checkout's `bridge` binary.
