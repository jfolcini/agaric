/**
 * Static catalog of keyboard shortcuts.
 * Owns the `ShortcutBinding` shape and the `DEFAULT_SHORTCUTS` array — the
 * canonical, unmodified default bindings keyed by stable shortcut id.
 */

import { isWebKitGtk } from '@/lib/platform'

export interface ShortcutBinding {
  id: string
  keys: string
  /** The default on a Mac, where macOS takes `keys` or they type a character. `Control` is `⌃`. */
  macKeys?: string
  category: string // i18n key
  description: string // i18n key
  condition?: string // i18n key
  /**
   * `false` marks a documentation-only entry: the trigger is hardcoded at
   * its consumption site (mouse chords, TipTap input-trigger characters,
   * structural editor keys with positional conditions) and is NOT routed
   * through `matchesShortcutBinding`/`getShortcutKeys`. The Settings tab
   * hides the edit affordance for these (never advertise a rebind
   * that won't be honoured). Omitted (default) means the binding is
   * genuinely rebindable; a drift test pins this flag against the actual
   * consumption sites in `src/`.
   */
  rebindable?: false
  /**
   * `true` marks an entry whose handler is a DOCUMENT/WINDOW-level keydown
   * listener that fires with no specific element focused — even though its
   * category is otherwise focus-scoped (blockTree/blockSelection/
   * listSelection). The matching listener co-fires with the always-on
   * `GLOBAL_LISTENER_CATEGORIES` listeners on the same keystroke, so
   * `findConflicts` must include these entries in its cross-category pass
   * — otherwise a rebind onto a chord they already use (notably
   * Escape, shared with `closeOverlays`) goes unflagged. Omit (default) for
   * focus-scoped bindings (e.g. the suggestion-popup keymap, editor chords)
   * that physically cannot collide with a document-level listener.
   */
  documentLevel?: true
}

