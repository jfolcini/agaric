# Accessibility

- **ARIA roles.**
  Tables intentionally lack `role="grid"`.
  Every custom interactive element needs a `role` + `aria-label`.
- **Announcer.**
  `announce()` (in `src/lib/announcer.ts`) writes to a singleton `role="status" aria-live="polite"` region.
  Identical strings within 500 ms are coalesced.
  Pass i18n keys, not English.
  Use the double-RAF pattern when announcing post-state-change.
  Never beside a toast for the same event: sonner's toaster is itself a polite live region, so the user would hear it twice.
- **Focus management.**
  Radix dialogs / sheets / popovers trap focus automatically.
  Lists with multiple items use roving tabindex via `useListKeyboardNavigation`.
  `Dialog`, `Sheet` and `AlertDialog` content gives the focus back to what had it, the block being written with its caret included (`src/hooks/useReturnFocus.ts`), so a call site adds nothing. One whose focus belongs elsewhere prevents the event in `onCloseAutoFocus`. An overlay of its own making calls `rememberFocus()` as it opens.
  A list whose rows hold a button that takes its row away, as *Restore* or a chip's × does, puts `useFocusNear(rowSelector)` on the list: after a key, the same button of the row now in that place gets the focus. A list that draws only the rows in view also says which rows it holds. One whose rows take the focus themselves uses `useKeepListFocus`.
  A button that is on every row says which row in its name: *Restore Old draft*, not *Restore*. A button whose name is its value, as a task's date, needs none.
  Auto-focus the first input on dialog open.
- **One focus ring.**
  Every focusable element, a bare `<button>`, a `tabIndex` row or a `role="link"` span included, draws `focus-ring-visible`: a 3 px outline of opaque `--ring` (each theme's `--primary`) 2 px off the control, the gap transparent so the ring stays apart from a control filled with the same ink (#7155).
  The browser's own outline is thinner and differs by engine.
  An underline tab (`Tabs`) draws it round the rounded shape behind its label, which is also the mouse's fill.
  A variant or `aria-invalid` never tints the ring: a destructive button or an invalid field keeps it, and the field's red border says invalid (a ring at 20% alpha fell under 3:1).
  A focusable inside a box that clips (`truncate`, a scroller), a menu row or a list row draws it inside (`focus-visible:-outline-offset-3`), or takes 5 px of padding back with a negative margin, so the ring is not cut (#7040).
  A list that names its current row (`aria-activedescendant`) draws no ring of its own: the row has it.
  A journal mode or another tab (`Tabs`), and the row a menu opens on, draw none after a click, which Chromium would ring when a text field had the focus before (`<html data-pointer>`).
  A touch device draws no ring until a hardware keyboard has shown itself (`bare-touch`, `<html data-keyboard>`); a text field keeps its `--ring` border.
- **Editor blur boundary contract.**
  Any overlay anchored from inside the editor (popover, picker, calendar, drawer, context menu) must set `data-editor-portal=""` on its outermost portal node.
  `useEditorBlur` reads this attribute to know whether the focus shift should trigger an editor unmount.
  If you create a new overlay and it closes the editor on click, you forgot this attribute.
- **Reduced motion.**
  A global CSS rule zeros every `transition`/`animation` and sets `scroll-behavior: auto` under `prefers-reduced-motion: reduce`.
  Hooks that orchestrate motion via JS (`useScrollToFocus`, `useAutoScrollOnDrag`, d3-force loops, `requestAnimationFrame` patterns) **must** call `shouldReduceMotion()` (`src/lib/preferences.ts`) themselves — the CSS rule does not cover them, and the resolver also honours the app's own Animations preference (`off` / `full` override the OS query).
- **`data-slot` for styling, `data-testid` for tests.**
  Never both on the same element.
