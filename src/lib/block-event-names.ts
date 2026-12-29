/**
 * Block event name constants — the single source of truth for the typed names
 * exchanged between producers (toolbar / inline controls / roving editor) and
 * the focus-keyed block command bus / BlockTree.
 *
 * Kept in a leaf module (it imports nothing from `block-events` or
 * `block-command-bus`) so the bus can reference the `BLOCK_EVENTS` *type* and
 * `block-events` can use the *value* without forming an import cycle.
 * `block-events.ts` re-exports `BLOCK_EVENTS` so existing
 * `import { BLOCK_EVENTS } from '@/lib/block-events'` call sites keep working.
 */
export const BLOCK_EVENTS = {
  OPEN_DATE_PICKER: 'open-date-picker',
  OPEN_DUE_DATE_PICKER: 'open-due-date-picker',
  OPEN_SCHEDULED_DATE_PICKER: 'open-scheduled-date-picker',
  TOGGLE_TODO_STATE: 'toggle-todo-state',
  OPEN_BLOCK_PROPERTIES: 'open-block-properties',
  OPEN_QUERY_BUILDER: 'open-query-builder',
  // Toolbar emoji button: opens the browse-grid emoji picker dialog for
  // the focused block (same dialog the `/emoji` slash command opens).
  OPEN_EMOJI_PICKER: 'open-emoji-picker',
  // More's *Attach file…*: opens the file chooser for the focused block, as `/attach` does.
  ATTACH_FILE: 'attach-file',
  CYCLE_PRIORITY: 'cycle-priority',
  SET_PRIORITY_1: 'set-priority-1',
  SET_PRIORITY_2: 'set-priority-2',
  SET_PRIORITY_3: 'set-priority-3',
  INSERT_DIVIDER: 'insert-divider',
  INSERT_CALLOUT: 'insert-callout',
  // Turn-into menu: convert the focused block's type. `detail.type` is
  // a BlockTypeToken; the handler runs `convertBlockContent` + `applyContentEdit`.
  TURN_INTO_BLOCK: 'turn-into-block',
  // A paste the editor hands to the block path: converted
  // pasted text or clipboard HTML written as Document text (`kind: 'text'`).
  // The focused BlockTree materializes it via `pasteBlocks(focusedBlockId, input)`.
  PASTE_BLOCKS: 'paste-blocks',
  // The editor's undo took back a change that cleared the focused
  // block's list style: `detail.style` is the style to write back.
  RESTORE_LIST_STYLE: 'restore-list-style',
} as const

/**
 * Cross-process Tauri event name emitted by the materializer after a block's
 * properties change — mirrors `EVENT_PROPERTY_CHANGED` in
 * `src-tauri/agaric-sync/src/sync_events.rs`. Single source of truth for
 * `property-keys-cache.ts`, `property-values-cache.ts`, and
 * `block-property-events.ts`.
 */
export const EVENT_PROPERTY_CHANGED = 'block:properties-changed'
