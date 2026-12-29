<!-- markdownlint-disable MD060 -->
# Agaric UX Baseline

Rules and conventions for building UI in this project.
Agent-targeted: every section answers "what do I need to know at point of edit?".
Self-contained.
Companion to `docs/UI-MAP.md` (vocabulary + surface tree) and `AGENTS.md § Frontend Development Guidelines` (architectural invariants).

## Quickstart

Three rules dominate everything below:

1. **Tokens, not literals.**
   Colours go through OKLCH semantic tokens in `src/index.css`.
   Durations and easings go through `--duration-*` / `--ease-*`.
   No `text-gray-500`, no `200ms`.
2. **i18n everything.**
   Every user-visible string passes through `t()` — including toast text, `aria-label`, empty states, and `announce()` calls.
   Keys live in `src/lib/i18n/{namespace}.ts`.
3. **44 px touch floor.**
   Every interactive element takes a 44 px target on a coarse pointer.
   A ghost or link icon button paints it: it fills only on hover, and the phone header and toolbars are laid out on its box.
   A text input, a framed icon button, every text button size, a select trigger and a segmented toggle paint one 36 px height on a coarse pointer, as on desktop by default, a switch a 24 px track, and a chip or a chip's × its desktop size, and each but the input gets the rest from `touch-hit-area`, an invisible 44 px box centred on it: a row of 44 px slabs around 14 px labels looked bloated, and buttons of three heights looked noisy (#7040, #7165).
   An input can carry no hit area, so on touch it gives up 8 px of tap height to line up with the buttons beside it.
   A hand-built control that paints its whole target takes `touch-target` (`min-height` and `min-width` of `--touch-target` on a coarse pointer), or `coarse:min-h-(--touch-target)` for the height alone.
   Neighbours narrower than 44 px keep 8 px apart, or their hit areas overlap and a tap at one's edge lands on the other; a crowded touch row gets a hit-test spec (`e2e/filter-bar-layout.spec.ts`, "each control takes the taps on its own face").
   On a fine pointer text buttons come in three heights, `xs` 28, `sm` 32 and `default` 36 px; a call site does not set its own.
   Enforced in `Button`, `Input`, `SelectTrigger`, `Switch` and `ToggleGroup`.
   The `max-sm:` divergence on inline indicators is documented in `docs/UI-MAP.md` § Mobile/a11y.
   Chips inside block text keep their drawn size, where a taller hit area would take taps and caret placement from the lines above and below; a tag chip in a list row reaches 44 px in height through `touch-hit-area`, laid under the row's own text and chips so that where the text wraps, a tap on another line reaches that line (#6532).
   The date chip and the calendar button under a task's title are the exception to the 44 px height, decided by the maintainer on 2026-12-22: 44 px wide, but 32 px tall and downwards only (`touch-hit-below`). Centred, or any taller, they took the taps on the title above or on the next row's.

Source layout:

| Where                          | What lives there                                                                                                |
| --- | --- |
| `src/components/ui/`           | shadcn-style primitives. Check here first before building anything new.                                         |
| `src/components/`              | Domain components.                                                                                              |
| `src/components/<Feature>/`    | Per-feature sub-component directories (e.g. `FormattingToolbar/`, `properties/PropertyRowEditor/`, `settings/SpacesTab/`).  |
| `src/editor/`                  | TipTap extensions, nodes, marks, plugins.                                                                       |
| `src/hooks/`                   | Reusable hooks. Slash-command logic lives under `src/components/block-tree/use-block-slash-commands/`.                             |
| `src/stores/`                  | Zustand stores, one per concern. Per-page stores use the factory + context pattern.                             |
| `src/lib/i18n/`                | One file per namespace; export `t` via `src/lib/i18n/index.ts`.                                                 |
| `src/lib/keyboard-config/`     | Shortcut catalog (`catalog.ts`), matcher (`match.ts`), storage (`storage.ts`), TipTap binding (`tiptap.ts`).    |
| `src/lib/announcer.ts`         | `aria-live` singleton.                                                                                          |
| `src/lib/notify.ts`            | Toast wrapper around sonner.                                                                                    |

## Design tokens

Reference the token, don't reinvent the value.
The tokens themselves are defined in `src/index.css`; the rules below say which token to use where.

- **Colour.**
  Always semantic: `bg-background / bg-card / bg-popover / bg-muted / bg-accent`, `text-foreground / text-muted-foreground`, `border-border / border-input`.
  Light and Dark come in four looks, Spore print (the default), Plain, Fly agaric and Foxfire, so judge a colour in each.
  Fly agaric's sidebar is dark red in light too: `src/index.css` gives what stands on it tokens of its own, so use the same tokens there as anywhere.
  A priority is `<Badge tone="priority">`, a due date a `DateChip`, a task's state its checkbox.
  A message box is an `Alert` (`src/components/ui/alert.tsx`); it and the callouts in a note use the `--alert-{tip,note,info,warning,error}` token families.
