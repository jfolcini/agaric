# Keyboard model

Shortcut metadata lives in `src/lib/keyboard-config/catalog.ts`.
Rebindable entries are user-customisable in Settings → Keyboard and persist in localStorage with cross-tab `storage`-event sync; structural bindings and picker-trigger characters are not rebindable.
[Keyboard](../features/keyboard.md) and [Pickers & Slash Menu](../features/pickers-and-slash.md#the-pickers) own the current catalogs.

Representative scope rules (see [Keyboard](../features/keyboard.md) for the current default-binding catalog):

- **Editor** — block split / merge, collapse, mark toggles, link insertion, and the slash menu.
  `Tab` / `Shift+Tab` indent / dedent by default; users can restore browser focus navigation in Settings → Editor, while `Ctrl+Shift+Arrow` remains available.
- **Formatting** — bold / italic / strike / code / highlight + heading levels + code block.
- **Search and navigation** — `Ctrl+F` finds within the current page, `Ctrl+Shift+F` opens the cross-page Search view, and `Ctrl+K` opens the command palette outside the editor.
  `?`, `Escape`, `Ctrl+1`-`Ctrl+9` and `Alt+1`-`Alt+9` expose shortcuts, close overlays, select tabs, and switch spaces.
- **What `Escape` does**, one thing a press, the first that applies: end a drag; close the open menu, dialog, suggestion list or link preview, or the find bar or side pane the focus is in, or *Edit as Markdown*; leave the block (it stays selected); clear the selection; zoom out; in Focus mode, close the find bar, then leave the mode.
  A new handler takes its place in that order: it returns on `defaultPrevented`, prevents the default when it acts, and yields to `isPopupOpen` (`src/lib/overlay-events.ts`).
- **Undo / redo** — `Ctrl+Z` and `Ctrl+Y` / `Ctrl+Shift+Z` use editor history while editing and page-level history when focus is outside the editor, in every view.
  Outside the editor the newest change since the view came up goes first, whichever page it is on (`newestInView`, `src/stores/undo.ts`); a write made away from its page is put there by `recordOffPage` (`src/hooks/undo-message.ts`).
  A write that can show before its answer is here holds the press meanwhile (`holdUndo`, `src/stores/undo-holds.ts`), and one that is no step of undo calls `beginView`, so nothing older is taken in its place.
  The page level stops at the start of the visit to the page.
  It has one message, which names the block or counts the changes, offers the way back, and is replaced by the next press; it goes once its button would do anything else.
- **Journal** — `Alt+←` / `Alt+→` (prev / next), `Alt+T` (today).
- **List navigation** — `Home` / `End` / `PageUp` / `PageDown` + optional wrap-around via `useKeyboardNavigableList`.
  In the Agenda and the other lists of `BlockListItem` rows, a query's results and the rows of the references and of a tag's page, these keys and the arrows go on from the row whose checkbox, date or button has the focus.

Shortcuts are drawn by `Kbd` (`src/components/ui/kbd.tsx`) from the catalog's `Ctrl + Shift + F` format: one keycap per alternative, `⌘⇧F` on macOS and `Ctrl+Shift+F` elsewhere, arrows as glyphs.
  Keep keys out of a translated string: a tooltip draws them after its words with `ShortcutHint` or `IconButton`'s `shortcut`, and a sentence takes them from `shortcutText`, so they are the platform's and follow a rebinding.
A menu row's hint is muted secondary text (`tone="muted"`), not a keycap (#7155).
Keyboard-only UI (shortcut hints, picker key footers, the Keyboard settings tab, the Quick reference's key tables) shows on a fine pointer, and on a touch device only once `useKeyboardHints` has seen a hardware keyboard.
The two gestures nothing on screen shows, swiping a line and holding one, are told once, in `GestureCoachMark` (mounted by `useWelcomeGate`), once the caret has left the first line written, nothing is open over the view, no field has the focus and no line is held.
A list's cursor paints only once a key has moved it, and focus the app moves on its own (a view's primary element, a sheet's filter, the welcome dialog's button) draws no ring (`focusVisible: false`); Tab does.

To add a shortcut: append a `ShortcutBinding` entry to `catalog.ts` (`id`, `keys`, `category`, `description`, optional `condition`), wire the handler at the call site, add i18n labels under `shortcuts.*`, and add `aria-keyshortcuts` if the trigger is on a visible button.
