/**
 * BlockContextMenu — shared types.
 *
 * Extracted from `BlockContextMenu.tsx` so the menu shell, the label/hint
 * helpers and any future sub-components can share these types WITHOUT importing
 * back from `BlockContextMenu.tsx` (which would close an import cycle the
 * `frontend import cycles (zero)` hook forbids). Mirrors the AddFilterPopover
 * split (`add-filter/vocab.ts`).
 */

import type { BlockActions } from '@/components/block-tree/use-block-actions'
import type { BlockTypeToken } from '@/lib/block-type-convert'

/**
 * Every row the block menu can show, by the action it runs: the one list the
 * *Edit as Markdown* buffer's block menu answers to, each row there or left
 * out with a reason.
 */
export const BLOCK_MENU_ACTION_IDS = [
  'cut',
  'copy',
  'paste',
  'copyPageLink',
  'copyLink',
  'copyAs',
  'copyBlockRef',
  'copyPageRef',
  'copyBlockContent',
  'copyPlainText',
  'copyMarkdown',
  'share',
  'select',
  'openInNewTab',
  'openInSidePane',
  'openLink',
  'copyUrl',
  'cycleTodo',
  'setTodo',
  'dueDate',
  'cyclePriority',
  'clearPriority',
  'insertEmoji',
  'turnInto',
  'moveArrange',
  'indent',
  'dedent',
  'moveUp',
  'moveDown',
  'moveToPage',
  'duplicate',
  'merge',
  'collapse',
  'zoomIn',
  'history',
  'properties',
  'delete',
] as const

export type BlockMenuActionId = (typeof BLOCK_MENU_ACTION_IDS)[number]

/**
 * A row of the block menu: one of {@link BLOCK_MENU_ACTION_IDS}, or *Read aloud*, which only the
 * block tree's own menu shows (page mode's and the buffer's menus name their rows by
 * `actionIds`).
 */
export type BlockMenuRowId = BlockMenuActionId | 'readAloud'

export interface BlockContextMenuProps {
  blockId: string
  position: { x: number; y: number }
  onClose: () => void
  /** What the menu was opened on, whose scrolling moves it. */
  triggerRef?: React.RefObject<HTMLElement | null> | undefined
  /**
   * The per-block action callbacks, passed as a single cohesive
   * bag instead of ~15 individual optional props. This is the same `BlockActions`
   * registry that `useBlockActions()` publishes, so `SortableBlock` forwards it
   * verbatim (`actions={useBlockActions()}`) rather than re-drilling each
   * callback by hand.
   *
   * The prop is REQUIRED: a caller cannot silently forget to wire the
   * actions and end up with a dead menu — the type system forces the bag to be
   * present. Individual entries inside the bag remain optional; a missing key
   * means "this affordance is not available here" and the corresponding menu
   * item is omitted (the long-standing conditional-group behaviour).
   *
   * The action keys consumed by this menu are: `onOpenLinkInNewTab`, `onDelete`, `onIndent`,
   * `onDedent`, `onToggleTodo`, `onTogglePriority`, `onToggleCollapse`,
   * `onMoveUp`, `onMoveDown`, `onMerge`, `onDuplicate`, `onShowHistory`,
   * `onShowProperties`, `onZoomIn`, `onTurnInto`, `onBatchDelete`, `onBatchSetTodo`,
   * `onBatchMove`, `onBatchCycleTodo`, `onBatchTurnInto`, `onBatchToggleCollapse`, `onMoveToPage`, `onCopy`, `onPaste`, `onInsertEmoji`, `onBatchCyclePriority`, `onOpenDatePicker`, `onSetDueDate`, and `onSelect`.
   */
  actions: BlockActions
  /** How many blocks *Delete* takes with a selection, those under it too, where nothing asks before it does. */
  deleteCount?: number | undefined
  hasChildren?: boolean | undefined
  isCollapsed?: boolean | undefined
  todoState?: (string | null) | undefined
  priority?: (string | null) | undefined
  /** Due date, YYYY-MM-DD: with one, *Due date* offers *No date*. */
  dueDate?: (string | null) | undefined
  /** URL of external link under cursor (for Copy URL action). */
  linkUrl?: string | undefined
  /** Target id of the `[[link]]` / `((ref))` chip under the cursor ("Open in new tab"). */
  pageLinkId?: string | undefined
  /**
   * Id used by the "Page reference" action (`[[ULID]]`). When the
   * menu's block IS a page this is the block's own id; otherwise it is the id
   * of the containing page. Resolved by `SortableBlock` from the per-page store
   * (no extra IPC). Omitted when the containing page is unknown, in which case
   * the "Page reference" item is hidden. "Block reference"
   * (`((ULID))`) always uses `blockId` directly and needs no extra prop.
   */
  pageRefId?: string | undefined
  /** Current block type, used to indicate the active option in "Turn into". */
  activeBlockType?: BlockTypeToken | undefined
  /**
   * The active multi-selection (global `selectedBlockIds`). When this
   * contains more than one block the page store holds AND includes the
   * right-clicked block, the menu enters "bulk" mode: Delete / TODO / Priority /
   * Move ops apply to those blocks instead of just this one. Otherwise the
   * menu behaves exactly as before — single-block ops only.
   *
   * Normally OMITTED. The menu subscribes to the global selection
   * itself (below), so the per-row `SortableBlock` need not subscribe
   * to the whole `selectedBlockIds` array (an O(N) re-render
   * cascade on every toggle). The subscription lives here because the menu is
   * the only consumer and it only mounts while open — closed-menu rows pay
   * nothing. This prop remains an explicit override (used by tests) and, when
   * provided, fully replaces the store read.
   */
  selectedBlockIds?: string[] | undefined
  /** Only these rows; every row when unset. */
  actionIds?: ReadonlySet<BlockMenuActionId> | undefined
  /** Open with *Turn into* open. */
  opensTurnInto?: boolean | undefined
}