- **Typography.**
  A page's and a day's title use `text-title`, which takes face, size and weight from the look; other headings use the Tailwind size utilities (`text-2xl`, `text-3xl`, …) backed by the `--text-*` tokens.
  Responsive shrink is handled by the tokens themselves, not by a per-element utility: under 768 px (`@media (width < 48rem)`, the phone rule's width) the `--text-2xl` and `--text-3xl` variables are redefined one step smaller (`src/index.css`), so any element using those sizes shrinks automatically in a window that narrow — no markup change needed.
  The interface relies on `font-sans`, code on `font-mono`, and note text on `font-note` (`text-block-sm` includes it), which follows *Note typeface* and, until one is picked, the look.
  The `text-base → md:text-sm` pattern on inputs prevents iOS zoom on focus.
- **Radius.**
  `rounded-sm / rounded-md / rounded-lg / rounded-xl` — match the surrounding context, don't introduce new radii; bare `rounded` is the same 4 px as `rounded-sm`, so use `rounded-sm`.
  Radius is a prominence tier (#1010): `sm` for small inline items (chips, badges, kbd, inline code, highlights, link chips, skeleton lines) and concentric inner items (select/command rows, swatches), `md` for tight/transient floating surfaces (popover, select, command, tooltip, dropdown/context menus, combobox), `lg` for in-flow cards (the default resting surface), `xl` for modals (dialog, alert-dialog).
  A sheet runs to the screen's edges and stays square, its bottom form included (#7040).
  A contained card must never read rounder than the modal over it.
  Radius stays subtle: anything carrying text (button, input, chip, badge, filter pill, toggle, segmented control, row) takes `sm` (chips and badges, through `Badge`) or `md` (controls), never `rounded-full`; full rounding is only for things round by nature (dots, swatches, avatars, the switch, spinners, progress and scrollbar thumbs, the bottom bar's capture button, icon-only buttons floating over media).
  A border is one width all round: a side drawn thicker in the same colour reads as a glitch, not emphasis.
  Emphasis on one side is an accent bar, a border in its own colour with no border on the other sides, as callouts and embeds have, and that side's corners are square: a radius there bends the bar into a tapered crescent.
- **Elevation.**
  Shadow is a prominence tier (#1010): `shadow-(--shadow-resting)` for in-flow cards, `shadow-(--shadow-floating)` for tight/transient floating surfaces (popover, select, command, tooltip, dropdown/context menus, combobox), `shadow-(--shadow-overlay)` for modals that float above everything (dialog, alert-dialog, sheet).
  Use the semantic tier tokens, never raw `shadow-sm / shadow-md / shadow-lg`; the per-theme `--elevation-*` values let dark mode soften shadows.
- **Animation.**
  `var(--duration-fast | --duration-normal | --duration-moderate)` for durations, and `--duration-icon` for a button icon's move; `var(--ease-out | --ease-in-out)` for easings.
  Reduced-motion overrides apply globally.
  The `duration-*` classes also time an overlay's `animate-in` / `animate-out`, and a bare `transition-*` or `animate-in` without one takes `--duration-normal` (and a `transition-*` without a curve `--ease-out`), so the Animations setting reaches all of them.
  An overlay leaves with its `animate-out` only if it is still mounted then: give it its `open`, and mount one that is lazy in `LazyOverlay` (`src/components/common/LazyOverlay.tsx`), never as `{open && <Overlay />}`. One opened for something (a block's id) keeps it with `useLast` while it leaves.
- **Indent width.**
  `var(--indent-width)` — narrower in a phone's window (under `md`, the phone rule's width).
  JS DnD calculations multiply by this CSS variable, not a literal.
- **One left edge.**
  A page's title, its blocks' first glyph (text or a task's checkbox), Add block and its section headings start one x. What leads a block (the grip, the chevron) hangs left of that edge (`--block-hang`), except a top-level parent's chevron on a phone, which ends its row: the margin there is too narrow for a 44 px target.
  The box around what is edited holds them: block mode's editing row (`SortableBlock`'s frame) starts where its grip does, as page mode's frame does, so both modes draw one width from one left edge.
  A column that holds an outline takes `outline-column` so the pane keeps room for it.
  The sections under it (*Tasks*, *Completed*, the references) keep two edges: what leads a line (a chevron, the first tab, a group's name, a checkbox) starts the column's edge, and what it leads (a section's name, a task's text) starts where a task's text does in the notes (`--block-task-shift`).
  A row's tint and a scroll area hang 12 px past both sides of the column (`-mx-3`), so text, hairlines and page names keep to it (`OUTLINE_ROW_CLASS`).
- **Block content follows its direction; the chrome stays left to right.**
  A block's content root carries `dir="auto"`, so its content mirrors in an Arabic or Hebrew block: CSS for block content uses logical properties (`ps-`, `me-`, `border-s`, `rounded-e`, `text-start`, `inset-inline-start`), never `left` / `right`, and a control placed in JS beside block content (the table handles) reads its element's computed `direction`.
  Code takes `dir="ltr"`, and a chip `dir="auto"`, so its label does not decide the block's direction.
  The task checkbox, metadata chips and gutter sit outside the content root.
  Each paragraph still runs and aligns in its own direction (`unicode-bidi: plaintext`, `index.css`).
  A row that shows block text (search, the palette, the references, the agenda) puts `bidi-plaintext` on the box that holds and truncates it, so Arabic or Hebrew mixed with English reads in order and a truncated line keeps its start.
- **Headings fold their sections.**
  A heading with something to fold carries a parent's chevron, in the same place.
  Its fold hides its children, then the blocks after it at its depth up to the next heading of the same or a higher level, never past its parent's end (`src/lib/section-fold.ts`).
  It is a block fold like any other, per page and device, so the folds inside a folded section come back as they were.

## Touch & responsive

- **One phone rule.**
  `usePhoneLayout` is true in a window under 768 px wide, or on a touch screen under 500 px tall (a phone in landscape; the screen's height, since the soft keyboard shrinks the viewport on Android).
  It picks every phone surface: bottom sheet or dialog, bottom sheet or popover for a popover holding a field (`Popover`'s `sheetTitle`; a `DateField` in a form that is a sheet itself takes `inSheet` and stays a popover, so no second sheet covers the first), menu sheet or dropdown, the drawer and, with `useIsTouch`, the phone header and the bottom bar, so a narrow mouse window keeps its tab bar, its shortcuts and every view in the drawer.
  `useIsMobile` (width alone) only decides how much fits on a row; a touch-only affordance (hit areas, the pinned toolbar, a long press) keys on `useIsTouch` alone.
  Both hooks read their value on first render, so no frame of desktop layout precedes the switch.
- **The platform decides touch** (`detectTouch`, `src/lib/touch.ts`).
  The desktop Tauri app is never touch, since WebKitGTK reports a coarse pointer for a mouse (#1236); the Android app always is; a plain browser is when its pointer is coarse and it has touch points.
  `useIsTouch` returns it, and CSS reads the same answer through `<html data-touch>` and the `coarse` variant (`coarse:` in a class, `@variant coarse` in `index.css`).
  Use it, not `@media (pointer: coarse)`.
  The touch measurements are tokens in `index.css`, each named once: `--touch-target` (44 px, as `coarse:min-h-(--touch-target)`), `--phone-header-h` (the phone header, where a bottom sheet stops) and `--phone-nav-h` (what the bottom bar takes of the screen's foot; 0 where there is none).
- **The phone's top bar** (`AppHeader` in `App.tsx`, #7609) names the view, or holds the journal's controls.
  A view adds its own controls through `HeaderBar`, a portal into the bar's `HeaderBarSlot`: a journal day its bookmark and ⋮, an open page also its name while its title is off the screen.
  A page reached from somewhere has Back in the menu button's place (`PhoneBackButton`); the two never stand side by side.
  The journal's targets stand edge to edge, and what gives way goes in this order: under 412 px a week over two months shows numeric dates (9/28–10/4), under 400 px the bookmark moves into ⋮, under 380 px the mode loses its ▾, under 360 px the two arrows are 36 px wide, the one exception to the 44 px floor, the date is 12 px, and a week shows its days alone.
  A week over two years is numeric on every phone.
  *Today* never goes.
  On a phone on its side the bar hides while a block is typed in.
- **One place for a page's bookmark and ⋮** (`PageBar`, #7610).
  They stand beside the title, or in the top bar while the title is off the screen, never in both.
  A change of place mounts them anew, so it waits while their menu is open or the keyboard is on them.
- **The bottom bar** (`PhoneNavBar`, #7609) has Journal, Agenda, Capture, Pages and Search on a touch phone.
  The app's scroller pads its foot by `--phone-nav-h`, whether the bar shows or hides, so a view's last line clears it and nothing moves as it comes and goes; a list with a height of its own subtracts the same token.
  It hides while a text field has focus and while a toolbar is pinned at the foot: a bar pinned there calls `usePinToolbar`, and two never share the place.
  A selection's actions (`BatchActionToolbar`) take its place on a phone and set the token to their own height; the bar of selected blocks (`BlockBatchActionMenu`) is pinned there under its list.
  Tapping the lit cell scrolls the view to its top.
  On a phone on its side it is 48 px of icons that slides away on a scroll down.
- **`100dvh`, not `100vh`.**
  Mobile chrome makes `100vh` taller than the visible area.
- **Safe-area insets** matter on mobile — use them for any bottom-pinned element, and read `var(--safe-area-bottom)` rather than `env(safe-area-inset-bottom)` directly.
  `index.css` declares the four `--safe-area-*` variables with `env()` as their fallback, so going through the variable keeps one definition site; on Android the webview is inset natively (`MainActivity.kt`) and `env()` is legitimately `0px`.
- **DnD sensors split by pointer type.**
  Desktop = `PointerSensor`, distance threshold (start drag immediately on a few pixels of movement).
  Touch = `TouchSensor` on the whole block row, delay threshold (400 ms hold) — otherwise every scroll gesture would start a drag.
- **A day that takes a dragged task** is a `data-drop-date` element with `DROP_DAY_CLASS` (`src/hooks/useDropDay.ts`), inside a `RescheduleDragSourceProvider`.
  In a virtual list, `DropDayBoxes` draws the days behind the rows. `useDropHold` marks what a task opens or turns by staying on it, as the calendar button.
  The day is looked up under the pointer, so whatever follows the pointer is `pointer-events-none`.
- **One touch hold.**
  `useBlockTouchLongPress` (`src/components/block-tree/use-block-touch-long-press.ts`) owns the delay + move-tolerance constants the sensor shares: hold, then drag to move or let go for the block menu.
  A task row with a menu does the same through `NewTabTarget`.
  In the mounted editor's text, or a field in a row, a hold is the system's, which selects a word.
- **A row swipes only for a touch that is its own.**
  Something in a block that takes a sideways drag keeps the finger: a scroller wider than its box, or `touch-action: none` (`takesSidewaysDrag`, `src/lib/touch-press.ts`), so a new grip or slider sets `touch-none`.
- **A finger pulls a sheet away** (`useSheetPull`, in `SheetContent`): a bottom sheet down, the drawer to the left, closed past a third of its size or by a flick.
  Content that is scrolled down, or takes the drag itself, keeps the finger; a reader's pages keep it at their top too (`overscroll-y-none`); no handle is drawn.
  An `onInteractOutside` that refuses a tap outside refuses the pull.
- **`onPointerDown`, never `onMouse*`.**
  Mouse events don't fire on touch.
  Toolbar/popover handlers must also `e.preventDefault()` so focus stays in the editor.
- **Mobile sidebar** = Sheet overlay only, no persistent rail — the full viewport width is content.
  The sidebar is the Sheet where `usePhoneLayout` is true.
  Opened from the header hamburger (`SidebarTrigger`) or `Ctrl+B`, never a left-edge swipe (Android's gesture Back); closed by the collapse toggle in its header or a pull to the left.
  Distinct from desktop's `SidebarRail` (resize handle).
  A narrow mouse window's holds the daily surfaces and a lower group (New page, Journal, Agenda, Pages, Search, Tags, Bookmarks, then Graph and Trash, Sync, Settings; Agenda opens the journal in agenda mode); a touch phone's leaves out the four the bottom bar has; the other views open from the Pages header or the Trash.
  Sheet auto-closes on nav-item tap.

## Accessibility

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
  Focus must be restored after a modal closes.
  Auto-focus the first input on dialog open.
- **One focus ring.**
  Every focusable element, a bare `<button>`, a `tabIndex` row or a `role="link"` span included, draws `focus-ring-visible`: a 3 px outline of opaque `--ring` (each theme's `--primary`) 2 px off the control, the gap transparent so the ring stays apart from a control filled with the same ink (#7155).
  The browser's own outline is thinner and differs by engine.
  A variant or `aria-invalid` never tints the ring: a destructive button or an invalid field keeps it, and the field's red border says invalid (a ring at 20% alpha fell under 3:1).
  A focusable inside a box that clips (`truncate`, a scroller), a menu row or a list row draws it inside (`focus-visible:-outline-offset-3`), or takes 5 px of padding back with a negative margin, so the ring is not cut (#7040).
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

## Keyboard model

Shortcut metadata lives in `src/lib/keyboard-config/catalog.ts`.
Rebindable entries are user-customisable in Settings → Keyboard and persist in localStorage with cross-tab `storage`-event sync; structural bindings and picker-trigger characters are not rebindable.
[Keyboard](features/keyboard.md) and [Pickers & Slash Menu](features/pickers-and-slash.md#the-pickers) own the current catalogs.

Representative scope rules (see [Keyboard](features/keyboard.md) for the current default-binding catalog):

- **Editor** — block split / merge, collapse, mark toggles, link insertion, and the slash menu.
  `Tab` / `Shift+Tab` indent / dedent by default; users can restore browser focus navigation in Settings → Editor, while `Ctrl+Shift+Arrow` remains available.
- **Formatting** — bold / italic / strike / code / highlight + heading levels + code block.
- **Search and navigation** — `Ctrl+F` finds within the current page, `Ctrl+Shift+F` opens the cross-page Search view, and `Ctrl+K` opens the command palette outside the editor.
  `?`, `Escape`, `Ctrl+1`-`Ctrl+9` and `Alt+1`-`Alt+9` expose shortcuts, close overlays, select tabs, and switch spaces.
- **What `Escape` does**, one thing a press, the first that applies: end a drag; close the open menu, dialog, suggestion list or link preview, or the find bar or side pane the focus is in, or *Edit as Markdown*; leave the block (it stays selected); clear the selection; zoom out; in Focus mode, close the find bar, then leave the mode.
  A new handler takes its place in that order: it returns on `defaultPrevented`, prevents the default when it acts, and yields to `isPopupOpen` (`src/lib/overlay-events.ts`).
- **Undo / redo** — `Ctrl+Z` and `Ctrl+Y` / `Ctrl+Shift+Z` use editor history while editing and page-level history when focus is outside the editor on a PageEditor view.
  The page level stops at the start of the visit to the page.
  It has one message, which names the block or counts the changes, offers the way back, and is replaced by the next press; it goes once its button would do anything else.
- **Journal** — `Alt+←` / `Alt+→` (prev / next), `Alt+T` (today).
- **List navigation** — `Home` / `End` / `PageUp` / `PageDown` + optional wrap-around via `useKeyboardNavigableList`.
  In the Agenda and the other lists of `BlockListItem` rows, a query's results and the rows of the references and of a tag's page, these keys and the arrows go on from the row whose checkbox, date or button has the focus.

Shortcuts are drawn by `Kbd` (`src/components/ui/kbd.tsx`) from the catalog's `Ctrl + Shift + F` format: one keycap per alternative, `⌘⇧F` on macOS and `Ctrl+Shift+F` elsewhere, arrows as glyphs.
A menu row's hint is muted secondary text (`tone="muted"`), not a keycap (#7155).
Keyboard-only UI (shortcut hints, picker key footers, the Keyboard settings tab, the Quick reference's key tables) shows on a fine pointer, and on a touch device only once `useKeyboardHints` has seen a hardware keyboard.
The two gestures nothing on screen shows, swiping a line and holding one, are told once, in `GestureCoachMark` (mounted by `useWelcomeGate`), once the caret has left the first line written, nothing is open over the view, no field has the focus and no line is held.
A list's cursor paints only once a key has moved it, and focus the app moves on its own (a view's primary element, a sheet's filter, the welcome dialog's button) draws no ring (`focusVisible: false`); Tab does.

To add a shortcut: append a `ShortcutBinding` entry to `catalog.ts` (`id`, `keys`, `category`, `description`, optional `condition`), wire the handler at the call site, add i18n labels under `shortcuts.*`, and add `aria-keyshortcuts` if the trigger is on a visible button.

## State, undo, optimism, multi-select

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
  A change keeps the selection; `Escape`, Android's Back, the bar's ✕, a click elsewhere in the view, a delete or a move ends it.
  A selected block shows only its checked selection checkbox in the gutter, centred on its first line; the row draws no highlight of its own (#7165).
  With none being edited, every key the block menu prints acts on the selection (`use-ticked-block-keys.ts`), and a batch is one undo step (`holdUndoWhile`).
  A selected row of Pages, Trash or History fills with `bg-accent` (`listRowVariants`' `selected`), over the hover's `bg-accent/50`.
  *Select all* on a paged list loads the rest first (`useSelectAll`); History's takes what is loaded, and its bar says so.
  Batch operations must filter out descendants of already-selected ancestors to avoid double-deletes.
  Batches run one after the other (`inTurn` in `use-block-multi-select.ts`); what takes the blocks away waits for them.
- **Multi-select drag = contiguous-run drop.**
  Dragging a multi-selection moves the whole selection as ONE contiguous run, in document order, spliced among the target parent's non-selected children (`move_blocks_batch` remove-then-splice).
  `newIndex` is the run's base position over the non-moving siblings, not a per-block slot.
  The card under the pointer is opaque and as wide as its text; where the block was stays an empty place.

## Editor architecture

- **Single roving editor — but one `Editor` per mounted `BlockTree`** (`AGENTS.md` invariant 4).
  All other blocks render via `StaticBlock` → `RichContentRenderer`.
  Focus changes unmount the editor from the previous block (after persisting markdown) and mount it in the new one.
  App-level code gets the live editor from `src/editor/active-editor.ts`, never from a module-level slot filled at mount.
- **Typed text stays through an async lookup.**
  A picker that awaits IPC leaves the typed text in the block and replaces it with the token once the lookup answers (`resolveAndInsertPickerToken`), so a block left meanwhile saves what was typed.
- **`flushSync` on blur-to-save.**
  When `handleBlur` calls `edit()` or `splitBlock()`, the store update must complete before the editor unmounts.
  Wrap in `flushSync()`.
- **Re-entrancy refs.**
  `handleDeleteBlock`, `handleMergeWithPrev`, and other async block handlers can be triggered twice (double-click, autorepeat `Backspace`).
  Use a `useRef(false)` set inside `try`, cleared in `finally`.
- **Suggestion-popup keyboard passthrough.**
  When a picker popup is visible, the block-keyboard capture-phase listener must defer `Enter` / `Tab` / `Escape` / `Backspace` to the suggestion plugin.
  Check `isSuggestionPopupVisible()` first.
- **Capture-phase listener attaches on `editor.view.dom.parentElement`.**
  Not the editor itself — ProseMirror needs the events first for split / merge / indent behaviour.

## UI primitives & shared components

Before you create a new component, look in `src/components/ui/` (shadcn-style primitives) and `src/components/` (domain primitives + feature components).

The cross-feature primitives most worth knowing (not exhaustive — see `src/components/ui/` for the full set):

- **Badge** (`src/components/ui/`) — a word or a number about the thing beside it: `tone="secondary"` for a plain one, `"tag"`, `"property"` and `"metadata"` for what they say, `"priority"` for a level.
- **IconButton** (`src/components/ui/`) — mandates `tooltip` + `ariaLabel`.
  Use instead of `<Button size="icon">` + bare Lucide icon.
- **InfoPopover** (`src/components/ui/`) — text the user must be able to read (an explanation, why a control is off, what blocks a task, a footnote no block defines) behind a trigger that opens it on a click, tap, Enter or Space; a tooltip opens on hover and focus only, so a phone never shows it.
  `label` makes the text itself the trigger; `icon` is an ⓘ, or the glyph passed as `icon`, named by `ariaLabel`.
- **`hover-reveal`** (utility, `src/index.css`) — a row's secondary control that a mouse finds by hovering the row (`group`): shown at rest on touch (`coarse`), otherwise revealed by hover or by keyboard focus in the row.
  A control that must show regardless (a set bookmark) leaves it off.
- **Button** (`src/components/ui/`) — `loading` while its action runs: it disables the button, marks it `aria-busy` and spins in the icon's place, or over the label when there is no icon, so the button keeps its width.
  Leave the label as it is; never put a `Spinner` in a button by hand.
  A button that is on takes `aria-pressed` and nothing else: the primitive draws it. One of several values is a `ToggleGroup`.
- **Alert** (`src/components/ui/`) — a message that stays in the page: `tone="info" | "warning" | "error" | "note"` fixes its tint, its icon and its live role (`error` interrupts, the others wait their turn), then an optional `title`, the body and an `action` at the end (`<Button variant="alert" size="sm">`).
  `size="sm"` is one line above a list; `live={false}` is for a box inside another live region, or one that holds a list to work through.
  A list that failed to load uses `ListErrorState`, which is an Alert with a Retry. An event that is over is a toast, not an Alert.
- **Input** (`src/components/ui/`) — 36 px, or `size="sm"` (28 px with a mouse, 36 px on touch) beside `sm` selects and `xs` buttons.
  A call site sets a width, never a height, padding or text size.
- **FieldError** (`src/components/ui/`) — the red line under a field, or what a dialog's action failed on: 12 px (14 px on touch), 4 px below the field, announced when it appears.
  Give it an `id`, point the field's `aria-describedby` at it and set `aria-invalid`, which paints the border; never paint one by hand.
  In a `gap` or `space-y` stack, wrap the field and its error in one plain `<div>`.
  An error that shows from the first letter of a value still being typed takes `role={undefined}`.
- **SearchInput** (`src/components/ui/`) — input with built-in clear button, in the same two sizes.
- **MenuPopoverContent** (`src/components/ui/`) — canonical popover content for menu-style popovers.
  Prefer this over plain `PopoverContent` for menu surfaces.
- **menuRowVariants** (`src/components/ui/menu-row.tsx`) — the one menu row: the page ⋮ menu, `PopoverMenuItem`, the block menu and `ContextMenuItem` draw their rows with it (pressed fill, 44 px on a coarse pointer, icons sized as an icon button's).
  Icon and label are 8 px apart by themselves, so a row's icon takes no class. `tone="destructive"` is the row that deletes; `checked` is the choice in force, with a check at its end. A line between groups is `Separator`.
  A row that opens a submenu ends in `MenuRowChevron`.
- **ColorSwatchPicker** (`src/components/ui/`) — every row of colours: tags, canvas, spaces, highlights. The picked colour has a ring and a check.
  `onClear` adds the *no colour* swatch, `onCustomColor` the custom colour; the accents come from `accentTokenSwatches` (`src/lib/tag-colors.ts`).
- **Select**, **Checkbox** (`src/components/ui/`) — never a bare `<select>` or `<input type="checkbox">`. A bare `<button>` that no primitive fits takes `focus-ring-visible`.
- **Tabs** (`src/components/ui/`) — for a control that swaps one panel for another: `underline` (the default) or `vertical` (the Settings rail).
  It is not for picking a value, and not for independent `aria-pressed` toggles.
- **ToggleGroup** (`src/components/ui/`) — the segmented control for picking one of a few values (`type="single"`): a `radiogroup` whose arrow keys move the selection.
  `variant="cards"` with `ToggleGroupCard` picks by picture, as the theme cards do; its `description` is a line under the name.
  Its `sm` size is 28 px on a fine pointer, for a row of `xs` buttons and `sm` selects (the Incoming links controls); both sizes are 36 px on a coarse one.
  On a phone (`useIsTouch() && usePhoneLayout()`) a group of up to four segments fills the room its row leaves it, in equal segments; elsewhere segments hug their labels (#7155).
  A lone on/off choice is a `Switch`.
- **SettingRow** / **ToggleRow** (`src/components/ui/`) — one setting: its label, a description and its control.
  The description is one sentence of about 15 words that says what changes for you; anything more goes in `info`, behind an ⓘ.
  A setting that does nothing on this device is not rendered, and its row in `src/lib/settings-index.ts` is `desktopOnly`.
- **SectionHeading** (`src/components/ui/`) — the title of a part of a view, a dialog or a settings panel: `size="section"` (16 px) or `"sub"` (14 px), with an optional `count` and an `action` at the end of its row.
  `level` is its place in the outline, not its look.
  The header of a list stays `listHeaderVariants` or `SectionGroupHeader`, which takes an `action` too.
- **ListItem** / **listRowVariants** / **listCardVariants** / **listHeaderVariants** (`src/components/ui/`) — every table-like list (Pages, Trash, History, Search results, Tags, Templates, Properties, Agenda) is one card (`listCardVariants`: `--card`, 1px `--border`, `lg` radius) on its scroll container, only while it has rows, never one per row.
  Rows inside sit flush and square, separated by a full-width hairline (`list-row`) with none after the last; hover fills, and the keyboard cursor, painted only once a key has moved it (at rest it would read as a selection), adds a 2px `--ring` edge bar so it holds in dark and high contrast. 44px on a coarse pointer.
  A section header is the card's own header row (`listHeaderVariants`), never a heading above it; a grouped list (Search) is one card per group.
  A list that is the view's content takes the card; a list nested inside another panel (the journal day's Due / Scheduled panels) keeps the rows without one.
  A virtualized list estimates the row it renders and passes no `gap`.
- **FilterPill** (`src/components/ui/`) — a chip that can be taken away: a filter, a tag of a page or block, a page's alias, a value of a list. Its × is a 24 px target.
  With `onClick` its text is a button too, and `<PopoverTrigger asChild>` can wrap the pill (the Agenda's filters).
- **FilterBar** (`src/components/filters/`) — the chips of a view on their own row, then *Add filter*, *Clear all* (`onClearAll`, drawn by the bar) and the view's own controls.
- **AddFilterMenu** (`src/components/filters/`) — the one *Add filter*: the button and its menu, a popover or a phone's bottom sheet.
  A view passes its rows (`AddFilterItem`: an icon from `FILTER_ICONS`, a label, an example of the value); a row adds its filter at once (`onSelect`) or turns into its form (`form`) with an arrow back.
  A form is built from `filters/forms/`: `FilterForm` (fields and *Add*), `ChoiceRows` (one value, added when pressed), `ValuesForm` (several), `PropertyForm`, `PathForm`, `CreatedForm`, `TextForm`.
- **PropertyKeySelect** (`src/components/filters/forms/`) — a property is picked from the space's list, never typed.
- **ChevronToggle** (`src/components/ui/`) — animated chevron; for expand/collapse triggers.
- **BlockListItem** (`src/components/editor/`) — the one task row (#7040): checkbox, then title, then its chips (priority, due, scheduled) and its source page, on one line from `sm` up and with the chips under the title below it.
  The Due panel's lists (on today's page under time tabs, *All* heading each tab's rows, Overdue's in the overdue red) and the Agenda all render it; a row never puts a chip before its title or a card around itself.
- **DateChip** (`src/components/common/`) — the one drawing of a due or a scheduled date: on a block and in a task row.
  It says the date in words near today (*9d ago*, *Tomorrow*, *Friday*) and the full date in its tooltip and name.
  Where a heading already says the date, leave the chip out (`headingDate`, `RestingDayContext`).
  Each kind has one glyph (`DATE_ICONS`, `src/lib/date-icons.ts`: a flag for due, a calendar-clock for scheduled, also on the toolbar buttons, slash commands and drawer fields that set them) and one colour: a due date is red once past (with a solid flag), amber today and neutral later; a scheduled date is neutral, told apart by its glyph alone, since colour is for urgency.
- **PriorityBadge** (`src/components/editor/`) — the priority a click steps to the next one: on a block and in a task row.
- **NewTabTarget** (`src/components/common/`) — the right-click menu of a row that opens a page: *Open in new tab*, and above it the `items` the row gives it; a phone shows a menu with items as a bottom sheet.
- **metaChipVariants** (`src/components/ui/meta-chip.ts`) — the small chips of a block or a task row: priority, date, repeat, a PDF's place, `+N`. One height, 20 px at Medium text and growing with it. The neutral one is a wash of the text's colour (`--chip`), so it shows on a hovered row.
- **Badge** chip tones (`src/components/ui/`) — a chip says what it is by its shape: `tag` is a tint (the tag's own colour where it has one), `property` an outline around `key: value` (a page's aliases too), `metadata` plain muted text for a type label or a count.
- **FeaturePageHeader** (`src/components/ui/`) — every view's title, in its content: the `<h1>` with the view's actions on the same row, and under it a muted `subtitle` where the view has one.
  The desktop top bar shows no view name, so the title appears once; a phone's top bar names the view and the `<h1>` stays for assistive tech.
  A phone screen opened from a list (a Settings section) puts its Back arrow and its name in that bar through `HeaderBar`, in place of the menu button and the view's name; it never adds a second bar.
  The page editor's title is its own (`PageTitleEditor`).
  A journal title (`JournalHeader`) takes `large` (30 px, a page title's size) in every mode that shows one, and no hairline under it: the day is its weekday over *Today · date*, the week and month are their range with the year muted.
- **Column widths** (`src/index.css`) — three: `max-w-reading` (about 84 characters a line at every *Note text size*: 574, 656 or 738 px) for the page editor, the journal and whatever follows the notes; `max-w-settings` (736 px, whatever the text size) for Settings (`settings-column` puts its panel on the page editor's axis, the tab rail to its left); `max-w-list` (960 px) for Pages, Tags, Templates, History, Trash, Search and Query.
  In a pane of 1200 px and more (`usePaneAtLeast`), the journal's Day keeps `--side-room` (408 px) free at the right for its tasks (`tasks-beside:`), and its title, formatting toolbar and notes centre in what is left.
  From 1328 px, its Week leaves the reading column for seven day columns and a 240 px task list (`WeekColumns`), as wide as the pane like Month's grid.
  Month and Graph run full width, as canvases.
  A view's title starts its column's edge.
- **ListViewState** (`src/components/common/`) — wraps list + empty + loading + error states.
- **FeatureErrorBoundary** (`src/components/common/`) — wrap each view inside the dispatcher so a crashed view doesn't take down the shell.
- **InlinePicker** (`src/components/editor-toolbar/`) — keyboard-navigable value picker.

## Conventional patterns

- **Button hierarchy.**
  `outline` for the primary action.
  `ghost` for secondary / icon-only.
  `destructive` (red) only for what nothing in the app brings back, such as deleting from the Trash; used for more, it teaches the user to ignore the colour.
  A dialog that asks first follows four rules:
  1. The title asks the question and names the thing: *Move “Trip ideas” to the Trash?*
  2. The text says only what the title does not, normally whether it can be undone.
     There is no text when there is nothing to add.
  3. The buttons are *Cancel* and the title's verb (*Move to Trash*), never *Yes* or *No*.
  4. Red only when nothing in the app brings it back.
- **Icons.**
  Lucide only.
  One icon per action across the app (e.g., `Trash2` is delete everywhere — never `X` or `MinusCircle`).
  In ghost and outline buttons and sidebar nav rows, icons take `--icon`: their parent's ink in Light, Dark and high contrast, an ink of the look's own in Spore print, Fly agaric and Foxfire, the palette accent in the alternate themes, and the picked *Accent* in any (3:1 on the page, hover, sidebar and active-row fills).
  A text color on the button, or any `text-*` class on the icon, keeps its own color, so semantic icons (delete, star, status) never pick up the tint; a text size or alignment on the button does not.
- **Toasts.**
  A toast answers what the user just did, or says what they must know now.
  A change the user can already see where they are looking needs none; one that is off-screen, invisible (clipboard, a saved file), destructive or undoable does.
  Ongoing state (syncing, offline, last synced) belongs to its status indicator, never a toast (#6870).
  A toast that can recur passes a fixed `id`, so a burst updates one toast, and names one item or counts several, never lists them.
  Use `notify()` (wraps sonner) — never call sonner directly.
  Standard durations are defined in `src/lib/notify.ts` (short for ops feedback, longer for Undo / warnings).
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
  A load failure is reported once: a list that shows it inline (`ListViewState`'s alert, above any rows it keeps) raises no toast for it.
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
- **Overlays go through the Radix primitives** in `src/components/ui/` (`Popover`, `Dialog`, `Tooltip`, …), never a hand-rolled one.
  `@floating-ui/dom` (`computePosition` + `offset() + flip() + shift()`) is for DOM created outside React, such as the editor's suggestion popups (`src/editor/suggestion-renderer.ts`); never hand-roll coordinate math.

## App-specific features

- **Spaces.**
  Each space has its own slice of nav state (`currentView`, recent pages, tabs, journal mode).
  Switching spaces flips them.
  `Alt+1`-`Alt+9` switch by index.
  The sidebar header collapses **SpaceSwitcher** to **SpaceAccentBadge** in icon-rail mode.
  Cross-space links to a foreign-space target render via the existing broken-link variant; the actual block is never resolved across spaces.
- **Journal.**
  Dated modes use the date cursor to scope their content; the continuous Stream and task-focused Agenda do not, so they hide the previous/next stepper and date display.
  **DuePanel** / **DonePanel** are children of journal modes, not standalone views — clicking a Due / Done badge scrolls them into view, doesn't navigate.
  See [Journal & Agenda](features/journal-and-agenda.md) for the mode catalog.
- **Block zoom-in.**
  Title is a text link in a breadcrumb (`Page › Section › Block`), not a pill — the breadcrumb implies "you're inside this".
- **Inline query blocks.**
  `{{query …}}` blocks render a filtered list inline.
  Edit-on-click; the body is the query, not the results.
- **Agenda projection.**
  Agenda mode lists the projected occurrences of repeating tasks below the committed ones, leaving out an occurrence on its task's own date.
- **Templates.**
  Template-tagged pages (`template = true` property).
  The template picker (slash command + button) inserts the template's child blocks under the current block; dynamic variables substitute on insertion.
- **Property drawer.**
  Sheet slide-in, as wide as Block history (512 px on desktop), with one `PropertyRowEditor` per property + the built-in date fields at the top.
  A property's name is a plain muted label, never a bordered chip, and a date field at rest reads as the date chips do ("Nov 25"), showing the ISO date to edit on focus.
  Blur-to-save semantics; add via `AddPropertyPopover`.
- **Kebab menu.**
  `PageHeaderMenu` is the canonical placement for page-level actions, in separated groups: Add (alias, tag, properties, icon), View (outline, history, graph, new tab), Template, Edit (undo, redo, editing mode, Edit as Markdown, move to space), then an *Export* submenu (copy link, Markdown, save file, print) that opens in place on a desktop and drills in on a phone's sheet, and Delete alone at the bottom.
  Don't sprinkle these actions elsewhere.
- **GraphView.** d3-force in a Web Worker (fallback to main thread).
  Keyboard nav + reduced-motion checks both honoured.
- **MCP.**
  Read-only + read-write tool modules under `src-tauri/src/mcp/{tools_ro,tools_rw}/`.
  Agent activity UI in `src/components/agent-access/` (`ActivityFeed`, `McpStatusSection`, `SessionRevertControls`).

## i18n

- **Every user-visible string** uses `t()`.
  Includes toasts, `aria-label`, empty / error states, `announce()` calls, validation messages.
- **Keys live in `src/lib/i18n/{namespace}.ts`** (agenda / block / common / editor / errors / history / pages / properties / references / settings / shortcuts / sync / toolbar).
  Choose the namespace by feature.
- **Every new key carries translator context and is translated in the same change.**
  Head its group with a `// Translators:` note (where it appears, what kind of text it is, what its placeholders hold), and add it to the same namespace file under every locale directory (`src/lib/i18n/<tag>/`); `translator-context.test.ts` and `locale-catalogs.test.ts` fail otherwise.
  Plurals are an explicit `_one` / `_other` pair, never a bare key.
  A key's segments are letters and digits only, with an underscore only as a plural suffix (`KEY_CONVENTION_RE` in `src/lib/__tests__/i18n.test.ts`), so a snake_case value maps to a camelCase key.
  A translation spelled as in English goes in `SAME_AS_ENGLISH` (`src/lib/i18n/__tests__/locale-catalogs.test.ts`).
  Guide: `docs/TRANSLATING.md`.
- **Adding a language or a regional variant:** see the docblock of `src/lib/i18n/locales.ts`.
- **Component code** imports `t` via `useTranslation()`.
  Non-React code (class components, plain modules) imports `i18n` from `@/lib/i18n` and calls `i18n.t('key')`.
- **Tests** assert through `t('key')`, or via `role` / `aria-label`.
  Never assert on hardcoded English.

## Quality checklist

Before shipping any UI change:

1. **Touch** — all interactive elements ≥ 44 px on coarse pointers.
2. **Keyboard** — every action reachable, focus visible, Escape closes overlays.
3. **ARIA** — roles + labels + states on every custom interactive component.
4. **Screen reader** — `announce()` on state changes not visible to AT.
5. **Focus restore** — auto-focus on overlay open, restore on close.
6. **Hover + active** — both states on every enabled element.
7. **Pointer events** — `onPointerDown`, never `onMouse*`.
8. **Reduced motion** — JS-driven animations call `shouldReduceMotion()` manually.
9. **High contrast** — respect `prefers-contrast: more`.
10. **Dark mode** — every colour uses a semantic token.
11. **Responsive** — test mobile breakpoint + safe-area + virtual keyboard.
12. **Error feedback** — no silent catches, specific toast messages, inline validation.
13. **Empty state** — meaningful CTA, context-aware.
14. **Loading state** — skeleton or spinner, `aria-busy`.
15. **Semantic HTML** — `<button>`, `<ul>/<li>`, `<label>` for forms.
16. **Tokens only** — no `text-gray-500`, no `200ms`.
17. **`data-editor-portal`** — every new overlay anchored from inside the editor sets it.
18. **i18n** — every visible string passes through `t()`.
19. **`axe(container)` audit** — new component tests include the axe call.

## Pitfalls

The non-obvious ones — duplicates of rules stated above are intentionally omitted.

- **`outline-hidden`, not `outline-none`.**
  The latter conflicts with `focus-visible:outline-1`.
- **Hover-only affordances** don't work on touch.
  Use always-visible or long-press / context menu.
- **Hover-reveal buttons block clicks underneath** when `opacity-0` — toggle `pointer-events-{none,auto}` on every visibility trigger.
- **Map merge order.**
  `new Map([...stale, ...fresh])` — fresh must spread last so it wins on conflict.
- **Property type initialisation must be type-aware.**
  Use `buildInitParams()` in `property-save-utils.ts`.
  It returns `null` for every definition `opensDraftRow()` names (text / select / url / ref, and any definition that holds several values), which have no valid empty initializer, so the caller opens a draft row instead of sending `valueText: ''`, a null ref or a scalar where a list belongs, which the backend refuses.
- **A filter picker searches by name and emits what its surface's filter takes.**
  Some filters take a name, others an id (the Pages and backlinks tag filters take the tag's id, via `TagSearchList`); the user never types or sees a ULID.
- **SVG interactive elements need explicit keyboard support.**
  `tabindex="0"`, `role="button"`, `keydown` handlers for Enter / Space.
  For touch, add an invisible larger hit area.
- **Dynamic `aria-label` on toggle buttons.**
  Expand/collapse icons change meaning; the label must reflect the current state.
- **Stale `selectedBlockIds`.**
  `remove()` clears the deleted block, `load()` clears all selections on page nav.
  Filter descendants before batch delete.
- **`setState` after unmount in React 18+ is silent**, not a defect.
  Don't add `isMountedRef` guards just to suppress something that doesn't happen.
  Only flag if the dropped update would leave incorrect *visible* state.

**Closing principle:** consistency over cleverness, mobile-first, accessible by default, never silently fail, tokens not literals, guard concurrency across every async gap.
