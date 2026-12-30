/**
 * Tests for useBlockDnD hook — drag-and-drop state and handlers in the block tree.
 *
 * Validates:
 * - Initial state (activeId, overId, projected, visibleItems)
 * - handleDragStart sets DnD state and flushes editor when active
 * - handleDragMove updates offsetLeft
 * - handleDragOver updates overId
 * - handleDragEnd with parent/depth change calls moveToParent
 * - handleDragEnd with same-level reorder calls reorder
 * - handleDragEnd with no over or same block does nothing
 * - handleDragCancel resets all DnD state
 * - activeDescendants memo excludes descendants from visibleItems
 * - projected memo calls getProjection when activeId and overId are set
 * - sensors: PointerSensor (fine) / TouchSensor (coarse) + KeyboardSensor
 */

import { PointerSensor, TouchSensor } from '@dnd-kit/core'
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

// ── Module mocks (must be before imports) ────────────────────────────────

const underPointer = vi.hoisted(() => ({ current: [] as Array<{ id: string }> }))
vi.mock('@dnd-kit/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@dnd-kit/core')>()),
  closestCenter: () => [{ id: 'CLOSEST' }],
  pointerWithin: () => underPointer.current,
  KeyboardSensor: 'KeyboardSensor',
  useSensor: vi.fn((sensor: unknown, opts?: unknown) => ({ sensor, opts })),
  useSensors: vi.fn((...args: unknown[]) => args),
}))

vi.mock('@dnd-kit/sortable', () => ({
  sortableKeyboardCoordinates: vi.fn(),
}))

// `getProjection` was split into `simulateProjection` (structural, memoized
// off the horizontal offset) + `projectDepth` (cheap offset tail). The hook now
// calls those two. To keep every existing `mockedGetProjection` assertion valid,
// the mock routes the split back through a single `getProjection` spy: the sim
// packages the structural args, and `projectDepth` replays them into
// `getProjection(items, activeId, overId, dragOffset, indentWidth, rootParentId,
// subtreeHeight)` — the exact pre-split signature and return value.
vi.mock('@/lib/tree-utils', () => {
  const getProjection = vi.fn(() => null)
  return {
    getDragDescendants: vi.fn(() => new Set<string>()),
    getProjection,
    simulateProjection: vi.fn(
      (
        items: unknown,
        activeId: unknown,
        overId: unknown,
        rootParentId: unknown,
        subtreeHeight: unknown,
      ) => ({ items, activeId, overId, rootParentId, subtreeHeight }),
    ),
    projectDepth: vi.fn(
      (
        sim: {
          items: unknown
          activeId: unknown
          overId: unknown
          rootParentId: unknown
          subtreeHeight: unknown
        },
        dragOffset: unknown,
        indentWidth: unknown,
      ) =>
        (getProjection as (...args: unknown[]) => unknown)(
          sim.items,
          sim.activeId,
          sim.overId,
          dragOffset,
          indentWidth,
          sim.rootParentId,
          sim.subtreeHeight,
        ),
    ),
    computeDropIndex: vi.fn(() => 0),
    computeSelectionRoots: vi.fn(() => []),
    SENTINEL_ID: '__drop-after-last__',
  }
})

vi.mock('@/components/editor/SortableBlock', () => ({
  INDENT_WIDTH: 24,
}))

vi.mock('@/hooks/useIsTouch', () => ({
  useIsTouch: vi.fn(() => false),
}))

const takesTasks = vi.hoisted(() => ({ current: false }))
vi.mock('@/hooks/useRescheduleDragSource', () => ({
  useRescheduleDragSourceEnabled: () => takesTasks.current,
}))
vi.mock('@/hooks/useAutoScrollOnDrag', () => ({
  useAutoScrollOnDrag: vi.fn(),
  useAutoScrollUnderPointer: vi.fn(),
}))
vi.mock('@/hooks/block-value-write', () => ({ moveTasks: vi.fn(async () => undefined) }))

vi.mock('@/lib/logger', () => ({
  logger: {
    warn: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
  },
}))

// ── Imports ──────────────────────────────────────────────────────────────

import { makeBlock } from '@/__tests__/fixtures'
import { putUnderPointer } from '@/__tests__/helpers/pointer-drag'
import { slotAmongAll, useBlockDnD } from '@/components/block-tree/use-block-dnd'
import { moveTasks } from '@/hooks/block-value-write'
import { useAutoScrollOnDrag, useAutoScrollUnderPointer } from '@/hooks/useAutoScrollOnDrag'
import { NO_DATE } from '@/hooks/useDropDay'
import { useIsTouch } from '@/hooks/useIsTouch'
import { logger } from '@/lib/logger'
import { capturePreDragFocus, consumePreDragFocus } from '@/lib/pre-drag-focus'
import type { FlatBlock, Projection } from '@/lib/tree-utils'
import {
  computeDropIndex,
  computeSelectionRoots,
  getDragDescendants,
  getProjection,
} from '@/lib/tree-utils'
import type { MountedBlocks } from '@/lib/zoom-scope'

const mockedGetDragDescendants = vi.mocked(getDragDescendants)
const mockedGetProjection = vi.mocked(getProjection)
const mockedComputeDropIndex = vi.mocked(computeDropIndex)
const mockedComputeSelectionRoots = vi.mocked(computeSelectionRoots)
const mockedUseIsTouch = vi.mocked(useIsTouch)
const mockedLoggerWarn = vi.mocked(logger.warn)

// ── Helpers ──────────────────────────────────────────────────────────────

type DnDParams = Parameters<typeof useBlockDnD>[0]

/**
 * The hook's `collapsedVisible` is brand-gated (`MountedBlocks`), so a
 * caller cannot hand the drag projection the un-zoomed page list. These tests
 * build plain fixtures rather than running the real `useBlockZoom` derivation,
 * so they stand in for it here.
 *
 * Deliberately a file-local helper: the brand's whole point is that production
 * code has no reachable way to mint one, so this must not become a shared,
 * importable export.
 */
const mountScoped = (blocks: readonly FlatBlock[]): MountedBlocks => blocks as MountedBlocks

function makeDefaultParams(
  overrides?: Partial<Omit<DnDParams, 'collapsedVisible'>> & { collapsedVisible?: FlatBlock[] },
) {
  const { collapsedVisible: collapsedVisibleOverride, ...rest } = overrides ?? {}
  return {
    blocks: [
      makeBlock({ id: 'A', depth: 0, parent_id: null, position: 0, content: 'Block A' }),
      makeBlock({ id: 'B', depth: 0, parent_id: null, position: 1, content: 'Block B' }),
      makeBlock({ id: 'C', depth: 0, parent_id: null, position: 2, content: 'Block C' }),
    ],
    collapsedVisible: mountScoped(
      collapsedVisibleOverride ?? [
        makeBlock({ id: 'A', depth: 0, parent_id: null, position: 0, content: 'Block A' }),
        makeBlock({ id: 'B', depth: 0, parent_id: null, position: 1, content: 'Block B' }),
        makeBlock({ id: 'C', depth: 0, parent_id: null, position: 2, content: 'Block C' }),
      ],
    ),
    rootParentId: null,
    rovingEditor: { activeBlockId: null },
    selectedBlockIds: [],
    handleFlush: vi.fn(() => null),
    setFocused: vi.fn(),
    reorder: vi.fn(async () => true),
    moveToParent: vi.fn(async () => true),
    moveBlocks: vi.fn(async () => true),
    ...rest,
  }
}

/** Create a minimal DragStartEvent-like object. */
function makeDragStartEvent(id: string) {
  return { active: { id }, activatorEvent: { type: 'pointerdown', target: null } }
}

/** Create a minimal DragMoveEvent-like object. */
function makeDragMoveEvent(deltaX: number) {
  return { delta: { x: deltaX } } as { delta: { x: number } }
}

/** Create a minimal DragOverEvent-like object. */
function makeDragOverEvent(overId: string | null) {
  return { over: overId ? { id: overId } : null } as { over: { id: string } | null }
}

/**
 * Create a minimal DragEndEvent-like object. Defaults to a mouse drop that
 * travelled nowhere; `touch` makes it a TouchSensor drop with the given
 * finger travel (px), the shape of a hold-and-release on a block row.
 */
function makeDragEndEvent(
  activeId: string,
  overId: string | null,
  touch?: { x?: number; y?: number },
) {
  return {
    active: { id: activeId },
    over: overId ? { id: overId } : null,
    activatorEvent: { type: touch ? 'touchstart' : 'pointerdown' },
    delta: { x: touch?.x ?? 0, y: touch?.y ?? 0 },
  }
}

// ── Tests ────────────────────────────────────────────────────────────────

beforeEach(() => {
  vi.clearAllMocks()
  mockedGetDragDescendants.mockReturnValue(new Set<string>())
  mockedGetProjection.mockReturnValue(null as unknown as Projection)
  mockedComputeDropIndex.mockReturnValue(0)
  mockedComputeSelectionRoots.mockReturnValue([])
  // Drain any pre-drag focus captured by a prior test (the module-level
  // store is single-shot but a test that captures without starting a drag would
  // otherwise leak its value into the next test's `handleDragStart`).
  consumePreDragFocus()
})

