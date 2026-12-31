<!-- markdownlint-disable MD060 -->
# Agaric UI Map

Shared vocabulary + surface tree. Read this before any UI conversation so we agree on what "the toolbar" or "the picker" means. Self-contained; companion to `docs/UX.md` (conventions) and `AGENTS.md` (architectural invariants).

## Glossary

Names below are how we refer to each surface in conversation. They mostly match the PascalCase component name; where the component name is long, the glossary name is short.

| Glossary name | What it is | Component / module |
| --- | --- | --- |
| **AppShell** | Persistent chrome (sidebar + header + tab bar + scroll area) around the active view. | `App.tsx` |
| **BootGate** | Loading / error overlay shown until the DB pool + materializer are ready. | `BootGate.tsx` |
| **Sidebar** | Left-rail nav. Desktop = persistent collapsible (collapses to a 48 px icon rail). Mobile = Sheet overlay only, opened from the header hamburger. A touch tablet's has a Quick capture row. | `AppSidebar.tsx` |
| **AppHeader** | The top bar. While an open page's title is off the screen it holds the page's name, bookmark and ⋮ (`PageBar`). On a touch phone it always holds a page's or a day's bookmark and ⋮ (`HeaderBar`), and on a page Back. | `App.tsx`, `layout/PageBar.tsx` |
| **PhoneNavBar** | A touch phone's bar at the bottom: Journal, Agenda, Capture, Pages, Search. Hides while typing and gives its place to a pinned toolbar or a selection's actions. | `mobile/PhoneNavBar.tsx` |
| **TabBar** | Hoisted tab strip above the view. Hidden on a touch phone and when only one tab is open. | `TabBar.tsx` |
| **PageHeader** | The head of an open page, which scrolls away with its text (the path of a page in a folder, title, aliases, tags, properties, kebab menu). | `PageHeader.tsx` |
| **ViewDispatcher** | Single source of truth for which view renders. Store-driven (no router). | `ViewDispatcher.tsx` |
| **JournalPage** | The default view — dated journal, continuous history stream, and task agenda. **Only eager view**; everything else is React.lazy. | `JournalPage.tsx` |
| **PageEditor** | Single-page editor (title + BlockTree). Opened via link / nav, not in the sidebar. | `PageEditor.tsx` |
| **BlockTree** | The editor render tree. Owns DnD + keyboard + multi-select + history wiring. | `BlockTree.tsx` |
| **Selection bar** | What can be done with the selected blocks: State, Priority, Date, Tag, Move to page, Delete. It floats at the foot of the pane, on a touch phone in the PhoneNavBar's place (`common/SelectionBar.tsx`, as do the bars of Pages, Trash and History). | `block-tree/BlockBatchActionMenu.tsx` |
| **EditableBlock** | The block that currently hosts the **roving** TipTap editor. | `EditableBlock.tsx` |
| **StaticBlock** | Every non-focused block — renders read-only markup via RichContentRenderer. | `StaticBlock.tsx` |
| **RichContentRenderer** | Read-only renderer dispatching markdown nodes to per-type mark / block components. | `RichContentRenderer/` |
| **FormattingToolbar** | Always-visible per-block toolbar (links, structure, metadata, history, overflow popover). | `FormattingToolbar.tsx` + `FormattingToolbar/` |
| **SelectionBubbleMenu** | Contextual mark toolbar (Bold / Italic / Code / Strike / Highlight + External Link) on non-empty selection. | `SelectionBubbleMenu.tsx` |
| **SuggestionList** | Shared popup for the TipTap inline picker extensions; the current trigger-to-picker catalog lives in [Pickers & Slash Menu](features/pickers-and-slash.md#the-pickers). | `SuggestionList.tsx` + `src/editor/extensions/` |
| **BlockPropertyDrawer** | Slide-out sheet of typed property editors for a block. | `BlockPropertyDrawer.tsx` |
| **PropertyRowEditor** | One typed property row inside the drawer. | `properties/PropertyRowEditor.tsx` + `properties/PropertyRowEditor/` |
| **SortableBlockWrapper** | DnD wrapper around each block. Owns the offscreen-placeholder optimisation. | `SortableBlockWrapper.tsx` |
| **SpaceSwitcher** | Sidebar header dropdown for active space. Collapses to **SpaceAccentBadge** in icon-rail mode. | `SpaceSwitcher.tsx` |
| **SpaceAccentBadge** | Collapsed-state space indicator; click cycles to next space. | `SpaceAccentBadge.tsx` |
| **SpacesTab** | Settings › Spaces: create / rename / recolour / delete spaces. | `settings/SpacesTab.tsx` + `settings/SpacesTab/` |
| **ConfirmDialog** | Unified confirm wrapper — async-aware, swaps to bottom Sheet on mobile. | `ConfirmDialog.tsx` |
| **MenuPopoverContent** | Canonical popover content wrapper for menu-style popovers. Use over plain `PopoverContent` for any menu-shaped surface. | `ui/menu-popover-content.tsx` |
| **Announcer** | Singleton `aria-live="polite"` region. See `docs/ux/accessibility.md` for the coalescing rule. | `src/lib/announcer.ts` |
| **Toaster** | sonner; bottom-right on desktop, above the bottom bar on a phone (at the top while a sheet or the drawer is open). Use the `notify()` helper. | `Toaster` + `src/lib/notify.ts` |
| **`data-editor-portal`** | HTML attribute every overlay anchored from inside the editor must carry, so the roving editor's blur handler doesn't fire when you click into the overlay. | Read by `useEditorBlur` |

## Top-level shell

```text
App
├── BootGate                     (loading / error gate)
├── SpaceTopStripe               (2px accent bar)
├── SidebarProvider
│   ├── AppSidebar               (collapsible left rail)
│   ├── NoPeersPairing           (lazy NoPeersDialog → PairingDialog, sync-empty fallback)
│   └── SidebarInset
│       ├── Header bar           (view-specific controls; the view's name on a phone only)
│       ├── TabBar               (hoisted; 2+ tabs, not on a touch phone)
│       ├── QuickAccessBar       (recents strip, away while you scroll down; not on a touch phone, on Settings or with 2+ tabs)
│       ├── ViewHeaderOutletSlot (the view's header, above the scroller; a page's is inside it)
│       └── ScrollArea
│           └── ViewDispatcher → one of the Views below
├── PhoneNavBar                  (bottom bar; touch phone only)
├── KeyboardShortcuts            (? hotkey)
├── QuickCaptureDialog           (global hotkey)
├── Suspense
│   ├── WelcomeModal             (lazy, first-run)
│   ├── GestureCoachMark         (lazy, touch, after the first line written)
│   └── BugReportDialog          (lazy)
└── Toaster
```

## Views

`ViewDispatcher` switches on `useNavigationStore.currentView`. No router; no URL hash. `agaric://` deep links are parsed by the Rust backend, emitted as Tauri events, and dispatched into the nav / tabs stores. `useTabsStore` owns the per-tab page stack. The header's Back / Forward replay the per-space history in `src/stores/navigation-history.ts`.

| View | What the user sees | Opened from |
| --- | --- | --- |
| **Journal** | Eager-mounted; dated modes use the cursor to scope content, while Stream and Agenda hide the previous/next stepper and date display. | Sidebar |
| **Search** | Debounced + cursor-paginated FTS; filter chips for page-path globs, tags and the other filter-DSL tokens. `Ctrl+Shift+F` also focuses it (`Ctrl+F` is in-page find, not this view). | Sidebar |
| **Pages** | Virtualised list of all page blocks; multi-select, and a menu on each row. Its header carries the Templates and Query buttons. | Sidebar |
| **Tags** | One field finds a tag or creates it; sort by name or use; a row opens its tag, its ⋮ (`TagList/TagRowMenu`) has colour, rename and delete. | Sidebar |
| **Query** | Advanced-query builder (`AdvancedQuery/AdvancedQueryView.tsx`); navigate to saved/ad-hoc queries. | Pages header |
| **Settings** | Tabbed (incl. a **Spaces** tab, which the SpaceSwitcher's *Manage spaces…* opens, a **Properties** tab for property-definition CRUD, and an **App health** tab with a sentence on whether the background work is done, the integrity check, and folded counters — queue depths, op counts — that poll periodically); deep-linkable via the `?settings=<tab>` query string parsed inside `SettingsView` (no real router). | Sidebar footer |
| **Trash** | Soft-deleted blocks, but empty ones; batch restore / delete for good; original-location breadcrumb; an *Open* button after a restore; a line saying how long items are kept. Its sidebar item's count badge recounts after each delete, restore or delete for good, wherever it happens. | Sidebar |
| **History** | Global op log; multi-select revert; diff toggle. | Trash |
| **Templates** | Template-tagged pages with first-block preview. | Pages header, template picker |
| **Graph** | Force-directed page-relationship graph. Web Worker; reduced-motion friendly. | Sidebar |
| **PageEditor** | Single page (title + BlockTree). Reached by navigation, not the sidebar. | — |

The **DuePanel** and **DonePanel** are not separate views — they're children of the Journal modes (agenda, daily, weekly). Clicking a Due / Done badge scrolls into view inside the active mode rather than switching views.

## Editor surfaces

### Single-roving-editor invariant

Only one block mounts `<EditorContent>` at a time. Focus moves → editor unmounts from the previous block (after persisting) and remounts in the new one. Bounded memory; per-session undo isolation.

### Toolbar pair

- **FormattingToolbar** — one per view while a block or page mode's document is edited, pinned under the view header (`FormattingToolbar/view-toolbar.tsx`: the edited block's `EditorSurface`, or page mode's `PageToolbar`, hands its bar to `ViewToolbarSlot` in the main scroller); on touch, above the keyboard. Buttons grouped by purpose; low-priority items overflow into a `MoreHorizontal` popover when narrow. Internals layout: `FormattingToolbar/items.ts` owns the priority-flatten + `useToolbarOverflow` measurement; group renderers live in sibling files (`RefsAndBlocksGroup.tsx`, `MetadataGroup.tsx`); shared dispatch primitives in `shared.tsx`. To add a button, add it to the matching group + its priority + an i18n key.
- **SelectionBubbleMenu** — appears only on non-empty selection; hosts the mark toggles + the External Link button.

Both toolbars use `onPointerDown + preventDefault()` so clicks never steal focus.

### Inline pickers

`use-roving-editor.ts` registers the TipTap inline picker extensions, which route through **SuggestionList** via the shared `createPickerPlugin` helper. [Pickers & Slash Menu](features/pickers-and-slash.md#the-pickers) owns the current trigger-to-picker mapping and insertion semantics; don't duplicate that catalog here.

`@floating-ui/dom` positions them. Each opt-in carries `data-editor-portal=""` on its outermost element.

**Adding a new picker:** copy an existing extension (e.g. `at-tag-picker.ts`) as a template, use the shared `createPickerPlugin` + `resolveAndInsertPickerToken` helpers in `picker-plugin.ts`, register the extension in the TipTap setup, and set `data-editor-portal=""` on the popup root. Trigger characters are not user-rebindable.

### Slash commands

Composed from category sub-hooks under `src/components/block-tree/use-block-slash-commands/` plus a merge step. To add a command: drop it in the matching sub-hook, add the i18n key, and wire any new handler.

### Drag-and-drop

`useBlockDnD` owns sensors + state. Depth projection on every drag move (horizontal offset ÷ indent-width, clamped to sibling bounds). Offscreen blocks become placeholders of the height they had or are likely to take, to preserve scroll position. The focused block never virtualises during a drag.

In a view that shows days, `RescheduleDragSourceProvider` lifts the tasks of its lists and `useBlockDnD` the tasks of its notes, off their own day; both show `TaskDragCard` at the pointer, find the day with `useDropDay`, and date the tasks with `moveTasks`.

## Navigation chrome

- **Sidebar** — header (logo + collapse toggle, SpaceSwitcher, New page), body (Journal / Agenda / Pages / Search / Tags, then Bookmarks, reordered by drag or Space + arrow keys and kept in that order by each page's synced `bookmark` property, then Graph / Trash with the trash count at the foot of the list; an open page marks its bookmark, or Pages when no bookmark shows; Templates opens from the Pages header and the template picker), footer (Sync and Settings as labelled rows, as tall as the nav rows; the Sync row names its state in a word or two — syncing, failed, waiting, offline, or how long ago it synced; nothing while no device is paired — and its tooltip has the whole sentence and the error; in the icon rail both fold to icons). Open/closed state and width persist in localStorage.
- **PageHeader** owns the page title, alias section, tag row ending in the Properties chip, the properties dialog it opens, and a kebab menu. See `docs/ux/app-features.md` → Kebab menu for the canonical action list.
- **Keyboard shortcuts** live in `src/lib/keyboard-config/catalog.ts`; rebindable entries are user-customisable in Settings → Keyboard, while structural bindings and picker triggers are not. See [Keyboard](features/keyboard.md) and [Pickers & Slash Menu](features/pickers-and-slash.md#the-pickers) for the current catalogs.
- **Search surfaces**: three distinct entry points:
  - **In-page find toolbar** — `Ctrl+F`, with `F3` / `Shift+F3` to cycle matches (`findInPage` in `src/lib/keyboard-config/catalog.ts`). Browser-style find over the current page; state in `src/stores/useInPageFindStore.ts`, UI in `src/components/query/InPageFind.tsx`. Does **not** open the Search view.
  - **Search view** — `Ctrl+Shift+F` (`focusSearch`) or the sidebar Search button. Lands in `SearchPanel`, the cross-page FTS view.
  - **Command palette** — `Ctrl+K` (`paletteOpen`). Action / navigation palette; state in `src/stores/useCommandPaletteStore.ts`, UI in `src/components/common/CommandPalette.tsx`.
- **Space switcher**: `Alt+1`-`Alt+9` map to the first nine spaces. `currentSpaceId` lives in `useSpaceStore`; each space has its own `currentView` slice, so switching spaces restores the last view that space was on, and a space never opened lands on its journal for today.

## Dialogs, popovers, sheets

All modal-style dialogs use `useDialogOrSheet`, which swaps to a bottom Sheet on a phone (`usePhoneLayout`). Popovers anchored from inside the editor must set `data-editor-portal=""` on their outermost element.

| Dialog / popover                          | Trigger                                                                |
| --- | --- |
| **ConfirmDialog**                         | Generic confirm; destructive variant focuses Cancel                    |
| **PairingDialog**                         | Settings → Sync & devices *Pair new device*; Sidebar Sync with no peers → NoPeersDialog *Pair a device* (closes the phone drawer) |
| **BugReportDialog**                       | Help menu / global error flow                                          |
| **QuickCaptureDialog**                    | Global OS hotkey (default Ctrl+Alt+N)                                  |
| **PdfViewerDialog**                       | PDF attachment click                                                   |
| **HistoryRestoreDialog** / **HistoryRevertDialog** | History view actions                              |
| **TrashPurgeDialog** + batch variants     | Trash view actions                                                     |
| **LinkEditPopover**                       | FormattingToolbar External Link / SelectionBubbleMenu Link             |
| **AddPropertyPopover**                    | "+ Add" inside property surfaces                                       |
| **DateEditor**                            | A task row's date chips (not in Search or on a board card) and *Reschedule*, a date property, a query table's date; in a dialog (BlockDatePicker) for a block's dates |
| **PageHeaderMenu**                        | Kebab in PageHeader                                                    |
| **FormattingToolbar overflow**            | `MoreHorizontal` when toolbar narrows                                  |
| **AddFilterMenu**                         | *Add filter* in Search, Pages, Query, Graph, the Agenda and References |
| **TagSearchList** / **InlinePicker**      | Tag- and value-picker popovers inside filter and property surfaces     |

## Mobile / a11y posture

- **44 px touch floor** via `coarse:` classes on the `--touch-target` token (`coarse:min-h-(--touch-target)`, etc.). Enforced in `Button` variants and in every menu row (`menuRowVariants`). Inline indicators (task marker, priority badge) intentionally use the `max-sm:` viewport breakpoint instead — they compete with content for space and are not touch-primary affordances. Don't unify the two — tests assert both.
- **Sidebar mobile model**: Sheet overlay only, no persistent rail, so the width goes to content. Opened by the header hamburger or `Ctrl+B`, never a left-edge swipe (Android's gesture Back); closed by the collapse toggle in its header or a pull to the left. Sheet auto-closes on nav-item tap. On a touch phone Journal, Agenda, Pages and Search are in the bottom bar (`PhoneNavBar`) and not in the drawer.
- **A phone's overlays are bottom sheets** (`usePhoneLayout`): a dialog through `useDialogOrSheet`, a popover holding a field through `Popover`'s `sheetTitle`, a menu through `MenuSheet`; a popover holding a small control (a swatch grid, a short list) stays anchored.
- **ARIA, focus, announcer, reduced motion** — see `docs/ux/accessibility.md` for the canonical rules. Notable here: roving tabindex (exactly one `tabindex=0` per group, arrows move it) is used in list-like chrome such as `QuickAccessBar` and `TabBar`; the block editor's mount/unmount-by-focus is a different pattern, the "roving editor".

## Pitfalls — things easy to get wrong

- **`data-editor-portal`** — any overlay anchored from inside the editor must set this attribute on its outermost portal node. Otherwise `useEditorBlur` fires when you click into it, the editor unmounts mid-interaction, and the popover disappears.
- **`onPointerDown + preventDefault()`** — every toolbar / popover trigger must use this combo, not `onClick`. Otherwise focus leaves the editor on press.
- **Never delete typed text before an async lookup** — a picker that awaits IPC leaves the text in the block until the token replaces it (`resolveAndInsertPickerToken`), or a block left meanwhile loses it.
- **Roving editor flush before unmount** — call sites that destroy the focused block (collapse parent, delete, navigate away) must flush the editor's pending changes first.
- **Space-scoped state** — `currentView`, recent pages, tabs, journal mode are all stored per space. Switching spaces flips them. Anything you persist into nav state should pick the right slice.
- **`useDialogOrSheet` button semantics differ** — AlertDialog auto-closes on click; Sheet needs an explicit `onOpenChange(false)`.