export const DEFAULT_SHORTCUTS: ShortcutBinding[] = [
  // Navigation — documentation-only: positional editor keys
  // (arrows/Enter/Backspace gated on cursor position) handled by the
  // KEY_RULES table in `editor/use-block-keyboard.ts`, not the matcher.
  {
    id: 'prevBlock',
    keys: 'Arrow Up / Arrow Left',
    category: 'keyboard.category.navigation',
    description: 'keyboard.moveToPreviousBlock',
    condition: 'keyboard.condition.atStart',
    rebindable: false,
  },
  {
    id: 'nextBlock',
    keys: 'Arrow Down / Arrow Right',
    category: 'keyboard.category.navigation',
    description: 'keyboard.moveToNextBlock',
    condition: 'keyboard.condition.atEnd',
    rebindable: false,
  },
  {
    id: 'pageStep',
    keys: 'Page Up / Page Down',
    category: 'keyboard.category.navigation',
    description: 'keyboard.scrollPage',
    condition: 'keyboard.condition.inEditor',
    rebindable: false,
  },
  {
    id: 'pageEdge',
    keys: 'Ctrl + Home / Ctrl + End',
    macKeys: 'Ctrl + Arrow Up / Ctrl + Arrow Down',
    category: 'keyboard.category.navigation',
    description: 'keyboard.goToPageEdge',
    condition: 'keyboard.condition.inEditor',
    rebindable: false,
  },
  {
    // A link chip's click handler, from the keyboard (`use-block-keyboard.ts`, `page-keys.ts`).
    id: 'followLink',
    keys: 'Alt + Enter',
    category: 'keyboard.category.navigation',
    description: 'keyboard.followLink',
    condition: 'keyboard.condition.atLink',
  },
  {
    // Documentation-only: the peek hook reads the chord on a focused chip (`useBlockRefPeek.ts`).
    id: 'peekBlockRef',
    keys: 'Alt + Arrow Down',
    category: 'keyboard.category.navigation',
    description: 'keyboard.peekBlockRef',
    condition: 'keyboard.condition.blockRefFocused',
    rebindable: false,
  },

  // Editing
  {
    id: 'saveBlock',
    keys: 'Enter',
    category: 'keyboard.category.editing',
    description: 'keyboard.saveBlockAndClose',
    rebindable: false,
  },
  {
    id: 'leaveBlock',
    keys: 'Escape',
    category: 'keyboard.category.editing',
    description: 'keyboard.leaveBlockAndSelect',
    condition: 'keyboard.condition.inEditor',
    rebindable: false,
  },
  {
    // Tab indents, and F6 goes to the next part of the window.
    id: 'focusToolbar',
    keys: 'Alt + F10',
    category: 'keyboard.category.editing',
    description: 'keyboard.focusToolbar',
    condition: 'keyboard.condition.inEditor',
  },
  {
    id: 'deleteBlock',
    keys: 'Backspace',
    category: 'keyboard.category.editing',
    description: 'keyboard.deleteBlock',
    condition: 'keyboard.condition.onEmptyBlock',
    rebindable: false,
  },
  {
    id: 'mergeWithPrevious',
    keys: 'Backspace',
    category: 'keyboard.category.editing',
    description: 'keyboard.mergeWithPrevious',
    condition: 'keyboard.condition.atStartOfBlock',
    rebindable: false,
  },
  {
    id: 'mergeWithNext',
    keys: 'Delete',
    category: 'keyboard.category.editing',
    description: 'keyboard.mergeWithNext',
    condition: 'keyboard.condition.atEndOfBlock',
    rebindable: false,
  },
  // No default key: `Ctrl+Shift+←/→` selects a word, as in any text field, and
  // Tab indents (below). A key set in Settings > Keyboard works in both modes.
  {
    id: 'indentBlock',
    keys: '',
    category: 'keyboard.category.editing',
    description: 'keyboard.indentBlock',
  },
  {
    id: 'dedentBlock',
    keys: '',
    category: 'keyboard.category.editing',
    description: 'keyboard.dedentBlock',
  },
  // Documentation-only, as the other positional editor keys: with the *Tab
  // indents blocks* setting on, Tab indents and Shift+Tab dedents; in a table
  // they move between cells instead, and in a code block they indent its lines.
  {
    id: 'indentBlockTab',
    keys: 'Tab',
    category: 'keyboard.category.editing',
    description: 'keyboard.indentBlock',
    condition: 'keyboard.condition.tabIndents',
    rebindable: false,
  },
  {
    id: 'dedentBlockTab',
    keys: 'Shift + Tab',
    category: 'keyboard.category.editing',
    description: 'keyboard.dedentBlock',
    condition: 'keyboard.condition.tabIndents',
    rebindable: false,
  },
  {
    // Documentation-only: the paste handler reads the chord (`html-paste.ts`).
    id: 'pastePlainText',
    keys: 'Ctrl + Shift + V',
    category: 'keyboard.category.editing',
    description: 'keyboard.pastePlainText',
    rebindable: false,
  },
  {
    id: 'cycleTaskState',
    keys: 'Ctrl + Enter / Ctrl + L',
    category: 'keyboard.category.editing',
    description: 'keyboard.cycleTaskState',
  },
  {
    id: 'collapseExpand',
    keys: 'Ctrl + .',
    category: 'keyboard.category.editing',
    description: 'keyboard.collapseExpandChildren',
  },
  {
    id: 'moveBlockUp',
    keys: 'Ctrl + Shift + Arrow Up',
    category: 'keyboard.category.editing',
    description: 'keyboard.moveBlockUp',
  },
  {
    id: 'moveBlockDown',
    keys: 'Ctrl + Shift + Arrow Down',
    category: 'keyboard.category.editing',
    description: 'keyboard.moveBlockDown',
  },
  // In a table cell, the caret's row or column (`TableMoveKeys`).
  {
    id: 'moveTableRowUp',
    keys: 'Alt + Shift + Arrow Up',
    category: 'keyboard.category.editing',
    description: 'keyboard.moveTableRowUp',
    condition: 'keyboard.condition.inTable',
  },
  {
    id: 'moveTableRowDown',
    keys: 'Alt + Shift + Arrow Down',
    category: 'keyboard.category.editing',
    description: 'keyboard.moveTableRowDown',
    condition: 'keyboard.condition.inTable',
  },
  {
    id: 'moveTableColumnLeft',
    keys: 'Alt + Shift + Arrow Left',
    category: 'keyboard.category.editing',
    description: 'keyboard.moveTableColumnLeft',
    condition: 'keyboard.condition.inTable',
  },
  {
    id: 'moveTableColumnRight',
    keys: 'Alt + Shift + Arrow Right',
    category: 'keyboard.category.editing',
    description: 'keyboard.moveTableColumnRight',
    condition: 'keyboard.condition.inTable',
  },
  {
    // Documentation-only: TipTap's built-in hard-break keymap.
    id: 'insertLineBreak',
    keys: 'Shift + Enter',
    category: 'keyboard.category.editing',
    description: 'keyboard.insertLineBreak',
    condition: 'keyboard.condition.inEditor',
    rebindable: false,
  },

  // Block Tree
  {
    // D1: zoom IN to the focused block. Zoom-out has Escape
    // (`zoomOut` below). `Alt + .`
    // is layout-stable (Alt does not mutate `KeyboardEvent.key`, unlike
    // `Shift + .` → `>`), free, and pairs mnemonically with the Ctrl+.
    // collapse/expand binding. Only acts when a block is focused and that
    // block has children (a leaf has nothing to zoom into).
    id: 'zoomIn',
    keys: 'Alt + .',
    macKeys: 'Ctrl + Shift + O',
    category: 'keyboard.category.blockTree',
    description: 'keyboard.zoomIn',
    condition: 'keyboard.condition.onFocusedParentBlock',
  },
  {
    id: 'zoomOut',
    keys: 'Escape',
    category: 'keyboard.category.blockTree',
    description: 'keyboard.zoomOut',
    condition: 'keyboard.condition.whenZoomed',
    // Dispatched by BlockTree's document-level keydown listener
    // (`useBlockTreeKeyboardShortcuts` `handleZoomOutEscape`); fires with no
    // block focused, so it races the always-on Escape listeners cross-category.
    documentLevel: true,
  },
  {
    id: 'openDatePicker',
    keys: 'Ctrl + Shift + D',
    category: 'keyboard.category.blockTree',
    description: 'keyboard.openDatePicker',
  },
  {
    id: 'setDueDate',
    keys: '',
    category: 'keyboard.category.blockTree',
    description: 'keyboard.setDueDate',
  },
  {
    id: 'openPropertiesDrawer',
    keys: 'Ctrl + Shift + P',
    category: 'keyboard.category.blockTree',
    description: 'keyboard.openPropertiesDrawer',
  },
  {
    // Open the block-specific history drawer from a focused
    // block, mirroring the `openPropertiesDrawer` discoverability path. The
    // palette's `go-history` opens the GLOBAL history view; this is the
    // per-block drawer. `Ctrl + Shift + H` is taken by `highlight`, so this
    // uses the free `Ctrl + Shift + Y` chord.
    id: 'openBlockHistory',
    keys: 'Ctrl + Shift + Y',
    category: 'keyboard.category.blockTree',
    description: 'keyboard.openBlockHistory',
  },
  {
    // Duplicate the focused block + its subtree from the
    // keyboard, mirroring the context-menu "Duplicate" row and the
    // `/duplicate` slash command. The natural `Ctrl + Shift + D` mnemonic is
    // already taken by `openDatePicker`, and `Ctrl + D` is the browser
    // bookmark chord, so this uses the free `Ctrl + Shift + J` chord (no other
    // catalog entry binds it — verified against the full key list).
    id: 'duplicateBlock',
    keys: 'Ctrl + Shift + J',
    category: 'keyboard.category.blockTree',
    description: 'keyboard.duplicateBlock',
  },
  {
    // Open the "Turn into" type picker for the focused block,
    // as the context-menu submenu and the `/turn` slash command do.
    // `Ctrl + Shift + T` belongs to `reopenClosedTab`, as in browsers and Obsidian.
    id: 'turnIntoBlock',
    keys: 'Ctrl + Shift + L',
    category: 'keyboard.category.blockTree',
    description: 'keyboard.turnIntoBlock',
  },
  {
    id: 'plainText',
    keys: 'Ctrl + Alt + 0',
    category: 'keyboard.category.blockTree',
    description: 'keyboard.plainText',
  },
  // Not the bare `Ctrl + 1`-`Ctrl + 6` digit chords, which belong to
  // `switchSpace1`-`switchSpace6` below: the heading handler
  // (`useBlockTreeKeyboardShortcuts`) fires whenever a block is focused —
  // exactly when a user reaching for "switch to space N" has their caret —
  // so a shared chord would convert the focused block to a heading instead.
  {
    id: 'heading1',
    keys: 'Ctrl + Alt + 1',
    category: 'keyboard.category.blockTree',
    description: 'keyboard.heading1',
  },
  {
    id: 'heading2',
    keys: 'Ctrl + Alt + 2',
    category: 'keyboard.category.blockTree',
    description: 'keyboard.heading2',
  },
  {
    id: 'heading3',
    keys: 'Ctrl + Alt + 3',
    category: 'keyboard.category.blockTree',
    description: 'keyboard.heading3',
  },
  {
    id: 'heading4',
    keys: 'Ctrl + Alt + 4',
    category: 'keyboard.category.blockTree',
    description: 'keyboard.heading4',
  },
  {
    id: 'heading5',
    keys: 'Ctrl + Alt + 5',
    category: 'keyboard.category.blockTree',
    description: 'keyboard.heading5',
  },
  {
    id: 'heading6',
    keys: 'Ctrl + Alt + 6',
    category: 'keyboard.category.blockTree',
    description: 'keyboard.heading6',
  },
  {
    id: 'numberedList',
    keys: 'Ctrl + Shift + 7',
    category: 'keyboard.category.blockTree',
    description: 'keyboard.numberedList',
  },
  {
    id: 'bulletList',
    keys: 'Ctrl + Shift + 8',
    category: 'keyboard.category.blockTree',
    description: 'keyboard.bulletList',
  },

  // Pickers — documentation-only: suggestion-plugin trigger
  // CHARACTERS compiled into the TipTap extensions, not keyboard chords.
  {
    id: 'tagPicker',
    keys: '@',
    category: 'keyboard.category.pickers',
    description: 'keyboard.tagPicker',
    condition: 'keyboard.condition.inEditor',
    rebindable: false,
  },
  {
    id: 'blockLinkPicker',
    keys: '[[',
    category: 'keyboard.category.pickers',
    description: 'keyboard.blockLinkPicker',
    condition: 'keyboard.condition.inEditor',
    rebindable: false,
  },
  {
    id: 'blockRefPicker',
    keys: '((',
    category: 'keyboard.category.pickers',
    description: 'keyboard.blockRefPicker',
    condition: 'keyboard.condition.inEditor',
    rebindable: false,
  },
  {
    id: 'slashCommand',
    keys: '/',
    category: 'keyboard.category.pickers',
    description: 'keyboard.slashCommandMenu',
    condition: 'keyboard.condition.inEditor',
    rebindable: false,
  },

  // Journal
  {
    id: 'prevDayWeekMonth',
    keys: 'Alt + ←',
    category: 'keyboard.category.journal',
    description: 'keyboard.previousDayWeekMonth',
  },
  {
    id: 'nextDayWeekMonth',
    keys: 'Alt + →',
    category: 'keyboard.category.journal',
    description: 'keyboard.nextDayWeekMonth',
  },
  {
    id: 'goToToday',
    keys: 'Alt + T',
    category: 'keyboard.category.journal',
    description: 'keyboard.goToToday',
  },
  {
    id: 'journalDay',
    keys: 'Alt + D',
    category: 'keyboard.category.journal',
    description: 'keyboard.journalDay',
  },
  {
    id: 'journalWeek',
    keys: 'Alt + W',
    category: 'keyboard.category.journal',
    description: 'keyboard.journalWeek',
  },
  {
    id: 'journalMonth',
    keys: 'Alt + M',
    category: 'keyboard.category.journal',
    description: 'keyboard.journalMonth',
  },
  {
    id: 'journalStream',
    keys: 'Alt + S',
    category: 'keyboard.category.journal',
    description: 'keyboard.journalStream',
  },
  {
    id: 'journalAgenda',
    keys: 'Alt + A',
    category: 'keyboard.category.journal',
    description: 'keyboard.journalAgenda',
  },
  {
    id: 'createJournalBlock',
    keys: 'Enter',
    category: 'keyboard.category.journal',
    description: 'keyboard.createJournalBlock',
    condition: 'keyboard.condition.emptyDaily',
  },

  // Block Selection
  {
    // Documentation-only: mouse chord, not a keyboard event.
    id: 'toggleBlockSelection',
    keys: 'Ctrl + Click',
    category: 'keyboard.category.blockSelection',
    description: 'keyboard.toggleBlockSelection',
    rebindable: false,
  },
  {
    // Documentation-only: mouse chord, not a keyboard event.
    id: 'rangeSelectBlocks',
    keys: 'Shift + Click',
    category: 'keyboard.category.blockSelection',
    description: 'keyboard.rangeSelectBlocks',
    rebindable: false,
  },
  {
    // Keyboard range-select. Documentation-only: the Shift+Arrow
    // trigger is hardcoded in `useBlockTreeKeyboardShortcuts` (block-select
    // mode) and, at a block's edge, in `use-block-keyboard.ts`, NOT
    // routed through matchesShortcutBinding, like the positional Enter/Backspace
    // navigation rules.
    id: 'extendSelectionDown',
    keys: 'Shift + Arrow Down',
    category: 'keyboard.category.blockSelection',
    description: 'keyboard.extendSelectionDown',
    condition: 'keyboard.condition.notEditingOrAtBlockEdge',
    rebindable: false,
  },
  {
    // See `extendSelectionDown`. Documentation-only mirror upward.
    id: 'extendSelectionUp',
    keys: 'Shift + Arrow Up',
    category: 'keyboard.category.blockSelection',
    description: 'keyboard.extendSelectionUp',
    condition: 'keyboard.condition.notEditingOrAtBlockEdge',
    rebindable: false,
  },
  // Documentation-only, on selected blocks with none being edited: positional
  // keys of `use-ticked-block-keys.ts`. The block menu's own keys act there too.
  {
    id: 'moveBlockSelection',
    keys: 'Arrow Up / Arrow Down',
    category: 'keyboard.category.blockSelection',
    description: 'keyboard.moveBlockSelection',
    condition: 'keyboard.condition.withSelection',
    rebindable: false,
  },
  {
    id: 'deleteSelectedBlocks',
    keys: 'Delete / Backspace',
    category: 'keyboard.category.blockSelection',
    description: 'keyboard.deleteSelectedBlocks',
    condition: 'keyboard.condition.withSelection',
    rebindable: false,
  },
  {
    id: 'indentSelectedBlocks',
    keys: 'Tab / Shift + Tab',
    category: 'keyboard.category.blockSelection',
    description: 'keyboard.indentSelectedBlocks',
    condition: 'keyboard.condition.tabIndents',
    rebindable: false,
  },
  {
    // Move the block-select cursor without changing the selection, as
    // Ctrl+Arrow does in a multi-select list (WAI-ARIA APG, Windows list views).
    id: 'blockCursorDown',
    keys: 'Ctrl + Arrow Down',
    category: 'keyboard.category.blockSelection',
    description: 'keyboard.blockCursorDown',
    condition: 'keyboard.condition.notEditing',
  },
  {
    id: 'blockCursorUp',
    keys: 'Ctrl + Arrow Up',
    category: 'keyboard.category.blockSelection',
    description: 'keyboard.blockCursorUp',
    condition: 'keyboard.condition.notEditing',
  },
  {
    // The keyboard way into a block. Documentation-only: hardcoded in
    // `useBlockTreeKeyboardShortcuts`, like the positional Enter rules.
    id: 'editCursorBlock',
    keys: 'Enter / F2',
    category: 'keyboard.category.blockSelection',
    description: 'keyboard.editCursorBlock',
    condition: 'keyboard.condition.onCursorBlock',
    rebindable: false,
  },
  {
    // Adds or removes the cursor block, the keyboard counterpart
    // to Ctrl+Click; inside a block's editor it leaves the block selected with
    // the cursor on it (`use-block-keyboard.ts`). Default Ctrl+Space avoids the
    // bare-Space collision with text input / scroll.
    id: 'toggleBlockSelectionKbd',
    keys: 'Ctrl + Space',
    macKeys: 'Ctrl + Shift + Enter',
    category: 'keyboard.category.blockSelection',
    description: 'keyboard.toggleBlockSelectionKbd',
  },
  {
    id: 'selectAllBlocks',
    keys: 'Ctrl + A',
    category: 'keyboard.category.blockSelection',
    description: 'keyboard.selectAllBlocks',
  },
  {
    id: 'clearSelection',
    keys: 'Escape',
    category: 'keyboard.category.blockSelection',
    description: 'keyboard.clearSelection',
    condition: 'keyboard.condition.withSelection',
    // `useBlockTreeKeyboardShortcuts` installs a document-level keydown
    // that fires only when NO block is focused (`!focusedBlockId`); it sees the
    // same Escape as the always-on listeners, so include it cross-category.
    documentLevel: true,
  },
  // On selected blocks, and in a block with no text selected. With text
  // selected the editor's own copy and cut take the text.
  {
    id: 'copyBlocks',
    keys: 'Ctrl + C',
    category: 'keyboard.category.blockSelection',
    description: 'keyboard.copyBlocks',
  },
  {
    id: 'cutBlocks',
    keys: 'Ctrl + X',
    category: 'keyboard.category.blockSelection',
    description: 'keyboard.cutBlocks',
  },
  {
    id: 'pasteBlocks',
    keys: 'Ctrl + V',
    category: 'keyboard.category.blockSelection',
    description: 'keyboard.pasteBlocks',
    condition: 'keyboard.condition.withSelection',
  },

  // Undo/Redo: the newest change of the view, else the open page's or the journal day's last one
  {
    id: 'undoLastPageOp',
    keys: 'Ctrl + Z',
    category: 'keyboard.category.undoRedo',
    description: 'keyboard.undoLastPageOp',
    condition: 'keyboard.condition.outsideEditor',
  },
  {
    // `Ctrl + Shift + Z` is the Linux/Windows redo convention; both
    // alternatives were always honoured by the handler — listing both
    // keeps the catalog truthful now that the handler routes through
    // `matchesShortcutBinding`.
    id: 'redoLastUndoneOp',
    keys: 'Ctrl + Y / Ctrl + Shift + Z',
    category: 'keyboard.category.undoRedo',
    description: 'keyboard.redoLastUndoneOp',
    condition: 'keyboard.condition.outsideEditor',
  },

  // List Selection (shared by Pages, Trash and History)
  {
    id: 'listToggleSelection',
    keys: 'Space',
    category: 'keyboard.category.listSelection',
    description: 'keyboard.listToggleSelection',
    condition: 'keyboard.condition.listItemFocused',
  },
  {
    id: 'listSelectAll',
    keys: 'Ctrl + A',
    category: 'keyboard.category.listSelection',
    description: 'keyboard.listSelectAll',
  },
  {
    id: 'listClearSelection',
    keys: 'Escape',
    category: 'keyboard.category.listSelection',
    description: 'keyboard.listClearSelection',
    condition: 'keyboard.condition.hasSelection',
    // List views (`useTrashListShortcuts`/`useListMultiSelect`) install
    // a document-level keydown that fires whenever a selection exists and focus
    // isn't in an input; it co-fires with the always-on Escape listeners.
    documentLevel: true,
  },

  // Documentation-only: Trash's batch keys, hardcoded in `useTrashListShortcuts`.
  {
    id: 'trashRestoreSelected',
    keys: 'Shift + R',
    category: 'keyboard.category.listSelection',
    description: 'keyboard.trashRestoreSelected',
    condition: 'keyboard.condition.inTrash',
    rebindable: false,
  },
  {
    id: 'trashPurgeSelected',
    keys: 'Shift + Delete / Shift + Backspace',
    category: 'keyboard.category.listSelection',
    description: 'keyboard.trashPurgeSelected',
    condition: 'keyboard.condition.trashSelection',
    rebindable: false,
  },

  // History View
  {
    // Documentation-only: mouse chord, not a keyboard event.
    id: 'histRangeSelect',
    keys: 'Shift + Click',
    category: 'keyboard.category.historyView',
    description: 'keyboard.rangeSelect',
    rebindable: false,
  },
  {
    id: 'histRevertSelected',
    keys: 'Enter',
    category: 'keyboard.category.historyView',
    description: 'keyboard.revertSelected',
  },
  {
    // Documentation-only: list navigation lives in the shared
    // `useListKeyboardNavigation` hook (arrows/Home/End/PageUp/PageDown),
    // which many list surfaces hardcode.
    id: 'histNavigateItems',
    keys: 'Arrow Up / Arrow Down',
    category: 'keyboard.category.historyView',
    description: 'keyboard.navigateItems',
    rebindable: false,
  },
  {
    // Documentation-only: vim-style aliases inside the same shared hook.
    id: 'histNavigateVim',
    keys: 'j / k',
    category: 'keyboard.category.historyView',
    description: 'keyboard.navigateItemsVim',
    rebindable: false,
  },

  // Global
  // Ctrl+F reclaims the universal in-page-find binding;
  // the global find-in-files view moves to Ctrl+Shift+F (matching VSCode).
  {
    id: 'findInPage',
    keys: 'Ctrl + F',
    category: 'keyboard.category.global',
    description: 'keyboard.findInPage',
  },
  {
    id: 'replaceInPage',
    keys: 'Ctrl + H',
    macKeys: 'Ctrl + Alt + F',
    category: 'keyboard.category.global',
    description: 'keyboard.replaceInPage',
  },
  {
    id: 'focusSearch',
    keys: 'Ctrl + Shift + F',
    category: 'keyboard.category.global',
    description: 'keyboard.focusSearch',
  },
  // Cmd/Ctrl+K opens the quick-navigation palette. Distinct
  // from `focusSearch` (the find-in-files view) and `findInPage` (the
  // in-page find toolbar) — the three keyboard surfaces map 1:1 to the
  // three search surfaces.
  {
    id: 'paletteOpen',
    keys: 'Ctrl + K',
    category: 'keyboard.category.global',
    description: 'keyboard.paletteOpen',
  },
  // Obsidian's quick switcher and command palette. Unlike `paletteOpen` they
  // fire inside the editor too, which binds neither chord.
  {
    id: 'quickSwitcher',
    keys: 'Ctrl + O',
    category: 'keyboard.category.global',
    description: 'keyboard.quickSwitcher',
  },
  {
    id: 'commandPalette',
    keys: 'Ctrl + P',
    category: 'keyboard.category.global',
    description: 'keyboard.commandPalette',
  },
  // The header's Back / Forward. GNOME can claim `Ctrl + Alt + ←/→` for
  // workspaces, so the mouse's back and forward buttons do the same.
  {
    id: 'navigateBack',
    keys: 'Ctrl + Alt + Arrow Left',
    category: 'keyboard.category.global',
    description: 'keyboard.navigateBack',
  },
  {
    id: 'navigateForward',
    keys: 'Ctrl + Alt + Arrow Right',
    category: 'keyboard.category.global',
    description: 'keyboard.navigateForward',
  },
  // On a canvas F6 is its toolbar's (`canvasFocusToolbar`), which hears it first.
  {
    id: 'nextPart',
    keys: 'F6',
    category: 'keyboard.category.global',
    description: 'keyboard.nextPart',
    condition: 'keyboard.condition.desktopOnly',
  },
  {
    id: 'previousPart',
    keys: 'Shift + F6',
    category: 'keyboard.category.global',
    description: 'keyboard.previousPart',
    condition: 'keyboard.condition.desktopOnly',
  },
  // F3 / Shift+F3 cycle matches in the in-page-find toolbar.
  // The matcher is responsible for actually wiring these (it listens
  // while the toolbar is open); listing them here makes them discoverable
  // in the KeyboardShortcuts help dialog and rebindable in Settings.
  {
    id: 'findInPageNext',
    keys: 'F3',
    category: 'keyboard.category.global',
    description: 'keyboard.findInPageNext',
    condition: 'keyboard.condition.findInPageOpen',
  },
  {
    id: 'findInPagePrev',
    keys: 'Shift + F3',
    category: 'keyboard.category.global',
    description: 'keyboard.findInPagePrev',
    condition: 'keyboard.condition.findInPageOpen',
  },
  {
    id: 'toggleSidebar',
    keys: 'Ctrl + B',
    category: 'keyboard.category.global',
    description: 'keyboard.toggleSidebar',
    // The window-level handler (`use-sidebar-keyboard.ts`) bails out
    // in a contenteditable, because TipTap maps Ctrl+B to Bold. Modelling that guard as the
    // `outsideEditor` condition makes it disjoint from the editor-scoped `bold`
    // entry (condition `inEditor`), so `findConflicts` does NOT flag the default
    // Ctrl+B pair (they never co-fire) while still flagging a wildcard global
    // action rebound onto Ctrl+B.
    condition: 'keyboard.condition.outsideEditor',
  },
  {
    id: 'toggleFocusMode',
    keys: 'F11',
    // F11 is Show Desktop there, and these are Safari's Reader.
    macKeys: 'Ctrl + Shift + R',
    category: 'keyboard.category.global',
    description: 'keyboard.toggleFocusMode',
  },
  {
    id: 'createNewPage',
    keys: 'Ctrl + N',
    category: 'keyboard.category.global',
    description: 'keyboard.createNewPage',
  },
  {
    id: 'quitApp',
    // macOS has ⌘Q in the app's menu, and Windows Alt+F4.
    keys: isWebKitGtk() ? 'Ctrl + Q' : '',
    category: 'keyboard.category.global',
    description: 'keyboard.quitApp',
  },
  {
    id: 'openSettings',
    keys: 'Ctrl + ,',
    category: 'keyboard.category.global',
    description: 'keyboard.openSettings',
  },
  {
    id: 'showShortcuts',
    keys: '?',
    category: 'keyboard.category.global',
    description: 'keyboard.showKeyboardShortcuts',
  },
  {
    id: 'closeOverlays',
    keys: 'Escape',
    category: 'keyboard.category.global',
    description: 'keyboard.closeOverlays',
    // Model the runtime guard explicitly. The window-level handler
    // (`useAppKeyboardShortcuts` `handleCloseOverlays`) only acts when an
    // overlay/editing surface is open and bails while typing in a field. That
    // precondition is disjoint from the other document-level Escape listeners
    // (`whenZoomed`/`withSelection`/`hasSelection`), so the default layered
    // Escape chain is correctly NOT flagged, while a rebind onto a chord a
    // wildcard always-on listener uses still surfaces.
    condition: 'keyboard.condition.whenOverlayOpen',
  },
  // Documentation-only: sonner's own hotkey (`ui/sonner.tsx`).
  {
    id: 'goToMessage',
    keys: 'F8',
    category: 'keyboard.category.global',
    description: 'keyboard.goToMessage',
    rebindable: false,
  },
  // Re-run the most recently invoked palette command
  // without opening the dialog. Mirrors Raycast's `⌘.` shortcut. When
  // there is no recent command yet the binding falls through to
  // opening the palette in commands mode (see `useAppKeyboardShortcuts`).
  //
  // Same chord as the editor's `collapseExpand` entry, but that one is
  // gated on a focused block (KEY_RULES + the BlockTree document
  // listener); this one is gated on NOT typing in a field, so the two
  // never fire together.
  {
    id: 'runLastCommand',
    keys: 'Ctrl + .',
    category: 'keyboard.category.global',
    description: 'keyboard.runLastCommand',
  },
  // Documentation-only: the palette's own keys (`CommandPalette.tsx`).
  {
    id: 'paletteOpenInNewTab',
    keys: 'Ctrl + Enter',
    category: 'keyboard.category.global',
    description: 'keyboard.paletteOpenInNewTab',
    condition: 'keyboard.condition.inPalette',
    rebindable: false,
  },
  {
    id: 'paletteRunNthRow',
    keys: '1 … 9',
    category: 'keyboard.category.global',
    description: 'keyboard.paletteRunNthRow',
    condition: 'keyboard.condition.paletteEmptyQuery',
    rebindable: false,
  },
  {
    id: 'paletteRowMenu',
    keys: 'Tab',
    category: 'keyboard.category.global',
    description: 'keyboard.paletteRowMenu',
    condition: 'keyboard.condition.inPalette',
    rebindable: false,
  },
  {
    id: 'palettePageRows',
    keys: 'Page Up / Page Down',
    category: 'keyboard.category.global',
    description: 'keyboard.palettePageRows',
    condition: 'keyboard.condition.inPalette',
    rebindable: false,
  },
  // Interface zoom. `Ctrl + +` covers the numpad plus and Shift+=.
  {
    id: 'interfaceZoomIn',
    keys: 'Ctrl + = / Ctrl + +',
    category: 'keyboard.category.global',
    description: 'keyboard.interfaceZoomIn',
    condition: 'keyboard.condition.desktopOnly',
  },
  {
    id: 'interfaceZoomOut',
    keys: 'Ctrl + -',
    category: 'keyboard.category.global',
    description: 'keyboard.interfaceZoomOut',
    condition: 'keyboard.condition.desktopOnly',
  },
  {
    id: 'interfaceZoomReset',
    keys: 'Ctrl + 0',
    category: 'keyboard.category.global',
    description: 'keyboard.interfaceZoomReset',
    condition: 'keyboard.condition.desktopOnly',
  },

  // Graph View: zoom controls
  {
    id: 'graphZoomIn',
    keys: '+ / =',
    category: 'keyboard.category.global',
    description: 'graph.zoomIn',
  },
  {
    id: 'graphZoomOut',
    keys: '-',
    category: 'keyboard.category.global',
    description: 'graph.zoomOut',
  },
  {
    id: 'graphZoomReset',
    keys: '0',
    category: 'keyboard.category.global',
    description: 'graph.zoomReset',
  },

  // Canvas: the keys of a canvas page, heard by its viewport, which keeps the ones it acts on from
  // the document's listeners. `+` and `-` are the `graphZoom*` bindings above; `0` is 100% here,
  // where it fits the graph. Shift + 1 cannot be a binding (it arrives as `!`), so Fit is `1`.
  {
    id: 'canvasActualSize',
    keys: '0',
    category: 'keyboard.category.canvas',
    description: 'canvas.zoomActual',
    condition: 'keyboard.condition.canvasFocused',
  },
  {
    id: 'canvasFit',
    keys: '1',
    category: 'keyboard.category.canvas',
    description: 'graph.zoomReset',
    condition: 'keyboard.condition.canvasFocused',
  },
  {
    id: 'canvasSelectAll',
    keys: 'Ctrl + A',
    category: 'keyboard.category.canvas',
    description: 'keyboard.canvasSelectAll',
    condition: 'keyboard.condition.canvasFocused',
  },
  {
    // Mid-drag it puts the cards back instead.
    id: 'canvasClearSelection',
    keys: 'Escape',
    category: 'keyboard.category.canvas',
    description: 'keyboard.clearSelection',
    condition: 'keyboard.condition.canvasFocused',
  },
  {
    id: 'canvasDelete',
    keys: 'Delete / Backspace',
    category: 'keyboard.category.canvas',
    description: 'keyboard.canvasDelete',
    condition: 'keyboard.condition.canvasFocused',
  },
  {
    id: 'canvasEditCard',
    keys: 'Enter / F2',
    category: 'keyboard.category.canvas',
    description: 'keyboard.canvasEditCard',
    condition: 'keyboard.condition.canvasFocused',
  },
  {
    id: 'canvasNewCard',
    keys: 'N',
    category: 'keyboard.category.canvas',
    description: 'keyboard.canvasNewCard',
    condition: 'keyboard.condition.canvasFocused',
  },
  // Documentation-only: the open editor hears Escape itself, as it does in an outline.
  {
    id: 'canvasFinishEditing',
    keys: 'Escape',
    category: 'keyboard.category.canvas',
    description: 'keyboard.canvasFinishEditing',
    condition: 'keyboard.condition.inEditor',
    rebindable: false,
  },
  // Documentation-only: one row stands for four keys, each with its own direction.
  {
    id: 'canvasNudge',
    keys: 'Arrow keys',
    category: 'keyboard.category.canvas',
    description: 'keyboard.canvasNudge',
    condition: 'keyboard.condition.canvasFocused',
    rebindable: false,
  },
  {
    id: 'canvasNudgeFar',
    keys: 'Shift + Arrow keys',
    category: 'keyboard.category.canvas',
    description: 'keyboard.canvasNudgeFar',
    condition: 'keyboard.condition.canvasFocused',
    rebindable: false,
  },
  {
    // A single selected card: Right and Down grow it, Left and Up shrink it. The same keys move a
    // table's row or column, but only in an editor, whose keys the canvas leaves alone.
    id: 'canvasResize',
    keys: 'Alt + Shift + Arrow keys',
    category: 'keyboard.category.canvas',
    description: 'keyboard.canvasResize',
    condition: 'keyboard.condition.canvasFocused',
    rebindable: false,
  },
  {
    // A single selected card: a card on that side of it, connected from it, as a click on its dot.
    id: 'canvasNewConnectedCard',
    keys: 'Alt + Arrow keys',
    category: 'keyboard.category.canvas',
    description: 'keyboard.canvasNewConnectedCard',
    condition: 'keyboard.condition.canvasFocused',
    rebindable: false,
  },
  {
    id: 'canvasMenu',
    keys: 'Shift + F10',
    category: 'keyboard.category.canvas',
    description: 'keyboard.canvasMenu',
    condition: 'keyboard.condition.canvasFocused',
  },
  {
    // Tab walks the cards, so this is the keyboard's way into the floating toolbar. F6 too:
    // GNOME keeps Alt + F10 for maximizing the window.
    id: 'canvasFocusToolbar',
    keys: 'Alt + F10 / F6',
    category: 'keyboard.category.canvas',
    description: 'keyboard.canvasFocusToolbar',
    condition: 'keyboard.condition.canvasFocused',
  },
  // Documentation-only: the viewport hears Tab through `isTabKey`, as WebKitGTK sends Shift + Tab
  // as `Unidentified`, and past either end leaves it to the browser, which moves the focus on.
  {
    id: 'canvasNextCard',
    keys: 'Tab',
    category: 'keyboard.category.canvas',
    description: 'keyboard.canvasNextCard',
    condition: 'keyboard.condition.canvasFocused',
    rebindable: false,
  },
  {
    id: 'canvasPreviousCard',
    keys: 'Shift + Tab',
    category: 'keyboard.category.canvas',
    description: 'keyboard.canvasPreviousCard',
    condition: 'keyboard.condition.canvasFocused',
    rebindable: false,
  },

  // Page Editor
  {
    id: 'exportPageMarkdown',
    keys: 'Ctrl + Shift + E',
    category: 'keyboard.category.pageEditor',
    description: 'keyboard.exportPageMarkdown',
    condition: 'keyboard.condition.inPageEditor',
  },
  {
    id: 'showPageInGraph',
    keys: 'Ctrl + Shift + G',
    category: 'keyboard.category.pageEditor',
    description: 'keyboard.showPageInGraph',
    condition: 'keyboard.condition.inPageEditor',
  },
  {
    // The Blocks | Page switch of a page or the journal's day; `Ctrl + E` as in Obsidian.
    id: 'togglePageMode',
    keys: 'Ctrl + E / Ctrl + Shift + M',
    category: 'keyboard.category.pageEditor',
    description: 'keyboard.togglePageMode',
    condition: 'keyboard.condition.inPageEditor',
  },
  {
    id: 'savePageSource',
    keys: 'Ctrl + S',
    category: 'keyboard.category.pageEditor',
    description: 'keyboard.savePageSource',
    condition: 'keyboard.condition.inPageSource',
  },

  // Tabs — after the TabBar is shell-wide on desktop, so the
  // tab-management shortcuts apply everywhere, not just inside the editor.
  // The `desktopOnly` condition matches the runtime gate in App.tsx: off on a
  // touch phone (`useIsTouch() && usePhoneLayout()`), on in a narrow mouse window.
  {
    id: 'openInNewTab',
    keys: 'Ctrl + T',
    category: 'keyboard.category.tabs',
    description: 'keyboard.openInNewTab',
    condition: 'keyboard.condition.desktopOnly',
  },
  {
    id: 'closeActiveTab',
    keys: 'Ctrl + W',
    category: 'keyboard.category.tabs',
    description: 'keyboard.closeActiveTab',
    condition: 'keyboard.condition.desktopOnly',
  },
  {
    id: 'nextTab',
    keys: 'Ctrl + Tab',
    macKeys: 'Control + Tab',
    category: 'keyboard.category.tabs',
    description: 'keyboard.nextTab',
    condition: 'keyboard.condition.desktopOnly',
  },
  {
    id: 'previousTab',
    keys: 'Ctrl + Shift + Tab',
    macKeys: 'Control + Shift + Tab',
    category: 'keyboard.category.tabs',
    description: 'keyboard.previousTab',
    condition: 'keyboard.condition.desktopOnly',
  },
  {
    id: 'reopenClosedTab',
    keys: 'Ctrl + Shift + T',
    category: 'keyboard.category.tabs',
    description: 'keyboard.reopenClosedTab',
    condition: 'keyboard.condition.desktopOnly',
  },
  // Obsidian's and the browsers' digit row: tab N, and `Ctrl + 9` the last tab.
  {
    id: 'selectTab1',
    keys: 'Ctrl + 1',
    category: 'keyboard.category.tabs',
    description: 'keyboard.selectTab1',
    condition: 'keyboard.condition.desktopOnly',
  },
  {
    id: 'selectTab2',
    keys: 'Ctrl + 2',
    category: 'keyboard.category.tabs',
    description: 'keyboard.selectTab2',
    condition: 'keyboard.condition.desktopOnly',
  },
  {
    id: 'selectTab3',
    keys: 'Ctrl + 3',
    category: 'keyboard.category.tabs',
    description: 'keyboard.selectTab3',
    condition: 'keyboard.condition.desktopOnly',
  },
  {
    id: 'selectTab4',
    keys: 'Ctrl + 4',
    category: 'keyboard.category.tabs',
    description: 'keyboard.selectTab4',
    condition: 'keyboard.condition.desktopOnly',
  },
  {
    id: 'selectTab5',
    keys: 'Ctrl + 5',
    category: 'keyboard.category.tabs',
    description: 'keyboard.selectTab5',
    condition: 'keyboard.condition.desktopOnly',
  },
  {
    id: 'selectTab6',
    keys: 'Ctrl + 6',
    category: 'keyboard.category.tabs',
    description: 'keyboard.selectTab6',
    condition: 'keyboard.condition.desktopOnly',
  },
  {
    id: 'selectTab7',
    keys: 'Ctrl + 7',
    category: 'keyboard.category.tabs',
    description: 'keyboard.selectTab7',
    condition: 'keyboard.condition.desktopOnly',
  },
  {
    id: 'selectTab8',
    keys: 'Ctrl + 8',
    category: 'keyboard.category.tabs',
    description: 'keyboard.selectTab8',
    condition: 'keyboard.condition.desktopOnly',
  },
  {
    id: 'selectLastTab',
    keys: 'Ctrl + 9',
    category: 'keyboard.category.tabs',
    description: 'keyboard.selectLastTab',
    condition: 'keyboard.condition.desktopOnly',
  },
  {
    id: 'closeTabOnFocus',
    keys: 'Delete / Backspace',
    category: 'keyboard.category.tabs',
    description: 'keyboard.closeTabOnFocus',
    condition: 'keyboard.condition.tabFocused',
  },

  // Editor Formatting
  // Bold (Ctrl+B) and Italic (Ctrl+I) are TipTap StarterKit defaults
  // (the `Bold`/`Italic` extensions in `use-roving-editor.ts`). Their keymaps
  // live inside the ProseMirror extensions, NOT routed through
  // `matchesShortcutBinding`/`getShortcutKeys`, so they are documentation-only
  // (`rebindable: false`) like `insertLineBreak`. Before this entry existed
  // they were invisible to `findConflicts`, so Settings advertised Ctrl+B /
  // Ctrl+I as "free" even though TipTap already owns them. They are flagged
  // `documentLevel` so the cross-category pass reserves the chord
  // against an always-on listener rebound onto it (e.g. a global wildcard
  // dropped onto Ctrl+B): the editor keymap fires on the bubbling keydown the
  // window-level listeners also see. `toggleSidebar` itself carries the
  // disjoint `outsideEditor` condition (its handler bails while editing — see
  // `use-sidebar-keyboard.ts`), so the default Ctrl+B pair stays unflagged.
  {
    id: 'bold',
    keys: 'Ctrl + B',
    category: 'keyboard.category.editorFormatting',
    description: 'keyboard.bold',
    condition: 'keyboard.condition.inEditor',
    rebindable: false,
    documentLevel: true,
  },
  {
    id: 'italic',
    keys: 'Ctrl + I',
    category: 'keyboard.category.editorFormatting',
    description: 'keyboard.italic',
    condition: 'keyboard.condition.inEditor',
    rebindable: false,
    documentLevel: true,
  },
  {
    // `Ctrl + E` belongs to `togglePageMode`, as Obsidian's edit/read toggle.
    id: 'inlineCode',
    keys: 'Ctrl + Shift + K',
    category: 'keyboard.category.editorFormatting',
    description: 'keyboard.inlineCode',
  },
  {
    // Rebound from the low-mnemonic `Ctrl+Shift+X` to `Ctrl+Shift+S`.
    id: 'strikethrough',
    keys: 'Ctrl + Shift + S',
    category: 'keyboard.category.editorFormatting',
    description: 'keyboard.strikethrough',
  },
  {
    id: 'highlight',
    keys: 'Ctrl + Shift + H',
    category: 'keyboard.category.editorFormatting',
    description: 'keyboard.highlight',
  },
  {
    // Underline mark. Ctrl+U is the near-universal underline combo.
    id: 'underline',
    keys: 'Ctrl + U',
    category: 'keyboard.category.editorFormatting',
    description: 'keyboard.underline',
  },
  {
    // As Google Docs.
    id: 'clearFormatting',
    keys: 'Ctrl + \\',
    category: 'keyboard.category.editorFormatting',
    description: 'keyboard.clearFormatting',
  },
  {
    id: 'codeBlock',
    keys: 'Ctrl + Shift + C',
    category: 'keyboard.category.editorFormatting',
    description: 'keyboard.codeBlock',
  },
  {
    id: 'priority1',
    keys: 'Ctrl + Shift + 1',
    macKeys: 'Ctrl + Alt + Shift + 1',
    category: 'keyboard.category.editorFormatting',
    description: 'keyboard.priority1',
  },
  {
    id: 'priority2',
    keys: 'Ctrl + Shift + 2',
    macKeys: 'Ctrl + Alt + Shift + 2',
    category: 'keyboard.category.editorFormatting',
    description: 'keyboard.priority2',
  },
  {
    id: 'priority3',
    keys: 'Ctrl + Shift + 3',
    macKeys: 'Ctrl + Alt + Shift + 3',
    category: 'keyboard.category.editorFormatting',
    description: 'keyboard.priority3',
  },
  {
    id: 'linkPopover',
    keys: 'Ctrl + K',
    category: 'keyboard.category.editorFormatting',
    description: 'keyboard.linkPopover',
  },
  {
    // Documentation-only: the TipTap extensions delete the chip whole on
    // Backspace (`tag-ref.ts`, `block-link.ts`, `block-ref.ts`).
    id: 'backspaceChip',
    keys: 'Backspace',
    category: 'keyboard.category.editorFormatting',
    description: 'keyboard.backspaceChip',
    condition: 'keyboard.condition.afterChip',
    rebindable: false,
  },

  // Spaces — `Alt + 1`…`Alt + 9` jump to the Nth space in the alphabetical
  // `availableSpaces` order; `Ctrl + 1`…`Ctrl + 9` select tabs, as in Obsidian.
  // Not `Ctrl + Alt + N`: `heading1`-`heading6` own it.
  {
    id: 'switchSpace1',
    keys: 'Alt + 1',
    category: 'keyboard.category.spaces',
    description: 'keyboard.switchSpace1',
  },
  {
    id: 'switchSpace2',
    keys: 'Alt + 2',
    category: 'keyboard.category.spaces',
    description: 'keyboard.switchSpace2',
  },
  {
    id: 'switchSpace3',
    keys: 'Alt + 3',
    category: 'keyboard.category.spaces',
    description: 'keyboard.switchSpace3',
  },
  {
    id: 'switchSpace4',
    keys: 'Alt + 4',
    category: 'keyboard.category.spaces',
    description: 'keyboard.switchSpace4',
  },
  {
    id: 'switchSpace5',
    keys: 'Alt + 5',
    category: 'keyboard.category.spaces',
    description: 'keyboard.switchSpace5',
  },
  {
    id: 'switchSpace6',
    keys: 'Alt + 6',
    category: 'keyboard.category.spaces',
    description: 'keyboard.switchSpace6',
  },
  {
    id: 'switchSpace7',
    keys: 'Alt + 7',
    category: 'keyboard.category.spaces',
    description: 'keyboard.switchSpace7',
  },
  {
    id: 'switchSpace8',
    keys: 'Alt + 8',
    category: 'keyboard.category.spaces',
    description: 'keyboard.switchSpace8',
  },
  {
    id: 'switchSpace9',
    keys: 'Alt + 9',
    category: 'keyboard.category.spaces',
    description: 'keyboard.switchSpace9',
  },

  // Suggestion Popup
  {
    id: 'suggestionClose',
    keys: 'Escape',
    category: 'keyboard.category.suggestionPopup',
    description: 'keyboard.suggestionClose',
    condition: 'keyboard.condition.popupOpen',
  },
  {
    id: 'suggestionPassSpace',
    keys: 'Space',
    category: 'keyboard.category.suggestionPopup',
    description: 'keyboard.suggestionPassSpace',
    condition: 'keyboard.condition.popupOpen',
  },
  {
    id: 'suggestionAutocomplete',
    keys: 'Tab',
    category: 'keyboard.category.suggestionPopup',
    description: 'keyboard.suggestionAutocomplete',
    condition: 'keyboard.condition.popupOpen',
  },
]