describe('useBlockDnD', () => {
  // ── 1. Initial state ─────────────────────────────────────────────────

  describe('initial state', () => {
    it('returns null activeId, overId, projected', () => {
      const params = makeDefaultParams()
      const { result } = renderHook(() => useBlockDnD(params))

      expect(result.current.activeId).toBeNull()
      expect(result.current.overId).toBeNull()
      expect(result.current.projected).toBeNull()
    })

    it('returns collapsedVisible as visibleItems', () => {
      const params = makeDefaultParams()
      const { result } = renderHook(() => useBlockDnD(params))

      expect(result.current.visibleItems).toEqual(params.collapsedVisible)
    })

    it('does not call getDragDescendants when no drag is active', () => {
      const params = makeDefaultParams()
      renderHook(() => useBlockDnD(params))

      expect(mockedGetDragDescendants).not.toHaveBeenCalled()
    })
  })

  // ── 2. handleDragStart ───────────────────────────────────────────────

  describe('handleDragStart', () => {
    it('sets activeId and overId to the dragged block id', () => {
      const params = makeDefaultParams()
      const { result } = renderHook(() => useBlockDnD(params))

      act(() => {
        result.current.handleDragStart(makeDragStartEvent('B') as never)
      })

      expect(result.current.activeId).toBe('B')
      expect(result.current.overId).toBe('B')
    })

    it('does not call handleFlush or setFocused when rovingEditor.activeBlockId is null', () => {
      const params = makeDefaultParams()
      const { result } = renderHook(() => useBlockDnD(params))

      act(() => {
        result.current.handleDragStart(makeDragStartEvent('A') as never)
      })

      expect(params.handleFlush).not.toHaveBeenCalled()
      expect(params.setFocused).not.toHaveBeenCalled()
    })

    it('calls handleFlush and setFocused(null) when rovingEditor.activeBlockId is set', () => {
      const params = makeDefaultParams({
        rovingEditor: { activeBlockId: 'A' },
      })
      const { result } = renderHook(() => useBlockDnD(params))

      act(() => {
        result.current.handleDragStart(makeDragStartEvent('B') as never)
      })

      expect(params.handleFlush).toHaveBeenCalledOnce()
      expect(params.setFocused).toHaveBeenCalledWith(null)
    })
  })

  // ── 3. handleDragMove ────────────────────────────────────────────────

  describe('handleDragMove', () => {
    it('updates offsetLeft (verified via getProjection call)', () => {
      const params = makeDefaultParams()
      const { result } = renderHook(() => useBlockDnD(params))

      // Start drag to set activeId/overId
      act(() => {
        result.current.handleDragStart(makeDragStartEvent('A') as never)
      })

      // Move with delta.x = 48
      act(() => {
        result.current.handleDragMove(makeDragMoveEvent(48) as never)
      })

      // getProjection should be called with the offset; we verify the offset argument
      // The last call to getProjection should include 48 as the dragOffset
      const calls = mockedGetProjection.mock.calls
      const lastCall = calls.at(-1)
      expect(lastCall?.[3]).toBe(48) // dragOffset param
    })
  })

  // ── 4. handleDragOver ────────────────────────────────────────────────

  describe('handleDragOver', () => {
    it('updates overId to event.over.id', () => {
      const params = makeDefaultParams()
      const { result } = renderHook(() => useBlockDnD(params))

      // Start drag first
      act(() => {
        result.current.handleDragStart(makeDragStartEvent('A') as never)
      })

      act(() => {
        result.current.handleDragOver(makeDragOverEvent('C') as never)
      })

      expect(result.current.overId).toBe('C')
    })

    it('sets overId to null when event.over is null', () => {
      const params = makeDefaultParams()
      const { result } = renderHook(() => useBlockDnD(params))

      // Start drag
      act(() => {
        result.current.handleDragStart(makeDragStartEvent('A') as never)
      })

      // Over with null
      act(() => {
        result.current.handleDragOver(makeDragOverEvent(null) as never)
      })

      expect(result.current.overId).toBeNull()
    })
  })

  // ── 5. handleDragEnd — parent change via moveToParent ────────────────

  describe('handleDragEnd (parent/depth change)', () => {
    it('calls moveToParent when projected indicates depth change', () => {
      const blocks = [
        makeBlock({ id: 'A', depth: 0, parent_id: null, position: 0, content: 'Block A' }),
        makeBlock({ id: 'B', depth: 0, parent_id: null, position: 1, content: 'Block B' }),
        makeBlock({ id: 'C', depth: 0, parent_id: null, position: 2, content: 'Block C' }),
      ]
      const params = makeDefaultParams({ blocks, collapsedVisible: blocks })

      // Set up projection to indicate a depth change (B dragged under A)
      const projection: Projection = { depth: 1, parentId: 'A', maxDepth: 1, minDepth: 0 }
      mockedGetProjection.mockReturnValue(projection)
      mockedComputeDropIndex.mockReturnValue(0)

      const { result } = renderHook(() => useBlockDnD(params))

      // Start drag on B
      act(() => {
        result.current.handleDragStart(makeDragStartEvent('B') as never)
      })

      // End drag over C (projected says depth=1 parent=A)
      act(() => {
        result.current.handleDragEnd(makeDragEndEvent('B', 'C') as never)
      })

      expect(mockedComputeDropIndex).toHaveBeenCalled()
      expect(params.moveToParent).toHaveBeenCalledWith('B', 'A', 0)
    })

    it('calls moveToParent when projected indicates parent change', () => {
      const blocks = [
        makeBlock({ id: 'A', depth: 0, parent_id: null, position: 0, content: 'Block A' }),
        makeBlock({ id: 'B', depth: 1, parent_id: 'A', position: 0, content: 'Block B' }),
        makeBlock({ id: 'C', depth: 0, parent_id: null, position: 1, content: 'Block C' }),
      ]
      const params = makeDefaultParams({ blocks, collapsedVisible: blocks })

      // B is child of A (depth 1, parent A). Projection says move to root (depth 0, parent null)
      const projection: Projection = { depth: 0, parentId: null, maxDepth: 1, minDepth: 0 }
      mockedGetProjection.mockReturnValue(projection)
      mockedComputeDropIndex.mockReturnValue(2)

      const { result } = renderHook(() => useBlockDnD(params))

      // Start drag on B
      act(() => {
        result.current.handleDragStart(makeDragStartEvent('B') as never)
      })

      // End drag over C
      act(() => {
        result.current.handleDragEnd(makeDragEndEvent('B', 'C') as never)
      })

      expect(params.moveToParent).toHaveBeenCalledWith('B', null, 2)
    })

    it('calls reorder (not moveToParent) for a same-parent move at same depth (R5 #404)', () => {
      const blocks = [
        makeBlock({ id: 'A', depth: 0, parent_id: null, position: 0, content: 'Block A' }),
        makeBlock({ id: 'B', depth: 0, parent_id: null, position: 1, content: 'Block B' }),
        makeBlock({ id: 'C', depth: 0, parent_id: null, position: 2, content: 'Block C' }),
      ]
      const params = makeDefaultParams({ blocks, collapsedVisible: blocks })

      // Projection at same depth/parent but different slot (A over C). The
      // parent did not change, so it routes through the optimistic reorder
      // path instead of moveToParent's structural reload.
      const projection: Projection = { depth: 0, parentId: null, maxDepth: 1, minDepth: 0 }
      mockedGetProjection.mockReturnValue(projection)
      mockedComputeDropIndex.mockReturnValue(2)

      const { result } = renderHook(() => useBlockDnD(params))

      act(() => {
        result.current.handleDragStart(makeDragStartEvent('A') as never)
      })

      act(() => {
        result.current.handleDragEnd(makeDragEndEvent('A', 'C') as never)
      })

      expect(params.reorder).toHaveBeenCalledWith('A', 2)
      expect(params.moveToParent).not.toHaveBeenCalled()
    })

    it('resets DnD state after dragEnd', () => {
      const blocks = [
        makeBlock({ id: 'A', depth: 0, parent_id: null, position: 0, content: 'Block A' }),
        makeBlock({ id: 'B', depth: 0, parent_id: null, position: 1, content: 'Block B' }),
      ]
      const params = makeDefaultParams({ blocks, collapsedVisible: blocks })

      const projection: Projection = { depth: 1, parentId: 'A', maxDepth: 1, minDepth: 0 }
      mockedGetProjection.mockReturnValue(projection)
      mockedComputeDropIndex.mockReturnValue(0)

      const { result } = renderHook(() => useBlockDnD(params))

      act(() => {
        result.current.handleDragStart(makeDragStartEvent('B') as never)
      })

      act(() => {
        result.current.handleDragEnd(makeDragEndEvent('B', 'A') as never)
      })

      expect(result.current.activeId).toBeNull()
      expect(result.current.overId).toBeNull()
    })
  })

  // ── 6. handleDragEnd — same-level reorder ────────────────────────────

  describe('handleDragEnd (same-level reorder)', () => {
    it('calls reorder when no projection and active.id !== over.id', () => {
      const blocks = [
        makeBlock({ id: 'A', depth: 0, parent_id: null, position: 0, content: 'Block A' }),
        makeBlock({ id: 'B', depth: 0, parent_id: null, position: 1, content: 'Block B' }),
        makeBlock({ id: 'C', depth: 0, parent_id: null, position: 2, content: 'Block C' }),
      ]
      const params = makeDefaultParams({ blocks, collapsedVisible: blocks })

      // No projection (null)
      mockedGetProjection.mockReturnValue(null as unknown as Projection)

      const { result } = renderHook(() => useBlockDnD(params))

      // Start drag
      act(() => {
        result.current.handleDragStart(makeDragStartEvent('A') as never)
      })

      // Now clear the projection mock so projected is null when dragEnd reads it
      // Actually, projected is already computed during render. Since we mock
      // getProjection to return null, projected will be null.
      // But wait — after handleDragStart, activeId='A' and overId='A', so
      // getProjection gets called. We need it to return null during the next render.
      mockedGetProjection.mockReturnValue(null as unknown as Projection)

      // End drag with A over C
      act(() => {
        result.current.handleDragEnd(makeDragEndEvent('A', 'C') as never)
      })

      // The fallback path calls reorder with the computed 0-based slot
      // (computeDropIndex mocked to 0 here).
      expect(params.reorder).toHaveBeenCalledWith('A', 0)
      expect(params.moveToParent).not.toHaveBeenCalled()
    })

    it('counts the slot among the siblings of a nested block when there is no projection', () => {
      const blocks = [
        makeBlock({ id: 'P', depth: 0, parent_id: null }),
        makeBlock({ id: 'A', depth: 1, parent_id: 'P' }),
        makeBlock({ id: 'B', depth: 1, parent_id: 'P' }),
      ]
      const params = makeDefaultParams({ blocks, collapsedVisible: blocks })
      mockedGetProjection.mockReturnValue(null as unknown as Projection)
      const { result } = renderHook(() => useBlockDnD(params))
      act(() => {
        result.current.handleDragStart(makeDragStartEvent('A') as never)
      })
      act(() => {
        result.current.handleDragEnd(makeDragEndEvent('A', 'B') as never)
      })
      expect(mockedComputeDropIndex).toHaveBeenLastCalledWith(blocks, 'P', 'B', 'A')
    })

    it('still routes to reorder (slot append) when over target is unknown', () => {
      const blocks = [
        makeBlock({ id: 'A', depth: 0, parent_id: null, position: 0, content: 'Block A' }),
        makeBlock({ id: 'B', depth: 0, parent_id: null, position: 1, content: 'Block B' }),
      ]
      const params = makeDefaultParams({ blocks, collapsedVisible: blocks })

      mockedGetProjection.mockReturnValue(null as unknown as Projection)
      // computeDropIndex resolves an unknown over to an append slot.
      mockedComputeDropIndex.mockReturnValue(1)

      const { result } = renderHook(() => useBlockDnD(params))

      act(() => {
        result.current.handleDragStart(makeDragStartEvent('A') as never)
      })

      // End drag over 'Z' which doesn't exist in blocks
      act(() => {
        result.current.handleDragEnd(makeDragEndEvent('A', 'Z') as never)
      })

      expect(params.reorder).toHaveBeenCalledWith('A', 1)
      expect(params.moveToParent).not.toHaveBeenCalled()
    })
  })

  // ── 7. handleDragEnd — no over (early return) ────────────────────────

  describe('handleDragEnd (no over)', () => {
    it('does nothing when over is null', () => {
      const params = makeDefaultParams()
      const { result } = renderHook(() => useBlockDnD(params))

      act(() => {
        result.current.handleDragStart(makeDragStartEvent('A') as never)
      })

      act(() => {
        result.current.handleDragEnd(makeDragEndEvent('A', null) as never)
      })

      expect(params.reorder).not.toHaveBeenCalled()
      expect(params.moveToParent).not.toHaveBeenCalled()
      // State should still be reset
      expect(result.current.activeId).toBeNull()
      expect(result.current.overId).toBeNull()
    })
  })

  // ── 8. handleDragEnd — same block, no change ─────────────────────────

  describe('handleDragEnd (same block, no change)', () => {
    it('does nothing when active.id === over.id and no depth/parent change', () => {
      const blocks = [
        makeBlock({ id: 'A', depth: 0, parent_id: null, position: 0, content: 'Block A' }),
        makeBlock({ id: 'B', depth: 0, parent_id: null, position: 1, content: 'Block B' }),
      ]
      const params = makeDefaultParams({ blocks, collapsedVisible: blocks })

      // Projection shows same depth and same parent
      const projection: Projection = { depth: 0, parentId: null, maxDepth: 1, minDepth: 0 }
      mockedGetProjection.mockReturnValue(projection)

      const { result } = renderHook(() => useBlockDnD(params))

      act(() => {
        result.current.handleDragStart(makeDragStartEvent('A') as never)
      })

      // End drag: active=A, over=A — same block, depth=0 matches A's depth, parentId=null matches A's parent
      act(() => {
        result.current.handleDragEnd(makeDragEndEvent('A', 'A') as never)
      })

      expect(params.moveToParent).not.toHaveBeenCalled()
      expect(params.reorder).not.toHaveBeenCalled()
    })
  })

  // ── 9. handleDragCancel ──────────────────────────────────────────────

  describe('handleDragCancel', () => {
    it('resets activeId, overId', () => {
      const params = makeDefaultParams()
      const { result } = renderHook(() => useBlockDnD(params))

      // Start drag to set state
      act(() => {
        result.current.handleDragStart(makeDragStartEvent('B') as never)
      })

      expect(result.current.activeId).toBe('B')
      expect(result.current.overId).toBe('B')

      act(() => {
        result.current.handleDragCancel()
      })

      expect(result.current.activeId).toBeNull()
      expect(result.current.overId).toBeNull()
    })

    it('resets offsetLeft (verified via getProjection not receiving stale offset)', () => {
      const params = makeDefaultParams()
      const { result } = renderHook(() => useBlockDnD(params))

      // Start drag and move
      act(() => {
        result.current.handleDragStart(makeDragStartEvent('A') as never)
      })
      act(() => {
        result.current.handleDragMove(makeDragMoveEvent(100) as never)
      })

      // Cancel
      act(() => {
        result.current.handleDragCancel()
      })

      // After cancel, activeId is null, so projected should be null
      // and getProjection should NOT be called with the stale offset
      expect(result.current.projected).toBeNull()
      expect(result.current.activeId).toBeNull()
    })

    // Esc-cancel restores the block that was being edited before the drag.
    it('restores the pre-drag focused block on cancel', () => {
      const params = makeDefaultParams({ rovingEditor: { activeBlockId: 'A' } })
      const { result } = renderHook(() => useBlockDnD(params))

      act(() => {
        result.current.handleDragStart(makeDragStartEvent('B') as never)
      })
      // Drag start cleared focus.
      expect(params.setFocused).toHaveBeenCalledWith(null)

      act(() => {
        result.current.handleDragCancel()
      })
      // Cancel restored the originally-focused block.
      expect(params.setFocused).toHaveBeenLastCalledWith('A')
    })

    it('does not restore focus on cancel when no block was focused pre-drag', () => {
      const params = makeDefaultParams({ rovingEditor: { activeBlockId: null } })
      const { result } = renderHook(() => useBlockDnD(params))

      act(() => {
        result.current.handleDragStart(makeDragStartEvent('B') as never)
      })
      act(() => {
        result.current.handleDragCancel()
      })
      expect(params.setFocused).not.toHaveBeenCalled()
    })

    // HANDLE-initiated drag regression. Pressing the gutter grip blurs
    // the contenteditable, and `useEditorBlur` tears the editor down (unmount +
    // setFocused(null)) BEFORE the 8px threshold fires `handleDragStart`. So by
    // the time `handleDragStart` runs, `rovingEditor.activeBlockId` is ALREADY
    // null and #923 captured nothing — Esc/cancel had no focus to restore. The
    // drag handle now snapshots the focus in its `pointerdown` (before that
    // blur) via `capturePreDragFocus`; `handleDragStart` consumes it as the
    // fallback so cancel still restores the pre-drag focus.
    it('restores pre-drag focus on cancel for a handle-initiated drag (editor already torn down)', () => {
      // activeBlockId is null at drag-start time — the handle-press blur already
      // ran `unmount()` + `setFocused(null)`, exactly as in production.
      const params = makeDefaultParams({ rovingEditor: { activeBlockId: null } })
      const { result } = renderHook(() => useBlockDnD(params))

      // The drag handle's `onPointerDown` (which runs BEFORE the blur teardown)
      // snapshotted the focused block 'A'.
      capturePreDragFocus('A')

      act(() => {
        result.current.handleDragStart(makeDragStartEvent('B') as never)
      })
      // No live focus to flush/clear — the editor was already torn down, so we
      // must NOT re-clear focus here.
      expect(params.setFocused).not.toHaveBeenCalled()

      act(() => {
        result.current.handleDragCancel()
      })
      // Cancel restored the block that was focused before the handle press,
      // recovered from the pre-drag capture rather than the (null) live focus.
      expect(params.setFocused).toHaveBeenCalledTimes(1)
      expect(params.setFocused).toHaveBeenLastCalledWith('A')
    })

    // The captured focus is single-shot: a handle press that never became
    // a drag must not leak its snapshot into a LATER keyboard-initiated drag
    // (which never presses the handle and keeps its live focus).
    it('does not leak a stale handle capture into a later keyboard drag', () => {
      const params = makeDefaultParams({ rovingEditor: { activeBlockId: null } })
      const { result } = renderHook(() => useBlockDnD(params))

      // First drag consumes the captured 'A'.
      capturePreDragFocus('A')
      act(() => {
        result.current.handleDragStart(makeDragStartEvent('B') as never)
      })
      act(() => {
        result.current.handleDragCancel()
      })
      expect(params.setFocused).toHaveBeenLastCalledWith('A')

      // Second drag: no new capture (keyboard drag) and no live focus → nothing
      // to restore. The stale 'A' must NOT resurface.
      ;(params.setFocused as ReturnType<typeof vi.fn>).mockClear()
      act(() => {
        result.current.handleDragStart(makeDragStartEvent('C') as never)
      })
      act(() => {
        result.current.handleDragCancel()
      })
      expect(params.setFocused).not.toHaveBeenCalled()
    })
  })

  // ── Finding 37: zero-movement touch drop must restore pre-drag focus ──
  //
  // On touch the drag activates on the 250ms delay ALONE (no movement), so a
  // slow chevron tap while editing starts a "drag" that flushes + blurs the
  // editor. Releasing without moving drops the row over itself: nothing moves,
  // but the pre-fix code cleared `preDragFocusedIdRef` on the `over` path
  // without restoring it — unlike the `!over` release and Esc-cancel paths.
  describe('over-self zero-movement drop (finding 37)', () => {
    it('restores the pre-drag focused block when the drop lands over the active row with no projection', () => {
      const params = makeDefaultParams({ rovingEditor: { activeBlockId: 'A' } })
      const { result } = renderHook(() => useBlockDnD(params))

      act(() => {
        result.current.handleDragStart(makeDragStartEvent('B') as never)
      })
      // Drag start flushed + cleared focus (the finding's flush/blur).
      expect(params.handleFlush).toHaveBeenCalledOnce()
      expect(params.setFocused).toHaveBeenCalledWith(null)

      // Stationary release: dnd-kit reports the active row as `over`.
      act(() => {
        result.current.handleDragEnd(makeDragEndEvent('B', 'B') as never)
      })

      // No move was issued …
      expect(params.reorder).not.toHaveBeenCalled()
      expect(params.moveToParent).not.toHaveBeenCalled()
      // … so the pre-drag focus must be restored, like the cancel paths.
      expect(params.setFocused).toHaveBeenLastCalledWith('A')
    })

    it('restores the pre-drag focus when the projection reports no parent change', () => {
      mockedGetProjection.mockReturnValue({
        depth: 0,
        maxDepth: 3,
        minDepth: 0,
        parentId: null,
      } as unknown as Projection)
      const params = makeDefaultParams({ rovingEditor: { activeBlockId: 'A' } })
      const { result } = renderHook(() => useBlockDnD(params))

      act(() => {
        result.current.handleDragStart(makeDragStartEvent('B') as never)
      })
      act(() => {
        result.current.handleDragEnd(makeDragEndEvent('B', 'B') as never)
      })

      expect(params.reorder).not.toHaveBeenCalled()
      expect(params.moveToParent).not.toHaveBeenCalled()
      expect(params.setFocused).toHaveBeenLastCalledWith('A')
    })

    it('does NOT restore the pre-drag focus when the over-self drop changes depth (a real move)', async () => {
      // Horizontal-only drag over the own row: projection reparents the block.
      mockedGetProjection.mockReturnValue({
        depth: 1,
        maxDepth: 3,
        minDepth: 0,
        parentId: 'A',
      } as unknown as Projection)
      const params = makeDefaultParams({ rovingEditor: { activeBlockId: 'A' } })
      const { result } = renderHook(() => useBlockDnD(params))

      act(() => {
        result.current.handleDragStart(makeDragStartEvent('B') as never)
      })
      await act(async () => {
        result.current.handleDragEnd(makeDragEndEvent('B', 'B') as never)
      })

      expect(params.moveToParent).toHaveBeenCalledWith('B', 'A', 0)
      // Success path focuses the DRAGGED block, not the pre-drag editor.
      expect(params.setFocused).toHaveBeenLastCalledWith('B')
    })

    // A still touch hold-and-release opens the block menu on `touchend`
    // (SortableBlock); refocusing the editor under it would pull focus out of
    // the menu and pop the keyboard.
    it('does NOT restore the pre-drag focus for a still touch hold-and-release', () => {
      const params = makeDefaultParams({ rovingEditor: { activeBlockId: 'A' } })
      const { result } = renderHook(() => useBlockDnD(params))

      act(() => {
        result.current.handleDragStart(makeDragStartEvent('B') as never)
      })
      expect(params.setFocused).toHaveBeenLastCalledWith(null)
      act(() => {
        result.current.handleDragEnd(makeDragEndEvent('B', 'B', { y: 3 }) as never)
      })

      expect(params.reorder).not.toHaveBeenCalled()
      expect(params.setFocused).toHaveBeenCalledOnce()
      expect(params.setFocused).toHaveBeenLastCalledWith(null)
    })

    // "Still" is measured per axis, as the sensor's tolerance is: a (4, 4)
    // release is within it even though its radius is not.
    it('treats a diagonal (4, 4) touch release as still (per-axis, like the sensor)', () => {
      const params = makeDefaultParams({ rovingEditor: { activeBlockId: 'A' } })
      const { result } = renderHook(() => useBlockDnD(params))

      act(() => {
        result.current.handleDragStart(makeDragStartEvent('B') as never)
      })
      act(() => {
        result.current.handleDragEnd(makeDragEndEvent('B', 'B', { x: 4, y: 4 }) as never)
      })

      expect(params.setFocused).toHaveBeenCalledOnce()
      expect(params.setFocused).toHaveBeenLastCalledWith(null)
    })

    it('restores the pre-drag focus when a touch drag moved past the tolerance before releasing over itself', () => {
      const params = makeDefaultParams({ rovingEditor: { activeBlockId: 'A' } })
      const { result } = renderHook(() => useBlockDnD(params))

      act(() => {
        result.current.handleDragStart(makeDragStartEvent('B') as never)
      })
      act(() => {
        result.current.handleDragEnd(makeDragEndEvent('B', 'B', { y: 8 }) as never)
      })

      expect(params.reorder).not.toHaveBeenCalled()
      expect(params.setFocused).toHaveBeenLastCalledWith('A')
    })

    it('does not set any focus on an over-self drop when nothing was focused pre-drag', () => {
      const params = makeDefaultParams({ rovingEditor: { activeBlockId: null } })
      const { result } = renderHook(() => useBlockDnD(params))

      act(() => {
        result.current.handleDragStart(makeDragStartEvent('B') as never)
      })
      act(() => {
        result.current.handleDragEnd(makeDragEndEvent('B', 'B') as never)
      })

      expect(params.setFocused).not.toHaveBeenCalled()
    })
  })

  // ── 10. activeDescendants memo ───────────────────────────────────────

  describe('activeDescendants / visibleItems memo', () => {
    it('calls getDragDescendants when activeId is set', () => {
      const blocks = [
        makeBlock({ id: 'A', depth: 0, parent_id: null, position: 0, content: 'Block A' }),
        makeBlock({ id: 'A1', depth: 1, parent_id: 'A', position: 0, content: 'Block A1' }),
        makeBlock({ id: 'B', depth: 0, parent_id: null, position: 1, content: 'Block B' }),
      ]
      const params = makeDefaultParams({ blocks, collapsedVisible: blocks })

      mockedGetDragDescendants.mockReturnValue(new Set(['A1']))

      const { result } = renderHook(() => useBlockDnD(params))

      act(() => {
        result.current.handleDragStart(makeDragStartEvent('A') as never)
      })

      expect(mockedGetDragDescendants).toHaveBeenCalledWith(blocks, 'A')
    })

    it('excludes descendants from visibleItems during drag', () => {
      const blocks = [
        makeBlock({ id: 'A', depth: 0, parent_id: null, position: 0, content: 'Block A' }),
        makeBlock({ id: 'A1', depth: 1, parent_id: 'A', position: 0, content: 'Block A1' }),
        makeBlock({ id: 'A2', depth: 1, parent_id: 'A', position: 1, content: 'Block A2' }),
        makeBlock({ id: 'B', depth: 0, parent_id: null, position: 1, content: 'Block B' }),
      ]
      const params = makeDefaultParams({ blocks, collapsedVisible: blocks })

      // When A is dragged, A1 and A2 are descendants
      mockedGetDragDescendants.mockReturnValue(new Set(['A1', 'A2']))

      const { result } = renderHook(() => useBlockDnD(params))

      act(() => {
        result.current.handleDragStart(makeDragStartEvent('A') as never)
      })

      const visibleIds = result.current.visibleItems.map((b) => b.id)
      expect(visibleIds).toEqual(['A', 'B'])
      expect(visibleIds).not.toContain('A1')
      expect(visibleIds).not.toContain('A2')
    })

    it('returns full collapsedVisible when no drag is active', () => {
      const blocks = [
        makeBlock({ id: 'A', depth: 0, parent_id: null, position: 0, content: 'Block A' }),
        makeBlock({ id: 'A1', depth: 1, parent_id: 'A', position: 0, content: 'Block A1' }),
        makeBlock({ id: 'B', depth: 0, parent_id: null, position: 1, content: 'Block B' }),
      ]
      const params = makeDefaultParams({ blocks, collapsedVisible: blocks })
      const { result } = renderHook(() => useBlockDnD(params))

      expect(result.current.visibleItems).toEqual(blocks)
    })
  })

  // ── 11. projected memo ───────────────────────────────────────────────

  describe('projected memo', () => {
    it('returns null when activeId is null', () => {
      const params = makeDefaultParams()
      const { result } = renderHook(() => useBlockDnD(params))

      expect(result.current.projected).toBeNull()
      expect(mockedGetProjection).not.toHaveBeenCalled()
    })

    it('returns null when overId is null', () => {
      const params = makeDefaultParams()
      const { result } = renderHook(() => useBlockDnD(params))

      // Start drag then set overId to null via handleDragOver
      act(() => {
        result.current.handleDragStart(makeDragStartEvent('A') as never)
      })

      mockedGetProjection.mockClear()

      act(() => {
        result.current.handleDragOver(makeDragOverEvent(null) as never)
      })

      expect(result.current.projected).toBeNull()
    })

    it('calls getProjection with correct args when both activeId and overId are set', () => {
      const blocks = [
        makeBlock({ id: 'A', depth: 0, parent_id: null, position: 0, content: 'Block A' }),
        makeBlock({ id: 'B', depth: 0, parent_id: null, position: 1, content: 'Block B' }),
        makeBlock({ id: 'C', depth: 0, parent_id: null, position: 2, content: 'Block C' }),
      ]
      const params = makeDefaultParams({
        blocks,
        collapsedVisible: blocks,
        rootParentId: 'ROOT',
      })

      const projection: Projection = { depth: 1, parentId: 'A', maxDepth: 1, minDepth: 0 }
      mockedGetProjection.mockReturnValue(projection)

      const { result } = renderHook(() => useBlockDnD(params))

      act(() => {
        result.current.handleDragStart(makeDragStartEvent('B') as never)
      })

      // getProjection should have been called with visibleItems, activeId, overId, offsetLeft=0, INDENT_WIDTH=24, rootParentId='ROOT', subtreeHeight
      expect(mockedGetProjection).toHaveBeenCalledWith(
        expect.any(Array), // visibleItems
        'B', // activeId
        'B', // overId (set to active id on drag start)
        0, // offsetLeft (reset on drag start)
        24, // INDENT_WIDTH
        'ROOT', // rootParentId
        expect.any(Number), // #928 subtreeHeight
      )

      expect(result.current.projected).toEqual(projection)
    })

    it('updates projected when offsetLeft changes via handleDragMove', () => {
      const blocks = [
        makeBlock({ id: 'A', depth: 0, parent_id: null, position: 0, content: 'Block A' }),
        makeBlock({ id: 'B', depth: 0, parent_id: null, position: 1, content: 'Block B' }),
      ]
      const params = makeDefaultParams({ blocks, collapsedVisible: blocks })

      const projection1: Projection = { depth: 0, parentId: null, maxDepth: 1, minDepth: 0 }
      const projection2: Projection = { depth: 1, parentId: 'A', maxDepth: 1, minDepth: 0 }

      mockedGetProjection.mockReturnValue(projection1)

      const { result } = renderHook(() => useBlockDnD(params))

      act(() => {
        result.current.handleDragStart(makeDragStartEvent('B') as never)
      })

      expect(result.current.projected).toEqual(projection1)

      // Now move to indent
      mockedGetProjection.mockReturnValue(projection2)

      act(() => {
        result.current.handleDragMove(makeDragMoveEvent(48) as never)
      })

      expect(result.current.projected).toEqual(projection2)
    })
  })

  // ── 11b. dropAfter ────────────────────────────────────────────
  describe('dropAfter (#923 finding 3)', () => {
    const blocks = [
      makeBlock({ id: 'A', depth: 0, parent_id: null, position: 0, content: 'Block A' }),
      makeBlock({ id: 'B', depth: 0, parent_id: null, position: 1, content: 'Block B' }),
      makeBlock({ id: 'C', depth: 0, parent_id: null, position: 2, content: 'Block C' }),
    ]

    it('is false before any drag', () => {
      const params = makeDefaultParams({ blocks, collapsedVisible: blocks })
      const { result } = renderHook(() => useBlockDnD(params))
      expect(result.current.dropAfter).toBe(false)
    })

    it('is true when dragging DOWN (active above over-row)', () => {
      const params = makeDefaultParams({ blocks, collapsedVisible: blocks })
      const { result } = renderHook(() => useBlockDnD(params))

      act(() => {
        result.current.handleDragStart(makeDragStartEvent('A') as never)
      })
      // A (index 0) dragged over C (index 2) → downward → after.
      act(() => {
        result.current.handleDragOver(makeDragOverEvent('C') as never)
      })

      expect(result.current.dropAfter).toBe(true)
    })

    it('is false when dragging UP (active below over-row)', () => {
      const params = makeDefaultParams({ blocks, collapsedVisible: blocks })
      const { result } = renderHook(() => useBlockDnD(params))

      act(() => {
        result.current.handleDragStart(makeDragStartEvent('C') as never)
      })
      // C (index 2) dragged over A (index 0) → upward → before.
      act(() => {
        result.current.handleDragOver(makeDragOverEvent('A') as never)
      })

      expect(result.current.dropAfter).toBe(false)
    })

    it('is false when over the active row itself', () => {
      const params = makeDefaultParams({ blocks, collapsedVisible: blocks })
      const { result } = renderHook(() => useBlockDnD(params))

      act(() => {
        result.current.handleDragStart(makeDragStartEvent('B') as never)
      })
      // drag-start sets overId = activeId = 'B'.
      expect(result.current.dropAfter).toBe(false)
    })

    it('is false when over the sentinel (not in visibleItems)', () => {
      const params = makeDefaultParams({ blocks, collapsedVisible: blocks })
      const { result } = renderHook(() => useBlockDnD(params))

      act(() => {
        result.current.handleDragStart(makeDragStartEvent('A') as never)
      })
      act(() => {
        result.current.handleDragOver(makeDragOverEvent('__drop-after-last__') as never)
      })

      expect(result.current.dropAfter).toBe(false)
    })
  })

  // ── 11c. computed --indent-width ────────────────────
  describe('computed --indent-width (#929 finding 8)', () => {
    it('falls back to INDENT_WIDTH (24) when the CSS var is unset', () => {
      const blocks = [
        makeBlock({ id: 'A', depth: 0, parent_id: null, position: 0, content: 'Block A' }),
        makeBlock({ id: 'B', depth: 0, parent_id: null, position: 1, content: 'Block B' }),
      ]
      const params = makeDefaultParams({ blocks, collapsedVisible: blocks })
      const projection: Projection = { depth: 0, parentId: null, maxDepth: 1, minDepth: 0 }
      mockedGetProjection.mockReturnValue(projection)

      const { result } = renderHook(() => useBlockDnD(params))

      act(() => {
        result.current.handleDragStart(makeDragStartEvent('A') as never)
      })

      // jsdom/happy-dom report an empty `--indent-width`, so the resolver
      // falls back to INDENT_WIDTH (24) — passed as the 5th getProjection arg.
      const calls = mockedGetProjection.mock.calls
      const lastCall = calls.at(-1)
      expect(lastCall?.[4]).toBe(24)
    })

    it('reads the computed --indent-width when set on :root', () => {
      const blocks = [
        makeBlock({ id: 'A', depth: 0, parent_id: null, position: 0, content: 'Block A' }),
        makeBlock({ id: 'B', depth: 0, parent_id: null, position: 1, content: 'Block B' }),
      ]
      const params = makeDefaultParams({ blocks, collapsedVisible: blocks })
      const projection: Projection = { depth: 0, parentId: null, maxDepth: 1, minDepth: 0 }
      mockedGetProjection.mockReturnValue(projection)

      // A phone's window sets --indent-width to 20px.
      document.documentElement.style.setProperty('--indent-width', '20px')
      try {
        const { result } = renderHook(() => useBlockDnD(params))

        act(() => {
          result.current.handleDragStart(makeDragStartEvent('A') as never)
        })

        const calls = mockedGetProjection.mock.calls
        const lastCall = calls.at(-1)
        expect(lastCall?.[4]).toBe(20)
      } finally {
        document.documentElement.style.removeProperty('--indent-width')
      }
    })
  })

  // ── 12. sensors ──────────────────────────────────────────────────────

  describe('sensors', () => {
    it('configures PointerSensor with distance constraint on desktop', () => {
      mockedUseIsTouch.mockReturnValue(false)
      const params = makeDefaultParams()
      const { result } = renderHook(() => useBlockDnD(params))

      // useSensors mock returns the arguments passed, so sensors is an array of sensor configs
      const sensors = result.current.sensors as unknown as Array<{ sensor: string; opts?: unknown }>

      expect(sensors).toHaveLength(2)

      // First sensor: PointerSensor
      expect(Object.getPrototypeOf(sensors[0]?.sensor)).toBe(PointerSensor)
      expect(sensors[0]?.opts).toEqual({
        activationConstraint: { distance: 8 },
      })

      // Second sensor: KeyboardSensor
      expect(sensors[1]?.sensor).toBe('KeyboardSensor')
      expect(sensors[1]?.opts).toHaveProperty('coordinateGetter')
    })

    // The whole row is the touch activator, which the PointerSensor cannot
    // carry: it only survives the browser's scroll takeover under
    // `touch-action: none`. The TouchSensor shares the long-press hook's hold
    // and drift, so the hold, the menu and the drag are one gesture.
    it('configures TouchSensor with the 400 ms hold / 5 px tolerance on touch (coarse pointer)', () => {
      mockedUseIsTouch.mockReturnValue(true)
      const params = makeDefaultParams()
      const { result } = renderHook(() => useBlockDnD(params))

      const sensors = result.current.sensors as unknown as Array<{ sensor: string; opts?: unknown }>

      expect(sensors).toHaveLength(2)

      expect(Object.getPrototypeOf(sensors[0]?.sensor)).toBe(TouchSensor)
      expect(sensors[0]?.opts).toEqual({
        activationConstraint: { delay: 400, tolerance: 5 },
      })

      // Second sensor: KeyboardSensor (unchanged)
      expect(sensors[1]?.sensor).toBe('KeyboardSensor')
      expect(sensors[1]?.opts).toHaveProperty('coordinateGetter')
    })

    // ── #926 f4: a touch drag projects DEPTH (indent/dedent) for free ──
    // The drag is a full @dnd-kit drag on touch (the TouchSensor feeds the
    // same handlers). `handleDragMove`'s horizontal `delta.x`
    // feeds `getProjection`'s offsetLeft on EVERY pointer type, so a coarse
    // pointer changing nesting is the same code path as a mouse — assert it
    // here so a future touch-only branch can't regress depth projection.
    it('touch drag projects depth from horizontal offset (indent/dedent — #926 f4)', () => {
      mockedUseIsTouch.mockReturnValue(true) // coarse pointer / touch sensor
      const blocks = [
        makeBlock({ id: 'A', depth: 0, parent_id: null, position: 0, content: 'Block A' }),
        makeBlock({ id: 'B', depth: 0, parent_id: null, position: 1, content: 'Block B' }),
      ]
      const params = makeDefaultParams({ blocks, collapsedVisible: blocks })

      const flat: Projection = { depth: 0, parentId: null, maxDepth: 1, minDepth: 0 }
      const nested: Projection = { depth: 1, parentId: 'A', maxDepth: 1, minDepth: 0 }
      mockedGetProjection.mockReturnValue(flat)

      const { result } = renderHook(() => useBlockDnD(params))

      act(() => {
        result.current.handleDragStart(makeDragStartEvent('B') as never)
      })
      expect(result.current.projected).toEqual(flat)

      // A rightward touch-drag offset → indent projection (nest under A).
      mockedGetProjection.mockReturnValue(nested)
      act(() => {
        result.current.handleDragMove(makeDragMoveEvent(48) as never)
      })
      expect(result.current.projected).toEqual(nested)
      // getProjection received the positive horizontal offset as its 4th
      // positional arg (offsetLeft) — depth is a function of offsetLeft,
      // identical to the fine-pointer path.
      const lastCall = mockedGetProjection.mock.calls.at(-1)
      expect(lastCall?.[1]).toBe('B') // activeId
      expect(lastCall?.[3]).toBe(48) // offsetLeft from the touch drag delta.x
    })
  })

  // ── Edge cases ───────────────────────────────────────────────────────

  describe('edge cases', () => {
    it('handles dragEnd when activeBlock not found in blocks', () => {
      const blocks = [
        makeBlock({ id: 'A', depth: 0, parent_id: null, position: 0, content: 'Block A' }),
      ]
      const params = makeDefaultParams({ blocks, collapsedVisible: blocks })

      // Projection will still be present
      const projection: Projection = { depth: 1, parentId: 'A', maxDepth: 1, minDepth: 0 }
      mockedGetProjection.mockReturnValue(projection)

      const { result } = renderHook(() => useBlockDnD(params))

      act(() => {
        result.current.handleDragStart(makeDragStartEvent('MISSING') as never)
      })

      // End drag — activeBlock won't be found, so projected && activeBlock is false
      act(() => {
        result.current.handleDragEnd(makeDragEndEvent('MISSING', 'A') as never)
      })

      // Should not call moveToParent because activeBlock is undefined
      expect(params.moveToParent).not.toHaveBeenCalled()
      // Falls through to reorder, but MISSING is not in blocks, so overIndex check matters
      // The reorder path checks active.id !== over.id (MISSING !== A) => true
      // Then overIndex of 'A' in blocks = 0 >= 0 => reorder called
      expect(params.reorder).toHaveBeenCalledWith('MISSING', 0)
    })

    it('handles rootParentId being non-null for parent change comparison', () => {
      const blocks = [
        makeBlock({ id: 'A', depth: 0, parent_id: 'ROOT', position: 0, content: 'Block A' }),
        makeBlock({ id: 'B', depth: 0, parent_id: 'ROOT', position: 1, content: 'Block B' }),
      ]
      const params = makeDefaultParams({
        blocks,
        collapsedVisible: blocks,
        rootParentId: 'ROOT',
      })

      // Projection says same depth but different parent (moving out of ROOT)
      const projection: Projection = { depth: 0, parentId: 'OTHER', maxDepth: 1, minDepth: 0 }
      mockedGetProjection.mockReturnValue(projection)
      mockedComputeDropIndex.mockReturnValue(0)

      const { result } = renderHook(() => useBlockDnD(params))

      act(() => {
        result.current.handleDragStart(makeDragStartEvent('A') as never)
      })

      act(() => {
        result.current.handleDragEnd(makeDragEndEvent('A', 'B') as never)
      })

      // currentParentId = block.parent_id ('ROOT') ?? rootParentId ('ROOT') = 'ROOT'
      // projected.parentId = 'OTHER' !== 'ROOT' => parentChanged = true
      expect(params.moveToParent).toHaveBeenCalledWith('A', 'OTHER', 0)
    })

    it('uses rootParentId fallback when block.parent_id is null', () => {
      const blocks = [
        makeBlock({ id: 'A', depth: 0, parent_id: null, position: 0, content: 'Block A' }),
        makeBlock({ id: 'B', depth: 0, parent_id: null, position: 1, content: 'Block B' }),
      ]
      const params = makeDefaultParams({
        blocks,
        collapsedVisible: blocks,
        rootParentId: 'ROOT',
      })

      // projected.parentId = 'ROOT' (same as currentParentId which is null ?? 'ROOT' = 'ROOT')
      // depth same, parent same => it routes to reorder (not moveToParent).
      const projection: Projection = { depth: 0, parentId: 'ROOT', maxDepth: 1, minDepth: 0 }
      mockedGetProjection.mockReturnValue(projection)
      mockedComputeDropIndex.mockReturnValue(1)

      const { result } = renderHook(() => useBlockDnD(params))

      act(() => {
        result.current.handleDragStart(makeDragStartEvent('A') as never)
      })

      act(() => {
        result.current.handleDragEnd(makeDragEndEvent('A', 'B') as never)
      })

      // currentParentId = null ?? 'ROOT' = 'ROOT'; projected.parentId = 'ROOT'
      // → parentChanged = false → optimistic reorder by slot.
      expect(params.reorder).toHaveBeenCalledWith('A', 1)
      expect(params.moveToParent).not.toHaveBeenCalled()
    })

    it('handles multiple sequential drag operations', () => {
      const blocks = [
        makeBlock({ id: 'A', depth: 0, parent_id: null, position: 0, content: 'Block A' }),
        makeBlock({ id: 'B', depth: 0, parent_id: null, position: 1, content: 'Block B' }),
        makeBlock({ id: 'C', depth: 0, parent_id: null, position: 2, content: 'Block C' }),
      ]
      const params = makeDefaultParams({ blocks, collapsedVisible: blocks })
      mockedGetProjection.mockReturnValue(null as unknown as Projection)

      const { result } = renderHook(() => useBlockDnD(params))

      // First drag-and-cancel
      act(() => {
        result.current.handleDragStart(makeDragStartEvent('A') as never)
      })
      act(() => {
        result.current.handleDragCancel()
      })

      expect(result.current.activeId).toBeNull()

      // Second drag
      act(() => {
        result.current.handleDragStart(makeDragStartEvent('C') as never)
      })

      expect(result.current.activeId).toBe('C')
      expect(result.current.overId).toBe('C')
    })
  })

  // ── 13. Sentinel drop handling ──────────────────────────────

  describe('handleDragEnd (sentinel)', () => {
    it('calls reorder when dropping on sentinel at the same parent (R5 #404)', () => {
      const blocks = [
        makeBlock({ id: 'A', depth: 0, parent_id: null, position: 0, content: 'Block A' }),
        makeBlock({ id: 'B', depth: 0, parent_id: null, position: 1, content: 'Block B' }),
        makeBlock({ id: 'C', depth: 0, parent_id: null, position: 2, content: 'Block C' }),
      ]
      const params = makeDefaultParams({ blocks, collapsedVisible: blocks })

      // Sentinel drop at root level — A is already a root block, so the parent
      // does not change → the SENTINEL branch of the same-parent reorder path
      // fires (reorder, not moveToParent).
      const projection: Projection = { depth: 0, parentId: null, maxDepth: 1, minDepth: 0 }
      mockedGetProjection.mockReturnValue(projection)
      mockedComputeDropIndex.mockReturnValue(2)

      const { result } = renderHook(() => useBlockDnD(params))

      // Start drag on A
      act(() => {
        result.current.handleDragStart(makeDragStartEvent('A') as never)
      })

      // Set over to sentinel
      act(() => {
        result.current.handleDragOver(makeDragOverEvent('__drop-after-last__') as never)
      })

      // End drag over sentinel
      act(() => {
        result.current.handleDragEnd(makeDragEndEvent('A', '__drop-after-last__') as never)
      })

      expect(params.reorder).toHaveBeenCalledWith('A', 2)
      expect(params.moveToParent).not.toHaveBeenCalled()
    })

    it('passes the SENTINEL overId to computeDropIndex for sentinel', () => {
      const blocks = [
        makeBlock({ id: 'A', depth: 0, parent_id: null, position: 0, content: 'Block A' }),
        makeBlock({ id: 'B', depth: 0, parent_id: null, position: 1, content: 'Block B' }),
      ]
      const params = makeDefaultParams({ blocks, collapsedVisible: blocks })

      const projection: Projection = { depth: 0, parentId: null, maxDepth: 1, minDepth: 0 }
      mockedGetProjection.mockReturnValue(projection)
      mockedComputeDropIndex.mockReturnValue(1)

      const { result } = renderHook(() => useBlockDnD(params))

      act(() => {
        result.current.handleDragStart(makeDragStartEvent('A') as never)
      })

      act(() => {
        result.current.handleDragEnd(makeDragEndEvent('A', '__drop-after-last__') as never)
      })

      // computeDropIndex is called with (visibleItems, parentId, overId, activeId).
      expect(mockedComputeDropIndex).toHaveBeenCalledWith(
        expect.any(Array),
        null,
        '__drop-after-last__', // overId (sentinel)
        'A',
      )
      // Same-parent sentinel drop → optimistic reorder by slot (R5 #404).
      expect(params.reorder).toHaveBeenCalledWith('A', 1)
    })
  })

  // ── 14. focus restore after drag ─────────────────────────────

  describe('handleDragEnd (focus restore)', () => {
    it('restores focus on the dragged block after a successful moveToParent', async () => {
      const blocks = [
        makeBlock({ id: 'A', depth: 0, parent_id: null, position: 0, content: 'Block A' }),
        makeBlock({ id: 'B', depth: 0, parent_id: null, position: 1, content: 'Block B' }),
        makeBlock({ id: 'C', depth: 0, parent_id: null, position: 2, content: 'Block C' }),
      ]
      const params = makeDefaultParams({ blocks, collapsedVisible: blocks })

      const projection: Projection = { depth: 1, parentId: 'A', maxDepth: 1, minDepth: 0 }
      mockedGetProjection.mockReturnValue(projection)
      mockedComputeDropIndex.mockReturnValue(0)

      const { result } = renderHook(() => useBlockDnD(params))

      await act(async () => {
        result.current.handleDragStart(makeDragStartEvent('B') as never)
      })

      await act(async () => {
        result.current.handleDragEnd(makeDragEndEvent('B', 'C') as never)
        // Flush the microtask queue so the .then(() => setFocused(blockId))
        // chained on moveToParent has a chance to fire.
        await Promise.resolve()
      })

      expect(params.moveToParent).toHaveBeenCalledWith('B', 'A', 0)
      expect(params.setFocused).toHaveBeenCalledWith('B')
    })

    it('restores focus on the dragged block after a successful same-level reorder', async () => {
      const blocks = [
        makeBlock({ id: 'A', depth: 0, parent_id: null, position: 0, content: 'Block A' }),
        makeBlock({ id: 'B', depth: 0, parent_id: null, position: 1, content: 'Block B' }),
        makeBlock({ id: 'C', depth: 0, parent_id: null, position: 2, content: 'Block C' }),
      ]
      const params = makeDefaultParams({ blocks, collapsedVisible: blocks })

      // No projection → falls through to same-level reorder branch.
      mockedGetProjection.mockReturnValue(null as unknown as Projection)
      mockedComputeDropIndex.mockReturnValue(2)

      const { result } = renderHook(() => useBlockDnD(params))

      await act(async () => {
        result.current.handleDragStart(makeDragStartEvent('A') as never)
      })

      await act(async () => {
        result.current.handleDragEnd(makeDragEndEvent('A', 'C') as never)
        await Promise.resolve()
      })

      expect(params.reorder).toHaveBeenCalledWith('A', 2)
      expect(params.setFocused).toHaveBeenCalledWith('A')
    })

    it.each([
      { written: 'nothing', activeBlockId: null, scrolls: true },
      { written: 'another block', activeBlockId: 'B', scrolls: true },
      { written: 'the dropped block', activeBlockId: 'A', scrolls: false },
    ])(
      'a finger’s drop, with $written being edited before, opens the block: not $scrolls',
      async ({ activeBlockId, scrolls }) => {
        // The scroll of an earlier test's drop, a frame after it, would find this row.
        await new Promise((resolve) => requestAnimationFrame(resolve))
        const row = document.createElement('div')
        row.setAttribute('data-block-id', 'A')
        const scrollIntoView = vi.fn()
        row.scrollIntoView = scrollIntoView
        document.body.append(row)
        onTestFinished(() => row.remove())
        const params = makeDefaultParams({ rovingEditor: { activeBlockId } })
        const { result } = renderHook(() => useBlockDnD(params))
        act(() => result.current.handleDragStart(makeDragStartEvent('A') as never))
        vi.mocked(params.setFocused).mockClear()
        await act(async () => {
          result.current.handleDragEnd(makeDragEndEvent('A', 'C', { y: 80 }) as never)
        })
        expect(params.reorder).toHaveBeenCalledOnce()
        expect(vi.mocked(params.setFocused).mock.calls).toEqual(scrolls ? [] : [['A']])
        await waitFor(() =>
          expect(scrollIntoView.mock.calls).toEqual(
            scrolls ? [[expect.objectContaining({ block: 'nearest' })]] : [],
          ),
        )
      },
    )

    // The store's moves catch their own failure and answer `false`.
    it.each([
      { move: 'moveToParent', parentId: 'A', selectedBlockIds: [] },
      { move: 'reorder', parentId: null, selectedBlockIds: [] },
      { move: 'moveBlocks', parentId: null, selectedBlockIds: ['B', 'C'] },
    ] as const)('sets no focus when $move answers false', async ({ move, parentId, ...rest }) => {
      const failed = vi.fn(async () => false)
      const params = makeDefaultParams({
        selectedBlockIds: [...rest.selectedBlockIds],
        [move]: failed,
      })
      mockedComputeSelectionRoots.mockReturnValue([...rest.selectedBlockIds])
      mockedGetProjection.mockReturnValue({ depth: 0, parentId, maxDepth: 1, minDepth: 0 })
      const { result } = renderHook(() => useBlockDnD(params))
      await act(async () => {
        result.current.handleDragStart(makeDragStartEvent('B') as never)
      })
      await act(async () => {
        result.current.handleDragEnd(makeDragEndEvent('B', 'A') as never)
      })

      expect(failed).toHaveBeenCalledOnce()
      expect(params.setFocused).not.toHaveBeenCalled()
    })

    it.each([
      { move: 'moveToParent', parentId: 'A', selectedBlockIds: [] },
      { move: 'reorder', parentId: null, selectedBlockIds: [] },
      { move: 'reorder', parentId: undefined, selectedBlockIds: [] },
      { move: 'moveBlocks', parentId: null, selectedBlockIds: ['B', 'C'] },
    ] as const)(
      'logs which move threw: $move to $parentId',
      async ({ move, parentId, ...rest }) => {
        const err = new Error('move threw')
        const params = makeDefaultParams({
          selectedBlockIds: [...rest.selectedBlockIds],
          [move]: vi.fn(async () => {
            throw err
          }),
        })
        mockedComputeSelectionRoots.mockReturnValue([...rest.selectedBlockIds])
        // `undefined`: no projection at all, the fallback reorder.
        mockedGetProjection.mockReturnValue(
          parentId === undefined
            ? (null as unknown as Projection)
            : { depth: 0, parentId, maxDepth: 1, minDepth: 0 },
        )
        const { result } = renderHook(() => useBlockDnD(params))
        await act(async () => {
          result.current.handleDragStart(makeDragStartEvent('B') as never)
        })
        await act(async () => {
          result.current.handleDragEnd(makeDragEndEvent('B', 'A') as never)
        })

        expect(params.setFocused).not.toHaveBeenCalled()
        expect(mockedLoggerWarn).toHaveBeenCalledExactlyOnceWith(
          'useBlockDnD',
          `${move} failed after drag — focus cleared`,
          { blockId: 'B' },
          err,
        )
      },
    )

    it('does NOT restore focus when moveToParent rejects', async () => {
      const blocks = [
        makeBlock({ id: 'A', depth: 0, parent_id: null, position: 0, content: 'Block A' }),
        makeBlock({ id: 'B', depth: 0, parent_id: null, position: 1, content: 'Block B' }),
        makeBlock({ id: 'C', depth: 0, parent_id: null, position: 2, content: 'Block C' }),
      ]
      const moveToParent = vi.fn(async () => {
        throw new Error('move failed')
      })
      const params = makeDefaultParams({ blocks, collapsedVisible: blocks, moveToParent })

      const projection: Projection = { depth: 1, parentId: 'A', maxDepth: 1, minDepth: 0 }
      mockedGetProjection.mockReturnValue(projection)
      mockedComputeDropIndex.mockReturnValue(0)

      const { result } = renderHook(() => useBlockDnD(params))

      await act(async () => {
        result.current.handleDragStart(makeDragStartEvent('B') as never)
      })

      await act(async () => {
        result.current.handleDragEnd(makeDragEndEvent('B', 'C') as never)
        // Let the rejected promise propagate through .catch so setFocused
        // is NOT scheduled.
        await Promise.resolve()
        await Promise.resolve()
      })

      expect(params.moveToParent).toHaveBeenCalled()
      // drag-start had rovingEditor.activeBlockId === null, so setFocused
      // was never called with null during drag-start.  Post-drop, .catch
      // fires instead of .then, so setFocused should not have been called
      // with the block id.
      expect(params.setFocused).not.toHaveBeenCalledWith('B')
    })

    it('does NOT restore focus when reorder rejects', async () => {
      const blocks = [
        makeBlock({ id: 'A', depth: 0, parent_id: null, position: 0, content: 'Block A' }),
        makeBlock({ id: 'B', depth: 0, parent_id: null, position: 1, content: 'Block B' }),
        makeBlock({ id: 'C', depth: 0, parent_id: null, position: 2, content: 'Block C' }),
      ]
      const reorder = vi.fn(async () => {
        throw new Error('reorder failed')
      })
      const params = makeDefaultParams({ blocks, collapsedVisible: blocks, reorder })

      mockedGetProjection.mockReturnValue(null as unknown as Projection)
      mockedComputeDropIndex.mockReturnValue(2)

      const { result } = renderHook(() => useBlockDnD(params))

      await act(async () => {
        result.current.handleDragStart(makeDragStartEvent('A') as never)
      })

      await act(async () => {
        result.current.handleDragEnd(makeDragEndEvent('A', 'C') as never)
        await Promise.resolve()
        await Promise.resolve()
      })

      expect(params.reorder).toHaveBeenCalledWith('A', 2)
      expect(params.setFocused).not.toHaveBeenCalledWith('A')
    })

    it('does NOT restore focus when the drop is cancelled (no over target)', async () => {
      const params = makeDefaultParams()
      const { result } = renderHook(() => useBlockDnD(params))

      await act(async () => {
        result.current.handleDragStart(makeDragStartEvent('B') as never)
      })

      await act(async () => {
        result.current.handleDragEnd(makeDragEndEvent('B', null) as never)
        await Promise.resolve()
      })

      expect(params.moveToParent).not.toHaveBeenCalled()
      expect(params.reorder).not.toHaveBeenCalled()
      expect(params.setFocused).not.toHaveBeenCalledWith('B')
    })

    it('does NOT restore focus when dropping on the same block with no depth/parent change', async () => {
      const blocks = [
        makeBlock({ id: 'A', depth: 0, parent_id: null, position: 0, content: 'Block A' }),
        makeBlock({ id: 'B', depth: 0, parent_id: null, position: 1, content: 'Block B' }),
      ]
      const params = makeDefaultParams({ blocks, collapsedVisible: blocks })

      // Projection matches current depth/parent exactly, and the drag ends on
      // itself — no move should happen and no focus restore either.
      const projection: Projection = { depth: 0, parentId: null, maxDepth: 1, minDepth: 0 }
      mockedGetProjection.mockReturnValue(projection)

      const { result } = renderHook(() => useBlockDnD(params))

      await act(async () => {
        result.current.handleDragStart(makeDragStartEvent('A') as never)
      })

      await act(async () => {
        result.current.handleDragEnd(makeDragEndEvent('A', 'A') as never)
        await Promise.resolve()
      })

      expect(params.moveToParent).not.toHaveBeenCalled()
      expect(params.reorder).not.toHaveBeenCalled()
      expect(params.setFocused).not.toHaveBeenCalledWith('A')
    })
  })

  // ── 15. Multi-select drag ─────────────────────────────────────
  describe('handleDragEnd (multi-select drag)', () => {
    const threeBlocks = [
      makeBlock({ id: 'A', depth: 0, parent_id: null, position: 0, content: 'Block A' }),
      makeBlock({ id: 'B', depth: 0, parent_id: null, position: 1, content: 'Block B' }),
      makeBlock({ id: 'C', depth: 0, parent_id: null, position: 2, content: 'Block C' }),
      makeBlock({ id: 'D', depth: 0, parent_id: null, position: 3, content: 'Block D' }),
    ]

    it('moves the whole selection via moveBlocks when the dragged block is one of >1 roots', () => {
      const params = makeDefaultParams({
        blocks: threeBlocks,
        collapsedVisible: threeBlocks,
        selectedBlockIds: ['A', 'B'],
      })

      // Roots = [A, B]; dragging A.
      mockedComputeSelectionRoots.mockReturnValue(['A', 'B'])
      const projection: Projection = { depth: 0, parentId: null, maxDepth: 1, minDepth: 0 }
      mockedGetProjection.mockReturnValue(projection)
      mockedComputeDropIndex.mockReturnValue(2)

      const { result } = renderHook(() => useBlockDnD(params))

      expect(result.current.isMultiDrag).toBe(false) // no active drag yet

      act(() => {
        result.current.handleDragStart(makeDragStartEvent('A') as never)
      })

      expect(result.current.isMultiDrag).toBe(true)
      expect(result.current.dragRoots).toEqual(['A', 'B'])

      act(() => {
        result.current.handleDragEnd(makeDragEndEvent('A', 'D') as never)
      })

      // The whole selection (roots) relocates; single-block paths untouched.
      expect(params.moveBlocks).toHaveBeenCalledWith(['A', 'B'], null, 2)
      expect(params.reorder).not.toHaveBeenCalled()
      expect(params.moveToParent).not.toHaveBeenCalled()
    })

    // When the drag IS a multi-select drag but `moveBlocks` is not wired,
    // the only correct outcome is a no-op + warning. Falling through to the
    // single-block path would silently relocate just the active block's subtree
    // while the rest of the visible selection stays put (looks like a bug).
    it('no-ops with a logger.warn when a multi-drag has no moveBlocks wired (does NOT move just the active block)', () => {
      const params = makeDefaultParams({
        blocks: threeBlocks,
        collapsedVisible: threeBlocks,
        selectedBlockIds: ['A', 'B'],
      })
      // `moveBlocks` omitted: a call site that never expected multi-select.
      // Delete rather than override to `undefined` — under
      // `exactOptionalPropertyTypes` the optional `moveBlocks?` prop cannot be
      // assigned `undefined`, so we drop it to genuinely simulate "not wired".
      delete (params as { moveBlocks?: unknown }).moveBlocks

      mockedComputeSelectionRoots.mockReturnValue(['A', 'B'])
      const projection: Projection = { depth: 0, parentId: null, maxDepth: 1, minDepth: 0 }
      mockedGetProjection.mockReturnValue(projection)
      mockedComputeDropIndex.mockReturnValue(2)

      const { result } = renderHook(() => useBlockDnD(params))

      act(() => {
        result.current.handleDragStart(makeDragStartEvent('A') as never)
      })

      expect(result.current.isMultiDrag).toBe(true)

      act(() => {
        result.current.handleDragEnd(makeDragEndEvent('A', 'D') as never)
      })

      // No single-block fallback: the active block is NOT relocated on its own.
      expect(params.reorder).not.toHaveBeenCalled()
      expect(params.moveToParent).not.toHaveBeenCalled()
      // The drop is dropped with a warning explaining moveBlocks is not wired.
      expect(mockedLoggerWarn).toHaveBeenCalledWith(
        'useBlockDnD',
        expect.stringContaining('moveBlocks'),
        { dragRoots: ['A', 'B'] },
      )
    })

    it('falls back to single-block drag when the dragged block is NOT in the selection', () => {
      const params = makeDefaultParams({
        blocks: threeBlocks,
        collapsedVisible: threeBlocks,
        selectedBlockIds: ['A', 'B'],
      })

      // Selection is A,B but the user drags C → single-block behaviour.
      mockedComputeSelectionRoots.mockReturnValue(['A', 'B'])
      const projection: Projection = { depth: 0, parentId: null, maxDepth: 1, minDepth: 0 }
      mockedGetProjection.mockReturnValue(projection)
      mockedComputeDropIndex.mockReturnValue(1)

      const { result } = renderHook(() => useBlockDnD(params))

      act(() => {
        result.current.handleDragStart(makeDragStartEvent('C') as never)
      })

      expect(result.current.isMultiDrag).toBe(false)

      act(() => {
        result.current.handleDragEnd(makeDragEndEvent('C', 'A') as never)
      })

      expect(params.moveBlocks).not.toHaveBeenCalled()
      // Same-parent reorder path for the single block.
      expect(params.reorder).toHaveBeenCalledWith('C', 1)
    })

    it('falls back to single-block drag when only one block is selected', () => {
      const params = makeDefaultParams({
        blocks: threeBlocks,
        collapsedVisible: threeBlocks,
        selectedBlockIds: ['A'],
      })

      const projection: Projection = { depth: 0, parentId: null, maxDepth: 1, minDepth: 0 }
      mockedGetProjection.mockReturnValue(projection)
      mockedComputeDropIndex.mockReturnValue(2)

      const { result } = renderHook(() => useBlockDnD(params))

      act(() => {
        result.current.handleDragStart(makeDragStartEvent('A') as never)
      })

      expect(result.current.isMultiDrag).toBe(false)

      act(() => {
        result.current.handleDragEnd(makeDragEndEvent('A', 'C') as never)
      })

      expect(params.moveBlocks).not.toHaveBeenCalled()
      expect(params.reorder).toHaveBeenCalledWith('A', 2)
    })

    it('falls back to single-block drag when the selection collapses to a single root', () => {
      // A selected with its selected child A1 → only one root (A).
      const nested = [
        makeBlock({ id: 'A', depth: 0, parent_id: null, position: 0 }),
        makeBlock({ id: 'A1', depth: 1, parent_id: 'A', position: 0 }),
      ]
      const params = makeDefaultParams({
        blocks: nested,
        collapsedVisible: nested,
        selectedBlockIds: ['A', 'A1'],
      })

      mockedComputeSelectionRoots.mockReturnValue(['A'])
      const projection: Projection = { depth: 0, parentId: null, maxDepth: 1, minDepth: 0 }
      mockedGetProjection.mockReturnValue(projection)
      mockedComputeDropIndex.mockReturnValue(0)

      const { result } = renderHook(() => useBlockDnD(params))

      act(() => {
        result.current.handleDragStart(makeDragStartEvent('A') as never)
      })

      expect(result.current.isMultiDrag).toBe(false)

      act(() => {
        result.current.handleDragEnd(makeDragEndEvent('A', 'A1') as never)
      })

      expect(params.moveBlocks).not.toHaveBeenCalled()
    })

    it('passes the projected parent to moveBlocks for a reparenting multi-drag', () => {
      const params = makeDefaultParams({
        blocks: threeBlocks,
        collapsedVisible: threeBlocks,
        selectedBlockIds: ['B', 'C'],
      })

      mockedComputeSelectionRoots.mockReturnValue(['B', 'C'])
      // Projection nests under A.
      const projection: Projection = { depth: 1, parentId: 'A', maxDepth: 1, minDepth: 0 }
      mockedGetProjection.mockReturnValue(projection)
      mockedComputeDropIndex.mockReturnValue(0)

      const { result } = renderHook(() => useBlockDnD(params))

      act(() => {
        result.current.handleDragStart(makeDragStartEvent('B') as never)
      })

      act(() => {
        result.current.handleDragEnd(makeDragEndEvent('B', 'A') as never)
      })

      expect(params.moveBlocks).toHaveBeenCalledWith(['B', 'C'], 'A', 0)
    })

    // During a multi-drag EVERY selected root moves, so the OTHER
    // roots' rows and their whole subtrees must not offer projection/drop
    // targets: `getProjection` could otherwise project a parent equal to
    // (own-parent violation) or inside (cycle) another moving subtree — an op
    // the backend rejects 100% of the time, failing the whole batch after a
    // visually valid drop indicator.
    describe('multi-drag drop-target exclusion (R12)', () => {
      // R1 (+child R1a) and R2 (+children R2a, R2b) both selected; X is a
      // plain unselected sibling.
      const forest = [
        makeBlock({ id: 'R1', depth: 0, parent_id: null, position: 0 }),
        makeBlock({ id: 'R1a', depth: 1, parent_id: 'R1', position: 0 }),
        makeBlock({ id: 'R2', depth: 0, parent_id: null, position: 1 }),
        makeBlock({ id: 'R2a', depth: 1, parent_id: 'R2', position: 0 }),
        makeBlock({ id: 'R2b', depth: 1, parent_id: 'R2', position: 1 }),
        makeBlock({ id: 'X', depth: 0, parent_id: null, position: 2 }),
      ]

      function mockRealDescendants() {
        mockedGetDragDescendants.mockImplementation((_items, id) => {
          if (id === 'R1') return new Set(['R1a'])
          if (id === 'R2') return new Set(['R2a', 'R2b'])
          return new Set()
        })
      }

      function multiDragParams() {
        return makeDefaultParams({
          blocks: forest,
          collapsedVisible: forest,
          selectedBlockIds: ['R1', 'R2'],
        })
      }

      it('excludes the OTHER selected roots and their descendants from visibleItems', () => {
        mockRealDescendants()
        mockedComputeSelectionRoots.mockReturnValue(['R1', 'R2'])
        const params = multiDragParams()
        const { result } = renderHook(() => useBlockDnD(params))

        act(() => {
          result.current.handleDragStart(makeDragStartEvent('R1') as never)
        })

        expect(result.current.isMultiDrag).toBe(true)
        // The active root stays (drag placeholder) and its descendants vanish
        // (existing single-drag behaviour); the other moving root R2 and its
        // whole subtree must vanish too, so no row inside a moving subtree is
        // droppable / projectable.
        expect(result.current.visibleItems.map((b) => b.id)).toEqual(['R1', 'X'])
      })

      it('feeds getProjection only candidates OUTSIDE every moving subtree', () => {
        mockRealDescendants()
        mockedComputeSelectionRoots.mockReturnValue(['R1', 'R2'])
        const params = multiDragParams()
        const { result } = renderHook(() => useBlockDnD(params))

        act(() => {
          result.current.handleDragStart(makeDragStartEvent('R1') as never)
        })
        act(() => {
          result.current.handleDragOver(makeDragOverEvent('X') as never)
        })

        const lastCall = mockedGetProjection.mock.calls.at(-1) as [
          readonly FlatBlock[],
          ...unknown[],
        ]
        const ids = lastCall[0].map((b) => b.id)
        expect(ids).toContain('R1')
        expect(ids).toContain('X')
        // No row of another moving subtree can become previousItem/parent.
        expect(ids).not.toContain('R2')
        expect(ids).not.toContain('R2a')
        expect(ids).not.toContain('R2b')
      })

      it('counts the drop slot over NON-moving siblings only (contiguous-run base position)', () => {
        // Contiguous-run (Refs #914 / Closes #2305): the whole selection lands as
        // ONE run among the non-moving siblings, so the drop slot is counted over
        // the non-moving blocks only — every moving root (and its subtree) is
        // excluded from the slot basis. Only the active root stays as the drag
        // placeholder (computeDropIndex excludes it via its `activeId` arg). The
        // former #774 basis re-added the other roots to match the old sequential
        // per-move slots; that coupling is gone.
        mockRealDescendants()
        mockedComputeSelectionRoots.mockReturnValue(['R1', 'R2'])
        const projection: Projection = { depth: 0, parentId: null, maxDepth: 1, minDepth: 0 }
        mockedGetProjection.mockReturnValue(projection)
        mockedComputeDropIndex.mockReturnValue(1)
        const params = multiDragParams()
        const { result } = renderHook(() => useBlockDnD(params))

        act(() => {
          result.current.handleDragStart(makeDragStartEvent('R1') as never)
        })
        act(() => {
          result.current.handleDragEnd(makeDragEndEvent('R1', 'X') as never)
        })

        expect(params.moveBlocks).toHaveBeenCalledWith(['R1', 'R2'], null, 1)
        const slotCall = mockedComputeDropIndex.mock.calls.at(-1) as [
          readonly FlatBlock[],
          ...unknown[],
        ]
        const slotIds = slotCall[0].map((b) => b.id)
        // The other moving root R2 and every moving subtree are excluded; only
        // the active root R1 and the non-moving sibling X remain countable.
        expect(slotIds).toEqual(['R1', 'X'])
      })
    })

    // A and C selected, B between them: `computeDropIndex` answers A's own slot, and a move there
    // would pull C up next to it.
    describe('dropped over itself', () => {
      function dragOverItself(parentId: string | null, touch?: { x?: number; y?: number }) {
        const params = makeDefaultParams({
          blocks: threeBlocks,
          collapsedVisible: threeBlocks,
          selectedBlockIds: ['A', 'C'],
          rovingEditor: { activeBlockId: 'B' },
        })
        mockedComputeSelectionRoots.mockReturnValue(['A', 'C'])
        mockedGetProjection.mockReturnValue({ depth: 0, parentId, maxDepth: 1, minDepth: 0 })
        const { result } = renderHook(() => useBlockDnD(params))
        act(() => {
          result.current.handleDragStart(makeDragStartEvent('A') as never)
        })
        vi.mocked(params.setFocused).mockClear()
        act(() => {
          result.current.handleDragEnd(makeDragEndEvent('A', 'A', touch) as never)
        })
        return params
      }

      it('moves nothing and gives the edited block its focus back', () => {
        const params = dragOverItself(null)
        expect(params.moveBlocks).not.toHaveBeenCalled()
        expect(params.setFocused).toHaveBeenCalledExactlyOnceWith('B')
      })

      it('sets no focus after a still touch hold, whose release opens the block menu', () => {
        const params = dragOverItself(null, {})
        expect(params.moveBlocks).not.toHaveBeenCalled()
        expect(params.setFocused).not.toHaveBeenCalled()
      })

      it('still moves the selection when the drag changed the depth', () => {
        const params = dragOverItself('B', { x: 48 })
        expect(params.moveBlocks).toHaveBeenCalledExactlyOnceWith(['A', 'C'], 'B', 0)
      })
    })

    it('restores focus on the dragged block after a successful multi-drag', async () => {
      const params = makeDefaultParams({
        blocks: threeBlocks,
        collapsedVisible: threeBlocks,
        selectedBlockIds: ['A', 'B'],
      })

      mockedComputeSelectionRoots.mockReturnValue(['A', 'B'])
      const projection: Projection = { depth: 0, parentId: null, maxDepth: 1, minDepth: 0 }
      mockedGetProjection.mockReturnValue(projection)
      mockedComputeDropIndex.mockReturnValue(2)

      const { result } = renderHook(() => useBlockDnD(params))

      await act(async () => {
        result.current.handleDragStart(makeDragStartEvent('A') as never)
      })

      await act(async () => {
        result.current.handleDragEnd(makeDragEndEvent('A', 'D') as never)
        await Promise.resolve()
      })

      expect(params.moveBlocks).toHaveBeenCalledWith(['A', 'B'], null, 2)
      expect(params.setFocused).toHaveBeenCalledWith('A')
    })
  })
})

