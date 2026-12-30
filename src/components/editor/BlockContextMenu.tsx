/**
 * BlockContextMenu — floating context menu for mobile long-press / desktop right-click.
 *
 * Renders at an absolute screen position via a React portal so it is never
 * clipped by overflow containers; on a phone it is a bottom sheet instead
 * (`MenuSheet`). Provides quick access to block actions
 * that are otherwise only available on hover (delete, indent, dedent) plus
 * task-state and priority toggles.
 *
 * Closes on: action selected, click outside, or Escape.
 */

import { autoUpdate, computePosition, flip, offset, shift, size } from '@floating-ui/dom'
import {
  ArrowLeftToLine,
  ArrowRightToLine,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  ClipboardPaste,
  Clock,
  Copy,
  CopyCheck,
  CopyPlus,
  ExternalLink,
  FileOutput,
  Link2,
  Merge,
  MoveDown,
  MoveUp,
  MoveVertical,
  PanelRight,
  FileText,
  Replace,
  Scissors,
  Share2,
  Settings2,
  Signal,
  Smile,
  SquareDashedMousePointer,
  Trash2,
  ZoomIn,
} from 'lucide-react'
import { useCallback, useContext, useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { StoreApi } from 'zustand'
import { useShallow } from 'zustand/react/shallow'

import {
  copyBlockLink,
  copyBlocks,
  copyBlocksAs,
  selectionByPage,
} from '@/components/block-tree/copy-blocks'
import { shareBlocks } from '@/components/block-tree/share-blocks'
import { focusCursorRow } from '@/components/block-tree/use-ticked-block-keys'
import {
  getPriorityLabel,
  getTodoLabel,
  priorityHint,
  indentHint,
  shortcutHint,
  turnIntoHint,
} from '@/components/editor/block-context-menu/hints'
import { renderItem as renderMenuItem } from '@/components/editor/block-context-menu/menu-row'
import { useReadAloudRow } from '@/components/editor/block-context-menu/read-aloud-row'
import type {
  BlockContextMenuProps,
  BlockMenuActionId,
  MenuItem,
} from '@/components/editor/block-context-menu/types'
import { CALLOUT_CONFIG, CALLOUT_TYPES } from '@/components/RichContentRenderer/context'
import { MenuSheet } from '@/components/ui/menu-sheet'
import { Separator } from '@/components/ui/separator'
import { anchorSlug, scrollToAnchor } from '@/editor/heading-anchor'
import { useIsTouch } from '@/hooks/useIsTouch'
import { useKeyboardHints } from '@/hooks/useKeyboardHints'
import { moveMenuFocus } from '@/hooks/useListKeyboardNavigation'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { noteOpener, rememberFocus, useGiveBackOnClose } from '@/hooks/useReturnFocus'
import { useOpenInSidePane } from '@/hooks/useSidePane'
import { shownText } from '@/hooks/useUndoShortcuts'
import { parseAttachmentRef } from '@/lib/attachment-ref'
import { openAttachmentLink } from '@/lib/attachment-utils'
import type { BlockTypeToken } from '@/lib/block-type-convert'
import { writeText } from '@/lib/clipboard'
import { DATE_ICONS } from '@/lib/date-icons'
import { dayFromToday, formatShortDay, nextWeekDay } from '@/lib/date-utils'
import { keepFocusThatMovedOn } from '@/lib/keep-focus-that-moved-on'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { openUrl } from '@/lib/open-url'
import { isAndroid } from '@/lib/platform'
import { nextPriority } from '@/lib/priority-levels'
import { headingLevel } from '@/lib/section-fold'
import { TURN_INTO_OPTIONS, turnIntoTypeKey } from '@/lib/slash-commands'
import { TASK_STATES } from '@/lib/task-states'
import type { FlatBlock, SelectionMoveKind } from '@/lib/tree-utils'
import { isAllowedUrl } from '@/lib/url-validation'
import { cn } from '@/lib/utils'
import { useBlockStore } from '@/stores/blocks'
import {
  forEachPageStore,
  PageBlockContext,
  type PageBlockState,
  storeOwnsBlock,
  usePageBlockStoreOptional,
} from '@/stores/page-blocks'

// Re-export the public type from its leaf module so external code keeps
// importing it from `@/components/editor/BlockContextMenu` unchanged.
export type { BlockContextMenuProps } from '@/components/editor/block-context-menu/types'

// Whether the last input was a key press, tracked as a Radix menu tracks it. A
// menu the keyboard opened focuses its first row; one a pointer opened focuses
// itself, or the row would draw the ring the browser gives any focus that
// follows a key press, which a right click on text does not reset.
let keyboardUsedLast = false
document.addEventListener('keydown', () => (keyboardUsedLast = true), true)
document.addEventListener('pointerdown', () => (keyboardUsedLast = false), true)

/** Translate fn shape used by the pure builders below. */
type TFn = ReturnType<typeof useTranslation>['t']

/**
 * Everything `buildMenuGroups` needs. Passing a single context object keeps the
 * builder a PURE module-level function (no hooks), so all the branchy
 * group-assembly logic lives outside the component body and stops inflating its
 * cyclomatic complexity. Behaviour is identical to the previous inline code.
 */
interface MenuGroupContext {
  t: TFn
  blockId: string
  onClose: () => void
  actions: BlockContextMenuProps['actions']
  isBulk: boolean
  /** The selected blocks the menu acts on, those of the journal's other days last; `null` for its one block. */
  bulkIds: string[] | null
  deleteCount: number | undefined
  /** Those of `bulkIds` that are on this page. */
  ownIds: string[]
  dispatch: (
    action: ((blockId: string) => void | Promise<unknown>) | undefined,
    batch?: (ids: string[]) => void | Promise<void>,
  ) => void
  handleAction: (action: ((blockId: string) => void | Promise<unknown>) | undefined) => void
  handleBulkAction: (
    action: ((blockId: string) => void | Promise<unknown>) | undefined,
    ids: string[],
  ) => void
  hasChildren: boolean | undefined
  isCollapsed: boolean | undefined
  todoState: (string | null) | undefined
  priority: (string | null) | undefined
  dueDate: (string | null) | undefined
  linkUrl: string | undefined
  pageLinkId: string | undefined
  /** Whether there is a side pane to open a page link in (`useOpenInSidePane`). */
  hasSidePane: boolean
  pageRefId: string | undefined
  /**
   * The containing page's flat block list — the serialization source for the
   * content-copy items. Empty when the menu renders outside a
   * `PageBlockStoreProvider` (isolated tests), which gates those items off.
   */
  blocks: FlatBlock[]
  pageStore: StoreApi<PageBlockState> | null
  activeBlockType: BlockTypeToken | undefined
  turnIntoOpen: boolean
  setTurnIntoOpen: React.Dispatch<React.SetStateAction<boolean>>
  turnIntoGroupId: string
  calloutOpen: boolean
  setCalloutOpen: React.Dispatch<React.SetStateAction<boolean>>
  calloutGroupId: string
  moveArrangeOpen: boolean
  setMoveArrangeOpen: React.Dispatch<React.SetStateAction<boolean>>
  moveArrangeGroupId: string
  dueDateOpen: boolean
  setDueDateOpen: React.Dispatch<React.SetStateAction<boolean>>
  dueDateGroupId: string
  copyAsOpen: boolean
  setCopyAsOpen: React.Dispatch<React.SetStateAction<boolean>>
  copyAsGroupId: string
  actionIds: BlockContextMenuProps['actionIds']
  /** Whether *Select* is offered: on touch, on a block not selected yet. */
  canSelect: boolean
  /** The *Read aloud* row, or `null` where it is not offered. */
  readAloudRow: MenuItem | null
}

/** Group 1: the (single or bulk) Delete row. */
function buildDeleteGroup(ctx: MenuGroupContext): MenuItem[] {
  const { t, isBulk, bulkIds, onClose, handleAction, handleBulkAction, actions, actionIds } = ctx
  const { onDelete, onBatchDelete } = actions
  // In bulk mode prefer the batch delete
  // (`onBatchDelete`: confirm dialog + undo toast) over looping `onDelete`.
  const deleteAction = isBulk
    ? onBatchDelete
      ? () => {
          onBatchDelete()
          onClose()
        }
      : onDelete && bulkIds
        ? () => handleBulkAction(onDelete, bulkIds)
        : undefined
    : onDelete
      ? () => handleAction(onDelete)
      : undefined
  return [
    {
      id: 'delete',
      label:
        isBulk && bulkIds
          ? t('contextMenu.deleteSelected', { count: ctx.deleteCount ?? bulkIds.length })
          : t('contextMenu.delete'),
      icon: <Trash2 />,
      action: deleteAction,
      tone: 'destructive',
      // The key of selected blocks. Page mode and the Markdown buffer, which name their rows,
      // have no such key: there `Backspace` deletes a block that is empty.
      ...(actionIds === undefined
        ? { shortcut: shortcutHint('deleteSelectedBlocks') }
        : isBulk
          ? {}
          : { shortcut: shortcutHint('deleteBlock'), shortcutNote: t('contextMenu.whenEmpty') }),
    },
  ]
}

/**
 * The collapsible "Move & arrange" children: Indent / Dedent, Move up/down,
 * Duplicate, Merge. Indent/Dedent sit with the move ops so the top-level
 * menu stays compact; they keep their single-press chords
 * for the keyboard.
 */
function buildMoveArrangeChildren(ctx: MenuGroupContext): MenuItem[] {
  const { t, dispatch, handleAction, isBulk, bulkIds, ownIds, actions, moveArrangeGroupId } = ctx
  const {
    onIndent,
    onDedent,
    onMoveUp,
    onMoveDown,
    onDuplicate,
    onMerge,
    onBatchMove,
    onMoveToPage,
  } = actions
  const disclosureLabel = t('contextMenu.moveArrange')
  const batchMove = (kind: SelectionMoveKind) =>
    onBatchMove && ((ids: string[]) => onBatchMove(ids, kind))
  return [
    {
      id: 'indent',
      label: t('contextMenu.indent'),
      icon: <ArrowRightToLine />,
      action: onIndent ? () => dispatch(onIndent, batchMove('indent')) : undefined,
      shortcut: indentHint('indentBlock'),
      indented: true,
      disclosureId: moveArrangeGroupId,
      disclosureLabel,
    },
    {
      id: 'dedent',
      label: t('contextMenu.dedent'),
      icon: <ArrowLeftToLine />,
      action: onDedent ? () => dispatch(onDedent, batchMove('dedent')) : undefined,
      shortcut: indentHint('dedentBlock'),
      indented: true,
      disclosureId: moveArrangeGroupId,
      disclosureLabel,
    },
    {
      id: 'moveUp',
      label: t('contextMenu.moveUp'),
      icon: <MoveUp />,
      action: onMoveUp ? () => dispatch(onMoveUp, batchMove('up')) : undefined,
      shortcut: shortcutHint('moveBlockUp'),
      indented: true,
      disclosureId: moveArrangeGroupId,
      disclosureLabel,
    },
    {
      id: 'moveDown',
      label: t('contextMenu.moveDown'),
      icon: <MoveDown />,
      action: onMoveDown ? () => dispatch(onMoveDown, batchMove('down')) : undefined,
      shortcut: shortcutHint('moveBlockDown'),
      indented: true,
      disclosureId: moveArrangeGroupId,
      disclosureLabel,
    },
    {
      id: 'moveToPage',
      label: t('contextMenu.moveToPage'),
      icon: <FileOutput />,
      // Of blocks on several days, each day's bar moves its own.
      action:
        onMoveToPage && ownIds.length >= (bulkIds?.length ?? 0)
          ? () => dispatch((id) => onMoveToPage([id]), onMoveToPage)
          : undefined,
      indented: true,
      disclosureId: moveArrangeGroupId,
      disclosureLabel,
    },
    // Duplicate the block + its subtree. Single-block only: in
    // bulk mode the action is omitted.
    ...(onDuplicate && !isBulk
      ? [
          {
            id: 'duplicate' as const,
            label: t('contextMenu.duplicate'),
            icon: <CopyPlus />,
            action: () => handleAction(onDuplicate),
            shortcut: shortcutHint('duplicateBlock'),
            indented: true,
            disclosureId: moveArrangeGroupId,
            disclosureLabel,
          },
        ]
      : []),
    ...(onMerge
      ? [
          {
            id: 'merge' as const,
            label: t('contextMenu.merge'),
            icon: <Merge />,
            action: () => handleAction(onMerge),
            shortcut: shortcutHint('mergeWithPrevious'),
            shortcutNote: t('contextMenu.atStart'),
            indented: true,
            disclosureId: moveArrangeGroupId,
            disclosureLabel,
          },
        ]
      : []),
  ]
}

/**
 * Group 2: the collapsible "Move & arrange" disclosure. Every block-arrangement
 * op — Indent / Dedent, Move up/down, Duplicate, Merge — lives behind it
 * so the top-level menu stays compact.
 */
function buildMoveGroup(ctx: MenuGroupContext): MenuItem[] {
  const { t, moveArrangeOpen, setMoveArrangeOpen, moveArrangeGroupId } = ctx
  const moveArrangeChildren = buildMoveArrangeChildren(ctx)
  // Only show the "Move & arrange" toggle when at least one child action is
  // actually wired (else the disclosure would expand to nothing).
  const hasMoveArrangeChildren = moveArrangeChildren.some((item) => item.action !== undefined)
  if (!hasMoveArrangeChildren) return []
  return [
    {
      id: 'moveArrange',
      label: t('contextMenu.moveArrange'),
      icon: <MoveVertical />,
      action: () => setMoveArrangeOpen((o) => !o),
      expanded: moveArrangeOpen,
      disclosureId: moveArrangeGroupId,
    },
    ...(moveArrangeOpen ? moveArrangeChildren : []),
  ]
}

/**
 * Group 3: Collapse/Expand (only if hasChildren) + Zoom in. Collapse only makes
 * sense for a block with something to fold (children, or a heading's
 * section), but Zoom works on any block, including leaves, so it is NOT gated on
 * `hasChildren`, but for a heading whose section only stands beside it. A selection has no Zoom: there is one block to zoom into.
 */
function buildCollapseGroup(ctx: MenuGroupContext): MenuItem[] {
  const { t, blockId, blocks, dispatch, handleAction, isBulk, actions, hasChildren, isCollapsed } =
    ctx
  const { onToggleCollapse, onZoomIn, onBatchToggleCollapse } = actions
  // A childless heading folds the section beside it, and a zoom into it would show an empty page.
  const block = blocks.find(({ id }) => id === blockId)
  const zoomShowsNothing =
    hasChildren &&
    headingLevel(block?.content) !== null &&
    !blocks.some(({ parent_id }) => parent_id === blockId)
  return [
    ...(hasChildren
      ? [
          {
            id: 'collapse' as const,
            label: isCollapsed ? t('contextMenu.expand') : t('contextMenu.collapse'),
            icon: isCollapsed ? <ChevronRight /> : <ChevronDown />,
            action: onToggleCollapse
              ? () =>
                  dispatch(
                    onToggleCollapse,
                    onBatchToggleCollapse && ((ids) => onBatchToggleCollapse(ids, !isCollapsed)),
                  )
              : undefined,
            shortcut: shortcutHint('collapseExpand'),
          },
        ]
      : []),
    ...(onZoomIn && !isBulk && !zoomShowsNothing
      ? [
          {
            id: 'zoomIn' as const,
            label: t('contextMenu.zoomIn'),
            icon: <ZoomIn />,
            action: () => handleAction(onZoomIn),
            shortcut: shortcutHint('zoomIn'),
          },
        ]
      : []),
  ]
}

/**
 * On touch, *Select* starts a selection with this block; the other blocks join it with a tap.
 * A selected block has its checkbox for it.
 */
function buildSelectGroup(ctx: MenuGroupContext): MenuItem[] {
  const { t, handleAction, canSelect, actions } = ctx
  const { onSelect } = actions
  if (!canSelect || !onSelect) return []
  return [
    {
      id: 'select',
      label: t('contextMenu.select'),
      icon: <SquareDashedMousePointer />,
      action: () => handleAction((id) => onSelect(id, 'toggle')),
    },
  ]
}

/** *Due date*: a disclosure with a task row's days, and the calendar. */
function buildDueDateRows(
  ctx: MenuGroupContext,
  openPicker: NonNullable<BlockContextMenuProps['actions']['onOpenDatePicker']>,
): MenuItem[] {
  const { t, handleAction, actions, dueDate } = ctx
  const { onSetDueDate } = actions
  const row = (label: string, action: (id: string) => void | Promise<unknown>): MenuItem => ({
    id: 'dueDate',
    label,
    icon: <DATE_ICONS.due />,
    action: () => handleAction(action),
    indented: true,
    disclosureId: ctx.dueDateGroupId,
    disclosureLabel: t('datePicker.dueTitle'),
  })
  const day = (labelKey: string, date: string): MenuItem => ({
    ...row(t(labelKey), (id) => onSetDueDate?.(id, date)),
    note: formatShortDay(date),
  })
  return [
    ...(onSetDueDate
      ? [
          day('dateChip.today', dayFromToday(0)),
          day('dateChip.tomorrow', dayFromToday(1)),
          day('dateChip.nextWeek', nextWeekDay()),
          ...(dueDate ? [row(t('agenda.noDate'), (id) => onSetDueDate(id, null))] : []),
        ]
      : []),
    row(t('taskRow.menuPickDate'), (id) => openPicker(id, 'due')),
  ]
}

/** Group 4: TODO cycle, on a selection one state set on all of it, a block's due date, Priority cycle and its end. */
function buildTaskGroup(ctx: MenuGroupContext): MenuItem[] {
  const { t, dispatch, handleAction, isBulk, actions, todoState, priority } = ctx
  const {
    onToggleTodo,
    onTogglePriority,
    onBatchSetTodo,
    onBatchCycleTodo,
    onBatchCyclePriority,
    onOpenDatePicker,
  } = actions
  return [
    {
      id: 'cycleTodo',
      label: isBulk ? t('contextMenu.cycleTodoSelected') : getTodoLabel(todoState, t),
      icon: <CheckSquare />,
      action: onToggleTodo ? () => dispatch(onToggleTodo, onBatchCycleTodo) : undefined,
      shortcut: shortcutHint('cycleTaskState'),
    },
    ...(isBulk && onBatchSetTodo
      ? // `null` clears the state.
        [null, ...TASK_STATES].map((state) => ({
          id: 'setTodo' as const,
          label:
            state === null
              ? t('contextMenu.clearTodoSelected')
              : t('contextMenu.setTodoSelected', { state }),
          icon: <CheckSquare />,
          action: () => handleAction(() => onBatchSetTodo(state)),
        }))
      : []),
    {
      id: 'cyclePriority',
      label: isBulk ? t('contextMenu.cyclePrioritySelected') : getPriorityLabel(priority, t),
      icon: <Signal />,
      action: onTogglePriority ? () => dispatch(onTogglePriority, onBatchCyclePriority) : undefined,
      shortcut: priorityHint(),
    },
    ...(!isBulk && onTogglePriority && priority && nextPriority(priority) !== null
      ? [
          {
            id: 'clearPriority' as const,
            label: t('blockContext.noPriority'),
            icon: <Signal />,
            action: () => handleAction((id) => onTogglePriority(id, () => null)),
          },
        ]
      : []),
    // Last: the rows it opens render at their group's end.
    ...(!isBulk && onOpenDatePicker
      ? [
          {
            id: 'dueDate' as const,
            label: t('datePicker.dueTitle'),
            icon: <DATE_ICONS.due />,
            action: () => ctx.setDueDateOpen((open) => !open),
            expanded: ctx.dueDateOpen,
            disclosureId: ctx.dueDateGroupId,
          },
          ...(ctx.dueDateOpen ? buildDueDateRows(ctx, onOpenDatePicker) : []),
        ]
      : []),
  ]
}

/** Group 5: History, Properties, each a view of one block. */
function buildHistoryGroup(ctx: MenuGroupContext): MenuItem[] {
  const { t, handleAction, isBulk, actions } = ctx
  const { onShowHistory, onShowProperties } = actions
  if (isBulk) return []
  return [
    ...(onShowHistory
      ? [
          {
            id: 'history' as const,
            label: t('contextMenu.history'),
            icon: <Clock />,
            action: () => handleAction(onShowHistory),
            shortcut: shortcutHint('openBlockHistory'),
          },
        ]
      : []),
    ...(onShowProperties
      ? [
          {
            id: 'properties' as const,
            label: t('contextMenu.properties'),
            icon: <Settings2 />,
            action: () => handleAction(onShowProperties),
            shortcut: shortcutHint('openPropertiesDrawer'),
          },
        ]
      : []),
  ]
}

/**
 * Link group: Open in new tab / Open in side pane / Open link / Copy URL.
 */
function buildLinkGroup(ctx: MenuGroupContext): MenuItem[] {
  const { t, blockId, onClose, linkUrl, pageLinkId, hasSidePane } = ctx
  const { onOpenLinkInNewTab } = ctx.actions

  const openInNewTabItem: MenuItem | null =
    pageLinkId && onOpenLinkInNewTab
      ? {
          id: 'openInNewTab',
          label: t('tabs.openInNewTab'),
          icon: <ExternalLink />,
          action: () => {
            onOpenLinkInNewTab(pageLinkId)
            onClose()
          },
        }
      : null

  const openInSidePaneItem: MenuItem | null =
    pageLinkId && onOpenLinkInNewTab && hasSidePane
      ? {
          id: 'openInSidePane',
          label: t('sidePane.openIn'),
          icon: <PanelRight />,
          action: () => {
            onOpenLinkInNewTab(pageLinkId, 'side-pane')
            onClose()
          },
        }
      : null

  // The raw `linkUrl` here is captured from an anchor's
  // `href`/`data-href` by the long-press / right-click gesture
  // (`useBlockTouchLongPress`) with no upstream validation, so it can carry a
  // disallowed scheme (`javascript:`, `file:`, …) even though `openUrl` itself
  // now also guards on `isAllowedUrl` (defense-in-depth). Omit the "Open link"
  // item entirely for a disallowed url — a no-op with no menu affordance at
  // all, mirroring the static render sink (`RichContentRenderer/marks/text.tsx`)
  // which never renders a disallowed href as a clickable link in the first
  // place.
  const openLinkItem: MenuItem | null =
    linkUrl && isAllowedUrl(linkUrl)
      ? {
          id: 'openLink',
          label: t('contextMenu.openLink'),
          icon: <ExternalLink />,
          action: () => {
            const attachmentId = parseAttachmentRef(linkUrl)
            if (attachmentId !== null) {
              void openAttachmentLink(attachmentId)
              onClose()
              return
            }
            const slug = anchorSlug(linkUrl)
            if (slug !== null) {
              // The heading is looked for from the block's row, or its node in page mode.
              const id = CSS.escape(blockId)
              const from = document.querySelector(
                `li[data-block-id="${id}"], [data-page-block-id="${id}"]`,
              )
              if (from) scrollToAnchor(slug, from)
              onClose()
              return
            }
            void (async () => {
              // openUrl never rejects — it returns false when neither the Tauri
              // shell nor window.open could open a tab (including when the url
              // is disallowed).
              const opened = await openUrl(linkUrl)
              if (!opened) {
                logger.warn('BlockContextMenu', 'Failed to open external link', { url: linkUrl })
                notify.error(t('contextMenu.actionFailed'))
              }
              onClose()
            })()
          },
        }
      : null

  const copyUrlItem: MenuItem | null = linkUrl
    ? {
        id: 'copyUrl',
        label: t('contextMenu.copyUrl'),
        icon: <Copy />,
        action: async () => {
          try {
            await writeText(linkUrl)
            notify.success(t('contextMenu.urlCopied'))
          } catch (err) {
            logger.error(
              'BlockContextMenu',
              'Failed to copy URL to clipboard',
              { url: linkUrl },
              err,
            )
            notify.error(t('contextMenu.copyUrlFailed'))
          }
          onClose()
        },
      }
    : null

  return [openInNewTabItem, openInSidePaneItem, openLinkItem, copyUrlItem].filter(
    (item): item is MenuItem => item !== null,
  )
}

/**
 * Run `copy`, say so and close the menu. A copy has nothing to show for it on
 * the page; a cut has, so it names no `copied`. `copy` resolves `false` where
 * there was nothing to copy.
 */
function runCopy(
  ctx: MenuGroupContext,
  copy: () => Promise<boolean | void>,
  copied?: string,
): void {
  const { t, blockId, onClose } = ctx
  void (async () => {
    try {
      const done = await copy()
      if (copied !== undefined && done !== false) notify.success(t(copied))
    } catch (err) {
      logger.error('BlockContextMenu', 'copy failed', { blockId }, err)
      notify.error(t('palette.copyFailed'))
    }
    onClose()
  })()
}

/**
 * *Cut*, *Copy*, *Paste* and *Copy link*, of the block with everything under it
 * or of the selection the menu was opened on, then *Copy as*. A link names one
 * block, so a selection has none.
 */
function buildClipboardGroup(ctx: MenuGroupContext): MenuItem[] {
  const { t, blockId, blocks, bulkIds, ownIds, actions, handleAction, pageLinkId } = ctx
  const { onCopy, onPaste } = actions
  const ids = bulkIds ?? [blockId]
  const content = blocks.find((block) => block.id === blockId)?.content ?? ''
  // The chip the menu was opened on, when it is a page's.
  const linkedPage =
    pageLinkId !== undefined && content.includes(`[[${pageLinkId}`) ? pageLinkId : undefined
  return [
    {
      id: 'cut',
      label: t('pageHeader.cut'),
      icon: <Scissors />,
      action: onCopy && (() => runCopy(ctx, () => onCopy(ids, true))),
      shortcut: shortcutHint('cutBlocks'),
    },
    {
      id: 'copy',
      label: t('pageHeader.copy'),
      icon: <Copy />,
      action: onCopy && (() => runCopy(ctx, () => onCopy(ids, false), 'diagramViewer.copied')),
      shortcut: shortcutHint('copyBlocks'),
    },
    {
      id: 'paste',
      label: t('pageHeader.paste'),
      icon: <ClipboardPaste />,
      action: onPaste && (() => handleAction(() => onPaste(ownIds.at(-1) ?? blockId))),
      shortcut: shortcutHint('pasteBlocks'),
    },
    {
      id: 'copyPageLink',
      label: t('palette.actionCopyPageLink'),
      icon: <Link2 />,
      action:
        linkedPage === undefined
          ? undefined
          : () => runCopy(ctx, () => writeText(`[[${linkedPage}]]`), 'palette.copyPageLinkSuccess'),
    },
    {
      id: 'copyLink',
      label: t(
        linkedPage === undefined ? 'pageBrowser.rowMenu.copyLink' : 'palette.actionCopyBlockLink',
      ),
      icon: <Link2 />,
      action:
        bulkIds === null
          ? () => runCopy(ctx, () => copyBlockLink(blockId, content), 'palette.copyLinkSuccess')
          : undefined,
    },
    ...buildCopyAsRows(ctx),
    {
      id: 'share',
      label: t('pageHeader.share'),
      icon: <Share2 />,
      action:
        isAndroid() && ctx.pageStore !== null
          ? () => handleAction(() => void shareBlocks(rootsOf(ctx)))
          : undefined,
    },
  ]
}

/** The blocks the menu acts on, less those under another of them, a list per page. */
function rootsOf({ pageStore, bulkIds, blockId }: MenuGroupContext): string[][] {
  if (pageStore === null) return []
  return selectionByPage(pageStore, bulkIds ?? [blockId]).map((page) => page.roots)
}

/** *Copy as*: a disclosure with the other forms a copy can take. */
function buildCopyAsRows(ctx: MenuGroupContext): MenuItem[] {
  const { t, blockId, blocks, bulkIds, pageRefId } = ctx
  const { copyAsOpen, setCopyAsOpen, copyAsGroupId } = ctx
  const label = t('contextMenu.copyAs')
  const row = (
    id: BlockMenuActionId,
    labelKey: string,
    copy: (() => Promise<boolean | void>) | undefined,
    copied = 'diagramViewer.copied',
  ): MenuItem => ({
    id,
    label: t(labelKey),
    icon: <Copy />,
    action: copy && (() => runCopy(ctx, copy, copied)),
    indented: true,
    disclosureId: copyAsGroupId,
    disclosureLabel: label,
  })
  // With no page store above the menu there is no block to read, only its reference.
  const onPage = blocks.some((block) => block.id === blockId)
  const hasChildren = blocks.some((block) => block.parent_id === blockId)
  const rows = [
    row(
      'copyBlockRef',
      'contextMenu.copyBlockRef',
      bulkIds === null ? () => writeText(`((${blockId}))`) : undefined,
      'contextMenu.blockRefCopied',
    ),
    row(
      'copyPageRef',
      'contextMenu.copyPageRef',
      pageRefId === undefined ? undefined : () => writeText(`[[${pageRefId}]]`),
      'contextMenu.pageRefCopied',
    ),
    // With nothing under it, this is *Copy*.
    row(
      'copyBlockContent',
      'contextMenu.copyBlockContent',
      onPage && hasChildren && bulkIds === null
        ? async () => (await copyBlocks([[blockId]], false)) !== ''
        : undefined,
    ),
    row(
      'copyPlainText',
      'toolbar.plainText',
      onPage ? () => copyBlocksAs(rootsOf(ctx), 'plainText') : undefined,
    ),
    row(
      'copyMarkdown',
      'referenceSheet.markdown.title',
      onPage ? () => copyBlocksAs(rootsOf(ctx), 'markdown') : undefined,
    ),
  ]
  return [
    {
      id: 'copyAs',
      label,
      icon: <CopyCheck />,
      action: () => setCopyAsOpen((open) => !open),
      expanded: copyAsOpen,
      disclosureId: copyAsGroupId,
    },
    ...(copyAsOpen ? rows : []),
  ]
}

/** Convert the menu's block, or the selection it was opened on where the surface can as one step, and close. */
function turnInto(
  ctx: MenuGroupContext,
  ...into: [blockType: BlockTypeToken, calloutType?: string]
): void {
  const { blockId, bulkIds, actions, onClose } = ctx
  const { onTurnInto, onBatchTurnInto } = actions
  if (bulkIds !== null && onBatchTurnInto) void onBatchTurnInto(bulkIds, ...into)
  else void onTurnInto?.(blockId, ...into)
  onClose()
}

/**
 * Turn into → Callout: a disclosure of its own, whose rows pick the variant, as
 * the toolbar's callout picker does. Stays a toggle on a callout, so its variant
 * can change.
 */
function buildCalloutRows(
  ctx: MenuGroupContext,
  isActive: boolean,
  CalloutIcon: React.ComponentType<{ className?: string | undefined }>,
): MenuItem[] {
  const { t, calloutOpen, setCalloutOpen, calloutGroupId } = ctx
  const label = t(turnIntoTypeKey('callout'))
  const toggle: MenuItem = {
    id: 'turnInto',
    label,
    icon: <CalloutIcon />,
    active: isActive,
    indented: true,
    expanded: calloutOpen,
    disclosureId: calloutGroupId,
    action: () => setCalloutOpen((o) => !o),
  }
  if (!calloutOpen) return [toggle]
  return [
    toggle,
    ...CALLOUT_TYPES.map((type): MenuItem => {
      const Icon = CALLOUT_CONFIG[type]?.icon ?? CalloutIcon
      return {
        id: 'turnInto',
        label: t(`callout.${type}`),
        icon: <Icon />,
        indented: true,
        nested: true,
        disclosureId: calloutGroupId,
        disclosureLabel: label,
        action: () => turnInto(ctx, 'callout', type),
      }
    }),
  ]
}

/** *Insert emoji…*, on one block. */
function buildInsertGroup(ctx: MenuGroupContext): MenuItem[] {
  const { t, isBulk, handleAction, actions } = ctx
  const { onInsertEmoji } = actions
  if (isBulk || !onInsertEmoji) return []
  return [
    {
      id: 'insertEmoji',
      label: t('contextMenu.insertEmoji'),
      icon: <Smile />,
      action: () => handleAction(onInsertEmoji),
    },
  ]
}

/** #264 — "Turn into" disclosure group. */
function buildTurnIntoGroup(ctx: MenuGroupContext): MenuItem[] {
  const {
    t,
    isBulk,
    actions,
    activeBlockType,
    turnIntoOpen,
    setTurnIntoOpen,
    setCalloutOpen,
    turnIntoGroupId,
    handleAction,
  } = ctx
  const { onTurnInto, onTurnIntoPage } = actions
  if (!onTurnInto) return []
  return [
    {
      id: 'turnInto',
      label: t('contextMenu.turnInto'),
      icon: <Replace />,
      // Reopening shows Callout collapsed, so its variants never sit below the fold.
      action: () => {
        setTurnIntoOpen((o) => !o)
        setCalloutOpen(false)
      },
      expanded: turnIntoOpen,
      disclosureId: turnIntoGroupId,
      shortcut: shortcutHint('turnIntoBlock'),
    },
    ...(turnIntoOpen
      ? TURN_INTO_OPTIONS.flatMap((opt): MenuItem[] => {
          const Icon = opt.icon
          const blockType = opt.blockType as BlockTypeToken
          // The other blocks it would convert can be of another type.
          const isActive = !(isBulk && actions.onBatchTurnInto) && activeBlockType === blockType
          if (blockType === 'callout') return buildCalloutRows(ctx, isActive, Icon)
          const shortcut = turnIntoHint(blockType)
          const row: MenuItem = {
            id: 'turnInto',
            label: t(turnIntoTypeKey(opt.blockType)),
            icon: Icon ? <Icon /> : <svg aria-hidden="true" />,
            active: isActive,
            ...(shortcut === '' ? {} : { shortcut }),
            indented: true,
            disclosureId: turnIntoGroupId,
            disclosureLabel: t('contextMenu.turnInto'),
            action: isActive ? undefined : () => turnInto(ctx, blockType),
          }
          return [row]
        })
      : []),
    ...(turnIntoOpen && !isBulk && onTurnIntoPage
      ? [
          {
            id: 'turnInto' as const,
            label: t(turnIntoTypeKey('page')),
            icon: <FileText />,
            indented: true,
            disclosureId: turnIntoGroupId,
            disclosureLabel: t('contextMenu.turnInto'),
            action: () => handleAction(onTurnIntoPage),
          },
        ]
      : []),
  ]
}

/**
 * Assemble + filter the ordered menu groups. PURE — all reactive inputs arrive
 * via `ctx`. Ordered for calm scannability and mis-click safety:
 * clipboard · contextual link actions · Tasks · Insert emoji and Turn into · Block ops · View · History ·
 * Delete LAST.
 */
function buildMenuGroups(ctx: MenuGroupContext): MenuItem[][] {
  const groups = [
    buildClipboardGroup(ctx),
    buildSelectGroup(ctx),
    buildLinkGroup(ctx),
    buildTaskGroup(ctx),
    [...buildInsertGroup(ctx), ...buildTurnIntoGroup(ctx)],
    buildMoveGroup(ctx),
    buildCollapseGroup(ctx),
    ctx.readAloudRow === null ? [] : [ctx.readAloudRow],
    buildHistoryGroup(ctx),
    buildDeleteGroup(ctx),
  ]
  return (
    groups
      // Keep actionable items, plus the active "Turn into" indicator row (which
      // has no action by design — it shows the block's current type).
      .map((group) =>
        group.filter(
          (item) =>
            (item.action !== undefined || item.active) &&
            // The *Read aloud* row arrives `null` wherever `actionIds` names the rows.
            (ctx.actionIds === undefined || item.id === 'readAloud' || ctx.actionIds.has(item.id)),
        ),
      )
      .filter((group) => group.length > 0)
  )
}

/** Those of `ids` on a page that is mounted: a selection outlives the journal days it was made on. */
function onScreen(ids: readonly string[]): string[] {
  const shown = new Set<string>()
  forEachPageStore((_, store) => {
    for (const id of ids) if (storeOwnsBlock(store, id)) shown.add(id)
  })
  return [...shown]
}

export function BlockContextMenu({
  blockId,
  position,
  onClose: onClosed,
  triggerRef,
  actions,
  deleteCount,
  hasChildren,
  isCollapsed,
  todoState,
  priority,
  dueDate,
  linkUrl,
  pageLinkId,
  pageRefId,
  activeBlockType,
  selectedBlockIds: selectedBlockIdsProp,
  actionIds,
  opensTurnInto = false,
}: BlockContextMenuProps): React.ReactElement | null {
  const { t } = useTranslation()
  // The sheet brings its own dismissal and placement: the outside-press and
  // Escape listeners and floating-ui below are the dropdown's.
  const phoneLayout = usePhoneLayout()
  // The sheet slides away before the menu is gone. Asked for at another place, it is open again.
  const [closedAt, setClosedAt] = useState<BlockContextMenuProps['position'] | null>(null)
  const closing = closedAt === position
  const onClose = useCallback(() => {
    if (phoneLayout) setClosedAt(position)
    else onClosed()
  }, [phoneLayout, position, onClosed])
  const hasSidePane = useOpenInSidePane() !== undefined

  // The per-block action callbacks arrive as a single cohesive
  // `actions` bag. Each entry is optional; a missing key gates its menu item
  // off (the conditional-group behaviour). The bag is threaded into the pure
  // `buildMenuGroups` helper below, which destructures the individual keys.

  // Subscribe to the global multi-selection HERE (the menu is the only
  // consumer and only mounts while open) instead of in every `SortableBlock`
  // row. This is a LIVE reactive read, so it preserves the Fix 6 correctness:
  // when the menu is open, growing the selection (e.g. the 2nd selected block)
  // re-renders the menu and bulk mode engages — no stale `getState()` snapshot.
  // `selectedBlockIds` stays a STATE prop (not an action in the bag); an
  // explicit prop (tests) overrides the store read.
  const selectedBlockIdsFromStore = useBlockStore((s) => s.selectedBlockIds)
  const selectedBlockIds = selectedBlockIdsProp ?? selectedBlockIdsFromStore
  // The selection is global and survives a journal day or space
  // change; bulk ops must not reach selected blocks this page does not hold.
  const ownedSelectedIds = usePageBlockStoreOptional(
    useShallow((s) => selectedBlockIds.filter((id) => s.blocksById.has(id))),
  )
  // The containing page's flat blocks — the serialization source for the
  // content-copy rows. `…Optional` because the menu is also rendered in
  // isolation by tests, with no `PageBlockStoreProvider` above it: there the
  // fallback store reports an empty page and those rows gate themselves off.
  const blocks = usePageBlockStoreOptional((s) => s.blocks)
  const pageStore = useContext(PageBlockContext)
  const menuRef = useRef<HTMLDivElement>(null)
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([])
  // The "Turn into" group is collapsed by default; expanding reveals
  // the block-type options inline (no nested floating popover, so the existing
  // single-list keyboard navigation keeps working).
  const [turnIntoOpen, setTurnIntoOpen] = useState(opensTurnInto)
  // Stable id linking the "Turn into" toggle (`aria-controls`) to the
  // inline-expanded options group, so screen readers announce the relationship.
  const turnIntoGroupId = useId()
  const [calloutOpen, setCalloutOpen] = useState(false)
  const calloutGroupId = useId()
  // The variants open at the foot of a height-capped menu, below its fold.
  useEffect(() => {
    if (calloutOpen) document.getElementById(calloutGroupId)?.scrollIntoView({ block: 'nearest' })
  }, [calloutOpen, calloutGroupId])
  // The low-frequency block-ops (Duplicate / Merge / Move up / Move
  // down) are collapsed behind a single "Move & arrange" toggle, mirroring the
  // "Turn into" disclosure machinery above. Collapsed by default so the menu
  // opens compact; expanding reveals the ops inline (no nested popover, so the
  // single-list keyboard navigation keeps working).
  const [moveArrangeOpen, setMoveArrangeOpen] = useState(false)
  // Stable id linking the "Move & arrange" toggle (`aria-controls`) to
  // its inline-expanded options group, announced to screen readers.
  const moveArrangeGroupId = useId()
  // *Due date* and *Copy as*, the same way.
  const [dueDateOpen, setDueDateOpen] = useState(false)
  const dueDateGroupId = useId()
  const [copyAsOpen, setCopyAsOpen] = useState(false)
  const copyAsGroupId = useId()

  // Closed, the focus goes back to the text being written, or the control or row that had it. After
  // a picked row too, unless what that opened took it.
  const [opener] = useState(rememberFocus)
  const setMenu = useCallback(
    (menu: HTMLDivElement | null) => {
      menuRef.current = menu
      if (menu) noteOpener(menu, opener)
    },
    [opener],
  )
  useGiveBackOnClose(true, opener)
  // With blocks selected and nothing to give it back to, the keys go on from the selection.
  // Without a scroll: the cursor can be far from the row the menu was opened on.
  useEffect(() => () => focusCursorRow({ preventScroll: true }), [])

  // ── Close on a press outside ─────────────────────────────────────
  // A primary press lands on the backdrop, which closes on its click. Any other closes at once, so
  // that a right click's `contextmenu` reaches the block under it.
  // Defer registration by one animation frame so the same pointerdown
  // Event that opened the menu does not immediately close it (
  // mirrors `suggestion-renderer.ts` and `ChipPopup.tsx`).
  const backdropRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (phoneLayout) return
    const handlePointerDown = (e: PointerEvent) => {
      if (e.button === 0 && e.target === backdropRef.current) return
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) onClose()
    }
    let frameId: number | null = requestAnimationFrame(() => {
      frameId = null
      // Use pointerdown to catch both mouse and touch
      document.addEventListener('pointerdown', handlePointerDown, true)
    })
    return () => {
      if (frameId !== null) cancelAnimationFrame(frameId)
      document.removeEventListener('pointerdown', handlePointerDown, true)
    }
  }, [onClose, phoneLayout])

  // ── Close on Escape ──────────────────────────────────────────────
  // In the capture phase, and no further: the block tree's own Escape, which clears a selection and
  // ends an edit, is the next press.
  useEffect(() => {
    if (phoneLayout) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      onClose()
    }
    document.addEventListener('keydown', handleKeyDown, true)
    return () => document.removeEventListener('keydown', handleKeyDown, true)
  }, [onClose, phoneLayout])

  // ── Compute position with floating-ui ─────────────────────────────
  // Uses `autoUpdate` so the menu reflows on scroll/resize while open,
  // mirroring `ChipPopup.tsx` and `suggestion-renderer.ts`
  // (AGENTS.md §"Floating UI lifecycle logging").
  const [computedPos, setComputedPos] = useState(position)
  // Defer the entrance animation until floating-ui has resolved the
  // final coordinates. Without this, `animate-in fade-in-0 zoom-in-95`
  // begins on the initial anchor coords and visibly jumps once
  // `computePosition` settles a frame later.
  const [positioned, setPositioned] = useState(false)

  useEffect(() => {
    const el = menuRef.current
    if (!el || phoneLayout) return

    const triggerEl = triggerRef?.current ?? null

    const virtualEl = {
      getBoundingClientRect: () => new DOMRect(position.x, position.y, 0, 0),
      // `contextElement` lets `autoUpdate` discover the right scroll
      // ancestors when the reference is a virtual element.
      ...(triggerEl ? { contextElement: triggerEl } : {}),
    }

    const updatePosition = () => {
      // Stale-unmount guard: the floating element or its trigger may
      // have been removed from the DOM between this `autoUpdate` tick
      // and the previous one. Bail loudly so latent bugs surface.
      if (!el.isConnected) {
        logger.warn('BlockContextMenu', 'floating element unmounted, skipping update')
        return
      }
      if (triggerEl && !triggerEl.isConnected) {
        logger.warn('BlockContextMenu', 'trigger unmounted, skipping update', {
          blockId,
        })
        return
      }

      computePosition(virtualEl, el, {
        placement: 'bottom-start',
        middleware: [
          offset(4),
          flip({ padding: 8 }),
          // Down the screen too: a menu taller than the room above and below the
          // pointer covers it, and shows whole where the window has the height.
          shift({ padding: 8, crossAxis: true }),
          // When the menu is taller than the viewport, flip/shift can't
          // resolve the overflow (both placements overrun) and the bottom of
          // the menu was clipped by the window. Cap the height to the space
          // floating-ui leaves and let the list scroll inside it.
          size({
            padding: 8,
            apply({ availableHeight, elements }) {
              elements.floating.style.maxHeight = `${Math.max(120, availableHeight)}px`
              elements.floating.style.overflowY = 'auto'
            },
          }),
        ],
      })
        .then(({ x, y }) => {
          if (!el.isConnected) return
          setComputedPos({ x, y })
          setPositioned(true)
        })
        .catch((err: unknown) => {
          logger.warn(
            'BlockContextMenu',
            'positioning failed, falling back to anchor coords',
            { x: position.x, y: position.y },
            err,
          )
          setComputedPos({ x: position.x, y: position.y })
          setPositioned(true)
        })
    }

    return autoUpdate(virtualEl, el, updatePosition)
  }, [position, triggerRef, blockId, phoneLayout])

  // "bulk" mode: the menu was opened on a block that is part of an
  // active multi-selection of >1 block. In that case Delete / TODO / Priority /
  // Move apply to EVERY selected block on screen, those of the journal's other days
  // too, Move once on the selection's roots. Single-block behaviour
  // (no selection, or a selection that does not contain the right-clicked
  // block) is unchanged.
  const ownIds = ownedSelectedIds.includes(blockId) ? ownedSelectedIds : []
  const allIds =
    ownIds.length > 0 && selectedBlockIdsProp === undefined
      ? [...new Set([...ownIds, ...onScreen(selectedBlockIds)])]
      : ownIds
  const bulkIds = allIds.length > 1 ? allIds : null
  const isBulk = bulkIds !== null
  const canSelect = useIsTouch() && !selectedBlockIds.includes(blockId)
  const readAloudRow = useReadAloudRow(blockId, bulkIds && ownIds, blocks, onClose)

  const handleAction = useCallback(
    (action: ((blockId: string) => void | Promise<unknown>) | undefined) => {
      if (!action) return
      // Wrap in try/catch so sync throws and async rejections both surface
      // as a toast + log instead of silently closing the menu (the user's
      // intent — "do this thing" — was not honoured, so leave the menu
      // open and let them retry or dismiss manually).
      void (async () => {
        try {
          await Promise.resolve(action(blockId))
          onClose()
        } catch (err) {
          logger.error('BlockContextMenu', 'action failed', { blockId }, err)
          notify.error(t('contextMenu.actionFailed'))
        }
      })()
    },
    [blockId, onClose, t],
  )

  // Apply a per-block action across the whole selection. Each id is
  // awaited in turn so one failure surfaces a toast but doesn't abort the rest;
  // the menu closes once the batch is dispatched. Used for an op a surface wires
  // no batch for.
  const handleBulkAction = useCallback(
    (action: ((blockId: string) => void | Promise<unknown>) | undefined, ids: string[]) => {
      if (!action) return
      void (async () => {
        let anyFailed = false
        for (const id of ids) {
          try {
            await Promise.resolve(action(id))
          } catch (err) {
            anyFailed = true
            logger.error('BlockContextMenu', 'bulk action failed', { id }, err)
          }
        }
        if (anyFailed) notify.error(t('contextMenu.actionFailed'))
        onClose()
      })()
    },
    [onClose, t],
  )

  // Route an action through bulk mode when a multi-selection is active, else
  // run it against the single right-clicked block. `action` is the per-block
  // callback (e.g. `onTogglePriority`); in bulk mode `batch`, when the bag has
  // one, runs once on the whole selection instead of looping `action`.
  const dispatch = useCallback(
    (
      action: ((blockId: string) => void | Promise<unknown>) | undefined,
      batch?: (ids: string[]) => void | Promise<void>,
    ) =>
      !isBulk
        ? handleAction(action)
        : batch
          ? handleAction(() => batch(bulkIds))
          : handleBulkAction(action, bulkIds),
    [isBulk, bulkIds, handleBulkAction, handleAction],
  )

  // ── Menu item groups ─────────────────────────────────────────────
  // All the branchy group-assembly logic lives in `buildMenuGroups` (a pure
  // module-level helper) so it doesn't inflate this component's cyclomatic
  // complexity. Behaviour is identical to the previous inline construction.
  const groups = buildMenuGroups({
    t,
    blockId,
    onClose,
    actions,
    isBulk,
    bulkIds,
    deleteCount,
    ownIds,
    dispatch,
    handleAction,
    handleBulkAction,
    hasChildren,
    isCollapsed,
    todoState,
    priority,
    dueDate,
    linkUrl,
    pageLinkId,
    hasSidePane,
    pageRefId,
    blocks,
    pageStore,
    activeBlockType,
    turnIntoOpen,
    setTurnIntoOpen,
    turnIntoGroupId,
    calloutOpen,
    setCalloutOpen,
    calloutGroupId,
    moveArrangeOpen,
    setMoveArrangeOpen,
    moveArrangeGroupId,
    dueDateOpen,
    setDueDateOpen,
    dueDateGroupId,
    copyAsOpen,
    setCopyAsOpen,
    copyAsGroupId,
    actionIds,
    canSelect,
    // Menus that name their rows by `actionIds` (page mode's, the buffer's) do not offer it.
    // It reads one page.
    readAloudRow: actionIds === undefined && ownIds.length === allIds.length ? readAloudRow : null,
  })

  // Only actionable items participate in keyboard roving focus; the active
  // indicator row is skipped.
  const visibleItems = groups.flat().filter((item) => item.action !== undefined)

  // ── Keyboard navigation ──────────────────────────────────────────
  // The one tab stop is the row that last had the focus.
  const [focusedIndex, setFocusedIndex] = useState(0)
  // Where the keys start: opened at *Turn into*, on the first type under its toggle.
  const firstRow = opensTurnInto ? visibleItems.findIndex((item) => item.id === 'turnInto') + 1 : 0
  const keyboardHints = useKeyboardHints()
  const [openedByKeyboard] = useState(() => keyboardUsedLast)

  // ── Focus the menu on mount, and again if the item set changed under focus ──
  // Items are conditional (zoom-in only when `hasChildren`, history only when
  // `onShowHistory` is passed, etc.). A disclosure that opens leaves focus on its
  // toggle: refocusing the first row would scroll a height-capped menu back to
  // the top, away from the rows just revealed.
  useEffect(() => {
    if (menuRef.current?.contains(document.activeElement)) return
    if (openedByKeyboard) itemRefs.current[firstRow]?.focus()
    else menuRef.current?.focus()
  }, [visibleItems.length, openedByKeyboard, firstRow])

  const handleKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    // WAI-ARIA menu pattern: Tab (and Shift+Tab) in an open menu dismisses
    // it rather than moving focus through its roving-tabindex items.
    if (e.key === 'Tab') {
      e.preventDefault()
      onClose()
      return
    }
    moveMenuFocus(e)
  }

  const handleFocus = (e: React.FocusEvent) => {
    const row = itemRefs.current.indexOf(e.target as HTMLButtonElement)
    if (row !== -1) setFocusedIndex(row)
  }

  // The per-render roving-focus counter; the extracted
  // `renderMenuItem` advances it for each interactive (actionable) row, exactly
  // as the inline render loop did. Reset before each render pass.
  let itemIndex = 0
  const renderItem = (item: MenuItem): React.ReactElement =>
    renderMenuItem(item, {
      focusedIndex,
      itemRefs,
      nextIndex: () => itemIndex++,
      keyboardHints,
    })
  // `itemRefs` (a raw ref object) is handed to `renderItem` below
  // (via `groups.map`), which passes it on to `renderMenuItem`; that
  // function turns it into a ref CALLBACK (`el => { itemRefs.current[idx] =
  // el }`) that only writes `.current` when React attaches the DOM node —
  // never during render. Handing the ref object itself down to a consumer so
  // it can register into it later is the intended, safe use of a ref; oxlint
  // flags the hand-off itself because it counts passing the ref object along
  // as an access and is conservative about where a handed-off ref ends up, so
  // it cannot model that the mutation is deferred to attach time. The hand-off
  // carries a disable instead.

  const menu = (
    <div
      ref={setMenu}
      role="menu"
      tabIndex={-1}
      aria-label={t('contextMenu.blockActions')}
      className={cn(
        'block-context-menu text-popover-foreground outline-hidden',
        !phoneLayout && 'fixed z-50 rounded-md border bg-popover p-1 shadow-(--shadow-floating)',
        // The widest group's width, so that opening one moves no key in the rows above it.
        !phoneLayout && (keyboardHints ? 'min-w-88' : 'min-w-[160px]'),
        !phoneLayout && (positioned ? 'animate-in fade-in-0 zoom-in-95 opacity-100' : 'opacity-0'),
      )}
      style={phoneLayout ? undefined : { left: computedPos.x, top: computedPos.y }}
      onKeyDown={handleKeyDown}
      onFocus={handleFocus}
      data-editor-portal=""
    >
      {/* oxlint-disable-next-line react/refs -- `itemRefs` is handed down and turned into a ref CALLBACK that only writes `.current` when React attaches the node, never during render — see the note above and #4406 */}
      {groups.map((group, groupIdx) => {
        // A disclosure's child options (marked `indented`) are
        // wrapped in their own labelled `role="group"` (linked to the toggle via
        // `disclosureId`) so the nesting is exposed to screen readers. They're
        // always contiguous at the tail of their group; the non-indented rows
        // render flat above them. Each indented subgroup carries its own id +
        // label ("Turn into", "Move & arrange") read from its first child.
        const flatItems = group.filter((item) => !item.indented)
        const indentedItems = group.filter((item) => item.indented)
        const subgroupId = indentedItems[0]?.disclosureId
        const subgroupLabel = indentedItems[0]?.disclosureLabel
        // A second-level disclosure's rows (Callout's variants) are contiguous and
        // render in place, in their own group, so DOM order stays roving order.
        const nestedItems = indentedItems.filter((item) => item.nested)
        const nested = nestedItems[0]
        const nestedAt = indentedItems.findIndex((item) => item.nested)
        const beforeNested = nestedAt === -1 ? indentedItems : indentedItems.slice(0, nestedAt)
        const afterNested =
          nestedAt === -1 ? [] : indentedItems.slice(nestedAt + nestedItems.length)
        return (
          // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- menu-item group inside a custom menu; <fieldset>/<optgroup> etc. would inject form/list semantics that conflict with the menu role
          <div key={group[0]?.label ?? `group-${groupIdx}`} role="group">
            {groupIdx > 0 && <Separator className="my-1" />}
            {flatItems.map(renderItem)}
            {indentedItems.length > 0 && (
              // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- nested menu-item subgroup; see above
              <div id={subgroupId} role="group" aria-label={subgroupLabel}>
                {beforeNested.map(renderItem)}
                {nestedItems.length > 0 && (
                  // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- second-level subgroup (Callout's variants); see above
                  <div id={nested?.disclosureId} role="group" aria-label={nested?.disclosureLabel}>
                    {nestedItems.map(renderItem)}
                  </div>
                )}
                {afterNested.map(renderItem)}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )

  // Don't render anything when there are no actionable items: showing an
  // empty menu (or a "No actions available" placeholder) is a dead end —
  // the user can't do anything but dismiss it. Short-circuit so the menu
  // simply never appears.
  if (visibleItems.length === 0) return null
  if (phoneLayout) {
    return (
      <MenuSheet
        open={!closing}
        onOpenChange={(open) => {
          if (!open) onClose()
        }}
        onCloseAutoFocus={(event) => {
          keepFocusThatMovedOn(event)
          onClosed()
        }}
        title={t('contextMenu.blockActions')}
        subject={
          isBulk ? undefined : shownText(blocks.find(({ id }) => id === blockId)?.content ?? '')
        }
        data-editor-portal=""
      >
        {menu}
      </MenuSheet>
    )
  }
  return createPortal(
    <>
      {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- the space beside a modal menu; Escape is its key */}
      <div
        ref={backdropRef}
        className="fixed inset-0 z-50"
        data-testid="block-menu-backdrop"
        data-editor-portal=""
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => {
          e.stopPropagation()
          onClose()
        }}
      />
      {menu}
    </>,
    document.body,
  )
}
