/**
 * useBlockDnD — hook for drag-and-drop state and handlers in the block tree.
 *
 * Manages:
 * - DnD state (activeId, overId, offsetLeft)
 * - Computed memos (activeDescendants, visibleItems, projected)
 * - DnD event handlers (drag start/move/over/end/cancel)
 * - DnD sensors setup
 */

import {
  closestCenter,
  type CollisionDetection,
  type DragEndEvent,
  type DragMoveEvent,
  type DragOverEvent,
  type DragStartEvent,
  KeyboardSensor,
  pointerWithin,
  useSensor,
  useSensors,
} from '@dnd-kit/core'
import { sortableKeyboardCoordinates } from '@dnd-kit/sortable'
import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'

import { scrollBlockIntoView } from '@/components/block-tree/use-block-action-orchestration'
import { INDENT_WIDTH } from '@/components/editor/SortableBlock'
import { usePointerDragSensor } from '@/components/layout/reorder-dnd'
import { moveTasks } from '@/hooks/block-value-write'
import type { PlacedTask } from '@/hooks/task-dates'
import { RESCHEDULE_FIELDS } from '@/hooks/task-dates'
import { useAutoScrollOnDrag, useAutoScrollUnderPointer } from '@/hooks/useAutoScrollOnDrag'
import { dropDayAt, dropDayOf, type Point, useDropDay } from '@/hooks/useDropDay'
import { useRescheduleDragSourceEnabled } from '@/hooks/useRescheduleDragSource'
import { logger } from '@/lib/logger'
import { consumePreDragFocus } from '@/lib/pre-drag-focus'
import { exceedsThreshold } from '@/lib/touch-press'
import {
  computeDropIndex,
  computeSelectionRoots,
  type FlatBlock,
  getDragDescendants,
  type Projection,
  projectDepth,
  simulateProjection,
} from '@/lib/tree-utils'
import type { MountedBlocks } from '@/lib/zoom-scope'

interface UseBlockDnDParams {
  blocks: FlatBlock[]
  /**
   * The ACTIVE view projection — the rows the drag can actually target, and
   * the list the depth projection is computed against.
   *
   * Brand-gated (`MountedBlocks`) alongside the other command paths, so the
   * type holds it to the mounted rows.
   */
  collapsedVisible: MountedBlocks
  /**
   * Parent that depth-0 drops in `collapsedVisible` resolve to. This is the
   * page root normally, but the ZOOMED block id when a zoom is active:
   * `zoomedVisible` rebases depth to 0 at the zoomed block's children, so a
   * depth-0 projection must reparent to the zoomed block, not the page root.
   */
  rootParentId: string | null
  rovingEditor: { activeBlockId: string | null }
  /**
   * Global multi-selection. When the dragged block is one of these and
   * the selection has >1 root, the drag moves the WHOLE selection (see
   * `handleDragEnd`).
   */
  selectedBlockIds: string[]
  handleFlush: () => string | null
  setFocused: (id: string | null) => void
  /** Resolves `false` when the move failed, as `moveToParent` and `moveBlocks` do. */
  reorder: (blockId: string, newIndex: number) => Promise<boolean>
  moveToParent: (
    blockId: string,
    newParentId: string | null,
    newPosition: number,
  ) => Promise<boolean>
  /**
   * Move a contiguous set of selection-root blocks under a new parent at
   * a 0-based sibling slot. Required for multi-select drag; optional so call
   * sites that never multi-select can omit it.
   */
  moveBlocks?: (ids: string[], newParentId: string | null, newIndex: number) => Promise<boolean>
  /**
   * The siblings a collapsed heading hides (`useBlockCollapse`): its
   * drag carries them, through `moveBlocks`, so one undo puts them back.
   */
  foldedSiblings?: (blockId: string) => string[]
  scrollContainerRef?: RefObject<HTMLElement | null>
  /** Moves lines dragged by the grip of one that is no task to the end of another day. */
  moveToDay?: (ids: string[], day: string) => void
}

