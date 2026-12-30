/**
 * PageBlockMenu — block mode's block menu (`BlockContextMenu`) on the block
 * under a right click in page mode, on the grip's block when the grip is
 * clicked (`page-gutter.ts`), on the caret's block from the touch toolbar's
 * button (`page-toolbar.tsx`), on a block whose focused chevron takes the menu
 * key or Shift+F10, or else on the caret's block on those keys. The
 * rows that change structure edit the document
 * (`page-block-actions.ts`) and the save writes them; Collapse is the block's
 * chevron (`page-collapse.ts`); the rest go through the commands block mode's
 * menu runs, after the save (`PageTaskActions`).
 *
 * A right click inside text selected within one block keeps the webview's own
 * menu, so Copy and Paste stay one click away. On a selection across blocks the
 * block menu takes over, in its bulk form, with
 * the rows of block mode's batch toolbar that set one task state on all of it.
 * Turn into is the slash menu's (`page-slash-commands.tsx`), run on the menu's
 * block. Left out: Zoom in (page mode has none), and block mode's touch hold:
 * a hold in the text selects a word, and one on a link, a chip or a picture
 * opens the menu.
 */

import type { Editor } from '@tiptap/core'
import { type Command, TextSelection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import type React from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { StoreApi } from 'zustand'

import type { BlockActions } from '@/components/block-tree/use-block-actions'
import { linkUrlAt } from '@/components/block-tree/use-block-touch-long-press'
import {
  BLOCK_MENU_ACTION_IDS,
  type BlockMenuActionId,
} from '@/components/editor/block-context-menu/types'
import { BlockContextMenu } from '@/components/editor/BlockContextMenu'
import { takesEmoji } from '@/editor/insert-emoji'
import {
  canMerge,
  countDeleted,
  deleteBlocks,
  mergeBlock,
  moveBlocks,
  selectedBlockIds,
  shownOf,
} from '@/editor/page-mode/page-block-actions'
import { type Fold, foldOf, isCollapsed, toggleFold } from '@/editor/page-mode/page-collapse'
import { copyPageBlocks, pasteAfterBlock } from '@/editor/page-mode/page-copy'
import { GRIP_MENU, type GripMenuDetail } from '@/editor/page-mode/page-gutter'
import { indentIds, outdentIds, treeRows } from '@/editor/page-mode/page-keys'
import { blockText } from '@/editor/page-mode/page-slash-commands'
import { linkAtCaret } from '@/editor/revealed-markers'
import type { PickerItem } from '@/editor/SuggestionList'
import { blockIdOf } from '@/editor/token-ids'
import { type BlockTypeToken, detectBlockType } from '@/lib/block-type-convert'
import { pageLinkIdAt } from '@/lib/link-chip'
import type { PriorityStep } from '@/lib/priority-levels'
import { CALLOUT_COMMANDS, SLASH_COMMANDS, TURN_INTO_COMMANDS } from '@/lib/slash-commands'
import { computeSelectionRoots, type FlatBlock } from '@/lib/tree-utils'
import type { PageBlockState } from '@/stores/page-blocks'

/** What the menu asks of the session: block mode's commands, run after the save. */
export interface PageBlockMenuActions {
  cycle: (id: string) => void
  /** Set one task state, none to clear it, on every block of `ids`, once they are saved. */
  setTodo: (ids: string[], state: string | null) => void
  cyclePriority: (id: string, next?: PriorityStep) => void
  /** Step every block of `ids` to its next priority, once they are saved. */
  cyclePriorities: (ids: string[]) => void
  openDatePicker: (id: string, mode: 'due' | 'schedule') => void
  setDueDate: (id: string, date: string | null) => void
  openPropertyDrawer: (id: string) => void
  openHistory: (id: string) => void
  /** Ask which page the blocks of `ids` go to. */
  openMoveToPage: (ids: string[]) => void
  /** Copy the blocks `ids`, with the blocks under them and all they hold, after the last. */
  duplicate: (ids: string[]) => void
  /** Run a slash item at the caret. */
  command: (item: PickerItem) => void
  /** Run slash item `turn-*` or `callout-*` on a block, once it is saved. */
  turnInto: (ids: string[], item: PickerItem) => void
  turnIntoPage: (id: string) => void
}

export interface PageBlockMenuProps {
  editor: Editor | null
  pageId: string
  pageStore: StoreApi<PageBlockState>
  actions: React.RefObject<PageBlockMenuActions>
  /** Absent on a touch phone, which has no tab bar to open a tab on. */
  onOpenLinkInNewTab: BlockActions['onOpenLinkInNewTab']
  /** Told as the menu opens and closes, for the touch toolbar's button. */
  onOpenChange?: ((open: boolean) => void) | undefined
}

/** The menu's block, where it opens, and the blocks it acts on: the selection when the block is in it. */
interface OpenMenu {
  blockId: string
  position: { x: number; y: number }
  linkUrl?: string
  pageLinkId?: string
  selectedIds: string[]
  /** How many blocks its *Delete* takes with them: those under them too. */
  deleteCount: number
  /** Where *Insert emoji…* puts it: the right-clicked place, the caret, or the block's end. */
  caret: number
  /** The block's row as the store held it once saved; none while it is not saved yet. */
  row: FlatBlock | undefined
  /** The block's type as the document holds it, which the store lags while it is typed in. */
  blockType: BlockTypeToken
  fold: Fold | null
  /** The chevron it opened from with the keyboard, which takes the focus back; else the editor. */
  trigger: HTMLElement | null
}

/** The block at document position `pos`. */
function blockAt(view: EditorView, pos: number): string | null {
  const { doc } = view.state
  const index = doc.resolve(Math.max(0, Math.min(pos, doc.content.size))).index(0)
  return blockIdOf(doc.child(Math.min(index, doc.childCount - 1)))
}

/** The block under a point outside any block's own element: the margin around the document. */
function blockAtCoords(view: EditorView, coords: { left: number; top: number }): string | null {
  const at = view.posAtCoords(coords)
  return at === null ? null : blockAt(view, at.pos)
}

/** The caret if it is in block `blockId`, else the end of the block's text. */
function caretIn(view: EditorView, blockId: string): number {
  const { doc, selection } = view.state
  if (blockAt(view, selection.head) === blockId) return selection.head
  let end = 0
  doc.forEach((node, offset) => {
    if (blockIdOf(node) === blockId) end = offset + node.nodeSize
  })
  return TextSelection.near(doc.resolve(end), -1).head
}

/** The blocks the menu acts on: the selection's, if it spans several and holds `blockId`. */
function selectedBlocks(view: EditorView, blockId: string): string[] {
  const ids = selectedBlockIds(view.state)
  return ids.length > 1 && ids.includes(blockId) ? ids : [blockId]
}

/** Whether a right click at `pos` is on text selected within one block, where the webview's menu stays. */
function onSelectedText(view: EditorView, coords: { left: number; top: number }): boolean {
  const { empty, from, to, $from, $to } = view.state.selection
  if (empty || $from.index(0) !== $to.index(0)) return false
  const at = view.posAtCoords(coords)
  return at !== null && at.pos >= from && at.pos <= to
}

const EMOJI = SLASH_COMMANDS.find((command) => command.id === 'emoji') as PickerItem

export function PageBlockMenu({
  editor,
  pageId,
  pageStore,
  actions,
  onOpenLinkInNewTab,
  onOpenChange,
}: PageBlockMenuProps): React.ReactElement | null {
  const [open, setOpen] = useState<OpenMenu | null>(null)
  const isOpen = open !== null
  useEffect(() => onOpenChange?.(isOpen), [isOpen, onOpenChange])

  useEffect(() => {
    if (editor === null || editor.isDestroyed) return
    const { view } = editor
    const show = (
      menu: Omit<OpenMenu, 'deleteCount' | 'row' | 'blockType' | 'fold' | 'trigger'>,
      trigger?: Element,
    ): void => {
      setOpen({
        ...menu,
        deleteCount: countDeleted(view.state, menu.selectedIds),
        row: pageStore.getState().blocksById.get(menu.blockId),
        blockType: detectBlockType(blockText(editor, menu.blockId).read()),
        fold: foldOf(view.state, menu.blockId),
        trigger:
          trigger instanceof HTMLElement && trigger === document.activeElement ? trigger : null,
      })
    }
    const onContextMenu = (e: MouseEvent): void => {
      const target = e.target
      if (e.defaultPrevented || !(target instanceof Element)) return
      if (target.closest('input, textarea') !== null) return
      const linkUrl = linkUrlAt(target)
      // A finger's hold on the text selects the word there. A chip or a picture is no text.
      const onText = target instanceof HTMLElement && target.isContentEditable
      if ((e as PointerEvent).pointerType === 'touch' && onText && linkUrl === undefined) return
      const coords = { left: e.clientX, top: e.clientY }
      const blockId =
        target.closest('[data-page-block-id]')?.getAttribute('data-page-block-id') ??
        blockAtCoords(view, coords)
      if (blockId === null) return
      if (onSelectedText(view, coords)) return
      e.preventDefault()
      const pageLinkId = pageLinkIdAt(target)
      show({
        blockId,
        position: { x: e.clientX, y: e.clientY },
        ...(linkUrl === undefined ? {} : { linkUrl }),
        ...(pageLinkId === undefined ? {} : { pageLinkId }),
        caret: view.posAtCoords(coords)?.pos ?? caretIn(view, blockId),
        selectedIds: selectedBlocks(view, blockId),
      })
    }
    /** Open on block `blockId` below `control`, the grip or the block's chevron. */
    const showAtControl = (control: Element, blockId: string): void => {
      const box = control.getBoundingClientRect()
      show(
        {
          blockId,
          position: { x: box.left, y: box.bottom },
          caret: caretIn(view, blockId),
          selectedIds: selectedBlocks(view, blockId),
        },
        control,
      )
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'ContextMenu' && !(e.key === 'F10' && e.shiftKey)) return
      // On a focused chevron, its block's menu.
      const gutter = e.target instanceof Element ? e.target.closest('.page-block-gutter') : null
      const owner =
        gutter?.closest('[data-page-block-id]')?.getAttribute('data-page-block-id') ?? null
      if (owner !== null) {
        e.preventDefault()
        showAtControl(e.target as Element, owner)
        return
      }
      const { head } = view.state.selection
      const blockId = blockAt(view, head)
      if (blockId === null) return
      e.preventDefault()
      const caret = view.coordsAtPos(head)
      const pageLinkId = linkAtCaret(view.state)
      show({
        blockId,
        position: { x: caret.left, y: caret.bottom },
        ...(pageLinkId === null ? {} : { pageLinkId }),
        caret: head,
        selectedIds: selectedBlocks(view, blockId),
      })
    }
    // Not on a drag's release, which the drag swallows (`page-drag.ts`).
    const onGrip = (e: Event): void => {
      const { blockId, grip } = (e as CustomEvent<GripMenuDetail>).detail
      showAtControl(grip, blockId)
    }
    view.dom.addEventListener('contextmenu', onContextMenu)
    view.dom.addEventListener('keydown', onKeyDown)
    view.dom.addEventListener(GRIP_MENU, onGrip)
    return () => {
      view.dom.removeEventListener('contextmenu', onContextMenu)
      view.dom.removeEventListener('keydown', onKeyDown)
      view.dom.removeEventListener(GRIP_MENU, onGrip)
    }
  }, [editor, pageStore])

  // The menu's close drops focus with its rows; a dialog an action opens takes it later.
  const wasOpen = useRef(false)
  useEffect(() => {
    if (open !== null) wasOpen.current = true
    else if (wasOpen.current && editor !== null && !editor.isDestroyed) {
      wasOpen.current = false
      const focused = document.activeElement
      if (focused === null || focused === document.body) editor.view.focus()
    }
  }, [open, editor])

  const bag = useMemo(
    () =>
      open === null || editor === null
        ? null
        : menuActions(editor, open, actions, onOpenLinkInNewTab),
    [open, editor, actions, onOpenLinkInNewTab],
  )
  if (open === null || editor === null || bag === null) return null
  // A block the store does not hold is not saved yet: a reference to it would point at nothing.
  const rows: ReadonlySet<BlockMenuActionId> = new Set(
    BLOCK_MENU_ACTION_IDS.filter(
      (id) => open.row !== undefined || (id !== 'copyBlockRef' && id !== 'copyLink'),
    ),
  )
  return (
    <BlockContextMenu
      blockId={open.blockId}
      position={open.position}
      // An action closes its own menu once it is done, not one opened since.
      onClose={() => setOpen((now) => (now === open ? null : now))}
      triggerRef={{ current: open.trigger ?? editor.view.dom }}
      actions={bag}
      actionIds={rows}
      selectedBlockIds={open.selectedIds}
      deleteCount={open.deleteCount}
      hasChildren={open.fold !== null}
      isCollapsed={open.fold === 'collapsed'}
      activeBlockType={open.blockType}
      todoState={open.row?.todo_state}
      priority={open.row?.priority}
      dueDate={open.row?.due_date}
      linkUrl={open.linkUrl}
      pageLinkId={open.pageLinkId}
      pageRefId={pageId}
    />
  )
}