export interface MenuItem {
  /** The action the row runs; a Turn into row shares its toggle's. */
  id: BlockMenuRowId
  label: string
  icon: React.ReactNode
  action: (() => void | Promise<void>) | undefined
  tone?: 'destructive'
  /** The row's shortcut, in the catalog's `Ctrl + K` format, drawn by `Kbd`. */
  shortcut?: string
  /** What the label leaves out, faint at the row's end: the day *Next week* is. */
  note?: string
  /** When the shortcut applies, after it: "(when empty)". */
  shortcutNote?: string
  /** #264 — marks the active block type inside the "Turn into" group. */
  active?: boolean
  /**
   * Indent the whole row one level (e.g. the "Turn into" child type
   * options nested under the parent toggle). Declared at the row level so the
   * indent is applied identically to both the actionable button and the
   * non-interactive active indicator (the flat render loop + roving-focus
   * forbid a wrapping `<div>`).
   */
  indented?: boolean
  /**
   * A second indent level: a disclosure inside a disclosure (Turn into → Callout
   * → its variants). The rows render in their own labelled group.
   */
  nested?: boolean
  /**
   * Marks a disclosure toggle ("Turn into", "Move & arrange").
   * When set, the row renders a trailing chevron (right when collapsed, down
   * when expanded) in place of a shortcut hint, and carries `aria-expanded` +
   * `aria-controls` so screen readers announce the parent/child relationship to
   * the inline-expanded options group it controls (see `disclosureId`).
   */
  expanded?: boolean
  /**
   * Id of the inline-expanded options group this row participates in.
   * On a toggle row (with `expanded`) it is the `aria-controls` target; on an
   * `indented` child row it is the id of the wrapping `role="group"`. Lets the
   * menu host more than one disclosure group ("Turn into" and "Move & arrange")
   * with distinct ids.
   */
  disclosureId?: string
  /**
   * Accessible label for the wrapping `role="group"` of `indented`
   * child rows (e.g. "Turn into", "Move & arrange"), announced to AT.
   */
  disclosureLabel?: string
}