/**
 * Resolve the *rendered* indent width (the CSS `--indent-width` custom
 * property) so the drag's pointer-distance-per-level matches the indent guides.
 * The JS `INDENT_WIDTH` constant is 24, but the CSS var drops to 16px on coarse
 * pointers and 12px on ≤640px viewports (see index.css). Reading the constant
 * made the drag disagree with the guides on those viewports. Falls back to
 * `INDENT_WIDTH` when unset, not a number, or not above zero.
 * Page mode's drag reads it too.
 */
export function resolveIndentWidth(): number {
  const raw = getComputedStyle(document.documentElement).getPropertyValue('--indent-width')
  const parsed = Number.parseFloat(raw)
  return parsed > 0 ? parsed : INDENT_WIDTH
}

/** A touch hold released within the drift the long-press hook tolerates. */
function isStillTouchDrop({ activatorEvent, delta }: DragEndEvent): boolean {
  return activatorEvent.type === 'touchstart' && !exceedsThreshold(delta.x, delta.y)
}

/**
 * `slot`, counted among the shown children of `parentId` that are not
 * `moving` (`computeDropIndex` over the drag's rows), as a slot among all of
 * them. A folded heading's section hides siblings: a drop before a shown
 * sibling lands before it, and one after the last lands past what it folds.
 */
export function slotAmongAll(
  blocks: readonly FlatBlock[],
  shown: readonly FlatBlock[],
  parentId: string | null,
  slot: number,
  moving: ReadonlySet<string>,
  foldedSiblings: ((blockId: string) => string[]) | undefined,
): number {
  const isSibling = (b: FlatBlock) => (b.parent_id ?? null) === parentId && !moving.has(b.id)
  const visible = shown.filter(isSibling)
  const last = visible.at(-1)
  if (last === undefined) return slot
  const all = blocks.filter(isSibling).map((b) => b.id)
  const before = visible[slot]
  if (before !== undefined) return all.indexOf(before.id)
  // After the last shown sibling: past it and the siblings its fold hides.
  const hidden = (foldedSiblings?.(last.id) ?? []).filter((id) => !moving.has(id))
  return all.indexOf(last.id) + 1 + hidden.length
}

/** Whether a drag that began in a day's `notes` has its pointer off them, where a drop reorders nothing. */
function isOffNotes(pointer: Point, notes: HTMLElement): boolean {
  const over = dropDayAt(pointer)
  if (over !== null) return over !== dropDayOf(notes)
  // The calendar can hang over the notes.
  if (document.elementFromPoint(pointer.x, pointer.y)?.closest('[role="dialog"]')) return true
  // Left of the notes is still theirs: an outdent carries the pointer out there.
  const { top, bottom, right } = notes.getBoundingClientRect()
  return pointer.y < top || pointer.y > bottom || pointer.x > right
}

export interface UseBlockDnDReturn {
  activeId: string | null
  overId: string | null
  projected: Projection | null
  /**
   * Whether the projected drop lands AFTER the over-row (i.e. the user
   * is dragging downward, with the active block currently above the over-row in
   * document order). The drop indicator renders BELOW the over-row when true,
   * ABOVE it when false, as it is when there is no active drag / over-target.
   */
  dropAfter: boolean
  visibleItems: readonly FlatBlock[]
  /**
   * Whether the active drag moves several roots (the dragged block is
   * one of >1 selection roots, or a folded heading carrying its section)
   * rather than a single block.
   */
  isMultiDrag: boolean
  /**
   * The roots the active drag moves: the selection roots, each folded
   * heading's hidden siblings after it. Empty unless `isMultiDrag`.
   */
  dragRoots: string[]
  /**
   * The tasks that a drop on another day dates: the dragged one, with those
   * selected with it. Empty where no day takes them, or when it is no task.
   */
  liftedTasks: PlacedTask[]
  /** False once the tasks went to another day: nothing lands in this tree. */
  dropSettles: boolean
  /** Where the row a pointer lifted stood on screen; `null` for a drag by the keyboard. */
  liftedTop: number | null
  sensors: ReturnType<typeof useSensors>
  collisionDetection: CollisionDetection
  handleDragStart: (event: DragStartEvent) => void
  handleDragMove: (event: DragMoveEvent) => void
  handleDragOver: (event: DragOverEvent) => void
  handleDragEnd: (event: DragEndEvent) => void
  handleDragCancel: () => void
}