/**
 * The menu's actions on `menu`'s blocks. Over a selection a row runs once, on
 * the selection's top blocks, whichever block the menu loops over: the
 * blocks under a selected block move with it.
 */
function menuActions(
  editor: Editor,
  menu: OpenMenu,
  actions: React.RefObject<PageBlockMenuActions>,
  onOpenLinkInNewTab: BlockActions['onOpenLinkInNewTab'],
): BlockActions {
  const { view } = editor
  const roots = computeSelectionRoots(treeRows(view.state.doc), menu.selectedIds)
  const done = new Set<string>()
  const once = (row: string, run: () => void) => () => {
    if (done.has(row)) return
    done.add(row)
    run()
  }
  const run = (command: Command) => command(view.state, view.dispatch, view)
  const mergeable = menu.selectedIds.length === 1 && canMerge(view.state, menu.blockId)
  const bag: BlockActions = {
    // Called for each block selected.
    onToggleTodo: (id) => {
      if (shownOf(view.state, [id]).length > 0) actions.current.cycle(id)
    },
    onBatchSetTodo: (state) =>
      actions.current.setTodo(shownOf(view.state, menu.selectedIds), state),
    onTogglePriority: (id, next) => actions.current.cyclePriority(id, next),
    onBatchCyclePriority: (ids) => actions.current.cyclePriorities(shownOf(view.state, ids)),
    onOpenDatePicker: (id, mode) => actions.current.openDatePicker(id, mode),
    onSetDueDate: (id, date) => actions.current.setDueDate(id, date),
    onShowProperties: (id) => actions.current.openPropertyDrawer(id),
    onShowHistory: (id) => actions.current.openHistory(id),
    onIndent: once('indent', () => run(indentIds(() => roots))),
    onDedent: once('dedent', () => run(outdentIds(() => roots))),
    onMoveUp: once('moveUp', () => run(moveBlocks(roots, -1))),
    onMoveDown: once('moveDown', () => run(moveBlocks(roots, 1))),
    onMoveToPage: (ids) => actions.current.openMoveToPage(ids),
    onTurnIntoPage: (id) => actions.current.turnIntoPage(id),
    onDelete: once('delete', () => run(deleteBlocks(roots))),
    onDuplicate: (id) => actions.current.duplicate([id]),
    onCopy: (ids, cut) => copyPageBlocks(view, ids, cut),
    onPaste: (id) => pasteAfterBlock(view, id),
    onToggleCollapse: (id) => run(toggleFold(id)),
    onBatchToggleCollapse: (ids, fold) => {
      for (const id of shownOf(view.state, ids)) {
        if (isCollapsed(view.state, id) !== fold) run(toggleFold(id))
      }
    },
    onTurnInto: (id, blockType, calloutType) => {
      const itemId = calloutType === undefined ? `turn-${blockType}` : `callout-${calloutType}`
      const item = [...TURN_INTO_COMMANDS, ...CALLOUT_COMMANDS].find((c) => c.id === itemId)
      if (item !== undefined) actions.current.turnInto([id], item)
    },
    ...(takesEmoji(blockText(editor, menu.blockId).read())
      ? {
          onInsertEmoji: () => {
            const { tr, doc } = view.state
            const at = doc.resolve(Math.min(menu.caret, doc.content.size))
            view.dispatch(tr.setSelection(TextSelection.near(at)))
            actions.current.command(EMOJI)
          },
        }
      : {}),
    ...(mergeable
      ? {
          onMerge: (id: string) => {
            run(mergeBlock(id))
          },
        }
      : {}),
    ...(onOpenLinkInNewTab === undefined ? {} : { onOpenLinkInNewTab }),
  }
  return bag
}
