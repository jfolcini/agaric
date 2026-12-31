# Keyboard model

Shortcut metadata lives in `src/lib/keyboard-config/catalog.ts`.
Rebindable entries are user-customisable in Settings → Keyboard and persist in localStorage with cross-tab `storage`-event sync; structural bindings and picker-trigger characters are not rebindable.
[Keyboard](../features/keyboard.md) and [Pickers & Slash Menu](../features/pickers-and-slash.md#the-pickers) own the current catalogs.

Representative scope rules (see [Keyboard](../features/keyboard.md) for the current default-binding catalog):

- **Editor** — block split / merge, collapse, mark toggles, link insertion, and the slash menu.
  `Tab` / `Shift+Tab` indent / outdent by default; users can restore browser focus navigation in Settings → Editor, and give indent and outdent keys of their own.
  A chord every text field knows (`Ctrl+Shift+←` / `→`) stays the text's: no action takes it by default.
- **Formatting** — bold / italic / strike / code / highlight + heading levels + code block.
- **Search and navigation** — `Ctrl+F` finds within the current page and goes to the search box of a view that has one, `Ctrl+Shift+F` opens the cross-page Search view, and `Ctrl+K` opens the command palette outside the editor.
  `?`, `Escape`, `Ctrl+1`-`Ctrl+9` and `Alt+1`-`Alt+9` expose shortcuts, close overlays, select tabs, and switch spaces.
- **Between the parts of the window** — `F6` / `Shift+F6` go round the sidebar, the page and the side pane (`focusPart`, `src/hooks/window-parts.ts`).
  A surface with parts of its own takes `F6` first and prevents the default, as a canvas does for its toolbar.
- **What `Escape` does**, one thing a press, the first that applies: end a drag; close the open menu, dialog, suggestion list or link preview, or the find bar or side pane the focus is in, or *Edit as Markdown*; empty the search field the focus is in; leave the block (it stays selected), or the page title, taking back what was typed; clear the selection; zoom out; in Focus mode, close the find bar, then leave the mode.
  A new handler takes its place in that order: it returns on `defaultPrevented`, prevents the default when it acts, and yields to `isPopupOpen` (`src/lib/overlay-events.ts`).
- **Under a dialog or a sheet** no shortcut of the app acts, so the page a question is about stays the one behind it: `isPageCovered` (`src/stores/back-handlers.ts`).
  The interface zoom still works, and so does the command palette, except over a question or over unsaved PDF marks or a recording; undo and redo work beside a side panel, whose change they may take back.
- **Undo / redo** — `Ctrl+Z` and `Ctrl+Y` / `Ctrl+Shift+Z` use editor history while editing and page-level history when focus is outside the editor, in every view.
  Outside the editor the newest change since the view came up goes first, whichever page it is on (`newestInView`, `src/stores/undo.ts`); a write made away from its page is put there by `recordOffPage` (`src/hooks/undo-message.ts`).
  A write that can show before its answer is here holds the press meanwhile (`holdUndo`, `src/stores/undo-holds.ts`), and one that is no step of undo is wrapped in `withoutStep` or calls `passOver`, so nothing older is taken in its place.
  The page level stops at the start of the visit to the page.
  It has one message, which names the block or counts the changes, offers the way back, and is replaced by the next press; it goes once its button would do anything else.
- **Journal** — `Alt+←` / `Alt+→` (prev / next); from any view `Alt+T` (today) and `Alt+` `D` / `W` / `M` / `S` / `A` (the modes).
- **Menus** — the up and down arrows walk the rows of any menu of `PopoverMenuItem`s and wrap, `Home` and `End` go to the ends, and a letter goes to the next row that starts with it (`moveMenuFocus`, which `PopoverContent` and `MenuSheet` call; a menu that moves its own focus calls `rowByLetter`); a text field in the menu keeps its keys.
  In the page's menu the right arrow opens *Move to space* or *Export* and goes in, and the left arrow closes it and comes back.
  A toolbar menu opened by a key takes the focus. Opened by a press it leaves the caret in the text, and the up or down arrow goes to its rows (`toolbarMenuFocus`).
- **List navigation** — `Home` / `End` / `PageUp` / `PageDown` + optional wrap-around via `useKeyboardNavigableList`.
  In the Agenda and the other lists of `BlockListItem` rows, a query's results and the rows of the references and of a tag's page, these keys and the arrows go on from the row whose checkbox, date or button has the focus.

Shortcuts are drawn by `Kbd` (`src/components/ui/kbd.tsx`) from the catalog's `Ctrl + Shift + F` format: one keycap per alternative, `⌘⇧F` on macOS and `Ctrl+Shift+F` elsewhere, arrows as glyphs.
  Keep keys out of a translated string: a tooltip draws them after its words with `ShortcutHint` or `IconButton`'s `shortcut`, and a sentence takes them from `shortcutText`, so they are the platform's and follow a rebinding.
A menu row's hint is muted secondary text (`tone="muted"`), not a keycap (#7155).
Keyboard-only UI (shortcut hints, picker key footers, the Keyboard settings tab, the Quick reference's key tables) shows on a fine pointer, and on a touch device only once `useKeyboardHints` has seen a hardware keyboard.
The two gestures nothing on screen shows, swiping a line and holding one, are told once, in `GestureCoachMark` (mounted by `useWelcomeGate`), once the caret has left the first line written, nothing is open over the view, no field has the focus and no line is held.
A list's cursor paints only once a key has moved it, and focus the app moves on its own (a view's primary element, a sheet's filter, the welcome dialog's button) draws no ring (`focusVisible: false`); Tab does.

To add a shortcut: append a `ShortcutBinding` entry to `catalog.ts` (`id`, `keys`, `category`, `description`, optional `condition`, and `macKeys` where macOS takes the keys or they type a character), wire the handler at the call site, add i18n labels under `shortcuts.*`, and add `aria-keyshortcuts` if the trigger is on a visible button.