describe('a drag to another day (#7616)', () => {
  const WED = '2099-01-07'
  const THU = '2099-01-08'
  const blocks = [
    makeBlock({ id: 'A', todo_state: 'TODO', due_date: WED, scheduled_date: THU }),
    makeBlock({ id: 'B', todo_state: 'TODO', due_date: null, scheduled_date: THU }),
    makeBlock({ id: 'LINE', todo_state: null }),
  ]
  const days = new Map<string, HTMLElement>()

  beforeEach(() => {
    takesTasks.current = true
    days.clear()
    for (const [i, date] of [WED, THU].entries()) {
      const el = document.createElement('div')
      el.dataset['dropDate'] = date
      el.dataset['day'] = date
      // Wednesday is 0 to 100 px down the page, Thursday under it.
      el.getBoundingClientRect = () => new DOMRect(0, i * 100, 100, 100)
      document.body.append(el)
      days.set(date, el)
    }
    putUnderPointer(null)
    return () => {
      takesTasks.current = false
      for (const el of days.values()) el.remove()
    }
  })

  const day = (date: string) => days.get(date) as HTMLElement
  const moveToDay = vi.fn()
  function lift(
    id: string,
    {
      type = 'pointerdown',
      selected,
      ...own
    }: { type?: string; selected?: string[]; blocks?: FlatBlock[] } = {},
  ) {
    const params = makeDefaultParams({
      blocks,
      collapsedVisible: blocks,
      scrollContainerRef: { current: document.body },
      ...(selected && { selectedBlockIds: selected }),
      ...own,
      moveToDay,
    })
    const { result } = renderHook(() => useBlockDnD(params))
    act(() =>
      result.current.handleDragStart({
        active: { id },
        activatorEvent: { type, target: day(WED) },
      } as never),
    )
    const collide = (y: number, x = 10) =>
      result.current.collisionDetection({
        pointerCoordinates: { x, y },
        active: { id },
        droppableRects: new Map(),
        collisionRect: new DOMRect(0, 0, 100, 20),
      } as never)
    return { result, params, collide }
  }
  type Lifted = ReturnType<typeof lift>
  function dropOver(el: Element | null, { result }: Lifted, id = 'A', over: string | null = null) {
    putUnderPointer(el)
    act(() => {
      document.dispatchEvent(
        new PointerEvent('pointermove', { isPrimary: true, clientX: 1, clientY: 1 }),
      )
      result.current.handleDragEnd(makeDragEndEvent(id, over) as never)
    })
  }

  it.each([
    ['a mouse', 'pointerdown'],
    ['a finger', 'touchstart'],
  ])('by %s changes the dates that are the day it left, and reorders nothing', (_name, type) => {
    const drag = lift('A', { type })
    dropOver(day(THU), drag, 'A', 'B')
    expect(moveTasks).toHaveBeenCalledExactlyOnceWith(
      [{ task: blocks[0], fields: ['due_date'] }],
      THU,
    )
    expect(drag.params.reorder).not.toHaveBeenCalled()
    expect(drag.params.moveToParent).not.toHaveBeenCalled()
    expect(drag.result.current.dropSettles).toBe(false)
    expect(drag.result.current.liftedTasks).toEqual([])
  })

  it('takes the tasks selected with it, and no other', () => {
    const drag = lift('A', { selected: ['A', 'B', 'LINE'] })
    expect(drag.result.current.liftedTasks.map(({ task }) => task.id)).toEqual(['A', 'B'])
    dropOver(day(THU), drag)
    expect(vi.mocked(moveTasks).mock.calls[0]?.[0]).toEqual([
      { task: blocks[0], fields: ['due_date'] },
      { task: blocks[1], fields: [] },
    ])
    expect(lift('A', { selected: ['B', 'LINE'] }).result.current.liftedTasks).toHaveLength(1)
  })

  it('leaves the day its date is, where the notes are in no day that takes it', () => {
    day(WED).removeAttribute('data-drop-date')
    const tab = document.createElement('div')
    tab.dataset['dropDate'] = WED
    dropOver(tab, lift('A'))
    expect(moveTasks).not.toHaveBeenCalled()
    dropOver(tab, lift('B'), 'B')
    dropOver(tab, lift('A', { selected: ['A', 'B'] }))
    expect(moveTasks).toHaveBeenCalledTimes(2)
  })

  it('goes nowhere on its own day or off every day', () => {
    dropOver(day(WED), lift('A'))
    // Written on this day, dated on another.
    dropOver(day(WED), lift('B'), 'B')
    dropOver(document.body, lift('A'))
    expect(moveTasks).not.toHaveBeenCalled()
  })

  it.each([
    ['a line that is no task', 'LINE', {}],
    ['a line dragged with tasks selected', 'LINE', { selected: ['A', 'LINE'] }],
    ['a drag from the keyboard', 'A', { type: 'keydown' }],
  ])('%s gives no day a task', (_name, id, options) => {
    const drag = lift(id, options)
    expect(drag.result.current.liftedTasks).toEqual([])
    dropOver(day(THU), drag, id)
    expect(moveTasks).not.toHaveBeenCalled()
  })

  /** The walks over the tree as they are, for a test whose lines have others under them. */
  async function walkTree() {
    const actual = await vi.importActual<typeof import('@/lib/tree-utils')>('@/lib/tree-utils')
    mockedGetDragDescendants.mockImplementation(actual.getDragDescendants)
    mockedComputeSelectionRoots.mockImplementation(actual.computeSelectionRoots)
    onTestFinished(() => {
      mockedGetDragDescendants.mockImplementation(() => new Set())
      mockedComputeSelectionRoots.mockImplementation(() => [])
    })
  }

  it('moves a line that is no task to the day, the lines selected with it too', async () => {
    await walkTree()
    const drag = lift('LINE')
    dropOver(day(THU), drag, 'LINE', 'A')
    expect(moveToDay).toHaveBeenCalledExactlyOnceWith(['LINE'], THU)
    expect(drag.params.reorder).not.toHaveBeenCalled()
    expect(drag.result.current.dropSettles).toBe(false)

    const own = [
      ...blocks,
      makeBlock({ id: 'UNDER', parent_id: 'LINE', depth: 1 }),
      makeBlock({ id: 'NEXT' }),
    ]
    moveToDay.mockClear()
    dropOver(day(THU), lift('LINE', { blocks: own, selected: ['LINE', 'UNDER', 'NEXT'] }), 'LINE')
    expect(moveToDay).toHaveBeenCalledExactlyOnceWith(['LINE', 'NEXT'], THU)
    expect(moveTasks).not.toHaveBeenCalled()
  })

  it('leaves a line where it is on its own day and on No date', () => {
    day(THU).dataset['dropDate'] = NO_DATE
    for (const date of [WED, THU]) {
      dropOver(day(date), lift('LINE'), 'LINE')
      expect(day(date)).not.toHaveAttribute('data-drop-over')
    }
    expect(moveToDay).not.toHaveBeenCalled()
  })

  it('moves no line dragged with the keyboard, nor with a task selected, to another day', () => {
    dropOver(day(THU), lift('LINE', { type: 'keydown' }), 'LINE')
    dropOver(day(THU), lift('A', { selected: ['A', 'LINE'] }))
    expect(moveToDay).not.toHaveBeenCalled()
  })

  it.each([
    ['LINE', false],
    ['UNDER', false],
    ['A', true],
  ])('with %s being edited, puts the caret back: %s', async (edited, back) => {
    await walkTree()
    capturePreDragFocus(edited)
    const own = [...blocks, makeBlock({ id: 'UNDER', parent_id: 'LINE', depth: 1 })]
    const drag = lift('LINE', { blocks: own })
    vi.mocked(drag.params.setFocused).mockClear()
    dropOver(day(THU), drag, 'LINE')
    expect(vi.mocked(drag.params.setFocused).mock.calls).toEqual(back ? [[edited]] : [])
  })

  it('takes no tasks where no day does', () => {
    takesTasks.current = false
    const drag = lift('A')
    expect(drag.result.current.liftedTasks).toEqual([])
    putUnderPointer(day(THU))
    expect(drag.collide(150)).toEqual([{ id: 'CLOSEST' }])
  })

  it('lands on the row under the pointer before the one whose middle is nearest', () => {
    const { collide } = lift('LINE')
    putUnderPointer(day(WED))
    underPointer.current = [{ id: 'UNDER' }]
    onTestFinished(() => {
      underPointer.current = []
    })
    expect(collide(50)).toEqual([{ id: 'UNDER' }])
    putUnderPointer(day(THU))
    expect(collide(50)).toEqual([])
  })

  it('lands among the notes only on their own day, and left of it', () => {
    const { collide } = lift('LINE')
    putUnderPointer(day(WED))
    expect(collide(50)).toEqual([{ id: 'CLOSEST' }])
    // Outside the window, nothing is under the pointer.
    putUnderPointer(null)
    expect(collide(50)).toEqual([{ id: 'CLOSEST' }])
    putUnderPointer(document.body)
    expect(collide(0)).toEqual([{ id: 'CLOSEST' }])
    expect(collide(100)).toEqual([{ id: 'CLOSEST' }])
    // The calendar, open over them.
    const calendar = document.createElement('div')
    calendar.setAttribute('role', 'dialog')
    putUnderPointer(calendar)
    expect(collide(50)).toEqual([])
    putUnderPointer(document.body)
    expect(collide(-1)).toEqual([])
    expect(collide(101)).toEqual([])
    expect(collide(50, -40)).toEqual([{ id: 'CLOSEST' }])
    expect(collide(50, 100)).toEqual([{ id: 'CLOSEST' }])
    expect(collide(50, 101)).toEqual([])
    putUnderPointer(day(THU))
    expect(collide(50)).toEqual([])
  })

  it.each<[string, (drag: Lifted) => void]>([
    ['dropped on a day', (drag) => dropOver(day(THU), drag)],
    ['cancelled', ({ result }) => act(() => result.current.handleDragCancel())],
  ])('scrolls what the pointer is over until it is %s', (_end, end) => {
    /** Whether each scrolls now: the tree's own area, and the one under the pointer. */
    const scrolling = () => [
      vi.mocked(useAutoScrollOnDrag).mock.lastCall?.[1],
      vi.mocked(useAutoScrollUnderPointer).mock.lastCall?.[0],
    ]
    const drag = lift('A')
    expect(vi.mocked(useAutoScrollOnDrag).mock.lastCall?.[0]).toBe(drag.params.scrollContainerRef)
    expect(scrolling()).toEqual([false, true])
    end(drag)
    expect(scrolling()).toEqual([false, false])
    lift('A', { type: 'keydown' })
    expect(scrolling()).toEqual([true, false])
  })

  it('settles where it lands again in the next drag', () => {
    const drag = lift('A')
    dropOver(day(THU), drag)
    expect(drag.result.current.dropSettles).toBe(false)
    act(() => drag.result.current.handleDragStart(makeDragStartEvent('A') as never))
    expect(drag.result.current.dropSettles).toBe(true)
  })

  it('gives the edited block its focus back', () => {
    const drag = lift('A')
    capturePreDragFocus('B')
    act(() =>
      drag.result.current.handleDragStart({
        active: { id: 'A' },
        activatorEvent: { type: 'pointerdown', target: day(WED) },
      } as never),
    )
    dropOver(day(THU), drag)
    expect(drag.params.setFocused).toHaveBeenLastCalledWith('B')
  })
})

