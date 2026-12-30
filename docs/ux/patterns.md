# Conventional patterns

- **Button hierarchy.**
  `outline` for the primary action.
  `ghost` for secondary / icon-only.
  A `destructive` (red) button only for what nothing in the app brings back, such as deleting from the Trash, or only with another device in hand, such as Unpair; used for more, it teaches the user to ignore the colour.
  In a menu the row that deletes is always red, last and below a line, so the hand does not land on it: there the colour marks the row among the others, not the loss.
  A dialog that asks first follows four rules:
  1. The title asks the question and names the thing: *Move “Trip ideas” to the Trash?*
  2. The text says only what the title does not, normally whether it can be undone.
     There is no text when there is nothing to add.
  3. The buttons are *Cancel* and the title's verb (*Move to Trash*), never *Yes* or *No*.
  4. Red only where `destructive` above allows it.
- **Icons.**
  Lucide only.
  One icon per action across the app (e.g., `Trash2` is delete everywhere — never `X` or `MinusCircle`).
  In ghost and outline buttons and sidebar nav rows, icons take `--icon`: their parent's ink in Light, Dark and high contrast, an ink of the look's own in Spore print, Fly agaric and Foxfire, the palette accent in the alternate themes, and the picked *Accent* in any (3:1 on the page, hover, sidebar and active-row fills).
  A text color on the button, or any `text-*` class on the icon, keeps its own color, so semantic icons (delete, star, status) never pick up the tint; a text size or alignment on the button does not.
- **The bar for picked rows** (`SelectionBar`).
  It floats at the foot of the pane, so no row moves as it comes and goes; the scroller's foot grows by its height (`--phone-nav-h`), so the last row still scrolls clear, and toasts stand above it.
  Its last button is the ✕ that ends the selection, *Clear selection*, in every list.
- **Toasts.**
  A toast answers what the user just did, or says what they must know now.
  A change the user can already see where they are looking needs none; one that is off-screen, invisible (clipboard, a saved file), destructive or undoable does.
  Ongoing state (syncing, offline, last synced) belongs to its status indicator, never a toast (#6870).
  A toast that can recur passes a fixed `id`, so a burst updates one toast, and names one item or counts several, never lists them.
  It covers neither the line being written nor the toolbar over the keyboard: `Toaster`'s `onShown` scrolls the caret clear (`uncoverCursor`).
  Use `notify()` (wraps sonner) — never call sonner directly.
  Standard durations are defined in `src/lib/notify.ts` (short for ops feedback, longer for Undo / warnings).
  A message with *Undo* is raised with `offerUndo` (`src/hooks/undo-message.ts`), or `notify.undo` for a change that is no op: it names the one thing (`shownText`) or counts several, stays 8 seconds, and goes once its change is undone.
  Partial-failure operations show a `Retry` action: `notify.error(msg, { action: { label: t('action.retry'), onClick: ... } })`.
- **Confirmation dialogs.**
  Always Radix `AlertDialog` (via `ConfirmDialog`).
  Never a custom `<div>` — focus trap + Escape handling must work.
  A red dialog focuses Cancel first, any other its confirm button.
  Its wording and colour follow the four rules under *Button hierarchy*.
- **Mobile dialog swap.**
  `useDialogOrSheet` renders dialogs as bottom Sheets on phones (`usePhoneLayout`), same `open` / `onOpenChange` API.
  AlertDialog auto-closes on action; Sheet needs explicit `onOpenChange(false)`.
- **Empty / loading / error.**
  One empty pattern, `EmptyState`: icon, title, optional description and action (`compact` inside a panel).
  `picture` names the screen where a look has a drawing for it (`LOOKS`), which then takes the icon's place.
  It lays out the action's row itself, so the button takes no margin.
  Empty states need a meaningful CTA.
  Loading shows a skeleton or spinner, never a blank screen, with `aria-busy="true"` on the container.
  A skeleton shows only once the content is `--duration-normal` late (`appear-late`), so a fast view flashes none.
  Error states must include a way to retry or recover.
  A load failure is reported once: a list that shows it inline (`ListViewState`'s alert, above any rows it keeps), and a page (`PageLoadGate`), raises no toast for it.
- **Filter UI.**
  `FilterBar` with `FilterPill`s, and a dropdown sort.
  A touch phone gives a view one row of controls: Pages, Search and Graph put their filters and their switches in a `FiltersSheet` (#7609), whose button counts the ones that are on.
  The filters the user added also show as removable chips on one line under the row (`FilterBar`'s `line`), which scrolls sideways and is absent without one.
- **Inline tokens.**
  A page link and a URL look alike: text in the link colour (`--color-link`, a block reference's hue) with its underline, at the weight of the text around it; only a URL's ↗ tells them apart, as it leaves the app.
  A block reference is a tinted chip in the same hue, as it shows another block's text; a tag is a muted pill, a label rather than a link; the link that lists a row in Incoming links wears a hairline outline (`ref-chip-anchor`).
  Each has a `deleted` variant.
- **Scroll areas.**
  Use the `ScrollArea` primitive for any scroller that needs styled scrollbars on touch (coarse pointers get a thicker thumb).
  A view that is one long list uses `ViewListScrollArea` in a `flex flex-1 flex-col` view: the list takes the room the rest of the view leaves and is the only thing that scrolls.
  Never cap such a list with a number of pixels.
  With a mouse the page's own scrollbar is 10 px wide and stands in the pane's margin (`controls.css`), so the text keeps its place under the header, which is outside the scroller.
- **Overlays go through the Radix primitives** in `src/components/ui/` (`Popover`, `Dialog`, `Tooltip`, …), never a hand-rolled one.
  `@floating-ui/dom` (`computePosition` + `offset() + flip() + shift()`) is for DOM created outside React, such as the editor's suggestion popups (`src/editor/suggestion-renderer.ts`); never hand-roll coordinate math.
