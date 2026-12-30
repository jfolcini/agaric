/**
 * The keys of ticked blocks, with none being edited: ↑/↓ move the selection, Delete and Backspace
 * delete it, and each key that the block menu prints does to all of them what its row does.
 *
 * Every mounted tree (journal week and stream) runs this over the one GLOBAL selection and acts on
 * the ticked blocks its own page holds, as its bar does, so a key reaches them all. *Cut*, *Copy*
 * and *Paste* are `use-block-paste.ts` and `use-block-tree-keyboard-shortcuts.ts`.
 */

import { useEffect, useEffectEvent } from 'react'
import type { StoreApi } from 'zustand'

import { requestBlockMenu } from '@/components/block-tree/block-menu-request'
import { rowsAround } from '@/components/block-tree/use-block-drag-select'
import type { BlockTypeToken } from '@/lib/block-type-convert'
import { isTabIndentEnabled } from '@/lib/editor-preferences'
import { isEditableTarget, matchesShortcutBinding, turnIntoChord } from '@/lib/keyboard-config'
import { isTabKey } from '@/lib/keyboard-config/keys'
import { markTreeInteracted } from '@/lib/last-interacted-tree'
import { logger } from '@/lib/logger'
import type { SelectionMoveKind } from '@/lib/tree-utils'
import type { MountedIds } from '@/lib/zoom-scope'
import { selectCursorBlockId, useBlockStore } from '@/stores/blocks'
import type { PageBlockState } from '@/stores/page-blocks'
import { forEachPageStore, storeOwnsBlock } from '@/stores/page-blocks'
import { holdUndoWhile } from '@/stores/undo-holds'

interface TickedBlockKeysParams {
  pageStore: StoreApi<PageBlockState>
  visibleIds: MountedIds
  /** Runs a batch after the one before it has answered (`useBlockMultiSelect`). */
  inTurn: (batch: () => Promise<unknown>) => Promise<void>
  onMove: (ids: string[], kind: SelectionMoveKind) => Promise<void>
  onCycleTodo: (ids: string[]) => Promise<void>
  onSetPriority: (priority: string) => Promise<void>
  onCyclePriority: (ids: string[]) => Promise<void>
  onTurnInto: (ids: string[], type: BlockTypeToken, calloutType?: string) => Promise<void>
  onFold: (ids: string[], fold?: boolean) => void
  onDelete: () => Promise<void>
  // Of one block, as the menu leaves these out for several.
  onDuplicate: (id: string) => Promise<void>
  onZoomIn: (id: string) => void
  onShowProperties: (id: string) => void
  onShowHistory: (id: string) => void
}

type TickedAction = (tree: TickedBlockKeysParams, ids: string[]) => unknown

const ON_TICKED = 'agaric:on-ticked-blocks'

/** Do `action` to the ticked blocks of every mounted tree, as one undo step: a row of the block menu. */
export function onTickedBlocks(action: TickedAction): void {
  const left = new Set(useBlockStore.getState().selectedBlockIds)
  document.dispatchEvent(new CustomEvent(ON_TICKED, { detail: { action, left } }))
}

/** The keys one tree has taken: the others of a journal view act on them too. */
const taken = new WeakSet<KeyboardEvent>()

const MOVE_KEYS = {
  indentBlock: 'indent',
  dedentBlock: 'dedent',
  moveBlockUp: 'up',
  moveBlockDown: 'down',
} as const

function moveKind(e: KeyboardEvent): SelectionMoveKind | null {
  if (isTabKey(e)) {
    if (e.ctrlKey || e.metaKey || e.altKey || !isTabIndentEnabled()) return null
    return e.shiftKey ? 'dedent' : 'indent'
  }
  for (const [id, kind] of Object.entries(MOVE_KEYS)) {
    if (matchesShortcutBinding(e, id)) return kind
  }
  return null
}

/** The level of the priority key `e` is. */
function priorityLevel(e: KeyboardEvent): string | null {
  return ['1', '2', '3'].find((level) => matchesShortcutBinding(e, `priority${level}`)) ?? null
}