describe('folded heading sections (#7040)', () => {
  const H = makeBlock({ id: 'H', depth: 0, parent_id: null, content: '## H' })
  const S1 = makeBlock({ id: 'S1', depth: 0, parent_id: null, content: 's1' })
  const S2 = makeBlock({ id: 'S2', depth: 0, parent_id: null, content: 's2' })
  const X = makeBlock({ id: 'X', depth: 0, parent_id: null, content: 'x' })
  const Y = makeBlock({ id: 'Y', depth: 0, parent_id: null, content: 'y' })
  const folded = (id: string): string[] => (id === 'H' ? ['S1', 'S2'] : [])

  describe('slotAmongAll', () => {
    it('lands a drop before a shown sibling right before it, past what a fold hides', () => {
      const all = [H, S1, S2, X, Y]
      expect(slotAmongAll(all, [H, X, Y], null, 1, new Set(['Y']), folded)).toBe(3)
      expect(slotAmongAll(all, [H, X, Y], null, 0, new Set(['Y']), folded)).toBe(0)
    })

    it('lands a drop after a folded last sibling past its section', () => {
      expect(slotAmongAll([Y, H, S1, S2], [Y, H], null, 1, new Set(['Y']), folded)).toBe(3)
    })

    it('counts no hidden sibling that moves too', () => {
      const moving = new Set(['S1', 'Y'])
      expect(slotAmongAll([H, S1, S2, Y], [H, Y], null, 1, moving, folded)).toBe(2)
    })

    it('leaves a slot alone when nothing is folded', () => {
      const all = [H, S1, S2, X]
      expect(slotAmongAll(all, all, null, 2, new Set(['X']), () => [])).toBe(2)
      expect(slotAmongAll(all, all, null, 3, new Set(['X']), () => [])).toBe(3)
    })
  })

  it("a selection's drag takes a folded heading's hidden siblings with it", () => {
    mockedComputeSelectionRoots.mockReturnValue(['H', 'X'])
    const params = makeDefaultParams({
      blocks: [H, S1, S2, X, Y],
      collapsedVisible: [H, X, Y],
      selectedBlockIds: ['H', 'X'],
      foldedSiblings: folded,
    })
    const { result } = renderHook(() => useBlockDnD(params))
    act(() => {
      result.current.handleDragStart(makeDragStartEvent('X') as never)
    })
    expect(result.current.dragRoots).toEqual(['H', 'S1', 'S2', 'X'])
  })

  it("a folded heading's drag moves it with its hidden siblings in one batch", () => {
    const projection: Projection = { depth: 0, parentId: null, maxDepth: 1, minDepth: 0 }
    mockedGetProjection.mockReturnValue(projection)
    mockedComputeDropIndex.mockReturnValue(1)
    const params = makeDefaultParams({
      blocks: [H, S1, S2, X],
      collapsedVisible: [H, X],
      foldedSiblings: folded,
    })
    const { result } = renderHook(() => useBlockDnD(params))
    act(() => {
      result.current.handleDragStart(makeDragStartEvent('H') as never)
    })
    expect(result.current.dragRoots).toEqual(['H', 'S1', 'S2'])
    act(() => {
      result.current.handleDragEnd(makeDragEndEvent('H', 'X') as never)
    })
    expect(params.moveBlocks).toHaveBeenCalledExactlyOnceWith(['H', 'S1', 'S2'], null, 1)
    expect(params.reorder).not.toHaveBeenCalled()
  })
})