export function useBlockDnD({
  blocks,
  collapsedVisible,
  rootParentId,
  rovingEditor,
  selectedBlockIds,
  handleFlush,
  setFocused,
  reorder,
  moveToParent,
  moveBlocks,
  foldedSiblings,
  scrollContainerRef,
  moveToDay,
}: UseBlockDnDParams): UseBlockDnDReturn {
  const [activeId, setActiveId] = useState<string | null>(null)
  const [overId, setOverId] = useState<string | null>(null)
  const [offsetLeft, setOffsetLeft] = useState(0)
  // The rendered `--indent-width` resolved at drag start, so the
  // projection's pointer-distance-per-level matches the visible indent guides
  // on coarse/narrow viewports (where the CSS var differs from INDENT_WIDTH).
  const [indentWidth, setIndentWidth] = useState<number>(INDENT_WIDTH)

  // Set while the pointer drags in a view whose days take tasks: the notes of the day it began in.
  const takesTasks = useRescheduleDragSourceEnabled()
  const [dayDrag, setDayDrag] = useState<HTMLElement | null>(null)
  const [dropSettles, setDropSettles] = useState(true)
  const [liftedTop, setLiftedTop] = useState<number | null>(null)

  // Auto-scroll when dragging near viewport edges
  const fallbackRef = useRef<HTMLElement | null>(null)
  useAutoScrollOnDrag(scrollContainerRef ?? fallbackRef, !!activeId && !dayDrag)
  useAutoScrollUnderPointer(!!dayDrag)

  // While a drag runs Escape is its own: dnd-kit cancels on it but leaves the key to the view.
  const dragging = activeId !== null
  useEffect(() => {
    if (!dragging) return
    const claim = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') e.preventDefault()
    }
    const drag = new AbortController()
    window.addEventListener('keydown', claim, { capture: true, signal: drag.signal })
    return () => drag.abort()
  }, [dragging])

  const liftedTasks = useMemo((): PlacedTask[] => {
    if (!activeId || !dayDrag) return []
    const ids = selectedBlockIds.includes(activeId) ? selectedBlockIds : [activeId]
    const tasks = blocks.filter((b) => b.todo_state !== null && ids.includes(b.id))
    if (!tasks.some((task) => task.id === activeId)) return []
    return tasks.map((task) => ({
      task,
      fields: RESCHEDULE_FIELDS.filter((field) => task[field] === dayDrag.dataset['day']),
    }))
  }, [activeId, dayDrag, selectedBlockIds, blocks])
  // A line that is no task has no date to change: it goes to the day itself, with what is selected.
  const liftedLines = useMemo((): string[] => {
    if (!activeId || !dayDrag || !moveToDay || liftedTasks.length > 0) return []
    const roots = computeSelectionRoots(blocks, selectedBlockIds)
    return roots.includes(activeId) ? roots : [activeId]
  }, [activeId, dayDrag, moveToDay, liftedTasks, blocks, selectedBlockIds])
  // Where the day itself takes no drop, it is still where its own tasks and lines came from.
  const ownDay = liftedTasks.every(({ fields }) => fields.length > 0) && dayDrag?.dataset['day']
  const readDropDay = useDropDay(
    liftedTasks.length + liftedLines.length > 0,
    dropDayOf(dayDrag)?.dataset['dropDate'] ?? (ownDay || null),
    liftedLines.length === 0,
  )
  const collisionDetection = useCallback<CollisionDetection>(
    (args) => {
      if (dayDrag && args.pointerCoordinates && isOffNotes(args.pointerCoordinates, dayDrag)) {
        return []
      }
      const at = args.pointerCoordinates
      if (!at) return closestCenter(args)
      // The row at the pointer's height: the grip of a ticked row hangs left of the rows, the lifted
      // card is one line high, so in a tall row the middle of the row before it can be nearer than
      // the middle of its own, and the card moves when other ticked rows leave the list above it.
      const row = args.droppableRects.get(args.active.id)
      const x = row ? row.left + row.width / 2 : at.x
      const under = pointerWithin({ ...args, pointerCoordinates: { x, y: at.y } })
      if (under.length > 0) return under
      const top = at.y - args.collisionRect.height / 2
      return closestCenter({ ...args, collisionRect: { ...args.collisionRect, top } })
    },
    [dayDrag],
  )

  const rovingEditorRef = useRef(rovingEditor)
  useLayoutEffect(() => {
    rovingEditorRef.current = rovingEditor
  })

  // The block that was being edited when the drag began. `handleDragStart`
  // clears focus (flush + setFocused(null)); if the drag is then CANCELLED (Esc)
  // or ends as a no-op (released over nothing), we restore this focus so the user
  // lands back where they were instead of with no focused block.
  const preDragFocusedIdRef = useRef<string | null>(null)

  // Selection roots for the active drag. When the dragged block is part
  // of a multi-selection, the whole selection moves as one gesture. We collapse
  // the selection to its top-level "roots" (selected blocks not already nested
  // inside another selected block) so a nested selected child travels inside its
  // ancestor's subtree instead of being moved independently. Computed against
  // the full `blocks` (true tree) so collapsed/zoomed views don't drop roots.
  // A drag is a multi-drag only when the dragged block is itself a root AND
  // there is more than one root — otherwise it stays single-block behaviour.
  //
  // A folded heading carries the siblings its section hides, so its
  // drag is a multi-drag of the heading and those siblings.
  const dragRoots = useMemo(() => {
    if (!activeId) return []
    const selectionRoots = computeSelectionRoots(blocks, selectedBlockIds)
    let roots = selectionRoots.includes(activeId) ? selectionRoots : [activeId]
    if (foldedSiblings) {
      roots = [...new Set(roots.flatMap((id) => [id, ...foldedSiblings(id)]))]
    }
    return roots.length > 1 ? roots : []
  }, [activeId, selectedBlockIds, blocks, foldedSiblings])

  const isMultiDrag = dragRoots.length > 0

  // Items visible during drag: exclude descendants of the active item
  const activeDescendants = useMemo(
    () => (activeId ? getDragDescendants(collapsedVisible, activeId) : new Set<string>()),
    [activeId, collapsedVisible],
  )

  // R12 — during a multi-drag EVERY selected root moves, so the OTHER
  // roots' rows and their descendants must not offer projection/drop targets:
  // `getProjection` could otherwise project a parent equal to (own-parent
  // violation) or inside (cycle) another moving subtree — an op the backend
  // rejects 100% of the time, failing the whole batch after a visually valid
  // drop indicator. Mirrors the single-drag exclusion of the active block's
  // own descendants. Empty unless the drag is a multi-drag.
  const otherMovingSubtrees = useMemo(() => {
    const excluded = new Set<string>()
    for (const rootId of dragRoots) {
      if (rootId === activeId) continue
      excluded.add(rootId)
      for (const id of getDragDescendants(collapsedVisible, rootId)) excluded.add(id)
    }
    return excluded
  }, [activeId, dragRoots, collapsedVisible])

  const visibleItems = useMemo(
    () =>
      activeId
        ? collapsedVisible.filter(
            (b) => !activeDescendants.has(b.id) && !otherMovingSubtrees.has(b.id),
          )
        : collapsedVisible,
    [collapsedVisible, activeId, activeDescendants, otherMovingSubtrees],
  )

  // Slot basis for the multi-drag drop. Contiguous-run semantics: the whole
  // selection lands as ONE run among the NON-moving
  // siblings, so the drop slot must be counted over the non-moving blocks only —
  // i.e. the run's base insertion position. This is exactly `visibleItems` (the
  // active root stays as the drag placeholder — `computeDropIndex` excludes it
  // via its `activeId` arg, and needs it present to resolve drop direction —
  // while every OTHER moving root and all moving subtrees are excluded).
  const slotItems = visibleItems

  // Height of the dragged subtree (max descendant depth − root depth), so the
  // projection can't offer a depth whose descendants would exceed
  // MAX_BLOCK_DEPTH and get rejected by the backend. For a multi-drag
  // every root lands at the projected depth, so the ceiling must respect the
  // TALLEST moving subtree, not just the active one's.
  const subtreeHeight = useMemo(() => {
    if (!activeId) return 0
    const roots = isMultiDrag ? dragRoots : [activeId]
    const depthById = new Map(collapsedVisible.map((b) => [b.id, b.depth] as const))
    let h = 0
    for (const rootId of roots) {
      for (const id of getDragDescendants(collapsedVisible, rootId)) {
        h = Math.max(h, (depthById.get(id) as number) - (depthById.get(rootId) as number))
      }
    }
    return h
  }, [activeId, isMultiDrag, dragRoots, collapsedVisible])

  // Projection, split so a horizontal pointer tick doesn't re-clone the visible
  // array. The expensive structural simulation (array clone + splices +
  // findIndex) is memoized on the STRUCTURAL inputs only — NOT `offsetLeft` — so
  // every horizontal drag move reuses it and only reruns the cheap depth/parent
  // tail below. The composed result is identical to a single `getProjection` call.
  const projectionSim = useMemo(() => {
    if (!activeId || !overId) return null
    return simulateProjection(visibleItems, activeId, overId, rootParentId, subtreeHeight)
  }, [activeId, overId, visibleItems, rootParentId, subtreeHeight])

  // Cheap offset-dependent tail: reruns on horizontal movement but reuses the
  // memoized structural sim above.
  const projected = useMemo(() => {
    if (!projectionSim) return null
    return projectDepth(projectionSim, offsetLeft, indentWidth)
  }, [projectionSim, offsetLeft, indentWidth])

  // Direction of the projected drop relative to the over-row. The drop
  // lands AFTER the over-row when the active block currently sits ABOVE it in
  // document order (dragging downward). Derived from indices in `visibleItems`
  // (descendants of the active block are already excluded, so the comparison is
  // purely between the head and the over-row). False when over the active row
  // itself, the sentinel, or nothing: the indicator then renders above.
  const dropAfter = useMemo(() => {
    const indexOf = (id: string | null) => visibleItems.findIndex((b) => b.id === id)
    return indexOf(activeId) < indexOf(overId)
  }, [activeId, overId, visibleItems])

  // ── DnD sensors ────────────────────────────────────────────────────
  // Discriminated by POINTER COARSENESS (`useIsTouch`), the same signal
  // the row's touch controls render on; viewport width disagreed with it on a
  // narrow desktop window and on a large tablet.
  //
  // Coarse pointer: the whole row is the activator and a hold starts the drag,
  // so it needs the TouchSensor. The PointerSensor only survives the browser's
  // scroll takeover (`pointercancel`) under `touch-action: none`, which a row
  // the page scrolls by cannot carry; the TouchSensor prevents `touchmove`
  // itself once the hold has activated. Its delay and tolerance are the
  // long-press hook's, so the hold, the menu and the drag are one gesture.
  // Fine pointer: 8px of travel, so a click still clicks.
  const sensors = useSensors(
    usePointerDragSensor(),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  // ── DnD handlers ───────────────────────────────────────────────────
  const handleDragStart = useCallback(
    (event: DragStartEvent) => {
      const id = event.active.id as string
      setActiveId(id)
      setOverId(id)
      setOffsetLeft(0)
      // Re-resolve the rendered indent width at the start of each drag
      // so a viewport/media-query change since mount is reflected.
      setIndentWidth(resolveIndentWidth())
      const { activatorEvent } = event
      const byPointer = activatorEvent.type !== 'keydown'
      const pressed = activatorEvent.target as Element | null
      const notes = pressed?.closest<HTMLElement>('[data-day]')
      setDayDrag((takesTasks && byPointer && notes) || null)
      const row = byPointer ? pressed?.closest('.sortable-block') : null
      setLiftedTop(row?.getBoundingClientRect().top ?? null)
      setDropSettles(true)

      // Capture the pre-drag focused block so a cancel/no-op can restore it.
      //
      // A handle press blurs the editor before this runs, but
      // `useEditorBlur` keeps a mouse press's block in edit mode until the press
      // ends, so the live `activeBlockId` still names it here. The handle's own
      // snapshot (`capturePreDragFocus`) covers a press whose blur already
      // cleared the focus. ALWAYS consume it, so a handle press that never became
      // a drag can't leak a stale id into a later keyboard drag.
      const liveFocus = rovingEditorRef.current.activeBlockId
      const capturedFocus = consumePreDragFocus()
      preDragFocusedIdRef.current = liveFocus ?? capturedFocus

      // Flush editor if active
      if (liveFocus) {
        handleFlush()
        setFocused(null)
      }
    },
    [handleFlush, setFocused, takesTasks],
  )

  const handleDragMove = useCallback((event: DragMoveEvent) => {
    setOffsetLeft(event.delta.x)
  }, [])

  const handleDragOver = useCallback((event: DragOverEvent) => {
    setOverId((event.over?.id as string) ?? null)
  }, [])

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event
      const day = readDropDay()

      // Reset DnD state
      setActiveId(null)
      setOverId(null)
      setDayDrag(null)

      if (day !== null) {
        setDropSettles(false)
        if (liftedLines.length > 0) moveToDay?.(liftedLines, day)
        else void moveTasks(liftedTasks, day)
      }
      // Released over another day or nothing: no move in here, so restore the pre-drag focus
      // (a successful move below restores focus on the dragged block instead). Not on a
      // line that has left.
      if (day !== null || !over) {
        const edited = preDragFocusedIdRef.current
        const left =
          day !== null &&
          liftedLines.some(
            (id) => id === edited || getDragDescendants(blocks, id).has(edited ?? ''),
          )
        if (edited && !left) setFocused(edited)
        preDragFocusedIdRef.current = null
        return
      }
      // Capture before clearing: an over-self drop that moves nothing (below)
      // restores this focus like the `!over` and Esc-cancel paths do. Not for a
      // still touch hold-and-release: that gesture opens the block menu on
      // `touchend` (`SortableBlock`), and refocusing the editor under it would
      // pull focus out of the menu and pop the keyboard.
      const preDragFocusedId = isStillTouchDrop(event) ? null : preDragFocusedIdRef.current
      preDragFocusedIdRef.current = null

      const blockId = active.id as string
      const activeBlock = blocks.find((b) => b.id === blockId)

      // On success restore focus on the dragged block so EditableBlock's
      // `isFocused` effect re-fires `scrollIntoView` and the viewport tracks it.
      // A finger's drop only scrolls to it, unless it was being edited: the focus
      // would bring the keyboard up over what is being arranged.
      // Only restore on success — if the move fails, leave focus cleared.
      // Terminal handler: the `.catch` below ends the chain, so callers have
      // nothing left to await or handle.
      const restoreFocusOnSuccess = (label: string, p: Promise<boolean>): void => {
        p.then((moved) => {
          if (!moved) return
          if (event.activatorEvent.type === 'touchstart' && preDragFocusedId !== blockId) {
            scrollBlockIntoView(blockId)
          } else {
            setFocused(blockId)
          }
        }).catch((err: unknown) => {
          logger.warn('useBlockDnD', `${label} failed after drag — focus cleared`, { blockId }, err)
        })
      }

      const parentChanged =
        projected !== null && projected.parentId !== (activeBlock?.parent_id ?? rootParentId)
      if (active.id === over.id && !parentChanged) {
        // Zero-effective-movement drop (over self, same parent/depth):
        // nothing moved, so treat it as a cancel and restore the editor
        // focus the drag start cleared.
        if (preDragFocusedId) setFocused(preDragFocusedId)
        return
      }

      // Multi-select drag. When the dragged block is one of >1 selection
      // roots, relocate the WHOLE selection (contiguous, order-preserving) to
      // the projected slot instead of moving just the active block + its own
      // subtree. Requires a projection (drop position) and the `moveBlocks`
      // action.
      if (isMultiDrag && projected && activeBlock) {
        // `moveBlocks` is the only path that can relocate the whole
        // selection. If it's not wired, do NOT fall through to the single-block
        // path: that would silently move just the active block's subtree while
        // the rest of the visible selection stays put — which looks like a bug.
        // No-op the drop with a warning instead. (Latent: the live BlockTree
        // always passes `moveBlocks`.)
        if (!moveBlocks) {
          logger.warn(
            'useBlockDnD',
            'multi-select drag dropped: `moveBlocks` is not wired, so the whole selection cannot be moved (refusing to relocate just the active block)',
            { dragRoots },
          )
          return
        }
        // Contiguous-run semantics: `newIndex` is the
        // run's base position among the NON-moving siblings — moveBlocks lands
        // the whole selection there as one contiguous run, in selection order.
        // 0-based sibling slot under projected parent. R12 — counted over
        // `slotItems` (== `visibleItems`; every other moving root and its
        // subtree are excluded — see the memo above).
        const newIndex = slotAmongAll(
          blocks,
          slotItems,
          projected.parentId,
          computeDropIndex(slotItems, projected.parentId, over.id as string, blockId),
          new Set(dragRoots),
          foldedSiblings,
        )
        restoreFocusOnSuccess('moveBlocks', moveBlocks(dragRoots, projected.parentId, newIndex))
        return
      }

      if (projected && activeBlock) {
        // Send the 0-based sibling slot; the backend derives the
        // convergent fractional key (no colliding / `<= 0` positions).
        const newIndex = slotAmongAll(
          blocks,
          visibleItems,
          projected.parentId,
          computeDropIndex(visibleItems, projected.parentId, over.id as string, blockId),
          new Set([blockId]),
          foldedSiblings,
        )

        if (parentChanged) {
          // Reparent / nest / change depth → structural change needs a refetch.
          restoreFocusOnSuccess('moveToParent', moveToParent(blockId, projected.parentId, newIndex))
          return
        }

        // R5: a same-parent reorder takes the optimistic local-splice
        // path instead of `moveToParent`'s full `load()` refetch.
        restoreFocusOnSuccess('reorder', reorder(blockId, newIndex))
        return
      }

      // Fallback (no projection): same-parent reorder by sibling slot.
      const newIndex = computeDropIndex(
        blocks,
        activeBlock?.parent_id ?? rootParentId,
        over.id as string,
        blockId,
      )
      restoreFocusOnSuccess('reorder', reorder(blockId, newIndex))
    },
    [
      blocks,
      rootParentId,
      projected,
      visibleItems,
      slotItems,
      moveToParent,
      reorder,
      setFocused,
      isMultiDrag,
      dragRoots,
      moveBlocks,
      foldedSiblings,
      readDropDay,
      liftedTasks,
      liftedLines,
      moveToDay,
    ],
  )

  const handleDragCancel = useCallback(() => {
    setActiveId(null)
    setOverId(null)
    setDayDrag(null)
    // Esc-cancel returns the user to the block they were editing.
    if (preDragFocusedIdRef.current) setFocused(preDragFocusedIdRef.current)
    preDragFocusedIdRef.current = null
  }, [setFocused])

  return {
    activeId,
    overId,
    projected,
    dropAfter,
    visibleItems,
    isMultiDrag,
    dragRoots,
    liftedTasks,
    dropSettles,
    liftedTop,
    sensors,
    collisionDetection,
    handleDragStart,
    handleDragMove,
    handleDragOver,
    handleDragEnd,
    handleDragCancel,
  }
}