const isPlain = (e: KeyboardEvent): boolean => !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey

function rowOf(id: string | null): HTMLElement | null {
  return id === null ? null : document.querySelector(`li[data-block-id="${CSS.escape(id)}"]`)
}

/** Focus the cursor's row when nothing has the focus: a row that moved, or a menu that closed, lost it. */
export function focusCursorRow(options?: FocusOptions): void {
  requestAnimationFrame(() => {
    // A right click gives the view the focus, and its menu gives it back there as it closes.
    const free = [document.body, document.getElementById('main-content')]
    if (!free.some((el) => el === document.activeElement)) return
    rowOf(selectCursorBlockId(useBlockStore.getState()))?.focus(options)
  })
}

/**
 * Runs `remove` on the blocks `ids`, then puts the cursor, unless it is on another block, alone on
 * the block before them: the keys go on from there.
 */
export async function removeKeepingPlace<T>(
  pageStore: StoreApi<PageBlockState>,
  visibleIds: MountedIds,
  ids: readonly string[],
  remove: () => Promise<T>,
): Promise<T> {
  const cursorId = selectCursorBlockId(useBlockStore.getState())
  const at = visibleIds.findIndex((id) => ids.includes(id))
  const beside = at < 0 ? [] : [...visibleIds.slice(0, at).toReversed(), ...visibleIds.slice(at)]
  const answer = await remove()
  const { focusedBlockId, selectedBlockIds } = useBlockStore.getState()
  const onAnother = cursorId !== null && !ids.includes(cursorId)
  if (focusedBlockId !== null || selectedBlockIds.length > 0 || onAnother) return answer
  const { blocksById } = pageStore.getState()
  useBlockStore.setState({ selectionFocusId: beside.find((id) => blocksById.has(id)) ?? null })
  return answer
}

export function useTickedBlockKeys(params: TickedBlockKeysParams): void {
  const { pageStore, visibleIds, inTurn } = params

  /** Runs `action` as one undo step with what the other trees do to the ticked blocks of theirs. */
  const run = (action: () => Promise<unknown>) => {
    markTreeInteracted(pageStore)
    const { selectedBlockIds } = useBlockStore.getState()
    const pages: string[] = []
    forEachPageStore((pageId, store) => {
      if (selectedBlockIds.some((id) => storeOwnsBlock(store, id))) pages.push(pageId)
    })
    const [page, ...others] = pages
    holdUndoWhile(
      page ?? null,
      async () => {
        await action()
      },
      others,
    )
      .then(() => focusCursorRow())
      .catch((err: unknown) => logger.error('ticked-block-keys', 'action failed', undefined, err))
  }

  /** ↑/↓: the block before or after the cursor is selected, alone. */
  const step = (e: KeyboardEvent, cursorId: string | null, selected: readonly string[]) => {
    if (!isPlain(e) || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return false
    if (!storeOwnsBlock(pageStore, cursorId)) return false
    // A fold can have hidden the cursor's row.
    const from = visibleIds.some((id) => id === cursorId)
      ? cursorId
      : (visibleIds.find((id) => selected.includes(id)) ?? null)
    const rows = rowsAround(from, visibleIds)
    const at = rows.findIndex((id) => id === from)
    if (at < 0) return false
    const next = rows[e.key === 'ArrowUp' ? at - 1 : at + 1] ?? rows[at]
    useBlockStore.getState().setSelected([next as string])
    return true
  }

  /** What `e` does to the ticked blocks `ids`; `null` for a key that is not theirs. */
  const actionOf = (e: KeyboardEvent, ids: string[], cursorId: string | null) => {
    if (isPlain(e) && (e.key === 'Delete' || e.key === 'Backspace')) {
      return () => run(() => removeKeepingPlace(pageStore, visibleIds, ids, params.onDelete))
    }
    const kind = moveKind(e)
    if (kind !== null) return () => run(() => inTurn(() => params.onMove(ids, kind)))
    if (matchesShortcutBinding(e, 'collapseExpand')) return () => params.onFold(ids)
    if (matchesShortcutBinding(e, 'cycleTaskState')) {
      return () => run(() => inTurn(() => params.onCycleTodo(ids)))
    }
    const priority = priorityLevel(e)
    if (priority !== null) return () => run(() => params.onSetPriority(priority))
    const type = turnIntoChord(e)
    if (type !== null) return () => run(() => inTurn(() => params.onTurnInto(ids, type)))
    if (matchesShortcutBinding(e, 'turnIntoBlock')) {
      // One menu, whatever the number of days with ticked blocks: that of the cursor's.
      const { selectedBlockIds } = useBlockStore.getState()
      const at = selectedBlockIds.find((id) => id === cursorId) ?? selectedBlockIds[0] ?? null
      const row = storeOwnsBlock(pageStore, at) ? rowOf(at) : null
      return row && (() => requestBlockMenu(row, true))
    }
    const [only] = ids
    if (only === undefined || useBlockStore.getState().selectedBlockIds.length > 1) return null
    if (matchesShortcutBinding(e, 'duplicateBlock'))
      return () => run(() => params.onDuplicate(only))
    if (matchesShortcutBinding(e, 'zoomIn')) return () => params.onZoomIn(only)
    if (matchesShortcutBinding(e, 'openPropertiesDrawer')) {
      return () => params.onShowProperties(only)
    }
    if (matchesShortcutBinding(e, 'openBlockHistory')) return () => params.onShowHistory(only)
    return null
  }

  const onKeyDown = useEffectEvent((e: KeyboardEvent) => {
    const state = useBlockStore.getState()
    if (state.focusedBlockId !== null || (e.defaultPrevented && !taken.has(e))) return
    const at = document.activeElement
    const onRow = at === document.body || at?.matches('li[data-block-id]') === true
    // On a control the keys that reach or work it stay its own.
    if (!onRow && (isTabKey(e) || !at?.closest('li[data-block-id], .batch-toolbar'))) return
    if (isEditableTarget(e.target)) return
    const cursorId = selectCursorBlockId(state)
    if (onRow && step(e, cursorId, state.selectedBlockIds)) {
      e.preventDefault()
      return
    }
    const ids = state.selectedBlockIds.filter((id) => storeOwnsBlock(pageStore, id))
    const action = ids.length === 0 ? null : actionOf(e, ids, cursorId)
    if (action === null) return
    taken.add(e)
    e.preventDefault()
    // Held down, a delete would go on to blocks nobody ticked; only a move repeats.
    if (!e.repeat || moveKind(e) !== null) action()
  })
  const onTicked = useEffectEvent((e: Event) => {
    const { action, left } = (e as CustomEvent<{ action: TickedAction; left: Set<string> }>).detail
    const ids = [...left].filter((id) => storeOwnsBlock(pageStore, id))
    if (ids.length === 0) return
    // A page shown in two trees is changed by one.
    for (const id of ids) left.delete(id)
    run(() => Promise.resolve(action(params, ids)))
  })
  // The Menu key and Shift+F10, on the focused row itself: what is inside it hears its own.
  const onContextMenu = useEffectEvent((e: MouseEvent) => {
    const row = e.target
    if (!(row instanceof HTMLElement) || !row.matches('li[data-block-id]')) return
    if (!storeOwnsBlock(pageStore, row.dataset['blockId'] ?? null)) return
    e.preventDefault()
    requestBlockMenu(row)
  })
  useEffect(() => {
    const listening = new AbortController()
    const { signal } = listening
    document.addEventListener('keydown', (e) => onKeyDown(e), { signal })
    document.addEventListener('contextmenu', (e) => onContextMenu(e), { signal })
    document.addEventListener(ON_TICKED, (e) => onTicked(e), { signal })
    return () => listening.abort()
  }, [])
}
